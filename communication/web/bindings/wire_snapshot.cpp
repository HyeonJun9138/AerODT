// The live world, the satellites and the tests hand over Python objects. They are written straight from their attributes,
// as `json.dumps(..., default=vars)` did: turning thousands of satellites into C++ records first would cost more than
// writing them. Records that C++ made itself go through EncodeSnapshot in src/.
#include "aerodt/communication/web/wire_snapshot.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/live_entities_face.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace contracts = aerodt::engine::contracts;
namespace numeric = aerodt::foundation::numeric;
namespace records = aerodt::foundation::records;
namespace web = aerodt::communication::web;

namespace {

using aerodt::communication::python::ToPython;

py::object Attributes(py::handle value) {
  if (PyObject* const found = PyObject_GetAttrString(value.ptr(), "__dict__")) return py::reinterpret_steal<py::object>(found);
  if (!PyErr_ExceptionMatches(PyExc_AttributeError)) throw py::error_already_set();
  PyErr_Clear();
  throw py::type_error("vars() argument must have __dict__ attribute");
}

// `round(value, decimals)` of a float that is finite; anything else as it is. A kind of float that is not Python's own
// (numpy has one) rounds in its own way.
py::object Rounded(py::handle value, int decimals) {
  if (decimals == web::CompactNumber::kAsItIs || !PyFloat_Check(value.ptr()) ||
      !std::isfinite(PyFloat_AS_DOUBLE(value.ptr()))) {
    return py::reinterpret_borrow<py::object>(value);
  }
  if (PyFloat_CheckExact(value.ptr())) return py::float_(numeric::RoundToDigits(PyFloat_AS_DOUBLE(value.ptr()), decimals));
  return py::module_::import("builtins").attr("round")(value, decimals);
}

// The names of a compact entity, made once: `"name":` for the text and the name itself for the dictionary.
struct CompactName {
  std::string opening;
  PyObject* key;
  int decimals;
};
CompactName NameOf(std::string_view name, int decimals, bool first) {
  std::string opening = first ? "\"" : ",\"";
  opening.append(name).append("\":");
  return {std::move(opening), PyUnicode_InternFromString(std::string(name).c_str()), decimals};
}
const std::vector<CompactName>& CompactNames() {
  static const std::vector<CompactName> names = [] {
    std::vector<CompactName> made;
    for (const std::string_view name : web::kCompactText) {
      made.push_back(NameOf(name, web::CompactNumber::kAsItIs, made.empty()));
    }
    for (const auto& [name, decimals] : web::kCompactNumbers) made.push_back(NameOf(name, decimals, false));
    return made;
  }();
  return names;
}
PyObject* InternedName(const char* name) { return PyUnicode_InternFromString(name); }

// The value under a name, or nothing.
PyObject* Find(const py::object& fields, PyObject* name) {
  PyObject* const value = PyDict_GetItemWithError(fields.ptr(), name);
  if (!value && PyErr_Occurred()) throw py::error_already_set();
  return value;
}

class PythonWriter {
 public:
  // `compact_kinds`: a frozenset, or None when every entity is sent whole.
  // `finished`: entities that have their text already, or None.
  PythonWriter(py::object compact_kinds, py::object finished)
      : compact_kinds_(std::move(compact_kinds)), finished_(std::move(finished)) {
    text_.reserve(1 << 18);
  }

  [[nodiscard]] py::object Take() const { return ToPython(text_); }

  void Write(py::handle value) {
    PyObject* const object = value.ptr();
    if (object == Py_None) {
      text_ += "null";
    } else if (object == Py_True) {
      text_ += "true";
    } else if (object == Py_False) {
      text_ += "false";
    } else if (PyUnicode_Check(object)) {
      WriteText(value);
    } else if (PyFloat_Check(object)) {
      web::AppendReal(text_, PyFloat_AS_DOUBLE(object));
    } else if (PyLong_Check(object)) {
      WriteWhole(value);
    } else if (PyList_Check(object) || PyTuple_Check(object)) {
      const Open open(*this, value);
      text_ += '[';
      for (Py_ssize_t i = 0; i < PySequence_Fast_GET_SIZE(object); ++i) {
        if (i) text_ += ',';
        Write(PySequence_Fast_GET_ITEM(object, i));
      }
      text_ += ']';
    } else if (PyDict_Check(object)) {
      const Open open(*this, value);
      WriteMembers(value, nullptr);
    } else if (object == finished_.ptr()) {
      WriteFinished();
    } else {
      const Open open(*this, value);
      WriteObject(Attributes(value));
    }
  }

 private:
  // What is being written right now, so that a value inside itself is noticed.
  class Open {
   public:
    Open(PythonWriter& writer, py::handle value) : writer_(writer) {
      if (std::find(writer.open_.begin(), writer.open_.end(), value.ptr()) != writer.open_.end())
        throw py::value_error("Circular reference detected");
      if (Py_EnterRecursiveCall(" while encoding a JSON object")) throw py::error_already_set();
      writer.open_.push_back(value.ptr());
    }
    ~Open() {
      writer_.open_.pop_back();
      Py_LeaveRecursiveCall();
    }
    Open(const Open&) = delete;
    Open& operator=(const Open&) = delete;

   private:
    PythonWriter& writer_;
  };

  void WriteFinished() {
    const auto entities = finished_.cast<const aerodt::communication::python::EntitiesFace&>().Entities();
    std::vector<std::string> kinds;
    if (!compact_kinds_.is_none()) {
      for (const contracts::TwinEntity& entity : entities->All())
        if (std::find(kinds.begin(), kinds.end(), entity.kind) == kinds.end() && compact_kinds_.contains(py::str(entity.kind)))
          kinds.push_back(entity.kind);
    }
    // The first who asks writes the text, and the others wait for him.
    const py::gil_scoped_release unlocked;
    if (kinds.empty()) {
      text_ += entities->Text();
    } else {
      text_ += web::EncodeEntities(entities->All(), kinds);
    }
  }

  void WriteText(py::handle value) {
    Py_ssize_t size = 0;
    if (const char* const plain = PyUnicode_AsUTF8AndSize(value.ptr(), &size)) {
      records::AppendQuotedText(text_, {plain, static_cast<std::size_t>(size)}, false);
      return;
    }
    PyErr_Clear();  // half of a UTF-16 pair on its own
    std::string rare;
    aerodt::communication::python::Read(value, rare);
    records::AppendQuotedText(text_, rare, false);
  }

  void WriteWhole(py::handle value) {
    int overflow = 0;
    const long long whole = PyLong_AsLongLongAndOverflow(value.ptr(), &overflow);
    if (overflow == 0) {
      text_ += std::to_string(whole);
      return;
    }
    const auto digits = py::reinterpret_steal<py::object>(PyLong_Type.tp_repr(value.ptr()));
    if (!digits) throw py::error_already_set();
    text_ += digits.cast<std::string>();
  }

  // The name of a member that is not text: a number or a constant, written as it would be as a value.
  void WriteName(py::handle name) {
    if (PyUnicode_Check(name.ptr())) {
      WriteText(name);
    } else if (name.is_none() || PyLong_Check(name.ptr()) || PyFloat_Check(name.ptr())) {
      text_ += '"';
      Write(name);
      text_ += '"';
    } else {
      throw py::type_error(std::string("keys must be str, int, float, bool or None, not ") + Py_TYPE(name.ptr())->tp_name);
    }
    text_ += ':';
  }

  void WriteMembers(py::handle members, PyObject* left_out) {
    text_ += '{';
    PyObject* name = nullptr;
    PyObject* value = nullptr;
    Py_ssize_t at = 0;
    bool first = true;
    while (PyDict_Next(members.ptr(), &at, &name, &value)) {
      if (left_out && name == left_out) continue;
      if (!first) text_ += ',';
      first = false;
      WriteName(name);
      Write(value);
    }
    text_ += '}';
  }

  // The attributes of an object that is no plain value.
  void WriteObject(const py::object& fields) {
    if (!PyDict_Check(fields.ptr())) {
      Write(fields);
      return;
    }
    static PyObject* const kEstimationState = InternedName("estimation_state");
    static PyObject* const kKind = InternedName("kind");
    static PyObject* const kEntityId = InternedName("entity_id");
    if (!compact_kinds_.is_none()) {
      PyObject* const kind = Find(fields, kKind);
      const int compact = PySequence_Contains(compact_kinds_.ptr(), kind ? kind : Py_None);
      if (compact < 0) throw py::error_already_set();
      if (compact && Find(fields, kEntityId)) {
        WriteCompact(fields);
        return;
      }
    }
    // The filter's own memory stays inside the program.
    WriteMembers(fields, kEstimationState);
  }

  void WriteCompact(const py::object& fields) {
    text_ += '{';
    for (const auto& [opening, key, decimals] : CompactNames()) {
      text_ += opening;
      PyObject* const value = Find(fields, key);
      WriteRounded(value ? value : Py_None, decimals);
    }
    text_ += '}';
  }

  void WriteRounded(py::handle value, int decimals) {
    PyObject* const object = value.ptr();
    if (decimals == web::CompactNumber::kAsItIs) {
      Write(value);
    } else if (PyList_Check(object) || PyTuple_Check(object)) {
      text_ += '[';
      for (Py_ssize_t i = 0; i < PySequence_Fast_GET_SIZE(object); ++i) {
        if (i) text_ += ',';
        WriteRoundedNumber(PySequence_Fast_GET_ITEM(object, i), decimals);
      }
      text_ += ']';
    } else {
      WriteRoundedNumber(value, decimals);
    }
  }

  void WriteRoundedNumber(py::handle value, int decimals) {
    if (PyFloat_CheckExact(value.ptr())) {
      web::AppendRounded(text_, PyFloat_AS_DOUBLE(value.ptr()), decimals);
    } else {
      Write(Rounded(value, decimals));
    }
  }

  std::string text_;
  py::object compact_kinds_;
  py::object finished_;
  std::vector<PyObject*> open_;
};

// The compact form as a dictionary, before it is text.
py::dict CompactValue(const py::object& fields) {
  py::dict entity;
  const auto member = [&](const py::str& name) { return fields.attr("get")(name); };
  for (const std::string_view text : web::kCompactText) {
    const py::str name(text.data(), text.size());
    entity[name] = member(name);
  }
  for (const auto& number : web::kCompactNumbers) {
    const py::str name(number.name.data(), number.name.size());
    const py::object value = member(name);
    if (number.decimals != web::CompactNumber::kAsItIs && (PyList_Check(value.ptr()) || PyTuple_Check(value.ptr()))) {
      py::list items;
      for (const py::handle item : value) items.append(Rounded(item, number.decimals));
      entity[name] = items;
    } else {
      entity[name] = Rounded(value, number.decimals);
    }
  }
  return entity;
}

// `if values:` of Python.
bool Truthy(const py::object& values) {
  const int answer = PyObject_IsTrue(values.ptr());
  if (answer < 0) throw py::error_already_set();
  return answer != 0;
}

py::object EncodePython(const py::object& snapshot, const py::object& capabilities, const py::object& clock_rate,
                        const py::object& compact_kinds, const py::object& detail) {
  py::dict payload;  // a new one: the snapshot is only read
  if (PyDict_Update(payload.ptr(), Attributes(snapshot).ptr()) != 0) throw py::error_already_set();
  payload["capabilities"] = capabilities;
  if (!clock_rate.is_none()) payload["clock_rate"] = clock_rate;
  if (!detail.is_none()) payload["detail"] = detail;
  py::object kinds = py::none();
  if (Truthy(compact_kinds)) kinds = py::frozenset(compact_kinds);
  py::object finished = py::none();
  if (const py::object entities = payload.attr("get")("entities");
      py::isinstance<aerodt::communication::python::EntitiesFace>(entities)) {
    finished = entities;
  }
  PythonWriter writer(std::move(kinds), std::move(finished));
  writer.Write(payload);
  return writer.Take();
}

}  // namespace

AERODT_PYTHON_BINDING(wire_snapshot, "live_entities") {
  py::tuple text(web::kCompactText.size());
  for (std::size_t i = 0; i < web::kCompactText.size(); ++i) text[i] = py::str(std::string(web::kCompactText[i]));
  module.attr("COMPACT_TEXT") = text;
  py::tuple numbers(web::kCompactNumbers.size());
  for (std::size_t i = 0; i < web::kCompactNumbers.size(); ++i) {
    const auto& [name, decimals] = web::kCompactNumbers[i];
    const bool rounded = decimals != web::CompactNumber::kAsItIs;
    numbers[i] = py::make_tuple(std::string(name), rounded ? py::object(py::int_(decimals)) : py::object(py::none()));
  }
  module.attr("COMPACT_NUMBERS") = numbers;

  module.def("compact_value", &CompactValue, py::arg("fields"));
  module.def("encode_snapshot", &EncodePython, py::arg("snapshot"), py::arg("capabilities"), py::arg("clock_rate") = py::none(),
             py::kw_only(), py::arg("compact_kinds") = py::tuple(), py::arg("detail") = py::none());
  // The way of the records C++ makes itself, for the test that both ways write the same text.
  module.def("encode_records", [](const contracts::Snapshot& snapshot, std::optional<records::Number> clock_rate,
                                  std::vector<std::string> compact_kinds, records::Json detail) {
    const web::StreamOptions options{{}, clock_rate, std::move(compact_kinds), std::move(detail)};
    const py::gil_scoped_release release;
    return web::EncodeSnapshot(snapshot, options);
  }, py::arg("snapshot"), py::arg("clock_rate") = py::none(), py::kw_only(), py::arg("compact_kinds") = py::tuple(),
     py::arg("detail") = py::none());
}

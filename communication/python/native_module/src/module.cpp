// The extension module: every binding compiled into it, defined when Python asks for it.
#include <algorithm>
#include <cerrno>
#include <filesystem>
#include <functional>
#include <optional>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::communication::python {
namespace {

using foundation::records::Json;
using foundation::records::MissingField;

struct Binding {
  std::string name;
  DefineBinding define;
  std::vector<std::string> after;
};

std::vector<Binding>& Bindings() {
  static std::vector<Binding> bindings;
  return bindings;
}

const Binding& Named(const std::string& name) {
  for (const Binding& binding : Bindings()) {
    if (binding.name == name) return binding;
  }
  throw pybind11::key_error(name);
}

// The OSError (FileNotFoundError, PermissionError, ...) that Python raises for the same file.
void SetOsError(const std::filesystem::filesystem_error& problem) {
  const std::filesystem::path::string_type& path = problem.path1().native();
  const auto size = static_cast<Py_ssize_t>(path.size());
#ifdef _WIN32
  const auto name = pybind11::reinterpret_steal<pybind11::object>(PyUnicode_FromWideChar(path.data(), size));
  if (problem.code().category() == std::system_category()) {
    PyErr_SetExcFromWindowsErrWithFilenameObject(PyExc_OSError, problem.code().value(), name.ptr());
    return;
  }
#else
  const auto name = pybind11::reinterpret_steal<pybind11::object>(PyUnicode_DecodeFSDefaultAndSize(path.data(), size));
#endif
  errno = problem.code().value();
  PyErr_SetFromErrnoWithFilenameObject(PyExc_OSError, name.ptr());
}

[[noreturn]] void Refuse(pybind11::handle source, const char* reason) {
  throw pybind11::type_error(std::string(reason) + ": " + std::string(pybind11::str(pybind11::type::of(source))));
}

Json ValueOf(pybind11::handle source, int depth) {
  CheckDepth(depth);
  PyObject* const object = source.ptr();
  if (object == Py_None) return Json();
  if (PyBool_Check(object)) return Json(object == Py_True);
  if (PyFloat_Check(object)) return Json(PyFloat_AS_DOUBLE(object));
  if (PyLong_Check(object)) {
    int overflow = 0;
    const long long value = PyLong_AsLongLongAndOverflow(object, &overflow);
    if (value == -1 && PyErr_Occurred()) throw pybind11::error_already_set();
    if (overflow == 0) return Json(static_cast<std::int64_t>(value));
    const double wide = PyLong_AsDouble(object);
    if (wide == -1.0 && PyErr_Occurred()) throw pybind11::error_already_set();
    return Json(wide);
  }
  if (PyUnicode_Check(object)) {
    std::string text;
    Read(source, text);
    return Json(std::move(text));
  }
  if (PyList_Check(object) || PyTuple_Check(object)) {
    Json::List list;
    const Py_ssize_t size = PySequence_Fast_GET_SIZE(object);
    list.reserve(static_cast<std::size_t>(size));
    for (Py_ssize_t i = 0; i < size; ++i) list.push_back(ValueOf(PySequence_Fast_GET_ITEM(object, i), depth + 1));
    return Json(std::move(list));
  }
  if (PyDict_Check(object)) {
    Json::Record record;
    PyObject* key = nullptr;
    PyObject* value = nullptr;
    Py_ssize_t at = 0;
    while (PyDict_Next(object, &at, &key, &value)) {
      if (!PyUnicode_Check(key)) Refuse(key, "a record needs text keys");
      std::string name;
      Read(key, name);
      record.Append(std::move(name), ValueOf(value, depth + 1));
    }
    return Json(std::move(record));
  }
  // numpy scalars and other numbers
  if (PyIndex_Check(object)) {
    const auto whole = pybind11::reinterpret_steal<pybind11::object>(PyNumber_Index(object));
    if (!whole) throw pybind11::error_already_set();
    return ValueOf(whole, depth + 1);
  }
  if (pybind11::hasattr(source, "tolist")) return ValueOf(source.attr("tolist")(), depth + 1);
  if (pybind11::hasattr(source, "items") && pybind11::hasattr(source, "keys")) {
    return ValueOf(pybind11::dict(pybind11::reinterpret_borrow<pybind11::object>(source)), depth + 1);
  }
  if (PySequence_Check(object) && !PyBytes_Check(object) && !PyByteArray_Check(object)) {  // a list of C++ (list_view.hpp)
    return ValueOf(pybind11::list(pybind11::reinterpret_borrow<pybind11::object>(source)), depth + 1);
  }
  if (Py_TYPE(object)->tp_as_number && Py_TYPE(object)->tp_as_number->nb_float) {
    const double value = PyFloat_AsDouble(object);
    if (value == -1.0 && PyErr_Occurred()) throw pybind11::error_already_set();
    return Json(value);
  }
  Refuse(source, "not a value a record can hold");
}

}  // namespace

bool RegisterBinding(const char* name, DefineBinding define, std::initializer_list<const char*> after) {
  Binding binding{name, define, {}};
  for (const char* other : after) binding.after.emplace_back(other);
  Bindings().push_back(std::move(binding));
  return true;
}

void CheckDepth(int depth) {
  constexpr int kDeepest = 900;  // as Json::Parse
  if (depth <= kDeepest) return;
  PyErr_SetString(PyExc_RecursionError, "maximum recursion depth exceeded while reading a value");
  throw pybind11::error_already_set();
}

Json ToJson(pybind11::handle source) { return ValueOf(source, 0); }

pybind11::object FromJson(const Json& value) {
  switch (value.kind()) {
    case Json::Kind::kNull: return pybind11::none();
    case Json::Kind::kBool: return pybind11::bool_(value.AsBool());
    case Json::Kind::kInteger: return pybind11::int_(value.AsInteger());
    case Json::Kind::kReal: return pybind11::float_(value.AsReal());
    case Json::Kind::kText: {
      const std::string& text = value.AsText();
      PyObject* const result = PyUnicode_DecodeUTF8(text.data(), static_cast<Py_ssize_t>(text.size()), "surrogatepass");
      if (!result) throw pybind11::error_already_set();
      return pybind11::reinterpret_steal<pybind11::object>(result);
    }
    case Json::Kind::kList: {
      const auto& items = value.AsList();
      pybind11::list result(items.size());
      for (std::size_t i = 0; i < items.size(); ++i)
        PyList_SET_ITEM(result.ptr(), static_cast<Py_ssize_t>(i), FromJson(items[i]).release().ptr());
      return std::move(result);
    }
    case Json::Kind::kRecord: {
      pybind11::dict result;
      for (const auto& [name, member] : value.AsRecord().Members()) {
        PyObject* key = PyUnicode_DecodeUTF8(name.data(), static_cast<Py_ssize_t>(name.size()), "surrogatepass");
        if (!key) throw pybind11::error_already_set();
        if (name.size() <= 40) PyUnicode_InternInPlace(&key);  // the same few names in every row
        const auto held = pybind11::reinterpret_steal<pybind11::object>(key);
        const pybind11::object item = FromJson(member);
        if (PyDict_SetItem(result.ptr(), held.ptr(), item.ptr()) != 0) throw pybind11::error_already_set();
      }
      return std::move(result);
    }
  }
  return pybind11::none();
}

void ThrowPythonError(pybind11::error_already_set error) {
  using foundation::records::ProblemKind;
  // The classes the engine names in its `except` clauses, and their subclasses.
  const auto kind = error.matches(PyExc_RuntimeError) ? ProblemKind::kRuntime
                    : error.matches(PyExc_ValueError) ? ProblemKind::kValue
                    : error.matches(PyExc_OSError)    ? ProblemKind::kSystem
                    : error.matches(PyExc_KeyError)   ? ProblemKind::kMissingKey
                                                      : ProblemKind::kOther;
  if (kind == ProblemKind::kOther) throw error;
  std::string text = pybind11::str(error.value());
  throw PythonProblem(kind, std::move(text), std::move(error));
}

namespace detail {

void RefuseAnswer(const char* asked, const pybind11::object& answer, const std::type_info& wanted) {
  std::string name = wanted.name();
  pybind11::detail::clean_type_id(name);
  // A TypeError and not one of the errors an engine survives: the function is wrong, not the flight.
  PyErr_Format(PyExc_TypeError, "%s answered %R, which is not a %s", asked, answer.ptr(), name.c_str());
  throw pybind11::error_already_set();
}

}  // namespace detail

}  // namespace aerodt::communication::python

PYBIND11_MODULE(aerodt_native, module) {
  using namespace aerodt::communication::python;
  module.doc() = "AerODT calculations written in C++.";
  // A missing field is a KeyError, a value of the wrong shape a ValueError, a zero divisor a ZeroDivisionError, a file that
  // cannot be read an OSError.
  // problem.hpp sorts them the same way.
  pybind11::register_exception_translator([](std::exception_ptr pointer) {
    try {
      if (pointer) std::rethrow_exception(pointer);
    } catch (const MissingField& problem) {
      PyErr_SetObject(PyExc_KeyError, pybind11::str(problem.Name()).ptr());
    } catch (const aerodt::foundation::numeric::ZeroDivision& problem) {
      PyErr_SetString(PyExc_ZeroDivisionError, problem.what());
    } catch (const std::filesystem::filesystem_error& problem) {
      SetOsError(problem);
    } catch (const aerodt::foundation::records::MissingKey& problem) {
      PyErr_SetString(PyExc_KeyError, problem.what());
    } catch (const PythonProblem& problem) {
      problem.Restore();
    } catch (const std::system_error& problem) {
      PyErr_SetString(PyExc_OSError, problem.what());
    } catch (const aerodt::foundation::records::MissingPart& problem) {
      PyErr_SetString(PyExc_AttributeError, problem.what());
    } catch (const std::bad_optional_access& problem) {
      PyErr_SetString(PyExc_TypeError, problem.what());
    } catch (const aerodt::foundation::records::Problem& problem) {
      using aerodt::foundation::records::ProblemKind;
      PyErr_SetString(problem.Kind() == ProblemKind::kValue        ? PyExc_ValueError
                      : problem.Kind() == ProblemKind::kSystem     ? PyExc_OSError
                      : problem.Kind() == ProblemKind::kMissingKey ? PyExc_KeyError
                                                                   : PyExc_RuntimeError,
                      problem.what());
    }
  });
  // Submodules are defined one at a time, when Python first asks for one: a page about
  // satellites does not pay for the fleet. `foundation/native.py` is the only caller.
  module.def("names", [] {
    std::vector<std::string> names;
    for (const auto& binding : Bindings()) names.push_back(binding.name);
    std::sort(names.begin(), names.end());
    return names;
  });
  module.def("requires", [](const std::string& name) { return Named(name).after; });
  module.def("define", [](const std::string& name) {
    const auto& binding = Named(name);
    const std::string full = "aerodt_native." + name;
    PyObject* const created = PyModule_New(full.c_str());
    if (!created) throw pybind11::error_already_set();
    auto submodule = pybind11::reinterpret_steal<pybind11::module_>(created);
    binding.define(submodule);
    return submodule;
  });
}

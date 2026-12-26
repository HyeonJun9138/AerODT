#include "aerodt/communication/python/frozen_record.hpp"

#include <string>

namespace aerodt::communication::python::detail {
namespace {

namespace py = pybind11;

[[noreturn]] void RefuseArguments(const FrozenClass& about, const std::string& reason) {
  throw py::type_error(py::handle(reinterpret_cast<PyObject*>(about.type)).attr("__qualname__").cast<std::string>() +
                       ".__init__() " + reason);
}

[[nodiscard]] std::string Quoted(py::handle name) { return py::repr(name).cast<std::string>(); }

}  // namespace

FrozenClass::FrozenClass(py::handle of, const char* python_module, std::initializer_list<FrozenField> fields)
    : type(reinterpret_cast<PyTypeObject*>(of.ptr())), names(fields.size()) {
  // Everything that the module `dataclasses` looks for on a class comes from one that it makes itself.
  const auto dataclasses = py::module_::import("dataclasses");
  const auto any = py::module_::import("typing").attr("Any");
  py::list definition;
  for (const FrozenField& field : fields) {
    const auto name = py::reinterpret_steal<py::object>(PyUnicode_InternFromString(field.name));
    names[otherwise.size()] = name;
    otherwise.push_back(field.otherwise);
    definition.append(field.otherwise ? py::make_tuple(name, any, field.otherwise) : py::make_tuple(name, any));
  }
  const py::object model = dataclasses.attr("make_dataclass")(of.attr("__name__"), definition, py::arg("frozen") = true);
  for (const char* const part : {"__dataclass_fields__", "__dataclass_params__", "__match_args__"}) {
    py::setattr(of, part, model.attr(part));
  }
  py::setattr(of, "__module__", py::str(python_module));
  refusal = dataclasses.attr("FrozenInstanceError");
}

void TakeArguments(const FrozenClass& about, const py::args& given, const py::kwargs& named, std::span<py::object> values) {
  if (given.size() > values.size()) {
    RefuseArguments(about, "takes at most " + std::to_string(values.size()) + " arguments but " + std::to_string(given.size()) +
                               " were given");
  }
  for (std::size_t i = 0; i < given.size(); ++i) values[i] = given[i];
  std::size_t taken = 0;
  for (std::size_t i = 0; i < values.size(); ++i) {
    PyObject* const by_name = named.empty() ? nullptr : PyDict_GetItemWithError(named.ptr(), about.names[i].ptr());
    if (by_name) {
      if (values[i]) RefuseArguments(about, "got multiple values for argument " + Quoted(about.names[i]));
      values[i] = py::reinterpret_borrow<py::object>(by_name);
      ++taken;
    } else if (PyErr_Occurred()) {
      throw py::error_already_set();
    }
    if (values[i]) continue;
    if (!about.otherwise[i]) RefuseArguments(about, "missing required argument: " + Quoted(about.names[i]));
    values[i] = about.otherwise[i];
  }
  if (taken == named.size()) return;
  for (const auto& [name, value] : named) {
    if (!about.names.contains(name)) RefuseArguments(about, "got an unexpected keyword argument " + Quoted(name));
  }
}

PyObject* CompareFields(FieldValues first, FieldValues second, int operation) {
  if (operation != Py_EQ && operation != Py_NE) return Py_NewRef(Py_NotImplemented);
  int same = 1;
  for (std::size_t i = 0; i < first.size() && same == 1; ++i) {
    same = PyObject_RichCompareBool(first[i].ptr(), second[i].ptr(), Py_EQ);
  }
  if (same < 0) return nullptr;
  return PyBool_FromLong((same == 1) == (operation == Py_EQ));
}

py::tuple TupleOf(FieldValues values) {
  py::tuple all(values.size());
  for (std::size_t i = 0; i < values.size(); ++i) all[i] = values[i];
  return all;
}

Py_hash_t HashFields(FieldValues values) {
  try {
    return PyObject_Hash(TupleOf(values).ptr());
  } catch (py::error_already_set& error) {
    error.restore();
    return -1;
  }
}

PyObject* ShowFields(const FrozenClass& about, PyObject* self, FieldValues values) {
  try {
    std::string text = py::handle(reinterpret_cast<PyObject*>(Py_TYPE(self))).attr("__qualname__").cast<std::string>() + "(";
    for (std::size_t i = 0; i < values.size(); ++i) {
      text += (i ? ", " : "") + about.names[i].cast<std::string>() + "=" + py::repr(values[i]).cast<std::string>();
    }
    return py::str(text + ")").release().ptr();
  } catch (py::error_already_set& error) {
    error.restore();
    return nullptr;
  }
}

int WriteField(const FrozenClass& about, PyObject* self, PyObject* name, PyObject* value) {
  // A class derived from the record may keep things of its own beside the fields.
  const int is_field = Py_TYPE(self) == about.type ? 1 : PySequence_Contains(about.names.ptr(), name);
  if (is_field == 0) return PyObject_GenericSetAttr(self, name, value);
  if (is_field == 1) PyErr_Format(about.refusal.ptr(), value ? "cannot assign to field %R" : "cannot delete field %R", name);
  return -1;
}

}  // namespace aerodt::communication::python::detail

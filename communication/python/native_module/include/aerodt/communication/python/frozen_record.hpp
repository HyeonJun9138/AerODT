#pragma once

// A native record with all the manners of a frozen dataclass.
//
// Python code makes such a record with values or names, reads its fields, compares, hashes and prints it by them, makes a
// changed copy with `dataclasses.replace`, takes it apart with `dataclasses.asdict`, pickles it, and may derive a class of its
// own from it. Nobody can write to it (dataclasses.FrozenInstanceError).
//
//   using RequestObject = FrozenObject<contracts::GroundRequest, 11>;
//   DefineFrozen<RequestObject>(module, "GroundRequest", "engine.contracts.ground_operations", "What it is.",
//                               {{"aircraft_id"}, ..., {"arrival", py::bool_(false)}}, &Settle);
//
// The object holds two things: the C++ record that calculations read, and the fields as Python reads them. A field is therefore
// the very object that was given, as with a dataclass, and reading one costs no conversion. `Settle(object)` is called once, when
// the values have been given: it checks them, puts them in order where the dataclass did, and fills the C++ record.

#include <pybind11/pybind11.h>

#include <array>
#include <cstddef>
#include <initializer_list>
#include <memory>
#include <span>
#include <vector>

namespace aerodt::communication::python {

template <typename Record, std::size_t kCount>
struct FrozenObject {
  Record record{};
  std::array<pybind11::object, kCount> values;  // in the order of the constructor
};

struct FrozenField {
  const char* name;
  pybind11::object otherwise{};  // its value when it is left out; without one it has to be given
};

namespace detail {

using FieldValues = std::span<const pybind11::object>;

// What the functions below need to know about one class. It stays as long as the class, that is as long as the program.
struct FrozenClass {
  FrozenClass(pybind11::handle of, const char* python_module, std::initializer_list<FrozenField> fields);

  PyTypeObject* type;
  pybind11::tuple names;
  std::vector<pybind11::object> otherwise;
  pybind11::object refusal;
};

void TakeArguments(const FrozenClass& about, const pybind11::args& given, const pybind11::kwargs& named,
                   std::span<pybind11::object> values);
// Slots of a Python type: they give a new reference, or null with a Python error set.
[[nodiscard]] PyObject* CompareFields(FieldValues first, FieldValues second, int operation);
[[nodiscard]] Py_hash_t HashFields(FieldValues values);
[[nodiscard]] PyObject* ShowFields(const FrozenClass& about, PyObject* self, FieldValues values);
[[nodiscard]] int WriteField(const FrozenClass& about, PyObject* self, PyObject* name, PyObject* value);
[[nodiscard]] pybind11::tuple TupleOf(FieldValues values);

// The C++ object inside a Python object of its class, or of a Python class derived from that.
template <typename Object>
[[nodiscard]] Object* FrozenObjectIn(PyObject* self) {
  auto* const instance = reinterpret_cast<pybind11::detail::instance*>(self);
  if (instance->simple_layout) return static_cast<Object*>(instance->simple_value_holder[0]);
  try {
    return pybind11::handle(self).cast<Object*>();
  } catch (const std::exception&) {
    return nullptr;
  }
}

template <typename Object>
struct FrozenSlots {
  static inline const FrozenClass* about = nullptr;

  static const Object* Inside(PyObject* self) {
    const Object* const object = FrozenObjectIn<Object>(self);
    if (!object) PyErr_SetString(PyExc_TypeError, "the constructor of this record was not called");
    return object;
  }
  static PyObject* Read(PyObject* self, void* field) {
    const Object* const object = Inside(self);
    return object ? Py_NewRef(object->values[reinterpret_cast<std::size_t>(field)].ptr()) : nullptr;
  }
  static PyObject* Compare(PyObject* self, PyObject* other, int operation) {
    if (Py_TYPE(self) != Py_TYPE(other)) return Py_NewRef(Py_NotImplemented);
    const Object* const first = Inside(self);
    const Object* const second = Inside(other);
    return first && second ? CompareFields(first->values, second->values, operation) : nullptr;
  }
  static Py_hash_t Hash(PyObject* self) {
    const Object* const object = Inside(self);
    return object ? HashFields(object->values) : -1;
  }
  static PyObject* Show(PyObject* self) {
    const Object* const object = Inside(self);
    return object ? ShowFields(*about, self, object->values) : nullptr;
  }
  static int Write(PyObject* self, PyObject* name, PyObject* value) { return WriteField(*about, self, name, value); }
};

}  // namespace detail

// `python_module` is where Python code imports the class from.
template <typename Object>
pybind11::class_<Object> DefineFrozen(pybind11::module_& module, const char* name, const char* python_module,
                                      const char* meaning, std::initializer_list<FrozenField> fields,
                                      void (*settle)(Object&)) {
  using Slots = detail::FrozenSlots<Object>;
  pybind11::class_<Object> type(module, name, meaning, pybind11::custom_type_setup([](PyHeapTypeObject* heap_type) {
                                  heap_type->ht_type.tp_richcompare = &Slots::Compare;
                                  heap_type->ht_type.tp_hash = &Slots::Hash;
                                  heap_type->ht_type.tp_repr = &Slots::Show;
                                  heap_type->ht_type.tp_setattro = &Slots::Write;
                                }));
  Slots::about = new detail::FrozenClass(type, python_module, fields);
  type.def(pybind11::init([settle](const pybind11::args& given, const pybind11::kwargs& named) {
    auto made = std::make_unique<Object>();
    detail::TakeArguments(*Slots::about, given, named, made->values);
    settle(*made);
    return made;
  }));
  type.def("__reduce__", [](const pybind11::object& self) {
    return pybind11::make_tuple(pybind11::type::of(self), detail::TupleOf(self.cast<const Object&>().values));
  });
  std::size_t place = 0;
  for (const FrozenField& field : fields) {
    // Python's own kind of attribute: a property of pybind11 would look up, check and call a function at every read.
    auto* const definition = new PyGetSetDef{field.name, &Slots::Read, nullptr, nullptr, reinterpret_cast<void*>(place++)};
    const auto attribute = pybind11::reinterpret_steal<pybind11::object>(
        PyDescr_NewGetSet(reinterpret_cast<PyTypeObject*>(type.ptr()), definition));
    if (!attribute) throw pybind11::error_already_set();
    type.attr(field.name) = attribute;
  }
  return type;
}

// The record inside a Python object, or null when it is no object of the class.
template <typename Object>
[[nodiscard]] const Object* FrozenInside(pybind11::handle source) {
  static PyTypeObject* const type = reinterpret_cast<PyTypeObject*>(pybind11::type::of<Object>().ptr());
  if (Py_TYPE(source.ptr()) != type && !PyType_IsSubtype(Py_TYPE(source.ptr()), type)) return nullptr;
  return detail::FrozenObjectIn<Object>(source.ptr());
}

// The same for an object of somebody else's class with the same fields.
template <typename Object>
[[nodiscard]] pybind11::object FrozenFrom(pybind11::handle source) {
  const pybind11::type type = pybind11::type::of<Object>();
  pybind11::list values;
  for (const pybind11::handle name : type.attr("__match_args__")) values.append(pybind11::getattr(source, name));
  return type(*values);
}

}  // namespace aerodt::communication::python

#pragma once

// Reading a few numbers out of the dicts and lists Python hands over, without turning them into records first.
//
// A calculation that is called thousands of times a second with one large dict (a taxi profile, an energy table) spends
// more time converting it than calculating. These helpers read what is asked for and nothing else.
//
//   static const Key kTimes("times_s");
//   const std::vector<double> times = Reals(Field(profile, kTimes));   // KeyError when it is not there

#include <pybind11/pybind11.h>

#include <cstddef>
#include <optional>
#include <span>
#include <stdexcept>
#include <string_view>
#include <type_traits>
#include <vector>

namespace aerodt::communication::python {

// The name of a field, made once. Declare it `static`: it lives as long as the program.
class Key {
 public:
  explicit Key(const char* name) : text_(PyUnicode_InternFromString(name)) {
    if (!text_) throw pybind11::error_already_set();
  }
  [[nodiscard]] PyObject* ptr() const { return text_; }

 private:
  PyObject* text_;
};

// `record[key]`: KeyError when it is not there.
[[nodiscard]] inline pybind11::object Field(pybind11::handle record, const Key& key) {
  if (PyDict_CheckExact(record.ptr())) {
    const auto value = pybind11::reinterpret_borrow<pybind11::object>(PyDict_GetItemWithError(record.ptr(), key.ptr()));
    if (value) return value;
    if (!PyErr_Occurred()) PyErr_SetObject(PyExc_KeyError, key.ptr());
    throw pybind11::error_already_set();
  }
  PyObject* value = PyObject_GetItem(record.ptr(), key.ptr());
  if (!value) throw pybind11::error_already_set();
  return pybind11::reinterpret_steal<pybind11::object>(value);
}

// `record.get(key)`; an empty handle when it is not there or None.
[[nodiscard]] inline pybind11::object FieldIf(pybind11::handle record, const Key& key) {
  pybind11::object value;
  if (PyDict_CheckExact(record.ptr())) {
    value = pybind11::reinterpret_borrow<pybind11::object>(PyDict_GetItemWithError(record.ptr(), key.ptr()));
    if (!value && PyErr_Occurred()) throw pybind11::error_already_set();
  } else {
    value = record.attr("get")(pybind11::handle(key.ptr()));
  }
  return value && value.is_none() ? pybind11::object() : value;
}

// `object.name`: AttributeError when it has none.
[[nodiscard]] inline pybind11::object Attribute(pybind11::handle object, const Key& name) {
  PyObject* value = PyObject_GetAttr(object.ptr(), name.ptr());
  if (!value) throw pybind11::error_already_set();
  return pybind11::reinterpret_steal<pybind11::object>(value);
}

[[nodiscard]] inline bool Truthy(pybind11::handle value) {
  const int answer = value ? PyObject_IsTrue(value.ptr()) : 0;
  if (answer < 0) throw pybind11::error_already_set();
  return answer == 1;
}

// `float(value)` for a number; TypeError for a text.
[[nodiscard]] inline double Real(pybind11::handle value) {
  if (PyFloat_CheckExact(value.ptr())) return PyFloat_AS_DOUBLE(value.ptr());
  const double number = PyFloat_AsDouble(value.ptr());
  if (number == -1.0 && PyErr_Occurred()) throw pybind11::error_already_set();
  return number;
}

// `float(value)`, which also takes a number written as text; nothing when it is no number.
[[nodiscard]] inline std::optional<double> RealFrom(pybind11::handle value) {
  const auto number = pybind11::reinterpret_steal<pybind11::object>(PyNumber_Float(value.ptr()));
  if (number) return PyFloat_AS_DOUBLE(number.ptr());
  const bool no_number = PyErr_ExceptionMatches(PyExc_TypeError) || PyErr_ExceptionMatches(PyExc_ValueError);
  if (!no_number) throw pybind11::error_already_set();
  PyErr_Clear();
  return std::nullopt;
}

[[nodiscard]] inline std::string_view Text(pybind11::handle value) {
  Py_ssize_t size = 0;
  const char* text = PyUnicode_AsUTF8AndSize(value.ptr(), &size);
  if (!text) throw pybind11::error_already_set();
  return {text, static_cast<std::size_t>(size)};
}

// The items of a list or a tuple where they are; of anything else that can be walked, in a new list.
class Items {
 public:
  explicit Items(pybind11::handle source)
      : items_(pybind11::reinterpret_steal<pybind11::object>(PySequence_Fast(source.ptr(), "a list is needed"))) {
    if (!items_) throw pybind11::error_already_set();
  }
  [[nodiscard]] std::size_t Size() const { return static_cast<std::size_t>(PySequence_Fast_GET_SIZE(items_.ptr())); }
  // An IndexError when there are not so many.
  [[nodiscard]] pybind11::handle operator[](std::size_t index) const {
    if (index >= Size()) throw std::out_of_range("list index out of range");
    return PySequence_Fast_GET_ITEM(items_.ptr(), static_cast<Py_ssize_t>(index));
  }

 private:
  pybind11::object items_;
};

[[nodiscard]] inline std::vector<double> Reals(pybind11::handle list) {
  const Items items(list);
  std::vector<double> values(items.Size());
  for (std::size_t i = 0; i < values.size(); ++i) values[i] = Real(items[i]);
  return values;
}

// A number of a record that a calculation needs, and the member of its struct it belongs to.
template <typename Record>
struct NumberField {
  Key name;
  double Record::*member;
};

// Reads the numbers in the order they are listed, so the first one missing is the one a KeyError names.
template <typename Record>
void ReadNumbers(pybind11::handle source, std::type_identity_t<std::span<const NumberField<Record>>> fields, Record& record) {
  for (const auto& [name, member] : fields) record.*member = Real(Field(source, name));
}

}  // namespace aerodt::communication::python

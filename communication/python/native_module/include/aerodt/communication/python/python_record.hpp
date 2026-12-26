#pragma once

// A value of the caller's dicts and lists, read where it is.
//
// It answers what records::Json answers (Find, At, Size, Truthy, IsText, AsReal, ...). A reader written as a template over
// "a record" therefore reads a Json that came from a file and a dict of Python alike, and a layout of some thousand values
// is not copied for a calculation that wants forty of them. Only while the call lasts, and only with the GIL.

#include <pybind11/pybind11.h>

#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::communication::python {

// The name of a field as Python text, made once and kept for good.
[[nodiscard]] inline PyObject* FieldName(std::string_view name) {
  struct Hash {
    using is_transparent = void;
    std::size_t operator()(std::string_view text) const { return std::hash<std::string_view>()(text); }
  };
  static std::unordered_map<std::string, PyObject*, Hash, std::equal_to<>> names;
  if (const auto known = names.find(name); known != names.end()) return known->second;
  PyObject* const text = PyUnicode_InternFromString(std::string(name).c_str());
  if (!text) throw pybind11::error_already_set();
  names.emplace(name, text);
  return text;
}

class PythonRecord {
 public:
  explicit PythonRecord(pybind11::handle value) : value_(value.ptr()) {}

  // The member of a dict, None included; nothing when it is not there.
  [[nodiscard]] std::optional<PythonRecord> Find(std::string_view name) const {
    if (!PyDict_Check(value_)) Refuse("a record");
    PyObject* const found = PyDict_GetItemWithError(value_, FieldName(name));
    if (!found && PyErr_Occurred()) throw pybind11::error_already_set();
    return found ? std::optional(PythonRecord(found)) : std::nullopt;
  }
  [[nodiscard]] PythonRecord At(std::string_view name) const {
    const auto found = Find(name);
    if (!found) throw foundation::records::MissingField(std::string(name));
    return *found;
  }
  [[nodiscard]] PythonRecord At(std::size_t index) const {
    if (index >= Size()) throw std::out_of_range("list index out of range");
    const auto at = static_cast<Py_ssize_t>(index);
    return PythonRecord(PyList_Check(value_) ? PyList_GET_ITEM(value_, at) : PyTuple_GET_ITEM(value_, at));
  }
  // Of a list or a tuple.
  [[nodiscard]] std::size_t Size() const {
    if (PyList_Check(value_)) return static_cast<std::size_t>(PyList_GET_SIZE(value_));
    if (PyTuple_Check(value_)) return static_cast<std::size_t>(PyTuple_GET_SIZE(value_));
    Refuse("a list");
  }

  [[nodiscard]] pybind11::handle Value() const { return value_; }
  [[nodiscard]] pybind11::object Share() const { return pybind11::reinterpret_borrow<pybind11::object>(value_); }
  [[nodiscard]] bool IsNull() const { return value_ == Py_None; }
  [[nodiscard]] bool IsBool() const { return PyBool_Check(value_); }
  [[nodiscard]] bool IsInteger() const { return PyLong_Check(value_) && !PyBool_Check(value_); }
  [[nodiscard]] bool IsReal() const { return PyFloat_Check(value_); }
  [[nodiscard]] bool IsText() const { return PyUnicode_Check(value_); }
  [[nodiscard]] bool IsRecord() const { return PyDict_Check(value_); }
  [[nodiscard]] bool Truthy() const {
    const int answer = PyObject_IsTrue(value_);
    if (answer < 0) throw pybind11::error_already_set();
    return answer == 1;
  }

  [[nodiscard]] bool AsBool() const { return value_ == Py_True; }
  [[nodiscard]] std::int64_t AsInteger() const {
    const long long number = PyLong_AsLongLong(value_);
    if (number == -1 && PyErr_Occurred()) throw pybind11::error_already_set();
    return number;
  }
  [[nodiscard]] double AsReal() const {
    if (PyFloat_Check(value_)) return PyFloat_AS_DOUBLE(value_);
    const double number = PyFloat_AsDouble(value_);
    if (number == -1.0 && PyErr_Occurred()) throw pybind11::error_already_set();
    return number;
  }
  // As long as the Python text lives.
  [[nodiscard]] std::string_view AsText() const {
    if (!PyUnicode_Check(value_)) Refuse("a text");
    Py_ssize_t size = 0;
    const char* const text = PyUnicode_AsUTF8AndSize(value_, &size);
    if (!text) throw pybind11::error_already_set();
    return {text, static_cast<std::size_t>(size)};
  }

 private:
  [[noreturn]] void Refuse(const char* expected) const {
    throw pybind11::type_error(std::string(expected) + " was expected, not " + Py_TYPE(value_)->tp_name);
  }

  PyObject* value_;
};

}  // namespace aerodt::communication::python

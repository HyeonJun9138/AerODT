#pragma once

// Members of a Python dictionary by names written where they are used, for a binding that needs a few fields of a large
// record. Converting the record (record_casters.hpp) would also walk everything the calculation never reads.
//
//   const py::handle values = Member<"values">(sensor);                     // a KeyError when it is missing
//   if (const py::handle deck = MemberIf<"surface_reference">(packet)) ...  // nothing when it is missing
//
// A member that is None is there. direct_values.hpp reads the values themselves, and its `FieldIf` takes None for missing.
// `TextIf` and `GivenSettings` read what nobody has checked yet.

#include <pybind11/pybind11.h>

#include <algorithm>
#include <cstddef>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/record_casters.hpp"

namespace aerodt::communication::python {

// A name written in the program.
template <std::size_t kSize>
struct MemberName {
  char text[kSize]{};
  consteval MemberName(const char (&name)[kSize]) { std::copy_n(name, kSize, text); }
};

template <MemberName kName>
[[nodiscard]] const Key& KeyOf() {
  static const Key key(kName.text);
  return key;
}

// `record.get(name)`, but nothing instead of None when the member is not there.
template <MemberName kName>
[[nodiscard]] pybind11::handle MemberIf(pybind11::handle record) {
  if (!PyDict_Check(record.ptr())) throw pybind11::type_error(std::string("a record expected for '") + kName.text + "'");
  PyObject* const value = PyDict_GetItemWithError(record.ptr(), KeyOf<kName>().ptr());
  if (!value && PyErr_Occurred()) throw pybind11::error_already_set();
  return value;
}

// `record[name]`.
template <MemberName kName>
[[nodiscard]] pybind11::handle Member(pybind11::handle record) {
  const pybind11::handle value = MemberIf<kName>(record);
  if (!value) {
    PyErr_SetObject(PyExc_KeyError, KeyOf<kName>().ptr());
    throw pybind11::error_already_set();
  }
  return value;
}

// A text, for as long as `value` lives. Nothing when it is something else, or has half a character in it (JSON can carry
// one), which no name in the program has.
[[nodiscard]] inline std::optional<std::string_view> TextIf(pybind11::handle value) {
  if (!PyUnicode_Check(value.ptr())) return std::nullopt;
  Py_ssize_t size = 0;
  const char* const text = PyUnicode_AsUTF8AndSize(value.ptr(), &size);
  if (text) return std::string_view(text, static_cast<std::size_t>(size));
  PyErr_Clear();
  return std::nullopt;
}

// The settings that an operator sends, for a calculation that checks them and names the one it refuses. A value that is
// neither a number nor a switch becomes null, and so does the whole when it is no dictionary of names.
[[nodiscard]] inline foundation::records::Json GivenSettings(pybind11::handle settings) {
  using foundation::records::Json;
  if (!PyDict_Check(settings.ptr())) return Json();
  Json::Record record;
  for (const auto& [key, value] : pybind11::reinterpret_borrow<pybind11::dict>(settings)) {
    const auto name = TextIf(key);
    if (!name) return Json();
    const bool readable = PyBool_Check(value.ptr()) || PyLong_Check(value.ptr()) || PyFloat_Check(value.ptr());
    record.Append(std::string(*name), readable ? ToJson(value) : Json());
  }
  return Json(std::move(record));
}

}  // namespace aerodt::communication::python

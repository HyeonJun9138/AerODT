#pragma once

// Texts of people and files as they are, and refusals with all their words.

#include <pybind11/pybind11.h>

#include <exception>
#include <string>

#include "aerodt/communication/python/record_casters.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/text/refusal.hpp"

namespace aerodt::communication::python {

// A text of a file may hold half a character (a lone surrogate): it passes in its three-byte form.
[[nodiscard]] inline std::string AnyText(pybind11::handle value) {
  Py_ssize_t size = 0;
  if (const char* const text = PyUnicode_AsUTF8AndSize(value.ptr(), &size)) return {text, static_cast<std::size_t>(size)};
  if (!PyErr_ExceptionMatches(PyExc_UnicodeEncodeError)) throw pybind11::error_already_set();
  PyErr_Clear();
  const auto bytes =
      pybind11::reinterpret_steal<pybind11::bytes>(PyUnicode_AsEncodedString(value.ptr(), "utf-8", "surrogatepass"));
  if (!bytes) throw pybind11::error_already_set();
  return std::string(bytes);
}

// Called by every binding whose calculation throws a Refusal: it reaches Python as a ValueError with every character of its
// words, also a NUL and half a character.
inline void TranslateRefusals() {
  static const bool done = [] {
    pybind11::register_local_exception_translator([](std::exception_ptr pointer) {
      try {
        if (pointer) std::rethrow_exception(pointer);
      } catch (const foundation::text::Refusal& refusal) {
        PyErr_SetObject(PyExc_ValueError, FromJson(foundation::records::Json(refusal.Words())).ptr());
      }
    });
    return true;
  }();
  (void)done;
}

// None and no value at all are an empty text.
[[nodiscard]] inline std::string TextOrEmpty(pybind11::handle value) {
  return value && !value.is_none() ? AnyText(value) : std::string();
}

}  // namespace aerodt::communication::python

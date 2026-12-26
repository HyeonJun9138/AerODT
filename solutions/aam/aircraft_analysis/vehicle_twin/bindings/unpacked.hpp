#pragma once

// `a, b, c = value` and `float` arguments for the bindings of this folder, with the errors Python gives.

#include <pybind11/pybind11.h>

#include <array>
#include <cstddef>
#include <stdexcept>
#include <string>

namespace aerodt::solutions::aam::aircraft_analysis {

template <std::size_t Count>
[[nodiscard]] std::array<pybind11::object, Count> Unpacked(pybind11::handle value) {
  std::array<pybind11::object, Count> items;
  std::size_t found = 0;
  for (const pybind11::handle item : value) {
    if (found == Count) throw std::invalid_argument("too many values to unpack (expected " + std::to_string(Count) + ")");
    items[found++] = pybind11::reinterpret_borrow<pybind11::object>(item);
  }
  if (found < Count) {
    throw std::invalid_argument("not enough values to unpack (expected " + std::to_string(Count) + ", got " +
                                std::to_string(found) + ")");
  }
  return items;
}

// Any number; anything else is a TypeError.
[[nodiscard]] inline double RealOf(pybind11::handle value) {
  const double number = PyFloat_AsDouble(value.ptr());
  if (number == -1.0 && PyErr_Occurred()) throw pybind11::error_already_set();
  return number;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis

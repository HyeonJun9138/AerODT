#pragma once

// Readings of the VDT twin as Python sees them.

#include <pybind11/pybind11.h>

#include <string_view>

namespace aerodt::engine::dynamics::vdt {

// What a struct of readings names in its ForEach, in that order, under the names of the delivery.
template <typename Readings>
[[nodiscard]] pybind11::dict AsDict(const Readings& readings) {
  pybind11::dict result;
  readings.ForEach([&](std::string_view name, const auto& value) { result[pybind11::str(name.data(), name.size())] = value; });
  return result;
}

}  // namespace aerodt::engine::dynamics::vdt

#pragma once

// What a designer chooses for a trial, as Python has it: a dict from the request of the screen, with the names used there.

#include <pybind11/pybind11.h>

#include <array>
#include <limits>
#include <optional>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/trials.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

struct OptionName {
  communication::python::Key name;
  std::optional<double> TrialOptions::* option;
};
inline const std::array<OptionName, 10>& OptionNames() {
  using communication::python::Key;
  static const std::array<OptionName, 10> names{{{Key("height"), &TrialOptions::height_m},
                                                 {Key("temp"), &TrialOptions::temperature_c},
                                                 {Key("elevation"), &TrialOptions::elevation_m},
                                                 {Key("wind_speed_mps"), &TrialOptions::wind_speed_mps},
                                                 {Key("wind_azimuth_deg"), &TrialOptions::wind_azimuth_deg},
                                                 {Key("wind_elevation_deg"), &TrialOptions::wind_elevation_deg},
                                                 {Key("wind"), &TrialOptions::crosswind_mps},
                                                 {Key("motor"), &TrialOptions::motor},
                                                 {Key("speed"), &TrialOptions::speed_mps},
                                                 {Key("alpha"), &TrialOptions::alpha_deg}}};
  return names;
}

// `record.get(name)`; an empty handle when it is not there, and None for None.
[[nodiscard]] inline pybind11::handle MemberOf(const pybind11::dict& record, const communication::python::Key& name) {
  PyObject* const value = PyDict_GetItemWithError(record.ptr(), name.ptr());
  if (!value && PyErr_Occurred()) throw pybind11::error_already_set();
  return value;
}

// NaN for what is no number, a bool included: every choice refuses it, and only when it is asked for.
[[nodiscard]] inline double NumberOrNan(pybind11::handle value) {
  if (PyFloat_CheckExact(value.ptr())) return PyFloat_AS_DOUBLE(value.ptr());
  if (PyLong_CheckExact(value.ptr())) {
    const double number = PyLong_AsDouble(value.ptr());
    if (number != -1. || !PyErr_Occurred()) return number;
    PyErr_Clear();  // too large for a double
  }
  return std::numeric_limits<double>::quiet_NaN();
}

[[nodiscard]] inline TrialOptions OptionsFrom(const pybind11::dict& record) {
  TrialOptions options;
  for (const auto& [name, option] : OptionNames()) {
    if (const pybind11::handle value = MemberOf(record, name)) options.*option = NumberOrNan(value);
  }
  return options;
}

// Only what was chosen.
[[nodiscard]] inline pybind11::dict RecordOf(const TrialOptions& options) {
  pybind11::dict record;
  for (const auto& [name, option] : OptionNames()) {
    if (options.*option) record[pybind11::handle(name.ptr())] = *(options.*option);
  }
  return record;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis

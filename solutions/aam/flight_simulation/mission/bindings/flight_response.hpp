#pragma once

// The FlightResponse of flight_forecast.py as the calculation has it.

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/solutions/aam/flight_simulation/flight_forecast.hpp"

namespace aerodt::solutions::aam::flight_simulation {

[[nodiscard]] inline FlightResponse ResponseFrom(const py::object& source) {
  const auto read = [&source](const char* name) { return communication::python::Real(source.attr(name)); };
  return {.acceleration_mps2 = read("acceleration_mps2"),
          .brake_mps2 = read("brake_mps2"),
          .vertical_mps2 = read("vertical_mps2"),
          .yaw_acceleration_deg_s2 = read("yaw_acceleration_deg_s2"),
          .max_tilt_deg = read("max_tilt_deg"),
          .response_s = read("response_s"),
          .velocity_s = read("velocity_s"),
          .attitude_s = read("attitude_s"),
          .drag_per_s = read("drag_per_s"),
          .drag_per_m = read("drag_per_m"),
          .climb_s = read("climb_s"),
          .heading_radps = read("heading_radps"),
          .heading_damping = read("heading_damping")};
}

}  // namespace aerodt::solutions::aam::flight_simulation

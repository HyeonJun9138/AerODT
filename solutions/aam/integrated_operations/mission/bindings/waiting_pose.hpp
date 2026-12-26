#pragma once

// A pose in the mailbox, read from what a cockpit sent and shown again under the same names.

#include <array>
#include <cmath>
#include <cstddef>
#include <exception>
#include <optional>
#include <string>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/pilot_pose.hpp"
#include "aerodt/solutions/aam/mission/pilot_mailbox.hpp"

namespace aerodt::solutions::aam::mission {

// What cannot be read makes a pose that nobody applies; it still takes the place of the one before.
[[nodiscard]] inline WaitingPose ReadWaitingPose(const py::dict& given) {
  namespace python = communication::python;
  WaitingPose waiting;
  try {
    constexpr std::array kNames{"latitude", "longitude", "altitude", "heading", "step", "airborne", "speed_mps", "telemetry",
                                "contact_heights"};
    std::array<py::object, kNames.size()> values;
    std::size_t known = 0;
    for (std::size_t i = 0; i < kNames.size(); ++i) {
      values[i] = given.attr("get")(kNames[i]);
      known += given.contains(kNames[i]) ? 1 : 0;
    }
    const auto number = [&values](std::size_t i) { return values[i].cast<std::optional<double>>(); };
    waiting.pose.step_s = number(4);  // first: it counts for the next pose also when this one is of no use
    waiting.usable = known == given.size() && given.contains(kNames[0]) && given.contains(kNames[1]) && given.contains(kNames[2]);
    if (waiting.usable)
      waiting.pose = python::PoseOf(values[0], values[1], values[2], number(3), waiting.pose.step_s, values[5], number(6),
                                    values[7], values[8]);
  } catch (const std::exception&) {
    waiting.usable = false;
  }
  return waiting;
}

// Only what has a value.
[[nodiscard]] inline py::dict DictOf(const WaitingPose& waiting) {
  const auto& pose = waiting.pose;
  py::dict values;
  const auto put = [](py::dict& to, const char* name, const auto& value) {
    if (value) to[name] = py::cast(*value);
  };
  const auto coordinate = [&values](const char* name, double value) {
    if (!std::isnan(value)) values[name] = value;
  };
  if (waiting.usable) {
    coordinate("latitude", pose.place.latitude_deg);
    coordinate("longitude", pose.place.longitude_deg);
    coordinate("altitude", pose.place.altitude_m);
  }
  put(values, "heading", pose.heading_deg);
  put(values, "step", pose.step_s);
  put(values, "airborne", pose.airborne);
  put(values, "speed_mps", pose.speed_mps);
  py::dict measured;
  put(measured, "pitch_deg", pose.measured.pitch_deg);
  put(measured, "roll_deg", pose.measured.roll_deg);
  put(measured, "tilt_deg", pose.measured.tilt_deg);
  put(measured, "rotor_radps", pose.measured.rotor_radps);
  put(measured, "control_surface_deg", pose.measured.control_surface_deg);
  put(measured, "velocity_ned_mps", pose.measured.velocity_ned_mps);
  if (!measured.empty()) values["telemetry"] = measured;
  if (pose.contact_heights) {
    py::dict heights;
    for (const auto& [vertiport, height] : *pose.contact_heights) heights[py::str(vertiport)] = height;
    values["contact_heights"] = heights;
  }
  return values;
}

}  // namespace aerodt::solutions::aam::mission

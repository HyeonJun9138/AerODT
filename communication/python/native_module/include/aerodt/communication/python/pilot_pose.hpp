#pragma once

// What a cockpit sends of its aircraft: where it is and what it measures. The numbers came from a browser, so anything may be
// among them, and what is no number counts as not known.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <array>
#include <cmath>
#include <cstddef>
#include <limits>
#include <optional>
#include <string>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/simulation/manual_takeover.hpp"

namespace aerodt::communication::python {

// Not a number for None, a bool, a text.
[[nodiscard]] inline double NumberOrNothing(pybind11::handle value) {
  if (PyBool_Check(value.ptr()) || !(PyFloat_Check(value.ptr()) || PyLong_Check(value.ptr())))
    return std::numeric_limits<double>::quiet_NaN();
  const double number = PyFloat_AsDouble(value.ptr());
  if (number == -1.0 && PyErr_Occurred()) throw pybind11::error_already_set();
  return number;
}
[[nodiscard]] inline std::optional<double> FiniteOrNothing(pybind11::handle value) {
  const double number = NumberOrNothing(value);
  return std::isfinite(number) ? std::optional(number) : std::nullopt;
}
// All of them, or nothing.
template <std::size_t kCount>
[[nodiscard]] std::optional<std::array<double, kCount>> FiniteOnes(pybind11::handle value) {
  if (!(PyList_Check(value.ptr()) || PyTuple_Check(value.ptr())) || pybind11::len(value) != kCount) return std::nullopt;
  std::array<double, kCount> numbers;
  for (std::size_t at = 0; at < kCount; ++at) {
    const auto number = FiniteOrNothing(value[pybind11::int_(at)]);
    if (!number) return std::nullopt;
    numbers[at] = *number;
  }
  return numbers;
}

// {vertiport: height}; None is an empty one.
[[nodiscard]] inline engine::simulation::ContactHeights HeightsOf(pybind11::handle given) {
  engine::simulation::ContactHeights heights;
  if (given.is_none()) return heights;
  for (const auto& [vertiport, height] : pybind11::dict(pybind11::reinterpret_borrow<pybind11::object>(given)))
    if (PyUnicode_Check(vertiport.ptr())) heights.Set(vertiport.cast<std::string>(), NumberOrNothing(height));
  return heights;
}

[[nodiscard]] inline engine::simulation::manual_takeover::MeasuredChannels ChannelsOf(const pybind11::object& telemetry) {
  static const Key kPitch("pitch_deg"), kRoll("roll_deg"), kTilt("tilt_deg"), kRotor("rotor_radps"),
      kSurfaces("control_surface_deg"), kVelocity("velocity_ned_mps");
  engine::simulation::manual_takeover::MeasuredChannels measured;
  if (!Truthy(telemetry)) return measured;
  const auto number = [&telemetry](const Key& name) {
    const pybind11::object value = FieldIf(telemetry, name);
    return value ? FiniteOrNothing(value) : std::nullopt;
  };
  measured.pitch_deg = number(kPitch);
  measured.roll_deg = number(kRoll);
  measured.tilt_deg = number(kTilt);
  measured.rotor_radps = number(kRotor);
  if (const pybind11::object surfaces = FieldIf(telemetry, kSurfaces)) measured.control_surface_deg = FiniteOnes<4>(surfaces);
  measured.sent_velocity = telemetry.contains(pybind11::handle(kVelocity.ptr()));  // also as None
  if (const pybind11::object velocity = FieldIf(telemetry, kVelocity)) measured.velocity_ned_mps = FiniteOnes<3>(velocity);
  return measured;
}

// The arguments of manual_takeover.place. Throws for what cannot be converted.
[[nodiscard]] inline engine::simulation::manual_takeover::ManualPose PoseOf(
    const pybind11::object& latitude, const pybind11::object& longitude, const pybind11::object& altitude,
    std::optional<double> heading, std::optional<double> step, const pybind11::object& airborne, std::optional<double> speed_mps,
    const pybind11::object& telemetry, const pybind11::object& contact_heights) {
  const auto coordinate = [](const pybind11::object& value) {
    return value.is_none() ? std::numeric_limits<double>::quiet_NaN() : Real(value);
  };
  engine::simulation::manual_takeover::ManualPose pose{
      .place = {coordinate(latitude), coordinate(longitude), coordinate(altitude)},
      .heading_deg = heading,
      .step_s = step,
      .speed_mps = speed_mps,
      .measured = ChannelsOf(telemetry)};
  if (!airborne.is_none()) pose.airborne = Truthy(airborne);
  if (!contact_heights.is_none()) pose.contact_heights = HeightsOf(contact_heights);
  return pose;
}

}  // namespace aerodt::communication::python

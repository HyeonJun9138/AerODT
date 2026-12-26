#pragma once

// The records of a landing approach as Python has them: the pose, the conditions and what the simulation knows of the deck.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <string>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/contracts/landing_assist.hpp"
#include "aerodt/engine/simulation/landing_assist/scene.hpp"
#include "aerodt/engine/simulation/landing_assist/sensors.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::communication::python {

[[nodiscard]] inline pybind11::dict ToDict(const engine::contracts::LandingPose& pose) {
  using namespace pybind11::literals;
  return pybind11::dict("t"_a = pose.t, "x"_a = pose.x, "y"_a = pose.y, "z"_a = pose.z, "vx"_a = pose.vx, "vy"_a = pose.vy,
                        "vz"_a = pose.vz, "yaw_deg"_a = pose.yaw_deg, "pitch_deg"_a = pose.pitch_deg,
                        "roll_deg"_a = pose.roll_deg, "phase"_a = NameOf(pose.phase), "grounded"_a = pose.grounded);
}

// Where the vehicle is and how it is turned; the rest of the record is not asked for.
[[nodiscard]] inline engine::contracts::LandingPose PlaceOf(const pybind11::handle& record) {
  static const Key kX("x"), kY("y"), kZ("z"), kYaw("yaw_deg"), kPitch("pitch_deg"), kRoll("roll_deg");
  engine::contracts::LandingPose pose;
  pose.x = Real(Field(record, kX));
  pose.y = Real(Field(record, kY));
  pose.z = Real(Field(record, kZ));
  pose.yaw_deg = Real(Field(record, kYaw));
  pose.pitch_deg = Real(Field(record, kPitch));
  pose.roll_deg = Real(Field(record, kRoll));
  return pose;
}

[[nodiscard]] inline engine::simulation::landing_assist::Conditions ConditionsOf(const pybind11::handle& given) {
  engine::simulation::landing_assist::Conditions conditions;
  conditions.fog = given.attr("fog").cast<double>();
  conditions.dust = given.attr("dust").cast<double>();
  conditions.rain = given.attr("rain").cast<double>();
  conditions.faults = given.attr("faults").cast<std::vector<std::string>>();
  conditions.latency_s = given.attr("latency_s").cast<double>();
  conditions.link_lost = Truthy(given.attr("link_lost"));
  return conditions;
}

[[nodiscard]] inline pybind11::dict ToDict(const engine::simulation::landing_assist::TruthObject& item) {
  using namespace pybind11::literals;
  return pybind11::dict("id"_a = item.id, "class"_a = NameOf(item.kind), "label"_a = item.label, "x"_a = item.pose.x,
                        "y"_a = item.pose.y, "z"_a = item.pose.z, "yaw_deg"_a = foundation::numeric::Degrees(item.pose.yaw_rad),
                        "length_m"_a = item.extent.length_m, "width_m"_a = item.extent.width_m,
                        "height_m"_a = item.extent.top_m, "vx"_a = item.pose.vx, "vy"_a = item.pose.vy,
                        "known"_a = item.known, "on_deck"_a = item.on_deck);
}

}  // namespace aerodt::communication::python

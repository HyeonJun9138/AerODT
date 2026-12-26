#pragma once

// A wheel of the VDT delivery (vendor/dynamic/physic/gear.py): a point with a spring, a damper and friction, on level ground at
// NED zero.

#include <optional>
#include <string>

#include "aerodt/engine/dynamics/vdt/vdt_body_motion.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_mass_and_loads.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

// One row of 6_landing_gear.csv.
struct LandingGear {
  std::string name;
  foundation::math::Vector3 position_body_m;  // from the centre of gravity
  double spring_n_per_m{};
  double compression_damping_n_s_per_m{};
  double rebound_damping_n_s_per_m{};
  double static_friction{};
  double dynamic_friction{};  // the delivery reads it and slides with the static one all the same

  // What the ground does to the aircraft through this wheel in a step of `step_s`. Nothing while the wheel is in the air.
  [[nodiscard]] std::optional<BodyLoads> Reaction(const BodyMotion& motion, const AttitudeTurn& turn, double step_s) const;
};

}  // namespace aerodt::engine::dynamics::vdt

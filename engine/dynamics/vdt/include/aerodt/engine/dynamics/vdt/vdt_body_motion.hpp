#pragma once

// How an aircraft of the VDT delivery moves. Body axes point forward, right and down from its centre of gravity, the axes over
// the ground north, east and down.

#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

// The twelve states of the rigid body. Their rates of change have the same shape.
struct BodyMotion {
  foundation::math::Vector3 velocity_body_mps;  // over the ground
  foundation::math::Vector3 rates_radps;        // about the body axes
  foundation::math::Vector3 attitude_rad;       // roll, pitch, yaw, never brought back into one turn
  foundation::math::Vector3 position_ned_m;     // from the origin of the flight

  // Under the names of the delivery and in its order: take(name, value).
  template <typename Take>
  void ForEach(Take&& take) const {
    take("u", velocity_body_mps.x);
    take("v", velocity_body_mps.y);
    take("w", velocity_body_mps.z);
    take("p", rates_radps.x);
    take("q", rates_radps.y);
    take("r", rates_radps.z);
    take("phi", attitude_rad.x);
    take("theta", attitude_rad.y);
    take("psi", attitude_rad.z);
    take("x", position_ned_m.x);
    take("y", position_ned_m.y);
    take("z", position_ned_m.z);
  }
};

[[nodiscard]] constexpr BodyMotion operator+(const BodyMotion& a, const BodyMotion& b) {
  return {a.velocity_body_mps + b.velocity_body_mps, a.rates_radps + b.rates_radps, a.attitude_rad + b.attitude_rad,
          a.position_ned_m + b.position_ned_m};
}

[[nodiscard]] constexpr BodyMotion operator*(double factor, const BodyMotion& motion) {
  return {factor * motion.velocity_body_mps, factor * motion.rates_radps, factor * motion.attitude_rad,
          factor * motion.position_ned_m};
}

// The turn between body axes and north, east, down, with the sines and cosines it is made of.
struct AttitudeTurn {
  // Throws std::domain_error for an infinite angle, as the delivery's sine does. This is where a flight that has gone out of
  // bounds stops.
  explicit AttitudeTurn(const foundation::math::Vector3& attitude_rad);

  double sin_roll{};
  double cos_roll{};
  double sin_pitch{};
  double cos_pitch{};
  foundation::math::Matrix3 body_to_ned;

  [[nodiscard]] foundation::math::Vector3 ToNed(const foundation::math::Vector3& body) const;
  [[nodiscard]] foundation::math::Vector3 ToBody(const foundation::math::Vector3& ned) const;
};

}  // namespace aerodt::engine::dynamics::vdt

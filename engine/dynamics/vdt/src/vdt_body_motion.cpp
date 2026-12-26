#include "aerodt/engine/dynamics/vdt/vdt_body_motion.hpp"

#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/math/fused_products.hpp"

namespace aerodt::engine::dynamics::vdt {

using foundation::math::Vector3;

AttitudeTurn::AttitudeTurn(const Vector3& attitude_rad) {
  const auto& [roll, pitch, yaw] = attitude_rad;
  if (std::isinf(roll) || std::isinf(pitch) || std::isinf(yaw)) throw std::domain_error("math domain error");
  cos_roll = std::cos(roll);
  sin_roll = std::sin(roll);
  cos_pitch = std::cos(pitch);
  sin_pitch = std::sin(pitch);
  const double cos_yaw = std::cos(yaw);
  const double sin_yaw = std::sin(yaw);
  body_to_ned = {{{
      cos_yaw * cos_pitch,
      -sin_yaw * cos_roll + cos_yaw * sin_pitch * sin_roll,
      sin_yaw * sin_roll + cos_yaw * sin_pitch * cos_roll,
      sin_yaw * cos_pitch,
      cos_yaw * cos_roll + sin_yaw * sin_pitch * sin_roll,
      -cos_yaw * sin_roll + sin_yaw * sin_pitch * cos_roll,
      -sin_pitch,
      cos_pitch * sin_roll,
      cos_pitch * cos_roll,
  }}};
}

Vector3 AttitudeTurn::ToNed(const Vector3& body) const { return foundation::math::FusedProduct(body_to_ned, body); }

Vector3 AttitudeTurn::ToBody(const Vector3& ned) const { return foundation::math::TransposedProduct(body_to_ned, ned); }

}  // namespace aerodt::engine::dynamics::vdt

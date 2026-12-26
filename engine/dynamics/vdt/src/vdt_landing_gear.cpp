#include "aerodt/engine/dynamics/vdt/vdt_landing_gear.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::vdt {

using foundation::math::Vector3;
using foundation::numeric::MinOf;

std::optional<BodyLoads> LandingGear::Reaction(const BodyMotion& motion, const AttitudeTurn& turn, double step_s) const {
  const double depth_m = motion.position_ned_m.z + turn.ToNed(position_body_m).z;
  if (depth_m <= 0) return std::nullopt;

  const Vector3 velocity = turn.ToNed(motion.velocity_body_mps + motion.rates_radps.Cross(position_body_m));
  // No faster than the wheel could have got this deep within the step.
  const double sinking_mps = MinOf(velocity.z, depth_m / step_s);
  const double damping = sinking_mps >= 0 ? compression_damping_n_s_per_m : rebound_damping_n_s_per_m;
  // The ground only pushes.
  const double normal_n = MinOf(-spring_n_per_m * depth_m - damping * sinking_mps, 0.0);

  constexpr double kStandingMps = 1e-3;  // slower than this a wheel does not slide
  Vector3 force_ned{0.0, 0.0, normal_n};
  const double sliding_mps = std::sqrt(velocity.x * velocity.x + velocity.y * velocity.y);
  if (sliding_mps > kStandingMps) {
    const double drag_n = -static_friction * std::abs(normal_n);
    force_ned.x = drag_n * (velocity.x / sliding_mps);
    force_ned.y = drag_n * (velocity.y / sliding_mps);
  }
  const Vector3 force = turn.ToBody(force_ned);
  return BodyLoads{force, position_body_m.Cross(force)};
}

}  // namespace aerodt::engine::dynamics::vdt

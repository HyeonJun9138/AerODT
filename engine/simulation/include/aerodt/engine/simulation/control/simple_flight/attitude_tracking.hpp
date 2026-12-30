#pragma once

#include <cmath>
#include <numbers>

#include "aerodt/foundation/math/matrix3.hpp"

namespace aerodt::engine::simulation::control::simple_flight {
inline foundation::math::Vector3 TrackAttitude(const foundation::math::Matrix3& inertia,
    foundation::math::Vector3 angle_error, foundation::math::Vector3 reference_rates,
    foundation::math::Vector3 omega, double wn, double yaw_wn, double damping, double pitch_response = 1.) {
  const auto wrap = [](double angle) { return std::remainder(angle, 2 * std::numbers::pi); };
  const double pitch_wn = wn * pitch_response;
  const foundation::math::Vector3 alpha{
    wn*wn*wrap(angle_error.x) + 2*damping*wn*(reference_rates.x-omega.x),
    pitch_wn*pitch_wn*wrap(angle_error.y) + 2*damping*pitch_wn*(reference_rates.y-omega.y),
    yaw_wn*yaw_wn*wrap(angle_error.z) + 2*damping*yaw_wn*(reference_rates.z-omega.z)};
  return inertia * alpha + omega.Cross(inertia * omega);
}
}

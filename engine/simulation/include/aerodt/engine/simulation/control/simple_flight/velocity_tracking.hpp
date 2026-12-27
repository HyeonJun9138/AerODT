#pragma once

#include <algorithm>
#include <cmath>

#include "aerodt/engine/simulation/control/simple_flight/simple_flight_parameters.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::simulation::control::simple_flight {

// The acceleration towards the wanted velocity (NED). From course_limit_speed_mps on, fully from twice that speed, its
// horizontal limits hold along and across the way flown: a limit along each axis of the map turns hard braking into a bank to
// one side or the other, depending on the compass, and carries the aircraft past its bend.
[[nodiscard]] inline foundation::math::Vector3 TrackVelocity(const ModelBasedControlParameters& tuning,
                                                             const foundation::math::Vector3& wanted,
                                                             const foundation::math::Vector3& flown) {
  const auto within = [](double value, double limit) { return std::clamp(value, -limit, limit); };
  const double limit = tuning.horizontal_acceleration_limit_mps2;
  const double north = tuning.horizontal_velocity_gain_per_s * (wanted.x - flown.x);
  const double east = tuning.horizontal_velocity_gain_per_s * (wanted.y - flown.y);
  foundation::math::Vector3 acceleration{
      within(north, limit), within(east, limit),
      within(tuning.vertical_velocity_gain_per_s * (wanted.z - flown.z), tuning.vertical_acceleration_limit_mps2)};
  if (!(tuning.course_limit_speed_mps > 0.0)) return acceleration;
  const double speed = std::hypot(flown.x, flown.y);
  const double share = std::clamp(speed / tuning.course_limit_speed_mps - 1.0, 0.0, 1.0);
  if (share <= 0.0) return acceleration;
  const double ahead_x = flown.x / speed, ahead_y = flown.y / speed;
  const double along = within(north * ahead_x + east * ahead_y, limit);
  const double across = within(east * ahead_x - north * ahead_y,
                               tuning.turn_acceleration_limit_mps2 > 0.0 ? tuning.turn_acceleration_limit_mps2 : limit);
  acceleration.x += share * (along * ahead_x - across * ahead_y - acceleration.x);
  acceleration.y += share * (along * ahead_y + across * ahead_x - acceleration.y);
  return acceleration;
}

}  // namespace aerodt::engine::simulation::control::simple_flight

#pragma once
// What the controllers of the four control axes have in common.

#include <array>
#include <cmath>

#include "aerodt/engine/simulation/control/simple_flight/pid_controller.hpp"
#include "aerodt/engine/simulation/control/simple_flight/simple_flight_parameters.hpp"

namespace aerodt::engine::simulation::control::simple_flight {

inline constexpr double kPi = 3.141592653589793238462643383279502884;
inline constexpr double kTwoPi = 2.0 * kPi;

[[nodiscard]] inline std::array<PidController, kControlAxisCount> MakeControllers(
    const AxisPidGroup& group) {
  return {
      PidController(group.pid[0]), PidController(group.pid[1]),
      PidController(group.pid[2]), PidController(group.pid[3]),
  };
}

// Both angles into one turn, then the way round between them that is the shorter one.
inline void AdjustToMinimumDistance(double& measured, double& goal) {
  measured = std::fmod(measured, kTwoPi);
  goal = std::fmod(goal, kTwoPi);
  if (measured < 0.0) measured += kTwoPi;
  if (goal < 0.0) goal += kTwoPi;
  const double distance = measured - goal;
  if (distance > kPi) {
    measured -= kTwoPi;
  } else if (distance < -kPi) {
    goal -= kTwoPi;
  }
}

}  // namespace aerodt::engine::simulation::control::simple_flight

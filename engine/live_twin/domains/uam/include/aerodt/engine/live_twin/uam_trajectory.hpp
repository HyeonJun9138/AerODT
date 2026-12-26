#pragma once

// Bounded, deterministic UAM intent prediction. This does not run the pilot.
//
// Starts with measured velocity, approaches route guidance with bounded changes, and stops at the currently granted
// hold/terminal target. Far-future clearances, wind and controller responses are unknown; the result remains an estimate.

#include <optional>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/prediction.hpp"
#include "aerodt/engine/live_twin/observed_trajectory.hpp"

namespace aerodt::engine::live_twin {

inline constexpr double kUamMaxSeconds = 240.0;
inline constexpr double kUamLeadSeconds = 8.0;
inline constexpr int kUamMaxPoints = 300;
inline constexpr double kUamStepSeconds = 0.2;

// The path of the next `seconds`. Without an intent that belongs to this state, or in the air without a route, it is the
// observed velocity carried on for at most ten seconds, and says so. Nothing when there is nothing to start from.
//
// `intent` may be null. Two samples at the same clock value throw numeric::ZeroDivision.
[[nodiscard]] std::optional<Trajectory> UamTrajectory(const contracts::TwinEntity& entity, double seconds,
                                                      const contracts::UamPredictionIntent* intent = nullptr);

}  // namespace aerodt::engine::live_twin

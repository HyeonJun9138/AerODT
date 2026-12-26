#pragma once

// The numbers and small rules the parts of a flight by plan share.

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/route_obstacles.hpp"
#include "aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// How far ahead of the aircraft the building heights are read, in seconds of its ground speed: the height loop (0.45 per second)
// then reaches a rise as it arrives instead of a few seconds after.
inline constexpr double kHeightLookaheadS = 3.0;
// The height loop lags its reference even on a nominal reconversion. This much is reserved on the moving trajectory, leaving the
// deck and collision tests alone.
inline constexpr double kHeightTrackingReserveM = 1.5;
inline constexpr double kPlannedClearanceM = kClearanceM + kHeightTrackingReserveM;
// The wing-borne deceleration planned to reach the approach speed: the full-size aircraft slows near 0.6 m/s^2 on its drag, less
// while it comes down.
inline constexpr double kApproachDecelMps2 = 0.35;
// The wing-borne descent ends this many seconds before the braking point. Two were too few: the aircraft began the reconversion
// still sinking nose down, and a method that holds its entry attitude then sped up past the pad.
inline constexpr double kLevelBeforeBrakingS = 8.0;
// Ground-track gradient on the rotor-borne T4 arrival, at 5 m/s forward and 1.5 m/s down.
inline constexpr double kRotorDescentSlope = .3;

// From the reconversion to the touchdown.
[[nodiscard]] inline bool Arriving(flight_simulation::TestStage stage) {
  using flight_simulation::TestStage;
  return stage == TestStage::kRecover || stage == TestStage::kRotorDescent || stage == TestStage::kPadApproach ||
         stage == TestStage::kArrivalHover || stage == TestStage::kLand;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis

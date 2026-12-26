#pragma once

// The names of the parts of a flight, and how a tiltrotor flies right now: on its rotors, through the transition, or on
// the wing.
//
// One number decides the mode: where the rotors point. The plan says where they point through each stage, and a pilot
// that is actually flying reports where they are; reading the same number in both cases means a stage nobody thought to
// name still lands in the right mode, and a mode never disagrees with the tilt on screen.
//
// The thresholds are the shape of the flight, not a controller setting: a lift off the pad is flown on the rotors, a
// cruise is flown on the wing, and everything between the two is the transition. The vocabulary is here rather than in
// the simulation because the panel, the plan and the engine must all use one.

#include <optional>
#include <string_view>

namespace aerodt::models {

// The part of its flight an aircraft is in. kOther is a stage with a name this list does not have.
enum class FlightStage {
  kParked,
  kGateOut,
  kGateIn,
  kCharge,
  kBoarding,
  kAlighting,
  kTakeoff,
  kClimb,
  kCruise,
  kDescent,
  kHoldExit,
  kHold,
  kHoldReturn,
  kLanding,
  kManual,
  kOther,
};

[[nodiscard]] FlightStage StageOf(std::string_view name);
[[nodiscard]] std::string_view NameOf(FlightStage stage);  // "gate_out"; empty for kOther
// Standing on a deck is not a flight mode. These are the stages where the aircraft is on its wheels, whatever its rotors
// are doing.
[[nodiscard]] bool OnGround(FlightStage stage);

enum class FlightMode { kGround, kMultirotor, kTransition, kFixedWing };

[[nodiscard]] std::string_view NameOf(FlightMode mode);   // "fixed_wing"
[[nodiscard]] std::string_view LabelOf(FlightMode mode);  // the word on a screen

// Where the rotors have to point for the mode to have changed. Below the first the wing is doing nothing; above the
// second the rotors are.
inline constexpr double kRotorTiltDeg = 15.0;
inline constexpr double kWingTiltDeg = 75.0;

// Where the rotors point at the two ends of a stage, for a flight nobody is measuring; 0 is up, 90 is forward.
struct StageTilt {
  double start_deg{};
  double end_deg{};
};
[[nodiscard]] StageTilt TiltOf(FlightStage stage);

// Where the rotors point this far through a stage, when nobody measured it. `share` is 0 at the start of the stage and 1
// at its end. A stage this does not know is flown on the rotors, which is the safe reading: it is the mode an aircraft can
// hold anywhere.
[[nodiscard]] double TiltFor(FlightStage stage, double share = 1.0);

// The mode a stage is flown in, from the tilt when there is one. Given a measured tilt it is that tilt that decides, so
// what the panel says and what the model on screen is doing cannot come apart. Without one (or with NaN) the plan's tilt
// for the stage stands in.
[[nodiscard]] FlightMode ModeOf(FlightStage stage, std::optional<double> tilt_deg = std::nullopt, double share = 1.0);

}  // namespace aerodt::models

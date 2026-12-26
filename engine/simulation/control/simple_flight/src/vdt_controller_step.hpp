#pragma once

// What the parts of one control step pass on to each other. For the sources of the control law only.

#include <array>
#include <cmath>
#include <cstddef>
#include <stdexcept>

#include "aerodt/engine/control/vdt_controller.hpp"

namespace aerodt::engine::control {

inline constexpr double kGravity = 9.80665;

// The rotors that work together: the forward pair, the lift pair.
struct RotorPair {
  std::size_t first{};
  std::size_t second{};
};
inline constexpr RotorPair kForwardPair{0, 2};
inline constexpr RotorPair kLiftPair{1, 3};

// The same turn the shortest way round, at most half a circle to either side. Throws std::domain_error for an infinite one.
[[nodiscard]] inline double ShortestTurn(double angle_rad) {
  if (std::isinf(angle_rad)) throw std::domain_error("math domain error");
  return std::remainder(angle_rad, 2.0 * foundation::numeric::kPi);
}

struct Kp2Controller::Step {
  const Kp2Feedback& feedback;
  const RotorAuthority& rotors;
  double dt_s;
  TransitionState motion;

  double cos_roll{};
  double sin_roll{};
  double cos_pitch{};
  double sin_pitch{};
  double cos_yaw{};
  double sin_yaw{};

  TransitionSpeeds speeds;                  // in force, with the route's own ceiling
  const HandlingLimits* handling{nullptr};  // null in automatic flight
  bool manual_wing{false};                  // flown by hand on the wing
  bool guided_climb{false};                 // the climb of an automatic wing-borne flight is slewed
  bool transitioning{false};                // a conversion scenario runs
  double wind_north_mps{};                  // the prevailing wind the ground track follows
  double wind_east_mps{};

  // The velocity goal, from the command to what the limits leave of it.
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double turn_deg_s{};
  double speed_mps{0.0};  // through the air, with cruise requested or on an intermediate stage
  double fraction{0.0};   // of the speed corridor between the first tilting and the wing carrying
  double heading_rate_radps{};

  // Transfer the pedals from rotor yaw rate to aerodynamic sideslip as the nacelles move forward. Automatic guidance still
  // commands coordinated turns.
  double pedal_rate_deg_s{0.0};
  double pedal_share{0.0};
  double surface_share{0.0};  // of the lateral moments on the surfaces alone
  double turn_margin{1.0};

  // Accelerations asked for: along the heading, to its right, up.
  double along_mps2{};
  double side_mps2{};
  double up_mps2{};
  double acceleration_limit_mps2{};
  double braking_limit_mps2{};
  double ground_speed_mps{};     // without cruise
  double return_support{0.0};    // thrust to recover while the nacelles return under a sink
  bool shaping{true};            // ride-comfort slews act
  const Kp2LawProfile::ConversionSupport* support{nullptr};

  TiltReference tilt_target{};
  double tilt_rate_deg_s{};
  double sin_tilt{};
  double wing_blend{};

  AttitudeReference attitude{};
  double bank_rate_radps{0.0};
  double sideslip_rad{0.0};
  double body_yaw_rate_radps{};
  Vector3 torque_nm{};
};

// What each rotor makes at its highest thrust, and the yaw moment of its reaction torque alone.
struct Kp2Controller::RotorEffects {
  std::array<Wrench, kRotorCount> effects;
  RotorValues thrust_limit_n;
  RotorValues torque_yaw_nm;
};

// What each surface makes at its full travel, and where it can be at the end of the step.
struct Kp2Controller::SurfaceEffects {
  std::array<Wrench, models::kControlSurfaceCount> effects;
  TravelWindows windows;
};

struct Kp2Controller::SplitSolution {
  WrenchSolution wrench;
  double yaw_share{1.0};  // of the split for yaw that the solver asked for
};

}  // namespace aerodt::engine::control

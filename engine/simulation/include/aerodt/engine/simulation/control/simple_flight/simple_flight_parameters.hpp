#pragma once

#include <array>
#include <chrono>
#include <cstddef>
#include <optional>
#include <string>
#include <unordered_map>

#include "aerodt/engine/simulation/control/simple_flight/pid_controller.hpp"

namespace aerodt::engine::simulation::control::simple_flight {

// SimpleFlight uses four logical axes: roll/right, pitch/forward, yaw, and
// throttle/down. The XY swap is intentional and matches ProjectAirSim Axis4.
inline constexpr std::size_t kRollAxis = 0;
inline constexpr std::size_t kPitchAxis = 1;
inline constexpr std::size_t kYawAxis = 2;
inline constexpr std::size_t kThrottleAxis = 3;
inline constexpr std::size_t kControlAxisCount = 4;

struct AxisPidGroup {
  std::array<PidParameters, kControlAxisCount> pid{};
  std::array<double, kControlAxisCount> maximum{};
};

struct CascadeParameters {
  AxisPidGroup angle_rate;
  AxisPidGroup angle_level;
  AxisPidGroup position;
  AxisPidGroup velocity;
  double minimum_throttle{0.3};
};

struct ManualVerticalParameters {
  double velocity_p{};
  double velocity_i{};
  double position_p{};
  double acceleration_limit{};
  double command_acceleration{};
  double climb_speed{};
  double descent_speed{};
  double minimum_collective{0.02};
  double maximum_collective{0.35};
};

struct LiftPairSchedule {
  double forward_ramp_start_deg;
  double reverse_throttle_start_s;
  double reverse_throttle_ramp_s;
};

struct ManualControlParameters {
  // Disabled for the preserved 10 kg manual bridge.
  bool physical_attitude{};
  double collective_slew_per_s{0.15};
  double cruise_reference_speed_mps{80.0};
  double neutral_brake_gain_per_s{};
  double maximum_brake_angle_rad{};
  double wing_roll_response{1.0};
  double wing_pitch_response{1.0};
  std::optional<LiftPairSchedule> lift_pair;
};

// Physical-unit guidance settings; opt-in controller only, legacy gains untouched.
struct ModelBasedControlParameters {
  double horizontal_velocity_gain_per_s{0.35};
  double vertical_velocity_gain_per_s{0.8};
  double horizontal_acceleration_limit_mps2{2.5};
  // Above this speed the horizontal limit holds along and across the way flown; zero keeps it along the axes of the map.
  double course_limit_speed_mps{};
  // Across the way flown, where the airframe turns harder than it changes its speed; zero takes the same limit for both.
  double turn_acceleration_limit_mps2{};
  double vertical_acceleration_limit_mps2{3.0};
  double hover_attitude_frequency_radps{2.0};
  double wing_attitude_frequency_radps{0.7};
  double yaw_frequency_radps{1.0};
  double damping_ratio{1.0};
  double reference_rate_limit_radps{0.3};
  // When the rotors begin to tilt: by the speed over the ground (the automatic flights) or by the air over the wing. Against a
  // wind of 10 m/s the ground speed comes so late that the wing, still nose down on the rotors, pushes the aircraft 7 m down.
  bool transition_by_air_speed{false};
};
struct SimpleFlightParameters {
  ManualControlParameters manual_control;
  ModelBasedControlParameters model_based;
  ManualVerticalParameters manual_vertical;
  CascadeParameters multirotor;
  CascadeParameters fixed_wing;
  double fixed_wing_stall_speed_mps{7.5};
  double fixed_wing_forward_speed_mps{20.0};
  double fixed_wing_minimum_pitch_rad{};
  // Static airframe capability. A flight-mode request is supplied separately
  // on every controller update and must not be stored in the model package.
  bool fixed_wing_capable{};
  // Optional host startup envelope; zero preserves the legacy controller.
  double startup_initial_throttle{};
  std::chrono::nanoseconds startup_ramp{};
  std::chrono::nanoseconds transition_duration{std::chrono::seconds(5)};
  double rotor_assist_maximum_rad{};
  double rotor_assist_rate_radps{};
};

// Applies the legacy Params defaults first and then the JSONC parameter-map
// overrides. The returned value is the sole typed controller configuration
// stored by the native runtime.
[[nodiscard]] SimpleFlightParameters LoadSimpleFlightParameters(
    const std::unordered_map<std::string, double>& source_parameters,
    bool fixed_wing_capable);

}  // namespace aerodt::engine::simulation::control::simple_flight

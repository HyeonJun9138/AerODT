#pragma once

#include <numbers>
#include "../0.1.0/front_tiltrotor_config.hpp"

// Retain the validated research dynamics/gains; add the manual-input and
// physical ground-contact policy without modifying the 0.1.0 baseline.
inline void ApplyFrontTiltrotorOperationalConfig(
    aerodt::engine::runtime::UamRuntimeConfig& c) {
  ApplyFrontTiltrotorConfig(c);
  c.package_version = "0.2.0";
  c.controller_id = "front-tiltrotor-wrench-v3";
  // Simulated quarter-second run-up to rated speed, also used for braking.
  for (auto& hinge : c.tilts)
    hinge.parameters.maximum_acceleration_radps2 = hinge.parameters.maximum_rate_radps / .25;
  c.turn_lateral_acceleration_mps2 = 2.0;
  c.minimum_wing_turn_speed_mps = 32.0;
  c.hold_velocity_damping = 1.0;
  c.horizontal_braking_response_s = 6.0;
  c.front_tilt_control.rotor_supported_turn_tilt_rad = 25. * std::numbers::pi/180.;
  c.front_tilt_control.speed_hysteresis_mps = 2.0;
  c.front_tilt_control.reserve_aware_trim = true;
  c.front_tilt_control.turn_before_braking = true;
  c.simple_flight.model_based.course_limit_speed_mps = 6.0;
  c.front_tilt_control.measured_reserve_governor = true;
  c.front_tilt_control.transition_reserve_surface_ids = {"Elevator_actuator"};
  c.front_tilt_control.reserve_recovery_tilt_rad = std::numbers::pi/3;
  c.front_tilt_control.surface_recovery_use = .65;
  c.front_tilt_control.surface_recovery_hold_s = 2.;
  c.contact.physical_impulse_units = true;
  c.simple_flight.manual_control.physical_attitude = true;
  // Rate of the bank reference for hand flight, relative to route following.
  c.simple_flight.manual_control.wing_roll_response = 2.2;
  c.simple_flight.manual_control.wing_pitch_response = 2.6;
  c.simple_flight.manual_control.collective_slew_per_s = .3;
  c.simple_flight.manual_control.cruise_reference_speed_mps = 40;
  c.simple_flight.manual_control.neutral_brake_gain_per_s = .4;
  c.simple_flight.manual_control.maximum_brake_angle_rad = .14;
  c.simple_flight.manual_vertical.maximum_collective = .95;
}

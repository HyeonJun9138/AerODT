#pragma once

#include <chrono>
#include "../../representative1600_v77/representative_config_v77.hpp"

// Operational automatic/manual selection. The paper/reference H2 stays frozen.
inline void ApplyConventional1600Config(aerodt::engine::runtime::UamRuntimeConfig& c) {
  ApplyRepresentativeConfig(c);
  c.package_id="aerodt.vehicle.air.tiltrotor_uam.conventional1600";
  c.package_version="0.1.0";
  c.controller_id="model-based-tiltrotor-h2-operational-v1";
  // Allow twice the nominal 12 s conversion rate for the hover assist.
  for (auto& hinge : c.tilts) {
    auto& p = hinge.parameters;
    p.maximum_rate_radps = 2. * (p.angle_max_rad - p.angle_min_rad) /
        std::chrono::duration<double>(c.simple_flight.transition_duration).count();
    p.maximum_acceleration_radps2 = p.maximum_rate_radps / .25;
  }
  c.rotor_supported_turn_speed_mps=15.;
  c.turn_lateral_acceleration_mps2 = 1.3;
  c.minimum_wing_turn_speed_mps = 30.;
  c.horizontal_braking_response_s = 4.;
  c.hold_velocity_damping=1.0;
  c.contact.physical_impulse_units=true;
  c.simple_flight.model_based.wing_attitude_frequency_radps=.9;
  c.simple_flight.model_based.horizontal_acceleration_limit_mps2=1.5;
  c.simple_flight.model_based.course_limit_speed_mps = 6.;
  // The wing is carried by the air. Judged by its speed over the ground it would be left on the wing too slow in a wind from behind.
  c.simple_flight.model_based.transition_by_air_speed = true;
  auto& p=c.simple_flight.manual_control;
  // Manual reversals and rollout after disconnecting automatic guidance.
  p.wing_roll_response = 1.7;
  p.wing_pitch_response = 3.;
  p.physical_attitude=true;
  p.collective_slew_per_s=.3;
  p.cruise_reference_speed_mps=55.;
  p.neutral_brake_gain_per_s=.4;
  p.maximum_brake_angle_rad=.14;
  c.simple_flight.manual_vertical.maximum_collective=.95;
}

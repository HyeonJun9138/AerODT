#pragma once

#include <algorithm>
#include <numbers>
#include <stdexcept>
#include "../../tiltrotor_uam/representative1600_v77/representative_config_v77.hpp"

inline void ApplyFrontTiltrotorConfig(aerodt::engine::runtime::UamRuntimeConfig& c) {
  using namespace aerodt::engine::simulation::control::simple_flight;
  ApplyRepresentativeConfig(c);
  c.package_id = "front_tiltrotor_uam";
  c.package_version = "0.1.0";
  c.airframe = Airframe::vtol_front_tiltrotor;
  c.airframe_id = ToString(c.airframe);
  c.controller_kind = ControllerKind::front_tiltrotor;
  c.controller_id = "front-tiltrotor-wrench-v2";
  c.model_based_tiltrotor_control = false;
  c.rotor_supported_turn_speed_mps = 15.0;
  c.front_tilt_control = {
    .pitch_limit_rad=0.3490658503988659,
    .maximum_tilt_rad=1.5707963267948966,
    .tilt_rate_radps=0.08726646259971647,
    .transition_start_speed_mps=10.0,
    .full_tilt_speed_mps=40.0,
    .minimum_rotor_headroom=0.08,
    .maximum_surface_use=0.85,
    .maximum_vertical_speed_error_mps=0.6,
    .maximum_attitude_error_rad=0.1,
    .trim_force_tolerance_n=5.0,
    .trim_moment_tolerance_nm=5.0,
    .wing_stall_margin_rad=0.02,
    .attached_flow_speed_mps=20.0,
    .reference_frequency_radps=2.0,
    .reference_rate_radps=0.14,
    .reference_acceleration_radps2=0.28,
    .allocation_moment_priority=10.0,
    .allocation_vertical_priority=5.0};
  // No cruise rotor shutdown policy in this package. Keep all four available
  // at a small powered minimum; maximum thrust and rotor geometry stay H2.
  c.mixer.minimum_rotor_output = 0.02;
  // Explicit identities AND actual mounting positions define the front pair.
  for (const auto& r : c.rotors) {
    const bool front_id = r.id == "Prop_FL_actuator" || r.id == "Prop_FR_actuator";
    const bool rear_id = r.id == "Prop_RL_actuator" || r.id == "Prop_RR_actuator";
    if ((!front_id && !rear_id) || front_id != (r.parameters.position_body_m.x > 0) ||
        ((r.id == "Prop_FL_actuator" || r.id == "Prop_RL_actuator") != (r.parameters.position_body_m.y < 0)))
      throw std::invalid_argument("H2 rotor identity and mounting position disagree.");
  }
  std::erase_if(c.tilts, [](const auto& t) {
    return t.target_rotor_id == "Prop_RL_actuator" || t.target_rotor_id == "Prop_RR_actuator";
  });
  std::erase_if(c.actuator_order, [](const auto& id) {
    return id == "Prop_RL_tilt_actuator" || id == "Prop_RR_tilt_actuator";
  });
  for (auto& t : c.tilts) {
    t.parameters.angle_max_rad = std::numbers::pi / 2;
    t.parameters.maximum_rate_radps = c.front_tilt_control.tilt_rate_radps;
  }
  c.mixer.actuator_count = c.actuator_order.size();
}

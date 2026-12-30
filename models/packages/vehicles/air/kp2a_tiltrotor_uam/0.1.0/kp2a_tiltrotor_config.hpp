#pragma once

#include <algorithm>
#include <numbers>
#include <stdexcept>
#include <string>

#include "../../front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp"
#include "kp2a_vdt_values.hpp"

// KP-2A for the operating day (ADR 20261214_kp2a_dynamics_tiers): the front-tiltrotor control law of
// front_tiltrotor_uam 0.2.0 on the VDT airframe. Every number below is read from kp2a_vdt_values.hpp,
// which tools/build_kp2a_fleet_package.py writes from the VDT database (vdt_kp2/1.0.0,
// kp2a_v04). What this file keeps from 0.2.0 unchanged: contact, controller gains,
// braking response, the control surfaces (aileron and elevator power) and the fuselage face areas (their
// drag is VDT's). Two simplifications of this fleet tier, each recorded in vdt_extraction.json beside the
// VDT value it replaces: the rotor hubs at the CG height (VDT: 1.04 m above it) and those control surfaces.
// With the VDT's own, the controller's trim saturated the surfaces in transition and held the tilt.
inline void ApplyKp2aTiltrotorConfig(aerodt::engine::runtime::UamRuntimeConfig& c) {
  using aerodt::foundation::math::Matrix3;
  using aerodt::foundation::math::Vector3;
  constexpr double degrees = std::numbers::pi / 180.0;

  ApplyFrontTiltrotorOperationalConfig(c);
  c.package_id = "kp2a_tiltrotor_uam";
  c.package_version = "0.1.0";
  c.controller_id = "front-tiltrotor-wrench-v3";

  // Mass and the body-axis inertia JSBSim integrates the VDT airframe with.
  const auto& j = kp2a_vdt::kInertiaKgM2;
  c.fast_physics.mass_kg = kp2a_vdt::kMassKg;
  c.fast_physics.inertia_body_kg_m2 = Matrix3{{j[0][0], j[0][1], j[0][2],
                                               j[1][0], j[1][1], j[1][2],
                                               j[2][0], j[2][1], j[2][2]}};

  // Rotors: X57CR18 at the hover blade, hubs where the VDT airframe has them in plan, at the CG height.
  const auto station = [](const std::string& id) -> Vector3 {
    const int index = id == "Prop_FL_actuator" ? 0 : id == "Prop_FR_actuator" ? 1
                    : id == "Prop_RL_actuator" ? 2 : id == "Prop_RR_actuator" ? 3 : -1;
    if (index < 0) throw std::invalid_argument("KP-2A rotor identity is not FL, FR, RL or RR.");
    const auto& s = kp2a_vdt::kRotorStationM[static_cast<std::size_t>(index)];
    return {s[0], s[1], s[2]};
  };
  for (auto& rotor : c.rotors) {
    auto& p = rotor.parameters;
    p.position_body_m = station(rotor.id);
    p.coefficient_of_thrust = kp2a_vdt::kRotorCt;
    p.coefficient_of_torque = kp2a_vdt::kRotorCp;
    p.max_rpm = kp2a_vdt::kRotorMaxRpm;
    p.propeller_diameter_m = kp2a_vdt::kRotorDiameterM;
  }
  for (const auto& r : c.rotors) {
    const bool front = r.id == "Prop_FL_actuator" || r.id == "Prop_FR_actuator";
    const bool left = r.id == "Prop_FL_actuator" || r.id == "Prop_RL_actuator";
    if (front != (r.parameters.position_body_m.x > 0) || left != (r.parameters.position_body_m.y < 0))
      throw std::invalid_argument("KP-2A rotor identity and mounting position disagree.");
  }

  // Front nacelles: the VDT profile's tilt rate and nacelle acceleration.
  auto& transition = c.front_tilt_control;
  transition.tilt_rate_radps = kp2a_vdt::kTiltRateDegS * degrees;
  for (auto& hinge : c.tilts) {
    hinge.parameters.maximum_rate_radps = transition.tilt_rate_radps;
    hinge.parameters.maximum_acceleration_radps2 = kp2a_vdt::kTiltAccelerationDegS2 * degrees;
  }
  transition.transition_start_speed_mps = kp2a_vdt::kTransitionStartMps;
  transition.full_tilt_speed_mps = kp2a_vdt::kFullTiltMps;
  c.simple_flight.fixed_wing_stall_speed_mps = kp2a_vdt::kStallMps;
  c.simple_flight.fixed_wing_forward_speed_mps = kp2a_vdt::kForwardMps;
  c.simple_flight.manual_control.cruise_reference_speed_mps = kp2a_vdt::kCruiseMps;
  c.simple_flight.manual_control.lift_pair.emplace(kp2a_vdt::kRearRampStartDeg,
      kp2a_vdt::kRearRestartDelayS, kp2a_vdt::kRearRestartRampS);
  c.simple_flight.model_based.horizontal_acceleration_limit_mps2 = kp2a_vdt::kAccelerationMps2;
  c.minimum_wing_turn_speed_mps = kp2a_vdt::kWingTurnMps;
  // What a corner of its route is planned with. Its wing turns harder; the rest is left for whatever leads it off its line.
  c.simple_flight.model_based.turn_acceleration_limit_mps2 = kp2a_vdt::kTurnAccelerationMps2;
  c.turn_lateral_acceleration_mps2 = 2.0;
  transition.coordinate_turn_braking = true;
  // Manual input policy, not VDT data: after a manual return the collective restarts from idle. At 0.3/s
  // (0.2.0) the 0.74 hover collective of this airframe took 2.5 s and it sank 36 m to the ground in the
  // manual cruise-return test; at 1.0/s it sinks 4 m, as the 1,600 kg model does at 0.3/s.
  c.simple_flight.manual_control.collective_slew_per_s = 1.0;

  // Wing halves: the VDT wing's area and lift and drag fits, at a quarter span either side.
  for (std::size_t index = 0; index < c.lifting_surfaces.size(); ++index) {
    auto& controlled = c.lifting_surfaces[index];
    if (controlled.control_actuator_id == "Elevator_actuator") continue;
    const bool port = controlled.control_actuator_id == "Wing_L_Aileron_actuator";
    if (!port && controlled.control_actuator_id != "Wing_R_Aileron_actuator")
      throw std::invalid_argument("KP-2A wing surface identity is not a left or right wing.");
    auto& wing = controlled.surface;
    auto& aero = wing.parameters;
    wing.origin_body_m = {0.0, port ? -kp2a_vdt::kWingStationM : kp2a_vdt::kWingStationM, 0.0};
    aero.area_m2 = kp2a_vdt::kWingAreaM2 / 2.0;
    aero.lift_slope_per_rad = kp2a_vdt::kLiftSlopePerRad;
    aero.alpha_zero_rad = kp2a_vdt::kAlphaZeroRad;
    aero.alpha_stall_rad = kp2a_vdt::kAlphaStallRad;
    aero.lift_stall_slope_per_rad = kp2a_vdt::kLiftStallSlopePerRad;
    aero.drag_slope_per_rad = kp2a_vdt::kDragSlopePerRad;
    aero.drag_stall_slope_per_rad = kp2a_vdt::kDragStallSlopePerRad;
    c.fast_physics.lifting_surfaces[index] = wing;
  }

  // Body drag in the other directions: the VDT airframe's drag areas on the inherited fuselage faces.
  if (c.fast_physics.drag_faces.size() != kp2a_vdt::kFaceDragAreaM2.size())
    throw std::invalid_argument("KP-2A expects six fuselage drag faces.");
  for (auto& face : c.fast_physics.drag_faces) {
    const auto& n = face.outward_normal_body;
    const std::size_t index = n.x > .5 ? 0 : n.x < -.5 ? 1 : n.y > .5 ? 2 : n.y < -.5 ? 3 : n.z > .5 ? 4 : 5;
    // ProjectAirSim convention: drag_factor = 0.5 * drag coefficient on the face's own area.
    face.drag_factor = face.area_m2 > 0. ? .5 * kp2a_vdt::kFaceDragAreaM2[index] / face.area_m2 : 0.;
  }
}

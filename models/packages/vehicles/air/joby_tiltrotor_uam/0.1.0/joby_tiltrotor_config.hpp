#pragma once

#include <array>
#include <numbers>
#include <string>

#include "../../front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp"

inline void ApplyJobyTiltrotorConfig(aerodt::engine::runtime::UamRuntimeConfig& config) {
  using aerodt::foundation::math::Matrix3;
  using aerodt::foundation::math::Vector3;
  using aerodt::engine::simulation::actuation::RotorTurningDirection;
  using aerodt::engine::simulation::control::simple_flight::Airframe;
  using aerodt::engine::simulation::control::simple_flight::ControllerKind;
  constexpr double degrees = std::numbers::pi / 180.0;

  // Start with AeroDT's operational contact and wrench control settings.
  // Mass, rotor diameter and overall dimensions use published references.
  // Inertia, aerodynamic coefficients and actuator limits are simulation estimates.
  ApplyFrontTiltrotorOperationalConfig(config);
  config.package_id = "joby_tiltrotor_uam";
  config.package_version = "0.1.0";
  config.airframe = Airframe::vtol_joby_tiltrotor;
  config.airframe_id = ToString(config.airframe);
  config.controller_kind = ControllerKind::joby_tiltrotor;
  config.controller_id = "joby-tiltrotor-wrench-v1";
  config.fast_physics.mass_kg = 2400;
  config.fast_physics.inertia_body_kg_m2 = Matrix3::Diagonal(10200., 7900., 16900.);
  config.body_ground_clearance_m = 1.05;
  config.fast_physics.speed_limit_mps = 100;
  config.turn_lateral_acceleration_mps2 = 2.0;
  config.minimum_wing_turn_speed_mps = 39;
  config.rotor_supported_turn_speed_mps = 16;
  config.horizontal_braking_response_s = 7.0;

  auto& transition = config.front_tilt_control;
  transition.transition_start_speed_mps = 13;
  transition.attached_flow_speed_mps = 22;
  transition.full_tilt_speed_mps = 45;
  transition.tilt_rate_radps = 7 * degrees;
  transition.minimum_rotor_headroom = 0.10;
  transition.reference_frequency_radps = 1.8;
  transition.rotor_supported_turn_tilt_rad = 22 * degrees;
  config.simple_flight.fixed_wing_stall_speed_mps = 36;
  config.simple_flight.fixed_wing_forward_speed_mps = 46;
  config.simple_flight.manual_control.cruise_reference_speed_mps = 46;
  config.simple_flight.manual_control.wing_roll_response = 1.9;
  config.simple_flight.model_based.horizontal_acceleration_limit_mps2 = 2.2;

  auto rotor = config.rotors.front().parameters;
  rotor.propeller_diameter_m = 3.0;
  rotor.max_rpm = 1450;
  rotor.smoothing_time_constant_s = 0.06;
  // FRD stations of the six tilt hinges in the true-size drawing (13.9 m across,
  // asset.json flight_visual, 2026-12-14), taken from the centroid of the six
  // hinges so the hover thrust is shared equally. Until then they came from the
  // same hinges drawn at 1/1.29 of that size, and the 3 m discs of the inner and
  // outer front rotors overlapped. Heights stay near the centre of mass. Odd
  // stations are port, even stations starboard. The last pair is on the tail.
  constexpr std::array<Vector3,6> stations{{
      {2.016,-2.276,-0.08}, {2.016,2.276,-0.08},
      {0.363,-5.318,-0.08}, {0.363,5.318,-0.08},
      {-2.379,-2.270,-0.12}, {-2.379,2.270,-0.12}}};
  config.rotors.clear();
  config.tilts.clear();
  config.actuator_order.clear();
  for (std::size_t index = 0; index < stations.size(); ++index) {
    const auto number = std::to_string(index+1);
    const std::string rotor_id = "Prop_" + number + "_actuator";
    const std::string tilt_id = "Tilt_" + number + "_actuator";
    rotor.position_body_m = stations[index];
    rotor.turning_direction = index % 2 == 0
        ? RotorTurningDirection::counter_clockwise : RotorTurningDirection::clockwise;
    config.rotors.push_back({rotor_id,"AeroDT_Rotor_" + number,rotor});
    const double hinge_sign = index < 4 ? 1.0 : -1.0;
    // The tail nacelles rotate the opposite way about the opposite local
    // axis. All six thrust vectors point forward in wingborne flight.
    config.tilts.push_back({tilt_id,rotor_id,"Joby_hinge_" + number,
        {.angle_min_rad=0, .angle_max_rad=std::numbers::pi/2,
         .smoothing_time_constant_s=0.09, .axis={0,-hinge_sign,0},
         .maximum_rate_radps=transition.tilt_rate_radps, .angle_sign=hinge_sign,
         .maximum_acceleration_radps2=transition.tilt_rate_radps / .25}});
    config.actuator_order.push_back(rotor_id);
  }
  for (const auto& tilt : config.tilts) config.actuator_order.push_back(tilt.id);

  for (std::size_t index = 0; index < config.lifting_surfaces.size(); ++index) {
    auto& controlled = config.lifting_surfaces[index];
    auto& wing = controlled.surface;
    auto& aero = wing.parameters;
    if (controlled.control_actuator_id == "Elevator_actuator") {
      wing.origin_body_m = {-2.8,0,-0.1};
      aero.area_m2 = 4.2;
      aero.control_moment_per_rad = -0.95;
    } else {
      const bool port = controlled.control_actuator_id == "Wing_L_Aileron_actuator";
      wing.origin_body_m = {0.08,port ? -2.75 : 2.75,-0.06};
      aero.area_m2 = 12.0;
      aero.alpha_zero_rad = 0.045;
      aero.alpha_stall_rad = 0.29;
      aero.lift_slope_per_rad = 5.1;
    }
    config.fast_physics.lifting_surfaces[index] = wing;
    config.actuator_order.push_back(controlled.control_actuator_id);
  }
  // Effective fuselage drag areas, separate from the exposed wing surfaces.
  config.fast_physics.drag_faces = {
    {.position_body_m={3.2,0,0},.outward_normal_body={1,0,0},.area_m2=5.3,.drag_factor=0.067},
    {.position_body_m={-3.2,0,0},.outward_normal_body={-1,0,0},.area_m2=5.3,.drag_factor=0.067},
    {.position_body_m={0,1.1,0},.outward_normal_body={0,1,0},.area_m2=14.5,.drag_factor=0.22},
    {.position_body_m={0,-1.1,0},.outward_normal_body={0,-1,0},.area_m2=14.5,.drag_factor=0.22},
    {.position_body_m={0,0,1.12},.outward_normal_body={0,0,1},.area_m2=13.6,.drag_factor=0.28},
    {.position_body_m={0,0,-1.12},.outward_normal_body={0,0,-1},.area_m2=13.6,.drag_factor=0.28}};
  config.mixer.rotor_count = stations.size();
  config.mixer.actuator_count = config.actuator_order.size();
}

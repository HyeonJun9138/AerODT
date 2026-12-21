#pragma once

#include <algorithm>
#include <array>
#include <numbers>
#include <stdexcept>
#include <string>

#include "../../front_tiltrotor_uam/0.2.0/front_tiltrotor_operational_config.hpp"

// The 8-seat AMVLab airframe: eight propellers in two rows of four, each on its
// own nacelle hinge, all swinging forward the same way (ADR 20261125_amvlab_eight_tilt).
inline void ApplyAmvlabTiltrotorConfig(aerodt::digital_twin::runtime::UamRuntimeConfig& config) {
  using aerodt::foundation::math::Matrix3;
  using aerodt::foundation::math::Vector3;
  using aerodt::digital_twin::simulation::actuation::RotorTurningDirection;
  using aerodt::digital_twin::simulation::control::simple_flight::Airframe;
  using aerodt::digital_twin::simulation::control::simple_flight::ControllerKind;
  constexpr double degrees = std::numbers::pi / 180.0;

  // AeroDT's operational contact and wrench-allocation settings, as for Joby.
  // Geometry is the drawn airframe's (2026-12-17, ADR 20261217_amvlab_dynamics_drawing):
  // rotor stations and heights, propeller, hubs on the nacelles, wing, tail,
  // centre of mass height and inertia from its mass breakdown. Mass,
  // aerodynamic coefficients and actuator limits are simulation estimates.
  ApplyFrontTiltrotorOperationalConfig(config);
  config.package_id = "amvlab_tiltrotor_uam";
  config.package_version = "0.1.0";
  config.airframe = Airframe::vtol_octo_tiltrotor;
  config.airframe_id = ToString(config.airframe);
  config.controller_kind = ControllerKind::octo_tiltrotor;
  config.controller_id = "octo-tiltrotor-wrench-v1";
  // Pilot and six: about 3.9 kN a rotor in hover.
  config.fast_physics.mass_kg = 3200;
  // The drawn aircraft's mass breakdown (structure, cabin and people, a 200 kWh
  // battery under the cabin floor, wing and booms, eight nacelles, tail and gear)
  // puts the centre of mass over the rotor rows' centre, 1.55 m above the
  // wheels' contact, with these inertias (20000, 19000, 37000 and 1.0 m before).
  config.fast_physics.inertia_body_kg_m2 = Matrix3::Diagonal(24900., 18000., 37500.);
  config.body_ground_clearance_m = 1.55;
  config.fast_physics.speed_limit_mps = 100;
  config.turn_lateral_acceleration_mps2 = 1.8;
  config.minimum_wing_turn_speed_mps = 36;
  config.rotor_supported_turn_speed_mps = 15;
  config.horizontal_braking_response_s = 7.5;

  auto& transition = config.front_tilt_control;
  transition.transition_start_speed_mps = 13;
  transition.attached_flow_speed_mps = 22;
  // The 8-seat class flies its routes at 40 m/s: fully tilted and wingborne at that speed.
  transition.full_tilt_speed_mps = 37;
  transition.tilt_rate_radps = 7 * degrees;
  transition.minimum_rotor_headroom = 0.10;
  transition.reference_frequency_radps = 1.7;
  transition.rotor_supported_turn_tilt_rad = 22 * degrees;
  // The V tail's fin weathercocks the aircraft (below): above 8 m/s of airspeed,
  // while the route asks for travel, the nose follows the relative wind in
  // rotor-borne flight as well; a hover and the landing keep their heading.
  transition.weathervane_airspeed_mps = 8;
  config.simple_flight.fixed_wing_stall_speed_mps = 32;
  config.simple_flight.fixed_wing_forward_speed_mps = 40;
  config.simple_flight.manual_control.cruise_reference_speed_mps = 40;
  config.simple_flight.model_based.horizontal_acceleration_limit_mps2 = 2.0;

  auto rotor = config.rotors.front().parameters;
  rotor.propeller_diameter_m = 3.115;     // the drawn five-blade propeller (3.0 before)
  rotor.max_rpm = 1450;
  rotor.smoothing_time_constant_s = 0.06;
  // FRD stations of the eight tilt hinges (EVTOL_hinge_1..8) about the centre
  // of mass, midway between the rows and 1.55 m over the wheels: the inner
  // hinges stand 1.027 m above it and the outer ones 1.265 m (the booms follow
  // the wing's dihedral). 1-4 are port, 5-8 starboard; in each side the order
  // is aft inner, aft outer, forward outer, forward inner.
  constexpr std::array<Vector3,8> stations{{
      {-2.89,-2.59,-1.027}, {-2.89,-6.34,-1.265}, {2.89,-6.34,-1.265}, {2.89,-2.59,-1.027},
      {-2.89, 2.59,-1.027}, {-2.89, 6.34,-1.265}, {2.89, 6.34,-1.265}, {2.89, 2.59,-1.027}}};
  // Each propeller is on its nacelle, along the thrust line from the hinge:
  // 0.774 m for the front pullers (above the hinge in hover, ahead of it in
  // cruise) and 0.537 m for the rear pushers (below it in hover, behind it in
  // cruise). position_body_m is the hub in hover; the hinge turns it.
  constexpr double front_hub_m = 0.774, rear_hub_m = 0.537;
  // Mirrored stations turn opposite ways, so the yaw reaction of a pair cancels.
  constexpr std::array<bool,8> counter_clockwise{{true,false,true,false,false,true,false,true}};
  config.rotors.clear();
  config.tilts.clear();
  config.actuator_order.clear();
  for (std::size_t index = 0; index < stations.size(); ++index) {
    const auto number = std::to_string(index+1);
    const std::string rotor_id = "Prop_" + number + "_actuator";
    const std::string tilt_id = "Tilt_" + number + "_actuator";
    rotor.tilt_hinge_body_m = stations[index];
    rotor.position_body_m = stations[index] +
        Vector3{0, 0, stations[index].x > 0 ? -front_hub_m : rear_hub_m};
    rotor.turning_direction = counter_clockwise[index]
        ? RotorTurningDirection::counter_clockwise : RotorTurningDirection::clockwise;
    config.rotors.push_back({rotor_id,"AeroDT_Rotor_" + number,rotor});
    // Every nacelle swings forward about the same axis: all eight thrust
    // vectors point forward in wingborne flight.
    config.tilts.push_back({tilt_id,rotor_id,"EVTOL_hinge_" + number,
        {.angle_min_rad=0, .angle_max_rad=std::numbers::pi/2,
         .smoothing_time_constant_s=0.09, .axis={0,-1,0},
         .maximum_rate_radps=transition.tilt_rate_radps, .angle_sign=1.0,
         .maximum_acceleration_radps2=transition.tilt_rate_radps / .25}});
    config.actuator_order.push_back(rotor_id);
  }
  for (const auto& tilt : config.tilts) config.actuator_order.push_back(tilt.id);

  for (std::size_t index = 0; index < config.lifting_surfaces.size(); ++index) {
    auto& controlled = config.lifting_surfaces[index];
    auto& wing = controlled.surface;
    auto& aero = wing.parameters;
    if (controlled.control_actuator_id == "Elevator_actuator") {
      // The drawn V tail's mean quarter chord (5.51 m2 of panels at 40 deg).
      wing.origin_body_m = {-5.22,0,-1.47};
      aero.area_m2 = 5.5;
      aero.control_moment_per_rad = -1.1;
    } else {
      const bool port = controlled.control_actuator_id == "Wing_L_Aileron_actuator";
      // The drawn wing's mean quarter chord: 0.15 m ahead of the centre of
      // mass, at the mean chord's span station, 1.41 m above it (15.0 m span,
      // 35 m2, the flaperons between the booms).
      wing.origin_body_m = {0.15,port ? -3.47 : 3.47,-1.41};
      aero.area_m2 = 17.5;
      aero.alpha_zero_rad = 0.045;
      aero.alpha_stall_rad = 0.29;
      aero.lift_slope_per_rad = 5.1;
    }
    config.fast_physics.lifting_surfaces[index] = wing;
    config.actuator_order.push_back(controlled.control_actuator_id);
  }
  // Fuselage, boom, nacelle and gear drag, separate from the wing and tail: the
  // drawn airframe's projected areas (front 4.68, side 19.88, top 22.45 m2) with
  // the coefficients scaled so the drag areas stay those of 2026-11-25
  // (6.4 x 0.067, 19.0 x 0.22, 19.5 x 0.28 m2).
  config.fast_physics.drag_faces = {
    {.position_body_m={4.0,0,0},.outward_normal_body={1,0,0},.area_m2=4.68,.drag_factor=0.0916},
    {.position_body_m={-4.0,0,0},.outward_normal_body={-1,0,0},.area_m2=4.68,.drag_factor=0.0916},
    {.position_body_m={0,1.2,0},.outward_normal_body={0,1,0},.area_m2=19.88,.drag_factor=0.2103},
    {.position_body_m={0,-1.2,0},.outward_normal_body={0,-1,0},.area_m2=19.88,.drag_factor=0.2103},
    {.position_body_m={0,0,1.2},.outward_normal_body={0,0,1},.area_m2=22.45,.drag_factor=0.2432},
    {.position_body_m={0,0,-1.2},.outward_normal_body={0,0,-1},.area_m2=22.45,.drag_factor=0.2432}};
  // The V tail's yaw (2026-12-17). Its 5.51 m2 of panels at 40 deg dihedral act
  // as a horizontal tail of S cos^2 40 (the elevator above, a pitch-moment
  // surface as before) and a fin of S sin^2 40 = 2.27 m2 (Purser and Campbell).
  // The fin turns the nose into the relative wind; the ruddervators deflected
  // the opposite ways are its rudder. Lift slope 3.0 /rad for the panels' aspect
  // ratio of 2.5, rudder 1.65 /rad for the 30 % chord ruddervators. A positive
  // deflection yaws the nose right (the display's yaw channel).
  const auto elevator = std::find_if(config.lifting_surfaces.begin(), config.lifting_surfaces.end(),
      [](const auto& surface) { return surface.control_actuator_id == "Elevator_actuator"; });
  if (elevator == config.lifting_surfaces.end())
    throw std::logic_error("The AMVLab V tail needs the elevator's actuator settings.");
  aerodt::digital_twin::runtime::NamedLiftingSurface fin{
      .link_id = "Tail_Fin", .control_actuator_id = "Rudder_actuator",
      .control_parameters = elevator->control_parameters, .surface = {}};
  fin.surface.origin_body_m = {-5.22, 0, -1.47};
  auto& fin_aero = fin.surface.parameters;
  fin_aero.area_m2 = 2.27;
  fin_aero.alpha_zero_rad = 0;
  fin_aero.alpha_stall_rad = 0.30;
  fin_aero.lift_slope_per_rad = 3.0;
  fin_aero.lift_stall_slope_per_rad = -1.0;
  fin_aero.control_lift_per_rad = 1.65;
  fin_aero.forward_surface = {1, 0, 0};
  fin_aero.upward_surface = {0, -1, 0};
  config.lifting_surfaces.push_back(fin);
  config.fast_physics.lifting_surfaces.push_back(fin.surface);
  config.actuator_order.push_back(fin.control_actuator_id);
  config.mixer.rotor_count = stations.size();
  config.mixer.actuator_count = config.actuator_order.size();
}

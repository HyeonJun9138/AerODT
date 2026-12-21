#pragma once
#include <chrono>
#include <numbers>
#include "aerodt/digital_twin/runtime/uam_runtime_config.hpp"
// Single 1,600 kg physical configuration shared by response and mission bridge.
// Initial state is caller-owned. Control baseline is not an accepted v7.7 candidate.
inline void ApplyRepresentativeConfig(aerodt::digital_twin::runtime::UamRuntimeConfig& cfg) {
  using aerodt::foundation::math::Matrix3;
  constexpr double m=1600.0;
  constexpr double ix=3794.900666666668;
  constexpr double iy=5595.267333333334;
  constexpr double iz=8846.566666666668;
  constexpr double D=2.8453689102342;
  constexpr double rpm=1600.0;
  constexpr double S=20.0;
  constexpr double slope=4.1887902047863905;
  constexpr double alpha0=0.035;
  constexpr double stall=0.26;
  constexpr double vstall=37.72367470975619;
  constexpr double vforward=41.15309968337038;
  constexpr double l=6;
  constexpr double w=1.8;
  constexpr double h=2.68;
  constexpr double cdx=0.12;
  constexpr double cdy=0.4;
  constexpr double cdz=0.6;
  cfg.model_based_tiltrotor_control=true;
  cfg.controller_id="model-based-tiltrotor-v77-h2";
  cfg.package_id="representative_quad_tiltrotor_1600";cfg.package_version="0.2-experiment";
  cfg.step=std::chrono::milliseconds(4);

  cfg.fast_physics.mass_kg=m;cfg.fast_physics.inertia_body_kg_m2=Matrix3::Diagonal(ix,iy,iz);
  cfg.fast_physics.speed_limit_mps=120.;cfg.simple_flight.transition_duration=std::chrono::seconds(12);
  cfg.simple_flight.fixed_wing_stall_speed_mps=vstall;cfg.simple_flight.fixed_wing_forward_speed_mps=vforward;
  cfg.simple_flight.rotor_assist_maximum_rad=14*std::numbers::pi/180;
  cfg.simple_flight.rotor_assist_rate_radps=5*std::numbers::pi/180;
  for(auto&r:cfg.rotors){r.parameters.max_rpm=rpm;r.parameters.propeller_diameter_m=D;}
  for(auto& s:cfg.fast_physics.lifting_surfaces){
    if(s.parameters.lift_slope_per_rad>0){s.parameters.area_m2=S/2;s.parameters.lift_slope_per_rad=slope;
      s.parameters.alpha_zero_rad=alpha0;s.parameters.alpha_stall_rad=stall;}}
  for(auto&s:cfg.lifting_surfaces){
    if(s.surface.parameters.lift_slope_per_rad>0){s.surface.parameters.area_m2=S/2;
      s.surface.parameters.lift_slope_per_rad=slope;s.surface.parameters.alpha_zero_rad=alpha0;s.surface.parameters.alpha_stall_rad=stall;}}
  cfg.fast_physics.drag_faces={
    {.position_body_m={l/2,0,0},.outward_normal_body={1,0,0},.area_m2=w*h,.drag_factor=cdx/2},
    {.position_body_m={-l/2,0,0},.outward_normal_body={-1,0,0},.area_m2=w*h,.drag_factor=cdx/2},
    {.position_body_m={0,w/2,0},.outward_normal_body={0,1,0},.area_m2=l*h,.drag_factor=cdy/2},
    {.position_body_m={0,-w/2,0},.outward_normal_body={0,-1,0},.area_m2=l*h,.drag_factor=cdy/2},
    {.position_body_m={0,0,h/2},.outward_normal_body={0,0,1},.area_m2=l*w,.drag_factor=cdz/2},
    {.position_body_m={0,0,-h/2},.outward_normal_body={0,0,-1},.area_m2=l*w,.drag_factor=cdz/2}};
  cfg.simple_flight.startup_initial_throttle=0.625;
  cfg.simple_flight.startup_ramp=std::chrono::nanoseconds::zero();
}

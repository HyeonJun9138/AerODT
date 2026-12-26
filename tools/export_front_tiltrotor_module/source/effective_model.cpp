// Read-only parameter export, not an alternative physics/control implementation.
#include "kp2a_config.hpp"
#include <chrono>
#include <iomanip>
#include <iostream>
#include <string>
using aerodt::foundation::math::Vector3;
void V(const Vector3& v) { std::cout << '[' << v.x << ',' << v.y << ',' << v.z << ']'; }
void S(const std::string& s) { std::cout << std::quoted(s); }
int main() {
  const auto c=MakeKp2aResearchConfig();
  const auto& f=c.fast_physics;
  const auto& t=c.front_tilt_control;
  std::cout << std::setprecision(17) << "{\"schema_version\":1,\"package_id\":";
  S(c.package_id); std::cout << ",\"package_version\":"; S(c.package_version);
  std::cout << ",\"controller_id\":"; S(c.controller_id);
  std::cout << ",\"airframe\":"; S(c.airframe_id);
  std::cout << ",\"mass_kg\":" << f.mass_kg << ",\"physics_step_s\":"
    << std::chrono::duration<double>(c.step).count() << ",\"inertia_body_kg_m2_row_major\":[";
  for (int i=0;i<9;++i) { if(i)std::cout<<',';std::cout<<f.inertia_body_kg_m2.values[i]; }
  std::cout << "],\"gravity_ned_mps2\":"; V(f.gravity_ned_mps2);
  std::cout << ",\"reference_air_density_kgpm3\":" << f.aerodynamic_environment.air_density_kgpm3
    << ",\"existing_physics_speed_guard_mps\":" << f.speed_limit_mps
    << ",\"body_ground_clearance_m\":" << c.body_ground_clearance_m << ",\"rotors\":[";
  for(size_t i=0;i<c.rotors.size();++i) {
    if(i)std::cout<<','; const auto& r=c.rotors[i]; const auto& p=r.parameters;
    const aerodt::engine::simulation::actuation::RotorActuator a(p);
    std::cout<<"{\"id\":"; S(r.id); std::cout<<",\"position_body_m\":";V(p.position_body_m);
    std::cout<<",\"normal_zero_tilt_body\":";V(p.normal_rotor);
    std::cout<<",\"turning_direction\":"<<static_cast<int>(p.turning_direction)
      <<",\"diameter_m\":"<<p.propeller_diameter_m<<",\"max_rpm\":"<<p.max_rpm
      <<",\"coefficient_of_thrust\":"<<p.coefficient_of_thrust
      <<",\"coefficient_of_torque\":"<<p.coefficient_of_torque
      <<",\"smoothing_time_constant_s\":"<<p.smoothing_time_constant_s
      <<",\"max_thrust_reference_density_n\":"<<a.MaxThrustN()
      <<",\"max_reaction_torque_reference_density_nm\":"<<a.MaxTorqueNm()<<'}';
  }
  std::cout<<"],\"tilts\":[";
  for(size_t i=0;i<c.tilts.size();++i) {
    if(i)std::cout<<','; const auto& r=c.tilts[i]; const auto& p=r.parameters;
    std::cout<<"{\"id\":";S(r.id);std::cout<<",\"rotor_id\":";S(r.target_rotor_id);
    std::cout<<",\"axis_body\":";V(p.axis);
    std::cout<<",\"angle_min_rad\":"<<p.angle_min_rad<<",\"angle_max_rad\":"<<p.angle_max_rad
      <<",\"maximum_rate_radps\":"<<p.maximum_rate_radps
      <<",\"smoothing_time_constant_s\":"<<p.smoothing_time_constant_s<<'}';
  }
  std::cout<<"],\"lifting_surfaces\":[";
  for(size_t i=0;i<c.lifting_surfaces.size();++i) {
    if(i)std::cout<<',';const auto& r=c.lifting_surfaces[i];const auto& p=r.surface.parameters;
    std::cout<<"{\"link_id\":";S(r.link_id);std::cout<<",\"control_actuator_id\":";S(r.control_actuator_id);
    std::cout<<",\"origin_body_m\":";V(r.surface.origin_body_m);
    const auto q=r.surface.orientation_surface_to_body;
    std::cout<<",\"orientation_surface_to_body_wxyz\":["<<q.w<<','<<q.x<<','<<q.y<<','<<q.z<<']';
    std::cout<<",\"center_of_pressure_surface_m\":";V(p.center_of_pressure_surface_m);
    std::cout<<",\"forward_surface\":";V(p.forward_surface);
    std::cout<<",\"upward_surface\":";V(p.upward_surface);
#define P(name) std::cout<<",\"" #name "\":"<<p.name
    P(area_m2);P(alpha_zero_rad);P(alpha_stall_rad);P(lift_slope_per_rad);P(lift_stall_slope_per_rad);
    P(drag_slope_per_rad);P(drag_stall_slope_per_rad);P(moment_slope_per_rad);P(moment_stall_slope_per_rad);
    P(control_lift_per_rad);P(control_drag_per_rad);P(control_moment_per_rad);
#undef P
    std::cout<<",\"rotation_rate_rad_per_unit\":"<<r.control_parameters.rotation_rate_rad_per_unit
      <<",\"control_smoothing_time_constant_s\":"<<r.control_parameters.smoothing_time_constant_s<<'}';
  }
  std::cout<<"],\"body_drag_faces\":[";
  for(size_t i=0;i<f.drag_faces.size();++i) {
    if(i)std::cout<<',';const auto& d=f.drag_faces[i];
    std::cout<<"{\"position_body_m\":";V(d.position_body_m);
    std::cout<<",\"outward_normal_body\":";V(d.outward_normal_body);
    std::cout<<",\"area_m2\":"<<d.area_m2<<",\"drag_factor_half_cd\":"<<d.drag_factor<<'}';
  }
  std::cout<<"],\"transition\":{\"pitch_limit_rad\":"<<t.pitch_limit_rad;
#define T(name) std::cout<<",\"" #name "\":"<<t.name
  T(maximum_tilt_rad);T(tilt_rate_radps);T(transition_start_speed_mps);T(full_tilt_speed_mps);
  T(minimum_rotor_headroom);T(maximum_surface_use);T(maximum_vertical_speed_error_mps);
  T(maximum_attitude_error_rad);T(trim_force_tolerance_n);T(trim_moment_tolerance_nm);
  T(wing_stall_margin_rad);T(attached_flow_speed_mps);T(reference_frequency_radps);
  T(reference_rate_radps);T(reference_acceleration_radps2);T(allocation_moment_priority);
  T(allocation_vertical_priority);T(speed_hysteresis_mps);T(reserve_recovery_tilt_rad);
  T(surface_recovery_use);T(surface_recovery_hold_s);
  T(rotor_supported_turn_tilt_rad);
  std::cout<<std::boolalpha;T(reserve_aware_trim);T(measured_reserve_governor);
#undef T
  std::cout<<",\"transition_reserve_surface_ids\":[";
  for(size_t i=0;i<t.transition_reserve_surface_ids.size();++i) {
    if(i)std::cout<<',';S(t.transition_reserve_surface_ids[i]);
  }
  std::cout<<"]},\"guidance\":{\"rotor_supported_turn_speed_mps\":"<<c.rotor_supported_turn_speed_mps
    <<",\"turn_lateral_acceleration_mps2\":"<<c.turn_lateral_acceleration_mps2
    <<",\"minimum_wing_turn_speed_mps\":"<<c.minimum_wing_turn_speed_mps
    <<",\"hold_velocity_damping\":"<<c.hold_velocity_damping
    <<",\"horizontal_braking_response_s\":"<<c.horizontal_braking_response_s
    <<"},\"canonical_configuration\":\"source/kp2a_config.hpp\","
    "\"note\":\"Read-only effective specification; controller PID defaults and full runtime parameters are in the included canonical C++ sources. Editing this JSON does not modify the DLL.\"}\n";
}

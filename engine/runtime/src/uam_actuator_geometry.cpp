#include "aerodt/digital_twin/runtime/uam_runtime_config.hpp"

#include <algorithm>
#include <stdexcept>

namespace aerodt::digital_twin::runtime {
simulation::control::simple_flight::WrenchMixerModel
BuildWrenchMixerModel(const UamRuntimeConfig& c) {
  simulation::control::simple_flight::WrenchMixerModel m;
  m.airframe = c.airframe;
  m.limits = c.mixer;
  m.environment = c.fast_physics.aerodynamic_environment;
  m.drag_faces = c.fast_physics.drag_faces;
  m.force_scale_n = c.fast_physics.mass_kg * c.fast_physics.gravity_ned_mps2.Norm();
  double arm = 0;
  const auto index = [&](const std::string& id) {
    const auto it = std::find(c.actuator_order.begin(), c.actuator_order.end(), id);
    if (it == c.actuator_order.end()) throw std::invalid_argument("Missing actuator command ID: " + id);
    return static_cast<std::size_t>(it - c.actuator_order.begin());
  };
  for (const auto& r : c.rotors) {
    m.rotors.push_back({r.id, index(r.id), r.parameters});
    arm = std::max(arm, r.parameters.position_body_m.Norm());
  }
  m.moment_scale_nm = m.force_scale_n * arm;
  m.moment_priority = c.front_tilt_control.allocation_moment_priority;
  m.vertical_priority = c.front_tilt_control.allocation_vertical_priority;
  for (const auto& t : c.tilts) {
    const auto it = std::find_if(c.rotors.begin(), c.rotors.end(),
        [&](const auto& r) { return r.id == t.target_rotor_id; });
    if (it == c.rotors.end()) throw std::invalid_argument("Missing tilt target: " + t.target_rotor_id);
    m.tilts.push_back({t.id, index(t.id), static_cast<std::size_t>(it - c.rotors.begin()), t.parameters});
  }
  for (const auto& s : c.lifting_surfaces)
    m.surfaces.push_back({s.control_actuator_id, index(s.control_actuator_id), s.control_parameters, s.surface});
  if (c.front_tilt_control.measured_reserve_governor) {
    for (const auto& id : c.front_tilt_control.transition_reserve_surface_ids)
      if (std::none_of(m.surfaces.begin(),m.surfaces.end(),[&](const auto& s) { return s.id==id; }))
        throw std::invalid_argument("Missing transition reserve surface: " + id);
  }
  return m;
}
}  // namespace aerodt::digital_twin::runtime

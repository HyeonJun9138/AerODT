#include "aerodt/digital_twin/simulation/control/simple_flight/wrench_mixer.hpp"

#include "aerodt/digital_twin/simulation/control/simple_flight/bounded_wrench.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <memory_resource>
#include <stdexcept>
#include <unordered_set>

namespace aerodt::digital_twin::simulation::control::simple_flight {
namespace {
using Six = std::array<double, 6>;
Six Scaled(const contracts::Wrench& w, double force, double moment, double vertical) {
  return {w.force_ned_n.x / force, w.force_ned_n.y / force,
          w.force_ned_n.z / force * vertical, w.torque_body_nm.x / moment,
          w.torque_body_nm.y / moment, w.torque_body_nm.z / moment};
}
}  // namespace

WrenchMixer::WrenchMixer(WrenchMixerModel model) : model_(std::move(model)) {
  const auto topology = TopologyOf(model_.airframe);
  const bool joby = model_.airframe == Airframe::vtol_joby_tiltrotor;
  // Joby's tail nacelles swing the opposite way; the octo airframe's eight all swing alike.
  const bool every = TiltsEveryRotor(model_.airframe);
  const bool octo = model_.airframe == Airframe::vtol_octo_tiltrotor;
  if (!UsesWrenchAllocation(model_.airframe) ||
      model_.rotors.size() != topology.rotor_count || model_.tilts.size() != topology.tilt_count ||
      !(model_.force_scale_n > 0) || !(model_.moment_scale_nm > 0) ||
      !std::isfinite(model_.force_scale_n) || !std::isfinite(model_.moment_scale_nm) ||
      !(model_.moment_priority > 0) || !std::isfinite(model_.moment_priority) ||
      !(model_.vertical_priority > 0) || !std::isfinite(model_.vertical_priority))
    throw std::invalid_argument("Invalid geometry mixer topology or scaling.");
  const auto& lim = model_.limits;
  if (!std::isfinite(lim.minimum_rotor_output) || !std::isfinite(lim.maximum_rotor_output) ||
      !std::isfinite(lim.minimum_control_output) || !std::isfinite(lim.maximum_control_output) ||
      lim.rotor_count != topology.rotor_count || lim.minimum_rotor_output < 0 || lim.maximum_rotor_output > 1 ||
      lim.minimum_rotor_output >= lim.maximum_rotor_output ||
      lim.minimum_control_output >= 0 || lim.maximum_control_output <= 0 ||
      lim.minimum_control_output < -1 || lim.maximum_control_output > 1)
    throw std::invalid_argument("Invalid allocation bounds.");
  std::unordered_set<std::size_t> indices, tilted;
  std::unordered_set<std::string> ids;
  const auto add = [&](const std::string& id, std::size_t index) {
    if (id.empty() || !ids.insert(id).second || index >= lim.actuator_count ||
        !indices.insert(index).second) throw std::invalid_argument("Invalid mixer actuator identity.");
  };
  for (const auto& rotor : model_.rotors) {
    add(rotor.id, rotor.command_index);
    if (!rotor.parameters.position_body_m.IsFinite() ||
        rotor.parameters.position_body_m.x == 0 || rotor.parameters.position_body_m.y == 0 ||
        (rotor.parameters.normal_rotor - foundation::math::Vector3{0,0,-1}).Norm() > 1e-10)
      throw std::invalid_argument("Rotor mounting must use FRD vertical normals.");
    rotors_.emplace_back(rotor.parameters);
  }
  for (const auto& tilt : model_.tilts) {
    add(tilt.id, tilt.command_index);
    if (tilt.rotor_index >= rotors_.size() || !tilted.insert(tilt.rotor_index).second)
      throw std::invalid_argument("Each tilt requires a distinct rotor.");
    const bool forward_mount = model_.rotors[tilt.rotor_index].parameters.position_body_m.x > 0;
    const double sign = joby && !forward_mount ? -1.0 : 1.0;
    if ((!every && !forward_mount) ||
        (tilt.parameters.axis - foundation::math::Vector3{0,-sign,0}).Norm() > 1e-10 ||
        tilt.parameters.angle_sign != sign ||
        tilt.parameters.angle_min_rad != 0 || !(tilt.parameters.angle_max_rad > 0))
      throw std::invalid_argument("Tilt hinge geometry must produce forward thrust.");
  }
  int quadrants[4]{};
  for (std::size_t i = 0; i < rotors_.size(); ++i) {
    const auto p = model_.rotors[i].parameters.position_body_m;
    ++quadrants[(p.x > 0 ? 0 : 2) + (p.y > 0 ? 1 : 0)];
    if ((every || p.x > 0) != tilted.contains(i))
      throw std::invalid_argument("Front/rear rotor and tilt references disagree.");
  }
  for (std::size_t i = 0; i < 4; ++i)
    if (quadrants[i] != (octo ? 2 : joby && i < 2 ? 2 : 1))
      throw std::invalid_argument("Rotor mounts do not match the airframe quadrants.");
  for (const auto& surface : model_.surfaces) {
    add(surface.id, surface.command_index);
    // This solver uses an affine control effectiveness at each measured state.
    if (surface.surface.parameters.control_drag_per_rad != 0)
      throw std::invalid_argument("Nonlinear control drag requires a different allocation policy.");
  }
  if (indices.size() != lim.actuator_count)
    throw std::invalid_argument("Mixer actuator topology has unassigned outputs.");
}

contracts::Wrench WrenchMixer::Predict(const std::vector<double>& commands,
                                     const MixerFeedback& f) const {
  if (commands.size() != model_.limits.actuator_count || f.rotor_rotations.size() != rotors_.size() ||
      !f.body_to_ned.IsFinite() || !f.velocity_ned_mps.IsFinite())
    throw std::invalid_argument("Invalid allocation feedback dimensions.");
  for (double u : commands) if (!std::isfinite(u))
    throw std::invalid_argument("Nonfinite allocation command.");
  actuation::RotorWrenchSum sum;
  for (std::size_t i = 0; i < rotors_.size(); ++i)
    sum.Add(rotors_[i].PredictSteadyOutput(commands[model_.rotors[i].command_index],
        f.rotor_rotations[i], model_.environment.air_density_kgpm3 / 1.225));
  auto result = sum.Resolve(f.body_to_ned);
  std::vector<aerodynamics::LiftingSurface> surfaces;
  surfaces.reserve(model_.surfaces.size());
  for (const auto& s : model_.surfaces) {
    auto surface = s.surface;
    surface.control_angle_rad = commands[s.command_index] * s.actuator.rotation_rate_rad_per_unit;
    surfaces.push_back(surface);
  }
  const auto wing = aerodynamics::CalculateLiftDragWrench(surfaces, f.body_to_ned,
      f.velocity_ned_mps, model_.environment);
  const auto drag = aerodynamics::CalculateDragFaceWrench(f.velocity_ned_mps,
      model_.drag_faces, f.body_to_ned, model_.environment);
  result.force_ned_n = result.force_ned_n + wing.force_ned_n + drag.force_ned_n;
  result.torque_body_nm = result.torque_body_nm + wing.torque_body_nm + drag.torque_body_nm;
  return result;
}

WrenchMixer::TrimSweep::TrimSweep(const WrenchMixer& mixer, const contracts::Wrench& request,
                                  const MixerFeedback& measured)
    : mixer_(mixer), request_(request), environment_(mixer.model_.environment), feedback_(measured) {
  if (feedback_.rotor_rotations.size() != mixer_.rotors_.size())
    throw std::invalid_argument("Invalid trim rotor count.");
  const double density_ratio = environment_.air_density_kgpm3 / 1.225;
  full_power_.reserve(mixer_.rotors_.size());
  for (std::size_t i = 0; i < mixer_.rotors_.size(); ++i)
    full_power_.push_back(mixer_.rotors_[i].PredictSteadyOutput(1, feedback_.rotor_rotations[i], density_ratio));
}

void WrenchMixer::TrimSweep::At(const foundation::math::Quaternion& attitude, WrenchAllocation& result) {
  feedback_.body_to_ned = attitude;
  mixer_.AllocateInto(request_, feedback_, 0., false, environment_, full_power_, result);
}

WrenchAllocation WrenchMixer::Allocate(const contracts::Wrench& requested,
                                      const MixerFeedback& feedback, double tilt, bool rotor_cutoff) const {
  WrenchAllocation result;
  AllocateInto(requested, feedback, tilt, rotor_cutoff, model_.environment, {}, result);
  return result;
}

void WrenchMixer::AllocateInto(const contracts::Wrench& requested, const MixerFeedback& feedback,
                              double tilt, bool rotor_cutoff, const aerodynamics::AerodynamicEnvironment& environment,
                              std::span<const actuation::RotorOutput> full_power, WrenchAllocation& out) const {
  if (!requested.force_ned_n.IsFinite() || !requested.torque_body_nm.IsFinite() ||
      !std::isfinite(tilt) || tilt < 0 || tilt > 1)
    throw std::invalid_argument("Invalid wrench or tilt request.");
  const auto& lim = model_.limits;
  if (feedback.rotor_rotations.size() != rotors_.size() ||
      !feedback.body_to_ned.IsFinite() || !feedback.velocity_ned_mps.IsFinite())
    throw std::invalid_argument("Invalid allocation feedback dimensions.");
  // This allocation owns its scratch. Normal airframes fit on the stack;
  // larger topologies fall back to the heap without changing their bounds.
  // No scratch or factorization is shared between calls or flight handles.
  std::array<std::byte, 16384> storage;
  std::pmr::monotonic_buffer_resource scratch(storage.data(), storage.size());
  std::pmr::vector<double> lower(&scratch), upper(&scratch);
  std::pmr::vector<std::size_t> indices(&scratch);
  const auto n = rotors_.size() + model_.surfaces.size();
  lower.reserve(n);
  upper.reserve(n);
  indices.reserve(n);
  for (const auto& r : model_.rotors) {
    indices.push_back(r.command_index);
    lower.push_back(rotor_cutoff ? 0.0 : lim.minimum_rotor_output);
    upper.push_back(rotor_cutoff ? 0.0 : lim.maximum_rotor_output);
  }
  for (const auto& s : model_.surfaces) {
    indices.push_back(s.command_index);
    lower.push_back(lim.minimum_control_output); upper.push_back(lim.maximum_control_output);
  }
  // Relative flow, stall branch and moment arms are fixed for this one allocation.
  // Neutral, unit and solved deflections use that same flow, including |drag|.
  std::pmr::vector<aerodynamics::SurfaceFlow> flows(&scratch);
  std::pmr::vector<aerodynamics::SurfaceLoad> neutral(&scratch);
  flows.reserve(model_.surfaces.size());
  neutral.reserve(model_.surfaces.size());
  contracts::Wrench wing{};
  for (const auto& s : model_.surfaces) {
    flows.push_back(aerodynamics::PrepareSurfaceFlow(s.surface, feedback.body_to_ned,
        feedback.velocity_ned_mps, environment));
    neutral.push_back(flows.back().At(0.0 * s.actuator.rotation_rate_rad_per_unit));
    neutral.back().AddTo(wing);
  }
  const auto drag = aerodynamics::CalculateDragFaceWrench(feedback.velocity_ned_mps,
      model_.drag_faces, feedback.body_to_ned, environment);
  const auto combine = [&](contracts::Wrench result, const contracts::Wrench& surface_wrench) {
    result.force_ned_n = result.force_ned_n + surface_wrench.force_ned_n + drag.force_ned_n;
    result.torque_body_nm = result.torque_body_nm + surface_wrench.torque_body_nm + drag.torque_body_nm;
    if (!result.force_ned_n.IsFinite() || !result.torque_body_nm.IsFinite())
      throw std::runtime_error("Nonfinite allocation wrench.");
    return result;
  };
  const auto base = combine({}, wing);
  const auto scale = [&](const contracts::Wrench& value) {
    return Scaled(value, model_.force_scale_n, model_.moment_scale_nm/model_.moment_priority,
                  model_.vertical_priority);
  };
  const auto base_scaled = scale(base);
  auto target = scale(requested);
  for (std::size_t k = 0; k < 6; ++k) target[k] -= base_scaled[k];
  std::pmr::vector<Six> columns(&scratch);
  columns.reserve(indices.size());
  const auto append_column = [&](const contracts::Wrench& prediction) {
    auto column = scale(prediction);
    for (std::size_t k = 0; k < 6; ++k) column[k] -= base_scaled[k];
    columns.push_back(column);
  };
  const double density_ratio = environment.air_density_kgpm3 / 1.225;
  for (std::size_t i = 0; i < rotors_.size(); ++i) {
    actuation::RotorWrenchSum unit;
    if (full_power.empty())
      unit.Add(rotors_[i].PredictSteadyOutput(1, feedback.rotor_rotations[i], density_ratio));
    else
      unit.Add(full_power[i]);
    append_column(combine(unit.Resolve(feedback.body_to_ned), wing));
  }
  for (std::size_t i = 0; i < flows.size(); ++i) {
    const auto unit = flows[i].At(model_.surfaces[i].actuator.rotation_rate_rad_per_unit);
    contracts::Wrench deflected{};
    for (std::size_t j = 0; j < flows.size(); ++j)
      (i == j ? unit : neutral[j]).AddTo(deflected);
    append_column(combine({}, deflected));
  }
  std::pmr::vector<double> u(n, &scratch);
  const bool converged = bounded_wrench::Allocate(columns, target, lower, upper, u, scratch);
  out.commands.assign(lim.actuator_count, 0.0); out.requested = requested; out.solver_converged = converged;
  out.lower_saturated.assign(lim.actuator_count, false);
  out.upper_saturated.assign(lim.actuator_count, false);
  for (std::size_t i = 0; i < n; ++i) {
    out.commands[indices[i]] = u[i];
    out.lower_saturated[indices[i]] = u[i] <= lower[i] + 1e-6;
    out.upper_saturated[indices[i]] = u[i] >= upper[i] - 1e-6;
  }
  for (const auto& t : model_.tilts) out.commands[t.command_index] = tilt;
  actuation::RotorWrenchSum solved_rotors;
  for (std::size_t i = 0; i < rotors_.size(); ++i)
    solved_rotors.Add(rotors_[i].PredictSteadyOutput(u[i], feedback.rotor_rotations[i], density_ratio));
  contracts::Wrench solved_wing{};
  for (std::size_t i = 0; i < flows.size(); ++i)
    flows[i].At(u[rotors_.size() + i] * model_.surfaces[i].actuator.rotation_rate_rad_per_unit).AddTo(solved_wing);
  out.predicted = combine(solved_rotors.Resolve(feedback.body_to_ned), solved_wing);
  out.residual.force_ned_n = requested.force_ned_n - out.predicted.force_ned_n;
  out.residual.torque_body_nm = requested.torque_body_nm - out.predicted.torque_body_nm;
}
}  // namespace aerodt::digital_twin::simulation::control::simple_flight

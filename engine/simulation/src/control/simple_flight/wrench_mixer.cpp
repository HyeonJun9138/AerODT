#include "aerodt/engine/simulation/control/simple_flight/wrench_mixer.hpp"

#include "aerodt/engine/simulation/control/simple_flight/bounded_wrench.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <initializer_list>
#include <memory_resource>
#include <stdexcept>
#include <unordered_set>

namespace aerodt::engine::simulation::control::simple_flight {
namespace {
using aerodynamics::Moderate;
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
    if (!tilted.contains(i)) lift_rotors_.push_back(i);
  }
  for (std::size_t i = 0; i < 4; ++i)
    if (quadrants[i] != (octo ? 2 : joby && i < 2 ? 2 : 1))
      throw std::invalid_argument("Rotor mounts do not match the airframe quadrants.");
  for (const auto& surface : model_.surfaces) {
    add(surface.id, surface.command_index);
    // This solver uses an affine control effectiveness at each measured state.
    if (surface.surface.parameters.control_drag_per_rad != 0)
      throw std::invalid_argument("Nonlinear control drag requires a different allocation policy.");
    surfaces_.emplace_back(surface.surface);
  }
  if (indices.size() != lim.actuator_count)
    throw std::invalid_argument("Mixer actuator topology has unassigned outputs.");
  geometry_ = compact::Geometry(model_, rotors_);
  for (std::size_t i = 0; geometry_.fits && i < geometry_.controls; ++i) {
    const bool rotor = i < geometry_.rotors;
    bounds_.lower[i] = rotor ? lim.minimum_rotor_output : lim.minimum_control_output;
    bounds_.upper[i] = rotor ? lim.maximum_rotor_output : lim.maximum_control_output;
  }
}

compact::Geometry::Geometry(const WrenchMixerModel& model, const std::vector<actuation::RotorActuator>& actuators)
    : rotors(model.rotors.size()), surfaces(model.surfaces.size()), controls(rotors + surfaces), drag_body(model.drag_faces),
      force_scale(model.force_scale_n), moment_scale(model.moment_scale_nm / model.moment_priority),
      vertical_priority(model.vertical_priority) {
  const auto moderate = [](std::initializer_list<double> values) {
    return std::all_of(values.begin(), values.end(), [](double value) { return Moderate(value); });
  };
  if (rotors > kRotors || surfaces > kSurfaces || !drag_body.IsValid() ||
      !moderate({force_scale, 1.0 / force_scale, moment_scale, 1.0 / moment_scale, vertical_priority})) return;
  for (const auto& face : model.drag_faces)
    if (!Moderate(face.position_body_m) || !moderate({face.area_m2, face.drag_factor})) return;
  settles = true;
  for (std::size_t i = 0; i < rotors; ++i) {
    const auto& p = actuators[i].Parameters();
    const Vector3 hinge_body = p.tilt_hinge_body_m.value_or(p.position_body_m);
    command[i] = model.rotors[i].command_index;
    axis.Set(i, p.normal_rotor);
    hinge.Set(i, hinge_body);
    hinge_to_hub.Set(i, p.position_body_m - hinge_body);
    thrust_n[i] = actuators[i].MaxThrustN();
    torque_nm[i] = actuators[i].MaxTorqueNm() * static_cast<int>(p.turning_direction);
    if (!Moderate(hinge_body) || !Moderate(p.position_body_m) || !moderate({thrust_n[i], torque_nm[i]})) return;
    upright_hub.Set(i, hinge_body + (p.position_body_m - hinge_body));
    settles = settles && settled::MayBeTakenAsUpright(p.normal_rotor, hinge_body, p.position_body_m - hinge_body, thrust_n[i], torque_nm[i]);
  }
  for (std::size_t i = 0; i < surfaces; ++i) {
    const auto& s = model.surfaces[i].surface;
    const auto& p = s.parameters;
    const Quaternion& q = s.orientation_surface_to_body;
    if (!aerodynamics::IsOrdinary(s) || !Moderate(model.surfaces[i].actuator.rotation_rate_rad_per_unit)) return;
    std::size_t of = 0;
    while (of < planes && !aerodynamics::InOnePlane(plane[of], s)) ++of;
    if (of == planes) {
      const auto unit = [&](const Vector3& v) { const Vector3 turned = q.Rotate(v); return turned / turned.Norm(); };
      const Vector3 forward = unit(p.forward_surface), upward = unit(p.upward_surface), normal = forward.Cross(upward);
      axes[planes] = {forward, upward, normal / normal.Norm()};
      right_angles = right_angles && std::abs(forward.Dot(upward)) < 1e-12;
      plane[planes++] = s;
    }
    plane_of[i] = of;
    section[i] = p;
    command[rotors + i] = model.surfaces[i].command_index;
    center_of_pressure.Set(i, s.origin_body_m + q.Rotate(p.center_of_pressure_surface_m));
    area_m2[i] = p.area_m2;
    lift_per_rad[i] = p.control_lift_per_rad;
    moment_per_rad[i] = p.control_moment_per_rad;
    rad_per_unit[i] = model.surfaces[i].actuator.rotation_rate_rad_per_unit;
    steepest_per_rad[i] = std::max(std::abs(p.lift_slope_per_rad), std::abs(p.lift_stall_slope_per_rad)) +
                          std::max(std::abs(p.drag_slope_per_rad), std::abs(p.drag_stall_slope_per_rad)) +
                          std::max(std::abs(p.moment_slope_per_rad), std::abs(p.moment_stall_slope_per_rad));
  }
  fits = true;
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

bool WrenchMixer::IsCompact(const contracts::Wrench& requested, const MixerFeedback& feedback,
                            const aerodynamics::AerodynamicEnvironment& environment) const {
  return IsOrdinary() && environment.IsOrdinary() && Moderate(requested.force_ned_n) && Moderate(requested.torque_body_nm) &&
         Moderate(feedback.body_to_ned) && Moderate(feedback.velocity_ned_mps) && feedback.rotor_rotations.size() == rotors_.size() &&
         std::all_of(feedback.rotor_rotations.begin(), feedback.rotor_rotations.end(), [](const auto& rotation) { return Moderate(rotation); });
}

void WrenchMixer::AllocateCompact(const compact::Condition& condition, const contracts::Wrench& requested,
                                 const compact::Six& requested_scaled, double tilt, const compact::Bounds& bounds,
                                 bool marks, WrenchAllocation& out) const {
  double u[compact::kControls];
  const auto count = model_.limits.actuator_count;
  out.solver_converged = condition.Solve(requested_scaled, bounds, u);
  out.requested = requested;
  out.commands.assign(count, 0.0);
  for (std::size_t i = 0; i < geometry_.controls; ++i) out.commands[geometry_.command[i]] = u[i];
  for (const auto& t : model_.tilts) out.commands[t.command_index] = tilt;
  if (marks) {
    out.lower_saturated.assign(count, false);
    out.upper_saturated.assign(count, false);
    for (std::size_t i = 0; i < geometry_.controls; ++i) {
      out.lower_saturated[geometry_.command[i]] = u[i] <= bounds.lower[i] + 1e-6;
      out.upper_saturated[geometry_.command[i]] = u[i] >= bounds.upper[i] - 1e-6;
    }
  }
  out.predicted = condition.Predict(u);
  out.residual.force_ned_n = requested.force_ned_n - out.predicted.force_ned_n;
  out.residual.torque_body_nm = requested.torque_body_nm - out.predicted.torque_body_nm;
}

// Apply the same availability to trim, residual estimates and the final
// allocation. A stopped lift motor cannot supply even the normal idle thrust.
void WrenchMixer::LimitLiftRotors(double limit, std::span<double> lower, std::span<double> upper) const {
  if (limit == 1.) return;
  if (!(limit >= 0. && limit <= 1.)) throw std::invalid_argument("Invalid lift rotor availability.");
  for (const auto i : lift_rotors_) {
    upper[i] = std::min(upper[i], limit);
    lower[i] = std::min(lower[i], upper[i]);
  }
}

WrenchMixer::TrimSweep::TrimSweep(const WrenchMixer& mixer, const contracts::Wrench& request, const MixerFeedback& measured,
                                  const aerodynamics::AerodynamicEnvironment& environment, const Units& units)
    : mixer_(mixer), request_(request), environment_(environment), units_(units), compact_(mixer.IsCompact(request, measured, environment)),
      judges_(compact_ && mixer.geometry_.right_angles && units.force_n > 0. && units.moment_nm > 0.) {
  if (measured.rotor_rotations.size() != mixer_.rotors_.size())
    throw std::invalid_argument("Invalid trim rotor count.");
  const double density_ratio = environment_.air_density_kgpm3 / 1.225;
  if (compact_) {
    bounds_ = mixer_.bounds_;
    mixer_.LimitLiftRotors(measured.fixed_lift_limit, bounds_.lower, bounds_.upper);
    nacelles_ = compact::Nacelles(mixer_.geometry_, measured.rotor_rotations, density_ratio);
    request_scaled_ = compact::Scaled(request_, mixer_.geometry_);
    relative_velocity_ned_ = measured.velocity_ned_mps - environment_.wind_velocity_ned_mps;
    moving_ = aerodynamics::SurfaceAir(measured.body_to_ned, measured.velocity_ned_mps, environment_).Moving();
    return;
  }
  feedback_ = measured;
  full_power_.reserve(mixer_.rotors_.size());
  for (std::size_t i = 0; i < mixer_.rotors_.size(); ++i)
    full_power_.push_back(mixer_.rotors_[i].PredictSteadyOutput(1, feedback_.rotor_rotations[i], density_ratio));
}

WrenchMixer::TrimSweep::View WrenchMixer::TrimSweep::LookAt(const foundation::math::Quaternion& attitude) const {
  View view{.attitude = attitude};
  if (!compact_) return view;
  if (!attitude.IsFinite()) throw std::invalid_argument("Invalid allocation feedback dimensions.");
  view.body_to_ned = foundation::math::UnitRotation(attitude);
  if (!judges_) return view;
  view.glimpse = compact::Glimpse(mixer_.geometry_, request_, relative_velocity_ned_, moving_, environment_, view.body_to_ned);
  for (std::size_t i = 0; i < std::min(misses_.size(), missed_); ++i) Judge(view, misses_[i]);
  return view;
}

void WrenchMixer::TrimSweep::Judge(View& view, const compact::Miss& miss) const {
  view.least_residual_squared = std::max(view.least_residual_squared,
      miss.LeastResidualSquared(mixer_.geometry_, bounds_, view.glimpse, units_.force_n, units_.moment_nm));
}

void WrenchMixer::TrimSweep::At(const foundation::math::Quaternion& attitude, WrenchAllocation& result) {
  if (compact_) {
    if (!attitude.IsFinite()) throw std::invalid_argument("Invalid allocation feedback dimensions.");
    const compact::Condition condition(mixer_.geometry_, nacelles_, relative_velocity_ned_, moving_, environment_, attitude, foundation::math::UnitRotation(attitude));
    return mixer_.AllocateCompact(condition, request_, request_scaled_, 0., bounds_, true, result);
  }
  feedback_.body_to_ned = attitude;
  mixer_.AllocateInto(request_, feedback_, 0., false, environment_, full_power_, result);
}

bool WrenchMixer::TrimSweep::At(const View& view, WrenchAllocation& result) {
  if (!compact_) {
    At(view.attitude, result);
    return false;
  }
  const auto& airframe = mixer_.geometry_;
  const compact::Condition condition(airframe, nacelles_, relative_velocity_ned_, moving_, environment_, view.attitude, view.body_to_ned);
  mixer_.AllocateCompact(condition, request_, request_scaled_, 0., bounds_, false, result);
  if (!judges_) return false;
  const auto force = result.residual.force_ned_n, moment = result.residual.torque_body_nm;
  const double residual_squared = std::max(force.NormSquared() / (units_.force_n * units_.force_n), moment.NormSquared() / (units_.moment_nm * units_.moment_nm));
  const auto small = [](double squared, double scale) { return squared < 1e-7 * scale * scale; };
  if (view.least_residual_squared > .5 * residual_squared ||
      (!telling_ && small(force.NormSquared(), airframe.force_scale) && small(moment.NormSquared(), airframe.moment_scale))) return false;
  // The known directions did not tell this residual. The least squares solution cannot move it any further along
  // the gradient of its own problem, and other attitudes mostly miss the request in the same way.
  const double vertical = airframe.vertical_priority * airframe.vertical_priority;
  auto force_body = condition.NedToBody().Of({force.x, force.y, force.z * vertical}) / (airframe.force_scale * airframe.force_scale),
       torque_body = moment / (airframe.moment_scale * airframe.moment_scale);
  compact::DropDamping(airframe, nacelles_, bounds_, view.glimpse, result.commands, force_body, torque_body);
  const compact::Miss miss(airframe, nacelles_, bounds_, force_body, torque_body);
  telling_ = miss.LeastResidualSquared(airframe, bounds_, view.glimpse, units_.force_n, units_.moment_nm) > .1 * residual_squared;
  if (telling_) misses_[missed_++ % misses_.size()] = miss;
  return telling_;
}

void WrenchMixer::TrimSweep::Reconsider(View& view) const {
  if (missed_) Judge(view, misses_[(missed_ - 1) % misses_.size()]);
}

WrenchAllocation WrenchMixer::Allocate(const contracts::Wrench& requested,
                                      const MixerFeedback& feedback, double tilt, bool rotor_cutoff) const {
  WrenchAllocation result;
  const auto& environment = model_.environment;
  if (tilt >= 0 && tilt <= 1 && IsCompact(requested, feedback, environment)) {
    auto bounds = bounds_;
    LimitLiftRotors(feedback.fixed_lift_limit, bounds.lower, bounds.upper);
    if (rotor_cutoff) std::fill_n(bounds.lower, geometry_.rotors, 0.0), std::fill_n(bounds.upper, geometry_.rotors, 0.0);
    const compact::Nacelles nacelles(geometry_, feedback.rotor_rotations, environment.air_density_kgpm3 / 1.225);
    const compact::Condition condition(geometry_, nacelles, feedback.velocity_ned_mps - environment.wind_velocity_ned_mps,
        aerodynamics::SurfaceAir(feedback.body_to_ned, feedback.velocity_ned_mps, environment).Moving(), environment,
        feedback.body_to_ned, foundation::math::UnitRotation(feedback.body_to_ned));
    AllocateCompact(condition, requested, compact::Scaled(requested, geometry_), tilt, bounds, true, result);
  } else {
    AllocateInto(requested, feedback, tilt, rotor_cutoff, environment, {}, result);
  }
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
  LimitLiftRotors(feedback.fixed_lift_limit, lower, upper);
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
  aerodynamics::SurfaceAir air(feedback.body_to_ned, feedback.velocity_ned_mps, environment);
  for (std::size_t i = 0; i < surfaces_.size(); ++i) {
    flows.push_back(air.Of(surfaces_[i]));
    neutral.push_back(flows.back().At(0.0 * model_.surfaces[i].actuator.rotation_rate_rad_per_unit));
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
}  // namespace aerodt::engine::simulation::control::simple_flight

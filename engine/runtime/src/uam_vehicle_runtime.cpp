#include "aerodt/engine/runtime/uam_vehicle_runtime.hpp"

#include "aerodt/engine/simulation/actuation/settled_nacelle.hpp"

#include <cmath>
#include <algorithm>
#include "aerodt/engine/simulation/control/simple_flight/ground_truth_state_estimator.hpp"
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>
#include <utility>

namespace aerodt::engine::runtime {
namespace {

constexpr double kSeaLevelAirDensityKgM3 = 1.225;

// The velocity that brings an aircraft with a velocity controller to a position.
[[nodiscard]] simulation::control::simple_flight::VelocityYawAngleGoalNed VelocityTowards(
    const simulation::control::simple_flight::PositionYawRateGoalNed& goal, const contracts::VehicleState& state) {
  const auto left_m = goal.position_ned_m - state.position_ned_m;
  const double yaw_rad = simulation::control::simple_flight::GroundTruthStateEstimator(state).RollPitchYawRad().z;
  return {.velocity_ned_mps = {std::clamp(.25 * left_m.x, -6., 6.), std::clamp(.25 * left_m.y, -6., 6.),
                               std::clamp(.25 * left_m.z, -2.5, 2.5)},
          .yaw_angle_ned_rad = yaw_rad + 2 * goal.yaw_rate_body_radps};
}

}  // namespace

UamVehicleRuntime::UamVehicleRuntime(UamRuntimeConfig config)
    : config_(std::move(config)),
      physics_(config_.fast_physics),
      mixer_(config_.airframe, config_.mixer,
          simulation::control::simple_flight::UsesWrenchAllocation(config_.airframe)
              ? std::optional(BuildWrenchMixerModel(config_)) : std::nullopt),
      multirotor_controller_(config_.simple_flight.multirotor),
      tiltrotor_controller_(config_.simple_flight),
      sensors_(config_.sensors) {
  ValidateAndIndexTopology();
  rotors_.reserve(config_.rotors.size());
  for (const auto& rotor : config_.rotors) rotors_.emplace_back(rotor.parameters);
  tilts_.reserve(config_.tilts.size());
  for (const auto& tilt : config_.tilts) tilts_.emplace_back(tilt.parameters);
  control_surfaces_.reserve(config_.lifting_surfaces.size());
  for (const auto& surface : config_.lifting_surfaces) {
    control_surfaces_.emplace_back(surface.control_parameters);
  }
  using simulation::control::simple_flight::ControllerKind;
  if (config_.model_based_tiltrotor_control) {
    if (config_.controller_kind != ControllerKind::simple_flight &&
        config_.controller_kind != ControllerKind::model_based_tiltrotor_h2)
      throw std::invalid_argument("Conflicting controller policies.");
    config_.controller_kind = ControllerKind::model_based_tiltrotor_h2;
  }
  using simulation::control::simple_flight::Airframe;
  const bool front_airframe = config_.airframe == Airframe::vtol_front_tiltrotor;
  const bool joby_airframe = config_.airframe == Airframe::vtol_joby_tiltrotor;
  const bool octo_airframe = config_.airframe == Airframe::vtol_octo_tiltrotor;
  if (front_airframe != (config_.controller_kind == ControllerKind::front_tiltrotor) ||
      joby_airframe != (config_.controller_kind == ControllerKind::joby_tiltrotor) ||
      octo_airframe != (config_.controller_kind == ControllerKind::octo_tiltrotor))
    throw std::invalid_argument("Tilt airframe requires its assigned geometry-aware controller.");
  if (config_.controller_kind == ControllerKind::model_based_tiltrotor_h2 &&
      config_.airframe != simulation::control::simple_flight::Airframe::vtol_quad_tiltrotor)
    throw std::invalid_argument("H2 is validated only for the four-tilt airframe.");
  if (front_airframe || joby_airframe || octo_airframe) {
    front_tilt_controller_.emplace(config_.fast_physics.mass_kg,
        config_.fast_physics.inertia_body_kg_m2, config_.fast_physics.gravity_ned_mps2,
        config_.simple_flight, config_.front_tilt_control);
  }
  if(config_.controller_kind == ControllerKind::model_based_tiltrotor_h2){
    using namespace simulation::control::simple_flight;
    ModelBasedTiltrotorParameters m;
    m.mass_kg=config_.fast_physics.mass_kg;m.gravity_ned_mps2=config_.fast_physics.gravity_ned_mps2;m.inertia=config_.fast_physics.inertia_body_kg_m2;
    m.environment=config_.fast_physics.aerodynamic_environment;m.drag_faces=config_.fast_physics.drag_faces;
    m.surfaces=config_.fast_physics.lifting_surfaces;m.mixer=config_.mixer;
    m.tilt_max_rad=config_.tilts.at(0).parameters.angle_max_rad;
    m.rotors.resize(config_.mixer.rotor_count);
    for (std::size_t i = 0; i < config_.rotors.size(); ++i)
      m.rotors.at(rotor_commands_[i]) = config_.rotors[i].parameters;
    m.surface_command_index = surface_commands_;
    for (const auto& surface : config_.lifting_surfaces)
      m.surface_angle_per_unit.push_back(surface.control_parameters.rotation_rate_rad_per_unit);
    model_based_controller_.emplace(std::move(m),config_.simple_flight);
  }
  Reset();
}

UamTickResult UamVehicleRuntime::AdvanceGroundAssist(double forward,double right,double yaw_rate,double down,double collective) {
  if (!std::isfinite(collective) || collective < 0 || collective > 1)
    throw std::invalid_argument("ground assist collective must be in [0, 1]");
  const auto& state=physics_.AdvanceGroundAssist(config_.step,forward,right,yaw_rate,down);
  UpdateWeather(state);
  auto sensors = sensors_.Update(config_.entity_id, state);
  PrepareControllerPath(ControllerPath::direct);
  // Preserve actuator spool-up during the ground-motion assist.
  // The next airborne tick receives this same physical rotor state.
  simulation::control::simple_flight::ControlAxes controls;
  controls.throttle = collective;
  controls.rotor_cutoff = collective <= 0;
  if (front_tilt_controller_) {
    double max_thrust = 0;
    for (const auto& rotor : rotors_) max_thrust += rotor.MaxThrustN();
    if (config_.flight_weather)
      max_thrust *= Environment().air_density_kgpm3 / kSeaLevelAirDensityKgM3;
    controls.wrench_request = contracts::Wrench{.force_ned_n =
        state.orientation_body_to_ned.Rotate({0, 0, -collective * max_thrust})};
  }
  return FinishTick(controls,tiltrotor_controller_.TransitionState(),state,std::move(sensors));
}

// Apply the new sample only after consuming the previous tick's wrench.
// Config retains its immutable departure values, including on replay/reset.
void UamVehicleRuntime::UpdateWeather(const contracts::VehicleState& state) {
  if (!config_.flight_weather && !config_.wind_program) return;
  const double height = config_.initial_position_ned_m.z - state.position_ned_m.z;
  auto atmosphere = config_.flight_weather ? config_.flight_weather->AtHeight(height) : config_.fast_physics.aerodynamic_environment;
  if (wind_override_) {
    atmosphere.wind_velocity_ned_mps = *wind_override_;
  } else if (config_.wind_program) {
    const auto [north, east, down] = config_.wind_program->At(std::chrono::duration<double>(state.time.elapsed).count());
    atmosphere.wind_velocity_ned_mps = {north, east, down};
  } else if (config_.wind_profile != GustProfile::kSteady) {
    const auto& base = atmosphere.wind_velocity_ned_mps;
    const double time_s = std::chrono::duration<double>(state.time.elapsed).count();
    const auto [north, east, down] =
        GustAt({base.x, base.y, base.z}, config_.wind_profile, time_s, std::hypot(base.x, base.y));
    atmosphere.wind_velocity_ned_mps = {north, east, down};
  }
  ApplyEnvironment(atmosphere);
}

void UamVehicleRuntime::SetWind(const foundation::math::Vector3& velocity_ned_mps) {
  if (config_.flight_weather) throw std::invalid_argument("The weather station owns the flight wind.");
  OverrideWind(velocity_ned_mps);
}

void UamVehicleRuntime::OverrideWind(const foundation::math::Vector3& velocity_ned_mps) {
  wind_override_ = velocity_ned_mps;
  auto atmosphere = Environment();
  atmosphere.wind_velocity_ned_mps = velocity_ned_mps;
  ApplyEnvironment(atmosphere);
}

void UamVehicleRuntime::ApplyEnvironment(const simulation::aerodynamics::AerodynamicEnvironment& atmosphere) {
  physics_.SetAerodynamicEnvironment(atmosphere);
  mixer_.SetEnvironment(atmosphere);
  if (model_based_controller_) model_based_controller_->SetEnvironment(atmosphere);
}

void UamVehicleRuntime::Reset() {
  contracts::VehicleState initial;
  initial.position_ned_m = config_.initial_position_ned_m;
  initial.orientation_body_to_ned = config_.initial_orientation_body_to_ned;
  Reset(initial);
}

void UamVehicleRuntime::Reset(const contracts::VehicleState& state) {
  physics_.Reset(state);
  wind_override_.reset();
  if (config_.flight_weather || config_.wind_program) UpdateWeather(state);
  else ApplyEnvironment(config_.fast_physics.aerodynamic_environment);
  sensors_.Reset(state);
  multirotor_controller_.Reset();
  tiltrotor_controller_.Reset();
  controller_path_ = ControllerPath::none;
  pending_wrench_ = {};
  actual_tilt_rad_=0;
  if(model_based_controller_)model_based_controller_->Reset();
  if (front_tilt_controller_) front_tilt_controller_->Reset();
  front_tilt_diagnostics_.reset();
  model_based_diagnostics_.reset();
  for (auto& rotor : rotors_) rotor.Reset();
  for (auto& tilt : tilts_) tilt.Reset();
  for (std::size_t index = 0; index < control_surfaces_.size(); ++index) {
    control_surfaces_[index].Reset();
    physics_.SetControlSurfaceAngle(index, 0.0);
  }
}

UamTickResult UamVehicleRuntime::Advance(
    const simulation::control::simple_flight::ControlAxes& controls,
    const contracts::ContactObservation& contact_observation) {
  if (front_tilt_controller_ && !controls.wrench_request)
    throw std::invalid_argument("Front tilt direct input requires a physical wrench request.");
  // The pending wrench was produced after the preceding physics step.
  const auto& state = physics_.Advance(
      config_.step, pending_wrench_, contact_observation, config_.contact);
  UpdateWeather(state);
  auto sensors = sensors_.Update(config_.entity_id, state);
  PrepareControllerPath(ControllerPath::direct);
  return FinishTick(controls, tiltrotor_controller_.TransitionState(), state,
                    std::move(sensors));
}

UamTickResult UamVehicleRuntime::AdvanceAttitudeGoal(
    const simulation::control::simple_flight::AttitudeThrottleGoal& goal,
    const contracts::ContactObservation& contact_observation) {
  if (!model_based_controller_ && !front_tilt_controller_)
    throw std::invalid_argument("Physical manual attitude requires a model controller.");
  const auto& state = physics_.Advance(config_.step, pending_wrench_, contact_observation, config_.contact);
  UpdateWeather(state);
  auto sensors = sensors_.Update(config_.entity_id, state);
  PrepareControllerPath(ControllerPath::direct);
  if (front_tilt_controller_) {
    auto feedback = ActuatorFeedback();
    const auto controls = front_tilt_controller_->UpdateAttitude(goal, state, feedback, mixer_);
    return FinishTick(controls, tiltrotor_controller_.TransitionState(), state, std::move(sensors), std::move(feedback));
  }
  const auto controls = model_based_controller_->UpdateAttitude(goal, state, actual_tilt_rad_);
  return FinishTick(controls, tiltrotor_controller_.TransitionState(), state, std::move(sensors));
}

UamTickResult UamVehicleRuntime::AdvancePositionGoal(
    const simulation::control::simple_flight::PositionYawRateGoalNed& goal,
    const contracts::ContactObservation& contact_observation) {
  // Preserve the legacy firmware order: physics and its ground-truth estimate
  // are updated before SimpleFlight calculates this tick's actuator command.
  const auto& state = physics_.Advance(
      config_.step, pending_wrench_, contact_observation, config_.contact);
  UpdateWeather(state);
  auto sensors = sensors_.Update(config_.entity_id, state);
  PrepareControllerPath(ControllerPath::position);
  if (front_tilt_controller_) {
    const auto velocity = VelocityTowards(goal, state);
    auto feedback = ActuatorFeedback();
    auto out = front_tilt_controller_->Update(velocity, false, state, feedback, config_.step, mixer_);
    front_tilt_diagnostics_ = out;
    return FinishTick(out.controls, out.transition, state, std::move(sensors), std::move(feedback));
  }
  if(model_based_controller_){
    const auto velocity = VelocityTowards(goal, state);
    auto out=model_based_controller_->Update(velocity,false,state,actual_tilt_rad_,config_.step);
    model_based_diagnostics_=out;
    return FinishTick(out.controls,out.transition,state,std::move(sensors));
  }
  const auto controller_output =
      multirotor_controller_.Update(goal, state, config_.step);
  return FinishTick(controller_output.controls,
                    tiltrotor_controller_.TransitionState(), state,
                    std::move(sensors));
}

UamTickResult UamVehicleRuntime::AdvanceVelocityGoal(
    const simulation::control::simple_flight::VelocityYawRateGoalNed& goal,
    bool fixed_wing_requested,
    const contracts::ContactObservation& contact_observation) {
  const auto& state = physics_.Advance(
      config_.step, pending_wrench_, contact_observation, config_.contact);
  UpdateWeather(state);
  auto sensors = sensors_.Update(config_.entity_id, state);
  PrepareControllerPath(ControllerPath::velocity);
  if (config_.airframe == simulation::control::simple_flight::Airframe::vtol_quad_pusher) {
    const auto& aero = Environment();
    const auto wing = simulation::aerodynamics::CalculateLiftDragWrench(
        config_.fast_physics.lifting_surfaces, state.orientation_body_to_ned,
        state.linear_velocity_ned_mps, aero);
    double max_lift_n = 0;
    for (std::size_t i = 0; i < rotors_.size(); ++i)
      if (rotor_commands_[i] < 4) max_lift_n += rotors_[i].MaxThrustN();
    max_lift_n *= aero.air_density_kgpm3 / kSeaLevelAirDensityKgM3;
    const double heading = simulation::control::simple_flight::GroundTruthStateEstimator(state).RollPitchYawRad().z;
    const double forward_wind = aero.wind_velocity_ned_mps.x * std::cos(heading) +
                                aero.wind_velocity_ned_mps.y * std::sin(heading);
    const double wing_lift_n = -wing.force_ned_n.z;
    const auto controls = multirotor_controller_.UpdateLiftCruise(goal, state, config_.step,
        FixedWingAllowed(fixed_wing_requested), config_.simple_flight,
        forward_wind, max_lift_n > 0 ? wing_lift_n / max_lift_n : 0);
    auto result = FinishTick(controls, {}, state, std::move(sensors));
    result.upward_wing_force_n = wing_lift_n;
    return result;
  }
  if (front_tilt_controller_) {
    using namespace simulation::control::simple_flight;
    VelocityYawAngleGoalNed velocity{.velocity_ned_mps=goal.velocity_ned_mps,
        .yaw_angle_ned_rad=GroundTruthStateEstimator(state).RollPitchYawRad().z+2*goal.yaw_rate_body_radps};
    auto feedback = ActuatorFeedback();
    auto out = front_tilt_controller_->Update(velocity, FixedWingAllowed(fixed_wing_requested), state, feedback, config_.step, mixer_);
    front_tilt_diagnostics_ = out;
    return FinishTick(out.controls, out.transition, state, std::move(sensors), std::move(feedback));
  }
  if(model_based_controller_){
    using namespace simulation::control::simple_flight;
    VelocityYawAngleGoalNed velocity{.velocity_ned_mps=goal.velocity_ned_mps,.yaw_angle_ned_rad=GroundTruthStateEstimator(state).RollPitchYawRad().z+2*goal.yaw_rate_body_radps};
    auto out=model_based_controller_->Update(velocity,FixedWingAllowed(fixed_wing_requested),state,actual_tilt_rad_,config_.step);
    model_based_diagnostics_=out;
    return FinishTick(out.controls,out.transition,state,std::move(sensors));
  }
  const auto controller_output = tiltrotor_controller_.Update(
      goal, FixedWingAllowed(fixed_wing_requested), state, config_.step);
  return FinishTick(controller_output.controls, controller_output.transition,
                    state, std::move(sensors));
}

UamTickResult UamVehicleRuntime::AdvanceVelocityGoal(
    const simulation::control::simple_flight::VelocityYawAngleGoalNed& goal,
    bool fixed_wing_requested,
    const contracts::ContactObservation& contact_observation) {
  UamTickResult result;
  AdvanceVelocityGoalInto(result, goal, fixed_wing_requested, contact_observation);
  return result;
}

void UamVehicleRuntime::AdvanceVelocityGoalInto(
    UamTickResult& result,
    const simulation::control::simple_flight::VelocityYawAngleGoalNed& goal,
    bool fixed_wing_requested,
    const contracts::ContactObservation& contact_observation) {
  if (config_.airframe == simulation::control::simple_flight::Airframe::vtol_quad_pusher) {
    const double yaw = simulation::control::simple_flight::GroundTruthStateEstimator(State()).RollPitchYawRad().z;
    const double yaw_error = std::remainder(goal.yaw_angle_ned_rad - yaw, 2 * std::acos(-1.0));
    result = AdvanceVelocityGoal(simulation::control::simple_flight::VelocityYawRateGoalNed{
        .velocity_ned_mps = goal.velocity_ned_mps, .yaw_rate_body_radps = yaw_error},
        fixed_wing_requested, contact_observation);
    return;
  }
  const auto& state = physics_.Advance(
      config_.step, pending_wrench_, contact_observation, config_.contact);
  UpdateWeather(state);
  auto sensors = sensors_.Update(config_.entity_id, state);
  PrepareControllerPath(ControllerPath::velocity);
  if (front_tilt_controller_) {
    auto feedback = ActuatorFeedback();
    feedback.fixed_lift_limit = goal.fixed_lift_limit;
    auto out = front_tilt_controller_->Update(goal, FixedWingAllowed(fixed_wing_requested), state, feedback, config_.step, mixer_);
    front_tilt_diagnostics_ = out;
    return FinishTickInto(result, out.controls, out.transition, state, std::move(sensors), std::move(feedback));
  }
  if(model_based_controller_){
    auto out=model_based_controller_->Update(goal,FixedWingAllowed(fixed_wing_requested),state,actual_tilt_rad_,config_.step);
    model_based_diagnostics_=out;
    return FinishTickInto(result, out.controls,out.transition,state,std::move(sensors));
  }
  const auto controller_output = tiltrotor_controller_.Update(
      goal, FixedWingAllowed(fixed_wing_requested), state, config_.step);
  return FinishTickInto(result, controller_output.controls, controller_output.transition,
                    state, std::move(sensors));
}

UamTickResult UamVehicleRuntime::FinishTick(
    const simulation::control::simple_flight::ControlAxes& controls,
    const simulation::control::simple_flight::FlightModeTransitionOutput& transition,
    const contracts::VehicleState& state,
    contracts::SensorFrame sensors,
    simulation::control::simple_flight::MixerFeedback feedback) {
  UamTickResult result;
  FinishTickInto(result, controls, transition, state, std::move(sensors), std::move(feedback));
  return result;
}

void UamVehicleRuntime::FinishTickInto(
    UamTickResult& result,
    const simulation::control::simple_flight::ControlAxes& controls,
    const simulation::control::simple_flight::FlightModeTransitionOutput& transition,
    const contracts::VehicleState& state,
    contracts::SensorFrame sensors,
    simulation::control::simple_flight::MixerFeedback feedback) {
  if (front_tilt_controller_) {
    if (!controls.wrench_request) throw std::invalid_argument("Missing tilt controller wrench request.");
    if (feedback.rotor_rotations.empty()) feedback = ActuatorFeedback();
    result.allocation = mixer_.AllocateWrench(*controls.wrench_request, feedback, controls.tilt, controls.rotor_cutoff);
    result.actuator_commands = result.allocation->commands;
  } else {
    result.allocation.reset();
    result.actuator_commands = mixer_.Mix(controls);
  }
  const auto& commands = result.actuator_commands;
  result.tilts.resize(tilts_.size());
  actual_tilt_rad_ = 0.;
  for (std::size_t i = 0; i < tilts_.size(); ++i) {
    auto& tilt = result.tilts[i];
    if (tilt.id != config_.tilts[i].id) tilt.id = config_.tilts[i].id;  // the output may come from another airframe
    tilt.value = tilts_[i].Update(commands[tilt_commands_[i]], config_.step);
    rotors_[tilt_targets_[i]].SetTilt(tilt.value.rotation);
    if (model_based_controller_) actual_tilt_rad_ += std::abs(tilt.value.angle_rad);
  }
  if (!tilts_.empty()) actual_tilt_rad_ /= tilts_.size();

  const double density_ratio = Environment().air_density_kgpm3 / kSeaLevelAirDensityKgM3;
  using simulation::actuation::RotorActuator;
  namespace settled = simulation::actuation::settled;
  const bool upright = !config_.report_rotor_vectors && settled::PlainDensity(density_ratio) &&
      std::all_of(rotors_.begin(), rotors_.end(), [](const RotorActuator& rotor) { return rotor.IsSettled(); });
  bool certain = true;
  simulation::actuation::RotorWrenchSum sum;
  result.rotors.resize(rotors_.size());
  for (std::size_t i = 0; i < rotors_.size(); ++i) {
    auto& rotor = result.rotors[i];
    if (rotor.id != config_.rotors[i].id) rotor.id = config_.rotors[i].id;
    rotors_[i].SetAirDensityRatio(density_ratio);
    rotor.value = rotors_[i].Update(commands[rotor_commands_[i]], config_.step, upright ? RotorActuator::Loads::as_if_upright : RotorActuator::Loads::exact);
    certain = certain && settled::PlainCommand(rotor.value.filtered_control);
    sum.Add(rotor.value);
  }

  result.control_surfaces.resize(control_surfaces_.size());
  for (std::size_t i = 0; i < control_surfaces_.size(); ++i) {
    auto& surface = result.control_surfaces[i];
    if (surface.id != config_.lifting_surfaces[i].control_actuator_id) surface.id = config_.lifting_surfaces[i].control_actuator_id;
    surface.value = control_surfaces_[i].Update(commands[surface_commands_[i]], config_.step);
    physics_.SetControlSurfaceAngle(i, surface.value.angle_rad);
  }

  pending_wrench_ = sum.Resolve(state.orientation_body_to_ned);
  if (upright && !(certain && settled::IsCertain(pending_wrench_, state.orientation_body_to_ned))) {
    simulation::actuation::RotorWrenchSum exact;
    for (const auto& rotor : rotors_) exact.Add(rotor.Exact());
    pending_wrench_ = exact.Resolve(state.orientation_body_to_ned);
  }
  if (result.state.entity_id != config_.entity_id) result.state.entity_id = config_.entity_id;
  result.state.vehicle = state; result.state.is_grounded = physics_.IsGrounded();
  result.sensors = std::move(sensors);
  result.controller_output = controls;
  result.transition = transition;
  result.next_step_wrench = pending_wrench_;
  result.model_based_diagnostics = model_based_diagnostics_;
  result.front_tilt_diagnostics = front_tilt_diagnostics_;
  result.upward_wing_force_n = 0.;
}

// A multirotor airframe has no wing to fly on: a fixed-wing request is an
// operational input it cannot honour, so it keeps the multirotor blend.
bool UamVehicleRuntime::FixedWingAllowed(bool fixed_wing_requested) const noexcept {
  return fixed_wing_requested && config_.simple_flight.fixed_wing_capable;
}

void UamVehicleRuntime::PrepareControllerPath(ControllerPath path) {
  if (controller_path_ == path) return;
  if (path == ControllerPath::direct && front_tilt_controller_) {
    front_tilt_controller_->Reset();
    front_tilt_diagnostics_.reset();
  }
  if (path == ControllerPath::velocity) {
    tiltrotor_controller_.Reset();
  } else {
    multirotor_controller_.Reset();
    tiltrotor_controller_.Reset();
  }
  controller_path_ = path;
}

const UamRuntimeConfig& UamVehicleRuntime::Config() const noexcept { return config_; }

const contracts::VehicleState& UamVehicleRuntime::State() const noexcept {
  return physics_.State();
}

const contracts::Wrench& UamVehicleRuntime::PendingWrench() const noexcept {
  return pending_wrench_;
}

bool UamVehicleRuntime::IsGrounded() const noexcept {
  return physics_.IsGrounded();
}

simulation::control::simple_flight::MixerFeedback UamVehicleRuntime::ActuatorFeedback() const {
  simulation::control::simple_flight::MixerFeedback feedback;
  feedback.rotor_rotations.reserve(rotors_.size());
  feedback.surface_angles_rad.reserve(control_surfaces_.size());
  feedback.body_to_ned = physics_.State().orientation_body_to_ned;
  feedback.velocity_ned_mps = physics_.State().linear_velocity_ned_mps;
  for (const auto& rotor : rotors_) feedback.rotor_rotations.push_back(rotor.TiltRotation());
  for (const auto& surface : control_surfaces_) feedback.surface_angles_rad.push_back(surface.AngleRad());
  return feedback;
}

void UamVehicleRuntime::ValidateAndIndexTopology() {
  if (config_.entity_id.empty() || config_.step.count() <= 0) {
    throw std::invalid_argument("UAM runtime identity and step must be configured.");
  }
  if (config_.mixer.actuator_count != config_.actuator_order.size() ||
      config_.mixer.rotor_count != config_.rotors.size() ||
      config_.fast_physics.lifting_surfaces.size() !=
          config_.lifting_surfaces.size()) {
    throw std::invalid_argument("UAM runtime topology sizes are inconsistent.");
  }
  const auto topology = simulation::control::simple_flight::TopologyOf(config_.airframe);
  if (config_.rotors.size() != topology.rotor_count ||
      config_.tilts.size() != topology.tilt_count ||
      (!topology.lifting_surfaces_allowed && !config_.lifting_surfaces.empty())) {
    throw std::invalid_argument("UAM actuator topology does not match the declared airframe.");
  }
  if (config_.simple_flight.fixed_wing_capable != topology.fixed_wing_capable) {
    throw std::invalid_argument("UAM fixed-wing capability does not match the declared airframe.");
  }
  if (config_.airframe == simulation::control::simple_flight::Airframe::vtol_quad_pusher) {
    const auto& flight = config_.simple_flight;
    const double max_speed = flight.fixed_wing.velocity.maximum[simulation::control::simple_flight::kPitchAxis];
    if (flight.fixed_wing_stall_speed_mps > flight.fixed_wing_forward_speed_mps ||
        max_speed < flight.fixed_wing_forward_speed_mps || config_.lifting_surfaces.empty())
      throw std::invalid_argument("Lift-and-cruise requires a wing and an ordered cruise speed envelope.");
  }

  std::unordered_set<std::string> declared_ids;
  std::unordered_map<std::string, std::size_t> command_by_id, rotor_by_id;
  for (std::size_t index = 0; index < config_.actuator_order.size(); ++index) {
    const auto& id = config_.actuator_order[index];
    if (id.empty() || !command_by_id.emplace(id, index).second) {
      throw std::invalid_argument("UAM actuator order contains an empty or duplicate ID.");
    }
  }
  for (std::size_t index = 0; index < config_.rotors.size(); ++index) {
    const auto& id = config_.rotors[index].id;
    if (!declared_ids.insert(id).second || command_by_id.count(id) == 0 ||
        !rotor_by_id.emplace(id, index).second) {
      throw std::invalid_argument("UAM rotor topology contains an invalid ID.");
    }
    if (!simulation::control::simple_flight::UsesWrenchAllocation(config_.airframe) &&
        command_by_id.at(id) >= config_.mixer.rotor_count) {
      throw std::invalid_argument("UAM rotor must occupy the rotor prefix of actuator order.");
    }
    rotor_commands_.push_back(command_by_id.at(id));
  }
  for (const auto& tilt : config_.tilts) {
    if (!declared_ids.insert(tilt.id).second ||
        command_by_id.count(tilt.id) == 0 ||
        rotor_by_id.count(tilt.target_rotor_id) == 0) {
      throw std::invalid_argument("UAM tilt topology contains an invalid reference.");
    }
    tilt_commands_.push_back(command_by_id.at(tilt.id));
    tilt_targets_.push_back(rotor_by_id.at(tilt.target_rotor_id));
  }
  for (const auto& surface : config_.lifting_surfaces) {
    if (surface.control_actuator_id.empty() ||
        !declared_ids.insert(surface.control_actuator_id).second ||
        command_by_id.count(surface.control_actuator_id) == 0) {
      throw std::invalid_argument("UAM control-surface topology contains an invalid ID.");
    }
    surface_commands_.push_back(command_by_id.at(surface.control_actuator_id));
  }
  if (declared_ids.size() != config_.actuator_order.size()) {
    throw std::invalid_argument("UAM actuator order contains unsupported actuator IDs.");
  }
}

}  // namespace aerodt::engine::runtime

#include "aerodt/digital_twin/simulation/control/simple_flight/front_tiltrotor_controller.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/ground_truth_state_estimator.hpp"

#include "aerodt/digital_twin/simulation/control/simple_flight/attitude_tracking.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>
#include <stdexcept>
#include <utility>

namespace aerodt::digital_twin::simulation::control::simple_flight {
using foundation::math::Vector3;
using foundation::math::Quaternion;
namespace {
double Limit(double v, double limit) { return std::clamp(v, -limit, limit); }
double Wrap(double v) { return std::remainder(v, 2 * std::numbers::pi); }
}
FrontTiltrotorController::FrontTiltrotorController(double mass, foundation::math::Matrix3 inertia,
    Vector3 gravity, SimpleFlightParameters control, FrontTiltControlParameters transition)
    : mass_(mass), inertia_(inertia), gravity_(gravity), control_(control), transition_(transition) {
  if (!(mass > 0) || !(transition.tilt_rate_radps > 0) ||
      !(transition.attached_flow_speed_mps > transition.transition_start_speed_mps) || !(transition.reference_frequency_radps > 0) ||
      !(transition.reference_rate_radps > 0) || !(transition.reference_acceleration_radps2 > 0) ||
      !(transition.full_tilt_speed_mps > transition.transition_start_speed_mps) ||
      !std::isfinite(transition.speed_hysteresis_mps) || transition.speed_hysteresis_mps < 0 ||
      !std::isfinite(transition.rotor_supported_turn_tilt_rad) || transition.rotor_supported_turn_tilt_rad < 0 ||
      transition.rotor_supported_turn_tilt_rad > std::numbers::pi/2)
    throw std::invalid_argument("Invalid front tilt controller configuration.");
  if (transition.measured_reserve_governor &&
      (transition.transition_reserve_surface_ids.empty() ||
       !std::isfinite(transition.surface_recovery_use) || transition.surface_recovery_use <= 0 ||
       transition.surface_recovery_use >= transition.maximum_surface_use ||
       !std::isfinite(transition.reserve_recovery_tilt_rad) || transition.reserve_recovery_tilt_rad < 0 ||
       transition.reserve_recovery_tilt_rad > std::numbers::pi/2 ||
       !std::isfinite(transition.surface_recovery_hold_s) || transition.surface_recovery_hold_s <= 0))
    throw std::invalid_argument("Invalid measured transition reserve configuration.");
}
void FrontTiltrotorController::Reset() {
  tilt_command_rad_ = 0; elapsed_since_trim_s_ = 1; trim_ = {};
  last_reference_ = {}; reference_rate_ = {}; has_reference_ = false;
  tilt_permitted_ = false; acceleration_fraction_ = 1; mode_ = FlightMode::multirotor;
  surface_reserve_limited_=false; surface_recovery_s_=0;
}
ControlAxes FrontTiltrotorController::UpdateAttitude(const AttitudeThrottleGoal& goal,
    const contracts::VehicleState& state, const MixerFeedback& feedback,
    const SimpleFlightMixer& mixer) const {
  for (double v : {goal.roll_rad, goal.pitch_rad, goal.yaw_rate_radps, goal.collective, goal.tilt})
    if (!std::isfinite(v)) throw std::invalid_argument("Nonfinite manual attitude goal");
  const auto& model = mixer.Geometry().Model();
  std::vector<double> commands(model.limits.actuator_count, 0.0);
  for (const auto& rotor : model.rotors)
    commands[rotor.command_index] = std::clamp(goal.collective, 0.0, 1.0);
  // Predict the collective's force with the actual rotor directions and wing
  // flow. The same mixer then redistributes individual thrust for attitude.
  auto request = mixer.Geometry().Predict(commands, feedback);
  const auto angles = GroundTruthStateEstimator(state).RollPitchYawRad();
  const auto& tuning = control_.model_based;
  const double wn = tuning.hover_attitude_frequency_radps;
  const auto omega = state.angular_velocity_body_radps;
  const Vector3 alpha{
    wn*wn*Wrap(goal.roll_rad-angles.x)-2*tuning.damping_ratio*wn*omega.x,
    wn*wn*Wrap(goal.pitch_rad-angles.y)-2*tuning.damping_ratio*wn*omega.y,
    2*tuning.damping_ratio*tuning.yaw_frequency_radps*(goal.yaw_rate_radps-omega.z)};
  request.torque_body_nm = inertia_*alpha + omega.Cross(inertia_*omega);
  ControlAxes controls;
  controls.throttle = std::clamp(goal.collective, 0.0, 1.0);
  controls.rotor_cutoff = goal.collective <= 0;
  // Direct manual attitude is rotor-borne. Forward flight uses the existing
  // speed/altitude assistance and its lift/headroom-gated tilt transition.
  controls.tilt = 0;
  controls.wrench_request = request;
  return controls;
}
FrontTiltrotorController::Trim FrontTiltrotorController::FindTrim(
    const contracts::Wrench& request, double roll, double yaw,
    const MixerFeedback& measured, const SimpleFlightMixer& mixer, bool require_attached_flow) const {
  Trim best;
  const auto& model = mixer.Geometry().Model();
  WrenchMixer::TrimSweep sweep(mixer.Geometry(), request, measured);
  WrenchAllocation allocation;
  const auto relative = measured.velocity_ned_mps - model.environment.wind_velocity_ned_mps;
  const double forward_flow = std::hypot(relative.x, relative.y);
  const double detached_penalty = transition_.reserve_aware_trim ? 1e12 : 1000.;
  double trim_roll = roll;
  // Refinement revisits its center and clamped limits. An identical attitude
  // within this search has identical allocation/cost and cannot improve best
  // a second time. This cache never crosses a request or measured state.
  std::vector<std::pair<double, double>> sampled;
  sampled.reserve(147);
  const auto sample = [&](double pitch) {
    const auto attitude = std::pair{trim_roll, pitch};
    if (std::find(sampled.begin(), sampled.end(), attitude) != sampled.end()) return;
    sampled.push_back(attitude);
    const auto body_to_ned = Quaternion::FromRollPitchYaw(trim_roll, pitch, yaw);
    bool attached = true;
    // Avoid the positive post-stall pitch branch as forward flow develops.
    // A steep rotor-supported climb has negative incidence: do not demand
    // a nose-up wing trim to cure that before there is useful forward flow.
    if (require_attached_flow && forward_flow > transition_.transition_start_speed_mps) {
      for (const auto& s : model.surfaces) {
        const auto& p = s.surface.parameters;
        if (p.lift_slope_per_rad <= 0) continue;
        const auto local = (body_to_ned * s.surface.orientation_surface_to_body).Conjugate().Rotate(relative);
        const double alpha = p.alpha_zero_rad + std::atan2(-p.upward_surface.Dot(local), p.forward_surface.Dot(local));
        const double limit = p.alpha_stall_rad-transition_.wing_stall_margin_rad;
        attached = attached && alpha <= limit &&
            (forward_flow < transition_.attached_flow_speed_mps || alpha >= -limit);
        if (!attached) break;
      }
    }
    // Residual and reserve costs are nonnegative. Skip the solve only
    // when even a perfect detached candidate cannot improve the best one.
    if (!attached && best.cost <= detached_penalty) return;
    sweep.At(body_to_ned, allocation);
    double cost;
    if (transition_.reserve_aware_trim) {
      double headroom=1., surface_use=0.;
      for (const auto& r:model.rotors)
        headroom=std::min(headroom,1-allocation.commands[r.command_index]);
      for (const auto& s:model.surfaces)
        surface_use=std::max(surface_use,std::abs(allocation.commands[s.command_index]));
      const double error=std::max(
          allocation.residual.force_ned_n.NormSquared()/std::pow(transition_.trim_force_tolerance_n,2),
          allocation.residual.torque_body_nm.NormSquared()/std::pow(transition_.trim_moment_tolerance_nm,2));
      const double shortfall=std::max(0.,transition_.minimum_rotor_headroom-headroom)+
          std::max(0.,surface_use-transition_.maximum_surface_use);
      // Keep force/moment accuracy first while slewing the rotors: a
      // change of trim branch during conversion can reverse the tilt.
      // Once commanded fully forward, rank feasible trims by normalized
      // wrench error and peak deflection. A near-zero error at the end of
      // aileron travel leaves no pitch reserve for the next bank change.
      const double effort = tilt_command_rad_ >= transition_.maximum_tilt_rad
          ? surface_use * surface_use : 0.;
      cost=error<=1 && allocation.solver_converged
          ? (shortfall<=0 ? error + effort : 10+shortfall*10+error)
          : 100+error+shortfall*10;
    } else {
      cost = allocation.residual.force_ned_n.NormSquared() /
                 (model.force_scale_n * model.force_scale_n) +
             allocation.residual.torque_body_nm.NormSquared() /
                 (model.moment_scale_nm * model.moment_scale_nm);
      // Tie-break feasible attitudes towards neutral surfaces, without changing bounds.
      for (const auto& s : model.surfaces) cost += 1e-8 * std::pow(allocation.commands[s.command_index], 2);
    }
    // Do not jump between pre-stall and post-stall equilibria through an
    // attitude at which the rotors/surfaces have no pitch reserve.
    if (!attached) cost += detached_penalty;
    if (cost < best.cost) {
      best.angles = {trim_roll, pitch, yaw};
      std::swap(best.allocation, allocation);
      best.cost = cost;
      best.wing_attached = attached;
    }
  };
  const double limit = transition_.pitch_limit_rad;
  for (int i = 0; i <= 20; ++i) sample(-limit + 2 * limit * i / 20);
  // Local refinement around the best coarse point; surfaces are affine at a fixed attitude.
  double center = best.angles.y, radius = limit / 10;
  for (int round = 0; round < 6; ++round) {
    for (int i = -2; i <= 2; ++i) sample(std::clamp(center + radius * i / 2, -limit, limit));
    center = best.angles.y; radius /= 4;
  }
  // atan(a_lateral/g) is only the initial bank estimate. Lift is normal to
  // airflow, not body -z, so correct bank using this geometry's actual wrench.
  // Otherwise a small lateral residual repeatedly halves the turn request.
  for (int round=0; round<6; ++round) {
    const auto residual=best.allocation.residual.force_ned_n;
    const double lateral=-std::sin(yaw)*residual.x+std::cos(yaw)*residual.y;
    trim_roll=std::clamp(best.angles.x+lateral/model.force_scale_n,-0.5,0.5);
    center=best.angles.y;
    sample(center);
    radius=limit/100;
    for (int refine=0;refine<3;++refine) {
      for (int i=-2;i<=2;++i) sample(std::clamp(center+radius*i/2,-limit,limit));
      center=best.angles.y;radius/=4;
    }
  }
  return best;
}
FrontTiltrotorOutput FrontTiltrotorController::Update(const VelocityYawAngleGoalNed& goal,
    bool requested, const contracts::VehicleState& state, const MixerFeedback& feedback,
    std::chrono::nanoseconds step, const SimpleFlightMixer& mixer) {
  const double dt = std::chrono::duration<double>(step).count();
  if (!(dt > 0) || !goal.velocity_ned_mps.IsFinite() || !std::isfinite(goal.yaw_angle_ned_rad))
    throw std::invalid_argument("Invalid front tilt goal.");
  const auto angles = GroundTruthStateEstimator(state).RollPitchYawRad();
  const auto v = state.linear_velocity_ned_mps;
  const auto& tuning = control_.model_based;
  const Vector3 acceleration{
    Limit(tuning.horizontal_velocity_gain_per_s * (goal.velocity_ned_mps.x - v.x), tuning.horizontal_acceleration_limit_mps2),
    Limit(tuning.horizontal_velocity_gain_per_s * (goal.velocity_ned_mps.y - v.y), tuning.horizontal_acceleration_limit_mps2),
    Limit(tuning.vertical_velocity_gain_per_s * (goal.velocity_ned_mps.z - v.z), tuning.vertical_acceleration_limit_mps2)};
  const auto air_velocity = v-mixer.Geometry().Model().environment.wind_velocity_ned_mps;
  const double horizontal_airspeed = std::hypot(air_velocity.x,air_velocity.y);
  const double forward_airspeed = std::max(
      0.0, air_velocity.x*std::cos(angles.z) + air_velocity.y*std::sin(angles.z));
  const auto& model = mixer.Geometry().Model();
  double actual_min = transition_.maximum_tilt_rad, actual_max = 0;
  for (const auto& t : model.tilts) {
    const auto n = feedback.rotor_rotations[t.rotor_index].Rotate({0,0,-1});
    const double a = std::atan2(n.x, -n.z);
    actual_min = std::min(actual_min, a); actual_max = std::max(actual_max, a);
  }
  // An upright rotor can brake across or against the current course. Testing
  // a stalled wing as a trim failure here starves horizontal control on rejoin.
  // Actual aerodynamic loads, attainable wrench and actuator reserve still apply.
  const bool rotor_guidance = transition_.rotor_supported_turn_tilt_rad > 0 && !requested;
  const bool building_forward_flow = requested && forward_airspeed < transition_.attached_flow_speed_mps;
  const bool rotor_borne = actual_max <= transition_.rotor_supported_turn_tilt_rad &&
      (rotor_guidance || building_forward_flow);
  const double course = std::atan2(air_velocity.y,air_velocity.x);
  // A crosswind or a tailwind at low groundspeed is not attached forward
  // flow. Let the rotor heading loop hold the nose until forward flow builds.
  double coordinated = std::clamp((forward_airspeed-transition_.transition_start_speed_mps) /
      (transition_.attached_flow_speed_mps-transition_.transition_start_speed_mps),0.,1.);
  if (rotor_guidance) {
    const double wing_speed_fraction = std::clamp((horizontal_airspeed-transition_.attached_flow_speed_mps) /
        std::max(1., transition_.full_tilt_speed_mps-transition_.attached_flow_speed_mps), 0., 1.);
    coordinated *= std::max(std::sin(actual_min), wing_speed_fraction);
  }
  // A finned airframe weathercocks: while the route asks for travel and the
  // relative wind loads the fin, the nose follows it in rotor-borne flight too
  // (a crosswind transition or descent) until the aircraft has all but stopped;
  // the hover then turns to the goal yaw, as for the landing.
  if (transition_.weathervane_airspeed_mps > 0) {
    const double travel = std::hypot(goal.velocity_ned_mps.x, goal.velocity_ned_mps.y);
    coordinated = std::max(coordinated,
        std::clamp((horizontal_airspeed - transition_.weathervane_airspeed_mps) / 4., 0., 1.) *
        std::clamp((travel - .5) / 1., 0., 1.));
  }
  // Wingborne yaw follows the measured airflow while bank changes the course.
  // Turning the nose at the route's hover yaw rate before velocity turns
  // produces large sideslip, an infeasible trim, and loss of pitch authority.
  const double yaw = goal.yaw_angle_ned_rad + coordinated*Wrap(course-goal.yaw_angle_ned_rad);
  const double lateral = -acceleration.x * std::sin(yaw) + acceleration.y * std::cos(yaw);
  const double roll = Limit(std::atan2(lateral, gravity_.z - acceleration.z), 0.5);
  const double airspeed = (v - model.environment.wind_velocity_ned_mps).Norm();
  // In cruise the tilt schedule is an airspeed envelope. A headwind
  // reduces groundspeed at the same commanded lift and dynamic pressure.
  Vector3 scheduled_velocity = goal.velocity_ned_mps;
  if (requested) {
    scheduled_velocity = scheduled_velocity - model.environment.wind_velocity_ned_mps;
  }
  // Retain speed intent when a turn leads the current course. A stop or
  // reversal can still request rotor support.
  const double forward_goal = scheduled_velocity.x*std::cos(yaw) + scheduled_velocity.y*std::sin(yaw);
  // Keep rotor recovery available for a goal more than 60 degrees off course,
  // including a commanded stop or reversal. Ordinary turn lead is not braking.
  const double desired_speed = transition_.speed_hysteresis_mps > 0
      ? std::min(std::hypot(scheduled_velocity.x,scheduled_velocity.y),std::max(0.,2*forward_goal))
      : std::max(0.,forward_goal);
  double target_tilt = requested ? std::min(transition_.maximum_tilt_rad, (std::numbers::pi/2) * std::clamp(
      (std::min(forward_airspeed,desired_speed) - transition_.transition_start_speed_mps) /
      (transition_.full_tilt_speed_mps - transition_.transition_start_speed_mps), 0., 1.)) : 0.;
  if (rotor_guidance && goal.rotor_supported_turn) {
    // Keep forward thrust through a slow corridor turn. A stop, a backwards
    // velocity request or the terminal reversal still calls for upright rotors.
    double fraction = std::clamp(std::min(horizontal_airspeed, desired_speed) /
        transition_.attached_flow_speed_mps, 0., 1.);
    if (transition_.coordinate_turn_braking) {
      // Compare ground speeds on both sides. During deceleration a fixed forward
      // bias can consume all pitch authority, freezing the tilt and the brakes.
      // Fade only the bias. The trim, lift and actuator gates still own each step.
      const double excess = std::hypot(v.x, v.y) - std::hypot(goal.velocity_ned_mps.x, goal.velocity_ned_mps.y);
      fraction *= std::clamp(1. - excess / transition_.attached_flow_speed_mps, 0., 1.);
    }
    target_tilt = std::min(transition_.maximum_tilt_rad, transition_.rotor_supported_turn_tilt_rad * fraction);
  }
  const double scheduled_tilt = target_tilt;
  if (requested && target_tilt < tilt_command_rad_ && transition_.speed_hysteresis_mps > 0) {
    const double reverse_schedule = std::min(transition_.maximum_tilt_rad, (std::numbers::pi/2) * std::clamp(
        (std::min(forward_airspeed, desired_speed) + transition_.speed_hysteresis_mps - transition_.transition_start_speed_mps) /
        (transition_.full_tilt_speed_mps - transition_.transition_start_speed_mps), 0., 1.));
    target_tilt = std::min(tilt_command_rad_, reverse_schedule);
  }
  if (transition_.measured_reserve_governor) {
    double surface_use=0;
    for (std::size_t i=0;i<model.surfaces.size() && i<feedback.surface_angles_rad.size();++i) {
      if (std::find(transition_.transition_reserve_surface_ids.begin(),
                    transition_.transition_reserve_surface_ids.end(),model.surfaces[i].id)==
          transition_.transition_reserve_surface_ids.end()) continue;
      const double scale=std::abs(model.surfaces[i].actuator.rotation_rate_rad_per_unit);
      if (scale>0) surface_use=std::max(surface_use,std::abs(feedback.surface_angles_rad[i])/scale);
    }
    if (!requested) { surface_reserve_limited_=false;surface_recovery_s_=0; }
    else if (actual_max>transition_.reserve_recovery_tilt_rad && surface_use>transition_.maximum_surface_use) {
      surface_reserve_limited_=true;surface_recovery_s_=0;
    }
    if (surface_reserve_limited_) {
      // The trim at a future attitude may have reserve while the REAL surfaces
      // are already using it to bank. Restore rotor authority before pitch
      // control saturates; the same bounded mixer still validates each step.
      // Symmetric aileron deflection can unload the wing while rotor-borne;
      // treating that as pitch saturation would latch the aircraft at zero tilt.
      const bool recovered=surface_use<transition_.surface_recovery_use &&
          std::abs(angles.x)<.05 && std::abs(state.angular_velocity_body_radps.z)<.01;
      surface_recovery_s_=recovered ? surface_recovery_s_+dt : 0;
      if (surface_recovery_s_>=transition_.surface_recovery_hold_s) surface_reserve_limited_=false;
      // At this package's recovery angle the front rotors again provide
      // vertical/pitch authority. Do not chase transient elevator deflection
      // into repeated 0-degree resets; ordinary braking can still request zero.
      else target_tilt=std::min(target_tilt,std::max(transition_.reserve_recovery_tilt_rad,tilt_command_rad_-
          (surface_use>transition_.surface_recovery_use ? transition_.tilt_rate_radps*.25 : 0.)));
    }
  }
  elapsed_since_trim_s_ += dt;
  const auto make_request = [&](double fraction) {
    return contracts::Wrench{.force_ned_n =
        (Vector3{acceleration.x * fraction, acceleration.y * fraction, acceleration.z} - gravity_) * mass_};
  };
  const auto reserve_shortfall = [&](const Trim& candidate) {
    double headroom = 1, surface_use = 0;
    for (const auto& r : model.rotors) headroom = std::min(headroom, 1 - candidate.allocation.commands[r.command_index]);
    for (const auto& s : model.surfaces) surface_use = std::max(surface_use, std::abs(candidate.allocation.commands[s.command_index]));
    return std::max(0., transition_.minimum_rotor_headroom-headroom) +
        std::max(0., surface_use-transition_.maximum_surface_use);
  };
  const auto balanced = [&](const Trim& candidate) {
    return candidate.wing_attached && candidate.allocation.solver_converged &&
        candidate.allocation.residual.force_ned_n.Norm() <= transition_.trim_force_tolerance_n &&
        candidate.allocation.residual.torque_body_nm.Norm() <= transition_.trim_moment_tolerance_nm;
  };
  const auto has_authority = [&](const Trim& candidate) {
    return balanced(candidate) && reserve_shortfall(candidate) <= 0;
  };
  if (elapsed_since_trim_s_ >= 0.04) {
    const double reference_dt = elapsed_since_trim_s_;
    // Govern intent, never the state: slow horizontal acceleration/deceleration
    // when this measured geometry cannot preserve lift and pitch authority.
    acceleration_fraction_ = 1;
    trim_ = FindTrim(make_request(acceleration_fraction_), roll, yaw, feedback, mixer, !rotor_borne);
    const auto relative = v-model.environment.wind_velocity_ned_mps;
    const bool transition_geometry = actual_max > 0.01 ||
        std::hypot(relative.x,relative.y) > transition_.transition_start_speed_mps;
    for (int attempt = 0; attempt < 8 && transition_geometry && !has_authority(trim_); ++attempt) {
      acceleration_fraction_ *= 0.5;
      trim_ = FindTrim(make_request(acceleration_fraction_), roll * acceleration_fraction_, yaw, feedback, mixer, !rotor_borne);
    }
    if (has_reference_) {
      reference_rate_.z = Limit(Wrap(yaw-last_reference_.z)/reference_dt, tuning.reference_rate_limit_radps);
    } else {
      last_reference_ = angles;
      has_reference_ = true;
    }
    last_reference_.z = yaw;
    elapsed_since_trim_s_ = 0;
    // Check the next reachable angle against the same force/moment model before moving.
    auto candidate_feedback = feedback;
    double candidate_angle = std::clamp(tilt_command_rad_ +
        Limit(target_tilt - tilt_command_rad_, transition_.tilt_rate_radps * 0.25), 0., transition_.maximum_tilt_rad);
    for (const auto& t : model.tilts)
      candidate_feedback.rotor_rotations[t.rotor_index] = Quaternion::FromAxisAngle(
          t.parameters.axis, t.parameters.AngleForControl(candidate_angle / (std::numbers::pi/2)));
    candidate_feedback.velocity_ned_mps = v +
        Vector3{acceleration.x*acceleration_fraction_, acceleration.y*acceleration_fraction_, acceleration.z}*0.25;
    auto candidate = FindTrim(make_request(acceleration_fraction_), roll*acceleration_fraction_, yaw, candidate_feedback, mixer, !rotor_borne);
    // Hysteresis is only useful while the retained geometry has lift/moment
    // reserve. Give the ordinary speed schedule priority before that reserve
    // runs out; never let the anti-chatter band trap a slowing wing at 90 deg.
    if (target_tilt>scheduled_tilt && !has_authority(candidate)) {
      target_tilt=scheduled_tilt;
      candidate_angle=std::clamp(tilt_command_rad_+
          Limit(target_tilt-tilt_command_rad_,transition_.tilt_rate_radps*.25),0.,transition_.maximum_tilt_rad);
      for (const auto& t:model.tilts)
        candidate_feedback.rotor_rotations[t.rotor_index] = Quaternion::FromAxisAngle(
            t.parameters.axis, t.parameters.AngleForControl(candidate_angle / (std::numbers::pi/2)));
      candidate=FindTrim(make_request(acceleration_fraction_),roll*acceleration_fraction_,yaw,candidate_feedback,mixer, !rotor_borne);
    }
    // When braking has already consumed the reserve, requiring that entire
    // reserve at the next 0.25 s angle can trap both deceleration and reversal.
    // A bounded, balanced step towards vertical may restore reserve gradually.
    // It must improve the shortfall; forward tilt still requires full reserve.
    const bool restoring_reserve = candidate_angle < tilt_command_rad_ &&
        balanced(candidate) && reserve_shortfall(candidate) < reserve_shortfall(trim_);
    tilt_permitted_ = has_authority(candidate) || restoring_reserve;
  }
  // Shape intent at the physics cadence. Differencing a trim search every
  // 40 ms made a branch change into a sustained rate kick in the inner loop.
  // The reference has both velocity and acceleration bounds; physical state
  // and actuator integration are unchanged.
  const auto shape = [&](double target, double& position, double& rate) {
    const double frequency = transition_.reference_frequency_radps;
    const double acceleration = Limit(frequency*frequency*Wrap(target-position)-2*frequency*rate,
                                      transition_.reference_acceleration_radps2);
    rate = Limit(rate+acceleration*dt, transition_.reference_rate_radps);
    position += rate*dt;
  };
  shape(trim_.angles.x,last_reference_.x,reference_rate_.x);
  shape(trim_.angles.y,last_reference_.y,reference_rate_.y);
  auto request = make_request(acceleration_fraction_);
  const bool attitude_ready = std::abs(Wrap(trim_.angles.x - angles.x)) < transition_.maximum_attitude_error_rad &&
      std::abs(Wrap(trim_.angles.y - angles.y)) < transition_.maximum_attitude_error_rad;
  std::vector<aerodynamics::LiftingSurface> wings;
  for (std::size_t i=0;i<model.surfaces.size();++i) {
    auto wing=model.surfaces[i].surface;
    if (i<feedback.surface_angles_rad.size()) wing.control_angle_rad=feedback.surface_angles_rad[i];
    wings.push_back(wing);
  }
  const double wing_lift = -aerodynamics::CalculateLiftDragWrench(wings, state.orientation_body_to_ned,
      v, model.environment).force_ned_n.z;
  // After rotor recovery at forward speed, the final schedule can already be
  // 90 degrees while actual tilt is zero. Gate the reachable step, otherwise
  // the controller demands wing lift before permitting the tilt that builds it.
  // The quarter-second trim above still checks lift/moment balance and reserve.
  const double lift_gate_angle =
      tilt_command_rad_+Limit(target_tilt-tilt_command_rad_,transition_.tilt_rate_radps*dt);
  const bool lift_ready = target_tilt <= tilt_command_rad_ || lift_gate_angle <= std::numbers::pi/3 ||
      wing_lift >= 0.35 * mass_ * gravity_.z;
  const bool proceed = tilt_permitted_ && attitude_ready && lift_ready &&
      std::abs(goal.velocity_ned_mps.z - v.z) < transition_.maximum_vertical_speed_error_mps;
  if (proceed) tilt_command_rad_ += Limit(target_tilt - tilt_command_rad_, transition_.tilt_rate_radps * dt);
  const double wn = tuning.hover_attitude_frequency_radps;
  const auto omega = state.angular_velocity_body_radps;
  const Vector3 body_reference{
    reference_rate_.x - reference_rate_.z * std::sin(angles.y),
    reference_rate_.y * std::cos(angles.x) + reference_rate_.z * std::sin(angles.x) * std::cos(angles.y),
    -reference_rate_.y * std::sin(angles.x) + reference_rate_.z * std::cos(angles.x) * std::cos(angles.y)};
  request.torque_body_nm = TrackAttitude(inertia_,
      {last_reference_.x-angles.x, last_reference_.y-angles.y, yaw-angles.z},
      body_reference, omega, wn, tuning.yaw_frequency_radps, tuning.damping_ratio);
  if (actual_min > 85 * std::numbers::pi/180 && requested) mode_ = FlightMode::fixed_wing;
  if (actual_max < 75 * std::numbers::pi/180) mode_ = FlightMode::multirotor;
  double headroom = 1;
  for (const auto& r : model.rotors) headroom = std::min(headroom, 1 - trim_.allocation.commands[r.command_index]);
  ControlAxes controls;
  controls.tilt = tilt_command_rad_ / (std::numbers::pi/2);
  controls.wrench_request = request;
  return {.controls=controls, .transition={.mode=mode_, .fixed_wing_blend=actual_min/(std::numbers::pi/2)},
          .trim_angles_rad=last_reference_, .trim_residual=trim_.allocation.residual,
          .wing_lift_n=wing_lift, .minimum_rotor_headroom=headroom,
          .tilt_held=!proceed && std::abs(target_tilt-tilt_command_rad_) > 1e-6,
          .horizontal_acceleration_fraction=acceleration_fraction_,
          .actuator_reserve_limited=surface_reserve_limited_};
}
}

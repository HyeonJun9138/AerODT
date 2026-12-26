#include "aerodt/engine/control/vdt_controller.hpp"

#include <array>
#include <cmath>
#include <limits>
#include <optional>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/simulation/control/simple_flight/attitude_tracking.hpp"
#include "vdt_controller_step.hpp"

// One step of the control law: from the velocity asked for to the nacelle angles and the moments. The wheels are in
// vdt_controller_ground.cpp, the actuators in vdt_controller_allocation.cpp, the numbers in vdt_controller_tuning.cpp.

namespace aerodt::engine::control {

using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using models::Limit;

namespace {

constexpr double kInfinity = std::numeric_limits<double>::infinity();

// The incidence at which the clean wing has a lift coefficient.
[[nodiscard]] double IncidenceForLiftDeg(const models::Kp2AircraftModel& aircraft, double lift_coefficient) {
  const auto& lift = aircraft.airframe[static_cast<std::size_t>(models::AeroAxis::kLift)];
  double low = -8.0;
  double high = 10.0;
  for (int i = 0; i < 9; ++i) {
    const double middle = (low + high) * 0.5;
    (lift->At(middle, 0.0) < lift_coefficient ? low : high) = middle;
  }
  return 0.5 * (low + high);
}

}  // namespace

TransitionState Kp2Feedback::Motion() const {
  return {.grounded = grounded,
          .tilt_deg = tilt_deg,
          .forward_mps = forward_mps,
          .north_mps = north_mps,
          .east_mps = east_mps,
          .climb_mps = climb_mps,
          .north_m = north_m,
          .east_m = east_m,
          .height_m = height_m,
          .roll_rad = attitude_rad.x,
          .pitch_rad = attitude_rad.y,
          .yaw_rad = attitude_rad.z,
          .yaw_rate_radps = rates_radps.z};
}

void ControlReport::WriteTo(foundation::records::RecordWriter& record) const {
  record.Set("roll_ref_deg", roll_deg);
  record.SetOrNull("sideslip_ref_deg", sideslip_deg);
  record.Set("pitch_ref_deg", pitch_deg);
  record.Set("heading_ref_deg", heading_deg);
  record.Set("climb_ref_mps", climb_mps);
  record.Set("speed_ref_mps", speed_mps);
  record.Set("tilt_ref_deg", tilt.tilt_deg);
  record.Set("tilt_limit", NameOf(tilt.limit));
  record.Set("preset", preset ? foundation::records::Json(*preset) : nullptr);
  record.Set("solved", solved);
  record.Set("residual", residual);
  if (allocation) {
    record.SetTuple("torque_ref_nm", std::array{allocation->torque_nm.x, allocation->torque_nm.y, allocation->torque_nm.z});
    record.SetList("force_ref_n", std::array{allocation->force_n.x, allocation->force_n.y, allocation->force_n.z});
    record.SetList("thrust_limit_n", allocation->thrust_limit_n);
    record.SetList("rotor_fraction", allocation->rotor_fraction);
  }
  record.Set("rotor_yaw_share", rotor_yaw_share);
  if (allocation) record.SetTuple("surface_cmd_norm", allocation->surfaces);
}

std::string_view NameOf(TiltLimit limit) {
  switch (limit) {
    case TiltLimit::kNone: return "none";
    case TiltLimit::kAirspeed: return "airspeed";
    case TiltLimit::kWingLift: return "wing_lift";
    case TiltLimit::kSinkRate: return "sink_rate";
    case TiltLimit::kTransitionProfile: return "transition_profile";
    case TiltLimit::kAcceleration: return "acceleration";
  }
  throw std::invalid_argument("unknown tilt limit");
}

Kp2Controller::Kp2Controller(std::shared_ptr<const models::Kp2AircraftModel> aircraft,
                             const foundation::math::Matrix3& inertia_kgm2, Kp2LawProfile profile, double heading_rad,
                             int control_ticks, std::optional<SurfaceProjection> projection,
                             std::shared_ptr<Kp2Transition> transition)
    : aircraft_(std::move(aircraft)),
      inertia_(inertia_kgm2),
      profile_(std::move(profile)),
      projection_(std::move(projection)),
      transition_(transition ? std::move(transition) : std::make_shared<Kp2Transition>(profile_.transition)),
      nacelles_(profile_.nacelle_acceleration_deg_s2, control_ticks),
      slopes_(aircraft_->SurfaceSlopes()) {
  const auto coefficient = [](const models::Kp2AircraftModel::AxisTables& tables) {
    return tables[static_cast<std::size_t>(models::AeroAxis::kLift)] != nullptr;
  };
  const models::Kp2AircraftModel& m = *aircraft_;
  if (m.rotor_arms_m.size() != kRotorCount || m.rotor_senses.size() != kRotorCount || !m.thrust_coefficient ||
      !m.power_coefficient || !coefficient(m.airframe) || !coefficient(m.surface[1]) || !coefficient(m.surface[2])) {
    throw std::invalid_argument("The control law needs four rotors with their tables, and the lift of the wing and the tail.");
  }
  if ((profile_.rotor_crossflow || profile_.conversion_support) && !projection_) {
    throw std::invalid_argument("This control profile needs the surfaces of the aircraft in body axes.");
  }
  if (profile_.conversion_support && !profile_.surface_motion) {
    throw std::invalid_argument("The support during a conversion needs the motion of the surfaces.");
  }
  tuning_.gains = profile_.gains;
  Resolve();
  request.rollout_trim = profile_.ground_wind_trim;
  actuation.blade_deg = aircraft_->blade_min_deg;
  memory.heading_rad = heading_rad;
}

void Kp2Controller::Update(const Kp2Feedback& feedback, const Kp2Command& command, const RotorAuthority& rotors,
                           double dt_s) {
  const auto& [roll, pitch, yaw] = feedback.attitude_rad;
  if (std::isinf(roll) || std::isinf(pitch) || std::isinf(yaw)) throw std::domain_error("math domain error");

  Step step{.feedback = feedback,
            .rotors = rotors,
            .dt_s = dt_s,
            .motion = feedback.Motion(),
            .cos_roll = std::cos(roll),
            .sin_roll = std::sin(roll),
            .cos_pitch = std::cos(pitch),
            .sin_pitch = std::sin(pitch),
            .cos_yaw = std::cos(yaw),
            .sin_yaw = std::sin(yaw),
            .speeds = pace_.speeds,
            .wind_north_mps = feedback.wind_mps.x,
            .wind_east_mps = feedback.wind_mps.y,
            .north_mps = command.north_mps,
            .east_mps = command.east_mps,
            .climb_mps = command.climb_mps,
            .turn_deg_s = command.turn_deg_s};
  if (request.route_speed_limit_mps) {
    // A route's approach speed is the cruise for everything that reads it: the speed held, and the margins that otherwise
    // take a wing below 0.82 of cruise for a reconversion and stand the nacelles up.
    step.speeds.cruise_mps = MinOf(step.speeds.cruise_mps, *request.route_speed_limit_mps);
  }
  step.handling = request.handling ? &Handling(*request.handling) : nullptr;
  step.manual_wing = step.handling && request.cruise && feedback.forward_mps >= step.speeds.full_tilt_mps;
  step.guided_climb = profile_.wing_control && !step.handling && request.cruise && memory.tilt_deg > 50.0;
  if (profile_.wing_control) {
    // The ground-track reference follows prevailing wind. The plant, speed and slip loops still see each gust. Track the
    // wind through hover to enter conversion without a step.
    if (memory.track_wind_mps) {
      const double share = -std::expm1(-dt_s / profile_.wing_control->track_wind_filter_s);
      const auto& [north, east] = *memory.track_wind_mps;
      step.wind_north_mps = north + share * (step.wind_north_mps - north);
      step.wind_east_mps = east + share * (step.wind_east_mps - east);
    }
    memory.track_wind_mps = {step.wind_north_mps, step.wind_east_mps};
  }
  if (!(step.manual_wing || step.guided_climb)) memory.wing_climb_mps.reset();

  // Once down it stays down until a climb is asked for: a light aircraft in a strong gust can be lifted off its wheels for a
  // moment by the gust and the lowering collective, and the flight counts it landed at the first contact (as the cut to no
  // thrust held it down before, the lowering collective now sets it back).
  if (step.climb_mps > 0.0) memory.ground_spool.reset();
  if ((feedback.grounded || memory.ground_spool) && step.climb_mps <= 0.0) {
    StayOnWheels(step);
    return;
  }

  FollowScenario(step);
  GuideHeight(step);
  GuideTurn(step);
  GuideVelocity(step);
  LimitAccelerations(step);
  GuideTilt(step);
  GuideAttitude(step);
  GuideRates(step);
  actuation.front_tilts_deg = MoveNacelles(feedback, step.torque_nm.z, step.tilt_rate_deg_s, dt_s);
  ScheduleLiftPair(dt_s);
  DriveActuators(step);
}

// ---- the references -----------------------------------------------------------------------------------------------------

void Kp2Controller::FollowScenario(Step& step) {
  const Kp2Feedback& s = step.feedback;
  if (request.cruise != transition_->Cruise()) {
    memory.returning_to_hover = !request.cruise;
    memory.post_conversion_hover = false;
  }
  if (memory.returning_to_hover && s.tilt_deg <= 0.01 &&
      Hypot(s.north_mps, s.east_mps) < 0.5 * step.speeds.start_mps) {
    memory.returning_to_hover = false;
    // Keep crosswind assistance available through final descent only. An initial hover must still be able to align to its
    // departure leg.
    memory.post_conversion_hover = true;
  }
  const TransitionMethod before = transition_->Method();
  transition_->Update(step.motion, request.cruise, request.manual_tilt_deg, step.speeds, step.dt_s);
  step.transitioning = transition_->Active();
  const auto& manual = request.manual_tilt_deg;
  if ((before == TransitionMethod::kClimb || before == TransitionMethod::kPath) && !step.transitioning &&
      (!manual || *manual == 0.0 || *manual == 90.0)) {
    memory.altitude_goal_m = transition_->HeightGoalM();
  }
}

void Kp2Controller::GuideHeight(Step& step) {
  const Kp2Feedback& s = step.feedback;
  const ControlLimits& limits = tuning_.limits;
  if (std::abs(step.climb_mps) > 0.001) {
    memory.altitude_goal_m.reset();
  } else {
    // Finish levelling off before capturing altitude. An immediate altitude hold would command a dive back to the point where
    // the stick was released.
    const bool levelling =
        step.manual_wing && (std::abs(memory.wing_climb_mps.value_or(0.0)) > 0.05 || std::abs(s.climb_mps) > 0.35);
    if (!memory.altitude_goal_m && !levelling) memory.altitude_goal_m = s.height_m;
    if (memory.altitude_goal_m) {
      const double rate = limits.altitude_hold_rate_mps;
      step.climb_mps = Limit(limits.altitude_hold_gain_per_s * (*memory.altitude_goal_m - s.height_m), -rate, rate);
    }
  }
  if (step.transitioning) {
    step.climb_mps = transition_->VerticalGoal(step.motion, step.climb_mps);
    const TransitionMethod method = transition_->Method();
    if (transition_->VerticalOverridden() || (method != TransitionMethod::kClimb && method != TransitionMethod::kPath)) {
      const double held = memory.altitude_goal_m.value_or(s.height_m);
      transition_->SetHeightGoalM(transition_->guidance.route_height_m.value_or(held));
    }
  }
  if (step.manual_wing || step.guided_climb) {
    // Ramp the level-to-climb handover before the inverse lift law asks for pitch.
    double reference = memory.wing_climb_mps.value_or(s.climb_mps);
    double rate = step.manual_wing ? limits.wing_climb_slew_mps2 : profile_.wing_control->climb_slew_mps2;
    if (pace_.climb_release_gain_per_s && !memory.altitude_goal_m && reference > 0.0 && step.climb_mps == 0.0) {
      // Taper the last part of level-off on the full-size aircraft. This avoids a sharp load reversal before the wing regains
      // trim speed.
      rate = Limit(*pace_.climb_release_gain_per_s * std::abs(step.climb_mps - reference), 0.1, rate);
    }
    reference = Approach(reference, step.climb_mps, rate * step.dt_s);
    memory.wing_climb_mps = reference;
    step.climb_mps = reference;
  }
}

void Kp2Controller::LimitSpeedInTurn(Step& step) {
  // The automatic turn speed limit waits until the conversion has first reached 0.92 x cruise, the speed at which the
  // automatic procedures count it complete.
  Memory::Shaping& shaping = memory.shaping;
  shaping.turn_speed_armed = shaping.turn_speed_armed || step.feedback.forward_mps >= 0.92 * step.speeds.cruise_mps;
  if (step.handling || !shaping.turn_speed_armed) {
    shaping.turn_speed_cap_mps.reset();
    return;
  }
  const ControlLimits& limits = tuning_.limits;
  const double turn = step.turn_deg_s;
  double cap = std::abs(turn) > 1e-6 ? limits.turn_speed_accel_mps2 / std::abs(Radians(turn)) : kInfinity;
  if (shaping.turn_speed_cap_mps) {
    cap = MinOf(cap, *shaping.turn_speed_cap_mps + limits.turn_speed_release_mps2 * step.dt_s);
  }
  if (cap < step.speed_mps) {
    shaping.turn_speed_cap_mps = cap;
    step.speed_mps = MaxOf(MinOf(step.speed_mps, 1.2 * step.speeds.full_tilt_mps), cap);
  } else {
    shaping.turn_speed_cap_mps.reset();
  }
}

void Kp2Controller::GuideTurn(Step& step) {
  const Kp2Feedback& s = step.feedback;
  const double forward = s.forward_mps;
  const double start = step.speeds.start_mps;
  step.fraction = Limit(Quotient(forward - start, step.speeds.full_tilt_mps - start), 0.0, 1.0);
  if (request.cruise) {
    // The route turn's lateral acceleration, as the route guidance allows it (a plant's profile may raise it).
    double slower = 3.0;
    double faster = 6.0;
    double turn_accel = profile_.route_turn_accel_mps2;
    if (step.handling) {
      slower = step.handling->speed_down_mps;
      faster = step.handling->speed_up_mps;
      turn_accel = step.handling->turn_accel_mps2;
    }
    const double offset = step.north_mps * step.cos_yaw + step.east_mps * step.sin_yaw;
    step.speed_mps = step.speeds.cruise_mps + Limit(offset, -slower, faster);
    if (step.transitioning && transition_->Intermediate()) step.speed_mps = transition_->StageSpeedMps();
    LimitSpeedInTurn(step);
    const double turn_speed = MaxOf(4.0, forward);
    if (memory.tilt_deg > tuning_.limits.turn_margin_min_tilt_deg) {
      // A sharp loss of airspeed or height leaves less lift for a turn. Relax the turn until the wing regains vertical
      // support.
      const double speed_margin = Limit((Quotient(forward, step.speed_mps) - 0.68) / 0.20, 0.0, 1.0);
      const double sink_margin =
          step.climb_mps >= 0.0 ? Limit(1.0 - MaxOf(0.0, -s.climb_mps - 0.9) / 2.4, 0.0, 1.0) : 1.0;
      step.turn_margin = MinOf(speed_margin, sink_margin);
      turn_accel *= step.turn_margin;
    }
    if (profile_.wing_control || request.pilot_pedal) {
      step.surface_share = step.fraction * Limit((memory.tilt_deg - 55.0) / 30.0, 0.0, 1.0);
    }
    if (request.pilot_pedal) {
      step.pedal_rate_deg_s = *request.pilot_pedal * profile_.yaw_rate_deg_s;
      step.pedal_share = step.surface_share;
    }
    const double accel_goal = Limit(Radians(step.turn_deg_s) * turn_speed, -turn_accel, turn_accel);
    memory.turn_accel_mps2 = Approach(memory.turn_accel_mps2, accel_goal, pace_.turn_jerk_mps3 * step.dt_s);
    step.turn_deg_s = Degrees(memory.turn_accel_mps2 / turn_speed);
  } else {
    memory.turn_accel_mps2 = 0.0;
    memory.shaping.turn_speed_cap_mps.reset();
    memory.shaping.turn_speed_armed = false;
  }

  const double yaw = s.attitude_rad.z;
  const double requested = Radians(step.turn_deg_s + (1.0 - step.pedal_share) * step.pedal_rate_deg_s);
  step.heading_rate_radps = HoverHeadingRate(s, requested);
  const double error = ShortestTurn(memory.heading_rad + step.heading_rate_radps * step.dt_s - yaw);
  memory.heading_rad = yaw + (1.0 - step.pedal_share) * Limit(error, -0.5, 0.5);
}

double Kp2Controller::HoverHeadingRate(const Kp2Feedback& feedback, double requested_radps) const {
  if (!profile_.rotor_crossflow || request.cruise || !(memory.returning_to_hover || memory.post_conversion_hover) ||
      request.handling || request.pilot_pedal || request.manual_tilt_deg) {
    return requested_radps;
  }
  const Kp2LawProfile::RotorCrossflow& trim = *profile_.rotor_crossflow;
  const double tilt = feedback.tilt_deg;
  if (tilt >= trim.tilt_end_deg) return requested_radps;
  const double u = feedback.body_air_mps.x, v = feedback.body_air_mps.y;
  const double slip = std::atan2(v, MaxOf(trim.forward_floor_mps, u));
  const FadeWindow& window = memory.returning_to_hover ? trim.return_slip_deg : trim.hover_slip_deg;
  const double share = window.Share(std::abs(Degrees(slip))) * trim.flow_mps.Share(Hypot(u, v)) *
                       SmoothProgress(Quotient(trim.tilt_end_deg - tilt, trim.tilt_end_deg - trim.tilt_full_deg));
  const double cap = trim.rate_limit_radps;
  return requested_radps + share * (Limit(trim.turn_gain_per_s * slip, -cap, cap) - requested_radps);
}

void Kp2Controller::GuideVelocity(Step& step) {
  const Kp2Feedback& s = step.feedback;
  const auto fly_along_heading = [&] {
    step.north_mps = step.speed_mps * std::cos(memory.heading_rad) + s.wind_mps.x;
    step.east_mps = step.speed_mps * std::sin(memory.heading_rad) + s.wind_mps.y;
  };
  if (request.cruise) {
    fly_along_heading();
  } else if (step.transitioning && transition_->Intermediate() && Hypot(step.north_mps, step.east_mps) < 0.01) {
    step.speed_mps = transition_->StageSpeedMps();
    fly_along_heading();
  }
  if (!(std::abs(step.north_mps) + std::abs(step.east_mps) < 0.001)) {
    memory.hold_position_m.reset();
    return;
  }
  if (!memory.hold_position_m && Hypot(s.north_mps, s.east_mps) < 0.5) memory.hold_position_m = {s.north_m, s.east_m};
  if (memory.hold_position_m) {
    const double gain = tuning_.limits.position_hold_gain_per_s;
    step.north_mps = Limit(gain * ((*memory.hold_position_m)[0] - s.north_m), -4.0, 4.0);
    step.east_mps = Limit(gain * ((*memory.hold_position_m)[1] - s.east_m), -4.0, 4.0);
  }
}

void Kp2Controller::LimitAccelerations(Step& step) {
  const Kp2Feedback& s = step.feedback;
  const ControlLimits& limits = tuning_.limits;
  const double forward = s.forward_mps;
  const double start = step.speeds.start_mps;
  double accelerating = pace_.acceleration_mps2;
  double braking = pace_.deceleration_mps2;
  double forward_flight = 0.0;
  if (request.cruise) {
    // Wing-borne speed hold: a preset may chase gusts less hard than it converts.
    if (memory.tilt_deg >= 90.0 && forward >= step.speeds.full_tilt_mps) accelerating = pace_.cruise_acceleration_mps2;
  } else {
    double decelerating = braking;
    if (memory.returning_to_hover && step.handling && !step.transitioning &&
        request.manual_tilt_deg.value_or(0.0) == 0.0) {
      // Standard pilot return can have its own braking cap. Preserve a preset's longitudinal limits unless it explicitly
      // tunes this mode's return.
      const auto& tuned = tuning_.handling[static_cast<std::size_t>(*request.handling)];
      const bool preset_limits = tuning_.profile.deceleration_limit_mps2 || tuning_.profile.acceleration_limit_mps2;
      const std::optional<double> own = !preset_limits ? step.handling->return_deceleration_mps2
                                        : tuned        ? tuned->return_deceleration_mps2
                                                       : std::nullopt;
      decelerating = own.value_or(decelerating);
    }
    if (pace_.auto_deceleration_mps2 && !step.handling) {
      // Automatic braking out of wing-borne speed may brake harder while the wing still carries load; the extra limit fades
      // out between twice the transition start and it.
      const double fade = Limit(Quotient(forward - start, start), 0.0, 1.0);
      decelerating += fade * (*pace_.auto_deceleration_mps2 - decelerating);
    }
    // Translation on the rotors pitches them by atan(acceleration / g): its own limit, and the deceleration limit only while
    // braking a forward ground track (blended in by the ground speed along the heading from half the transition start speed
    // to that speed, so a headwind's airspeed does not give a backward translation that limit).
    accelerating = pace_.hover_acceleration_mps2;
    const double forward_ground = s.north_mps * step.cos_yaw + s.east_mps * step.sin_yaw;
    forward_flight = Limit(Quotient(forward_ground - 0.5 * start, 0.5 * start), 0.0, 1.0);
    braking = accelerating + forward_flight * (decelerating - accelerating);
  }
  if (step.transitioning) {
    if (request.cruise) {
      accelerating *= transition_->ResponseFactor();
    } else {
      braking += forward_flight * (transition_->DecelerationMps2() - braking);
    }
  }
  step.acceleration_limit_mps2 = accelerating;
  step.braking_limit_mps2 = braking;

  const ControlGains& gains = tuning_.gains;
  double along = Limit(gains.velocity_gain * ((step.north_mps - s.north_mps) * step.cos_yaw +
                                              (step.east_mps - s.east_mps) * step.sin_yaw),
                       -braking, accelerating);
  if (profile_.return_sink_thrust_share && !request.cruise && !request.manual_tilt_deg) {
    // The full-size front motors take time to recover after braking. If the wing loses lift in a fading gust, ease the brake
    // while turning the hinges upright.
    step.return_support = SmoothProgress((s.tilt_deg - 40.0) / 28.0) *
                          SmoothProgress((MinOf(step.climb_mps, 0.0) - s.climb_mps - 0.05) / 0.60);
    along += step.return_support * *profile_.return_sink_thrust_share * (accelerating - along);
  }
  double vertical_gain = gains.vertical_gain;
  if (profile_.hover_vertical_trim && !request.cruise) {
    const double strength = profile_.hover_vertical_trim->wind_mps.Share(Hypot(s.wind_mps.x, s.wind_mps.y));
    vertical_gain *= 1.0 + profile_.hover_vertical_trim->gain_boost * strength;
  }
  step.up_mps2 =
      Limit(vertical_gain * (step.climb_mps - s.climb_mps), -limits.sink_accel_mps2, limits.climb_accel_mps2);
  // Ride-comfort slews act above the shaping airspeed; below it they follow the live request.
  step.shaping = limits.shaping_min_airspeed_mps <= 0.0 || forward > limits.shaping_min_airspeed_mps;
  if (limits.accel_jerk_mps3 < kInfinity) {
    // Ride comfort: ramp the horizontal acceleration request instead of stepping it.
    std::optional<double>& reference = memory.shaping.along_mps2;
    reference = step.shaping ? Approach(reference.value_or(along), along, limits.accel_jerk_mps3 * step.dt_s) : along;
    along = *reference;
  }
  step.along_mps2 = along;
}

// ---- the nacelles -------------------------------------------------------------------------------------------------------

double Kp2Controller::ConversionSinkLimitDeg(const Kp2LawProfile::ConversionSupport& support, const Step& step) {
  // Nacelle travel that preserves vertical support over the drive response time.
  Memory::Shaping& shaping = memory.shaping;
  const double vertical_speed = step.feedback.climb_mps;
  if (shaping.last_climb_mps) {
    const double accel = Quotient(vertical_speed - *shaping.last_climb_mps, step.dt_s);
    shaping.climb_accel_mps2 += MinOf(1.0, step.dt_s / support.accel_filter_s) * (accel - shaping.climb_accel_mps2);
  }
  shaping.last_climb_mps = vertical_speed;
  const double deficit = step.climb_mps - vertical_speed - support.lookahead_s * shaping.climb_accel_mps2;
  if (deficit <= 0.0) return kInfinity;
  // Hold at the design deficit and reverse progressively as lift falls further behind. The hinge acceleration and speed
  // limits still apply.
  const double pace = MaxOf(-1.0, 1.0 - deficit / support.hold_deficit_mps);
  return MaxOf(8.0, memory.tilt_deg + tuning_.gains.tilt_rate_deg_s * step.dt_s * pace);
}

TiltReference Kp2Controller::TiltReferenceFor(double fraction, double forward_mps, double climb_mps, double climb_goal_mps,
                                              double aero_down_n, std::optional<double> sink_limit_deg) const {
  const ControlLimits& limits = tuning_.limits;
  const bool manual = request.manual_tilt_deg.has_value();
  const bool assisted = request.wind_tilt_deg > 0.0 && !manual && !request.cruise;
  const double requested = manual           ? *request.manual_tilt_deg
                           : request.cruise ? 90.0
                                            : Limit(request.wind_tilt_deg, 0.0, 16.0);
  // Leave enough thrust near vertical to support the aircraft until the wing is carrying the load. Small manual trim remains
  // available in hover.
  const double trim = (manual || assisted) && !request.cruise ? MinOf(requested, 16.0) : 0.0;
  const double speed_limit = MaxOf(trim, limits.tilt_floor_deg + limits.tilt_span_deg * fraction);
  TiltReference target{MinOf(requested, speed_limit),
                       requested > speed_limit ? TiltLimit::kAirspeed : TiltLimit::kNone};
  const bool wing_borne =
      request.handling && memory.tilt_deg >= 85.0 && forward_mps >= pace_.speeds.full_tilt_mps;
  if (wing_borne || !(aircraft_->blade_max_deg != aircraft_->blade_min_deg || manual || assisted)) return target;

  const double wing_share = Limit(-aero_down_n / (aircraft_->mass_kg * kGravity), 0.0, 1.0);
  const double lift_limit = MaxOf(trim, limits.tilt_floor_deg + limits.lift_tilt_span_deg * wing_share);
  if (target.tilt_deg > lift_limit) target = {lift_limit, TiltLimit::kWingLift};
  // During conversion use measured sink to recover vertical support. An established wing-borne climb uses pitch and retains
  // forward thrust.
  const double sink_limit = sink_limit_deg                        ? *sink_limit_deg
                            : climb_mps < climb_goal_mps - 0.25 ? MaxOf(8.0, memory.tilt_deg - 3.0)
                                                                : kInfinity;
  if (target.tilt_deg > sink_limit) target = {sink_limit, TiltLimit::kSinkRate};
  return target;
}

void Kp2Controller::GuideTilt(Step& step) {
  const Kp2Feedback& s = step.feedback;
  const ControlLimits& limits = tuning_.limits;
  const bool automatic_cruise = request.cruise && !request.manual_tilt_deg;
  Memory::Shaping& shaping = memory.shaping;
  if (automatic_cruise && !shaping.turn_speed_armed && !step.handling && profile_.conversion_support) {
    step.support = &*profile_.conversion_support;
  }
  std::optional<double> sink_limit;
  if (step.support) {
    sink_limit = ConversionSinkLimitDeg(*step.support, step);
  } else if (shaping.last_climb_mps) {
    shaping.climb_accel_mps2 = 0.0;
    shaping.last_climb_mps.reset();
  }
  TiltReference target =
      TiltReferenceFor(step.fraction, s.forward_mps, s.climb_mps, step.climb_mps, s.aero_force_n.z, sink_limit);
  if (step.transitioning) {
    double scenario = transition_->TiltTarget(step.motion, target.tilt_deg, step.fraction);
    if (!request.cruise) {
      // A delayed reconversion can retain wing-borne thrust, but the conversion corridor and unexpected sink both demand
      // vertical support.
      scenario = MinOf(scenario, limits.tilt_floor_deg + limits.tilt_span_deg * step.fraction);
      if (s.climb_mps < step.climb_mps - 0.65) scenario = MinOf(scenario, MaxOf(0.0, s.tilt_deg - 8.0));
      if (!transition_->Intermediate()) scenario = MinOf(memory.tilt_deg, scenario);
    }
    if (scenario != target.tilt_deg) {
      target.tilt_deg = scenario;
      if (target.limit == TiltLimit::kNone) target.limit = TiltLimit::kTransitionProfile;
    }
  }
  if (automatic_cruise && s.climb_mps < -1.0 && step.climb_mps >= 0.0 && memory.tilt_deg > 55.0) {
    const double sink_tilt = 90.0 - 12.0 * MinOf(3.0, -s.climb_mps - 1.0);
    if (target.tilt_deg > sink_tilt) target = {sink_tilt, TiltLimit::kSinkRate};
  }
  if (profile_.sink_tilt_reserve_deg && automatic_cruise && memory.tilt_deg > 55.0) {
    // As the gust falls away at conversion speed, the heavy aircraft needs vertical thrust before the two V-tails run out of
    // pitch authority.
    const double speed_margin =
        1.0 - SmoothProgress((Quotient(s.forward_mps, step.speeds.cruise_mps) - 0.82) / 0.12);
    const double sinking = SmoothProgress((MinOf(step.climb_mps, 0.0) - s.climb_mps - 0.08) / 0.65);
    const double sink_tilt = 90.0 - *profile_.sink_tilt_reserve_deg * speed_margin * sinking;
    if (sink_tilt < target.tilt_deg) target = {sink_tilt, TiltLimit::kSinkRate};
  }
  if (limits.conversion_accel_margin_mps2 < kInfinity) PaceByAcceleration(step, target);
  step.tilt_target = target;
  step.tilt_rate_deg_s = TiltRateDegS(step);

  memory.tilt_deg = Approach(memory.tilt_deg, target.tilt_deg, step.tilt_rate_deg_s * step.dt_s);
  step.sin_tilt = std::sin(Radians(memory.tilt_deg));
  step.wing_blend = step.fraction * step.sin_tilt;
}

void Kp2Controller::PaceByAcceleration(const Step& step, TiltReference& target) {
  // Pace the conversion by the measured acceleration along the heading. Tilted rotors that also hold the pitch moment push
  // the aircraft faster than requested; fold them back.
  const Kp2Feedback& s = step.feedback;
  const ControlLimits& limits = tuning_.limits;
  Memory::Shaping& shaping = memory.shaping;
  const double along_speed = s.north_mps * step.cos_yaw + s.east_mps * step.sin_yaw;
  if (shaping.last_along_mps) {
    const double raw = Quotient(along_speed - *shaping.last_along_mps, step.dt_s);
    shaping.measured_accel_mps2 +=
        (raw - shaping.measured_accel_mps2) * MinOf(1.0, step.dt_s / limits.conversion_accel_filter_s);
  }
  shaping.last_along_mps = along_speed;
  const double excess =
      shaping.measured_accel_mps2 - step.acceleration_limit_mps2 - limits.conversion_accel_margin_mps2;
  // Below a sixth of the conversion the attitude, not the nacelles, sets the acceleration.
  if (request.cruise && !request.manual_tilt_deg && excess > 0.0 && 0.15 < step.fraction &&
      s.forward_mps < step.speeds.full_tilt_mps) {
    const double paced = MaxOf(0.0, memory.tilt_deg - limits.conversion_fold_deg_per_mps2 * excess);
    if (paced < target.tilt_deg) target = {paced, TiltLimit::kAcceleration};
  }
}

double Kp2Controller::TiltRateDegS(const Step& step) const {
  const double target = step.tilt_target.tilt_deg;
  const double tilt = memory.tilt_deg;
  double rate = tuning_.gains.tilt_rate_deg_s;
  if (step.transitioning && !step.handling) rate *= transition_->ResponseFactor();
  if (step.handling) {
    rate *= step.handling->tilt_rate_factor;
    // A manual mode may return the nacelles to vertical at its own rate.
    if (!request.cruise && target < tilt) rate *= step.handling->return_tilt_rate_factor;
  }
  if (step.transitioning && transition_->Method() == TransitionMethod::kShortStop) rate *= profile_.short_stop_tilt_factor;
  if (aircraft_->blade_max_deg != aircraft_->blade_min_deg && target > tilt &&
      step.feedback.forward_mps < step.speeds.full_tilt_mps) {
    // The full-size plant builds rotor thrust slowly. Advancing the hinges faster than its tested conversion rate can outrun
    // lift.
    rate = MinOf(rate, pace_.conversion_tilt_rate_deg_s);
  }
  if (const auto& limit = transition_->guidance.forward_rate_limit_deg_s; request.cruise && limit && target > tilt) {
    rate = MinOf(rate, *limit);
  }
  if (step.return_support != 0.0 && target < tilt) {
    const double recovery = tuning_.gains.tilt_rate_deg_s * Handling(FlightHandling::kSport).tilt_rate_factor;
    rate += step.return_support * MaxOf(0.0, recovery - rate);
  }
  return rate;
}

NacelleValues Kp2Controller::MoveNacelles(const Kp2Feedback& feedback, double yaw_torque_nm, double tilt_rate_deg_s,
                                          double dt_s) {
  // In reverse flow the fin can hold a light airframe tail to wind even at the limit of its diagonal split. From the vertical
  // stop there is room to advance only one side. Use the same hinge and allocator as in conversion, fading to neutral before
  // the wheels take the load.
  const double tilt = memory.tilt_deg;
  const auto& crossflow = profile_.rotor_crossflow;
  if (crossflow && crossflow->hover_yaw && !request.cruise && tilt == 0.0 && !request.manual_tilt_deg &&
      !request.pilot_pedal && !request.handling && !feedback.grounded &&
      feedback.body_air_mps.x < -crossflow->forward_floor_mps) {
    const Kp2LawProfile::RotorCrossflow::HoverYaw& hover = *crossflow->hover_yaw;
    const double error = Degrees(ShortestTurn(memory.heading_rad - feedback.attitude_rad.z));
    const FadeWindow reverse_flow{crossflow->forward_floor_mps, crossflow->flow_mps.start};
    const double demand = hover.heading_error_deg.Share(std::abs(error)) * hover.clearance_m.Share(feedback.height_m) *
                          reverse_flow.Share(-feedback.body_air_mps.x);
    const double angle = hover.max_tilt_deg * demand;
    const NacelleValues target = error > 0.0 ? NacelleValues{angle, 0.0} : NacelleValues{0.0, angle};
    return nacelles_.Plan(feedback.front_tilts_deg, target, tilt_rate_deg_s, dt_s);
  }

  // At low collective tilt a diagonal thrust split can lose its yaw leverage. Advancing the left front rotor and retarding
  // the right generates positive yaw.
  double offset = 0.0;
  if (profile_.yaw_assist && request.cruise && !request.manual_tilt_deg && tilt < profile_.yaw_assist->fade_out_deg.full) {
    const Kp2LawProfile::YawAssist& assist = *profile_.yaw_assist;
    const models::Kp2AircraftModel& m = *aircraft_;
    const auto [first, second] = kForwardPair;
    const double leverage =
        std::cos(Radians(tilt)) *
        foundation::numeric::Sum({std::abs(m.rotor_arms_m[first].y) * MaxOf(0.0, feedback.rotor_thrust_n[first]),
                                  std::abs(m.rotor_arms_m[second].y) * MaxOf(0.0, feedback.rotor_thrust_n[second])});
    if (leverage > 0.0) {
      foundation::numeric::CompensatedSum surface_yaw;
      for (std::size_t i = 0; i < slopes_.size(); ++i) {
        surface_yaw.Add(slopes_[i][static_cast<std::size_t>(models::AeroAxis::kYaw)] * feedback.surfaces[i]);
      }
      const double neutral_yaw =
          feedback.aero_moment_nm.z - surface_yaw.Value() * feedback.dynamic_pressure_pa * m.wing_area_m2 * m.span_m;
      const double fade = 1.0 - assist.fade_out_deg.Share(tilt);
      const double crosswind = assist.crossflow_mps.Share(std::abs(feedback.body_air_mps.y));
      const double room = MinOf(MinOf(tilt, 90.0 - tilt), assist.max_offset_deg);
      offset = Limit(Degrees((yaw_torque_nm - neutral_yaw) / leverage) * fade * crosswind, -room, room);
    }
  }
  return nacelles_.Plan(feedback.front_tilts_deg, {tilt + offset, tilt - offset}, tilt_rate_deg_s, dt_s);
}

void Kp2Controller::ScheduleLiftPair(double dt_s) {
  const RearMotorSchedule& schedule = profile_.rear_motors;
  if (request.cruise) {
    memory.rear_restart_s.reset();
    // In the reference P2 both tilt and maximum PWM follow the same linear progress. Using hinge travel preserves that
    // relation with VDT's different conversion rates.
    const double remaining = 90.0 - MinOf(actuation.front_tilts_deg.left, actuation.front_tilts_deg.right);
    actuation.rear_duty_limit = Limit(remaining / (90.0 - schedule.forward_ramp_start_deg), 0.0, 1.0);
  } else if (memory.rear_restart_s || actuation.rear_duty_limit == 0.0) {
    const double elapsed = memory.rear_restart_s.value_or(0.0);
    actuation.rear_duty_limit =
        Limit((elapsed - schedule.reverse_throttle_start_s) / schedule.reverse_throttle_ramp_s, 0.0, 1.0);
    if (actuation.rear_duty_limit < 1.0) {
      memory.rear_restart_s = elapsed + dt_s;
    } else {
      memory.rear_restart_s.reset();
    }
  } else {
    // Returning before fixed-wing cutoff keeps the lift pair available.
    actuation.rear_duty_limit = 1.0;
  }
}

// ---- attitude and moments -----------------------------------------------------------------------------------------------

double Kp2Controller::WingIncidenceRad(const Step& step) const {
  const Kp2Feedback& s = step.feedback;
  const models::Kp2AircraftModel& m = *aircraft_;
  // Inverse attached-flow CL at the desired vertical load, including bank.
  double lift = m.mass_kg * (kGravity + step.up_mps2) /
                (MaxOf(1.0, s.dynamic_pressure_pa) * m.wing_area_m2 * MaxOf(0.7, step.cos_roll));
  if (request.cruise && memory.tilt_deg > 65.0) {
    // The clean-wing table excludes the lift increments of the deflected V-tail. Request that missing lift from incidence as
    // the nacelles move forward.
    const auto tail_lift = [&](models::ControlSurface which) {
      const auto i = static_cast<std::size_t>(which);
      return m.surface[i][static_cast<std::size_t>(models::AeroAxis::kLift)]->At(m.surface_limits_deg[i] * s.surfaces[i]);
    };
    double tail =
        tail_lift(models::ControlSurface::kLeftRuddervator) + tail_lift(models::ControlSurface::kRightRuddervator);
    // A tail pushing down only because the wing over-lifts would otherwise ask the wing for still more lift; a preset may
    // weaken that loop.
    tail *= tuning_.limits.tail_lift_compensation;
    lift -= step.fraction * Limit((memory.tilt_deg - 65.0) / 20.0, 0.0, 1.0) * tail;
  }
  double incidence = Radians(IncidenceForLiftDeg(m, lift));
  if (step.support) {
    // The inverse lift law assumes a wing carrying the full weight. Leave the V-tail pitch authority while the rotors still
    // carry a share, and release this demand limit as airspeed builds.
    const double cap = step.support->wing_incidence_deg;
    const double release = SmoothProgress(Quotient(Quotient(s.forward_mps, step.speeds.full_tilt_mps) - 1.0,
                                                   step.support->release_speed_ratio - 1.0));
    incidence = MinOf(incidence, Radians(cap + (10.0 - cap) * release));
  }
  return incidence;
}

void Kp2Controller::GuideAttitude(Step& step) {
  const Kp2Feedback& s = step.feedback;
  const models::Kp2AircraftModel& m = *aircraft_;
  const ControlLimits& limits = tuning_.limits;
  const auto& [roll, pitch, yaw] = s.attitude_rad;
  const double forward = s.forward_mps;
  const double fraction = step.fraction;
  const double climb = step.climb_mps;

  // Hover tracks ground velocity. Introduce the cruise crosswind drift as airspeed and nacelle angle increase, and remove it
  // on the return to hover.
  double track_cos = step.cos_yaw;
  double track_sin = step.sin_yaw;
  double cross_speed_error{};
  if (request.cruise) {
    track_cos = std::cos(memory.heading_rad);
    track_sin = std::sin(memory.heading_rad);
    cross_speed_error = s.north_mps * track_sin - s.east_mps * track_cos;
  } else {
    cross_speed_error = (step.east_mps - s.east_mps) * step.cos_yaw - (step.north_mps - s.north_mps) * step.sin_yaw;
  }
  const double crosswind = step.wind_east_mps * track_cos - step.wind_north_mps * track_sin;
  step.side_mps2 = Limit(tuning_.gains.velocity_gain * (cross_speed_error + step.wing_blend * crosswind),
                         -limits.lateral_accel_mps2, limits.lateral_accel_mps2);
  const double alpha = WingIncidenceRad(step);

  // A slip generated with the pedals must not become a bank demand through the track-hold loop. In manual wing-borne flight
  // only the roll stick sets bank.
  double bank_accel = step.side_mps2 * (1.0 - step.pedal_share);
  double pitch_accel = 0.50 * kGravity * step.sin_tilt - step.along_mps2;
  double pitch_blend = fraction;
  double slow = 0.0;  // on the rotors at a low ground speed
  if (request.cruise) {
    bank_accel += Radians(step.turn_deg_s) * MaxOf(0.0, forward);
    bank_accel *= step.turn_margin;
  } else {
    // Tilt the rotor lift against measured aerodynamic drift at low ground speed. A headwind alone must not select cruise
    // pitch in hover.
    step.ground_speed_mps = Hypot(s.north_mps, s.east_mps);
    slow = Limit(1.0 - step.ground_speed_mps / profile_.hover_trim_groundspeed_mps, 0.0, 1.0);
    const double trim = (1.0 - step.sin_tilt) * slow;
    const auto& [fx, fy, fz] = s.aero_force_n;
    bank_accel -= trim * (step.cos_roll * fy - step.sin_roll * fz) / m.mass_kg;
    pitch_accel +=
        trim * (step.cos_pitch * fx + step.sin_pitch * (step.sin_roll * fy + step.cos_roll * fz)) / m.mass_kg;
    pitch_blend = step.wing_blend;
  }
  double bank_ref = std::atan2(bank_accel, kGravity);
  double rotor_pitch = std::atan2(pitch_accel, kGravity + step.up_mps2);
  // Attitude limits: rotor-borne ones blend into the wing-borne ones with airspeed progress.
  const double hover_pitch = limits.hover_pitch_limit_rad.value_or(limits.pitch_limit_rad);
  const double hover_bank = limits.hover_bank_limit_rad.value_or(limits.bank_limit_rad);
  double pitch_limit = hover_pitch + fraction * (limits.pitch_limit_rad - hover_pitch);
  const double bank_limit = hover_bank + fraction * (limits.bank_limit_rad - hover_bank);
  if (step.transitioning && transition_->Method() == TransitionMethod::kShortStop && !preset_name_ && s.height_m > 8.0 &&
      std::abs(roll) < Radians(8.0)) {
    const double brake_pitch = Radians(profile_.short_stop_low_speed_pitch_deg);
    pitch_limit += MaxOf(0.0, brake_pitch - pitch_limit) *
                   (1.0 - SmoothProgress((Quotient(forward, step.speeds.full_tilt_mps) - 0.62) / 0.22));
  }
  if (!request.cruise && forward > step.speeds.start_mps) {
    // With upright rotors a nose-down gust correction can make the wing push down harder than the rotors can lift. Retain
    // incidence when headwind dynamic pressure approaches the aircraft's wing loading.
    const Kp2LawProfile::HoverWind& protection = profile_.hover_wind;
    const double pressure_ratio = s.dynamic_pressure_pa * m.wing_area_m2 / (m.mass_kg * kGravity);
    double share = (1.0 - step.sin_tilt) *
                   Limit((pressure_ratio - protection.pressure_ratio_start) /
                             (protection.pressure_ratio_full - protection.pressure_ratio_start),
                         0.0, 1.0);
    share *= slow;
    const double incidence = std::atan2(s.body_air_mps.z, forward);
    const double pitch_floor = pitch + Radians(protection.minimum_incidence_deg) - incidence;
    rotor_pitch += share * MaxOf(0.0, pitch_floor - rotor_pitch);
    const double wind_bank = bank_limit + share * (protection.maximum_bank_rad - bank_limit);
    bank_ref = Limit(bank_ref, -wind_bank, wind_bank);
  }
  double wing_pitch =
      alpha + std::atan2(climb + s.wind_mps.z + 0.6 * (climb - s.climb_mps), MaxOf(5.0, forward));
  if (step.manual_wing) {
    // The inverse lift law above already asks for vertical acceleration. Blend in the desired path instead of applying the
    // same speed error a second time.
    const auto& [wind_north, wind_east, wind_down] = s.wind_mps;
    const double horizontal_air = Hypot(s.north_mps - wind_north, s.east_mps - wind_east);
    const double path_angle = std::atan2(s.climb_mps + wind_down, horizontal_air);
    const double demand_path = std::atan2(climb + wind_down, horizontal_air);
    const double incidence = alpha + 0.6 * (demand_path - path_angle);
    wing_pitch = path_angle + Limit(incidence, Radians(-8.0), Radians(10.0));
  }
  // Manual modes, and automatic flight by its `auto_braking_blend` share, keep the wing pitch while braking where the wing can
  // still carry the load (the braking blend speeds).
  const double braking_blend = step.handling || step.transitioning ? 1.0 : pace_.auto_braking_blend;
  if (braking_blend > 0.0 && !request.cruise && step.along_mps2 < 0.0 && rotor_pitch > wing_pitch) {
    // While decelerating, the wing can still carry the vertical load after the nacelles rotate upright. Pitching up to brake
    // then adds excess lift.
    const double braking = Quotient(-step.along_mps2, step.braking_limit_mps2) *
                           Limit(step.ground_speed_mps / profile_.hover_trim_groundspeed_mps, 0.0, 1.0);
    const double from = pace_.braking_blend_start_mps;
    const double window = Limit(Quotient(forward - from, pace_.braking_blend_full_mps - from), 0.0, 1.0);
    pitch_blend = MaxOf(pitch_blend, braking_blend * window * braking);
  }
  if (step.transitioning && !request.cruise) {
    // In a rising gust the rotors cannot pull down. Give the wing pitch loop enough authority to unload lift while airspeed
    // allows it.
    pitch_blend = MaxOf(pitch_blend, fraction * SmoothProgress((s.climb_mps - climb - 0.20) / 0.65));
  }
  std::optional<double>& smoothed = memory.shaping.wing_pitch_rad;
  if (profile_.wing_control && request.cruise && memory.tilt_deg > 65.0) {
    // Smooth the wing incidence/path demand upstream of the fast body-rate feedback.
    if (smoothed) {
      *smoothed += -std::expm1(-step.dt_s / profile_.wing_control->pitch_filter_s) * (wing_pitch - *smoothed);
    } else {
      smoothed = wing_pitch;
    }
    wing_pitch = *smoothed;
  } else {
    smoothed.reset();
  }

  AttitudeReference wanted{
      .pitch_rad = Limit((1.0 - pitch_blend) * rotor_pitch + pitch_blend * wing_pitch, -pitch_limit, pitch_limit),
      .bank_rad = Limit(bank_ref, -bank_limit, bank_limit)};
  if (step.transitioning) {
    wanted = transition_->ShapeAttitude(wanted, rotor_pitch, step.motion, climb, std::abs(step.turn_deg_s) > 0.05,
                                        step.dt_s);
  }
  if (step.transitioning || transition_->HandoverLeftS() != 0.0) {
    wanted = transition_->HandoverAttitude(wanted);
    wanted.pitch_rad = Limit(wanted.pitch_rad, -pitch_limit, pitch_limit);
    wanted.bank_rad = Limit(wanted.bank_rad, -bank_limit, bank_limit);
  }
  if (limits.pitch_rate_dps < kInfinity) {
    // Ride comfort: slew the attitude references; disturbance rejection keeps its bandwidth.
    std::optional<double>& reference = memory.shaping.pitch_rad;
    if (step.shaping) {
      wanted.pitch_rad =
          Approach(reference.value_or(pitch), wanted.pitch_rad, Radians(limits.pitch_rate_dps) * step.dt_s);
    }
    reference = wanted.pitch_rad;
  }
  const std::optional<double> previous_bank = memory.shaping.bank_rad;
  if (step.shaping && limits.bank_rate_dps < kInfinity) {
    wanted.bank_rad =
        Approach(previous_bank.value_or(roll), wanted.bank_rad, Radians(limits.bank_rate_dps) * step.dt_s);
  }
  memory.shaping.bank_rad = wanted.bank_rad;
  if (previous_bank) {
    step.bank_rate_radps = Quotient(step.pedal_share * (wanted.bank_rad - *previous_bank), step.dt_s);
  }
  step.attitude = wanted;
}

void Kp2Controller::GuideRates(Step& step) {
  const Kp2Feedback& s = step.feedback;
  const double fraction = step.fraction;
  double yaw_rate = step.heading_rate_radps;
  if (step.pedal_share != 0.0) {
    // Let a bank already flown turn the aircraft. The pedals independently select slip, with right pedal yawing the nose
    // right (negative beta).
    const double bank_turn_rate =
        kGravity * step.sin_roll / (MaxOf(0.7, step.cos_roll) * MaxOf(4.0, s.forward_mps));
    yaw_rate = (1.0 - step.pedal_share) * Radians(step.turn_deg_s + step.pedal_rate_deg_s) +
               step.pedal_share * bank_turn_rate;
    step.sideslip_rad = -step.pedal_share * tuning_.limits.pedal_sideslip_limit_rad * *request.pilot_pedal;
  }
  double body_yaw_rate = yaw_rate * step.cos_roll * step.cos_pitch;
  if (request.cruise) {
    const auto& [u, v, w] = s.body_air_mps;
    const double sideslip = std::atan2(v, Hypot(u, w));
    // Damp departures from the commanded turn while the wing takes load.
    body_yaw_rate += fraction * (profile_.sideslip_gain_per_s * (sideslip - step.sideslip_rad) +
                                 profile_.yaw_rate_damping_gain * (body_yaw_rate - s.rates_radps.z));
  }
  if (step.transitioning) {
    // Extra damping as the control surfaces and rotor yaw have overlapping authority.
    body_yaw_rate += 0.28 * (1.0 - step.pedal_share) * (body_yaw_rate - s.rates_radps.z);
  }
  step.body_yaw_rate_radps = body_yaw_rate;

  double yaw_bandwidth = tuning_.gains.yaw_radps;
  if (request.cruise && profile_.yaw_bandwidth) {
    // Through the torque / tilted-thrust cancellation the thrust response lags the motor torque. Slow only the yaw loop during
    // this handover.
    const auto& [slow_from, slow_at, fast_from, fast_at] = profile_.yaw_bandwidth->tilt_deg;
    const double blend = SmoothProgress((memory.tilt_deg - slow_from) / (slow_at - slow_from)) *
                         SmoothProgress((fast_at - memory.tilt_deg) / (fast_at - fast_from));
    yaw_bandwidth *= 1.0 - (1.0 - profile_.yaw_bandwidth->scale) * blend;
  }
  const auto& [roll, pitch, yaw] = s.attitude_rad;
  step.torque_nm = engine::simulation::control::simple_flight::TrackAttitude(
      inertia_, {step.attitude.bank_rad - roll, step.attitude.pitch_rad - pitch, memory.heading_rad - yaw},
      {step.bank_rate_radps - yaw_rate * step.sin_pitch, yaw_rate * step.sin_roll * step.cos_pitch, body_yaw_rate},
      s.rates_radps, tuning_.gains.attitude_radps, yaw_bandwidth, tuning_.gains.damping);
}

}  // namespace aerodt::engine::control

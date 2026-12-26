#include "aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"

#include <algorithm>
#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

// The procedure from pad to pad: stand by, climb on the rotors, turn, convert, fly the legs, come back to a hover before the
// pad, drift over it and land. It uses the velocity, climb and yaw-rate inputs a pilot has.

namespace aerodt::solutions::aam::flight_simulation {

using engine::control::TransitionMethod;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::records::RecordWriter;

namespace {

// The fastest turn about any axis.
[[nodiscard]] double FastestOf(const std::array<double, 3>& rates_deg_s) {
  return MaxOf(MaxOf(std::fabs(rates_deg_s[0]), std::fabs(rates_deg_s[1])), std::fabs(rates_deg_s[2]));
}

}  // namespace

struct VdtFlight::RouteLook {
  const Observation& seen;
  TestStage stage;
  double now_s;
  double speed_mps;         // over the ground
  double height_m;          // of the route
  double recovery_height_m;  // where the conversion back to the hover ends
  TransitionMethod departure;
  TransitionMethod arrival;
};

struct VdtFlight::Arrival {
  LevelOffset to_pad;
  double distance_m;
  double yaw_deg_s;
  bool lined_up;  // with the wind where that matters
};

VdtFlight::RouteLook VdtFlight::LookAlongRoute(const State& state) const {
  const auto& transition = kp2_->Controller().Transition();
  const auto& tuning = transition.Tuning();
  // Once recovery begins, use the profile planned for this arrival, including through pad approach if the pilot selects a
  // different mode for the next run.
  const bool arriving = stage_ == TestStage::kRecover || stage_ == TestStage::kPadApproach ||
                        stage_ == TestStage::kArrivalHover || stage_ == TestStage::kLand;
  const TransitionMethod arrival =
      arriving ? arrival_transition_ : transition.Selected(engine::control::TransitionDirection::kReverse);
  const double height = mission_.waypoints.front().altitude_m;
  double recovery_height = veering_approach_ ? veering_approach_->conversion_height_m : height;
  if (arrival == TransitionMethod::kPath && !veering_approach_) {
    recovery_height = MaxOf(profile_.takeoff_height_m.Value(), height - tuning.path_height_m);
  }
  if (stage_ == TestStage::kRecover && arrival_height_m_) recovery_height = *arrival_height_m_;
  return {.seen = SeenIn(state),
          .stage = stage_,
          .now_s = state.time_s,
          .speed_mps = Hypot(state.north_mps, state.east_mps),
          .height_m = height,
          .recovery_height_m = recovery_height,
          .departure = transition.Selected(engine::control::TransitionDirection::kForward),
          .arrival = arrival};
}

VdtFlight::Command VdtFlight::RouteCommand(const State& state) {
  const RouteLook route = LookAlongRoute(state);
  switch (route.stage) {
    case TestStage::kDepartWait: {
      const bool quiet = state.grounded && route.speed_mps < .35 && FastestOf(route.seen.rates_deg_s) < 1.0;
      if (Steady(quiet, route.now_s, 6.0)) Enter(TestStage::kClimb, route.now_s);
      return {};
    }
    case TestStage::kClimb:
    case TestStage::kDepartHover:
      return Depart(state, route);
    case TestStage::kConversion:
    case TestStage::kRouteCruise:
      return FlyLegs(state, route);
    case TestStage::kRecover:
      return Recover(state, route, ArrivalAt(state, route));
    case TestStage::kPadApproach:
    case TestStage::kArrivalHover:
      return ApproachPad(state, route, ArrivalAt(state, route));
    case TestStage::kLand:
      return state.grounded ? Command{} : Land(state, route, ArrivalAt(state, route));
    default:
      return {};
  }
}

// ---- away ---------------------------------------------------------------------------------------------------------------

// Keeps the wing facing the air during hover and the beginning of the run-up.
double VdtFlight::HoverHeading(double heading_deg) const {
  const auto& wind = kp2_->WindSetting().base_mps;
  const double wind_mps = Hypot(wind[0], wind[1]);
  if (wind_mps < kp2_->Controller().Profile().landing_alignment_wind_mps) return heading_deg;
  // Turning past the beam in hover would expose the tail to a gust stronger than the run-up. An aircraft may have a tighter
  // envelope.
  if (!handling_.hover_wind_off_nose_limit_deg && wind_mps <= RunupSpeedMps(profile_.speed_mps.Value())) return heading_deg;
  const double limit_deg = handling_.hover_wind_off_nose_limit_deg.value_or(90.0);
  const double into_deg = IntoWindDeg(wind[0], wind[1]);
  return std::fabs(std::remainder(into_deg - heading_deg, 360.0)) > limit_deg ? into_deg : heading_deg;
}

VdtFlight::Command VdtFlight::Depart(const State& state, const RouteLook& route) {
  const auto& tuning = kp2_->Controller().Transition().Tuning();
  double height = route.height_m;
  if (route.departure == TransitionMethod::kClimb) height -= tuning.climb_height_m;
  if (route.departure == TransitionMethod::kPath) height -= tuning.path_height_m;
  const LevelVelocity hold = HoverVelocity({-state.north_m, -state.east_m}, 2.0);
  const double heading =
      HoverHeading(CourseTo(mission_.waypoints, mission_index_, state, CruiseMps(), kp2_->WindSetting().base_mps).heading_deg);
  const bool at_height = std::fabs(state.altitude_m - height) < .55 && std::fabs(state.climb_mps) < .3;
  if (route.stage == TestStage::kClimb && at_height) {
    phase_ = FlightPhase::kFlying;
    Enter(TestStage::kDepartHover, route.now_s);
  }
  if (route.stage == TestStage::kDepartHover) {
    const bool ready =
        at_height && route.speed_mps < .5 && std::fabs(std::remainder(heading - state.heading_deg, 360.0)) < 3.0;
    if (Steady(ready, route.now_s, 6.0)) {
      route_velocity_.Restart(route.now_s, {state.north_mps, state.east_mps});
      route_turn_.Restart(route.now_s);
      Enter(TestStage::kConversion, route.now_s);
    }
  }
  double yaw = 0.0;
  if (route.stage == TestStage::kDepartHover || state.altitude_m >= handling_.departure_turn_height_m.value_or(height)) {
    const double rate = veering_approach_ ? veering_approach_->departure_yaw_limit_deg_s : 5.0;
    yaw = TurnTowards(heading, route.seen.control.report.heading_deg, rate);
  }
  return {hold.north_mps, hold.east_mps, ClimbTowards(height, state.altitude_m, 2.1), yaw};
}

// ---- along the legs -----------------------------------------------------------------------------------------------------

LegGuidance VdtFlight::Leg(const State& state) const {
  const auto& wind = kp2_->WindSetting().base_mps;
  if (turn_course_) {
    return TurnLeg(mission_.waypoints, mission_index_, state, SeenIn(state).aero.airspeed_mps, CruiseMps(), wind);
  }
  const CourseGuidance course = CourseTo(mission_.waypoints, mission_index_, state, CruiseMps(), wind);
  const double speed = Hypot(state.north_mps, state.east_mps);
  return {.heading_deg = course.heading_deg,
          .distance_m = course.distance_m,
          .passed = course.distance_m <= MaxOf(32.0, 1.8 * speed)};
}

double VdtFlight::RouteTurn(const State& state, const LegGuidance& leg) {
  const Observation& seen = SeenIn(state);
  // The bank allowance of the turn course as a lateral acceleration. An aircraft may have its own: the KP-2A of the new VDT
  // delivery holds its approach speed exactly and needs more to follow the last bend in a following wind.
  const double limit = turn_course_ ? Degrees(kp2_->Controller().Profile().route_turn_accel_mps2 /
                                              MaxOf(10.0, seen.aero.airspeed_mps))
                                    : Degrees(1.4 / MaxOf(10.0, Hypot(state.north_mps, state.east_mps)));
  const double error = std::remainder(leg.heading_deg - seen.control.report.heading_deg, 360.0);
  return route_turn_.Towards(ClampOf(.22 * error + leg.turn_rate_deg_s, -limit, limit), state.time_s);
}

// Builds forward speed on vertical rotors before handing over to the wing: a step from a stationary hover demanded a sharp
// pitch transient. Nothing once the wing may take over.
std::optional<VdtFlight::Command> VdtFlight::RunUp(const State& state, const RouteLook& route, const LegGuidance& leg) {
  const double target_mps = RunupSpeedMps(profile_.speed_mps.Value());
  const RouteWaypoint& first = mission_.waypoints.front();
  const double angle = std::atan2(first.east_m - state.east_m, first.north_m - state.north_m);
  const LevelVelocity run =
      route_velocity_.Towards({target_mps * std::cos(angle), target_mps * std::sin(angle)}, route.now_s, .7);
  if (route.departure != TransitionMethod::kAuto) return std::nullopt;
  const double reference = route.seen.control.report.heading_deg;
  const double climb = ClimbTowards(route.height_m, state.altitude_m, 1.2);
  if (HoverHeading(leg.heading_deg) != leg.heading_deg) {
    // Departed nose into the wind: keep the nose into the air met while the speed builds along the leg, led to the leg's
    // heading as it comes up, and tilt once aligned (as VehicleTwin's run-up does).
    const auto& wind = kp2_->WindSetting().base_mps;
    const double along = state.north_mps * std::cos(angle) + state.east_mps * std::sin(angle);
    const double air = Degrees(std::atan2(along * std::sin(angle) - wind[1], along * std::cos(angle) - wind[0]));
    const double led =
        air + ClampOf(Quotient(along, target_mps), 0.0, 1.0) * std::remainder(leg.heading_deg - air, 360.0);
    if (route.speed_mps < .9 * target_mps || std::fabs(std::remainder(led - state.heading_deg, 360.0)) >= 3.0) {
      return Command{run.north_mps, run.east_mps, climb, TurnTowards(led, reference, 5.0)};
    }
  } else if (route.speed_mps < .9 * target_mps) {
    return Command{run.north_mps, run.east_mps, climb, TurnTowards(leg.heading_deg, reference, 2.0)};
  }
  return std::nullopt;
}

double VdtFlight::BrakingDistanceM(const State& state, const RouteLook& route) const {
  const auto& tuning = kp2_->Controller().Transition().Tuning();
  const double deceleration = MinOf(handling_.max_deceleration_mps2, BrakingMps2() * handling_.braking_scale);
  const double speed = Hypot(state.north_mps, state.east_mps);
  double distance = MaxOf(75.0, Quotient(speed * speed, 2.0 * deceleration) + 2.0 * speed);
  // Time in the intermediate hold still uses up approach distance.
  if (route.arrival == TransitionMethod::kStaged) distance += speed * tuning.staged_fraction * tuning.staged_dwell_s;
  return distance;
}

void VdtFlight::BeginRecovery(const State& state, const RouteLook& route, double height_m) {
  auto& transition = kp2_->Controller().Transition();
  arrival_transition_ = route.arrival;
  arrival_hover_height_m_.reset();
  arrival_height_m_.reset();
  if (route.arrival == TransitionMethod::kPath) {
    transition.guidance.route_height_m = height_m;
  } else if (route.arrival != TransitionMethod::kAuto) {
    const double climb_m = route.arrival == TransitionMethod::kClimb ? transition.Tuning().climb_height_m : 0.0;
    arrival_height_m_ = MinOf(ceiling_m_, state.altitude_m + climb_m);
  }
  RequestHover();
  Enter(TestStage::kRecover, route.now_s);
}

VdtFlight::Command VdtFlight::FlyLegs(const State& state, const RouteLook& route) {
  LegGuidance leg = Leg(state);
  if (route.stage == TestStage::kConversion && !cruise_requested_) {
    if (const auto command = RunUp(state, route, leg)) return *command;
    kp2_->SetCruise(true);
    cruise_requested_ = true;
  }
  const std::size_t last = mission_.waypoints.size() - 1;
  if (mission_index_ < last && leg.passed) {
    ++mission_index_;
    Event("waypoint", [&](RecordWriter& data) {
      data.Set("index", mission_index_);
      data.Set("distance_m", leg.distance_m);
      data.Set("time_s", route.now_s);
    });
    leg = Leg(state);
  }
  if (route.stage == TestStage::kConversion && route.seen.regime == engine::runtime::FlightRegime::kCruise &&
      route.seen.aero.airspeed_mps > .92 * CruiseMps()) {
    Enter(TestStage::kRouteCruise, route.now_s);
  }
  double height = route.height_m;
  if (route.stage == TestStage::kRouteCruise && mission_index_ == last) {
    const double braking_m = BrakingDistanceM(state, route);
    if (route.arrival == TransitionMethod::kPath) {
      // The same approach height on both sides of the handover.
      const double slope = kp2_->Controller().Transition().Tuning().path_slope;
      height = MinOf(height, route.recovery_height_m + slope * leg.distance_m);
    } else if (veering_approach_) {
      // Descend on the final straight with the wing carrying the load.
      height = MinOf(height, route.recovery_height_m +
                                 veering_approach_->descent_slope * MaxOf(0.0, leg.distance_m - braking_m));
    }
    if (leg.distance_m <= braking_m) {
      BeginRecovery(state, route, height);
      return {};
    }
  }
  const double bearing = Radians(state.heading_deg);
  return {leg.speed_offset_mps * std::cos(bearing), leg.speed_offset_mps * std::sin(bearing),
          ClimbTowards(height, state.altitude_m, 1.2), RouteTurn(state, leg)};
}

// ---- to the pad ---------------------------------------------------------------------------------------------------------

VdtFlight::Arrival VdtFlight::ArrivalAt(const State& state, const RouteLook& route) const {
  const LevelOffset to_pad = ToPad(state);
  const auto& mean = kp2_->WindSetting().base_mps;
  const bool align = Hypot(mean[0], mean[1]) >= kp2_->Controller().Profile().landing_alignment_wind_mps;
  const auto& wind = veering_approach_ ? route.seen.wind.ned_mps : mean;
  const double heading = IntoWindDeg(wind[0], wind[1]);
  const double reference = route.seen.control.report.heading_deg;
  double yaw = 0.0;
  if (veering_approach_) {
    yaw = TurnTowards(heading, reference, veering_approach_->yaw_limit_deg_s, veering_approach_->heading_gain_per_s);
  } else if (align) {
    yaw = TurnTowards(heading, reference, 6.0);
  }
  return {.to_pad = to_pad,
          .distance_m = to_pad.DistanceM(),
          .yaw_deg_s = yaw,
          .lined_up = !align || std::fabs(std::remainder(heading - state.heading_deg, 360.0)) < 12.0};
}

VdtFlight::Command VdtFlight::Recover(const State& state, const RouteLook& route, const Arrival& arrival) {
  const Observation& seen = route.seen;
  auto& transition = kp2_->Controller().Transition();
  const bool planned = route.arrival != TransitionMethod::kAuto;
  bool level = seen.front_tilt_deg > 89 && route.speed_mps < .38 && std::fabs(state.climb_mps) < .35;
  if (planned) level = level && std::fabs(seen.roll_deg) < 8.0 && std::fabs(seen.rates_deg_s[2]) < 8.0;
  if (Steady(level && std::fabs(seen.rates_deg_s[1]) < 2.0, route.now_s, 1.5)) {
    // Continue the zero reference used while braking. Restarting at measured groundspeed would suddenly release the pitch
    // brake.
    route_velocity_.Restart(route.now_s, {});
    Enter(TestStage::kPadApproach, route.now_s);
  }
  double height = route.recovery_height_m;
  if (route.arrival == TransitionMethod::kPath) {
    height = MinOf(route.height_m, height + transition.Tuning().path_slope * arrival.distance_m);
  }
  if (planned) transition.guidance.route_height_m = height;
  // Fade in wind alignment as braking finishes. A sudden heading-rate demand here used to swing the shallow-tilt aircraft
  // while it was still decelerating.
  double alignment = ClampOf((9.0 - route.speed_mps) / 4.0, 0.0, 1.0);
  if (planned) alignment = MinOf(alignment, ClampOf((seen.front_tilt_deg - 76.0) / 12.0, 0.0, 1.0));
  alignment *= alignment * (3.0 - 2.0 * alignment);
  return {0.0, 0.0, ClimbTowards(height, state.altitude_m, 1.4), arrival.yaw_deg_s * alignment};
}

VdtFlight::Command VdtFlight::ApproachPad(const State& state, const RouteLook& route, const Arrival& arrival) {
  const Observation& seen = route.seen;
  const double distance = arrival.distance_m;
  const bool planned_in_gusts = route.arrival != TransitionMethod::kAuto && veering_approach_ != nullptr;
  double hold_height = arrival_hover_height_m_.value_or(0.0);
  if (hold_height == 0.0) hold_height = profile_.takeoff_height_m.Value();
  // Capture a lower hover after a downdraft over the pad. Repeatedly climbing to the old height can spend the landing power
  // reserve.
  if (planned_in_gusts && route.stage == TestStage::kArrivalHover && distance < .85 && route.speed_mps < .35 &&
      state.climb_mps < -.20 && state.altitude_m < hold_height - .35) {
    hold_height = MaxOf(2.0, state.altitude_m + .25 * state.climb_mps);
    arrival_hover_height_m_ = hold_height;
  }
  const LevelVelocity wanted = HoverVelocity(arrival.to_pad, MinOf(7.0, Power(.9 * distance, .5)));
  const LevelVelocity velocity = route_velocity_.Towards(wanted, route.now_s, .65);
  // Intercept the pad at height and descend into the arrival hover.
  double target_height =
      arrival.lined_up || veering_approach_ ? MinOf(route.height_m, hold_height + .12 * distance) : state.altitude_m;
  if (planned_in_gusts && target_height < state.altitude_m) {
    const bool quiet = std::fabs(seen.roll_deg) < 10.0 && FastestOf(seen.rates_deg_s) < 14.0;
    if (!(arrival.lined_up && quiet)) target_height = state.altitude_m;
  }
  const double height_window = planned_in_gusts ? .65 : .45, climb_window = planned_in_gusts ? .4 : .25;
  const bool on_station = distance < .85 && route.speed_mps < .35 &&
                          std::fabs(state.altitude_m - hold_height) < height_window &&
                          std::fabs(state.climb_mps) < climb_window;
  if (route.stage == TestStage::kPadApproach && arrival.lined_up && on_station) {
    arrival_hover_height_m_ = hold_height;
    Enter(TestStage::kArrivalHover, route.now_s);
  }
  if (route.stage == TestStage::kArrivalHover &&
      Steady(on_station && (arrival.lined_up || planned_in_gusts), route.now_s, 8.0) && arrival.lined_up) {
    phase_ = FlightPhase::kLanding;
    Enter(TestStage::kLand, route.now_s);
  }
  return {velocity.north_mps, velocity.east_mps, ClimbTowards(target_height, state.altitude_m, 1.8), arrival.yaw_deg_s};
}

VdtFlight::Command VdtFlight::Land(const State& state, const RouteLook& route, const Arrival& arrival) {
  LevelVelocity velocity = HoverVelocity(arrival.to_pad, 2.0);
  const double height = state.altitude_m;
  double sink = 0.0;
  if (veering_approach_) {
    // Allow for the time needed to arrest the measured sink as a gust fades.
    const double clearance = MaxOf(0.0, height + veering_approach_->flare_lookahead_s * MinOf(0.0, state.climb_mps));
    sink = ClampOf(veering_approach_->flare_gain_per_s * clearance, .18, 1.25);
    if (const auto& trim = veering_approach_->flare_trim) {
      kp2_->Controller().request.wind_tilt_deg =
          trim->max_tilt_deg * ClampOf(Quotient(route.seen.wind.ned_mps[2], trim->full_downflow_mps), 0.0, 1.0);
      velocity = FlareVelocity(velocity, kp2_->WindSetting().base_mps, height, trim->flare);
    }
  } else {
    sink = ClampOf(.55 * height, .20, 1.25);
  }
  return {velocity.north_mps, velocity.east_mps, arrival.distance_m < 1.0 ? -sink : 0.0, arrival.yaw_deg_s};
}

}  // namespace aerodt::solutions::aam::flight_simulation

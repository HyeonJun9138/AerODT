#include <algorithm>
#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_profile.hpp"
#include "flight_profile_rules.hpp"

// Velocity, climb and yaw rate for the planned profile, by the same inputs as the manual controller.

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::control::SmoothProgress;
using engine::runtime::FlightRegime;
using flight_simulation::ClimbTowards;
using flight_simulation::CourseTo;
using flight_simulation::FlightPhase;
using flight_simulation::HoverVelocity;
using flight_simulation::IntoWindDeg;
using flight_simulation::RouteWaypoint;
using flight_simulation::TurnLeg;
using flight_simulation::TurnTowards;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::Sum;
using foundation::records::RecordWriter;

namespace {

// Horizontal braking allowed while descending to the pad. It leaves a margin below the 0.65 m/s^2 command slew so that a rotor
// descent and a level intercept join smoothly.
constexpr double kPadDecelMps2 = .45;
constexpr double kPadSlewMps2 = .65;
constexpr double kRunupSlewMps2 = .7;
constexpr double kTiltTravelDeg = 90.0;

// The fastest turn about any axis.
[[nodiscard]] double FastestOf(const std::array<double, 3>& rates_deg_s) {
  return MaxOf(MaxOf(std::fabs(rates_deg_s[0]), std::fabs(rates_deg_s[1])), std::fabs(rates_deg_s[2]));
}

[[nodiscard]] double BearingErrorDeg(double wanted_deg, double present_deg) {
  return std::fabs(std::remainder(wanted_deg - present_deg, 360.0));
}

}  // namespace

struct ProfileFlight::Look {
  const Observation& seen;
  TestStage stage;
  double now_s;
  double speed_mps;  // over the ground
  Method arrival;
  double along_m;  // the track flown
  double clear_m;  // the lowest height the buildings allow a little ahead, where the height loop will have answered
};

struct ProfileFlight::Arrival {
  LevelOffset to_pad;
  double distance_m;
  double heading_error_deg;  // of the controller's reference, into the wind of the moment
  double yaw_deg_s;
  bool lined_up;  // with the wind where that matters
};

struct ProfileFlight::CruiseHeights {
  double height_m;
  double braking_m;
};

ProfileFlight::Command ProfileFlight::RouteCommand(const State& state) {
  const Command command = StageCommand(state);
  if (hover_tilt_trim_ != nullptr && !state.grounded) TrimInHeadwind(state);
  return command;
}

ProfileFlight::Command ProfileFlight::StageCommand(const State& state) {
  Look look{.seen = SeenIn(state),
            .stage = stage_,
            .now_s = state.time_s,
            .speed_mps = Hypot(state.north_mps, state.east_mps),
            .arrival = Arriving(stage_)
                           ? arrival_transition_
                           : kp2_->Controller().Transition().Selected(engine::control::TransitionDirection::kReverse),
            .along_m = 0.0,
            .clear_m = 0.0};
  height_ref_m_.reset();
  if (look.stage == TestStage::kDepartWait) {
    const bool quiet = state.grounded && look.speed_mps < .35 && FastestOf(look.seen.rates_deg_s) < 1.0;
    if (Steady(quiet, look.now_s, 6.0)) Enter(TestStage::kClimb, look.now_s);
    return {};
  }
  if (look.stage == TestStage::kClimb || look.stage == TestStage::kDepartHover) return Depart(state, look);
  look.along_m = TrackPosition(state);
  look.clear_m = MaxOf(heights_->SafeAt(look.along_m + kHeightLookaheadS * look.speed_mps), LocalFloor(state));
  switch (look.stage) {
    case TestStage::kRotorClimb:
    case TestStage::kConversion:
    case TestStage::kRouteCruise:
      return FlyLegs(state, look);
    case TestStage::kRecover:
      return Recover(state, look, ArrivalAt(state));
    case TestStage::kRotorDescent:
      return DescendOnRotors(state, look, ArrivalAt(state));
    case TestStage::kPadApproach:
    case TestStage::kArrivalHover:
      return ApproachPad(state, look, ArrivalAt(state));
    case TestStage::kLand:
      if (state.grounded) return {};
      return landing_correction_ != nullptr ? LandInGust(state, ArrivalAt(state)) : Land(state, ArrivalAt(state));
    default:
      return {};
  }
}

void ProfileFlight::TrimInHeadwind(const State& state) {
  const bool departing = stage_ == TestStage::kClimb || stage_ == TestStage::kDepartHover;
  if (!departing && stage_ != TestStage::kPadApproach && stage_ != TestStage::kArrivalHover && stage_ != TestStage::kLand) return;
  const ProfileHandling::HoverTiltTrim& trim = *hover_tilt_trim_;
  const double heading = Radians(state.heading_deg);
  const auto& air = SeenIn(state).wind.ned_mps;
  const double headwind = -(std::cos(heading) * air[0] + std::sin(heading) * air[1]);
  const double wind = SmoothProgress(Quotient(headwind - trim.start_mps, trim.full_mps - trim.start_mps));
  const double speed = Hypot(state.north_mps, state.east_mps);
  const double slow = SmoothProgress(1.0 - Quotient(speed, kp2_->Controller().Profile().hover_trim_groundspeed_mps));
  // During approach release trim in level flow to keep the pad centred.
  double tilt = landing_correction_->max_tilt_deg;
  if (!departing) tilt *= SmoothProgress(Quotient(air[2], trim.full_downflow_mps));
  double& wind_tilt = kp2_->Controller().request.wind_tilt_deg;
  wind_tilt = MaxOf(wind_tilt, tilt * wind * slow);
}

// ---- away ---------------------------------------------------------------------------------------------------------------

std::array<double, 2> ProfileFlight::DepartureWind(const State& state) {
  const auto& air = SeenIn(state).wind.ned_mps;
  const double filter_s = departure_correction_ != nullptr ? departure_correction_->wind_filter_s : 3.0;
  const double weight = -std::expm1(Quotient(-MaxOf(0.0, state.time_s - wind_sample_.time_s), filter_s));
  wind_sample_.north_mps += weight * (air[0] - wind_sample_.north_mps);
  wind_sample_.east_mps += weight * (air[1] - wind_sample_.east_mps);
  wind_sample_.time_s = state.time_s;
  return {wind_sample_.north_mps, wind_sample_.east_mps};
}

double ProfileFlight::HoverDepartureHeading(const State& state) {
  const double route_heading =
      CourseTo(mission_.waypoints, mission_index_, state, CruiseMps(), kp2_->WindSetting().base_mps).heading_deg;
  const auto [north, east] = DepartureWind(state);
  const double course = Radians(route_heading);
  const bool windy = Hypot(north, east) >= kp2_->Controller().Profile().landing_alignment_wind_mps;
  double crosswind = std::fabs(east * std::cos(course) - north * std::sin(course));
  // A plant that the air from behind the beam turns away from the wind (the new VDT delivery's) departs nose into the wind when
  // the route would put the wind further off the nose than its profile allows.
  const std::optional<double>& off_nose_limit = handling_.hover_wind_off_nose_limit_deg;
  if (!wind_departure_ && off_nose_limit && windy && BearingErrorDeg(IntoWindDeg(north, east), route_heading) > *off_nose_limit) {
    crosswind = MaxOf(crosswind, runup_mps_ + 1e-6);
  }
  if (!wind_departure_ && crosswind > runup_mps_) {
    wind_departure_ = true;
    stable_since_s_.reset();
    Event("upwind_departure", [&](RecordWriter& data) {
      data.Set("time_s", state.time_s);
      data.Set("crosswind_mps", crosswind);
      data.Set("runup_mps", runup_mps_);
    });
  }
  return wind_departure_ && windy ? IntoWindDeg(north, east) : route_heading;
}

ProfileFlight::Command ProfileFlight::Depart(const State& state, const Look& look) {
  const LevelVelocity hold = HoverVelocity({-state.north_m, -state.east_m},
                                           departure_correction_ != nullptr ? departure_correction_->position_speed_mps : 2.0);
  const double heading = HoverDepartureHeading(state);
  const bool at_height = std::fabs(state.altitude_m - start_height_m_) < .55 && std::fabs(state.climb_mps) < .3;
  if (look.stage == TestStage::kClimb && at_height) {
    phase_ = FlightPhase::kFlying;
    Enter(TestStage::kDepartHover, look.now_s);
  }
  if (look.stage == TestStage::kDepartHover) {
    const bool ready = at_height && look.speed_mps < .5 && BearingErrorDeg(heading, state.heading_deg) < 3.0;
    if (Steady(ready, look.now_s, plan_.hover_s)) {
      route_velocity_.Restart(look.now_s, {state.north_mps, state.east_mps});
      route_turn_.Restart(look.now_s);
      Enter(plan_.departure == "T4" ? TestStage::kRotorClimb : TestStage::kConversion, look.now_s);
    }
  }
  double yaw = 0.0;
  if (look.stage == TestStage::kDepartHover || state.altitude_m >= handling_.departure_turn_height_m.value_or(start_height_m_)) {
    const double reference = look.seen.control.report.heading_deg;
    if (wind_departure_ && departure_yaw_ != nullptr) {
      // A moving wind reference must be tracked throughout the same uninterrupted hover interval as in still air.
      yaw = TurnTowards(heading, reference, departure_yaw_->limit_deg_s, departure_yaw_->gain_per_s);
    } else {
      double rate = veering_approach_ != nullptr ? veering_approach_->departure_yaw_limit_deg_s : 5.0;
      if (departure_correction_ != nullptr) rate = departure_correction_->yaw_limit_deg_s.value_or(rate);
      yaw = TurnTowards(heading, reference, rate);
    }
  }
  height_ref_m_ = start_height_m_;
  return {hold.north_mps, hold.east_mps, ClimbTowards(start_height_m_, state.altitude_m, 2.1), yaw};
}

std::optional<ProfileFlight::Command> ProfileFlight::RunUp(const State& state, double heading_deg, double speed_mps,
                                                           double height_m, bool diagonal) {
  const Observation& seen = SeenIn(state);
  auto& law = kp2_->Controller();
  const RouteWaypoint& first = mission_.waypoints[mission_index_];
  const double to_north = first.north_m - state.north_m, to_east = first.east_m - state.east_m;
  const double angle = std::atan2(to_east, to_north);
  const double north = std::cos(angle), east = std::sin(angle);
  double target = runup_mps_;
  double yaw_rate = 2.0;
  bool ready = false;
  if (wind_departure_) {
    const auto [wind_north, wind_east] = DepartureWind(state);
    const double along = state.north_mps * north + state.east_mps * east;
    const double crosswind = std::fabs(wind_east * north - wind_north * east);
    target = Hypot(target, crosswind);
    // The air heading for this ground track is V_ground - V_wind. Lead it towards the cruise crab as forward speed builds and
    // the wing gains directional authority.
    const double air_heading = Degrees(std::atan2(along * east - wind_east, along * north - wind_north));
    heading_deg = air_heading + ClampOf(Quotient(along, target), 0.0, 1.0) * std::remainder(heading_deg - air_heading, 360.0);
    const bool aligned = BearingErrorDeg(heading_deg, state.heading_deg) < 3.0;
    const bool level = diagonal || (std::fabs(state.altitude_m - height_m) < .55 && std::fabs(state.climb_mps) < .3);
    ready = along >= .9 * target && aligned && level;
    const ProfileHandling::StrongWindDeparture* correction = departure_correction_;
    if (kp2_->WindSetting().profile == "steady" && crosswind > runup_mps_) {
      correction = gusts_.strong_wind_departure ? &*gusts_.strong_wind_departure : nullptr;
    }
    if (correction != nullptr && !diagonal && level) {
      // Facing a strong wind, the wing can have enough airflow before the ground track reaches the normal run-up speed.
      const auto& air = seen.wind.ned_mps;
      const double through_north = state.north_mps - air[0], through_east = state.east_mps - air[1];
      const double slip = std::remainder(Degrees(std::atan2(through_east, through_north)) - state.heading_deg, 360.0);
      const double handover = law.Pace().speeds.full_tilt_mps * correction->runup_airspeed_share;
      if (Hypot(through_north, through_east) >= handover &&
          MaxOf(std::fabs(slip), std::fabs(seen.roll_deg)) < correction->alignment_deg) {
        return std::nullopt;
      }
    }
    // If a gust delays handover, leave distance to stop on the first leg.
    target = MinOf(target, std::sqrt(2 * .7 * Hypot(to_north, to_east)));
    yaw_rate = 5.0;
  } else {
    const bool guided = law.Transition().Selected(engine::control::TransitionDirection::kForward) != Method::kAuto;
    ready = guided || speed_mps >= .9 * target;
  }
  const LevelVelocity run = route_velocity_.Towards({target * north, target * east}, state.time_s, kRunupSlewMps2);
  if (ready && (!diagonal || (speed_mps >= .9 * runup_mps_ && state.altitude_m >= height_m - .8))) return std::nullopt;
  height_ref_m_ = diagonal ? RampedHeight(height_m, state, 2.1) : height_m;
  return Command{run.north_mps, run.east_mps, ClimbTowards(height_m, state.altitude_m, diagonal ? 2.1 : 1.2),
                 TurnTowards(heading_deg, seen.control.report.heading_deg, yaw_rate)};
}

// ---- along the legs -----------------------------------------------------------------------------------------------------

ProfileFlight::LegGuidance ProfileFlight::ProfileLeg(const State& state) const {
  const auto& tracked = kp2_->Controller().memory.track_wind_mps;
  if (turn_course_ && stage_ == TestStage::kRouteCruise && departure_correction_ != nullptr &&
      departure_correction_->track_filtered_wind && tracked) {
    return TurnLeg(mission_.waypoints, mission_index_, state, SeenIn(state).aero.airspeed_mps, CruiseMps(),
                   {(*tracked)[0], (*tracked)[1], 0.0});
  }
  return Leg(state);
}

ProfileFlight::Command ProfileFlight::FlyLegs(const State& state, const Look& look) {
  auto& guidance = kp2_->Controller().Transition().guidance;
  LegGuidance leg = ProfileLeg(state);
  const std::size_t last = mission_.waypoints.size() - 1;
  const bool capture = look.stage == TestStage::kRouteCruise && !leg.passed &&
                       CapturesFinal(state, look.speed_mps, leg.distance_m, look.arrival);
  if (mission_index_ < last && (leg.passed || capture)) {
    ++mission_index_;
    Event("waypoint", [&](RecordWriter& data) {
      data.Set("index", mission_index_);
      data.Set("distance_m", leg.distance_m);
      data.Set("time_s", look.now_s);
      if (capture) data.Set("capture", "final_tangent");
    });
    leg = ProfileLeg(state);
  }
  const auto& departure = plan_.departure_levels;
  if (stage_ != TestStage::kRouteCruise && !cruise_requested_) {
    const bool diagonal = stage_ == TestStage::kRotorClimb;
    const double entry = MaxOf(MaxOf(start_height_m_, diagonal ? departure->rotor_end_m : start_height_m_), look.clear_m);
    if (plan_.departure != "T5" || wind_departure_) {
      if (const auto command = RunUp(state, leg.heading_deg, look.speed_mps, entry, diagonal)) return *command;
    }
    if (diagonal) Enter(TestStage::kConversion, look.now_s);
    kp2_->SetCruise(true);
    cruise_requested_ = true;
    if (departure && departure->rotor_end_m != departure->wing_entry_m) {
      // A rapid small-aircraft conversion needs enough nacelle travel time to fly the height excursion.
      guidance.forward_rate_limit_deg_s = kTiltTravelDeg * 1.6 / std::fabs(departure->wing_entry_m - departure->rotor_end_m);
    }
  }
  const bool on_wing = look.seen.regime == FlightRegime::kCruise && look.seen.aero.airspeed_mps > .92 * CruiseMps();
  if (stage_ == TestStage::kConversion && on_wing) {
    guidance.forward_rate_limit_deg_s.reset();
    height_ramp_.reset();
    Enter(TestStage::kRouteCruise, look.now_s);
  }
  double height = 0.0, climb_limit = 0.0;
  if (stage_ == TestStage::kConversion) {
    height = ConversionHeight(state, look);
    climb_limit = departure ? 3.0 : 2.0;
    height_ref_m_ = height;
  } else {
    const CruiseHeights cruise = HeightsOnWing(look, leg.distance_m);
    if (mission_index_ == last && leg.distance_m <= cruise.braking_m) {
      BeginRecovery(state, look, cruise.height_m);
      return {};
    }
    height = cruise.height_m;
    climb_limit = height >= state.altitude_m ? wing_climb_mps_ : wing_descent_mps_;
    // What is recorded as asked for on the wing is the climb or descent itself, at the rate allowed, so the record's height
    // error is the tracking error and not the distance still to go.
    height_ref_m_ = RampedHeight(height, state, climb_limit);
  }
  const double bearing = Radians(state.heading_deg);
  return {leg.speed_offset_mps * std::cos(bearing), leg.speed_offset_mps * std::sin(bearing),
          ClimbTowards(height, state.altitude_m, climb_limit), RouteTurn(state, leg)};
}

// By the nacelles' own progress: 90 degrees from horizontal on the rotors, 0 on the wing.
double ProfileFlight::ConversionHeight(const State& state, const Look& look) {
  const double progress = 1 - look.seen.front_tilt_deg / kTiltTravelDeg;
  const auto& departure = plan_.departure_levels;
  const double planned =
      departure ? TiltReferenceM(departure->rotor_end_m, departure->wing_entry_m, progress, state.time_s)
                : ConversionHeightM(plan_.height_shape, start_height_m_, plan_.height_change_m, progress);
  return MaxOf(planned, look.clear_m);
}

// The height on the wing: at cruise, and level at the arrival height by the braking point.
ProfileFlight::CruiseHeights ProfileFlight::HeightsOnWing(const Look& look, double distance_m) {
  const double speed = look.speed_mps;
  const auto& returning = plan_.arrival_levels;
  const std::span<const double> lengths = leg_lengths_m_;
  double remaining = distance_m + Sum(lengths.subspan(std::min(mission_index_ + 1, lengths.size())));
  // Slow on the wing to the approach speed before the last bend, and keep to it from there. A calibration measures the full
  // entry speed with the normal braking guidance disconnected.
  const double approach = ApproachInGust();
  const double final = lengths.size() > 1 ? lengths.back() + lengths[lengths.size() - 2] : 0.0;
  const double slow_from = final + MaxOf(0.0, speed * speed - Power(approach, 2)) / (2 * kApproachDecelMps2) + 5 * speed;
  if (approach < speed && !approaching_) approaching_ = remaining <= slow_from;
  auto& request = kp2_->Controller().request;
  request.route_speed_limit_mps = approaching_ ? std::optional(approach) : std::nullopt;
  const double braking = BrakingDistance(speed, look.arrival) + rotor_approach_m_;
  // Level before the slowing begins: coming down while slowing turns height back into speed (a late descent reached the last
  // bend at 65 m/s).
  double level_from = MaxOf(braking + kLevelBeforeBrakingS * speed, approaching_ || approach < speed ? slow_from : 0.0);
  if (returning) {
    // A changing speed or a new waypoint must not undo a wing-borne climb/descent already flown. Use the route station and the
    // same approach reserve as the drawn profile.
    remaining = MaxOf(0.0, heights_->LengthM() - look.along_m);
    level_from = MaxOf(approach_level_from_m_, braking + kLevelBeforeBrakingS * approach);
  }
  // The arrival height is kept over the reconversion's whole stretch, so it is at least what the buildings between the braking
  // point and the pad need.
  const double braking_point = look.along_m + MaxOf(0.0, remaining - braking);
  const double level = MaxOf(returning ? returning->wing_entry_m : plan_.arrival_altitude_m,
                             heights_->RemainingAt(braking_point) + downflow_margin_m_);
  double height = 0.0;
  if (returning) {
    height = WingApproachHeight(level, remaining - level_from);
  } else {
    // A descending approach keeps its own shallow slope over its last metres, down to the pad.
    height = level + kDescentSlope * MaxOf(0.0, remaining - level_from);
    if (look.arrival == Method::kPath) height += PathOffset(remaining);
  }
  // Over the buildings first: above the cruise height too where a tower needs it.
  const bool descending = height < plan_.cruise_altitude_m;
  height = MaxOf(returning ? height : MinOf(plan_.cruise_altitude_m, height), look.clear_m);
  // Once coming down, not below anything still ahead before the braking point: a tower near the end would otherwise be dived
  // under and climbed back over.
  if (descending) height = MaxOf(height, heights_->HighestBetween(look.along_m, braking_point));
  return {height, braking};
}

void ProfileFlight::BeginRecovery(const State& state, const Look& look, double height_m) {
  auto& law = kp2_->Controller();
  const auto& returning = plan_.arrival_levels;
  arrival_transition_ = look.arrival;
  arrival_hover_height_m_.reset();
  arrival_height_m_.reset();
  if (returning) {
    // Hold the actual entry height over the obstacle that raised the approach.
    if (returning->rotor_end_m == returning->wing_entry_m) {
      arrival_height_m_ = MaxOf(MaxOf(returning->wing_entry_m, state.altitude_m), heights_->RemainingAt(look.along_m));
    }
  } else if (look.arrival == Method::kAuto) {
    // A strong headwind can put the braking point just past a tall building. Hold the entry height until the nacelles are
    // upright. The pad approach owns the remaining descent.
    arrival_height_m_ = MaxOf(plan_.arrival_altitude_m, state.altitude_m);
    height_ramp_.reset();
  } else if (look.arrival != Method::kPath) {
    const double climb_m = look.arrival == Method::kClimb ? law.Transition().Tuning().climb_height_m : 0.0;
    arrival_height_m_ = MinOf(ceiling_m_, state.altitude_m + climb_m);
  }
  if (look.arrival == Method::kPath) law.Transition().guidance.route_height_m = height_m;
  brake_ref_mps_.reset();
  recover_floor_m_.reset();
  tilt_sample_.reset();
  law.request.route_speed_limit_mps.reset();
  RequestHover();
  Enter(TestStage::kRecover, look.now_s);
}

// ---- to the pad ---------------------------------------------------------------------------------------------------------

ProfileFlight::Arrival ProfileFlight::ArrivalAt(const State& state) const {
  const Observation& seen = SeenIn(state);
  const LevelOffset to_pad = ToPad(state);
  const auto& mean = kp2_->WindSetting().base_mps;
  const bool align = Hypot(mean[0], mean[1]) >= kp2_->Controller().Profile().landing_alignment_wind_mps;
  const auto& wind = veering_approach_ != nullptr ? seen.wind.ned_mps : mean;
  const double heading = std::atan2(-wind[1], -wind[0]) * 180 / kPi;
  const double reference = seen.control.report.heading_deg;
  double yaw = 0.0;
  if (veering_approach_ != nullptr) {
    yaw = TurnTowards(heading, reference, veering_approach_->yaw_limit_deg_s, veering_approach_->heading_gain_per_s);
  } else if (align) {
    yaw = TurnTowards(heading, reference, 6.0);
  }
  return {.to_pad = to_pad,
          .distance_m = to_pad.DistanceM(),
          .heading_error_deg = std::remainder(heading - reference, 360.0),
          .yaw_deg_s = yaw,
          .lined_up = !align || BearingErrorDeg(heading, state.heading_deg) < 12.0};
}

ProfileFlight::Command ProfileFlight::Recover(const State& state, const Look& look, const Arrival& arrival) {
  const Observation& seen = look.seen;
  const auto& returning = plan_.arrival_levels;
  auto& guidance = kp2_->Controller().Transition().guidance;
  const bool planned = look.arrival != Method::kAuto;
  double height = arrival_height_m_.value_or(plan_.arrival_altitude_m);
  if (returning) {
    const double tilted =
        TiltReferenceM(returning->wing_entry_m, returning->rotor_end_m, seen.front_tilt_deg / kTiltTravelDeg, look.now_s);
    height = arrival_height_m_.value_or(tilted);
  }
  const bool on_rotors_from_here = rotor_approach_m_ != 0.0;
  bool level = seen.front_tilt_deg > 89 && look.speed_mps < (on_rotors_from_here ? runup_mps_ : .38) &&
               std::fabs(state.climb_mps) < .35;
  if (returning) {
    const double kept = MaxOf(MaxOf(height, recover_floor_m_.value_or(0.0)), LocalFloor(state));
    level = level && std::fabs(state.altitude_m - kept) < 1.0;
  }
  if (planned) level = level && std::fabs(seen.roll_deg) < 8.0 && std::fabs(seen.rates_deg_s[2]) < 8.0;
  if (Steady(level && std::fabs(seen.rates_deg_s[1]) < 2.0, look.now_s, 1.5)) {
    if (on_rotors_from_here) {
      // Use the distance actually left after braking; wind and the final bend change it.
      rotor_descent_gradient_ = (state.altitude_m - plan_.arrival_altitude_m) / MaxOf(1.0, arrival.distance_m);
      route_velocity_.Restart(look.now_s, {state.north_mps, state.east_mps});
    } else {
      route_velocity_.Restart(look.now_s, {});
    }
    Enter(on_rotors_from_here ? TestStage::kRotorDescent : TestStage::kPadApproach, look.now_s);
  }
  // Never lower than the buildings between the braking point and the pad need (the deck itself excepted), held from where
  // braking began: coming down while braking turns height into speed, and the stop runs long.
  if (!recover_floor_m_) recover_floor_m_ = heights_->RemainingAt(look.along_m);
  if (look.arrival == Method::kPath && !returning) {
    height = MinOf(plan_.cruise_altitude_m, MaxOf(height, *recover_floor_m_) + PathOffset(arrival.distance_m));
  }
  height = MaxOf(height, MaxOf(*recover_floor_m_, LocalFloor(state)) + downflow_margin_m_);
  if (planned) guidance.route_height_m = height;
  // Fade in wind alignment as braking finishes.
  double alignment = ClampOf((9.0 - look.speed_mps) / 4.0, 0.0, 1.0);
  if (planned) alignment = MinOf(alignment, ClampOf((seen.front_tilt_deg - 76.0) / 12.0, 0.0, 1.0));
  height_ref_m_ = height;
  // Stop short in gusts. The rotor-borne approach closes the reserved distance to the actual pad.
  const double reserve = rotor_approach_m_ + kLevelBeforeBrakingS * approach_gust_mps_;
  const LevelOffset stop{arrival.to_pad.north_m - reserve * final_north_, arrival.to_pad.east_m - reserve * final_east_};
  const LevelVelocity braking = BrakingVelocity(state, stop, look.arrival);
  return {braking.north_mps, braking.east_mps, ClimbTowards(height, state.altitude_m, returning ? 3.0 : 1.4),
          arrival.yaw_deg_s * SmoothProgress(alignment)};
}

ProfileFlight::Command ProfileFlight::DescendOnRotors(const State& state, const Look& look, const Arrival& arrival) {
  const double distance = arrival.distance_m;
  const double floor = PadFloor(state);
  const double slope = rotor_descent_gradient_;
  const double height = MaxOf(floor, MinOf(plan_.arrival_levels->rotor_end_m, plan_.arrival_altitude_m + slope * distance));
  // Slow the approach if the aircraft is still above its descent path.
  double limit = ClampOf(1.5 / MaxOf(kRotorDescentSlope, slope) - .15 * MaxOf(0.0, state.altitude_m - height), .5, 5.0);
  limit = MinOf(limit, std::sqrt(2 * kPadDecelMps2 * distance));
  const LevelVelocity wanted = state.altitude_m >= floor - 3.0 ? HoverVelocity(arrival.to_pad, limit) : LevelVelocity{};
  const LevelVelocity velocity = route_velocity_.Towards(wanted, look.now_s, kPadSlewMps2);
  if (distance < 3.0 && std::fabs(state.altitude_m - plan_.arrival_altitude_m) < 3.0) {
    Enter(TestStage::kPadApproach, look.now_s);
  }
  height_ref_m_ = height;
  return {velocity.north_mps, velocity.east_mps, ClimbTowards(height, state.altitude_m, 1.8), arrival.yaw_deg_s};
}

ProfileFlight::Command ProfileFlight::ApproachPad(const State& state, const Look& look, const Arrival& arrival) {
  const Observation& seen = look.seen;
  const double distance = arrival.distance_m, speed = look.speed_mps, altitude = state.altitude_m;
  const bool veering = veering_approach_ != nullptr;
  const bool planned = look.arrival != Method::kAuto;
  const bool planned_in_gusts = planned && veering;
  double hold_height = arrival_hover_height_m_.value_or(0.0);
  if (hold_height == 0.0) hold_height = plan_.arrival_altitude_m;
  const ProfileHandling::LandingReserve* const reserve =
      turbulence_flare_ != nullptr && gusts_.landing_reserve ? &*gusts_.landing_reserve : nullptr;
  const bool limited = reserve != nullptr && seen.discharge_limit_w && *seen.discharge_limit_w < reserve->min_power_w;
  if ((planned_in_gusts || limited) && look.stage == TestStage::kArrivalHover && distance < .85 && speed < .35 &&
      state.climb_mps < -.20 && altitude < hold_height - .35) {
    hold_height = MaxOf(2.0, altitude + .25 * state.climb_mps);
    arrival_hover_height_m_ = hold_height;
  }
  // On the rotors to the pad over whatever stands between (decks excepted): climb first if below it.
  const double floor = PadFloor(state);
  const double limit = MinOf(7.0, std::sqrt(2 * kPadDecelMps2 * distance));
  const LevelVelocity wanted = altitude < floor - 3.0 ? LevelVelocity{} : HoverVelocity(arrival.to_pad, limit);
  const LevelVelocity velocity = route_velocity_.Towards(wanted, look.now_s, kPadSlewMps2);
  // Intercept the pad at height and descend into the arrival hover.
  double target = arrival.lined_up || veering ? MinOf(plan_.cruise_altitude_m, hold_height + .12 * distance) : altitude;
  if (planned_in_gusts && target < altitude) {
    const bool quiet = std::fabs(seen.roll_deg) < 10.0 && FastestOf(seen.rates_deg_s) < 14.0;
    if (!(arrival.lined_up && quiet)) target = altitude;
  }
  target = MaxOf(target, floor);
  const double height_window = planned_in_gusts ? .65 : .45, climb_window = planned_in_gusts ? .4 : .25;
  const bool on_station = distance < .85 && speed < .35 && std::fabs(altitude - hold_height) < height_window &&
                          std::fabs(state.climb_mps) < climb_window;
  if (look.stage == TestStage::kPadApproach && arrival.lined_up && on_station) {
    arrival_hover_height_m_ = hold_height;
    Enter(TestStage::kArrivalHover, look.now_s);
  }
  if (look.stage == TestStage::kArrivalHover) {
    // Keep at least eight seconds over the pad. With little lift reserve, don't spend it climbing back into the same gust after
    // a sink.
    const bool settled =
        Steady(on_station && (arrival.lined_up || planned_in_gusts), look.now_s, limited ? reserve->settle_s : 8.0);
    if (settled && arrival.lined_up && look.now_s - stage_start_s_ >= 8.0) {
      if (limited) {
        metrics_.SetRouteFigure("landing_reserve_w", *seen.discharge_limit_w);
        metrics_.SetRouteFigure("landing_settled_s", look.now_s - *stable_since_s_);
      }
      phase_ = FlightPhase::kLanding;
      Enter(TestStage::kLand, look.now_s);
    }
  }
  height_ref_m_ = target;
  const ProfileHandling::HoverTiltTrim* const trim = hover_tilt_trim_;
  if (look.stage == TestStage::kPadApproach && !plan_.arrival_levels && !planned) {
    // As on the wing, record the rate-limited reference along the descent. The velocity loop takes the final height directly:
    // feeding it the ramp a second time delays gust recovery.
    height_ref_m_ = MaxOf(floor, RampedHeight(target, state, trim != nullptr ? trim->approach_descent_mps : 1.8));
  }
  double climb = ClimbTowards(target, altitude, 1.8);
  if (trim != nullptr && stage_ == TestStage::kPadApproach) {
    climb = ClampOf(trim->approach_height_gain_per_s * (target - altitude), -trim->approach_descent_mps, 2.0);
  }
  return {velocity.north_mps, velocity.east_mps, climb, arrival.yaw_deg_s};
}

ProfileFlight::Command ProfileFlight::Land(const State& state, const Arrival& arrival) {
  const LevelVelocity velocity = HoverVelocity(arrival.to_pad, 2.0);
  const double height = state.altitude_m;
  double sink = 0.0;
  if (veering_approach_ != nullptr) {
    const double clearance = MaxOf(0.0, height + veering_approach_->flare_lookahead_s * MinOf(0.0, state.climb_mps));
    sink = ClampOf(veering_approach_->flare_gain_per_s * clearance, .18, 1.25);
  } else {
    sink = ClampOf(.55 * height, .20, 1.25);
  }
  height_ref_m_ = 0.0;
  return {velocity.north_mps, velocity.east_mps, arrival.distance_m < 1.0 ? -sink : 0.0, arrival.yaw_deg_s};
}

ProfileFlight::Command ProfileFlight::LandInGust(const State& state, const Arrival& arrival) {
  const ProfileHandling::StrongWindLanding& limits = *landing_correction_;
  const double height = state.altitude_m;
  const auto& air = SeenIn(state).wind.ned_mps;
  const auto& base = kp2_->WindSetting().base_mps;
  const double wind = Hypot(air[0], air[1]), mean = Hypot(base[0], base[1]);
  const double gust = ClampOf(2.0 * (Quotient(wind, mean) - 1.0), 0.0, 1.0);
  const double downflow = ClampOf(Quotient(air[2], limits.full_downflow_mps), 0.0, 1.0);
  kp2_->Controller().request.wind_tilt_deg = limits.max_tilt_deg * gust * downflow;
  const double distance = arrival.distance_m;
  const double gain = MinOf(limits.position_gain_per_s, limits.position_speed_mps / MaxOf(.1, distance));
  // Gradually move the aim point slightly upwind during the flare. Preserve the original pad centre for the descent, touchdown
  // and parking gates.
  const double floor = limits.min_recovery_height_m;
  double offset = limits.upwind_mps * ClampOf((2.0 * floor - height) / (floor + 1.0), 0.0, 1.0);
  offset *= ClampOf(wind / mean, 0.0, 1.0) / MaxOf(.1, wind);
  const double north = arrival.to_pad.north_m * gain - offset * air[0];
  const double east = arrival.to_pad.east_m * gain - offset * air[1];
  const double error = BearingErrorDeg(IntoWindDeg(air[0], air[1]), state.heading_deg);
  const double yaw_limit = veering_approach_->yaw_limit_deg_s;
  const double yaw = ClampOf(limits.heading_gain_per_s * arrival.heading_error_deg, -yaw_limit, yaw_limit);
  const double drift = Hypot(state.north_mps, state.east_mps);
  const double clearance = height + veering_approach_->flare_lookahead_s * MinOf(0.0, state.climb_mps);
  double climb = -ClampOf(limits.flare_gain_per_s * clearance, limits.min_sink_mps, limits.max_sink_mps);
  height_ref_m_ = 0.0;
  if (distance >= 1.0 || gust > .1 || error > limits.alignment_deg || drift > limits.drift_mps) {
    height_ref_m_ = MaxOf(floor, height);
    climb = ClampOf(.65 * (floor - height), 0.0, 1.0);
  }
  return {north, east, climb, yaw};
}

}  // namespace aerodt::solutions::aam::aircraft_analysis

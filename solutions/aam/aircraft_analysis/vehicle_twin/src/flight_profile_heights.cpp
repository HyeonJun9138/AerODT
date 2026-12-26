#include <algorithm>
#include <cmath>
#include <span>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_profile.hpp"
#include "flight_profile_rules.hpp"

// The heights a flight by plan keeps over the buildings, how it brakes to the pad by the measured stops, and the track the
// screen draws.

namespace aerodt::solutions::aam::aircraft_analysis {

using flight_simulation::RouteWaypoint;
using foundation::numeric::ClampOf;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;

namespace {

constexpr double kStandardGravity = 9.80665;
// Below this share of its full-tilt speed the aircraft is guided onto the pad by distance (half was too late for the small
// aircraft's attitude-holding return, which barely slows while its nacelles stay forward).
constexpr double kLateGuidanceShare = 0.65;
// The last part of braking asks for this share of the measured deceleration: tracked at the full figure it lagged and ran 15 m
// past the pad.
constexpr double kLateStopShare = 0.8;
// Within this distance of the pad the last of the braking closes on it in proportion (a pad overflown at a few metres a second
// was turned back to at the same speed, and the aircraft circled it in a following wind).
constexpr double kLateCaptureGain = 0.45;
const double kFinalAlignment = std::cos(Radians(6.0));
constexpr double kLocalFloorHoldS = .2;
constexpr double kRampMemoryS = .2;  // a longer gap between two commands counts as this much
constexpr double kTiltRateLagS = 1.5;
constexpr double kHeightLoopLeadS = 3.0;
constexpr int kAirspeedBisections = 18;

// The conversion's length in seconds at a normal pace, as measured (ConversionPace), for drawing where the wing takes over.
[[nodiscard]] double ConversionS(std::string_view model) {
  if (model == "kp2a_v04") return 45.0;
  return model == "kp2c_v21" ? 19.0 : 30.0;
}

}  // namespace

// ---- the heights --------------------------------------------------------------------------------------------------------

double ProfileFlight::WingApproachHeight(double entry_m, double distance_to_level_m) const {
  const double cruise = plan_.cruise_altitude_m;
  const double distance = MaxOf(0.0, distance_to_level_m);
  if (entry_m > cruise) return MaxOf(cruise, entry_m - ClimbSlope(CruiseMps()) * distance);
  return MinOf(cruise, entry_m + kDescentSlope * distance);
}

double ProfileFlight::TiltReferenceM(double start_m, double end_m, double fraction, double now_s) {
  TiltSample sample = tilt_sample_.value_or(TiltSample{.time_s = now_s});
  const double dt = now_s - sample.time_s;
  const double progress = MaxOf(fraction, sample.progress);
  if (dt > 0.0) {
    sample.rate_per_s += -std::expm1(-dt / kTiltRateLagS) * ((progress - sample.progress) / dt - sample.rate_per_s);
  }
  sample.reference = MaxOf(sample.reference, MinOf(1.0, progress + kHeightLoopLeadS * sample.rate_per_s));
  sample.time_s = now_s;
  sample.progress = progress;
  tilt_sample_ = sample;
  return TiltHeight(start_m, end_m, sample.reference);
}

double ProfileFlight::RampedHeight(double target_m, const State& state, double rate_mps) {
  HeightRamp ramp = height_ramp_.value_or(HeightRamp{state.time_s, state.altitude_m});
  const double step = rate_mps * MaxOf(0.0, MinOf(kRampMemoryS, state.time_s - ramp.time_s));
  ramp.height_m += ClampOf(target_m - ramp.height_m, -step, step);
  ramp.time_s = state.time_s;
  height_ramp_ = ramp;
  return ramp.height_m;
}

double ProfileFlight::TrackPosition(const State& state) {
  along_m_ = heights_->Project({state.north_m, state.east_m}, along_m_);
  return *along_m_;
}

double ProfileFlight::LocalFloor(const State& state) {
  if (state.time_s < local_floor_.until_s) return local_floor_.floor_m;
  // Returning the nacelles upright does not stop the aircraft. Retain the wing corridor until it is back below the rotor run-up
  // speed.
  const bool slow = Arriving(stage_) &&
                    (stage_ != TestStage::kRecover || Hypot(state.north_mps, state.east_mps) <= runup_mps_);
  const double side = slow ? kHoverSideM : kWingSideM;
  const GroundPoint ahead{state.north_m + kHeightLookaheadS * state.north_mps,
                          state.east_m + kHeightLookaheadS * state.east_mps};
  const double floor =
      HoverFloor(*buildings_, {state.north_m, state.east_m}, ahead, side, kPlannedClearanceM, .5 * side);
  local_floor_ = {state.time_s + kLocalFloorHoldS, floor};
  return floor;
}

double ProfileFlight::PadFloor(const State& state) {
  const std::array<std::int64_t, 2> place{RoundToInteger(state.north_m / 2), RoundToInteger(state.east_m / 2)};
  if (!pad_floor_ || pad_floor_->first != place) {
    const RouteWaypoint& pad = mission_.waypoints.back();
    pad_floor_ = {place, HoverFloor(*buildings_, {state.north_m, state.east_m}, {pad.north_m, pad.east_m}, kHoverSideM,
                                    kPlannedClearanceM)};
  }
  const double floor = pad_floor_->second;
  return floor != 0.0 ? floor + downflow_margin_m_ : floor;
}

double ProfileFlight::PathOffset(double remaining_m) const {
  const auto& tuning = kp2_->Controller().Transition().Tuning();
  return MinOf(tuning.path_height_m, MaxOf(0.0, remaining_m) * tuning.path_slope);
}

// ---- the braking --------------------------------------------------------------------------------------------------------

const std::optional<StoppingTable>& ProfileFlight::Stopping(Method method) {
  const auto known = stop_tables_.find(method);
  if (known != stop_tables_.end()) return known->second;
  std::optional<StoppingTable> table;
  if (stopping_) {
    const auto& setup = kp2_->Setup();
    table = stopping_->TableOf(setup.identifier, std::string(NameOf(method)), std::string(NameOf(setup.powertrain)));
  }
  return stop_tables_.emplace(method, std::move(table)).first->second;
}

double ProfileFlight::TailwindMps() const {
  const std::vector<RouteWaypoint>& points = mission_.waypoints;
  const double from_north = points.size() > 1 ? points[points.size() - 2].north_m : 0.0;
  const double from_east = points.size() > 1 ? points[points.size() - 2].east_m : 0.0;
  const double north = points.back().north_m - from_north, east = points.back().east_m - from_east;
  double length = Hypot(north, east);
  if (length == 0.0) length = 1.0;
  const auto& wind = kp2_->WindSetting().base_mps;
  return (wind[0] * north + wind[1] * east) / length;
}

double ProfileFlight::FinalAirspeed(Method method) {
  const double usable = leg_lengths_m_.back() - rotor_approach_m_;
  const double tailwind = TailwindMps();
  const auto stops = [&](double airspeed) { return BrakingDistance(MaxOf(0.0, airspeed + tailwind), method) <= usable; };
  double high = nominal_approach_mps_;
  if (stops(high)) return high;
  const auto& speeds = kp2_->Controller().Pace().speeds;
  double low = MinOf(high, MaxOf(speeds.start_mps, .8 * speeds.full_tilt_mps));
  for (int i = 0; i < kAirspeedBisections; ++i) {
    const double airspeed = (low + high) / 2;
    (stops(airspeed) ? low : high) = airspeed;
  }
  return low;
}

double ProfileFlight::ApproachInGust() const {
  const double target = brake_from_m_ ? nominal_approach_mps_ : approach_speed_mps_;
  // Wind can veer across the track. Subtracting the entire vector change from airspeed drove a 22 m/s cruise down to 5 m/s
  // before the turn.
  const double low = MinOf(target, kp2_->Controller().Pace().speeds.full_tilt_mps);
  return MaxOf(low, target - approach_gust_mps_);
}

bool ProfileFlight::CapturesFinal(const State& state, double speed_mps, double to_exit_m, Method method) {
  const std::vector<RouteWaypoint>& points = mission_.waypoints;
  if (points.size() < 2 || mission_index_ != points.size() - 2 || !points[mission_index_].arc || brake_from_m_ ||
      speed_mps <= 0.0 || to_exit_m > speed_mps * kEntryS || TailwindMps() <= 0.0) {
    return false;
  }
  // At higher ground speed waiting for the exact exit section can use up the whole entry margin. A beam crossing must not count
  // as alignment.
  const LevelOffset to_pad = ToPad(state);
  const double along = state.north_mps * final_north_ + state.east_mps * final_east_;
  return along >= kFinalAlignment * speed_mps &&
         std::fabs(to_pad.north_m * final_east_ - to_pad.east_m * final_north_) < kWingSideM &&
         to_pad.DistanceM() <= BrakingDistance(speed_mps, method) + rotor_approach_m_;
}

double ProfileFlight::BrakingDistance(double speed_mps, Method method) {
  if (brake_from_m_) return *brake_from_m_;
  // Each table was flown with the package's hinge rate. Reserve the extra sweep time at entry speed when a plan or controller
  // slows that rate. A faster hinge alone does not guarantee more aerodynamic deceleration.
  const auto& law = kp2_->Controller();
  double sweep_delay = MaxOf(0.0, Quotient(90.0, law.Tuning().gains.tilt_rate_deg_s) -
                                      Quotient(90.0, law.Profile().gains.tilt_rate_deg_s));
  if (method == Method::kShortStop) sweep_delay /= law.Profile().short_stop_tilt_factor;
  const std::optional<StoppingTable>& table = Stopping(method);
  if (!table) {
    const auto& tuning = law.Transition().Tuning();
    const double deceleration = MinOf(handling_.max_deceleration_mps2, BrakingMps2() * handling_.braking_scale);
    double distance = MaxOf(75.0, Quotient(speed_mps * speed_mps, 2.0 * deceleration) + 2.0 * speed_mps);
    // Time in the intermediate hold still uses up approach distance.
    if (method == Method::kStaged) distance += speed_mps * tuning.staged_fraction * tuning.staged_dwell_s;
    return distance + speed_mps * sweep_delay;
  }
  const double tailwind = TailwindMps();
  const auto stop_from = [&](double airspeed) {
    return (GroundStop(*table, airspeed, tailwind) + kEntryS * speed_mps) / kStopShare + kStopShortM;
  };
  double distance = stop_from(speed_mps);
  if (method == Method::kPath && !plan_.arrival_levels) {
    // Only the scheduled height loss is available as extra kinetic energy.
    distance = stop_from(std::sqrt(speed_mps * speed_mps + 2 * kStandardGravity * PathOffset(distance)));
  }
  // The stop table was measured in steady air. Leave room for an observed gust to persist through the levelling interval, then
  // close the remaining distance on the rotors. Above the lateral speed available on the rotors allow for the drift during
  // entry, discounting wind already covered by the gust reserve.
  const double drift = MaxOf(0.0, final_crosswind_mps_ - runup_mps_ - approach_gust_mps_);
  if (drift > 0.0) {
    // When the crosswind alone exceeds the late guidance threshold, a small closing speed can conceal a wing still carrying
    // lift. Blend from the rotor run-up limit to the projected wing stop.
    const double handover = kLateGuidanceShare * law.Pace().speeds.full_tilt_mps;
    const double wing = engine::control::SmoothProgress(drift / MaxOf(.1, handover - runup_mps_));
    distance += wing * CrosswindReserve(*table, speed_mps, tailwind, final_crosswind_mps_) / kStopShare;
  }
  return distance + speed_mps * sweep_delay + kLevelBeforeBrakingS * approach_gust_mps_ + kEntryS * drift;
}

ProfileFlight::LevelVelocity ProfileFlight::BrakingVelocity(const State& state, const LevelOffset& stop, Method method) {
  const auto& law = kp2_->Controller();
  const auto& transition = law.Transition();
  const std::optional<StoppingTable>& table = Stopping(method);
  const bool holding = transition.Method() == Method::kStaged && transition.Intermediate();
  const double distance = stop.DistanceM();
  if (brake_from_m_ || !table || holding || distance <= kStopShortM) return {};
  const double toward = (state.north_mps * stop.north_m + state.east_mps * stop.east_m) / distance;
  if (!brake_ref_mps_) {
    const Observation& seen = SeenIn(state);
    const double full = law.Pace().speeds.full_tilt_mps;
    // A crosswind can hide wing-borne airspeed behind a small ground closure. Wait for sustained deceleration or nearly upright
    // rotors.
    const bool wing_borne = seen.front_tilt_deg < 60.0 && seen.aero.airspeed_mps > full + approach_gust_mps_;
    if (wing_borne || toward > kLateGuidanceShare * full) return {};
    brake_ref_mps_ = MaxOf(0.0, toward);
  }
  // A gentler stop than the measured one: following it exactly lags it by the speed error the brake needs. On the rotors the
  // controller holds ground speed, so the wind is no help or hindrance here.
  double budget = distance - kStopShortM;
  // The rapid sweep is already over. Do not credit its extra deceleration to the low-speed, upright-rotor part of the stop.
  if (method == Method::kShortStop) budget /= MaxOf(1.0, law.Profile().short_stop_tilt_factor);
  if (method == Method::kPath && !plan_.arrival_levels) {
    // A descending terminal segment spends part of the response time arresting sink. Look ahead by the closing distance over
    // that time, never past the stop.
    const double descent = ClampOf(Quotient(-state.climb_mps, transition.Tuning().vertical_rate_mps), 0.0, 1.0);
    budget -= MinOf(.5 * budget, kEntryS * MaxOf(0.0, toward) * descent);
  }
  const double allowed = MinOf(GroundSpeedFor(*table, kLateStopShare * budget, 0.0), kLateCaptureGain * distance);
  brake_ref_mps_ = MinOf(*brake_ref_mps_, allowed);
  if (*brake_ref_mps_ < .3) return {};
  return {stop.north_m / distance * *brake_ref_mps_, stop.east_m / distance * *brake_ref_mps_};
}

// ---- the drawn track ----------------------------------------------------------------------------------------------------

std::vector<ProfileFlight::TrackPoint> ProfileFlight::PlannedTrack() {
  const RouteHeights& heights = *heights_;
  const double cruise = CruiseMps(), length = heights.LengthM();
  // Where the wing takes over: the measured conversion times at a normal pace, the speed half built.
  const double converted = 0.5 * cruise * ConversionS(kp2_->Setup().identifier) / FactorsOf(plan_.pace).acceleration;
  const double brake_run = BrakingDistance(approach_speed_mps_, plan_.return_method);
  const double braking = brake_run + rotor_approach_m_;
  const auto& departure = plan_.departure_levels;
  const auto& returning = plan_.arrival_levels;
  const double cruise_height = plan_.cruise_altitude_m;
  const bool on_path = !returning && plan_.return_method == Method::kPath;
  const double level = MaxOf(returning ? returning->wing_entry_m : plan_.arrival_altitude_m,
                             heights.RemainingAt(MaxOf(0.0, length - braking)));
  const double rotor_run =
      plan_.departure == "T4" ? MaxOf(0.0, departure->rotor_end_m - start_height_m_) * runup_mps_ / 2.1 : 0.0;

  const auto away = [&](double s) {
    if (departure && s < rotor_run) return start_height_m_ + (departure->rotor_end_m - start_height_m_) * s / rotor_run;
    if (departure && s <= rotor_run + converted) {
      return TiltHeight(departure->rotor_end_m, departure->wing_entry_m, (s - rotor_run) / converted);
    }
    const double entry = departure ? departure->wing_entry_m : start_height_m_;
    const double run = MaxOf(0.0, s - rotor_run - converted);
    if (departure && entry > cruise_height) return MaxOf(cruise_height, entry - kDescentSlope * run);
    return MinOf(cruise_height, entry + (departure ? ClimbSlope(cruise) : .1) * run);
  };
  const auto height_at = [&](double s) {
    const double remaining = length - s;
    const bool on_wing = s > rotor_run + converted;
    const double outbound = away(s);
    double inbound = WingApproachHeight(level, remaining - approach_level_from_m_);
    if (on_path) inbound = MinOf(cruise_height, inbound + PathOffset(remaining));
    double target = MinOf(inbound, outbound);
    if (outbound > cruise_height && inbound == cruise_height) target = outbound;
    if (returning && inbound > cruise_height && on_wing) target = inbound;
    double floor = heights.SafeAt(s);
    if (remaining <= braking) {
      target = level;
      if (on_path) target = MinOf(cruise_height, level + PathOffset(remaining));
      if (returning && returning->rotor_end_m != returning->wing_entry_m) {
        target = TiltHeight(level, returning->rotor_end_m, Quotient(braking - remaining, brake_run));
      }
      if (remaining < rotor_approach_m_) target = returning->hover_m + remaining * kRotorDescentSlope;
      floor = MaxOf(floor, heights.RemainingAt(s));
    } else if (inbound < cruise_height && on_wing) {
      floor = MaxOf(floor, heights.HighestBetween(s, length - braking));
    }
    return MaxOf(target, floor);
  };

  std::vector<double> stations = heights.CumulativeM();
  for (double s = 100.0; s < std::trunc(length); s += 100.0) stations.push_back(s);
  stations.insert(stations.end(), {rotor_run, rotor_run + converted, length - braking, length - rotor_approach_m_});
  std::ranges::sort(stations);
  stations.erase(std::unique(stations.begin(), stations.end()), stations.end());

  constexpr double kOnPadM = flight_simulation::kPadLineM;
  std::vector<TrackPoint> track{{0.0, 0.0, kOnPadM}, {0.0, 0.0, start_height_m_}};
  for (const double s : stations) {
    if (s <= 0 || s >= length) continue;
    const GroundPoint place = heights.At(s);
    track.push_back({RoundToDigits(place.north_m, 1), RoundToDigits(place.east_m, 1), RoundToDigits(height_at(s), 1)});
  }
  const RouteWaypoint& pad = mission_.waypoints.back();
  const double pad_height = returning ? returning->hover_m : MaxOf(plan_.arrival_altitude_m, track.back()[2]);
  track.push_back({pad.north_m, pad.east_m, pad_height});
  if (returning && plan_.arrival_altitude_m < pad_height) {
    track.push_back({pad.north_m, pad.east_m, plan_.arrival_altitude_m});
  }
  track.push_back({pad.north_m, pad.east_m, kOnPadM});
  return track;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis

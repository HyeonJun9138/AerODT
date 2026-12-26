#include "aerodt/engine/simulation/flight_simulation.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::geodesy::Geodetic;
using foundation::geodesy::GreatCircleDistance;
using foundation::numeric::CompensatedSum;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using models::FlightMode;
using models::FlightStage;

namespace {

constexpr double kSteepestPitchDeg = 25.0;
// Two points closer than this are one place: a direction between them would be noise.
constexpr double kSamePlaceM = 0.01;

// geodesy::InitialBearing subtracts the longitudes in degrees, this one in radians: the last digit of a stored heading.
double HeadingFrom(const Geodetic& a, const Geodetic& b) {
  const double lat1 = Radians(a.latitude_deg);
  const double lat2 = Radians(b.latitude_deg);
  const double d_lon = Radians(b.longitude_deg) - Radians(a.longitude_deg);
  const double y = std::sin(d_lon) * std::cos(lat2);
  const double x = std::cos(lat1) * std::sin(lat2) - std::sin(lat1) * std::cos(lat2) * std::cos(d_lon);
  return FloorModulo(Degrees(std::atan2(y, x)) + 360.0, 360.0);
}

double Between(double from, double to, double share) { return from + (to - from) * share; }

// The upper bound has the last word, also when it is the lower one: a second of a flight that lasts no time is 0.
double Within(double value, double low, double high) { return MinOf(high, MaxOf(low, value)); }

}  // namespace

void RequireRate(double rate_hz) {
  if (!(kLowestRateHz <= rate_hz && rate_hz <= kHighestRateHz)) throw std::invalid_argument("rate_hz: 1.0 to 50.0");
}

// ------------------------------------------------------------------------------------------------ the way of a leg

LegWay::LegWay(std::vector<Geodetic> points) : points_(std::move(points)) {
  if (points_.size() < 2) return;
  marks_.reserve(points_.size());
  marks_.push_back(0.0);
  for (std::size_t i = 1; i < points_.size(); ++i) marks_.push_back(marks_.back() + GreatCircleDistance(points_[i - 1], points_[i]));
  if (marks_.back() > 0) return;
  for (std::size_t i = 0; i < marks_.size(); ++i) marks_[i] = static_cast<double>(i);
}

std::optional<LegPlace> LegWay::At(double share) const {
  if (points_.empty()) return std::nullopt;
  if (points_.size() == 1) return LegPlace{.point = points_.front(), .heading_deg = std::nullopt};
  const double target = Within(share, 0.0, 1.0) * marks_.back();
  std::size_t next = 1;
  while (next < marks_.size() - 1 && marks_[next] < target) ++next;
  const double span = marks_[next] - marks_[next - 1];
  const double within = span > 0 ? (target - marks_[next - 1]) / span : 0.0;
  const Geodetic& from = points_[next - 1];
  const Geodetic& to = points_[next];
  return LegPlace{.point = {.latitude_deg = Between(from.latitude_deg, to.latitude_deg, within),
                            .longitude_deg = Between(from.longitude_deg, to.longitude_deg, within),
                            .altitude_m = Between(from.altitude_m, to.altitude_m, within)},
                  .heading_deg = GreatCircleDistance(from, to) > kSamePlaceM ? std::optional(HeadingFrom(from, to)) : std::nullopt,
                  .stretch = next - 1};
}

std::optional<double> LegWay::FirstHeading() const {
  for (std::size_t i = 1; i < points_.size(); ++i) {
    if (GreatCircleDistance(points_[i - 1], points_[i]) > kSamePlaceM) return HeadingFrom(points_[i - 1], points_[i]);
  }
  return std::nullopt;
}

double LegWay::ClimbM() const { return points_.size() < 2 ? 0.0 : points_.back().altitude_m - points_.front().altitude_m; }

FlightMode ModeOfTilt(double tilt_deg) {
  if (tilt_deg >= 85) return FlightMode::kFixedWing;
  if (tilt_deg <= 5) return FlightMode::kMultirotor;
  return FlightMode::kTransition;
}

double NosePitch(double climb_m, double distance_m) {
  return Within(Degrees(std::atan2(climb_m, distance_m)), -kSteepestPitchDeg, kSteepestPitchDeg);
}

// ------------------------------------------------------------------------------------------------ the legs of a plan

PlannedLegs::PlannedLegs(const models::FlightPlan& plan) {
  legs_.reserve(plan.legs.size());
  motions_.reserve(plan.legs.size());
  CompensatedSum flown;
  for (const models::FlightLeg& leg : plan.legs) {
    std::vector<Geodetic> points;
    points.reserve(leg.path.size());
    for (const models::PlanPoint& point : leg.path) {
      points.push_back({point.latitude_deg, point.longitude_deg, point.altitude_m});
    }
    legs_.push_back({.way = LegWay(std::move(points)),
                     .stage = leg.stage,
                     .start_s = leg.start_s,
                     .end_s = leg.end_s,
                     .duration_s = leg.duration_s,
                     .distance_m = leg.distance_m,
                     .flown_before_m = flown.Value(),
                     .battery_start_pct = leg.battery_start_pct,
                     .battery_end_pct = leg.battery_end_pct,
                     .taxi = leg.taxi ? leg.taxi->motion : nullptr});
    flown.Add(leg.distance_m);

    const bool along_the_air = models::PlanStageOf(leg.stage).kind == models::LegKind::kAir && leg.distance_m > 1;
    const models::StageTilt tilt = models::TiltOf(leg.stage);
    motions_.push_back({.speed_mps = leg.stage == FlightStage::kCharge && !(leg.distance_m > 0) ? 0.0 : leg.speed_mps,
                        .pitch_deg = along_the_air ? NosePitch(legs_.back().way.ClimbM(), leg.distance_m) : 0.0,
                        .tilt_start_deg = tilt.start_deg,
                        .tilt_end_deg = tilt.end_deg});
  }
}

// ------------------------------------------------------------------------------------------------ the states

FlightState StateAt(WalkedLegs& legs, double duration_s, double seconds, double last_heading_deg) {
  const double time = Within(seconds, 0.0, duration_s);
  std::size_t index = 0;
  while (index < legs.Count() && !(time < legs.EndOf(index))) ++index;
  index = std::min(index, legs.Count() - 1);
  const WalkedLeg& leg = legs.At(index);
  const LegMotion& motion = legs.MotionOf(index);

  const double span = leg.end_s - leg.start_s;
  const double elapsed = span > 0 ? Within((time - leg.start_s) / span, 0.0, 1.0) : 1.0;
  // By the clock everywhere but on a taxi, which stops, starts and slows down for its corners.
  models::TaxiProgress along{.fraction = elapsed, .speed_mps = motion.speed_mps};
  if (leg.taxi) along = leg.taxi->At(time - leg.start_s);
  const auto place = leg.way.At(along.fraction);
  std::optional<double> heading = place ? place->heading_deg : std::nullopt;
  if (leg.taxi) {
    if (const auto tangent = leg.taxi->HeadingAt(along.fraction, time - leg.start_s)) heading = tangent;
  }
  if (!place) throw LegWithoutWay();
  const double tilt = Between(motion.tilt_start_deg, motion.tilt_end_deg, elapsed);
  return {.time_s = RoundToDigits(time, 3),
          .leg = index,
          .share = RoundToDigits(along.fraction, 6),
          .stretch = place->stretch,
          .mode = ModeOfTilt(tilt),
          .latitude_deg = RoundToDigits(place->point.latitude_deg, 7),
          .longitude_deg = RoundToDigits(place->point.longitude_deg, 7),
          .altitude_m = RoundToDigits(place->point.altitude_m, 2),
          .heading_deg = RoundToDigits(heading.value_or(last_heading_deg), 2),
          .pitch_deg = RoundToDigits(motion.pitch_deg, 2),
          .tilt_deg = RoundToDigits(tilt, 2),
          .speed_mps = RoundToDigits(along.speed_mps, 2),
          .battery_pct = RoundToDigits(Between(leg.battery_start_pct, leg.battery_end_pct, elapsed), 3),
          .distance_done_m = RoundToDigits(leg.flown_before_m + leg.distance_m * along.fraction, 1)};
}

void FlightSummary::Add(const FlightState& state) {
  if (states++ == 0) {
    battery_start_pct = battery_min_pct = state.battery_pct;
    max_altitude_m = state.altitude_m;
    max_speed_mps = state.speed_mps;
  }
  battery_end_pct = state.battery_pct;
  battery_min_pct = MinOf(battery_min_pct, state.battery_pct);
  max_altitude_m = MaxOf(max_altitude_m, state.altitude_m);
  max_speed_mps = MaxOf(max_speed_mps, state.speed_mps);
  distance_m = state.distance_done_m;
}

WalkedFlight Walk(WalkedLegs& legs, double duration_s, double rate_hz) {
  RequireRate(rate_hz);
  const double step = 1.0 / rate_hz;
  WalkedFlight flight;
  double heading = 0.0;
  for (double time = 0.0; time < duration_s; time += step) {
    flight.states.push_back(StateAt(legs, duration_s, time, heading));
    heading = flight.states.back().heading_deg;
  }
  const FlightState last = StateAt(legs, duration_s, duration_s, heading);
  if (flight.states.empty() || flight.states.back().time_s < last.time_s) flight.states.push_back(last);
  for (const FlightState& state : flight.states) flight.summary.Add(state);
  flight.summary.duration_s = RoundToDigits(duration_s, 1);
  return flight;
}

WalkedFlight Walk(const models::FlightPlan& plan, double rate_hz) {
  PlannedLegs legs(plan);
  return Walk(legs, plan.duration_s, rate_hz);
}

}  // namespace aerodt::engine::simulation

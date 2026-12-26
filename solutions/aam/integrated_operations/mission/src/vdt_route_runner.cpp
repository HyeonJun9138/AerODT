#include "aerodt/solutions/aam/mission/vdt_route_runner.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;

constexpr double kSpinUpS = 2.0;
// Between the decks the ground is put this far below the lowest point of the route.
constexpr double kClearBelowRouteM = 50.0;
// A turn left before the approach point sharper than this is passed on the wing before braking.
constexpr double kSharpTurnDeg = 60.0;
// Hover approach speed: the rotor-supported turn speed of the AeroDT front-tilt aircraft (DroneSim pad approach: 7).
constexpr double kApproachMps = 15.0;
// The wing-borne descent path toward the approach height (VDT KP-2A normal handling: 6 deg).
const double kDescentSlope = std::tan(Radians(6.0));
constexpr double kSteadyHoverS = 1.5;
constexpr double kOnPadS = 3.0;
constexpr double kParkedS = 2.0;

[[nodiscard]] double Speed(const RouteSample& sample) { return Hypot(sample.north_mps, sample.east_mps); }

[[nodiscard]] double LegLength(const RouteWaypoint& from, const RouteWaypoint& to) {
  return Hypot(to.position_ned_m.x - from.position_ned_m.x, to.position_ned_m.y - from.position_ned_m.y);
}

[[nodiscard]] double UpOf(const RouteWaypoint& waypoint) { return -waypoint.position_ned_m.z; }

[[nodiscard]] double ToHeight(double target_up_m, double up_m, double climb_limit_mps, double descent_limit_mps) {
  return ClampOf(0.45 * (target_up_m - up_m), -descent_limit_mps, climb_limit_mps);
}

[[nodiscard]] double HeadingRate(const RouteSample& sample, double heading_deg, double limit_dps) {
  return ClampOf(0.55 * std::remainder(heading_deg - sample.heading_reference_deg, 360.0), -limit_dps, limit_dps);
}

}  // namespace

VdtRoutePilot::VdtRoutePilot(RouteVehicle& vehicle, std::vector<RouteWaypoint> waypoints, const RouteProfile& profile,
                             const RouteStart& start, std::optional<double> landing_yaw_deg,
                             std::optional<aircraft_analysis::StoppingTable> stopping)
    : vehicle_(vehicle),
      waypoints_(std::move(waypoints)),
      profile_(profile),
      start_(start),
      landing_yaw_deg_(landing_yaw_deg),
      stopping_(std::move(stopping)) {
  if (waypoints_.empty()) throw std::invalid_argument("no waypoints");
  approach_ = waypoints_.size() - 1;
  if (approach_ >= 1) {
    const RouteWaypoint& pad = waypoints_.back();
    const bool closes_vertically = LegLength(waypoints_[approach_ - 1], pad) < MaxOf(2.0, pad.capture_m);
    if (closes_vertically) --approach_;
  }
  if (approach_ >= 1) final_leg_m_ = LegLength(waypoints_[approach_ - 1], waypoints_[approach_]);
}

RouteCommand VdtRoutePilot::Command(const RouteSample& sample) {
  switch (stage_) {
    case RouteStage::kSpinUp:
      if (sample.time_s >= kSpinUpS) Enter(RouteStage::kClimb);
      return {};
    case RouteStage::kClimb:
      return Climb(sample);
    case RouteStage::kAlign:
      return Align(sample);
    case RouteStage::kRunup:
      return RunUp(sample);
    case RouteStage::kWing:
      return FlyOnWing(sample);
    case RouteStage::kRecover:
      return Recover(sample);
    case RouteStage::kApproach:
      return Approach(sample);
    case RouteStage::kLand:
      return Land(sample);
    case RouteStage::kParked:
      if (Steady(sample.grounded && Speed(sample) < 0.25, sample.time_s, kParkedS)) {
        index_ = waypoints_.size();
        Enter(RouteStage::kComplete);
      }
      return {};
    case RouteStage::kComplete:
      return {};
  }
  return {};
}

// ---------------------------------------------------------------------------------------------------- the stages

// Straight up over the deck to the first waypoint, holding the departure heading.
RouteCommand VdtRoutePilot::Climb(const RouteSample& sample) {
  const RouteWaypoint& target = Target();
  const NorthEast velocity = HoverVelocity(Between(sample, target), 2.0);
  const double climb = ToHeight(UpOf(target), sample.up_m, profile_.climb_mps, profile_.descent_mps);
  if (std::abs(UpOf(target) - sample.up_m) < MaxOf(0.55, MinOf(target.capture_m, 1.0)) && std::abs(sample.climb_mps) < 0.5) {
    leg_start_ = {target.position_ned_m.x, target.position_ned_m.y};
    ++index_;
    // Off the departure deck the flat ground has no meaning: the route may go below it (a destination deck lower than the
    // origin). As the C++ runner, touch nothing until arrival.
    double lowest_down_m = waypoints_.front().position_ned_m.z;
    for (const RouteWaypoint& waypoint : waypoints_) lowest_down_m = MaxOf(lowest_down_m, waypoint.position_ned_m.z);
    vehicle_.SetGroundHeight(start_.body_above_sea_m - start_.body_above_deck_m - lowest_down_m - kClearBelowRouteM);
    Enter(RouteStage::kAlign);
  }
  return {velocity.north, velocity.east, climb, HeadingRate(sample, start_.yaw_deg, 5.0)};
}

RouteCommand VdtRoutePilot::Align(const RouteSample& sample) {
  const double heading = CourseTo(Target(), sample).heading_deg;
  const RouteWaypoint& hold = waypoints_[index_ - 1];
  const NorthEast velocity = HoverVelocity(Between(sample, hold), 2.0);
  const bool aligned = std::abs(std::remainder(heading - sample.heading_deg, 360.0)) < 3.0 && Speed(sample) < 0.6;
  if (Steady(aligned, sample.time_s, 2.0)) {
    velocity_mps_ = {sample.north_mps, sample.east_mps};
    Enter(RouteStage::kRunup);
  }
  return {velocity.north, velocity.east, ToHeight(UpOf(hold), sample.up_m, profile_.climb_mps, profile_.descent_mps),
          HeadingRate(sample, heading, 5.0)};
}

// Speed on the vertical rotors first; a step from a stationary hover pitches sharply.
RouteCommand VdtRoutePilot::RunUp(const RouteSample& sample) {
  const RouteWaypoint& target = Target();
  const double heading = CourseTo(target, sample).heading_deg;
  const double speed = MinOf(10.0, 0.38 * MaxOf(profile_.cruise_mps, target.speed_mps));
  const NorthEast velocity = Slew({speed * std::cos(Radians(heading)), speed * std::sin(Radians(heading))}, 0.7);
  if (Speed(sample) >= 0.9 * speed) {
    SetCruiseSpeed(target.speed_mps);
    vehicle_.SetCruise(true);
    turn_dps_ = 0.0;
    Enter(RouteStage::kWing);
  }
  return {velocity.north, velocity.east, ToHeight(UpOf(waypoints_[index_ - 1]), sample.up_m, 1.2, 1.2),
          HeadingRate(sample, heading, 2.0)};
}

RouteCommand VdtRoutePilot::FlyOnWing(const RouteSample& sample) {
  Course course = CourseTo(Target(), sample);
  if (index_ < approach_ && (course.distance_m <= Target().capture_m || course.passed)) {
    leg_start_ = {Target().position_ned_m.x, Target().position_ned_m.y};
    ++index_;
    course = CourseTo(Target(), sample);
  }
  const RouteWaypoint& target = Target();
  const double left = PathLeft(sample);
  const double braking = BrakingDistance(sample.airspeed_mps);
  // Brake only on the leg into the approach point, never before its corner: braking on the leg before a reversal carried the
  // aircraft kilometres the wrong way. Arrive at that corner no faster than the final leg can stop.
  double wanted = target.fixed_wing ? target.speed_mps : cruise_mps_.value_or(target.speed_mps);
  const bool sharp = SharpCornerAhead(sample);
  if (sharp) {
    const double cap = StoppingSpeed(final_leg_m_);
    if (left - final_leg_m_ <= braking - BrakingDistance(cap)) wanted = MinOf(wanted, cap);
  }
  SetCruiseSpeed(wanted);
  if (!sharp && left <= braking) {
    // Reconvert level: a descent while braking turns height into speed and runs past the pad.
    vehicle_.SetCruise(false);
    hold_up_m_ = sample.up_m;
    Enter(RouteStage::kRecover);
    return {};
  }
  double target_up = UpOf(target);
  const double approach_up = UpOf(waypoints_[approach_]);
  // Top of descent: down to the approach height on the wing before the braking point.
  if (left <= braking + MaxOf(0.0, sample.up_m - approach_up) / kDescentSlope) target_up = MinOf(target_up, approach_up);
  // The wing climbs and descends within the controller's own path angles.
  return {0.0, 0.0, ToHeight(target_up, sample.up_m, 8.0, 6.0), RouteTurn(sample, course.heading_deg)};
}

RouteCommand VdtRoutePilot::Recover(const RouteSample& sample) {
  index_ = approach_;
  const bool level = sample.front_tilt_deg > 89.0 && Speed(sample) < 0.5 && std::abs(sample.climb_mps) < 0.5;
  if (Steady(level, sample.time_s, kSteadyHoverS)) {
    velocity_mps_ = {};
    Enter(RouteStage::kApproach);
  }
  return {0.0, 0.0, ToHeight(hold_up_m_, sample.up_m, 1.0, 1.0), LandingTurn(sample)};
}

RouteCommand VdtRoutePilot::Approach(const RouteSample& sample) {
  const RouteWaypoint& station = waypoints_[approach_];
  const NorthEast way = Between(sample, station);
  const double distance = Hypot(way.north, way.east);
  const NorthEast velocity = Slew(HoverVelocity(way, MinOf(kApproachMps, std::sqrt(0.9 * distance))), 0.65);
  const bool on_station = distance < 0.85 && Speed(sample) < 0.35 && std::abs(sample.up_m - UpOf(station)) < 0.6 &&
                          std::abs(sample.climb_mps) < 0.3;
  const bool lined_up = !landing_yaw_deg_ || std::abs(std::remainder(*landing_yaw_deg_ - sample.heading_deg, 360.0)) < 5.0;
  if (Steady(on_station && lined_up, sample.time_s, kOnPadS)) {
    index_ = waypoints_.size() - 1;
    Enter(RouteStage::kLand);
  }
  const double target_up = MaxOf(UpOf(station), MinOf(sample.up_m, UpOf(station) + 0.12 * distance));
  return {velocity.north, velocity.east, ToHeight(target_up, sample.up_m, 1.0, profile_.descent_mps), LandingTurn(sample)};
}

RouteCommand VdtRoutePilot::Land(const RouteSample& sample) {
  const RouteWaypoint& pad = waypoints_.back();
  if (!on_deck_) {
    // The destination deck is the ground from here on (the C++ runner swaps its contact plane too).
    vehicle_.SetGroundHeight(start_.body_above_sea_m - pad.position_ned_m.z - start_.body_above_deck_m);
    on_deck_ = true;
  }
  if (sample.grounded) {
    Enter(RouteStage::kParked);
    return {};
  }
  const NorthEast way = Between(sample, pad);
  const NorthEast velocity = HoverVelocity(way, 2.0);
  const double sink = ClampOf(0.55 * sample.height_m, 0.20, 1.25);
  return {velocity.north, velocity.east, Hypot(way.north, way.east) < 1.0 ? -sink : 0.0, LandingTurn(sample)};
}

// ---------------------------------------------------------------------------------------------------- what they share

const RouteWaypoint& VdtRoutePilot::Target() const { return waypoints_[std::min(index_, waypoints_.size() - 1)]; }

void VdtRoutePilot::Enter(RouteStage stage) {
  stage_ = stage;
  steady_since_s_.reset();
}

bool VdtRoutePilot::Steady(bool condition, double time_s, double seconds) {
  if (!condition) {
    steady_since_s_.reset();
    return false;
  }
  if (!steady_since_s_) steady_since_s_ = time_s;
  return time_s - *steady_since_s_ >= seconds;
}

VdtRoutePilot::NorthEast VdtRoutePilot::Between(const RouteSample& sample, const RouteWaypoint& waypoint) {
  return {waypoint.position_ned_m.x - sample.north_m, waypoint.position_ned_m.y - sample.east_m};
}

VdtRoutePilot::NorthEast VdtRoutePilot::HoverVelocity(const NorthEast& way, double limit_mps) {
  const double gain = MinOf(0.45, limit_mps / MaxOf(0.1, Hypot(way.north, way.east)));
  return {way.north * gain, way.east * gain};
}

VdtRoutePilot::NorthEast VdtRoutePilot::Slew(const NorthEast& wanted_mps, double acceleration_mps2) {
  const double north = wanted_mps.north - velocity_mps_.north, east = wanted_mps.east - velocity_mps_.east;
  const double share = MinOf(1.0, acceleration_mps2 * kRouteControlS / MaxOf(1e-6, Hypot(north, east)));
  velocity_mps_ = {velocity_mps_.north + north * share, velocity_mps_.east + east * share};
  return velocity_mps_;
}

// Heading to a point six seconds ahead on the current leg (DroneSim `_course`), with the nose turned into the wind.
VdtRoutePilot::Course VdtRoutePilot::CourseTo(const RouteWaypoint& target, const RouteSample& sample) const {
  const double leg_north = target.position_ned_m.x - leg_start_.north, leg_east = target.position_ned_m.y - leg_start_.east;
  const double length = MaxOf(1e-6, Hypot(leg_north, leg_east));
  const double speed = MaxOf(10.0, Speed(sample));
  const double along =
      ((sample.north_m - leg_start_.north) * leg_north + (sample.east_m - leg_start_.east) * leg_east) / length;
  const double ahead = ClampOf(along + 6.0 * speed, 0.0, length) / length;
  const double bearing =
      std::atan2(leg_start_.east + leg_east * ahead - sample.east_m, leg_start_.north + leg_north * ahead - sample.north_m);
  const double across = -start_.wind_north_mps * std::sin(bearing) + start_.wind_east_mps * std::cos(bearing);
  const NorthEast way = Between(sample, target);
  return {.heading_deg = Degrees(bearing - std::asin(ClampOf(across / speed, -0.85, 0.85))),
          .distance_m = Hypot(way.north, way.east),
          .passed = along >= length};
}

double VdtRoutePilot::RouteTurn(const RouteSample& sample, double heading_deg) {
  const double limit = Degrees(profile_.turn_acceleration_mps2 / MaxOf(10.0, sample.airspeed_mps));
  const double error = std::remainder(heading_deg - sample.heading_reference_deg, 360.0);
  const double target = ClampOf(0.22 * error, -limit, limit);
  turn_dps_ += -std::expm1(-kRouteControlS / 0.9) * (target - turn_dps_);
  return turn_dps_;
}

// Toward the heading of the landing once the aircraft is slow.
double VdtRoutePilot::LandingTurn(const RouteSample& sample) const {
  const double speed = Speed(sample);
  if (!landing_yaw_deg_ || !(speed < 9.0)) return 0.0;
  return HeadingRate(sample, *landing_yaw_deg_, 6.0) * ClampOf((9.0 - speed) / 4.0, 0.0, 1.0);
}

// Fly the leg's planned speed, but never below where the wing holds the weight.
void VdtRoutePilot::SetCruiseSpeed(double speed_mps) {
  const double lowest = 1.05 * profile_.full_tilt_mps;
  const double wanted = foundation::numeric::RoundToDigits(MaxOf(lowest, speed_mps), 1);
  if (!cruise_mps_ || std::abs(wanted - *cruise_mps_) > 0.5) {
    vehicle_.SetCruiseSpeed(wanted);
    cruise_mps_ = wanted;
  }
}

// Horizontal distance along the remaining waypoints to the approach hover point.
double VdtRoutePilot::PathLeft(const RouteSample& sample) const {
  double total = 0.0, north = sample.north_m, east = sample.east_m;
  for (std::size_t i = index_; i <= approach_; ++i) {
    const auto& place = waypoints_[i].position_ned_m;
    total += Hypot(place.x - north, place.y - east);
    north = place.x;
    east = place.y;
  }
  return total;
}

// Whether the path left to the approach point still turns by more than kSharpTurnDeg somewhere.
bool VdtRoutePilot::SharpCornerAhead(const RouteSample& sample) const {
  NorthEast before{sample.north_m, sample.east_m};
  for (std::size_t i = index_; i < approach_; ++i) {
    const NorthEast corner{waypoints_[i].position_ned_m.x, waypoints_[i].position_ned_m.y};
    const NorthEast after{waypoints_[i + 1].position_ned_m.x, waypoints_[i + 1].position_ned_m.y};
    const NorthEast in{corner.north - before.north, corner.east - before.east};
    const NorthEast out{after.north - corner.north, after.east - corner.east};
    const double turn = std::remainder(std::atan2(out.east, out.north) - std::atan2(in.east, in.north), 2 * kPi);
    if (Hypot(in.north, in.east) > 1 && Hypot(out.north, out.east) > 1 && std::abs(Degrees(turn)) > kSharpTurnDeg) return true;
    before = corner;
  }
  return false;
}

double VdtRoutePilot::BrakingDistance(double air_speed_mps) const {
  if (!stopping_) return Quotient(air_speed_mps * air_speed_mps, 2 * profile_.return_deceleration_mps2) + 2 * air_speed_mps;
  // As VehicleTwin brakes (flight_profile.py): the measured stop, the seconds the nacelles take to stand up.
  const double distance = stopping_->At(air_speed_mps).distance_m;
  return (distance + aircraft_analysis::kEntryS * air_speed_mps) / aircraft_analysis::kStopShare +
         aircraft_analysis::kStopShortM;
}

// The highest air speed whose reconversion stops inside a distance (bisection on the braking rule).
double VdtRoutePilot::StoppingSpeed(double distance_m) const {
  double low = 0.0, high = 120.0;
  for (int halving = 0; halving < 30; ++halving) {
    const double middle = 0.5 * (low + high);
    if (BrakingDistance(middle) <= distance_m) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low;
}

}  // namespace aerodt::solutions::aam::mission

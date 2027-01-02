#include "aerodt/solutions/aam/mission/vdt_route_runner.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <span>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/route_criteria.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;

constexpr double kSpinUpS = 2.0;
// Between the decks the ground is put this far below the lowest point of the route.
constexpr double kClearBelowRouteM = 50.0;
// Along the way: the aircraft answers a turn after kAnswerS and comes back to the way in about kRejoinS.
constexpr double kAnswerS = 1.0;
constexpr double kRejoinS = 5.0;
constexpr double kNoseGain = 0.45;  // degrees a second for every degree
// Of the sideways acceleration the aircraft may use, what a curve is flown with; the rest is for the wind.
constexpr double kCurveShare = 0.8;
constexpr double kSlowForCurveMps2 = 0.45;
constexpr double kRoundCornerMps = 3.0;
constexpr double kFasterMps2 = 1.0;
constexpr double kOnCourseDeg = 10.0;
// The controller turns the aircraft fully from this share of the speed it was told to fly (vdt_controller.cpp, GuideTurn), so it
// is told no more than that while it is still getting faster.
constexpr double kTurningShare = 0.88;
constexpr double kSpeedStepMps = 2.0;
// Braking while the wing still carries the aircraft, from the air speed of fully forward nacelles and this much more: the speed
// asked for stays so far below the one flown. The controller then brakes as hard as it may and keeps the pitch of the wing.
// Asked for less, it mixes in the pitch of the rotors, the nose comes up at 65 m/s and the aircraft rises by 14 m
// (docs/adr/20270101_single_flight_heights.md).
constexpr double kBrakeOnWingMps = 3.0;
constexpr double kWingFadesMps = 5.0;
constexpr double kLeastAlongNose = 0.5;
// On the rotors, and down the last leg.
constexpr double kFastestMps = 25.0;
constexpr double kSlowestMps = 5.0;
constexpr double kSinkMps = 3.0;
constexpr double kSinkMarginMps = 0.5;
constexpr double kRotorsAnswerS = 1.5;  // so long after a climb or a descent is asked for
constexpr double kClimbShare = 0.95;
constexpr double kOverPadM = 25.0;
constexpr double kOverPadMps2 = 0.45;
constexpr double kOnPadS = 3.0;
// A wind pushes a hovering aircraft off its place, and a strong one keeps its nose off the heading that is asked for. The place
// is taken back slowly; the nose is waited for as long as it still comes nearer.
constexpr double kHoldWithinM = 4.0;
constexpr double kHoldGain = 0.06;
constexpr double kHoldMps = 1.5;
constexpr double kHeightInWindM = 3.0;
constexpr double kHeightSettlesS = 4.0;
constexpr double kLinedUpDeg = 5.0;
constexpr double kNoseWaitS = 10.0;
constexpr double kNoseNearerDeg = 2.0;
constexpr double kParkedS = 2.0;

[[nodiscard]] double Speed(const RouteSample& sample) { return Hypot(sample.north_mps, sample.east_mps); }

// The speed from which a steady deceleration ends at rest after a distance.
[[nodiscard]] double SpeedToRest(double distance_m) { return std::sqrt(2 * kOverPadMps2 * MaxOf(0.0, distance_m)); }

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

// The approach hover point: the last waypoint, or the one before it when the way closes with a vertical leg.
[[nodiscard]] std::size_t ApproachOf(const std::vector<RouteWaypoint>& waypoints) {
  if (waypoints.empty()) throw std::invalid_argument("no waypoints");
  const std::size_t last = waypoints.size() - 1;
  return last >= 1 && LegLength(waypoints[last - 1], waypoints[last]) < MaxOf(2.0, waypoints[last].capture_m) ? last - 1 : last;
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
      stopping_(std::move(stopping)),
      approach_(ApproachOf(waypoints_)),
      route_(std::span(waypoints_).first(approach_ + 1)) {
  last_leg_m_ = route_.DescentFromM();
  for (const CurvedRoute::Curve& curve : route_.Curves()) {
    if (curve.from_m == route_.DescentFromM()) last_leg_m_ = curve.to_m;
    if (curve.from_m < models::kBesidePadM && SpeedInCurve(curve) < kFastestMps) wing_from_m_ = curve.to_m;
  }
  descent_mps_ = route_.DescentFromM() < route_.LengthM() ? DescentSpeedAt(route_.LengthM()) : kSlowestMps;
}

RouteCommand VdtRoutePilot::Command(const RouteSample& sample) {
  if (wind_) {
    const auto mean = wind_->Mean(sample.time_s);
    start_.wind_north_mps = mean[0];
    start_.wind_east_mps = mean[1];
  }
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
  const double below = std::abs(UpOf(target) - sample.up_m);
  const bool level = std::abs(sample.climb_mps) < 0.5;
  // In a strong wind the rotors turn the aircraft with some of what would lift it, and it stays a little lower.
  const bool as_high_as_it_goes = Steady(level && below < kHeightInWindM, sample.time_s, kHeightSettlesS);
  if ((level && below < MaxOf(0.55, MinOf(target.capture_m, 1.0))) || as_high_as_it_goes) {
    // Off the departure deck the flat ground has no meaning: the route may go below it (a destination deck lower than the
    // origin). As the C++ runner, touch nothing until arrival.
    double lowest_down_m = waypoints_.front().position_ned_m.z;
    for (const RouteWaypoint& waypoint : waypoints_) lowest_down_m = MaxOf(lowest_down_m, waypoint.position_ned_m.z);
    vehicle_.SetGroundHeight(start_.body_above_sea_m - start_.body_above_deck_m - lowest_down_m - kClearBelowRouteM);
    if (approach_ >= 1) {
      ++index_;
      Enter(RouteStage::kAlign);
    } else {
      Enter(RouteStage::kApproach);
    }
  }
  return {velocity.north, velocity.east, climb, HeadingRate(sample, start_.yaw_deg, 5.0)};
}

RouteCommand VdtRoutePilot::Align(const RouteSample& sample) {
  const double heading = Steer(sample).nose_deg;
  const RouteWaypoint& hold = waypoints_.front();
  const NorthEast velocity = HoverVelocity(Between(sample, hold), 2.0);
  const bool turned = Turned(sample, heading, 3.0);
  if (Steady(turned && Speed(sample) < 0.6, sample.time_s, 2.0)) {
    velocity_mps_ = {sample.north_mps, sample.east_mps};
    Enter(RouteStage::kRunup);
  }
  return {velocity.north, velocity.east, ToHeight(UpOf(hold), sample.up_m, profile_.climb_mps, profile_.descent_mps),
          HeadingRate(sample, heading, 5.0)};
}

// Speed on the vertical rotors first; a step from a stationary hover pitches sharply. A curve near the deck that is too tight for
// the wing is flown on them too, and the way up to it as steep as it is.
RouteCommand VdtRoutePilot::RunUp(const RouteSample& sample) {
  const Steering steering = Steer(sample);
  if (RoomToBrake(steering.along_m) <= BrakingDistance(Speed(sample))) {  // a way too short for the wing
    rotor_mps_ = Speed(sample);
    Enter(RouteStage::kRecover);
    return Recover(sample);
  }
  const double off_course = std::abs(std::remainder(steering.nose_deg - sample.heading_deg, 360.0));
  if (wing_from_m_ > 0.0 && (steering.along_m < wing_from_m_ + kOverPadM || off_course > kOnCourseDeg)) {
    double room = std::numeric_limits<double>::infinity();
    for (const CurvedRoute::Curve& curve : route_.Curves()) {
      if (steering.along_m < curve.to_m && curve.to_m <= wing_from_m_) room = MinOf(room, RoomToCurve(curve, steering.along_m));
    }
    if (const double slope = route_.SlopeAt(steering.along_m); slope > 0.0) {
      rotor_mps_ = MinOf(rotor_mps_, MaxOf(kSlowestMps, kClimbShare * profile_.climb_mps / slope));
    }
    velocity_mps_ = {sample.north_mps, sample.east_mps};
    return OnRotors(sample, steering, RotorSpeed(steering, room, MinOf(kSlowestMps, rotor_mps_ + kFasterMps2 * kRouteControlS)));
  }
  const double speed = MinOf(10.0, 0.38 * MaxOf(profile_.cruise_mps, Target().speed_mps));
  const NorthEast velocity = Slew({speed * std::cos(steering.course), speed * std::sin(steering.course)}, 0.7);
  if (Speed(sample) >= 0.9 * speed) {
    SetCruiseSpeed(LowestWingSpeed());
    vehicle_.SetCruise(true);
    turn_dps_ = 0.0;
    Enter(RouteStage::kWing);
  }
  return {velocity.north, velocity.east, ToHeight(route_.UpAt(wing_from_m_), sample.up_m, 1.2, 1.2),
          HeadingRate(sample, steering.nose_deg, 2.0)};
}

RouteCommand VdtRoutePilot::FlyOnWing(const RouteSample& sample) {
  const Steering steering = Steer(sample);
  if (RoomToBrake(steering.along_m) <= BrakingDistance(Speed(sample))) {
    vehicle_.SetCruise(false);
    rotor_mps_ = Speed(sample);
    Enter(RouteStage::kRecover);
    return Recover(sample);
  }
  double wanted = route_.SpeedAt(steering.along_m);
  for (const CurvedRoute::Curve& curve : route_.Curves()) {
    if (curve.to_m <= steering.along_m) continue;
    const double before = MaxOf(0.0, curve.from_m - steering.along_m);
    wanted = MinOf(wanted, Hypot(MaxOf(LowestWingSpeed(), SpeedInCurve(curve)), std::sqrt(2 * kSlowForCurveMps2 * before)));
  }
  SetCruiseSpeed(MinOf(wanted, kSpeedStepMps * std::ceil(sample.airspeed_mps / (kTurningShare * kSpeedStepMps))));

  const double turn = TurnToward(sample, steering, Degrees(profile_.turn_acceleration_mps2 / MaxOf(10.0, sample.airspeed_mps)));
  turn_dps_ += -std::expm1(-kRouteControlS / 0.9) * (turn - turn_dps_);
  // The wing climbs and descends within the controller's own path angles. The last leg goes down on the rotors: a descent while
  // braking turns height into speed.
  const double up = route_.UpAt(MinOf(steering.along_m + 3.0 * Speed(sample), route_.DescentFromM()));
  return {0.0, 0.0, ToHeight(up, sample.up_m, 8.0, 6.0), turn_dps_};
}

// Slower and slower along the way until it goes down to the pad.
RouteCommand VdtRoutePilot::Recover(const RouteSample& sample) {
  const Steering steering = Steer(sample);
  if (steering.along_m >= route_.DescentFromM() || route_.LengthM() - steering.along_m < kOverPadM) {
    Enter(RouteStage::kApproach);
    return Approach(sample);
  }
  // Braked harder than the way needs, it stays that slow: getting faster again would lower the nose.
  rotor_mps_ = MinOf(rotor_mps_, MaxOf(kFastestMps, Speed(sample)));
  const double speed = RotorSpeed(steering, RoomToBrake(steering.along_m), descent_mps_);
  // The controller brakes along the nose, and with wind from the side the nose is not on the way.
  const double nose = Radians(sample.heading_deg);
  const double braking = (sample.north_mps * std::cos(nose) + sample.east_mps * std::sin(nose) - kBrakeOnWingMps) /
                         MaxOf(kLeastAlongNose, std::cos(steering.course - nose));
  const double on_wing = ClampOf((sample.airspeed_mps - profile_.full_tilt_mps) / kWingFadesMps, 0.0, 1.0);
  return OnRotors(sample, steering, speed - on_wing * MaxOf(0.0, speed - braking));
}

RouteCommand VdtRoutePilot::Approach(const RouteSample& sample) {
  const RouteWaypoint& station = waypoints_[approach_];
  if (!over_pad_) {
    const Steering steering = Steer(sample);
    const double left = route_.LengthM() - steering.along_m;
    if (left >= kOverPadM) {
      rotor_mps_ = MinOf(rotor_mps_, MinOf(DescentSpeedAt(steering.along_m), SpeedToRest(left)));
      return OnRotors(sample, steering, RotorSpeed(steering, RoomToBrake(steering.along_m), MinOf(descent_mps_, rotor_mps_)));
    }
    index_ = approach_;
    velocity_mps_ = {sample.north_mps, sample.east_mps};
    over_pad_ = true;
  }
  const NorthEast way = Between(sample, station);
  const double distance = Hypot(way.north, way.east);
  const NorthEast velocity = Slew(HoldOver(way, MinOf(descent_mps_, SpeedToRest(distance))), 1.2);
  const bool on_station = distance < 0.85 && Speed(sample) < 0.35 && sample.up_m - UpOf(station) < 1.0 && std::abs(sample.climb_mps) < 0.3;
  bool turned = true;
  if (landing_yaw_deg_ && on_station && !with_the_wind_) {
    turned = Turned(sample, *landing_yaw_deg_, kLinedUpDeg);
    with_the_wind_ = turned && std::abs(std::remainder(*landing_yaw_deg_ - sample.heading_deg, 360.0)) >= kLinedUpDeg;
  }
  if (Steady(on_station && turned, sample.time_s, kOnPadS)) {
    index_ = waypoints_.size() - 1;
    Enter(RouteStage::kLand);
  }
  const double target_up = MaxOf(UpOf(station), MinOf(sample.up_m, UpOf(station) - route_.SlopeAt(route_.LengthM()) * distance));
  return {velocity.north, velocity.east, ToHeight(target_up, sample.up_m, 1.0, profile_.descent_mps), LandingTurn(sample)};
}

// Along the way at a speed, and as high as it is there.
RouteCommand VdtRoutePilot::OnRotors(const RouteSample& sample, const Steering& steering, double speed_mps) const {
  const double speed = Speed(sample), slope = route_.SlopeAt(steering.along_m + kRotorsAnswerS * speed);
  const double climb = ClampOf(0.45 * (route_.UpAt(steering.along_m) - sample.up_m) + slope * speed, -(kSinkMps + kSinkMarginMps), profile_.climb_mps);
  const double limit = speed < 20.0 ? 12.0 : Degrees(profile_.turn_acceleration_mps2 / speed);
  return {speed_mps * std::cos(steering.course), speed_mps * std::sin(steering.course), climb, TurnToward(sample, steering, limit)};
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
  const NorthEast velocity = HoldOver(way, 2.0);
  const double sink = ClampOf(0.55 * sample.height_m, 0.20, 1.25);
  return {velocity.north, velocity.east, Hypot(way.north, way.east) < 1.0 ? -sink : 0.0, LandingTurn(sample)};
}

// ---------------------------------------------------------------------------------------------------- what they share

const RouteWaypoint& VdtRoutePilot::Target() const { return waypoints_[std::min(index_, waypoints_.size() - 1)]; }

void VdtRoutePilot::Enter(RouteStage stage) {
  stage_ = stage;
  steady_since_s_.reset();
  nose_ = {};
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

VdtRoutePilot::NorthEast VdtRoutePilot::HoldOver(const NorthEast& way, double limit_mps) {
  if (Hypot(way.north, way.east) < kHoldWithinM) {
    NorthEast& against = against_wind_mps_;
    against = {against.north + way.north * kHoldGain * kRouteControlS, against.east + way.east * kHoldGain * kRouteControlS};
    const double share = MinOf(1.0, kHoldMps / MaxOf(1e-6, Hypot(against.north, against.east)));
    against = {against.north * share, against.east * share};
  }
  const NorthEast velocity = HoverVelocity(way, limit_mps);
  return {velocity.north + against_wind_mps_.north, velocity.east + against_wind_mps_.east};
}

// Whether the nose points there, or as near as the wind lets it.
bool VdtRoutePilot::Turned(const RouteSample& sample, double heading_deg, double near_deg) {
  const double error = std::abs(std::remainder(heading_deg - sample.heading_deg, 360.0));
  if (error < nose_.error_deg - kNoseNearerDeg) nose_ = {.error_deg = error, .since_s = sample.time_s};
  return error < near_deg || sample.time_s - nose_.since_s >= kNoseWaitS;
}

VdtRoutePilot::NorthEast VdtRoutePilot::Slew(const NorthEast& wanted_mps, double acceleration_mps2) {
  const double north = wanted_mps.north - velocity_mps_.north, east = wanted_mps.east - velocity_mps_.east;
  const double share = MinOf(1.0, acceleration_mps2 * kRouteControlS / MaxOf(1e-6, Hypot(north, east)));
  velocity_mps_ = {velocity_mps_.north + north * share, velocity_mps_.east + east * share};
  return velocity_mps_;
}

VdtRoutePilot::Steering VdtRoutePilot::Steer(const RouteSample& sample) {
  const CurvedRoute::Place place = route_.Follow(sample.north_m, sample.east_m);
  while (index_ < approach_ && place.along_m >= route_.WaypointAtM(index_)) ++index_;
  const double speed = Speed(sample), ahead = place.along_m + kAnswerS * speed;
  const double course = route_.HeadingAt(ahead) - std::atan(ClampOf(place.right_m / (kRejoinS * MaxOf(speed, 8.0)), -1.2, 1.2));
  const double across = -start_.wind_north_mps * std::sin(course) + start_.wind_east_mps * std::cos(course);
  head_wind_mps_ = MinOf(HeadWind(route_.HeadingAt(ahead)), HeadWind(route_.HeadingAt(last_leg_m_)));
  return {.along_m = place.along_m,
          .off_m = place.off_m,
          .course = course,
          .nose_deg = Degrees(course - std::asin(ClampOf(across / MaxOf(10.0, speed), -0.85, 0.85))),
          .bend_dps = Degrees(route_.BendAt(ahead) * speed)};
}

double VdtRoutePilot::TurnToward(const RouteSample& sample, const Steering& steering, double limit_dps) const {
  const double error = std::remainder(steering.nose_deg - sample.heading_reference_deg, 360.0);
  return ClampOf(steering.bend_dps + kNoseGain * error, -limit_dps, limit_dps);
}

// Toward the heading of the landing once the aircraft is slow.
double VdtRoutePilot::LandingTurn(const RouteSample& sample) const {
  const double speed = Speed(sample);
  if (with_the_wind_) return HeadingRate(sample, sample.heading_deg, 6.0);
  if (!landing_yaw_deg_ || !(speed < 9.0)) return 0.0;
  return HeadingRate(sample, *landing_yaw_deg_, 6.0) * ClampOf((9.0 - speed) / 4.0, 0.0, 1.0);
}

// Fly the leg's planned speed, but never below where the wing holds the weight.
void VdtRoutePilot::SetCruiseSpeed(double speed_mps) {
  const double wanted = foundation::numeric::RoundToDigits(MaxOf(LowestWingSpeed(), speed_mps), 1);
  if (!cruise_mps_ || std::abs(wanted - *cruise_mps_) > 0.5) {
    vehicle_.SetCruiseSpeed(wanted);
    cruise_mps_ = wanted;
  }
}

double VdtRoutePilot::SpeedInCurve(const CurvedRoute::Curve& curve) const {
  return std::sqrt(kCurveShare * profile_.turn_acceleration_mps2 * curve.radius_m);
}

// On the rotors in a curve; slowly round a way that turns on the spot, but not all the way back to it.
double VdtRoutePilot::FastestAt(const Steering& steering) const {
  double fastest = std::numeric_limits<double>::infinity();
  for (const CurvedRoute::Curve& curve : route_.Curves()) {
    if (steering.along_m < curve.from_m || steering.along_m > curve.to_m) continue;
    fastest = MinOf(fastest, MaxOf(SpeedInCurve(curve), steering.off_m > kOverPadM ? descent_mps_ : kRoundCornerMps));
  }
  return fastest;
}

// Faster only little by little, and slow in time for what is ahead.
double VdtRoutePilot::RotorSpeed(const Steering& steering, double room_m, double slowest_mps) {
  const double fastest = MaxOf(rotor_mps_, MinOf(kFastestMps, rotor_mps_ + kFasterMps2 * kRouteControlS));
  rotor_mps_ = MinOf(MaxOf(slowest_mps, MinOf(fastest, StoppingSpeed(room_m))), FastestAt(steering));
  return rotor_mps_;
}

// So slowly that it goes down no faster than kSinkMps.
double VdtRoutePilot::DescentSpeedAt(double along_m) const {
  const double slope = -route_.SlopeAt(along_m);
  return slope > 0.0 ? ClampOf(kSinkMps / slope, kSlowestMps, kFastestMps) : kFastestMps;
}

// How far it is, counted as if the aircraft stopped there, to where it has to be slow: where the way goes down to the pad and
// where it goes down more steeply, and a curve too tight for the wing from which nobody gets onto it and off again in time.
double VdtRoutePilot::RoomToBrake(double along_m) const {
  double room = last_leg_m_ - along_m + BrakingDistance(descent_mps_);
  const double descent_m = route_.DescentFromM() - along_m;
  if (descent_m > 0.0) room = MinOf(room, descent_m + BrakingDistance(DescentSpeedAt(route_.DescentFromM())));
  for (const CurvedRoute::Curve& curve : route_.Curves()) {
    if (curve.to_m <= along_m || SpeedInCurve(curve) >= LowestWingSpeed() || route_.LengthM() - curve.to_m >= models::kBesidePadM) continue;
    room = MinOf(room, RoomToCurve(curve, along_m));
  }
  return room;
}

double VdtRoutePilot::RoomToCurve(const CurvedRoute::Curve& curve, double along_m) const {
  return MaxOf(0.0, curve.from_m - along_m) + BrakingDistance(SpeedInCurve(curve));
}

double VdtRoutePilot::HeadWind(double course) const {
  return -(start_.wind_north_mps * std::cos(course) + start_.wind_east_mps * std::sin(course));
}

// Over the ground, from a speed over the ground to a standstill. The stops were measured in calm air: against the wind the
// aircraft begins at a higher air speed, ends at the wind's and is carried back all the while.
double VdtRoutePilot::BrakingDistance(double speed_mps) const {
  if (!stopping_) return Quotient(speed_mps * speed_mps, 2 * profile_.return_deceleration_mps2) + 2 * speed_mps;
  const double air = speed_mps + head_wind_mps_;
  const aircraft_analysis::Stop from = stopping_->At(std::abs(air)), to = stopping_->At(std::abs(head_wind_mps_));
  const double distance = from.distance_m - to.distance_m - head_wind_mps_ * std::copysign(from.time_s, air) +
                          std::abs(head_wind_mps_) * to.time_s;
  // As VehicleTwin brakes (flight_profile.py): the measured stop, the seconds the nacelles take to stand up.
  return (distance + aircraft_analysis::kEntryS * speed_mps) / aircraft_analysis::kStopShare + aircraft_analysis::kStopShortM;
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

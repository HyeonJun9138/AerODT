#include "aerodt/solutions/aam/mission/manual_autopilot.hpp"

#include <array>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::records::Json;

namespace {

constexpr double kSpeedWithoutPlanMps = 66.878;

// What the aircraft is asked for, beside the turn it can fly (TurnLimits).
constexpr double kTurnBeginsS = 1.5;       // the bank needs this long
constexpr double kWidestCutM = 120.0;      // how far beside a corner the aircraft may pass before it slows down for it
constexpr double kSlowingDownMps2 = 0.25;  // the KP-2A has no turn left when it is asked to brake harder
constexpr double kBrakingMps2 = 0.3;
constexpr double kLookAheadM = 5000.0;     // far enough to slow down from the cruise

// The aircraft library turns a goal beside the present course into an acceleration: this much of the speed that is missing,
// each second. So the goal lies only as far beside the course as the turn needs. A goal at the end of the turn asks for a
// speed in another direction at once: it brakes, tips the rotors up and flies the aircraft into the ground.
constexpr double kSpeedGainPerS = 0.35;

// The library climbs and sinks with this much of the height that is missing, each second, and 2 m/s at most. Asked for all of
// it at once the KP-2A tips over; it does the same when it brakes in such a climb just after its rotors came forward, and
// sinking so fast it can neither turn nor slow down.
constexpr double kHeightGainPerS = 0.35;
constexpr double kClimbStepMps = 1.0;  // beyond the present climb or sink
constexpr double kSteadyClimbMps = 2.0;  // up and down
constexpr double kClimbInTurnMps = 1.0;  // and while it turns or brakes

// Onto the route: from metres beside it to a speed towards it, from that to an acceleration.
constexpr double kDistanceGainPerS = 0.09;
constexpr double kClosingGainPerS = 0.4;
constexpr double kSteepestApproachRad = 1.2;
constexpr double kStraightToTheEndM = 150.0;
constexpr double kPassedCloseM = 1500.0;  // of the end: nearer than this the pilot takes over, a turn back would take minutes
constexpr double kTurnFlown = 0.65;  // of the turn it is asked for, the aircraft lags behind its goal: 0.9 of 1.25 m/s2 measured

// A place of the path, `[longitude, latitude, altitude, ...]`; nothing when that is not three finite numbers.
[[nodiscard]] std::optional<Geodetic> PlaceOf(const Json& point) {
  if (!point.IsList() || point.Size() < 3) return std::nullopt;
  std::array<double, 3> values{};
  for (std::size_t i = 0; i < values.size(); ++i) {
    const Json& value = point.AsList()[i];
    if (!(value.IsNumber() || value.IsBool()) || !std::isfinite(value.AsReal())) return std::nullopt;
    values[i] = value.AsReal();
  }
  return Geodetic{values[1], values[0], values[2]};
}

[[nodiscard]] LocalPosition Between(const LocalPosition& from, const LocalPosition& to, double share) {
  return {from.north_m + (to.north_m - from.north_m) * share, from.east_m + (to.east_m - from.east_m) * share,
          from.down_m + (to.down_m - from.down_m) * share};
}

[[nodiscard]] double GroundDistance(const LocalPosition& from, const LocalPosition& to) {
  return Hypot(to.north_m - from.north_m, to.east_m - from.east_m);
}

// How far along a piece a place is, as a share of its length: below 0 before it, over 1 past it.
[[nodiscard]] double ShareAlong(const LocalPosition& place, const ManualAutopilot::Segment& segment) {
  const double north = segment.to.north_m - segment.from.north_m;
  const double east = segment.to.east_m - segment.from.east_m;
  return ((place.north_m - segment.from.north_m) * north + (place.east_m - segment.from.east_m) * east) /
         (segment.length_m * segment.length_m);
}

[[nodiscard]] double Bearing(const LocalPosition& from, const LocalPosition& to) {
  return std::atan2(to.east_m - from.east_m, to.north_m - from.north_m);
}

[[nodiscard]] double Wrap(double angle_rad) { return std::remainder(angle_rad, 2 * kPi); }

// The speed over the ground with which a turn of this angle passes its corner closely enough.
[[nodiscard]] double TurnSpeed(const TurnLimits& turn, double angle_rad, double wanted_mps) {
  const double half = MinOf(std::abs(angle_rad), 3.0) / 2;
  const double cut = 1 / std::cos(half) - 1;  // of a turn with a radius of one
  if (cut * wanted_mps * wanted_mps <= kWidestCutM * turn.acceleration_mps2) return wanted_mps;
  return MinOf(wanted_mps, MaxOf(turn.slowest_mps, std::sqrt(kWidestCutM * turn.acceleration_mps2 / cut)));
}

// How long before its corner a turn begins.
[[nodiscard]] double TurnBegin(const TurnLimits& turn, double angle_rad, double speed_mps) {
  const double radius_m = speed_mps * speed_mps / turn.acceleration_mps2;
  return radius_m * std::tan(MinOf(std::abs(angle_rad), kPi / 2) / 2) + speed_mps * kTurnBeginsS;
}

// The speed that a turn has in the middle when the aircraft comes to it faster than it should be flown.
[[nodiscard]] double SpeedInTurn(const ManualAutopilot::Corner& corner, double speed_mps, double turn_mps) {
  if (speed_mps <= turn_mps) return speed_mps;
  const double slower = 1 - 2 * kSlowingDownMps2 * std::abs(corner.angle_rad) / corner.limits.acceleration_mps2;
  return std::sqrt((speed_mps * speed_mps + MaxOf(turn_mps * turn_mps, speed_mps * speed_mps * slower)) / 2);
}

// How the aircraft moves over the ground. A sample that says nothing of it flies along its nose.
struct Track {
  double course_rad{};
  double speed_mps{};
};
[[nodiscard]] Track TrackOf(const AircraftMotion& motion) {
  const double speed = Hypot(motion.velocity_ned_mps[0], motion.velocity_ned_mps[1]);
  if (!(speed > 1)) return {Radians(motion.heading_deg), motion.speed_mps};
  return {std::atan2(motion.velocity_ned_mps[1], motion.velocity_ned_mps[0]), speed};
}

// Whether a place lies so far inside of the turn towards it, flown at this speed, that the aircraft would fly round it.
[[nodiscard]] bool InsideTurn(const TurnLimits& turn, double speed_mps, double off_course_rad, double distance_m, double near_m) {
  const double radius_m = speed_mps * speed_mps / (turn.acceleration_mps2 * kTurnFlown);
  return Hypot(distance_m * std::cos(off_course_rad), distance_m * std::abs(std::sin(off_course_rad)) - radius_m) <
         radius_m - near_m;
}

// The height goal that asks for no more climb or sink than the aircraft can fly now.
[[nodiscard]] double WithinReach(double down_m, double here_down_m, double sinking_mps, double most_mps) {
  const double wanted_mps = kHeightGainPerS * (down_m - here_down_m);
  const double next_mps = ClampOf(wanted_mps, sinking_mps - kClimbStepMps, sinking_mps + kClimbStepMps);
  const double asked_mps = ClampOf(next_mps, -most_mps, most_mps);
  return asked_mps == wanted_mps ? down_m : here_down_m + asked_mps / kHeightGainPerS;
}

// The hardest turn the aircraft is asked for now. Speed and height come before it.
[[nodiscard]] double TurnAllowed(const TurnLimits& turn, const AircraftMotion& motion, double airspeed_mps, double below_m) {
  const double fast = ClampOf((airspeed_mps - .85 * turn.slowest_mps) / (.1 * turn.slowest_mps), .3, 1);
  // Lower than it should be and still sinking: out of the turn until the height comes back.
  const double sinking = below_m > 3 ? ClampOf(1.5 - motion.velocity_ned_mps[2], 0, 1) : 1.0;
  return turn.acceleration_mps2 * fast * sinking;
}

}  // namespace

ManualAutopilot::ManualAutopilot(const Json& plan, const Geodetic& origin, const TurnLimits& turn)
    : origin_(origin), turn_(turn) {
  if (const Json* const request = plan.Find("request")) {
    if (const Json* const weather = request->Find("flight_weather"); weather && weather->Truthy()) {
      const auto wind = engine::contracts::FlightWeather::FromRecord(*weather);
      wind_north_mps_ = wind.wind_north_mps;
      wind_east_mps_ = wind.wind_east_mps;
    }
  }
  const Json* const legs = plan.Find("legs");
  if (!legs) return;
  for (const Json& leg : legs->AsList()) {
    const Json* const stage = leg.Find("stage");
    if (!stage || !stage->IsText() || (stage->AsText() != "climb" && stage->AsText() != "cruise")) continue;
    const Json* const path = leg.Find("path");
    if (!path || !path->Truthy()) continue;
    const Json* const speed = leg.Find("speed_mps");
    std::optional<Geodetic> before;
    for (const Json& point : path->AsList()) {
      const std::optional<Geodetic> place = PlaceOf(point);
      if (before && place) {
        Segment segment{LocalPositionOf(*before, origin_), LocalPositionOf(*place, origin_), 0.0, 0.0};
        segment.length_m = GroundDistance(segment.from, segment.to);
        if (segment.length_m > 1) {
          segment.speed_mps = speed && speed->Truthy() ? speed->AsReal() : kSpeedWithoutPlanMps;
          segments_.push_back(segment);
        }
      }
      before = place;
    }
  }
}

const char* ManualAutopilot::Refusal(const AircraftMotion* last) const {
  if (segments_.empty()) return "추종할 순항 항로가 없습니다";
  if (!last || !last->airborne || last->tilt_deg < 85 || last->speed_mps < 28) {
    return "고정익 순항 중 28 m/s 이상에서 AP를 켜세요";
  }
  return nullptr;
}

void ManualAutopilot::Engage(const AircraftMotion* last) {
  if (const char* const refusal = Refusal(last)) throw std::invalid_argument(refusal);
  const LocalPosition here = LocalPositionOf(last->position, origin_);
  const double heading = Radians(last->heading_deg);
  const double forward_north = std::cos(heading);
  const double forward_east = std::sin(heading);
  struct Candidate {
    double score;  // lower is better; the first of equals
    std::size_t index;
    double distance_m;
  };
  std::optional<Candidate> best;
  for (std::size_t index = 0; index < segments_.size(); ++index) {
    const Segment& segment = segments_[index];
    const double share = ShareAlong(here, segment);
    const double alignment = ((segment.to.north_m - segment.from.north_m) * forward_north +
                              (segment.to.east_m - segment.from.east_m) * forward_east) /
                             segment.length_m;
    if (share > 1 && alignment > 0) continue;  // behind the aircraft
    const LocalPosition nearest = Between(segment.from, segment.to, ClampOf(share, 0, 1));
    const double distance = Hypot(here.north_m - nearest.north_m, here.east_m - nearest.east_m);
    const double score = Power(distance, 2) + Power(here.down_m - nearest.down_m, 2) + 40000 * (1 - alignment);
    if (!best || score < best->score) best = Candidate{score, index, distance};
  }
  if (!best) throw std::invalid_argument("순항 항로를 이미 통과했습니다. 수동 접근하세요");
  if (best->distance_m > 2000) throw std::invalid_argument("항로 2 km 이내에서 AP를 켜세요");
  index_ = best->index;
  Assume(true, "NAV / ALT / SPEED, 계획 추종");
}

void ManualAutopilot::Disable(std::string reason) { Assume(false, std::move(reason)); }

void ManualAutopilot::Assume(bool enabled, std::string reason) {
  enabled_ = enabled;
  reason_ = std::move(reason);
}

const char* ManualAutopilot::ReasonToLetGo(const AircraftMotion& last, const PilotInput& pilot) {
  if (pilot.flight_mode != models::NameOf(FlightMode::kFixedWing) ||
      MaxOf(MaxOf(std::abs(pilot.pitch), std::abs(pilot.roll)), std::abs(pilot.yaw)) > kStickRelease) {
    return "직접 조종 입력, AP 해제";
  }
  if (!last.airborne || last.speed_mps < 25) return "저속 또는 지상, AP 해제";
  return nullptr;
}

std::optional<PilotGuidanceGoal> ManualAutopilot::Update(const AircraftMotion& last, const PilotInput& pilot) {
  if (!enabled_) return std::nullopt;
  if (const char* const reason = ReasonToLetGo(last, pilot)) {
    Disable(reason);
    return std::nullopt;
  }
  const LocalPosition here = LocalPositionOf(last.position, origin_);
  const Track track = TrackOf(last);
  // On to the next piece where the turn has to begin, so that it ends on that piece.
  for (; index_ + 1 < segments_.size(); ++index_) {
    const Corner corner = CornerAfter(index_);
    const double turn_mps = TurnSpeed(corner.limits, corner.angle_rad, RouteSpeed(track.course_rad));
    const double left_m = (1 - ShareAlong(here, segments_[index_])) * segments_[index_].length_m;
    if (left_m > TurnBegin(corner.limits, corner.angle_rad, SpeedInTurn(corner, track.speed_mps, turn_mps))) break;
  }
  const Segment& current = segments_.at(index_);
  const double share = ShareAlong(here, current);
  const bool last_piece = index_ + 1 == segments_.size();
  const double end_reached_m = MaxOf(150, last.speed_mps * 8);
  const double left_m = GroundDistance(here, current.to);
  const double end_beside_rad = Wrap(Bearing(here, current.to) - track.course_rad);
  const bool behind = std::abs(end_beside_rad) > kPi / 2;
  const auto flown_round = [&](double mps) { return InsideTurn(turn_, mps, end_beside_rad, left_m, end_reached_m / 2); };
  const bool passed_close = share > 1 && left_m < kPassedCloseM && (behind || flown_round(track.speed_mps));
  if (last_piece && (left_m < end_reached_m || passed_close)) {
    Disable("접근 구간, 수동 조종 및 PSU 지시 확인");
    return std::nullopt;
  }

  // Along the piece, or right at the end of the route when there is no piece left to come back to it on. Far past the
  // end it turns back; an end inside of its turn it could circle for ever, so it first flies on until it can reach it.
  double along = Bearing(current.from, current.to);
  double beside_m =
      (here.east_m - current.from.east_m) * std::cos(along) - (here.north_m - current.from.north_m) * std::sin(along);
  bool straight_on = false;
  bool slow = false;
  const double widest_m = MaxOf(kStraightToTheEndM, current.length_m * (1 - share) / 4);
  if (last_piece && (share > 1 || std::abs(beside_m) > widest_m)) {
    along = Bearing(here, current.to);
    beside_m = 0;
    straight_on = share > 1 && behind && flown_round(track.speed_mps);
    // No faster again before it could reach the end at that speed too.
    slow = share > 1 && flown_round(MaxOf(track.speed_mps, RouteSpeed(along)));
  }
  const double off_course = Wrap(track.course_rad - along);
  const double route_mps = slow ? OverTheGround(track.course_rad, -off_course).slowest_mps : SpeedAt(share, along, off_course);
  const double speed_mps = MaxOf(route_mps, track.speed_mps - kBrakingMps2 / kSpeedGainPerS);
  const double down_m = HeightAt(here, share, last.speed_mps);

  // Towards the piece as fast as the turn onto it can still be flown, and then along it.
  const double airspeed_mps =
      Hypot(track.speed_mps * std::cos(track.course_rad) - wind_north_mps_,
            track.speed_mps * std::sin(track.course_rad) - wind_east_mps_);
  const double turn_mps2 = TurnAllowed(turn_, last, airspeed_mps, here.down_m - down_m);
  const double distance_m = std::abs(beside_m);
  const double closing_mps = MinOf(MinOf(kDistanceGainPerS * distance_m, std::sqrt(turn_.acceleration_mps2 * distance_m)),
                                   track.speed_mps * std::sin(kSteepestApproachRad));
  double wanted_mps2 = kClosingGainPerS * (std::copysign(closing_mps, -beside_m) - track.speed_mps * std::sin(off_course));
  // Flying back: turn round first.
  if (std::abs(off_course) > kPi / 2) wanted_mps2 = std::copysign(turn_.acceleration_mps2, -off_course);
  wanted_mps2 = straight_on ? 0.0 : ClampOf(wanted_mps2, -turn_mps2, turn_mps2);
  const double beside_course = std::asin(ClampOf(wanted_mps2 / (kSpeedGainPerS * MaxOf(track.speed_mps, 20)), -.5, .5));
  const bool steady = std::abs(wanted_mps2) < .2 && track.speed_mps < speed_mps + .5;
  const double climb_mps = steady ? kSteadyClimbMps : kClimbInTurnMps;
  return PilotGuidanceGoal{FloorModulo(Degrees(track.course_rad + beside_course), 360.0),
                           WithinReach(down_m, here.down_m, last.velocity_ned_mps[2], climb_mps), speed_mps};
}

TurnLimits ManualAutopilot::OverTheGround(double from_rad, double angle_rad) const {
  // The wind from behind takes away from the speed the wing has: over the ground the turn is that much faster.
  const double wind_rad = Wrap(std::atan2(wind_east_mps_, wind_north_mps_) - from_rad);
  const bool from_behind = wind_rad * angle_rad > 0 && std::abs(wind_rad) < std::abs(angle_rad);  // somewhere in the turn
  const double most = from_behind ? 1.0 : MaxOf(std::cos(wind_rad), std::cos(wind_rad - angle_rad));
  return {turn_.acceleration_mps2, turn_.slowest_mps + Hypot(wind_north_mps_, wind_east_mps_) * MaxOf(0, most)};
}

ManualAutopilot::Corner ManualAutopilot::CornerAfter(std::size_t index) const {
  const double before = Bearing(segments_[index].from, segments_[index].to);
  const double angle = Wrap(Bearing(segments_[index + 1].from, segments_[index + 1].to) - before);
  return {angle, OverTheGround(before, angle)};
}

double ManualAutopilot::RouteSpeed(double course_rad) const {
  // A plan may ask for a cruise in which the aircraft can neither turn nor sink safely.
  return MaxOf(segments_[index_].speed_mps, OverTheGround(course_rad, 0).slowest_mps);
}

double ManualAutopilot::SpeedAt(double share, double along_rad, double off_course_rad) const {
  const Segment& current = segments_[index_];
  const double route_mps = RouteSpeed(along_rad + off_course_rad);
  // The turn it is in.
  double speed_mps = TurnSpeed(OverTheGround(along_rad + off_course_rad, -off_course_rad), off_course_rad, route_mps);
  double ahead_m = current.length_m * (1 - share);
  for (std::size_t i = index_; i + 1 < segments_.size() && ahead_m < kLookAheadM; ++i) {
    const Corner corner = CornerAfter(i);
    const double turn_mps = TurnSpeed(corner.limits, corner.angle_rad, route_mps);
    const double room_m = MaxOf(0, ahead_m - TurnBegin(corner.limits, corner.angle_rad, turn_mps));
    speed_mps = MinOf(speed_mps, std::sqrt(turn_mps * turn_mps + 2 * kSlowingDownMps2 * room_m));
    ahead_m += segments_[i + 1].length_m;
  }
  return speed_mps;
}

double ManualAutopilot::HeightAt(const LocalPosition& here, double share, double speed_mps) const {
  // The height of the route a little ahead, also behind its next corners.
  double ahead_m = MaxOf(100, MinOf(400, speed_mps * 4));
  share = ClampOf(share, 0, 1);
  std::size_t index = index_;
  for (; index + 1 < segments_.size(); ++index) {
    const double remaining_m = segments_[index].length_m * (1 - share);
    if (ahead_m <= remaining_m) break;
    ahead_m -= remaining_m;
    share = 0;
  }
  const Segment& reached = segments_[index];
  const double down_m = Between(reached.from, reached.to, MinOf(1, share + ahead_m / reached.length_m)).down_m;
  // Above a climb it stays where it is until the climb has come up to it.
  const double top_m = segments_[index_].to.down_m;
  return top_m < segments_[index_].from.down_m && here.down_m < down_m ? MaxOf(MinOf(here.down_m, down_m), top_m) : down_m;
}

AutopilotState ManualAutopilot::State() const {
  if (!enabled_) return {false, std::nullopt, std::nullopt, reason_};
  const Segment& current = segments_.at(index_);
  return {true, RouteSpeed(Bearing(current.from, current.to)), static_cast<std::int64_t>(index_) + 2, reason_};
}

}  // namespace aerodt::solutions::aam::mission

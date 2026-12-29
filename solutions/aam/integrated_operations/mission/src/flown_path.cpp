#include "aerodt/solutions/aam/mission/flown_path.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>
#include <optional>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using engine::contracts::Geodetic;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Radians;
using models::FlightStage;

constexpr double kStepS = 0.5;
constexpr double kNotedEveryS = 2.0;
constexpr double kInfinity = std::numeric_limits<double>::infinity();

// The rules of route_pilot.cpp that are not in the policy.
constexpr double kLiftMps = 2.0;
constexpr double kNoseDegps = 10.0;
constexpr double kPreviewS = 7.0;
constexpr double kLeastPreviewM = 60.0;
constexpr double kMostPreviewM = 360.0;
constexpr double kBeyondPreviewM = 560.0;
constexpr double kSideDampingS = 3.0;
constexpr double kPreviewInDescentS = 6.0;
constexpr double kLeastPreviewInDescentM = 35.0;
constexpr double kMostPreviewInDescentM = 70.0;
constexpr double kSideDampingInDescentS = 1.5;
constexpr double kVerticalMps2 = 0.5;
constexpr double kGravityMps2 = 9.80665;
constexpr double kLevelOffMps2 = 0.3;
constexpr double kCatchUpWhileSlowingMps = 0.5;
constexpr double kReverseWithinS = 10.0;
constexpr double kOnTheRotorsMps = 6.0;  // above the recovery speed: a corner of a model that turns by its angle only
constexpr double kBendTakesWingRad = 0.14;
constexpr double kGainsMps2 = 0.8;
constexpr double kRotorsUpS = 9.0;
constexpr double kKeepsWithinMps = 0.5;
// The tilt of its rotors tells what it is about, from flown days: one that goes over to its wing has more than these. So much
// faster than where its wing recovers it has less than 20 on its way to the descent, and 22 to 25 in a bend on its rotors.
constexpr double kUprightDeg = 10.0;
constexpr double kWellAboveMps = 8.0;
constexpr double kComesUpDeg = 20.0;
constexpr double kCarriedDeg = 35.0;
constexpr double kSteepDown = 0.05;  // of the way
constexpr double kSlowsMps = 1.0;    // below the speed at which the rotors carry it: it becomes slower already

// What its controller adds, from flown days.
constexpr double kSpinUpS = 8.0;    // on the pad, before it leaves the ground
constexpr double kLiftEndsS = 3.6;  // the last metres of a take-off and until it stands at the top
constexpr double kSlowEndS = 7.0;   // of them the ones over the last 6.7 m
constexpr double kSlowEndM = 6.7;
constexpr double kNoseSettlesS = 4.5;
constexpr double kStopSettlesS = 3.0;
constexpr double kGroundSettlesS = 7.0;      // the last metres of a landing, and until it stands
constexpr double kBrakesOnASlopeMps2 = 1.1;  // as the pilot reckons it
constexpr double kStandsMps = 2.0;           // slower than this it waits
constexpr double kTakesUpS = 5.0;            // until an arrival that waited or came to its bay goes on
constexpr double kClosesInPerS = 0.17;       // the last metres to a stop: a share of what is left
constexpr double kClosingLagS = 4.0;

constexpr double kSamePlaceM = 2.0;
constexpr double kColumnM = 1.0;  // a leg that goes less than this to the side is straight up or down
constexpr double kClimbsM = 1.0;
constexpr double kOnTheArcM = 60.0;  // as far aside it still flies round its corner
constexpr double kBesideItsWayM = 5.0;
constexpr double kFliesAlongDeg = 10.0;      // back on its way, and no longer across it
constexpr double kComesBackWithinS = 120.0;  // nobody is farther beside its way than that
constexpr double kFollowsInS = 2.5;          // the aircraft, what its pilot asks for
constexpr double kStraightToTheEndM = 80.0;  // of a leg of the descent that ends with a stop
constexpr double kLeastSlowingMps2 = 0.1;

struct Place {
  double north_m{};
  double east_m{};
  double up_m{};
};
struct Leg {
  Place from;
  Place to;
  FlightStage stage{};
  double speed_mps{};
  double length_m{};
  // The height it is planned at along the leg. They stay as they are when only the rest of the leg is left.
  double begins_up_m{};
  double rises_per_m{};
  // A leg of the descent that goes up, or level as far as the bay: flown at another speed than the ones down, to a stop at its
  // end. It stays one when the aircraft has the height already.
  bool climbs_in_descent{};
  [[nodiscard]] bool OnTheWing() const { return stage == FlightStage::kClimb || stage == FlightStage::kCruise; }
  [[nodiscard]] bool IsColumn() const { return length_m < kColumnM; }
  [[nodiscard]] double Rise() const { return to.up_m - from.up_m; }
  [[nodiscard]] bool LeadsDown() const { return begins_up_m - to.up_m > kClimbsM; }
  [[nodiscard]] GroundVector Heads() const { return {to.north_m - from.north_m, to.east_m - from.east_m}; }
  [[nodiscard]] double HeadingDeg() const {
    return std::atan2(to.east_m - from.east_m, to.north_m - from.north_m) * 180.0 / std::numbers::pi;
  }
};

// How the pilot takes a corner between two legs on the wing.
struct Corner {
  double speed_mps{kInfinity};
  double radius_m{};
  double tangent_m{};
  bool rotors{};
  double angle{};
  double side{1.0};  // 1 to the right
  double wing_mps{};  // the slowest it is flown on the wing, over the ground
  [[nodiscard]] bool Stops() const { return rotors && radius_m == 0.0; }
  [[nodiscard]] bool IsArc() const { return radius_m > 0.0 && tangent_m > 0.0 && angle > 0.0; }
  // Of the two legs, for every metre flown on the arc.
  [[nodiscard]] double Shortcut() const { return tangent_m / (radius_m * angle / 2.0); }
  // On the arc where `from_m` along the leg is left to the corner, or gone since: `leg` leads away from the corner, backwards
  // for the one before.
  [[nodiscard]] Place OnTheArc(const Place& at, double north, double east, double turning_side, double from_m,
                               double up_m) const {
    const double turned = (1.0 - from_m / tangent_m) * angle / 2.0;
    const double back_m = tangent_m - radius_m * std::sin(turned), aside_m = turning_side * radius_m * (1.0 - std::cos(turned));
    return {at.north_m + north * back_m - east * aside_m, at.east_m + east * back_m + north * aside_m, up_m};
  }
};

[[nodiscard]] double Angle(const Leg& in, const Leg& out) {
  const double lengths = in.length_m * out.length_m;
  if (!in.OnTheWing() || !out.OnTheWing() || lengths <= 1.0) return 0.0;
  const double along = (in.to.north_m - in.from.north_m) * (out.to.north_m - out.from.north_m) +
                       (in.to.east_m - in.from.east_m) * (out.to.east_m - out.from.east_m);
  return std::acos(std::clamp(along / lengths, -1.0, 1.0));
}

// `CaptureSpeed` of the pilot: closing in with room for the answer of the aircraft and for the braking.
[[nodiscard]] double ClosingSpeed(double left_m, double brake_mps2, double lag_s) {
  const double lag = brake_mps2 * lag_s;
  return std::sqrt(lag * lag + 2.0 * brake_mps2 * std::max(0.0, left_m)) - lag;
}
[[nodiscard]] double SpeedBefore(double then_mps, double brake_mps2, double left_m) {
  return std::sqrt(then_mps * then_mps + 2.0 * brake_mps2 * std::max(0.0, left_m));
}
[[nodiscard]] double Turned(double from_deg, double to_deg) { return std::abs(std::remainder(to_deg - from_deg, 360.0)); }

class Flight {
 public:
  // `legs` from two before the one it is on, `first`, where it is at `here`: the corners were planned from the whole legs.
  Flight(std::vector<Leg> legs, std::size_t first, const Place& here, const GroundVector& flies_mps, const PilotPolicy& policy,
         const models::EtaPerformance& timing, const GroundVector& wind_mps, double horizon_s)
      : legs_(std::move(legs)),
        first_(first),
        policy_(policy),
        timing_(timing),
        turns_(timing.corners),
        wind_mps_(wind_mps),
        flies_mps_(flies_mps),
        horizon_s_(horizon_s) {
    for (std::size_t at = 0; at < legs_.size(); ++at) {
      if (legs_[at].OnTheWing()) wing_end_ = at + 1;
      legs_[at].climbs_in_descent = legs_[at].stage == FlightStage::kDescent && legs_[at].Rise() > kClimbsM;
      legs_[at].begins_up_m = legs_[at].from.up_m;
      legs_[at].rises_per_m = legs_[at].Rise() / std::max(legs_[at].length_m, kColumnM);
    }
    reversal_mps_ = std::max(policy.reverse_speed_mps, policy.wing_recover_mps + (wing_end_ ? Behind(legs_[wing_end_ - 1]) : 0.0) + 4.0);
    reversal_m_ = reversal_mps_ * policy.reverse_transition_s + policy.reverse_margin_m;
    corners_.resize(legs_.size() + 1);
    for (std::size_t at = 1; at < legs_.size(); ++at) {
      const Leg &in = legs_[at - 1], &out = legs_[at];
      corners_[at].angle = Angle(in, out);
      const double across = (in.to.north_m - in.from.north_m) * (out.to.east_m - out.from.east_m) -
                            (in.to.east_m - in.from.east_m) * (out.to.north_m - out.from.north_m);
      corners_[at].side = across >= 0.0 ? 1.0 : -1.0;
      corners_[at].wing_mps = turns_.wing_mps + WindFromBehind(wind_mps_, in.Heads(), out.Heads());
    }
    for (std::size_t at = 1; at < legs_.size(); ++at) PlanCorner(at);
    start_ = here;
    Leg& now = legs_[first_];
    if (GoesRound(here)) return;
    comes_back_ = std::hypot(flies_mps_[0], flies_mps_[1]) < policy.wing_stall_mps && IsBeside(first_, here);
    if (!comes_back_) FliesStraight(now, here);
  }

  // Seconds and places from now on, for an aircraft that has this speed and heading.
  struct Point {
    double seconds{};
    Place place;
  };
  std::vector<Point> Fly(double down_mps, double heading_deg, const std::optional<double>& tilt_deg, bool on_the_pad) {
    const double speed_mps = std::hypot(flies_mps_[0], flies_mps_[1]);
    speed_mps_ = speed_mps;
    up_mps_ = std::abs(down_mps);
    sinks_mps_ = std::max(0.0, down_mps);
    if (turns_.budgets_braking) SeesRotors(speed_mps, tilt_deg);
    heading_deg_ = heading_deg;
    const Place here = start_;
    up_m_ = here.up_m;
    path_ = {{0.0, here}};
    if (legs_[first_].stage == FlightStage::kDescent && speed_mps < kStandsMps) Wait(here, kTakesUpS);
    if (on_the_pad) Wait(here, kSpinUpS);
    if (comes_back_) ComeBack();
    for (std::size_t at = first_; at < legs_.size() && seconds_ < horizon_s_; ++at) {
      if (legs_[at].IsColumn()) {
        FlyColumn(legs_[at]);
      } else {
        FlyLeg(at);
      }
    }
    return std::move(path_);
  }

 private:
  // Whether they stand upright, and whether it goes on them. Between two corners on its rotors it gathers speed only up to where
  // its wing recovers, and keeps it.
  void SeesRotors(double speed_mps, const std::optional<double>& tilt_deg) {
    const double keeps_mps = policy_.wing_recover_mps + Behind(legs_[first_]);
    const bool fast = speed_mps > keeps_mps + kWellAboveMps;
    upright_ = tilt_deg && *tilt_deg < (fast ? kComesUpDeg : kUprightDeg);
    on_rotors_ = std::abs(speed_mps - keeps_mps) < kKeepsWithinMps || (upright_ && speed_mps < keeps_mps) ||
                 (fast && tilt_deg && *tilt_deg < kCarriedDeg);
  }
  // The wind from behind on a leg. The speeds of the wing are speeds through the air.
  [[nodiscard]] double Behind(const Leg& leg) const { return WindFromBehind(wind_mps_, leg.Heads(), leg.Heads()); }

  // The same geometry as `PlanTurn` of the pilot: an arc that fits the passage at the point and the room its neighbours leave.
  void PlanCorner(std::size_t at) {
    Corner& corner = corners_[at];
    const Leg& in = legs_[at - 1];
    const Leg& out = legs_[at];
    if (!in.OnTheWing() || !out.OnTheWing()) return;
    const double wanted = in.speed_mps;
    if (turns_.lateral_mps2 <= 0.0) {
      constexpr double kSharp = 0.35;
      if (corner.angle > kSharp) {
        corner.speed_mps = std::min(turns_.rotor_mps, std::max(policy_.wing_recover_mps + kOnTheRotorsMps,
                                                               wanted * (1.0 - corner.angle / std::numbers::pi)));
      }
      return;
    }
    if (corner.angle <= 0.01) return;
    const auto half = [&](std::size_t place) { return std::tan(std::min(corners_[place].angle, 3.13) / 2.0); };
    const double tangent = half(at), widest = 0.8 * policy_.turn_capture_m;
    const auto room = [&](double length_m, double neighbour) {
      const double budget = 0.9 * length_m;
      const double shared = budget / (tangent + neighbour);
      if (neighbour < 1e-6) return shared;
      return std::max(shared, (budget - widest * neighbour / (std::hypot(1.0, neighbour) - 1.0)) / tangent);
    };
    const double middle = std::cos(corner.angle / 2.0);
    const double radius = std::min({std::min(widest, 0.4 * in.length_m) / (1.0 / middle - 1.0), room(in.length_m, half(at - 1)),
                                    room(out.length_m, half(at + 1))});
    const double fastest = std::sqrt(std::max(0.0, radius * turns_.lateral_mps2));
    if (fastest >= corner.wing_mps && wanted >= corner.wing_mps) {
      corner.speed_mps = std::min(wanted, fastest);
      corner.radius_m = corner.speed_mps * corner.speed_mps / turns_.lateral_mps2;
      corner.tangent_m = corner.radius_m * tangent;
      return;
    }
    corner.rotors = true;
    corner.speed_mps = 0.0;
    if (2.0 * middle <= 0.2 || radius < 1.0) return;
    corner.speed_mps = std::min({wanted, turns_.rotor_mps, fastest, radius * Radians(kNoseDegps)});
    corner.radius_m = radius;
    corner.tangent_m = radius * tangent;
  }

  // Whether it is on the arc round one of the ends of its leg already. The leg stays whole then, and it begins where it is on
  // that arc: straight on to the corner would be a longer way than the one it flies.
  bool GoesRound(const Place& here) {
    const Leg& leg = legs_[first_];
    if (!leg.OnTheWing() || leg.IsColumn()) return false;
    const double north = (leg.to.north_m - leg.from.north_m) / leg.length_m, east = (leg.to.east_m - leg.from.east_m) / leg.length_m;
    // `away` is 1 for the corner behind: the leg leads away from it.
    const auto from_corner_m = [&](const Corner& corner, const Place& at, double away) -> std::optional<double> {
      if (!corner.IsArc()) return std::nullopt;
      const double to_north = here.north_m - at.north_m, to_east = here.east_m - at.east_m;
      const double along = corner.tangent_m - away * (to_north * north + to_east * east);
      const double outwards = corner.radius_m - corner.side * (to_east * north - to_north * east);
      const double turned = std::atan2(along, outwards);
      if (turned <= 0.0 || turned > corner.angle || std::abs(std::hypot(along, outwards) - corner.radius_m) > kOnTheArcM) return std::nullopt;
      return corner.tangent_m * std::max(0.0, 1.0 - 2.0 * turned / corner.angle);
    };
    Place on_the_arc;
    if (const auto left_m = from_corner_m(corners_[first_ + 1], leg.to, -1.0)) {
      begins_m_ = leg.length_m - *left_m;
      on_the_arc = corners_[first_ + 1].OnTheArc(leg.to, -north, -east, -corners_[first_ + 1].side, *left_m, here.up_m);
    } else if (const auto gone_m = from_corner_m(corners_[first_], leg.from, 1.0)) {
      begins_m_ = *gone_m;
      on_the_arc = corners_[first_].OnTheArc(leg.from, north, east, corners_[first_].side, *gone_m, here.up_m);
    } else {
      return false;
    }
    aside_ = {here.north_m - on_the_arc.north_m, here.east_m - on_the_arc.east_m, 0.0};
    return goes_round_ = true;
  }

  // From here straight to the end of its leg.
  void FliesStraight(Leg& leg, const Place& here) {
    const double left_m = std::hypot(leg.to.north_m - here.north_m, leg.to.east_m - here.east_m);
    behind_m_ = std::max(0.0, leg.length_m - left_m);
    leg.from = here;
    leg.length_m = left_m;
  }

  // Everything but a corner on the wing and a passage down the published descent is a stop.
  [[nodiscard]] bool StopsAtTheEndOf(std::size_t at) const {
    const Leg& leg = legs_[at];
    if (at + 1 >= legs_.size()) return true;
    const Leg& next = legs_[at + 1];
    return next.IsColumn() || leg.climbs_in_descent || (!leg.OnTheWing() && next.climbs_in_descent);
  }

  // Where a place is seen from a leg: so far along it, and so far to its right.
  struct FromLeg {
    double along_m{};
    double right_m{};
  };
  [[nodiscard]] static FromLeg SeenFrom(const Leg& leg, const Place& at) {
    const double north = (leg.to.north_m - leg.from.north_m) / leg.length_m, east = (leg.to.east_m - leg.from.east_m) / leg.length_m;
    const double to_north = at.north_m - leg.from.north_m, to_east = at.east_m - leg.from.east_m;
    return {to_north * north + to_east * east, to_east * north - to_north * east};
  }

  // Whether it is beside its leg, or short of it, after it has made way for somebody for example.
  [[nodiscard]] bool IsBeside(std::size_t at, const Place& here) const {
    const Leg& leg = legs_[at];
    if (leg.IsColumn()) return false;
    const FromLeg seen = SeenFrom(leg, here);
    if (seen.along_m >= leg.length_m && (StopsAtTheEndOf(at) || corners_[at + 1].Stops())) return false;
    return seen.along_m < -kBesideItsWayM || std::abs(seen.right_m) >= kBesideItsWayM;
  }

  // Slower than its wing carries it it comes back to its way first, as its pilot steers: towards a place on the leg not far ahead
  // of it, or to the end of the leg when it is told to go over to its rotors there. Its leg may end before it is back. It goes on
  // beside the next one then. The normal way begins where it is back, or close to a stop.
  void ComeBack() {
    GroundVector flies = flies_mps_, asks = flies_mps_;
    Place here = start_;
    std::size_t at = first_;
    double from_up_m = here.up_m, whole_m = 0.0;  // its height changes evenly up to the end of its leg
    const double until_s = seconds_ + kComesBackWithinS;
    while (seconds_ < horizon_s_) {
      const FromLeg seen = SeenFrom(legs_[at], here);
      const bool stops = StopsAtTheEndOf(at) || corners_[at + 1].Stops();
      if (!stops && seen.along_m >= legs_[at].length_m - kColumnM) {
        ++at;
        from_up_m = here.up_m;
        whole_m = 0.0;
        continue;
      }
      Leg& leg = legs_[at];
      const bool wing = leg.OnTheWing();
      const double north = (leg.to.north_m - leg.from.north_m) / leg.length_m, east = (leg.to.east_m - leg.from.east_m) / leg.length_m;
      const double range_m = std::hypot(leg.to.north_m - here.north_m, leg.to.east_m - here.east_m);
      const double preview_m = wing ? std::clamp(speed_mps_ * kPreviewS, kLeastPreviewM, kMostPreviewM)
                                    : std::clamp(speed_mps_ * kPreviewInDescentS, kLeastPreviewInDescentM, kMostPreviewInDescentM);
      const double forward_mps = flies[0] * north + flies[1] * east, across_mps = flies[1] * north - flies[0] * east;
      const bool is_back = seen.along_m >= 0.0 && std::abs(seen.right_m) < kBesideItsWayM &&
                           std::abs(across_mps) <= std::max(1.0, forward_mps * std::tan(Radians(kFliesAlongDeg)));
      if (is_back || (stops && range_m < std::min(preview_m, kStraightToTheEndM)) || seconds_ >= until_s) {
        first_ = at;
        start_ = here;
        heading_deg_ = leg.HeadingDeg();
        if (is_back) {
          begins_m_ = seen.along_m;
        } else {
          FliesStraight(leg, here);
        }
        return;
      }
      const double along_m = std::clamp(seen.along_m, 0.0, leg.length_m);
      double wanted = wing ? WantedOnTheWing(at, leg.length_m - along_m, along_m) : WantedInTheDescent(leg, leg.to.up_m - from_up_m);
      if (stops) wanted = std::min({wanted, policy_.approach_gain * range_m, std::sqrt(2.0 * policy_.approach_brake_mps2 * range_m)});
      // Where it steers to, and less of what it flies across already.
      GroundVector steers{leg.to.north_m - here.north_m, leg.to.east_m - here.east_m};
      if (!wing || !reversing_) {
        const double aims_m = std::min(leg.length_m, along_m + preview_m);
        const double damped_m = across_mps * (wing ? kSideDampingS : kSideDampingInDescentS);
        steers = {leg.from.north_m + north * aims_m - here.north_m + east * damped_m,
                  leg.from.east_m + east * aims_m - here.east_m - north * damped_m};
      }
      const double steers_m = std::max(1.0, std::hypot(steers[0], steers[1]));
      if (wing && !reversing_) {
        // It flies where its nose points to, and that turns by so much in a second.
        const double asks_mps = std::hypot(asks[0], asks[1]);
        const double heads_rad = asks_mps < 1.0 ? Radians(heading_deg_) : std::atan2(asks[1], asks[0]);
        const double turns_rad = std::remainder(std::atan2(steers[1], steers[0]) - heads_rad, 2.0 * std::numbers::pi);
        if (speed_mps_ < 1.0 && std::abs(turns_rad) > Radians(kNoseDegps)) {  // the nose first
          Wait(here, std::abs(turns_rad) / Radians(kNoseDegps) + kNoseSettlesS);
          heading_deg_ = std::atan2(steers[1], steers[0]) * 180.0 / std::numbers::pi;
          asks = {0.0, 0.0};
          continue;
        }
        const double most_rad = Radians(kNoseDegps) * kStepS;
        const double to_rad = heads_rad + std::clamp(turns_rad, -most_rad, most_rad);
        const double brakes = policy_.approach_brake_mps2 * kStepS;
        const double next_mps = asks_mps + std::clamp(wanted - asks_mps, -brakes, brakes);
        asks = {next_mps * std::cos(to_rad), next_mps * std::sin(to_rad)};
        heading_deg_ = to_rad * 180.0 / std::numbers::pi;
      } else {
        // The velocity as a whole changes by so much in a second.
        const double able_mps2 = wing ? std::max(policy_.approach_brake_mps2, (reversal_mps_ - policy_.reverse_speed_mps) / kReverseWithinS)
                                      : policy_.approach_brake_mps2;
        const GroundVector change{steers[0] / steers_m * wanted - asks[0], steers[1] / steers_m * wanted - asks[1]};
        const double share = std::min(1.0, able_mps2 * kStepS / std::max(1.0e-6, std::hypot(change[0], change[1])));
        asks = {asks[0] + change[0] * share, asks[1] + change[1] * share};
      }
      for (std::size_t part = 0; part < 2; ++part) flies[part] += (asks[part] - flies[part]) * kStepS / kFollowsInS;
      speed_mps_ = std::hypot(flies[0], flies[1]);
      here.north_m += flies[0] * kStepS;
      here.east_m += flies[1] * kStepS;
      if (whole_m <= 0.0) whole_m = std::max(range_m, kColumnM);
      up_m_ = from_up_m + (leg.to.up_m - from_up_m) * std::clamp(1.0 - range_m / whole_m, 0.0, 1.0);
      here.up_m = up_m_;
      seconds_ += kStepS;
      Note(here);
    }
  }

  void Note(const Place& place, bool always = false) {
    if (always || seconds_ - path_.back().seconds >= kNotedEveryS) path_.push_back({seconds_, place});
  }
  void Wait(const Place& place, double lasts_s) {
    seconds_ += lasts_s;
    Note({place.north_m, place.east_m, up_m_}, true);
  }

  void FlyColumn(const Leg& leg) {
    const double rise = leg.to.up_m - up_m_;
    const auto comes_to = [&](double lasts_s, double up_m) {
      path_.push_back({seconds_ + lasts_s, {leg.to.north_m, leg.to.east_m, up_m}});
    };
    if (leg.stage == FlightStage::kTakeoff) {
      const double lasts_s = std::max(1.0, rise / std::min(kLiftMps, leg.speed_mps) + kLiftEndsS);
      if (lasts_s > kSlowEndS && rise > kSlowEndM) comes_to(lasts_s - kSlowEndS, leg.to.up_m - kSlowEndM);
      seconds_ += lasts_s;
    } else if (leg.stage == FlightStage::kLanding) {
      seconds_ += std::abs(rise) / policy_.landing_rate_mps + kGroundSettlesS;
    } else {
      seconds_ += std::abs(rise) / (rise > 0.0 ? policy_.climb_rate_mps : policy_.descent_rate_mps) + 2.0;
    }
    up_m_ = leg.to.up_m;
    comes_to(0.0, up_m_);
    speed_mps_ = up_mps_ = 0.0;
  }

  // The speed from which a slower place ahead is still reached in time, as the pilot reckons it.
  double Before(double then_mps, double left_m, double up_there_m) const {
    const double level = SpeedBefore(then_mps, policy_.approach_brake_mps2, left_m);
    const double able_mps2 =
        turns_.budgets_braking ? policy_.approach_brake_mps2 : std::max(policy_.approach_brake_mps2, kBrakesOnASlopeMps2);
    const double down =
        then_mps * then_mps + 2.0 * able_mps2 * std::max(0.0, left_m) - 2.0 * kGravityMps2 * std::max(0.0, up_m_ - up_there_m);
    const double slowest = std::max(then_mps, reversal_mps_);
    return std::min(level, std::sqrt(std::max(down, slowest * slowest)));
  }

  // What the pilot wants on the wing, with `left_m` to the end of leg `at` and `along_m` behind it.
  double WantedOnTheWing(std::size_t at, double left_m, double along_m) {
    const Leg& leg = legs_[at];
    const double brake = policy_.approach_brake_mps2;
    double stopping_m = left_m;
    for (std::size_t next = at + 1; next < wing_end_; ++next) stopping_m += legs_[next].length_m;
    stopping_m_ = stopping_m;
    if (!reversing_ && stopping_m < reversal_m_ && speed_mps_ <= reversal_mps_ &&
        (seconds_ <= 0.0 || !LevelsOffFirst(leg) || stopping_m < timing_.to_the_rotors->levels_off_m)) {
      reversing_ = true;
      // Seen on the way it may have been told so a while ago, but it has not answered yet.
      told_s_ = seconds_;
      if (timing_.to_the_rotors && seconds_ <= 0.0) {
        const double usually_m = LevelsOffFirst(leg) ? timing_.to_the_rotors->levels_off_m : reversal_m_ - ComesFasterM();
        told_s_ = -std::clamp((usually_m - stopping_m) / std::max(speed_mps_, 1.0), 0.0, std::max(0.0, timing_.to_the_rotors->answers_in_s - 1.0));
      }
    }
    if (reversing_) return std::min(policy_.reverse_speed_mps, leg.speed_mps);
    double wanted =
        std::min(leg.speed_mps, Before(reversal_mps_, stopping_m - reversal_m_ + ComesFasterM(), legs_[wing_end_ - 1].to.up_m));
    double rotor_corner_m = kInfinity;
    double wing_bend_m = kInfinity;  // to where its arc begins, 0 within one
    double bend_mps = turns_.wing_mps;  // the slowest it is flown there on the wing
    double there_m = left_m;
    const double horizon_m = leg.speed_mps * leg.speed_mps / (2.0 * brake) + kBeyondPreviewM;
    for (std::size_t next = at + 1; next < wing_end_ && there_m < horizon_m; there_m += legs_[next].length_m, ++next) {
      const Corner& corner = corners_[next];
      if (corner.speed_mps == kInfinity) continue;
      if (corner.rotors) {
        rotor_corner_m = std::min(rotor_corner_m, there_m - corner.tangent_m);
      } else if (corner.angle > kBendTakesWingRad && std::max(0.0, there_m - corner.tangent_m) < wing_bend_m) {
        wing_bend_m = std::max(0.0, there_m - corner.tangent_m);
        bend_mps = corner.wing_mps;
      }
      if (corner.Stops()) {
        wanted = std::min(wanted, ClosingSpeed(there_m, brake, turns_.braking_response_s));
        continue;
      }
      const double preview_m = std::clamp(speed_mps_ * kPreviewS, kLeastPreviewM, kMostPreviewM);
      const double lead_m = corner.rotors || corner.radius_m == 0.0
                                ? std::max(corner.tangent_m, preview_m) + speed_mps_ * turns_.braking_response_s
                                : corner.tangent_m + speed_mps_ * kSideDampingS;
      wanted = std::min(wanted, Before(corner.speed_mps, there_m - lead_m, legs_[next].from.up_m));
    }
    // On its last leg on the wing it gathers speed as soon as it has the corner behind it.
    if (const Corner& behind = corners_[at]; at + 1 < wing_end_ && behind.speed_mps != kInfinity && !behind.Stops()) {
      const double from_corner_m = along_m + (at == first_ ? behind_m_ : 0.0);
      if (!behind.rotors && behind.angle > kBendTakesWingRad && from_corner_m < behind.tangent_m) {
        wing_bend_m = 0.0;
        bend_mps = behind.wing_mps;
      }
      wanted =
          std::min(wanted, SpeedBefore(behind.speed_mps, brake, from_corner_m - behind.tangent_m - speed_mps_ * kSideDampingS));
    }
    // Too slow for a bend on the wing it is carried round by its rotors.
    const double at_the_bend_mps = std::min(wanted, speed_mps_ + kGainsMps2 * wing_bend_m / std::max(speed_mps_, 1.0));
    const bool too_slow = turns_.lateral_mps2 > 0.0 && speed_mps_ < bend_mps && at_the_bend_mps < bend_mps &&
                          wing_bend_m < speed_mps_ * kRotorsUpS;
    const double from_behind = Behind(leg);
    const double wing_mps = turns_.wing_mps + from_behind;
    // One that keeps room to brake asks for its rotors while it brakes. The others stay on the wing until they are slow.
    const bool brakes = turns_.budgets_braking && wanted < wing_mps && wanted < speed_mps_;
    // Between two corners on the rotors there is no use in tilting forward and back again.
    const bool slow = too_slow || wanted < policy_.wing_stall_mps + from_behind || brakes;
    bool short_gap = false;
    if (turns_.budgets_braking && (on_rotors_ || slow || speed_mps_ <= turns_.rotor_mps)) {
      const auto between = [&](double low_mps) {
        return std::max(0.0, wing_mps * wing_mps - low_mps * low_mps) / (2.0 * brake);
      };
      const double up_m = between(turns_.rotor_mps);
      short_gap = rotor_corner_m < 2.0 * up_m || stopping_m < up_m + between(reversal_mps_) + reversal_m_;
    }
    if (short_gap) wanted = std::min(wanted, policy_.wing_recover_mps + from_behind);
    if (slow || short_gap) {
      on_rotors_ = true;
    } else if (wanted > policy_.wing_recover_mps + from_behind && (!turns_.budgets_braking || wanted > speed_mps_)) {
      on_rotors_ = upright_ = false;
    }
    return wanted;
  }

  // So far behind the place where it should be slow it still is a little faster.
  double ComesFasterM() const { return timing_.to_the_rotors ? speed_mps_ * timing_.to_the_rotors->decides_in_s : 0.0; }
  bool LevelsOffFirst(const Leg& leg) const {
    return timing_.to_the_rotors && timing_.to_the_rotors->levels_off_m > 0.0 && leg.Rise() < -kSteepDown * leg.length_m;
  }

  double WantedInTheDescent(const Leg& leg, double rise_m) const {
    if (leg.climbs_in_descent) return std::min(policy_.reverse_speed_mps, leg.speed_mps);
    const double wanted = std::min(policy_.approach_horizontal_speed_mps, leg.speed_mps);
    return rise_m < -kClimbsM ? std::min(wanted, policy_.descent_rate_mps * leg.length_m / -rise_m) : wanted;
  }

  // Down on the wing as its pilot flies it: along the line of its leg, and at once when the leg is level. The aircraft takes its
  // time to gather that rate, so it comes to the line from above.
  void Sink(const Leg& leg, double along_m, double wanted_mps) {
    const auto back = [&](double off_m) { return std::min(policy_.wing_altitude_gain * off_m, std::sqrt(2.0 * kLevelOffMps2 * off_m)); };
    const double to_go_m = std::max(0.0, up_m_ - leg.to.up_m);
    double sinks_mps = std::min(policy_.climb_rate_mps, reversing_ ? std::min(policy_.approach_gain * to_go_m, back(to_go_m)) : back(to_go_m));
    if (leg.LeadsDown() && !reversing_) {
      const double above_m = up_m_ - (leg.begins_up_m + leg.rises_per_m * along_m);
      const double back_mps = std::copysign(back(std::abs(above_m)), above_m);
      const double catches_up_mps = wanted_mps < speed_mps_ ? std::min(back_mps, kCatchUpWhileSlowingMps) : back_mps;
      sinks_mps = std::clamp(-leg.rises_per_m * speed_mps_ + catches_up_mps, 0.0, sinks_mps);
    }
    // One that keeps room to brake sinks slowly as long as it is fast.
    if (const double slow_mps = std::max(policy_.reverse_speed_mps, policy_.wing_recover_mps + 4.0);
        turns_.budgets_braking && speed_mps_ > slow_mps && wanted_mps < turns_.wing_mps) {
      sinks_mps = std::min(sinks_mps, policy_.descent_rate_mps * slow_mps * slow_mps / (speed_mps_ * speed_mps_));
    }
    sinks_mps_ += std::clamp(sinks_mps - sinks_mps_, -kVerticalMps2 * kStepS, kVerticalMps2 * kStepS);
    up_m_ = std::max(leg.to.up_m, up_m_ - sinks_mps_ * kStepS);
  }

  void FlyLeg(std::size_t at) {
    const Leg& leg = legs_[at];
    const Leg* const next = at + 1 < legs_.size() ? &legs_[at + 1] : nullptr;
    const bool wing = leg.OnTheWing();
    const double heading_deg = leg.HeadingDeg();
    if (wing && speed_mps_ < 1.0 && (at == first_ || legs_[at - 1].IsColumn()))  // the nose first
      Wait(leg.from, Turned(heading_deg_, heading_deg) / kNoseDegps + kNoseSettlesS);
    heading_deg_ = heading_deg;
    const double from_up_m = up_m_;
    const double rise_m = leg.to.up_m - from_up_m;
    const bool sinks = wing && rise_m < 0.0;
    const bool goes_down = leg.stage == FlightStage::kDescent && rise_m < 0.0;  // along the line between its ends
    if (!sinks) sinks_mps_ = 0.0;
    const bool stops = StopsAtTheEndOf(at);
    const bool closes_in = leg.stage == FlightStage::kDescent && !leg.climbs_in_descent;
    const double brake = policy_.approach_brake_mps2;
    const double share = std::max(leg.length_m, kColumnM);
    const double begins_m = at == first_ ? begins_m_ : 0.0;
    double along_m = begins_m;
    Place here = at == first_ ? start_ : leg.from;
    for (double left_m = leg.length_m - begins_m; left_m > (stops ? policy_.hover_capture_m : kColumnM) && seconds_ < horizon_s_;
         left_m = leg.length_m - along_m) {
      double wanted = wing ? WantedOnTheWing(at, left_m, along_m) : WantedInTheDescent(leg, rise_m);
      if (stops) {
        if (closes_in) wanted = std::min({wanted, ClosingSpeed(left_m, brake, kClosingLagS), kClosesInPerS * left_m});
        wanted = std::min({wanted, policy_.approach_gain * left_m, std::sqrt(2.0 * brake * left_m)});
      }
      double change = brake * kStepS;
      if (reversing_ && wing) {
        // It goes over to its rotors at a place, and answers some seconds later.
        const bool answers = timing_.to_the_rotors
                                 ? seconds_ - told_s_ >= timing_.to_the_rotors->answers_in_s || speed_mps_ < policy_.wing_recover_mps - kSlowsMps
                                 : stopping_m_ + speed_mps_ * turns_.braking_response_s < reversal_m_;
        change = upright_ ? timing_.acceleration_mps2 * kStepS
                 : answers ? std::max(brake, (reversal_mps_ - policy_.reverse_speed_mps) / kReverseWithinS) * kStepS
                           : 0.0;
      }
      double slows = change;
      if (wing && !reversing_) {
        // On its wing only its drag slows it down, more on its way up and less on its way down. Its rotors brake better, but on
        // the way down they have to take up what that gives back as well.
        const double slope = (sinks ? -sinks_mps_ : up_mps_) / std::max(speed_mps_, 1.0);
        const double able_mps2 = !on_rotors_ ? timing_.slows_on_wing_mps2 : sinks && !turns_.budgets_braking ? kBrakesOnASlopeMps2 : 0.0;
        if (able_mps2 > 0.0) slows = std::min(change, std::max(kLeastSlowingMps2, able_mps2 + kGravityMps2 * slope) * kStepS);
      }
      if (wing && upright_ && speed_mps_ > reversal_mps_) {  // nothing pulls it forward any more
        wanted = std::min(wanted, reversal_mps_);
        slows = timing_.acceleration_mps2 * kStepS;
      }
      speed_mps_ = std::max(0.1, speed_mps_ + std::clamp(wanted - speed_mps_, -slows, change));
      const double flies_m = speed_mps_ * kStepS;
      // In a corner the way is the arc, shorter than the two legs that meet there.
      const Corner& ahead = corners_[at + 1];
      const Corner& behind = corners_[at];
      const bool into = wing && ahead.IsArc() && left_m < ahead.tangent_m;
      const bool out_of = wing && !into && (at != first_ || goes_round_) && behind.IsArc() && along_m < behind.tangent_m;
      along_m += std::min(left_m, flies_m * (into ? ahead.Shortcut() : out_of ? behind.Shortcut() : 1.0));
      seconds_ += kStepS;
      if (sinks) {
        Sink(leg, (at == first_ ? behind_m_ : 0.0) + along_m, wanted);
      } else if (goes_down) {
        up_m_ = from_up_m + rise_m * (along_m - begins_m) / std::max(share - begins_m, kColumnM);
      } else {
        const double to_go = leg.to.up_m - up_m_;
        up_mps_ = std::min(
            {std::sqrt(2.0 * kLevelOffMps2 * std::abs(to_go)), policy_.climb_rate_mps, up_mps_ + kVerticalMps2 * kStepS});
        if (wing && speed_mps_ < timing_.climbs_slowly_below_mps) up_mps_ = std::min(up_mps_, timing_.climbs_slowly_mps);
        up_m_ += std::copysign(std::min(std::abs(to_go), up_mps_ * kStepS), to_go);
      }
      const double part = along_m / share;
      const double north = (leg.to.north_m - leg.from.north_m) / share, east = (leg.to.east_m - leg.from.east_m) / share;
      if (into) {
        here = ahead.OnTheArc(leg.to, -north, -east, -ahead.side, leg.length_m - along_m, up_m_);
      } else if (out_of) {
        here = behind.OnTheArc(leg.from, north, east, behind.side, std::min(along_m, behind.tangent_m), up_m_);
      } else {
        here = {leg.from.north_m + (leg.to.north_m - leg.from.north_m) * part,
                leg.from.east_m + (leg.to.east_m - leg.from.east_m) * part, up_m_};
      }
      if (at == first_ && goes_round_) {  // back to the middle by the end of the leg
        const double still = (leg.length_m - along_m) / std::max(leg.length_m - begins_m, kColumnM);
        here.north_m += still * aside_.north_m;
        here.east_m += still * aside_.east_m;
      }
      Note(here);
    }
    if (stops) {
      speed_mps_ = up_mps_ = 0.0;
      Wait(leg.to, kStopSettlesS);
    } else if (next && corners_[at + 1].Stops()) {
      speed_mps_ = 0.0;
      Wait(leg.to, corners_[at + 1].angle * 180.0 / std::numbers::pi / kNoseDegps + kStopSettlesS);
    } else {
      Note(here, true);
    }
  }

  std::vector<Leg> legs_;
  std::size_t first_{};
  Place start_;
  double behind_m_{};  // of the leg it is on
  double begins_m_{};  // along that leg, when it goes round a corner
  bool goes_round_{};
  Place aside_;        // from the arc
  bool comes_back_{};  // it is beside its leg, or short of it
  const PilotPolicy& policy_;
  const models::EtaPerformance& timing_;
  const models::EtaPerformance::Corners& turns_;
  const GroundVector wind_mps_;
  const GroundVector flies_mps_;
  double horizon_s_{};
  double reversal_mps_{};  // the speed it goes over to its rotors at, before the descent
  double reversal_m_{};    // and the way it keeps for that
  std::size_t wing_end_{};
  std::vector<Corner> corners_;  // at the beginning of each leg

  std::vector<Point> path_;
  double seconds_{};
  double stopping_m_{};  // to the end of the last leg on the wing
  double speed_mps_{};
  double up_mps_{};
  double sinks_mps_{};  // on the wing
  double heading_deg_{};
  double up_m_{};
  bool reversing_{};
  double told_s_{};  // to go over to its rotors
  bool on_rotors_{};
  bool upright_{};  // they stand upright since it was seen
};

}  // namespace

std::vector<engine::contracts::FlownPlace> FlownPath(const Route& route, const PilotPolicy& policy,
                                                     const models::EtaPerformance& timing, const EtaObservation& observed,
                                                     double horizon_s, const std::optional<Geodetic>& stops_at,
                                                     const GroundVector& wind_mps) {
  const auto first = static_cast<std::size_t>(observed.first_index);
  const std::size_t end =
      observed.end_index ? std::min(static_cast<std::size_t>(*observed.end_index), route.phases.size()) : route.phases.size();
  const Geodetic origin = observed.position ? *observed.position : route.phases.at(first)->points.at(0);
  const double east_m = kMetresPerDegree * std::cos(Radians(origin.latitude_deg));
  const auto seen = [&](const Geodetic& at) {
    return Place{(at.latitude_deg - origin.latitude_deg) * kMetresPerDegree, (at.longitude_deg - origin.longitude_deg) * east_m,
                 at.altitude_m};
  };
  const auto same = [&](const Place& a, const Place& b) {
    return std::hypot(a.north_m - b.north_m, a.east_m - b.east_m) < kSamePlaceM && std::abs(a.up_m - b.up_m) < kSamePlaceM;
  };
  const auto leg_of = [&](const auto& phase, std::size_t to) {
    const Place from = seen(phase.points[to - 1]), there = seen(phase.points[to]);
    return Leg{.from = from,
               .to = there,
               .stage = phase.stage,
               .speed_mps = std::max(1.0, phase.speed_mps),
               .length_m = std::hypot(there.north_m - from.north_m, there.east_m - from.east_m)};
  };
  const Place here = seen(origin);
  std::vector<Leg> legs;
  // The two legs before the one it is on.
  for (std::size_t at = first + 1; at-- > 0 && legs.size() < 2;) {
    const auto& phase = *route.phases[at];
    if (models::OnGround(phase.stage)) break;
    std::size_t to = at == first ? static_cast<std::size_t>(observed.segment_index) : phase.points.size() - 1;
    for (to = std::min(to, phase.points.size() - 1); to > 0 && legs.size() < 2; --to) legs.push_back(leg_of(phase, to));
  }
  std::ranges::reverse(legs);
  const std::size_t now = legs.size();
  bool ends = stops_at && same(here, seen(*stops_at));
  for (std::size_t at = first; at < end && !ends; ++at) {
    const auto& phase = *route.phases[at];
    if (models::OnGround(phase.stage)) continue;
    for (std::size_t to = at == first ? static_cast<std::size_t>(observed.segment_index) + 1 : 1;
         to < phase.points.size() && !ends; ++to) {
      legs.push_back(leg_of(phase, to));
      ends = stops_at && same(legs.back().to, seen(*stops_at));
    }
  }
  if (legs.size() == now || (stops_at && !ends)) return {{0.0, origin}};
  const auto velocity = observed.velocity_ned_mps.value_or(std::array<double, 3>{});
  const bool on_the_pad = legs[now].stage == FlightStage::kTakeoff && !observed.velocity_ned_mps;
  std::vector<engine::contracts::FlownPlace> path;
  for (const auto& [seconds, place] :
       Flight(std::move(legs), now, here, {velocity[0], velocity[1]}, policy, timing, wind_mps, horizon_s)
           .Fly(velocity[2], observed.heading_deg.value_or(0.0), observed.tilt_deg, on_the_pad)) {
    path.push_back(
        {seconds,
         {origin.latitude_deg + place.north_m / kMetresPerDegree, origin.longitude_deg + place.east_m / east_m, place.up_m}});
  }
  return path;
}

}  // namespace aerodt::solutions::aam::mission

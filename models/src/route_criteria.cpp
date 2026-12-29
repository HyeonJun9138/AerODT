#include "aerodt/models/route_criteria.hpp"

#include <cmath>
#include <limits>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

using foundation::geodesy::Geodetic;
using foundation::geodesy::GreatCircleDistance;
using foundation::geodesy::InitialBearing;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;

constexpr double kStraightDeg = 0.5;            // so little is flown without a curve
constexpr double kLengthToleranceM = 1.0;       // coordinates are stored in whole decimals
constexpr double kTurnToleranceDeg = 0.05;
constexpr double kCurveStepDeg = 30.0;          // between two places of a drawn curve
constexpr double kMetresPerDegree = Radians(foundation::geodesy::kSphereRadiusM);  // the same sphere as GreatCircleDistance

struct Offset {
  double east_m{};
  double north_m{};
};

[[nodiscard]] double BearingDeg(const Geodetic& from, const Geodetic& to) {
  return InitialBearing(from.latitude_deg, from.longitude_deg, to.latitude_deg, to.longitude_deg);
}

// Both bearings at the place itself: the meridians run together in between.
[[nodiscard]] double TurnAt(std::span<const Geodetic> way, std::size_t place) {
  return TurnDeg(BearingDeg(way[place], way[place - 1]) + 180.0, BearingDeg(way[place], way[place + 1]));
}

[[nodiscard]] double TangentM(double turn_deg) { return kTurnRadiusM * std::tan(Radians(turn_deg) / 2); }
[[nodiscard]] bool HasPlaces(double turn_deg) {
  return turn_deg > kCornerDeg + kTurnToleranceDeg && turn_deg <= kSharpestTurnDeg + kTurnToleranceDeg;
}
[[nodiscard]] double PlacesOnCurve(double turn_deg) { return std::ceil(turn_deg / kCurveStepDeg); }

}  // namespace

double CurveReachM(double turn_deg) {
  if (turn_deg <= kStraightDeg) return 0.0;
  // A turn that is too sharp for a curve is a problem of its own, and not one of the legs beside it too.
  return TangentM(turn_deg > kSharpestTurnDeg + kTurnToleranceDeg ? kCornerDeg : turn_deg);
}

double CurveSavesM(double turn_deg) {
  if (!HasPlaces(turn_deg)) return 0.0;
  const double places = PlacesOnCurve(turn_deg);
  return 2 * (TangentM(turn_deg) - places * TangentM(turn_deg / places));
}

double TurnDeg(double arriving_deg, double leaving_deg) {
  return std::abs(FloorModulo(leaving_deg - arriving_deg + 180.0, 360.0) - 180.0);
}

std::string_view NameOf(RouteRule rule) {
  switch (rule) {
    case RouteRule::kTurn: return "turn";
    case RouteRule::kSpacing: return "spacing";
    case RouteRule::kDeparture: return "departure";
    case RouteRule::kArrival: return "arrival";
  }
  return {};
}

RouteTrace::RouteTrace(bool from_pad)
    : clear_m_(from_pad ? -kClimbEndM : std::numeric_limits<double>::infinity()), from_pad_(from_pad) {}

RouteTrace::Found RouteTrace::Fly(double length_m, double turn_deg) {
  Found found;
  ++place_;
  const double reach_m = CurveReachM(turn_deg);
  if (reach_m > 0.0) {
    // The pilot plans a curve within the legs beside it, also when the place before it is passed straight on.
    const double room_m = MinOf(length_m - reach_m_, clear_m_ + length_m);
    if (room_m < reach_m - kLengthToleranceM) {
      found.leg = RouteProblem{from_pad_ ? RouteRule::kDeparture : RouteRule::kSpacing, place_, length_m,
                               length_m + reach_m - room_m};
    }
    if (turn_deg > kSharpestTurnDeg + kTurnToleranceDeg) {
      found.turn = RouteProblem{RouteRule::kTurn, place_, turn_deg, kSharpestTurnDeg};
    }
    clear_m_ = -reach_m;
    from_pad_ = false;
    turned_ = true;
  } else {
    clear_m_ += length_m;
  }
  reach_m_ = reach_m;
  return found;
}

std::optional<RouteProblem> RouteTrace::Land(double length_m) {
  ++place_;
  const double room_m = clear_m_ + length_m;
  if (!turned_ || room_m >= kCruiseEndM - kLengthToleranceM) return std::nullopt;
  return RouteProblem{RouteRule::kArrival, place_, length_m, length_m + kCruiseEndM - room_m};
}

std::vector<RouteProblem> RouteProblems(std::span<const Geodetic> places) {
  std::vector<RouteProblem> problems;
  if (places.size() < 3) return problems;
  RouteTrace trace(true);
  for (std::size_t i = 1; i + 1 < places.size(); ++i) {
    const RouteTrace::Found found = trace.Fly(GreatCircleDistance(places[i - 1], places[i]), TurnAt(places, i));
    if (found.leg) problems.push_back(*found.leg);
    if (found.turn) problems.push_back(*found.turn);
  }
  if (const auto last = trace.Land(GreatCircleDistance(places[places.size() - 2], places.back()))) problems.push_back(*last);
  return problems;
}

std::vector<Geodetic> CurveAround(const Geodetic& before, const Geodetic& corner, const Geodetic& after, double reach_before_m,
                                  double reach_after_m) {
  const double cosine = std::cos(Radians(corner.latitude_deg));
  const auto from_corner = [&](const Geodetic& place) {
    return Offset{(place.longitude_deg - corner.longitude_deg) * kMetresPerDegree * cosine,
                  (place.latitude_deg - corner.latitude_deg) * kMetresPerDegree};
  };
  const Offset back = from_corner(before), on = from_corner(after);
  const double back_m = Hypot(back.east_m, back.north_m), on_m = Hypot(on.east_m, on.north_m);
  if (!(back_m > 1.0) || !(on_m > 1.0)) return {};
  const double arriving_deg = Degrees(std::atan2(-back.east_m, -back.north_m));
  const double leaving_deg = Degrees(std::atan2(on.east_m, on.north_m));
  const double signed_deg = FloorModulo(leaving_deg - arriving_deg + 180.0, 360.0) - 180.0;
  const double turn_deg = std::abs(signed_deg);
  if (!HasPlaces(turn_deg)) return {};
  const double reach_m = TangentM(turn_deg);
  if (reach_m + reach_before_m > back_m + kLengthToleranceM || reach_m + reach_after_m > on_m + kLengthToleranceM) return {};

  const auto count = static_cast<std::size_t>(PlacesOnCurve(turn_deg));
  const double step_deg = signed_deg / static_cast<double>(count);
  const double half_m = TangentM(std::abs(step_deg));
  // The places stand where the tangents of the circle meet: the first one on the leg that arrives, the last on the one that
  // leaves, so that a curve of kTurnRadiusM fits in at each.
  Offset at{back.east_m / back_m * (reach_m - half_m), back.north_m / back_m * (reach_m - half_m)};
  double course_deg = arriving_deg;
  std::vector<Geodetic> curve;
  curve.reserve(count);
  for (std::size_t i = 0; i < count; ++i) {
    if (i > 0) {
      at.east_m += 2 * half_m * std::sin(Radians(course_deg));
      at.north_m += 2 * half_m * std::cos(Radians(course_deg));
    }
    course_deg += step_deg;
    curve.push_back({corner.latitude_deg + at.north_m / kMetresPerDegree,
                     corner.longitude_deg + at.east_m / (kMetresPerDegree * cosine), corner.altitude_m});
  }
  return curve;
}

std::vector<std::vector<Geodetic>> CurvesAlong(std::span<const Geodetic> places) {
  std::vector<std::vector<Geodetic>> curves(places.size());
  if (places.size() < 3) return curves;
  std::vector<double> reach_m(places.size());
  for (std::size_t i = 1; i + 1 < places.size(); ++i) reach_m[i] = CurveReachM(TurnAt(places, i));
  for (std::size_t i = 1; i + 1 < places.size(); ++i) {
    curves[i] = CurveAround(places[i - 1], places[i], places[i + 1], reach_m[i - 1], reach_m[i + 1]);
  }
  return curves;
}

std::vector<RouteTurn> TurnsAlong(std::span<const Geodetic> places) {
  std::vector<RouteTurn> turns(places.size());
  if (places.size() < 3) return turns;
  // From the end of the climb to the end of the cruise. A leg that is too short to be cut is not cruised at all.
  const auto off_pad = [](const Geodetic& pad, const Geodetic& next, double end_m) {
    const double share = ShareOffPad(GreatCircleDistance(pad, next), end_m).value_or(1.0);
    return Geodetic{pad.latitude_deg + (next.latitude_deg - pad.latitude_deg) * share,
                    pad.longitude_deg + (next.longitude_deg - pad.longitude_deg) * share, next.altitude_m};
  };
  std::vector<Geodetic> cruised(places.begin(), places.end());
  cruised.front() = off_pad(places[0], places[1], kClimbEndM);
  cruised.back() = off_pad(places[places.size() - 1], places[places.size() - 2], kCruiseEndM);
  const std::vector<std::vector<Geodetic>> curves = CurvesAlong(cruised);
  for (std::size_t i = 1; i + 1 < places.size(); ++i) {
    const double turn_deg = TurnAt(places, i);
    turns[i] = {.turn_deg = turn_deg,
                .saves_m = curves[i].empty() ? 0.0 : CurveSavesM(turn_deg),
                .is_corner = curves[i].empty() && turn_deg > kCornerDeg + kTurnToleranceDeg};
  }
  return turns;
}

std::optional<double> ShareOffPad(double leg_m, double end_m, bool to_corner) {
  if (!(leg_m >= (to_corner ? kBesidePadM : end_m + kShortestRestM))) return std::nullopt;
  return end_m / leg_m;
}

TerminalLinks CutTerminalLinks(double first_link_m, double last_link_m, std::span<const RouteTurn> turns) {
  const bool to_corner = turns[1].is_corner, from_corner = turns[turns.size() - 2].is_corner;
  const double climb_m = ShareOffPad(first_link_m, kClimbEndM, to_corner) ? kClimbEndM : first_link_m;
  const double approach_m = ShareOffPad(last_link_m, kCruiseEndM, from_corner) ? kCruiseEndM : last_link_m;
  return {climb_m, first_link_m - climb_m, last_link_m - approach_m, approach_m};
}

}  // namespace aerodt::models

#include "aerodt/solutions/aam/mission/curved_route.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/route_criteria.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MinOf;

constexpr double kSmallestRadiusM = 10.0;  // below it, and beyond the sharpest turn, the way turns on the spot
constexpr double kToleranceDeg = 1.0;
constexpr double kSearchBackM = 20.0;
constexpr double kSearchAheadM = 200.0;
constexpr double kSamePlaceM = 1e-6;
constexpr double kStepOnCosts = 0.02;  // metres beside the way for every metre along it
constexpr double kStepBackCosts = 0.1;
constexpr double kGoesDownM = 5.0;

struct Leg {
  double length_m{};
  double heading{};
  double speed_mps{};
};

struct Corner {
  double north_m{};
  double east_m{};
  double up_m{};
  double turn{};     // to the right
  double reach_m{};  // of its curve on the leg before it and on the leg after it
  bool turns{};      // enough for a curve, though there may be no room for one

  [[nodiscard]] double Radius() const { return reach_m / std::tan(std::abs(turn) / 2); }
};

}  // namespace

CurvedRoute::CurvedRoute(std::span<const RouteWaypoint> waypoints) {
  if (waypoints.empty()) throw std::invalid_argument("no waypoints");
  std::vector<Corner> corners;
  std::vector<Leg> legs;
  std::vector<std::size_t> corner_of;
  for (const RouteWaypoint& waypoint : waypoints) {
    const Corner corner{.north_m = waypoint.position_ned_m.x, .east_m = waypoint.position_ned_m.y, .up_m = -waypoint.position_ned_m.z};
    if (!corners.empty()) {
      const double north = corner.north_m - corners.back().north_m, east = corner.east_m - corners.back().east_m;
      if (const double length = Hypot(north, east); length > 1.0) {
        legs.push_back({.length_m = length, .heading = std::atan2(east, north), .speed_mps = waypoint.speed_mps});
        corners.push_back(corner);
      } else {
        corners.back().up_m = corner.up_m;
      }
    } else {
      corners.push_back(corner);
    }
    corner_of.push_back(corners.size() - 1);
  }

  for (std::size_t i = 1; i < legs.size(); ++i) {
    corners[i].turn = std::remainder(legs[i].heading - legs[i - 1].heading, 2 * kPi);
    const double turn_deg = Degrees(std::abs(corners[i].turn));
    corners[i].turns = models::CurveReachM(turn_deg) > 0.0;
    if (turn_deg <= models::kSharpestTurnDeg + kToleranceDeg) corners[i].reach_m = models::CurveReachM(turn_deg);
  }
  // Two curves share the leg between them, as the maps draw them (visualization/web/route_curves.js, curvedWay).
  const auto share = [&](std::size_t leg) {
    const double wanted = corners[leg].reach_m + corners[leg + 1].reach_m;
    return wanted > legs[leg].length_m ? legs[leg].length_m / wanted : 1.0;
  };
  std::vector<double> reach_m(corners.size());
  for (std::size_t i = 1; i < legs.size(); ++i) reach_m[i] = corners[i].reach_m * MinOf(share(i - 1), share(i));
  for (std::size_t i = 1; i < legs.size(); ++i) {
    corners[i].reach_m = reach_m[i];
    if (corners[i].turns && corners[i].Radius() < kSmallestRadiusM) corners[i].reach_m = 0.0;
  }

  std::vector<double> corner_at_m{0.0};
  north_m_ = corners.front().north_m;
  east_m_ = corners.front().east_m;
  if (legs.empty()) Add(0.0, 0.0, corners.front().up_m, corners.back().up_m, waypoints.back().speed_mps);
  for (std::size_t i = 0; i < legs.size(); ++i) {
    const Leg& leg = legs[i];
    const Corner& before = corners[i];
    const Corner& after = corners[i + 1];
    const auto up = [&](double metres) { return before.up_m + (after.up_m - before.up_m) * metres / leg.length_m; };
    // From the waypoints themselves, so that no curve leaves an error to the legs after it.
    heading_ = leg.heading;
    north_m_ = before.north_m + before.reach_m * std::cos(heading_);
    east_m_ = before.east_m + before.reach_m * std::sin(heading_);
    Add(leg.length_m - after.reach_m - before.reach_m, 0.0, up(before.reach_m), up(leg.length_m - after.reach_m), leg.speed_mps);
    if (after.reach_m > 0.0) {
      const Leg& next = legs[i + 1];
      const double radius = after.Radius(), half = radius * std::abs(after.turn) / 2, bend = std::copysign(1.0 / radius, after.turn);
      const double from_up = up(leg.length_m - after.reach_m), to_up = after.up_m + (corners[i + 2].up_m - after.up_m) * after.reach_m / next.length_m;
      curves_.push_back({.from_m = length_m_, .to_m = length_m_ + 2 * half, .radius_m = radius});
      Add(half, bend, from_up, (from_up + to_up) / 2, leg.speed_mps);
      corner_at_m.push_back(length_m_);
      Add(half, bend, (from_up + to_up) / 2, to_up, next.speed_mps);
    } else {
      if (after.turns) curves_.push_back({.from_m = length_m_, .to_m = length_m_, .radius_m = 0.0});
      corner_at_m.push_back(length_m_);
    }
  }
  for (const std::size_t corner : corner_of) passed_at_m_.push_back(corner_at_m[corner]);

  descent_from_m_ = length_m_;
  if (!legs.empty() && corners[corners.size() - 2].up_m - corners.back().up_m > kGoesDownM) {
    const double corner_m = corner_at_m[corner_at_m.size() - 2];
    descent_from_m_ = !curves_.empty() && curves_.back().to_m >= corner_m ? curves_.back().from_m : corner_m;
  }
}

void CurvedRoute::Add(double length_m, double bend, double up_from_m, double up_to_m, double speed_mps) {
  if (length_m <= 0.0 && !parts_.empty()) return;
  parts_.push_back({.from_m = length_m_,
                    .length_m = length_m,
                    .north_m = north_m_,
                    .east_m = east_m_,
                    .heading = heading_,
                    .bend = bend,
                    .up_m = up_from_m,
                    .slope = length_m > 0.0 ? (up_to_m - up_from_m) / length_m : 0.0,
                    .speed_mps = speed_mps});
  length_m_ += length_m;
  if (bend == 0.0) {
    north_m_ += length_m * std::cos(heading_);
    east_m_ += length_m * std::sin(heading_);
  } else {
    const double after = heading_ + bend * length_m;
    north_m_ += (std::sin(after) - std::sin(heading_)) / bend;
    east_m_ += (std::cos(heading_) - std::cos(after)) / bend;
    heading_ = after;
  }
}

const CurvedRoute::Part& CurvedRoute::PartAt(double along_m) const {
  const auto after = std::upper_bound(parts_.begin(), parts_.end(), along_m, [](double along, const Part& part) { return along < part.from_m; });
  return after == parts_.begin() ? parts_.front() : *(after - 1);
}

CurvedRoute::Beside CurvedRoute::BesidePart(const Part& part, double north_m, double east_m) {
  const double north = north_m - part.north_m, east = east_m - part.east_m;
  double along = 0.0, end_north = 0.0, end_east = 0.0, heading = part.heading;
  if (part.bend == 0.0) {
    along = ClampOf(north * std::cos(heading) + east * std::sin(heading), 0.0, part.length_m);
    end_north = along * std::cos(heading);
    end_east = along * std::sin(heading);
  } else {
    // From the middle of the circle: a place on it that is flown past at a heading h lies at (sin h, -cos h) / bend.
    const double from_middle_north = north + std::sin(heading) / part.bend, from_middle_east = east - std::cos(heading) / part.bend;
    const double side = std::copysign(1.0, part.bend);
    const double at = std::atan2(side * from_middle_north, -side * from_middle_east);
    along = ClampOf(std::remainder(at - heading, 2 * kPi) / part.bend, 0.0, part.length_m);
    heading += part.bend * along;
    end_north = (std::sin(heading) - std::sin(part.heading)) / part.bend;
    end_east = (std::cos(part.heading) - std::cos(heading)) / part.bend;
  }
  const double off_north = north - end_north, off_east = east - end_east;
  return {.along_m = along, .right_m = off_east * std::cos(heading) - off_north * std::sin(heading), .distance_m = Hypot(off_north, off_east)};
}

CurvedRoute::Place CurvedRoute::Follow(double north_m, double east_m) {
  Place place{.along_m = last_.along_m};
  const double from_m = last_.along_m - kSearchBackM, to_m = last_.along_m + kSearchAheadM + last_.off_m;
  double best = std::numeric_limits<double>::infinity();
  for (const Part& part : parts_) {
    if (part.from_m + part.length_m < from_m) continue;
    if (part.from_m > to_m) break;
    const Beside beside = BesidePart(part, north_m, east_m);
    const double along = ClampOf(part.from_m + beside.along_m, from_m, to_m), on = along - last_.along_m;
    // Where the way lies beside itself the next place on it is meant and not the nearest; at a corner the leg behind it.
    const double cost = beside.distance_m + (on < 0.0 ? -kStepBackCosts * on : kStepOnCosts * on);
    if (cost <= best + kSamePlaceM) {
      best = cost;
      place = {.along_m = along, .right_m = beside.right_m, .off_m = beside.distance_m};
    }
  }
  last_ = place;
  return place;
}

double CurvedRoute::HeadingAt(double along_m) const {
  const Part& part = PartAt(along_m);
  return part.heading + part.bend * ClampOf(along_m - part.from_m, 0.0, part.length_m);
}

double CurvedRoute::BendAt(double along_m) const { return along_m < 0.0 || along_m > length_m_ ? 0.0 : PartAt(along_m).bend; }

double CurvedRoute::UpAt(double along_m) const {
  const Part& part = PartAt(along_m);
  return part.up_m + part.slope * ClampOf(along_m - part.from_m, 0.0, part.length_m);
}

double CurvedRoute::SlopeAt(double along_m) const { return along_m < 0.0 || along_m > length_m_ ? 0.0 : PartAt(along_m).slope; }

double CurvedRoute::SpeedAt(double along_m) const { return PartAt(along_m).speed_mps; }

}  // namespace aerodt::solutions::aam::mission

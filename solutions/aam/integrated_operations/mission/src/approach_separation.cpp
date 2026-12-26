#include "aerodt/solutions/aam/mission/approach_separation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/terminal_paths.hpp"
#include "aerodt/solutions/aam/mission/traffic_awareness.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using engine::contracts::SeparationRow;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using models::PlanePoint;

// A new place is exactly level. When it is looked at again, the ordinary error of flying a height, less than a metre, must
// not count: every acceleration would cancel the move and begin it again.
constexpr double kLevelWithinM = 1.0;
constexpr double kStoppedMps = 0.5;
constexpr double kStoppedClimbMps = 0.2;
constexpr double kCloserByM = 0.05;
constexpr double kClearByM = 20.0;

PlanePoint OnTheMap(const Offset& offset) { return {offset[0], offset[1]}; }

}  // namespace

bool IsSeparationClear(const SeparationRow& own, const Geodetic& target, std::span<const SeparationRow> rows,
                       const PilotPolicy& policy) {
  const double horizontal = policy.traffic_horizontal_m, vertical = policy.traffic_vertical_m;
  const Offset way = RelativePosition(own.position, target);
  if (std::abs(way[2]) > kLevelWithinM || Hypot(way[0], way[1]) > horizontal * 2 + 1) return false;
  for (const SeparationRow& other : rows) {
    if (other.aircraft_id == own.aircraft_id) continue;
    const Offset from = RelativePosition(own.position, other.position);
    const Velocity motion = ObservedVelocity(other.motion);
    Offset to{};
    if (other.separation_target) {
      to = RelativePosition(own.position, *other.separation_target);
    } else {
      for (std::size_t axis = 0; axis < to.size(); ++axis) to[axis] = from[axis] + motion[axis] * policy.traffic_lookahead_s;
    }
    if (MinOf(from[2], to[2]) > vertical || MaxOf(from[2], to[2]) < -vertical) continue;
    const double distance = Hypot(from[0], from[1]);
    const double closest = models::SegmentDistance({0.0, 0.0}, OnTheMap(way), OnTheMap(from), OnTheMap(to));
    if (distance < horizontal) {
      // Out of a place that is too close already only away from a neighbour that stands. One that moves or gives way
      // itself is not fixed.
      if (Hypot(motion[0], motion[1]) > kStoppedMps || std::abs(motion[2]) > kStoppedClimbMps || other.separation_target ||
          closest < distance - kCloserByM ||
          foundation::numeric::Distance(OnTheMap(way), OnTheMap(from)) < horizontal + kClearByM) {
        return false;
      }
    } else if (closest < horizontal) {
      return false;
    }
  }
  return true;
}

std::vector<Geodetic> SeparationCandidates(const SeparationRow& own, std::span<const SeparationRow> rows,
                                           const PilotPolicy& policy) {
  std::vector<Geodetic> places;
  if (!own.landing_yaw_mutable.value_or(false) || own.motion.speed_mps.value_or(0.0) > 1.0 || !own.airborne) return places;
  const auto threat = std::ranges::find_if(rows, [&](const SeparationRow& row) { return row.aircraft_id == own.traffic_id; });
  if (threat == rows.end()) return places;
  const Offset away = RelativePosition(threat->position, own.position);
  const double bearing = std::atan2(away[1], away[0]);
  const double distance = policy.traffic_horizontal_m * 1.5;
  const double metres_per_longitude = kMetresPerDegree * std::cos(Radians(own.position.latitude_deg));
  for (const double angle : {0.0, 30.0, -30.0, 60.0, -60.0, 90.0, -90.0, 120.0, -120.0, 150.0, -150.0, 180.0}) {
    const double yaw = bearing + Radians(angle);
    const Geodetic place{own.position.latitude_deg + std::cos(yaw) * distance / kMetresPerDegree,
                         own.position.longitude_deg + std::sin(yaw) * distance / metres_per_longitude, own.position.altitude_m};
    if (IsSeparationClear(own, place, rows, policy)) places.push_back(place);
  }
  return places;
}

}  // namespace aerodt::solutions::aam::mission

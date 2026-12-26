#include "aerodt/solutions/aam/mission/manual_reference.hpp"

#include <array>
#include <cmath>
#include <cstddef>
#include <optional>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/intelligence/prediction/uam_features.hpp"

namespace aerodt::solutions::aam::mission {

using engine::contracts::PredictionWaypoint;
using engine::contracts::TwinEntity;
using engine::contracts::UamPredictionIntent;
using foundation::geodesy::Geodetic;
using foundation::geodesy::NumbersOf;
using foundation::numeric::ClampOf;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::Sum;
using intelligence::prediction::LocalPoint;
using intelligence::prediction::LocalPosition;

namespace {

// Leg, and segment within its path; compared in the order they are flown.
using SegmentPlace = std::pair<std::size_t, std::size_t>;

struct HorizontalMotion {
  double east{};
  double north{};
};

[[nodiscard]] bool IsOnStand(const PlannedLeg& leg) { return leg.stage == "charge" || leg.stage == "parked"; }

[[nodiscard]] LocalPoint LocalPlaceOf(const Geodetic& point) {
  return LocalPosition(point.latitude_deg, point.longitude_deg, point.altitude_m);
}

// Actual horizontal motion, not a waypoint-hit radius: a missed waypoint must not become a target behind an aircraft that
// has already passed it. Without a velocity the heading counts, as a motion of 1 m/s.
[[nodiscard]] HorizontalMotion MotionOf(const TwinEntity& entity) {
  if (!entity.velocity_ecef_mps) {
    const double heading = Radians(entity.heading_deg.value_or(0));
    return {std::sin(heading), std::cos(heading)};
  }
  const double lat = Radians(entity.latitude_deg);
  const double lon = Radians(entity.longitude_deg);
  const auto [vx, vy, vz] = entity.velocity_ecef_mps->Reals();
  return {-std::sin(lon) * vx + std::cos(lon) * vy,
          -std::sin(lat) * std::cos(lon) * vx - std::sin(lat) * std::sin(lon) * vy + std::cos(lat) * vz};
}

// The first segment of the plan with these ends.
[[nodiscard]] std::optional<SegmentPlace> Find(const PredictionWaypoint& target, std::span<const PlannedLeg> legs) {
  for (std::size_t leg = 0; leg < legs.size(); ++leg) {
    const auto& path = legs[leg].path;
    for (std::size_t i = 0; i + 1 < path.size(); ++i) {
      if (NumbersOf(path[i]) == target.start && NumbersOf(path[i + 1]) == target.end) return SegmentPlace(leg, i);
    }
  }
  return std::nullopt;
}

// How badly the segment fits, in square metres: its distance, and up to 800 for a motion against its direction. Nothing
// for a segment without a length or one the aircraft has left behind.
[[nodiscard]] std::optional<double> Misfit(const LocalPoint& position, const HorizontalMotion& motion, double speed_mps,
                                           const LocalPoint& start, const LocalPoint& end) {
  const LocalPoint vector{end[0] - start[0], end[1] - start[1], end[2] - start[2]};
  const double length = Sum({vector[0] * vector[0], vector[1] * vector[1], vector[2] * vector[2]});  // squared
  if (length < 1e-8) return std::nullopt;
  const double horizontal = Power(vector[0], 2) + Power(vector[1], 2);
  const std::array<double, 3> reached{(position[0] - start[0]) * vector[0], (position[1] - start[1]) * vector[1],
                                      (position[2] - start[2]) * vector[2]};
  const double along = horizontal > 1 ? Sum({reached[0], reached[1]}) / horizontal : 0.0;
  const double alignment = speed_mps > .5 && horizontal > 1
                               ? (motion.east * vector[0] + motion.north * vector[1]) / (speed_mps * std::sqrt(horizontal))
                               : 0.0;
  if (along > 1.00001 && alignment > 0) return std::nullopt;
  const double fraction = ClampOf(Sum(reached) / length, 0, 1);
  const auto off = [&](std::size_t axis) { return Power(position[axis] - (start[axis] + fraction * vector[axis]), 2); };
  return Sum({off(0), off(1), off(2)}) + 400 * (1 - alignment);
}

[[nodiscard]] std::optional<SegmentPlace> BestSegment(const TwinEntity& entity, std::span<const PlannedLeg> legs,
                                                      const std::optional<SegmentPlace>& reached) {
  const LocalPoint position = LocalPosition(entity.latitude_deg, entity.longitude_deg, entity.altitude_m);
  const HorizontalMotion motion = MotionOf(entity);
  const double speed_mps = Hypot(motion.east, motion.north);
  std::optional<SegmentPlace> best;
  double least = 0.0;
  for (std::size_t leg = 0; leg < legs.size(); ++leg) {
    if (IsOnStand(legs[leg])) continue;
    const auto& path = legs[leg].path;
    for (std::size_t i = 0; i + 1 < path.size(); ++i) {
      if (reached && SegmentPlace(leg, i) < *reached) continue;
      const auto misfit = Misfit(position, motion, speed_mps, LocalPlaceOf(path[i]), LocalPlaceOf(path[i + 1]));
      if (misfit && (!best || *misfit < least)) {  // of equal ones the first
        best = SegmentPlace(leg, i);
        least = *misfit;
      }
    }
  }
  return best;
}

}  // namespace

UamPredictionIntent ManualReference(const TwinEntity& entity, std::span<const PlannedLeg> legs,
                                    const UamPredictionIntent* previous) {
  UamPredictionIntent reference;
  reference.entity_id = entity.entity_id;
  reference.state_time = entity.state_time;
  reference.mission_id = entity.entity_id;
  reference.phase = entity.flight_phase.value_or("");
  const auto reached = previous && !previous->waypoints.empty() ? Find(previous->waypoints.front(), legs) : std::nullopt;
  const auto best = BestSegment(entity, legs, reached);
  if (!best) return reference;

  const auto [first_leg, first_segment] = *best;
  reference.target_index = static_cast<std::int64_t>(first_leg);
  reference.max_speed_mps = 1.0;
  for (std::size_t leg = first_leg; leg < legs.size() && !IsOnStand(legs[leg]); ++leg) {
    const auto& [stage, speed_mps, path] = legs[leg];
    for (std::size_t i = leg == first_leg ? first_segment : 0; i + 1 < path.size(); ++i) {
      reference.waypoints.push_back({NumbersOf(path[i]), NumbersOf(path[i + 1]), speed_mps, std::string(stage)});
      reference.max_speed_mps = MaxOf(reference.max_speed_mps, speed_mps);
    }
    if (stage == "landing") break;
  }
  return reference;
}

}  // namespace aerodt::solutions::aam::mission

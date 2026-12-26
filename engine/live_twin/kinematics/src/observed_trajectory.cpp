#include "aerodt/engine/live_twin/observed_trajectory.hpp"

#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/live_twin/kinematics_motion.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin {

using foundation::numeric::Distance;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Sum;
using foundation::records::Json;
using foundation::records::OrNull;

namespace {

Ecef PlaceOf(const TrajectoryPoint& point) { return {point[1], point[2], point[3]}; }

}  // namespace

Json Trajectory::ToRecord() const {
  Json::List rows;
  rows.reserve(points.size());
  for (const auto& [time, x, y, z] : points) rows.push_back(Json::Array({time, x, y, z}));
  return Json::Object({{"schema_version", 1},
                       {"kind", "aircraft"},
                       {"reference_frame", "ecef_m"},
                       {"derivation", "estimated"},
                       {"span_seconds", span_s},
                       {"valid_until", OrNull(valid_until)},
                       {"points", std::move(rows)},
                       {"summary", summary},
                       {"note", note}});
}

std::optional<Trajectory> AircraftTrajectory(const contracts::TwinEntity& entity, const ProjectionModel& model, double seconds,
                                             std::optional<double> turn_rate_dps, std::optional<double> from_time) {
  const double target = from_time.value_or(entity.state_time);
  if (!entity.velocity_ecef_mps || !std::isfinite(target) || !std::isfinite(seconds) || seconds <= 0) return std::nullopt;
  const Ecef position = entity.position_ecef_m;
  const Ecef velocity = *entity.velocity_ecef_mps;
  const auto& valid_until = entity.valid_until;
  if (valid_until && target >= *valid_until) return std::nullopt;
  const double span = valid_until ? MinOf(seconds, *valid_until - target) : seconds;
  // What is drawn is `span`; what is computed runs a little past it so the display can keep sliding its window until it
  // asks again.
  const double covered =
      valid_until ? MinOf(span + kPredictionLeadSeconds, *valid_until - target) : span + kPredictionLeadSeconds;
  const double step = MaxOf(kPredictionStepSeconds, covered / (kMaxPredictionPoints - 1));
  const Ecef up = UpAt(entity.latitude_deg, entity.longitude_deg);
  const std::optional<double> turn = model.turns ? turn_rate_dps : std::nullopt;

  Trajectory path;
  path.points.reserve(kMaxPredictionPoints + 1);
  const auto add = [&](double moment) {
    const auto [x, y, z] = AdvanceState(position, velocity, up, turn, moment).position_m;
    path.points.push_back({target + moment, x, y, z});
  };
  for (double moment = 0.0; moment < covered + 1e-9; moment += step) add(moment);
  if (path.points.size() < 2) return std::nullopt;
  if (path.points.back()[0] < target + covered - 1e-9) add(covered);

  const double climb = Sum({up[0] * velocity[0], up[1] * velocity[1], up[2] * velocity[2]});
  const double speed_squared = Sum({velocity[0] * velocity[0], velocity[1] * velocity[1], velocity[2] * velocity[2]});
  const double ground = std::sqrt(MaxOf(0.0, speed_squared - climb * climb));
  const std::optional<double> heading = entity.heading_deg;
  path.span_s = span;
  path.valid_until = valid_until;
  path.summary = Json::Object(
      {{"model", model.model_id},
       {"model_label", model.label},
       {"seconds", span},
       {"requested_seconds", seconds},
       {"covered_seconds", covered},
       {"ground_speed_mps", ground},
       {"climb_mps", climb},
       {"heading_deg", OrNull(entity.heading_deg)},
       {"heading_end_deg", OrNull(HeadingAfter(heading, turn, span))},
       {"turn_rate_dps", OrNull(turn)},
       {"distance_m", Distance(PlaceOf(path.points.front()), PositionAt(path.points, target + span))},
       {"observation_age_seconds",
        entity.observation_time ? Json(MaxOf(0.0, target - *entity.observation_time)) : Json()},
       {"truncated", span < seconds}});
  path.note = "관측된 속도로 앞을 계산한 예상 경로입니다. 제출된 비행계획이나 측정된 궤적이 아닙니다.";
  return path;
}

Ecef PositionAt(std::span<const TrajectoryPoint> points, double moment) {
  if (points.empty()) throw std::out_of_range("list index out of range");
  if (moment <= points.front()[0]) return PlaceOf(points.front());
  for (std::size_t i = 1; i < points.size(); ++i) {
    const TrajectoryPoint& earlier = points[i - 1];
    const TrajectoryPoint& later = points[i];
    if (moment <= later[0]) {
      const double gap = later[0] - earlier[0];
      const double share = gap <= 0 ? 0.0 : (moment - earlier[0]) / gap;
      Ecef between;
      for (std::size_t axis = 0; axis < 3; ++axis) {
        between[axis] = earlier[axis + 1] + (later[axis + 1] - earlier[axis + 1]) * share;
      }
      return between;
    }
  }
  return PlaceOf(points.back());
}

}  // namespace aerodt::engine::live_twin

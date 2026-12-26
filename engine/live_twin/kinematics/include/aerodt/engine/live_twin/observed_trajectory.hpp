#pragma once

// Bounded aircraft projection from the active estimation model.

#include <array>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::live_twin {

inline constexpr double kPredictionStepSeconds = 1.0;
inline constexpr int kMaxPredictionPoints = 300;
inline constexpr double kPredictionLeadSeconds = 8.0;

// Time in seconds, then the place in ECEF metres.
using TrajectoryPoint = std::array<double, 4>;

// A path ahead of an aircraft, as the display draws it.
struct Trajectory {
  // How far ahead it is drawn. The points run a little past it, see AircraftTrajectory.
  double span_s{};
  // When the estimate behind it stops being valid.
  std::optional<contracts::Number> valid_until;
  std::vector<TrajectoryPoint> points;
  // What the display writes next to the path: the model, the speeds, the distance ...
  foundation::records::Json summary;
  std::string note;

  // As the web page receives it.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// What a path says about the model that made it, and whether that model turns.
struct ProjectionModel {
  std::string model_id;
  std::string label;
  bool turns{false};
};

// Where the estimation model says this aircraft goes next.
//
// A projection of the observed velocity - and, under a turning model, the observed turn rate - for `seconds` ahead, cut
// short where the estimate stops being valid. It is not a filed route and not a measured track. An aircraft whose state
// is already past its validity edge gets nothing: there is nothing left to project from.
//
// Starts at `from_time`, or at the time of the state.
[[nodiscard]] std::optional<Trajectory> AircraftTrajectory(const contracts::TwinEntity& entity, const ProjectionModel& model,
                                                           double seconds, std::optional<double> turn_rate_dps = {},
                                                           std::optional<double> from_time = {});

// The sampled position at `moment`, between the two points around it. There must be at least one point.
[[nodiscard]] foundation::geodesy::Ecef PositionAt(std::span<const TrajectoryPoint> points, double moment);

}  // namespace aerodt::engine::live_twin

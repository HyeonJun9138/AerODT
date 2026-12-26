#pragma once

// The immutable filter posterior and the public diagnostics that belong to an entity of the twin.
// The same fields as the dataclasses in engine/contracts/sensor_estimation.py.

#include <array>
#include <cstdint>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/field.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

// What the filter remembers between two observations. It is never written as text, so its numbers are plain doubles.
struct SensorPosterior {
  using Vector = std::array<double, 3>;

  Vector anchor{};                    // ECEF metres; position and velocity are relative to it, along `axes`
  std::array<Vector, 3> axes{};       // north, east, down
  Vector position{};
  Vector velocity{};
  std::array<Vector, 3> covariance{};  // for each axis: position, position with velocity, velocity
  double time{};
  double seen_gnss{};
  std::optional<Vector> attitude;     // heading, pitch, roll
  double attitude_time{};
  double seen_attitude{};
  std::int64_t gnss_outliers{0};
  std::int64_t attitude_outliers{0};
  std::optional<Vector> candidate;
  double candidate_time{0.0};
  std::int64_t candidate_count{0};
  bool barometer_used{false};
  double alignment_skew_s{0.0};
  double innovation_m{0.0};
  double correction_m{0.0};
  std::string outcome{"filtered"};
  // The settings and calibration profiles it was made with, as (name, value).
  std::vector<std::pair<std::string, foundation::records::Json>> signature;
  std::optional<double> stationary_since;
  std::optional<Vector> stationary_position;
  std::optional<Vector> stationary_attitude;
  std::int64_t stationary_motion_count{0};
  double stationary_motion_time{-1.0};
  double clock_offset_s{0.0};
  std::optional<double> motion_time_s;
  std::optional<double> candidate_motion_time_s;
  std::int64_t display_epoch{0};

  static constexpr auto Fields() {
    using Type = SensorPosterior;
    return std::tuple{Field{"anchor", &Type::anchor},
                      Field{"axes", &Type::axes},
                      Field{"position", &Type::position},
                      Field{"velocity", &Type::velocity},
                      Field{"covariance", &Type::covariance},
                      Field{"time", &Type::time},
                      Field{"seen_gnss", &Type::seen_gnss},
                      Field{"attitude", &Type::attitude},
                      Field{"attitude_time", &Type::attitude_time},
                      Field{"seen_attitude", &Type::seen_attitude},
                      Field{"gnss_outliers", &Type::gnss_outliers},
                      Field{"attitude_outliers", &Type::attitude_outliers},
                      Field{"candidate", &Type::candidate},
                      Field{"candidate_time", &Type::candidate_time},
                      Field{"candidate_count", &Type::candidate_count},
                      Field{"barometer_used", &Type::barometer_used},
                      Field{"alignment_skew_s", &Type::alignment_skew_s},
                      Field{"innovation_m", &Type::innovation_m},
                      Field{"correction_m", &Type::correction_m},
                      Field{"outcome", &Type::outcome},
                      Field{"signature", &Type::signature},
                      Field{"stationary_since", &Type::stationary_since},
                      Field{"stationary_position", &Type::stationary_position},
                      Field{"stationary_attitude", &Type::stationary_attitude},
                      Field{"stationary_motion_count", &Type::stationary_motion_count},
                      Field{"stationary_motion_time", &Type::stationary_motion_time},
                      Field{"clock_offset_s", &Type::clock_offset_s},
                      Field{"motion_time_s", &Type::motion_time_s},
                      Field{"candidate_motion_time_s", &Type::candidate_motion_time_s},
                      Field{"display_epoch", &Type::display_epoch}};
  }
  friend bool operator==(const SensorPosterior&, const SensorPosterior&) = default;
};

// What the screen says about the estimate. Written to the live stream: an age of `0` is not `0.0` there.
struct SensorEstimation {
  std::string mode;
  Number horizontal_sigma_m;
  Number vertical_sigma_m;
  Number correction_m;
  Number innovation_m;
  Number observation_age_s;
  Number raw_observation_age_s;
  Number prediction_seconds;
  std::int64_t gnss_outliers{};
  std::int64_t attitude_outliers{};
  bool barometer_used{};
  Number alignment_skew_s;
  Number attitude_age_s;
  Number clock_uncertainty_s;
  bool stationary{false};
  bool surface_constrained{false};

  static constexpr auto Fields() {
    using Type = SensorEstimation;
    return std::tuple{Field{"mode", &Type::mode},
                      Field{"horizontal_sigma_m", &Type::horizontal_sigma_m},
                      Field{"vertical_sigma_m", &Type::vertical_sigma_m},
                      Field{"correction_m", &Type::correction_m},
                      Field{"innovation_m", &Type::innovation_m},
                      Field{"observation_age_s", &Type::observation_age_s},
                      Field{"raw_observation_age_s", &Type::raw_observation_age_s},
                      Field{"prediction_seconds", &Type::prediction_seconds},
                      Field{"gnss_outliers", &Type::gnss_outliers},
                      Field{"attitude_outliers", &Type::attitude_outliers},
                      Field{"barometer_used", &Type::barometer_used},
                      Field{"alignment_skew_s", &Type::alignment_skew_s},
                      Field{"attitude_age_s", &Type::attitude_age_s},
                      Field{"clock_uncertainty_s", &Type::clock_uncertainty_s},
                      Field{"stationary", &Type::stationary},
                      Field{"surface_constrained", &Type::surface_constrained}};
  }
  friend bool operator==(const SensorEstimation&, const SensorEstimation&) = default;
};

}  // namespace aerodt::engine::contracts

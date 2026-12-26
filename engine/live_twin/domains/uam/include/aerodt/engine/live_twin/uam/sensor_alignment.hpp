#pragma once

// Bounded, time-aligned analytical navigation with covariance and innovation gates.

#include <optional>
#include <string>
#include <string_view>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/sensor_estimation.hpp"
#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/engine/live_twin/uam/sensor_covariance.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/models/sensor_calibration.hpp"
#include "aerodt/models/uam_alignment.hpp"

namespace aerodt::engine::live_twin::uam {

// The name of an externally flown aircraft in the twin.
[[nodiscard]] std::string EntityIdOf(std::string_view aircraft_id);

// Where one aircraft is at the time the twin asked for.
struct NavigationState {
  Vector position_ecef_m{};
  Vector velocity_ecef_mps{};
  foundation::geodesy::Geodetic geodetic;
  // Heading, pitch and roll. Missing AHRS is not a measurement of north/level: this is the last accepted attitude, or
  // nothing, while the public age and the stale quality disclose its lack of freshness.
  std::optional<Vector> attitude_deg;
  double observation_time{};
  double valid_until{};       // how long the state may be predicted
  bool stale{false};          // predicted as far as allowed, and held there
  bool discontinuity{false};  // it does not continue the track of `previous`
  contracts::SensorEstimation diagnostics;
  contracts::SensorPosterior posterior;  // what the next estimate starts from, inside the twin's entity
};

// The filter keeps nothing between two calls: the twin's snapshot owns the posterior. One filter serves every aircraft, from
// any number of threads.
class NavigationFilter {
 public:
  NavigationFilter(models::AlignmentModel model, models::KnownBias known_bias);

  // `previous` is the aircraft's entity in the last snapshot, or null. Only its name, the flight it belongs to and its
  // posterior are looked at. Nothing comes back without a usable fix, or once the last one has expired. Throws
  // std::bad_optional_access when it needs a field that cannot be read (see ReceivedSensors).
  [[nodiscard]] std::optional<NavigationState> Estimate(const contracts::ReceivedSensors& received, double target_time,
                                                        const contracts::TwinEntity* previous,
                                                        const models::AlignmentSettings& settings) const;

  // Takes the known errors off the readings that declare one. False when a sensor declares one that nobody knows: there is no
  // estimate from such readings. Estimate() does it by itself.
  [[nodiscard]] bool Calibrate(contracts::ReceivedSensors& received) const;

  // The model, with the settings an operator starts from.
  [[nodiscard]] const models::AlignmentModel& Model() const { return model_; }

 private:
  [[nodiscard]] bool TakeFix(contracts::SensorPosterior& state, const contracts::SensorPosterior& old,
                             const contracts::ReceivedSensors& received, const models::AlignmentSettings& settings,
                             double process_variance) const;
  void TakeAttitude(contracts::SensorPosterior& state, const contracts::AhrsReading& ahrs, double clock_offset_s,
                    double target_time, const models::AlignmentSettings& settings) const;

  models::AlignmentModel model_;
  models::KnownBias known_bias_;
};

}  // namespace aerodt::engine::live_twin::uam

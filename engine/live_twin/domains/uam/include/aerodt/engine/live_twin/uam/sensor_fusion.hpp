#pragma once

// Received sensor state estimation; the World snapshot owns the filter posterior.

#include <cstdint>
#include <optional>
#include <string>
#include <utility>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/prediction.hpp"
#include "aerodt/engine/contracts/sensor_packet.hpp"
#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/engine/live_twin/uam/sensor_alignment.hpp"
#include "aerodt/models/uam_alignment.hpp"

namespace aerodt::engine::live_twin::uam {

// What the picture shows of a received record besides the estimated motion.
struct ReportedAircraft {
  std::string process_id;
  std::string aircraft_id;
  std::string mission_id;
  std::int64_t continuity{};
  contracts::Number received_time;
  contracts::VehicleReading vehicle;  // the aircraft's own report, an empty one when there is none
  std::optional<contracts::SurfaceReference> deck;
  bool ground_waiting{false};
  std::optional<std::string> ground_action;
};

// The record as the filter reads it. Throws what a sensor that cannot be read ended with.
[[nodiscard]] contracts::ReceivedSensors SensorsFrom(const contracts::ReceivedPacket& record);
[[nodiscard]] ReportedAircraft ReportFrom(const contracts::ReceivedPacket& record);

// One aircraft of the twin's picture at `target_time`.
[[nodiscard]] contracts::TwinEntity EntityFrom(NavigationState state, ReportedAircraft report, contracts::Number target_time);

// The remaining route as its sender reported it, for the state the forecast starts from.
[[nodiscard]] contracts::UamPredictionIntent PredictionIntent(std::string entity_id, double state_time,
                                                              const contracts::SensorPacket& packet);

// One of these serves every aircraft, from any number of threads.
class SensorFusion {
 public:
  explicit SensorFusion(NavigationFilter filter) : filter_(std::move(filter)) {}

  // Nothing without a usable fix. `previous` is the aircraft's entity in the last snapshot, or null; the answer is what the
  // next call gets for it.
  [[nodiscard]] std::optional<contracts::TwinEntity> Estimate(const contracts::ReceivedPacket& record,
                                                              contracts::Number target_time,
                                                              const contracts::TwinEntity* previous,
                                                              const models::AlignmentSettings& settings) const;

  [[nodiscard]] const NavigationFilter& Filter() const { return filter_; }

 private:
  NavigationFilter filter_;
};

}  // namespace aerodt::engine::live_twin::uam

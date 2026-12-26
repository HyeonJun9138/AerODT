#pragma once

// What the twin makes of the packets of externally flown aircraft: one state for each at every step of the picture, the
// samples the learned forecast starts from, and the track behind one aircraft.

#include <array>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/data/simulation/prediction_history.hpp"
#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/sensor_packet.hpp"
#include "aerodt/engine/live_twin/uam/sensor_fusion.hpp"
#include "aerodt/models/uam_alignment.hpp"

namespace aerodt::platform::web_dashboard {

using ReceivedRecord = std::shared_ptr<const engine::contracts::ReceivedPacket>;

// The state of one aircraft at `target_time`, or nothing without a usable fix. `previous` is its entity in the last snapshot, or
// null. An accepted state also becomes a sample of `history`; nobody else may use the history meanwhile.
[[nodiscard]] std::optional<engine::contracts::TwinEntity> StepAircraft(
    const engine::live_twin::uam::SensorFusion& fusion, const std::string& entity_id,
    const engine::contracts::ReceivedPacket& record, engine::contracts::Number target_time,
    const engine::contracts::TwinEntity* previous, const models::AlignmentSettings& settings,
    data::simulation::ReceivedFlightHistory& history);

struct ReceivedTrack {
  struct Point {
    double longitude_deg{};
    double latitude_deg{};
    double altitude_m{};
    double time{};  // of the fix, by the twin's clock
  };
  std::vector<Point> points;             // since the last interruption
  std::optional<std::string> flight_id;  // of the last point
  bool flying{false};
};

// The accepted observations of the last seconds, the oldest record first. Outliers and long gaps are not joined.
[[nodiscard]] ReceivedTrack TrackOf(const engine::live_twin::uam::SensorFusion& fusion, const std::vector<ReceivedRecord>& past,
                                    const models::AlignmentSettings& settings);

}  // namespace aerodt::platform::web_dashboard

#include "aerodt/platform/web_dashboard/physical_input.hpp"

#include <string_view>

#include "aerodt/intelligence/prediction/uam_features.hpp"

namespace aerodt::platform::web_dashboard {

namespace contracts = engine::contracts;
namespace features = intelligence::prediction;
using contracts::ReceivedPacket;
using contracts::TwinEntity;
using data::simulation::ReceivedFlightHistory;
using engine::live_twin::uam::SensorFusion;
using models::AlignmentSettings;

namespace {

// Feature history is past accepted, stabilized World output. A rejected fix or outage is never labeled as a new observation.
bool IsAccepted(std::string_view mode) { return mode == "filtered" || mode == "aligned" || mode == "reacquired"; }

void KeepSample(ReceivedFlightHistory& history, const std::string& entity_id, const ReceivedPacket& record,
                const TwinEntity& entity) {
  // Includes the bounded World interpolation between sensor reports, while the entity keeps the actual observation time.
  const contracts::SensorPacket& packet = *record.packet;
  const contracts::UamPredictionIntent& route = packet.route.Get();
  const data::simulation::ReceivedFlight flight{packet.process_id, packet.mission_id, record.continuity};
  std::optional<features::PreviousFeatures> before;
  if (const auto* const kept = history.Find(entity_id, flight); kept && !kept->samples.empty()) {
    before = {kept->samples.back().time_s, kept->samples.back().values};
  }
  const double elapsed_s =
      packet.flight_elapsed_s ? *packet.flight_elapsed_s : entity.state_time - packet.mission_started_at - record.clock_offset_s;
  const auto sample = features::FeatureSample(entity, route, elapsed_s, before);
  if (!sample) return;
  const contracts::PredictionWaypoint& leg = route.waypoints.front();
  history.Append(entity_id, flight, entity.state_time, *sample, {route.target_index, leg.start, leg.end, leg.speed_mps});
}

}  // namespace

std::optional<TwinEntity> StepAircraft(const SensorFusion& fusion, const std::string& entity_id, const ReceivedPacket& record,
                                       contracts::Number target_time, const TwinEntity* previous,
                                       const AlignmentSettings& settings, ReceivedFlightHistory& history) {
  auto entity = fusion.Estimate(record, target_time, previous, settings);
  if (entity && IsAccepted(entity->estimation->mode)) KeepSample(history, entity_id, record, *entity);
  return entity;
}

ReceivedTrack TrackOf(const SensorFusion& fusion, const std::vector<ReceivedRecord>& past, const AlignmentSettings& settings) {
  ReceivedTrack track;
  std::optional<TwinEntity> previous;
  std::optional<double> seen;  // time of the last fix, by the sender's clock
  for (const auto& record : past) {
    const auto* const fix = record->Find(contracts::GnssReading::kSensorId);
    if (!fix || fix->sample_time == seen) continue;
    const double observed = fix->sample_time + record->clock_offset_s;
    auto current = fusion.Estimate(*record, observed, previous ? &*previous : nullptr, settings);
    if (!current) continue;
    seen = fix->sample_time;
    previous = std::move(current);
    const std::string& mode = previous->estimation->mode;
    if (mode == "outlier_rejected" || mode == "frozen") continue;
    if (previous->discontinuity) track.points.clear();
    track.points.push_back({previous->longitude_deg, previous->latitude_deg, previous->altitude_m, observed});
    track.flight_id = record->packet->mission_id;
  }
  track.flying = previous && previous->flight_phase != "parked";
  return track;
}

}  // namespace aerodt::platform::web_dashboard

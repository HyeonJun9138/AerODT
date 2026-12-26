#include "aerodt/engine/live_twin/uam/sensor_fusion.hpp"

#include <cstddef>
#include <variant>
#include <vector>

#include "aerodt/engine/live_twin/uam/sensor_covariance.hpp"
#include "aerodt/foundation/hash/sha2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::live_twin::uam {

using contracts::DisplayObservation;
using contracts::Number;
using contracts::ReceivedPacket;
using contracts::SensorPosterior;
using contracts::TwinEntity;
using foundation::records::Json;

namespace {

// A setting as Python's repr() writes it: the display contexts have always been named after that text.
std::string WrittenValue(const Json& value) {
  switch (value.kind()) {
    case Json::Kind::kBool: return value.AsBool() ? "True" : "False";
    case Json::Kind::kInteger: return std::to_string(value.AsInteger());
    case Json::Kind::kReal: return foundation::numeric::ShortestText(value.AsReal());
    case Json::Kind::kText: return "'" + value.AsText() + "'";  // the name of a calibration profile
    default: return "None";
  }
}

// Twelve digits that differ when the state was made with other settings or another calibration.
std::string SignatureDigits(const decltype(SensorPosterior::signature)& signature) {
  std::string text = "(";
  for (std::size_t i = 0; i < signature.size(); ++i) {
    if (i) text += ", ";
    text += "('" + signature[i].first + "', " + WrittenValue(signature[i].second) + ")";
  }
  text += signature.size() == 1 ? ",)" : ")";
  return foundation::hash::Sha256Hex(text).substr(0, 12);
}

template <typename Reading>
std::optional<Reading> ReadingOf(const ReceivedPacket& record) {
  const auto* const report = record.Find(Reading::kSensorId);
  return report ? std::optional(std::get<Reading>(report->reading.Get())) : std::nullopt;
}

// Publishes the accepted observation separately from current-time extrapolation. Held or rejected fixes keep their identity;
// no truth or extra navigation state.
DisplayObservation ObservationOf(const SensorPosterior& state, const ReportedAircraft& report,
                                 const contracts::SharedPart<contracts::SurfaceReference>& surface) {
  const Vector offset = Expand(state.position, state.axes);
  DisplayObservation pose;
  pose.time = state.motion_time_s ? *state.motion_time_s : state.time - state.clock_offset_s;
  pose.observation_time = state.time;
  pose.context = report.process_id + ":" + report.mission_id + ":" + std::to_string(report.continuity) + ":" +
                 SignatureDigits(state.signature) + ":" + std::to_string(state.display_epoch);
  pose.clock = state.motion_time_s ? "physical" : "utc";
  pose.position_ecef_m = Vector{state.anchor[0] + offset[0], state.anchor[1] + offset[1], state.anchor[2] + offset[2]};
  pose.velocity_ecef_mps = Expand(state.velocity, state.axes);
  if (state.attitude) {
    pose.heading_deg = (*state.attitude)[0];
    pose.pitch_deg = (*state.attitude)[1];
    pose.roll_deg = (*state.attitude)[2];
  }
  pose.tilt_deg = report.vehicle.tilt_deg;
  pose.rotor_radps = report.vehicle.rotor_radps;
  pose.surface_reference = surface;
  return pose;
}

}  // namespace

contracts::ReceivedSensors SensorsFrom(const ReceivedPacket& record) {
  const contracts::SensorPacket& packet = *record.packet;
  contracts::ReceivedSensors received;
  received.aircraft_id = packet.aircraft_id;
  received.continuity = record.continuity;
  received.readings = {.gnss = ReadingOf<contracts::GnssReading>(record),
                       .ahrs = ReadingOf<contracts::AhrsReading>(record),
                       .barometer = ReadingOf<contracts::BarometerReading>(record),
                       .imu = ReadingOf<contracts::ImuReading>(record),
                       .vehicle = ReadingOf<contracts::VehicleReading>(record)};
  received.clock_offset_s = record.clock_offset_s;
  received.clock_uncertainty_s = record.clock_uncertainty_s;
  received.intent_phase = packet.intent_phase;
  received.deck_altitude_m = packet.deck_altitude_m;
  received.ground_waiting = packet.ground_waiting;
  received.report_hz = packet.report_hz;
  return received;
}

ReportedAircraft ReportFrom(const ReceivedPacket& record) {
  const contracts::SensorPacket& packet = *record.packet;
  return {.process_id = packet.process_id,
          .aircraft_id = packet.aircraft_id,
          .mission_id = packet.mission_id,
          .continuity = record.continuity,
          .received_time = record.received_time,
          .vehicle = ReadingOf<contracts::VehicleReading>(record).value_or(contracts::VehicleReading()),
          .deck = packet.deck.Get(),
          .ground_waiting = packet.ground_waiting,
          .ground_action = packet.ground_action};
}

TwinEntity EntityFrom(NavigationState state, ReportedAircraft report, Number target_time) {
  const contracts::SharedPart<contracts::SurfaceReference> surface =
      report.deck ? contracts::SharedPart<contracts::SurfaceReference>(*report.deck) : std::nullopt;
  const auto& actuators = report.vehicle.actuator_observation;
  TwinEntity entity;
  entity.display_observation = ObservationOf(state.posterior, report, surface);
  entity.entity_id = EntityIdOf(report.aircraft_id);
  entity.name = std::move(report.aircraft_id);
  entity.kind = "uam";
  entity.position_ecef_m = state.position_ecef_m;
  entity.velocity_ecef_mps = state.velocity_ecef_mps;
  entity.latitude_deg = state.geodetic.latitude_deg;
  entity.longitude_deg = state.geodetic.longitude_deg;
  entity.altitude_m = state.geodetic.altitude_m;
  entity.state_time = target_time;
  entity.observation_time = state.observation_time;
  entity.received_time = report.received_time;
  entity.derivation = "estimated";
  entity.quality = state.stale ? "stale" : "valid";
  entity.source = "physical_uam";
  entity.model_id = "uam_covariance_alignment_v1";
  entity.visual_asset_id = actuators && actuators->airframe == "vtol-front-tiltrotor" ? "kp2a" : "projectairsim_airtaxi";
  entity.provenance = "physical_emulation";
  entity.valid_until = state.valid_until;
  entity.continuity_id = report.continuity;
  entity.discontinuity = state.discontinuity;
  if (state.attitude_deg) {
    entity.orientation_source = "attitude";
    entity.heading_deg = (*state.attitude_deg)[0];
    entity.pitch_deg = (*state.attitude_deg)[1];
    entity.roll_deg = (*state.attitude_deg)[2];
  }
  entity.tilt_deg = report.vehicle.tilt_deg;
  entity.rotor_radps = report.vehicle.rotor_radps;
  entity.flight_phase = std::move(report.vehicle.flight_phase);
  entity.ground_waiting = report.ground_waiting;
  entity.ground_action = std::move(report.ground_action);
  entity.surface_reference = surface;
  entity.estimation = std::move(state.diagnostics);
  entity.estimation_state = std::move(state.posterior);
  entity.actuator_observation = actuators;
  return entity;
}

contracts::UamPredictionIntent PredictionIntent(std::string entity_id, double state_time,
                                                const contracts::SensorPacket& packet) {
  contracts::UamPredictionIntent intent = packet.route.Get();
  intent.entity_id = std::move(entity_id);
  intent.state_time = state_time;
  return intent;
}

std::optional<TwinEntity> SensorFusion::Estimate(const ReceivedPacket& record, Number target_time, const TwinEntity* previous,
                                                 const models::AlignmentSettings& settings) const {
  contracts::ReceivedSensors received = SensorsFrom(record);
  if (!filter_.Calibrate(received)) return std::nullopt;
  auto state = filter_.Estimate(received, target_time, previous, settings);
  if (!state) return std::nullopt;
  return EntityFrom(std::move(*state), ReportFrom(record), target_time);
}

}  // namespace aerodt::engine::live_twin::uam

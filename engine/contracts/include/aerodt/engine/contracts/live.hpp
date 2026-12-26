#pragma once

// What the twin holds at one moment: the records the live stream, the recorder and the predictors read.
//
// Each struct has the fields of the Python dataclass of the same name (engine/contracts/live.py) in the same order,
// which is also the order of the text the browser reads. Python code makes and changes the dataclasses, C++ these;
// communication/python/contract_casters.hpp converts between them. A record does not change after it was made: a new
// state is a new record.

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/actuator_observation.hpp"
#include "aerodt/engine/contracts/field.hpp"
#include "aerodt/engine/contracts/sensor_estimation.hpp"

namespace aerodt::engine::contracts {

// The simulation's deck datum, in ellipsoidal metres, not a new position.
struct SurfaceReference {
  std::string vertiport_id;
  Number altitude_m;

  static constexpr auto Fields() {
    using Type = SurfaceReference;
    return std::tuple{Field{"vertiport_id", &Type::vertiport_id}, Field{"altitude_m", &Type::altitude_m}};
  }
  friend bool operator==(const SurfaceReference&, const SurfaceReference&) = default;
};

// Accepted past navigation observation for bounded, display-only playout.
struct DisplayObservation {
  Number time;
  Number observation_time;
  std::string context;
  std::string clock;
  Numbers<3> position_ecef_m;
  Numbers<3> velocity_ecef_mps;
  std::optional<Number> heading_deg;
  std::optional<Number> pitch_deg;
  std::optional<Number> roll_deg;
  std::optional<Number> tilt_deg;
  std::optional<Number> rotor_radps;
  SharedPart<SurfaceReference> surface_reference;

  static constexpr auto Fields() {
    using Type = DisplayObservation;
    return std::tuple{Field{"time", &Type::time},
                      Field{"observation_time", &Type::observation_time},
                      Field{"context", &Type::context},
                      Field{"clock", &Type::clock},
                      Field{"position_ecef_m", &Type::position_ecef_m},
                      Field{"velocity_ecef_mps", &Type::velocity_ecef_mps},
                      Field{"heading_deg", &Type::heading_deg},
                      Field{"pitch_deg", &Type::pitch_deg},
                      Field{"roll_deg", &Type::roll_deg},
                      Field{"tilt_deg", &Type::tilt_deg},
                      Field{"rotor_radps", &Type::rotor_radps},
                      Field{"surface_reference", &Type::surface_reference}};
  }
  friend bool operator==(const DisplayObservation&, const DisplayObservation&) = default;
};

// Cabinet socket location and representative aircraft-side port offset.
struct ChargingConnection {
  std::string charger_id;
  std::string vertiport_id;
  Number longitude_deg;
  Number latitude_deg;
  Number altitude_m;
  Number port_right_m;
  Number port_height_m;
  std::string state{"charging"};
  Number port_forward_m{0.0};

  static constexpr auto Fields() {
    using Type = ChargingConnection;
    return std::tuple{Field{"charger_id", &Type::charger_id},
                      Field{"vertiport_id", &Type::vertiport_id},
                      Field{"longitude_deg", &Type::longitude_deg},
                      Field{"latitude_deg", &Type::latitude_deg},
                      Field{"altitude_m", &Type::altitude_m},
                      Field{"port_right_m", &Type::port_right_m},
                      Field{"port_height_m", &Type::port_height_m},
                      Field{"state", &Type::state},
                      Field{"port_forward_m", &Type::port_forward_m}};
  }
  friend bool operator==(const ChargingConnection&, const ChargingConnection&) = default;
};

// Deck-relative offsets from the associated aircraft, in metres.
struct SkidCarrierPose {
  std::string equipment;
  std::string phase;
  Number north_m;
  Number east_m;
  Number heading_deg;
  bool reverse{};
  Number lift_m;
  Number grip;
  Number travel_m;

  static constexpr auto Fields() {
    using Type = SkidCarrierPose;
    return std::tuple{Field{"equipment", &Type::equipment},
                      Field{"phase", &Type::phase},
                      Field{"north_m", &Type::north_m},
                      Field{"east_m", &Type::east_m},
                      Field{"heading_deg", &Type::heading_deg},
                      Field{"reverse", &Type::reverse},
                      Field{"lift_m", &Type::lift_m},
                      Field{"grip", &Type::grip},
                      Field{"travel_m", &Type::travel_m}};
  }
  friend bool operator==(const SkidCarrierPose&, const SkidCarrierPose&) = default;
};

struct TwinEntity {
  std::string entity_id;
  std::string name;
  std::string kind;
  Numbers<3> position_ecef_m;
  std::optional<Numbers<3>> velocity_ecef_mps;
  Number latitude_deg;
  Number longitude_deg;
  Number altitude_m;
  std::optional<Number> heading_deg;
  Number state_time;
  std::optional<Number> observation_time;
  Number received_time;
  std::optional<Number> orbit_epoch;
  std::string derivation;
  std::string quality;
  std::string source;
  std::string model_id;
  std::string visual_asset_id;
  std::string provenance{"live"};
  std::string orientation_source{"unavailable"};
  // How the shipped 3D model was assigned: exact, series, representative, none.
  std::string visual_match{"representative"};
  std::optional<Number> valid_until;
  bool discontinuity{false};
  std::int64_t continuity_id{0};
  std::optional<Number> pitch_deg;
  std::optional<Number> roll_deg;
  std::optional<Number> tilt_deg;
  std::optional<Numbers<4>> control_surface_deg;
  std::optional<Number> rotor_radps;
  std::optional<std::string> flight_phase;
  bool ground_waiting{false};
  std::optional<std::string> ground_action;
  // Optional display registration against the active terrain provider. The authoritative ECEF position and altitude
  // above remain unchanged.
  SharedPart<SurfaceReference> surface_reference;
  SharedPart<SensorEstimation> estimation;
  // Last accepted observation posterior, not an additional current-state owner. It stays inside the program: the live
  // stream leaves it out.
  SharedPart<SensorPosterior> estimation_state;
  SharedPart<DisplayObservation> display_observation;
  SharedPart<ChargingConnection> charging_connection;
  // The battery as the day's energy model has it: a representative estimate, recorded and never enforced. Absent for
  // anything the twin does not fly.
  std::optional<Number> battery_pct;
  std::optional<std::string> charge_state;
  SharedPart<ActuatorObservation> actuator_observation;
  SharedPart<SkidCarrierPose> skid_carrier;

  static constexpr auto Fields() {
    using Type = TwinEntity;
    return std::tuple{Field{"entity_id", &Type::entity_id},
                      Field{"name", &Type::name},
                      Field{"kind", &Type::kind},
                      Field{"position_ecef_m", &Type::position_ecef_m},
                      Field{"velocity_ecef_mps", &Type::velocity_ecef_mps},
                      Field{"latitude_deg", &Type::latitude_deg},
                      Field{"longitude_deg", &Type::longitude_deg},
                      Field{"altitude_m", &Type::altitude_m},
                      Field{"heading_deg", &Type::heading_deg},
                      Field{"state_time", &Type::state_time},
                      Field{"observation_time", &Type::observation_time},
                      Field{"received_time", &Type::received_time},
                      Field{"orbit_epoch", &Type::orbit_epoch},
                      Field{"derivation", &Type::derivation},
                      Field{"quality", &Type::quality},
                      Field{"source", &Type::source},
                      Field{"model_id", &Type::model_id},
                      Field{"visual_asset_id", &Type::visual_asset_id},
                      Field{"provenance", &Type::provenance},
                      Field{"orientation_source", &Type::orientation_source},
                      Field{"visual_match", &Type::visual_match},
                      Field{"valid_until", &Type::valid_until},
                      Field{"discontinuity", &Type::discontinuity},
                      Field{"continuity_id", &Type::continuity_id},
                      Field{"pitch_deg", &Type::pitch_deg},
                      Field{"roll_deg", &Type::roll_deg},
                      Field{"tilt_deg", &Type::tilt_deg},
                      Field{"control_surface_deg", &Type::control_surface_deg},
                      Field{"rotor_radps", &Type::rotor_radps},
                      Field{"flight_phase", &Type::flight_phase},
                      Field{"ground_waiting", &Type::ground_waiting},
                      Field{"ground_action", &Type::ground_action},
                      Field{"surface_reference", &Type::surface_reference},
                      Field{"estimation", &Type::estimation},
                      Field{"estimation_state", &Type::estimation_state},
                      Field{"display_observation", &Type::display_observation},
                      Field{"charging_connection", &Type::charging_connection},
                      Field{"battery_pct", &Type::battery_pct},
                      Field{"charge_state", &Type::charge_state},
                      Field{"actuator_observation", &Type::actuator_observation},
                      Field{"skid_carrier", &Type::skid_carrier}};
  }
  friend bool operator==(const TwinEntity&, const TwinEntity&) = default;
};

struct SourceStatus {
  std::string id;
  std::string status;
  std::optional<Number> updated_at;
  std::string message;

  static constexpr auto Fields() {
    using Type = SourceStatus;
    return std::tuple{Field{"id", &Type::id}, Field{"status", &Type::status}, Field{"updated_at", &Type::updated_at},
                      Field{"message", &Type::message}};
  }
  friend bool operator==(const SourceStatus&, const SourceStatus&) = default;
};

struct Snapshot {
  std::int64_t schema_version{};
  std::int64_t sequence{};
  Number state_time;
  std::vector<TwinEntity> entities;
  std::vector<SourceStatus> sources;
  // Which run of the twin's clock this belongs to. State time only ever rises *within* an epoch: that is what stops a
  // late source or a corrected estimate from making the twin appear to go backwards. Looking at another instant on
  // purpose, replaying a scheduled day and coming back from it, is a new epoch, and everything downstream re-anchors
  // instead of trying to interpolate across the change.
  std::int64_t epoch{0};

  static constexpr auto Fields() {
    using Type = Snapshot;
    return std::tuple{Field{"schema_version", &Type::schema_version}, Field{"sequence", &Type::sequence},
                      Field{"state_time", &Type::state_time},         Field{"entities", &Type::entities},
                      Field{"sources", &Type::sources},               Field{"epoch", &Type::epoch}};
  }
  friend bool operator==(const Snapshot&, const Snapshot&) = default;
};

// What this twin claims to do. The dictionary CAPABILITIES in engine/contracts/live.py.
struct Capabilities {
  bool perception_track_fusion{false};
  bool situation_assessment{false};
  bool mission_resources{false};
  bool environment{false};
  bool airspace_assessment{false};

  static constexpr auto Fields() {
    using Type = Capabilities;
    return std::tuple{Field{"perception_track_fusion", &Type::perception_track_fusion},
                      Field{"situation_assessment", &Type::situation_assessment},
                      Field{"mission_resources", &Type::mission_resources},
                      Field{"environment", &Type::environment},
                      Field{"airspace_assessment", &Type::airspace_assessment}};
  }
  friend bool operator==(const Capabilities&, const Capabilities&) = default;
};

}  // namespace aerodt::engine::contracts

#include "aerodt/solutions/aam/mission/fleet_frame.hpp"

#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/communication/web/wire_snapshot.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {

using engine::contracts::TwinEntity;
using engine::simulation::AircraftNow;
using foundation::geodesy::Ecef;
using foundation::records::Numbers;

namespace {

void RefuseInfinite(double angle_deg) {
  if (std::isinf(angle_deg)) throw std::invalid_argument("math domain error");
}

[[nodiscard]] Numbers<3> ToNumbers(const Ecef& vector) {
  const auto [x, y, z] = vector;
  return {x, y, z};
}

}  // namespace

Ecef PlaceOnTheWire(double latitude_deg, double longitude_deg, double altitude_m) {
  RefuseInfinite(latitude_deg);
  RefuseInfinite(longitude_deg);
  constexpr double kA = 6378137.0;
  constexpr double kF = 1 / 298.257223563;
  constexpr double kE2 = kF * (2 - kF);
  const double latitude = foundation::numeric::Radians(latitude_deg);
  const double longitude = foundation::numeric::Radians(longitude_deg);
  const double sin_lat = std::sin(latitude);
  const double cos_lat = std::cos(latitude);
  const double n = kA / std::sqrt(1 - kE2 * sin_lat * sin_lat);
  return {(n + altitude_m) * cos_lat * std::cos(longitude), (n + altitude_m) * cos_lat * std::sin(longitude),
          (n * (1 - kE2) + altitude_m) * sin_lat};
}

std::optional<Ecef> VelocityOnTheWire(double latitude_deg, double longitude_deg, std::optional<double> heading_deg,
                                      double speed_mps, double climb_mps) {
  if (!heading_deg || (speed_mps == 0.0 && climb_mps == 0.0)) return std::nullopt;
  RefuseInfinite(latitude_deg);
  RefuseInfinite(longitude_deg);
  RefuseInfinite(*heading_deg);
  // The ground part of the speed. A total that is all climb leaves none.
  const double ground = std::sqrt(foundation::numeric::MaxOf(0.0, speed_mps * speed_mps - climb_mps * climb_mps));
  return foundation::geodesy::VelocityEcef(latitude_deg, longitude_deg, *heading_deg, ground, climb_mps);
}

TwinEntity ToEntity(const AircraftNow& aircraft, double epoch_s) {
  TwinEntity entity;
  entity.entity_id = "scenario:" + aircraft.aircraft_id;
  entity.name = aircraft.aircraft_id;
  if (aircraft.flight_id && !aircraft.flight_id->empty()) entity.name.append(", ").append(*aircraft.flight_id);
  entity.kind = "uam";
  entity.position_ecef_m = ToNumbers(PlaceOnTheWire(aircraft.latitude_deg, aircraft.longitude_deg, aircraft.altitude_m));
  // The engine knows how fast this is going and which way. Without it nothing downstream can project the aircraft forward.
  std::optional<Ecef> velocity =
      VelocityOnTheWire(aircraft.latitude_deg, aircraft.longitude_deg,
                        aircraft.heading_deg ? std::optional(aircraft.heading_deg->Real()) : std::nullopt, aircraft.speed_mps,
                        aircraft.climb_mps);
  // Where the nose points is not where it goes during a turn or a sideslip: the measured vector, if there is one.
  if (aircraft.velocity_ned_mps) {
    const auto& [north, east, down] = *aircraft.velocity_ned_mps;
    velocity = VelocityOnTheWire(aircraft.latitude_deg, aircraft.longitude_deg,
                                 foundation::numeric::Degrees(std::atan2(east, north)),
                                 foundation::numeric::Hypot(north, east, down), -down)
                   .value_or(Ecef{0.0, 0.0, 0.0});
  }
  if (velocity) entity.velocity_ecef_mps = ToNumbers(*velocity);
  entity.latitude_deg = aircraft.latitude_deg;
  entity.longitude_deg = aircraft.longitude_deg;
  entity.altitude_m = aircraft.altitude_m;
  entity.heading_deg = aircraft.heading_deg;
  entity.state_time = epoch_s;
  entity.observation_time = epoch_s;
  entity.received_time = epoch_s;
  entity.derivation = "simulated";
  entity.quality = "nominal";
  entity.source = "scenario";
  entity.model_id = "asset_states";
  entity.visual_asset_id = aircraft.asset_id;
  entity.provenance = "simulation";
  entity.orientation_source = aircraft.engine == "native-fastphysics-simpleflight" ? "attitude" : "ground_track";
  entity.visual_match = "representative";
  entity.pitch_deg = aircraft.pitch_deg;
  entity.roll_deg = aircraft.roll_deg;
  entity.tilt_deg = aircraft.tilt_deg;
  entity.control_surface_deg = aircraft.control_surface_deg;
  entity.rotor_radps = aircraft.rotor_radps;
  entity.flight_phase = aircraft.phase;
  entity.ground_waiting = aircraft.ground_waiting;
  entity.ground_action = aircraft.ground_action;
  entity.surface_reference = aircraft.surface_reference;
  entity.charging_connection = aircraft.charging_connection;
  entity.battery_pct = aircraft.battery_pct;
  entity.charge_state = aircraft.charge_state;
  entity.actuator_observation = aircraft.actuator_observation;
  entity.skid_carrier = aircraft.skid_carrier;
  return entity;
}

FleetFrame::FleetFrame(double time_s, double epoch_s, std::vector<AircraftNow> aircraft)
    : time_s_(time_s), epoch_s_(epoch_s), aircraft_(std::move(aircraft)) {
  entities_.reserve(aircraft_.size());
  for (const AircraftNow& one : aircraft_) entities_.push_back(ToEntity(one, epoch_s_));
}

const std::string& FleetFrame::Text() const {
  // Not std::call_once: what the writing throws goes to everybody who asks, not only to the first.
  const std::lock_guard guard(writing_);
  if (!written_) {
    text_ = communication::web::EncodeEntities(entities_);
    written_ = true;
  }
  return text_;
}

}  // namespace aerodt::solutions::aam::mission

#include "aerodt/engine/contracts/pilot_vehicle.hpp"

#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::contracts {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;

void RequireFinite(double value, const char* name) {
  if (!std::isfinite(value)) throw std::invalid_argument(std::string(name) + " must be finite");
}

}  // namespace

PilotGuidanceGoal PilotGuidanceGoal::Of(double heading_deg, double down_m, double speed_mps) {
  RequireFinite(heading_deg, "heading_deg");
  RequireFinite(down_m, "down_m");
  RequireFinite(speed_mps, "speed_mps");
  if (speed_mps < 0) throw std::invalid_argument("speed_mps cannot be negative");
  return {.heading_deg = foundation::numeric::FloorModulo(heading_deg, 360), .down_m = down_m, .speed_mps = speed_mps};
}

Json PilotGuidanceGoal::ToRecord() const {
  return Json::Object({{"heading_deg", heading_deg}, {"down_m", down_m}, {"speed_mps", speed_mps}});
}

void PilotVehicleCommand::Validate() const {
  if (schema_version != kSchemaVersion) throw std::invalid_argument("unsupported Pilot -> Runtime command schema");
  if (command_id.empty() || pilot_id.empty() || vehicle_id.empty())
    throw std::invalid_argument("command, pilot and vehicle identifiers are required");
  if (source != "manual" && source != "automatic" && source != "assisted")
    throw std::invalid_argument("unsupported pilot source: " + source);
  if (flight_mode != "multirotor" && flight_mode != "fixed_wing")
    throw std::invalid_argument("unsupported flight mode: " + flight_mode);
  if (sequence <= 0) throw std::invalid_argument("sequence must be a positive integer");
  RequireFinite(issued_at_s, "issued_at_s");
  RequireFinite(expires_at_s, "expires_at_s");
  if (expires_at_s < issued_at_s) throw std::invalid_argument("expires_at_s cannot precede issued_at_s");
  RequireFinite(throttle, "throttle");
  if (throttle < 0 || throttle > 1) throw std::invalid_argument("throttle must be within 0..1");
  for (const auto& [name, value] : {std::pair{"roll", roll}, std::pair{"pitch", pitch}, std::pair{"yaw", yaw}}) {
    RequireFinite(value, name);
    if (value < -1 || value > 1) throw std::invalid_argument(std::string(name) + " must be within -1..1");
  }
}

Json PilotVehicleCommand::ToRecord() const {
  Json record = Json::Object({{"schema_version", schema_version},
                       {"message_type", "pilot_vehicle_command"},
                       {"direction", "pilot_to_runtime"},
                       {"command_id", command_id},
                       {"pilot_id", pilot_id},
                       {"vehicle_id", vehicle_id},
                       {"flight_id", OrNull(flight_id)},
                       {"source", source},
                       {"sequence", sequence},
                       {"issued_at_s", issued_at_s},
                       {"expires_at_s", expires_at_s},
                       {"throttle", throttle},
                       {"roll", roll},
                       {"pitch", pitch},
                       {"yaw", yaw},
                       {"flight_mode", flight_mode},
                       {"guidance", guidance ? guidance->ToRecord() : Json(nullptr)}});
  if (direct_power) record.Set("direct_power", true);  // named only when it is so: the records before 2026-12-31 have no such name
  return record;
}

Telemetry::Telemetry(const PilotSample& sample)
    : latitude_deg(sample.latitude_deg),
      longitude_deg(sample.longitude_deg),
      altitude_m(sample.altitude_m),
      heading_deg(sample.heading_deg),
      pitch_deg(sample.pitch_deg),
      roll_deg(sample.roll_deg),
      tilt_deg(sample.tilt_deg),
      climb_mps(sample.climb_mps),
      ground_speed_mps(sample.ground_speed_mps),
      velocity_ned_mps(sample.velocity_ned_mps),
      route_target_index(sample.route_target_index),
      control_surface_deg(sample.control_surface_deg),
      actuator_observation(sample.actuator_observation),
      rotor_radps(sample.rotor_radps),
      speed_mps(sample.speed_mps),
      grounded(sample.grounded),
      north_mps(sample.north_mps),
      east_mps(sample.east_mps),
      segment_index(sample.segment_index),
      phase_index(sample.phase_index),
      phase_elapsed(sample.phase_elapsed),
      done(sample.done),
      physics_time_s(sample.physics_time_s),
      guidance(sample.guidance),
      whole(true) {}

bool Telemetry::IsEmpty() const {
  const auto nothing = [](const auto&... values) { return (!values && ...); };
  return !whole &&
         nothing(latitude_deg, longitude_deg, altitude_m, heading_deg, pitch_deg, roll_deg, tilt_deg, climb_mps, ground_speed_mps,
                 velocity_ned_mps, route_target_index, control_surface_deg, actuator_observation, rotor_radps, speed_mps,
                 grounded, north_mps, east_mps, segment_index, phase_index, phase_elapsed, done, physics_time_s, guidance);
}

}  // namespace aerodt::engine::contracts

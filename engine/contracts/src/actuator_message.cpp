#include "aerodt/engine/contracts/actuator_message.hpp"

#include <optional>
#include <utility>
#include <vector>

namespace aerodt::engine::contracts {
namespace {

using foundation::records::Json;

template <typename Value>
void AppendIfThere(Json::Record& record, const char* name, const std::optional<Value>& value) {
  if (value) record.Append(name, Json(*value));
}

template <typename Part, typename Fill>
[[nodiscard]] Json GroupOf(const std::vector<Part>& parts, const Fill& fill) {
  Json::Record group;
  for (const Part& part : parts) {
    Json::Record members;
    fill(part, members);
    group.Set(part.id, Json(std::move(members)));
  }
  return Json(std::move(group));
}

}  // namespace

Json MessageOf(const ActuatorObservation& observation) {
  Json::Record message;
  message.Append("schema_version", observation.schema_version);
  message.Append("package_id", observation.package_id);
  message.Append("package_version", observation.package_version);
  message.Append("airframe", observation.airframe);
  AppendIfThere(message, "controller_id", observation.controller_id);
  AppendIfThere(message, "mass_kg", observation.mass_kg);
  AppendIfThere(message, "manual_speed_limit_mps", observation.manual_speed_limit_mps);
  AppendIfThere(message, "manual_operating_speed_mps", observation.manual_operating_speed_mps);
  AppendIfThere(message, "commanded_speed_mps", observation.commanded_speed_mps);
  message.Append("physics_time_s", observation.physics_time_s);
  message.Append("rotors", GroupOf(observation.rotors, [](const RotorObservation& rotor, Json::Record& members) {
                   members.Append("thrust_n", rotor.thrust_n);
                   members.Append("speed_radps", rotor.speed_radps);
                   members.Append("tilt_actual_rad", rotor.tilt_actual_rad);
                 }));
  message.Append("tilts", GroupOf(observation.tilts, [](const TiltObservation& tilt, Json::Record& members) {
                   members.Append("rotor_id", tilt.rotor_id);
                   members.Append("command", tilt.command);
                   members.Append("actual_rad", tilt.actual_rad);
                   AppendIfThere(members, "target_rad", tilt.target_rad);
                   AppendIfThere(members, "rate_radps", tilt.rate_radps);
                 }));
  message.Append("surfaces", GroupOf(observation.surfaces, [](const SurfaceObservation& surface, Json::Record& members) {
                   members.Append("actual_rad", surface.actual_rad);
                 }));
  return Json(std::move(message));
}

}  // namespace aerodt::engine::contracts

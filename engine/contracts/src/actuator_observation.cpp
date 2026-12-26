#include "aerodt/engine/contracts/actuator_observation.hpp"

#include <cstddef>
#include <string_view>

namespace aerodt::engine::contracts {
namespace {

using foundation::records::Json;
using foundation::records::RecordError;

void Read(const Json& value, std::string& field) { field = value.AsText(); }
void Read(const Json& value, Number& field) { field = value.AsNumber(); }

// One part of a group: its id is the key, the other fields are the members of the object.
template <typename Part>
Part PartOf(const std::string& id, const Json& item) {
  Part part;
  std::size_t known = 0;
  ForEachField<Part>([&](const auto& field) {
    auto& target = part.*(field.member);
    if (field.name == "id") {
      Read(Json(id), part.id);
      return;
    }
    const Json* const value = item.Find(field.name);
    if (value) ++known;
    if constexpr (requires { target.has_value(); }) {
      if (value && !value->IsNull()) Read(*value, target.emplace());
    } else {
      Read(value ? *value : item.At(field.name), target);  // At() names the member that is missing
    }
  });
  if (known != item.Size()) throw RecordError("actuator observation '" + id + "' has a member nobody knows");
  return part;
}

template <typename Part>
std::vector<Part> GroupOf(const Json& group) {
  std::vector<Part> parts;
  parts.reserve(group.Size());
  for (const auto& [id, item] : group.AsRecord().Members()) parts.push_back(PartOf<Part>(id, item));
  return parts;
}

std::optional<Number> NumberIf(const Json& message, std::string_view name) {
  const Json* const value = message.Find(name);
  return value && !value->IsNull() ? std::optional(value->AsNumber()) : std::nullopt;
}

}  // namespace

ActuatorObservation ActuatorObservation::FromRecord(const Json& message) {
  ActuatorObservation observation;
  observation.schema_version = message.At("schema_version").AsInteger();
  observation.package_id = message.At("package_id").AsText();
  observation.package_version = message.At("package_version").AsText();
  observation.airframe = message.At("airframe").AsText();
  observation.physics_time_s = message.At("physics_time_s").AsNumber();
  observation.rotors = GroupOf<RotorObservation>(message.At("rotors"));
  observation.tilts = GroupOf<TiltObservation>(message.At("tilts"));
  observation.surfaces = GroupOf<SurfaceObservation>(message.At("surfaces"));
  observation.controller_id = message.TextIf("controller_id");
  observation.mass_kg = NumberIf(message, "mass_kg");
  observation.manual_speed_limit_mps = NumberIf(message, "manual_speed_limit_mps");
  observation.manual_operating_speed_mps = NumberIf(message, "manual_operating_speed_mps");
  observation.commanded_speed_mps = NumberIf(message, "commanded_speed_mps");
  return observation;
}

}  // namespace aerodt::engine::contracts

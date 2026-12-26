#include "aerodt/engine/dynamics/civil.hpp"

#include <algorithm>
#include <stdexcept>
#include <string>
#include <vector>

namespace aerodt::engine::dynamics {
namespace {

using foundation::records::Json;
using models::FlightModel;

constexpr const char* kVehicle = "aam.tiltrotor";

[[nodiscard]] bool Lists(const Json& names, const Json& name) {
  const auto& list = names.AsList();
  return std::ranges::find(list, name) != list.end();
}

[[nodiscard]] bool SameText(const Json* value, const std::string& text) { return value && value->IsText() && value->AsText() == text; }

// Every rotor of the package and no other, and one hinge for each rotor that tilts. The two halves of a hinge come from the same
// moment: the angle it measured is the one its rotor shows, also where a rear hinge turns the other way.
[[nodiscard]] bool SameActuators(const Json* rotors, const Json* tilts, const FlightModel& expected) {
  if (!rotors || !rotors->IsRecord() || !tilts || !tilts->IsRecord()) return false;
  const auto& ids = expected.rotor_ids;
  if (rotors->Size() != ids.size() || !std::ranges::all_of(ids, [&](const std::string& id) { return rotors->Contains(id); })) return false;
  if (tilts->Size() != expected.tilting_rotor_ids.size()) return false;
  std::vector<std::string> remaining = expected.tilting_rotor_ids;
  for (const auto& [name, hinge] : tilts->AsRecord().Members()) {
    const Json* id = hinge.Find("rotor_id");
    if (!id || !id->IsText() || !std::erase(remaining, id->AsText())) return false;
    const Json* measured = hinge.Find("actual_rad");
    const Json* shown = rotors->At(id->AsText()).Find("tilt_actual_rad");
    if (!measured || measured->IsNull() || !shown || !(*measured == *shown)) return false;
  }
  return true;
}

[[nodiscard]] bool SameAircraft(const Json& actual, const FlightModel& expected) {
  const Json* schema = actual.Find("schema_version");
  const Json* mass = actual.Find("mass_kg");
  return schema && *schema == Json(1) && SameText(actual.Find("package_id"), expected.package_id) &&
         SameText(actual.Find("package_version"), expected.package_version) &&
         SameText(actual.Find("controller_id"), expected.controller_id) && SameText(actual.Find("airframe"), expected.airframe) && mass &&
         *mass == Json(expected.mass_kg) && SameActuators(actual.Find("rotors"), actual.Find("tilts"), expected);
}

}  // namespace

AamDynamics AamDynamics::FromCatalog(const Json& catalog) {
  const Json* uses = catalog.At("vehicles").Find(kVehicle);
  const Json* entry = uses ? uses->Find("serving") : nullptr;
  if (!entry) throw std::invalid_argument("'" + std::string(kVehicle) + "'의 serving 동역학이 등록되어 있지 않습니다.");
  const Json& engine = entry->At("engine");
  const Json* registered = engine.IsText() ? catalog.At("engines").Find(engine.AsText()) : nullptr;
  if (!registered || !Lists(registered->At("controllers"), entry->At("controller"))) {
    throw std::invalid_argument("기체와 동역학 제어기 연결을 확인하세요. " + std::string(kVehicle));
  }
  if (engine != Json("native_rigid_body") || entry->At("controller") != Json("simple_flight")) {
    throw std::invalid_argument("flight_model: AAM 실행기와 제어기 연결을 확인하세요.");
  }
  return {.step_s = entry->At("step_s").AsReal()};
}

void CheckObservation(const Json& actual, const FlightModel& expected, const AamDynamics& dynamics, bool first_tick) {
  const Json* clock = actual.Find("physics_time_s");
  if (SameAircraft(actual, expected) && (!first_tick || (clock && *clock == Json(dynamics.step_s)))) return;
  throw std::invalid_argument("flight_model: " + expected.id + " 모델 패키지와 실행 파일이 일치하지 않습니다.");
}

}  // namespace aerodt::engine::dynamics

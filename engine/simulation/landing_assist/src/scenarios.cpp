#include "aerodt/engine/simulation/landing_assist/scenarios.hpp"

#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/random/numpy_generator.hpp"

namespace aerodt::engine::simulation::landing_assist {
namespace {

using foundation::records::Json;

[[nodiscard]] ObjectClass KindOfHazard(const std::string& name) {
  for (const ObjectClass kind :
       {ObjectClass::kPerson, ObjectClass::kVehicle, ObjectClass::kAircraft, ObjectClass::kDebris, ObjectClass::kDrone}) {
    if (name == NameOf(kind)) return kind;
  }
  throw std::invalid_argument("알 수 없는 물체 종류입니다: " + name);
}

[[nodiscard]] std::vector<Keyframe> PathOf(const Json& rows) {
  std::vector<Keyframe> path;
  for (const Json& row : rows.AsList()) {
    if (row.AsList().size() != 5) throw foundation::records::RecordError("a row of a path needs t, x, y, z and yaw_deg");
    const auto value = [&row](std::size_t index) { return row.At(index).AsReal(); };
    path.push_back({value(0), value(1), value(2), value(3), value(4)});
  }
  return path;
}

[[nodiscard]] SceneObject Placed(std::int32_t id, const Hazard& hazard) {
  switch (hazard.kind) {
    case ObjectClass::kPerson: return MakePerson(id, hazard.path, hazard.appear_s, hazard.vanish_s);
    case ObjectClass::kVehicle: return MakeGroundVehicle(id, hazard.path, hazard.appear_s, hazard.vanish_s);
    case ObjectClass::kDrone: return MakeDrone(id, hazard.path, hazard.appear_s, hazard.vanish_s);
    // A parked aircraft is there from beginning to end, and debris stays once it has fallen.
    case ObjectClass::kAircraft: return MakeParkedAircraft(id, hazard.x, hazard.y, hazard.yaw_deg);
    case ObjectClass::kDebris: return MakeDebris(id, hazard.x, hazard.y, hazard.solid, hazard.yaw_deg, hazard.appear_s);
    case ObjectClass::kStructure: break;
  }
  throw std::invalid_argument("a structure belongs to the site, not to a scenario");
}

}  // namespace

Hazard Hazard::FromRecord(const Json& record) {
  Hazard hazard;
  const std::string& kind = record.At("kind").AsText();
  hazard.appear_s = record.RealOr("appear_s", hazard.appear_s);
  hazard.vanish_s = record.RealOr("vanish_s", hazard.vanish_s);
  hazard.kind = KindOfHazard(kind);
  if (hazard.kind == ObjectClass::kAircraft || hazard.kind == ObjectClass::kDebris) {
    const bool debris = hazard.kind == ObjectClass::kDebris;
    if (const Json* const size = debris ? record.Find("size") : nullptr) {
      std::vector<double> sizes_m;
      for (const Json& value : size->AsList()) sizes_m.push_back(value.AsReal());
      hazard.solid = Solid::FromSizes(SolidKind::kBox, sizes_m);
    } else {
      hazard.solid = Solid::Box(0.55, 0.42, 0.3);
    }
    hazard.x = record.At("x").AsReal();
    hazard.y = record.At("y").AsReal();
    hazard.yaw_deg = record.RealOr("yaw", debris ? 20.0 : 0.0);
  } else {
    hazard.path = PathOf(record.At("path"));
  }
  return hazard;
}

BuiltScenario BuildScenario(const ScenarioFlight& flight, std::shared_ptr<const DeckSite> site) {
  std::vector<SceneObject> objects;
  objects.reserve(site->structures.size() + flight.hazards.size());
  for (const Structure& structure : site->structures)
    objects.push_back(MakeStructure(100 + static_cast<std::int32_t>(objects.size()), structure));
  std::int32_t next_id = 1;
  for (const Hazard& hazard : flight.hazards) objects.push_back(Placed(next_id++, hazard));

  ApproachSettings settings;
  settings.course_deg = flight.course_deg;
  settings.wind_mps = flight.wind_mps;
  settings.wind_phase = foundation::random::NumpyGenerator(flight.seed).Uniform(0.0, 2 * foundation::numeric::kPi);
  return {DeckScene(std::move(site), std::move(objects)), ApproachProfile(settings)};
}

}  // namespace aerodt::engine::simulation::landing_assist

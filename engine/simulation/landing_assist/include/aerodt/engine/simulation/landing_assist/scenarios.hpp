#pragma once

// A landing scenario made into the things of one run: the scene on the deck and the approach that is flown.

#include <cstdint>
#include <memory>
#include <vector>

#include "aerodt/engine/simulation/landing_assist/approach.hpp"
#include "aerodt/engine/simulation/landing_assist/scene.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation::landing_assist {

// Something a scenario puts on the deck. People, vehicles and drones follow `path`; aircraft and debris lie at x, y.
struct Hazard {
  ObjectClass kind{ObjectClass::kPerson};
  std::vector<Keyframe> path;
  double x{};
  double y{};
  double yaw_deg{};
  Solid solid;  // the size of debris
  double appear_s{-kEver};
  double vanish_s{kEver};

  [[nodiscard]] static Hazard FromRecord(const foundation::records::Json& record);
};

struct ScenarioFlight {
  std::vector<Hazard> hazards;
  double course_deg{0.0};
  double wind_mps{3.0};
  std::uint64_t seed{0};  // decides how the gusts begin
};

struct BuiltScenario {
  DeckScene scene;
  ApproachProfile approach;
};

// The map's structures get the ids from 100 on, the hazards those from 1 on.
[[nodiscard]] BuiltScenario BuildScenario(const ScenarioFlight& flight, std::shared_ptr<const DeckSite> site);

}  // namespace aerodt::engine::simulation::landing_assist

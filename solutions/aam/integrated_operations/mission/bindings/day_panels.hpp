#pragma once

// What the session, the physical fleet and the tests share of the panels of a day (day_panels.hpp). The panels are worked out
// without the lock of Python: a function of Python that replaces one of the engine takes it for itself.

#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/solutions/aam/mission/day_panels.hpp"

namespace aerodt::solutions::aam::mission {

// The C++ engine of a Python object; null when it has none. Loading the binding of the engine has made the class known.
[[nodiscard]] inline engine::simulation::ScenarioEngine* NativeEngineOf(py::handle engine) {
  using engine::simulation::ScenarioEngine;
  if (!engine || engine.is_none() || !py::detail::get_type_info(typeid(ScenarioEngine)) || !py::isinstance<ScenarioEngine>(engine)) {
    return nullptr;
  }
  return &engine.cast<ScenarioEngine&>();
}
[[noreturn]] inline void ThrowNoNativeEngine() {
  throw py::type_error("a day needs a ScenarioEngine (tests: ScenarioEngine.bare), not a stand-in");
}

// The panels that need no more than the day and at most the name of an aircraft, a flight or a deck.
enum class Panel { kAircraft, kFlight, kTrack, kHolds, kPilots, kPassengers, kVertiport, kVertiports, kSchedule };
[[nodiscard]] inline Panel PanelOf(std::string_view name) {
  constexpr std::pair<std::string_view, Panel> kNames[]{
      {"aircraft", Panel::kAircraft},     {"flight", Panel::kFlight},       {"track", Panel::kTrack},
      {"holds", Panel::kHolds},           {"pilots", Panel::kPilots},       {"passengers", Panel::kPassengers},
      {"vertiport", Panel::kVertiport},   {"vertiports", Panel::kVertiports}, {"schedule", Panel::kSchedule}};
  for (const auto& [known, panel] : kNames) {
    if (known == name) return panel;
  }
  throw py::value_error("no panel of a day: " + std::string(name));
}

// Every panel but the schedule, which needs the history of the day too. `state` is the one of the day.
[[nodiscard]] inline foundation::records::Json AnswerOf(Panel panel, FleetRows& fleet, DeckPeople& people, const std::string& id,
                                                        std::string_view state) {
  engine::simulation::ScenarioEngine& engine = fleet.Engine();
  switch (panel) {
    case Panel::kAircraft: return AircraftPanel(fleet, id);
    case Panel::kFlight: return fleet.FlightDetail(id);
    case Panel::kTrack: return TrackPanel(engine, id);
    case Panel::kHolds: return HoldsPanel(engine);
    case Panel::kPilots: return PilotsPanel(fleet, state);
    case Panel::kPassengers: return PassengersPanel(engine, people);
    case Panel::kVertiport: return VertiportPanel(fleet, id);
    case Panel::kVertiports: return VertiportSummary(fleet);
    case Panel::kSchedule: break;
  }
  throw py::value_error("the schedule of a deck is asked of its session");
}

// What a day that is not loaded answers.
[[nodiscard]] inline foundation::records::Json AnswerWithoutADay(Panel panel) {
  if (panel == Panel::kHolds) return foundation::records::Json::Array();
  return panel == Panel::kPilots ? PilotsPanelWithoutADay() : foundation::records::Json();
}

}  // namespace aerodt::solutions::aam::mission

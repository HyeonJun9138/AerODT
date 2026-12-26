#pragma once

// What the open windows of a browser ask about a day that is being flown: one function per panel, which answers the record
// that is sent. The names in it, their order and what is a whole number are the contract with the browser.
//
// Read only: nothing here moves the day, commands a pilot or keeps a second state of it. The caller owns the engine while he
// asks (the session with its lock, the physical fleet between two steps).

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <string_view>
#include <tuple>
#include <unordered_map>
#include <vector>

#include "aerodt/data/simulation/operations_history.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/mission/ground_crew.hpp"
#include "aerodt/solutions/aam/mission/operations_capture.hpp"

namespace aerodt::solutions::aam::mission {

// The rows of the aircraft (ScenarioEngine::State) at one moment, each made when somebody asks for it and then kept.
class FleetRows {
 public:
  using Json = foundation::records::Json;
  using Aircraft = engine::simulation::Aircraft;

  explicit FleetRows(engine::simulation::ScenarioEngine& engine) : engine_(engine) {}
  // Somebody has read them already (`states()`), and will ask for every aircraft: the log is sorted by flight once.
  FleetRows(engine::simulation::ScenarioEngine& engine, std::vector<Json> rows);

  [[nodiscard]] engine::simulation::ScenarioEngine& Engine() const { return engine_; }
  // Throws MissingField for an aircraft that is not among the rows that were handed in.
  [[nodiscard]] const Json& Of(const std::shared_ptr<Aircraft>& aircraft);
  // `flight`, `clearance` and the last `events` of a flight; null for one nobody knows.
  [[nodiscard]] Json FlightDetail(const std::string& flight_id);

 private:
  engine::simulation::ScenarioEngine& engine_;
  std::unordered_map<std::string, Json> rows_;
  bool complete_{false};
  std::unordered_map<std::string, std::vector<engine::simulation::LogLine>> lines_;  // by flight, when complete
};

// The people on the decks of one day, as far as an answer depends on earlier ones: the ground crew (ground_crew.hpp), and the
// ways of those who wait in the lounges, which stay the same for ten minutes. A day has one of these from its loading to its
// end, also through a reset; a new day has a new one.
class DeckPeople {
 public:
  GroundCrew crew;

  // The deck of a layout; null for a vertiport without one. The layout is kept: its address is what the crew know it by.
  [[nodiscard]] CrewDeckPtr DeckOf(const std::string& vertiport_id, const engine::simulation::LayoutPtr& layout);
  // The walk of `count` passengers from the lift to the queue at a stand; null when the stand has no lounge.
  [[nodiscard]] const foundation::records::Json& PartyAt(const std::string& vertiport_id,
                                                         const engine::simulation::LayoutPtr& layout, const std::string& stand,
                                                         int count);

 private:
  struct Known {
    engine::simulation::LayoutPtr layout;
    CrewDeckPtr deck;
  };
  using PartyKey = std::tuple<const models::VertiportLayout*, std::string, int>;
  std::vector<Known> decks_;
  std::map<PartyKey, foundation::records::Json> parties_;
};

// ---- aircraft and flights: day_panels_flights.cpp ----------------------------------------------

// One airframe, whether it is flying or standing on a deck. Its id may have its kind before it (`aircraft:A1`). Null for one
// nobody knows, as with the next two.
[[nodiscard]] foundation::records::Json AircraftPanel(FleetRows& fleet, const std::string& aircraft_id);
// Where one airframe has been on the flight it is flying or just flew.
[[nodiscard]] foundation::records::Json TrackPanel(engine::simulation::ScenarioEngine& engine, const std::string& aircraft_id);
[[nodiscard]] foundation::records::Json HoldsPanel(const engine::simulation::ScenarioEngine& engine);
// The aircraft that have a flight, and the rules of their pilots. `state` is the one of the day: `playing` ...
[[nodiscard]] foundation::records::Json PilotsPanel(FleetRows& fleet, std::string_view state);
[[nodiscard]] foundation::records::Json PilotsPanelWithoutADay();
// What the analysis needs of the day, taken while it stands still. The events are those of `history`; `now.plans` stays empty.
[[nodiscard]] RunningDay CaptureDay(engine::simulation::ScenarioEngine& engine);

// ---- people on the decks: day_panels_passengers.cpp --------------------------------------------

// Everybody walking to or from an aircraft right now, the parked robots and the ground crew.
[[nodiscard]] foundation::records::Json PassengersPanel(engine::simulation::ScenarioEngine& engine, DeckPeople& people);
// Who waits in the lounges for the next flight of a parked aircraft.
[[nodiscard]] foundation::records::Json::List Gathering(engine::simulation::ScenarioEngine& engine, DeckPeople& people,
                                                        double now_s);
[[nodiscard]] foundation::records::Json::List GroundCrewRows(engine::simulation::ScenarioEngine& engine, DeckPeople& people,
                                                             double now_s);

// ---- the decks: day_panels_vertiports.cpp ------------------------------------------------------

// Where this aircraft is going on the surface of this deck; null when it is not on it.
[[nodiscard]] foundation::records::Json Movement(FleetRows& fleet, const std::shared_ptr<engine::simulation::Aircraft>& aircraft,
                                                 const std::string& vertiport_id);
// What one deck is doing: who is on it, who is coming, who is waiting.
[[nodiscard]] foundation::records::Json VertiportPanel(FleetRows& fleet, const std::string& vertiport_id);
// All decks at once, for whoever watches all of them.
[[nodiscard]] foundation::records::Json VertiportSummary(FleetRows& fleet);
// Every planned movement of one deck. `history` knows how the flights ended that nobody flies any more.
[[nodiscard]] foundation::records::Json DeckSchedulePanel(FleetRows& fleet, const data::simulation::OperationsHistory& history,
                                                          const std::string& vertiport_id);

// How an answer is sent: one line without spaces, letters as they are. Throws for a number that is none.
[[nodiscard]] std::string AnswerText(const foundation::records::Json& answer);

}  // namespace aerodt::solutions::aam::mission

// Everybody on foot on the decks: passengers on their way, those who wait in the lounges, and the ground crew.
#include <algorithm>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/engine/simulation/skid_transport.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_schedule.hpp"
#include "aerodt/solutions/aam/mission/day_panels.hpp"

namespace aerodt::solutions::aam::mission {

using engine::simulation::Aircraft;
using engine::simulation::AircraftPtr;
using engine::simulation::CarrierPhase;
using engine::simulation::FlightPtr;
using engine::simulation::GroundJob;
using engine::simulation::LayoutPtr;
using engine::simulation::PassengerWalk;
using engine::simulation::ScenarioEngine;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;

namespace {

constexpr std::int64_t kSchemaVersion = 1;
constexpr std::int64_t kCrewSchema = 2;
constexpr std::string_view kCrewAsset = "kenney_blocky_person_q";
constexpr std::int64_t kSeatsOfAnUnknownCabin = 4;
// Before the boarding begins: the walk of the waiting ends there, and the one of the boarding goes on from the same places.
constexpr double kJustBeforeBoardingS = -0.5;

[[nodiscard]] Json OrNull(const Json* value) { return value ? *value : Json(); }

// What the screen needs of a boarding schedule. The way of the crew is in the rows of the crew; airframes without it still need
// the two times that move the steps.
[[nodiscard]] Json WalkOf(const Json& schedule, bool alighting) {
  Json::Record walk;
  for (const char* const name : {"count", "path", "distances_m", "walk_mps", "walk_s", "enter_s", "release_s", "duration_s",
                                 "asset_id", "height_m"}) {
    walk.Append(name, schedule.At(name));
  }
  walk.Append("door_side", OrNull(schedule.Find("door_side")));
  walk.Append("path_height_offsets_m", OrNull(schedule.Find("path_height_offsets_m")));
  for (const char* const name : {"passenger_routes", "boarding_motion", "walk_height_m", "walk_width_m", "walk_visible",
                                 "exterior_limit_m", "lounge"}) {
    if (const Json* const value = schedule.Find(name)) walk.Append(name, *value);
  }
  if (const Json* const crew = schedule.Find("crew"); crew && crew->Truthy()) {
    Json::Record times;
    for (const char* const name : {"at_post_s", "hold_s"}) {
      if (const Json* const value = crew->Find(name)) times.Append(name, *value);
    }
    walk.Append("crew", Json(std::move(times)));
  }
  walk.Append("datum", OrNull(schedule.Find("datum")));
  walk.Append("alighting", alighting);
  return Json(std::move(walk));
}

[[nodiscard]] std::optional<std::string> Named(const std::string& text) {
  return text.empty() ? std::nullopt : std::optional(text);
}

[[nodiscard]] std::optional<StairPlan> StairOf(const std::shared_ptr<const PassengerWalk>& walk) {
  if (!walk || !walk->record.Truthy()) return std::nullopt;
  return StairPlan::FromRecord(walk->record);
}

// The day of the engine, as the ground crew look at it.
class EngineCrewDay final : public CrewDay {
 public:
  EngineCrewDay(ScenarioEngine& engine, DeckPeople& people) : engine_(engine), people_(people) {
    fleet_.reserve(engine.fleet->Size());
    for (const auto& [id, aircraft] : *engine.fleet) {
      aircraft_.push_back(aircraft);
      fleet_.push_back(Seen(*aircraft));
    }
  }

  const std::vector<CrewAircraft>& Fleet() override { return fleet_; }

  std::vector<std::pair<std::string, std::uintptr_t>> Decks() override {
    std::vector<std::pair<std::string, std::uintptr_t>> decks;
    for (const auto& [id, port] : *engine_.vertiports) {
      const CrewDeckPtr deck = DeckAt(id);
      decks.emplace_back(id, deck ? deck->layout_id : 0);
    }
    return decks;
  }

  CrewDeckPtr DeckAt(const std::string& vertiport_id) override { return people_.DeckOf(vertiport_id, engine_.Layout(vertiport_id)); }
  double DeckHeightM(const std::string& vertiport_id) override { return engine_.DeckHeightOf(vertiport_id); }
  double GroundRadiusM(const CrewAircraft& aircraft) override { return engine_.GroundRadius(Original(aircraft)); }
  const models::AircraftDoor& DoorOf(const std::string& asset_id) override { return engine_.TypeOf(asset_id)->door; }
  double WorkerForwardM(const std::string& asset_id) override {
    return engine_.charging_ports ? engine_.charging_ports(asset_id).worker_forward_m : 0.0;
  }
  std::optional<engine::simulation::ChargingConnection> ConnectionOf(const CrewAircraft& aircraft) override {
    const auto socket = engine::simulation::scenario_energy::Connect(engine_, *Original(aircraft));
    return socket ? std::optional(*socket) : std::nullopt;
  }

 private:
  [[nodiscard]] const AircraftPtr& Original(const CrewAircraft& aircraft) const {
    return aircraft_.at(static_cast<std::size_t>(&aircraft - fleet_.data()));
  }

  [[nodiscard]] static CrewAircraft Seen(const Aircraft& aircraft) {
    CrewAircraft found;
    found.aircraft_id = aircraft.aircraft_id;
    found.asset_id = aircraft.asset_id;
    found.phase = aircraft.phase;
    found.vertiport = Named(aircraft.vertiport);
    found.stand = Named(aircraft.stand);
    found.airborne = aircraft.IsAirborne();
    found.place = {aircraft.longitude, aircraft.latitude};
    found.heading_deg = aircraft.heading.value_or(0.0);
    found.speed_mps = aircraft.speed_mps;
    if (const FlightPtr& flight = aircraft.flight) {
      found.flight = CrewAircraft::Flight{flight->flight_id, flight->origin, flight->destination, Named(flight->arrival_stand)};
    }
    if (found.flight && (found.phase == "gate_out" || found.phase == "gate_in")) {
      found.elapsed_s = aircraft.elapsed;
      if (aircraft.clearance) found.cleared_stand = aircraft.clearance->stand;
      found.waits_on_ground = aircraft.instruction->WaitsOnGround();
      found.has_passengers = aircraft.passengers != 0;
      if (found.has_passengers && aircraft.route) {
        if (found.phase == "gate_out") found.boarding = StairOf(aircraft.route->boarding);
        if (found.phase == "gate_in") found.alighting = StairOf(aircraft.route->alighting);
      }
    }
    if (found.phase == Aircraft::kParked && found.vertiport && found.stand) {
      if (const auto& unloading = aircraft.unloading) {
        found.unloading = CrewAircraft::Unloading{unloading->from_s, unloading->duration_s, StairOf(unloading->schedule)};
      }
      if (aircraft.energy->parked_at_s) {
        found.parked_at_s = aircraft.energy->parked_at_s;
        found.charge_state = aircraft.energy->charge_state;
        found.connect_delay_s = aircraft.energy->profile->connect_delay_s;
      }
    }
    return found;
  }

  ScenarioEngine& engine_;
  DeckPeople& people_;
  std::vector<AircraftPtr> aircraft_;
  std::vector<CrewAircraft> fleet_;  // of `aircraft_`, in the same places
};

[[nodiscard]] Json::List RowsOf(const std::vector<CrewRow>& crew) {
  Json::List rows;
  rows.reserve(crew.size());
  for (const CrewRow& row : crew) rows.push_back(row.ToRecord());
  return rows;
}

// The robots that stand in their places beside the taxiways. One that works is drawn with its aircraft.
[[nodiscard]] Json::List ParkedCarriers(ScenarioEngine& engine) {
  std::set<std::string> busy;
  for (const auto& [id, aircraft] : *engine.fleet) {
    if (aircraft->ground && aircraft->ground->carrier) busy.insert(aircraft->ground->equipment.value_or(""));
  }
  Json::List parked;
  for (const auto& [port, record] : *engine.vertiports) {
    const LayoutPtr layout = engine.Layout(port);
    const std::shared_ptr<const engine::simulation::CarrierHomes> homes = engine.CarrierHomesOf(port);
    for (const auto& [robot, home] : *homes) {
      if (busy.contains(robot)) continue;
      if (!layout->boarding.frame) throw foundation::records::MissingField("frame");
      const auto place = models::LocalToGlobal(*layout->boarding.frame, home.bay_m.east_m, home.bay_m.north_m);
      parked.push_back(Json::Object({{"equipment", robot},
                                     {"vertiport", port},
                                     {"latitude", place.latitude_deg},
                                     {"longitude", place.longitude_deg},
                                     {"heading_deg", home.heading_deg},
                                     {"deck_m", engine.DeckHeightOf(port)}}));
    }
  }
  return parked;
}

// The flight whose passengers come up to the lounge of this aircraft; null when it has none to wait for.
[[nodiscard]] FlightPtr AwaitedFlight(const ScenarioEngine& engine, const Aircraft& aircraft) {
  const std::shared_ptr<GroundJob>& job = aircraft.ground;
  if (aircraft.phase == "gate_out" && job && !job->carrier_gate.value_or("").empty() &&
      (!job->carrier || job->carrier->phase == CarrierPhase::kApproach || job->carrier->phase == CarrierPhase::kEngage)) {
    return aircraft.flight;
  }
  if (!aircraft.IsParked() || aircraft.flight || !aircraft.HasNextFlight()) {
    return nullptr;
  }
  const auto* const next = engine.flights->Find((*aircraft.flights)[static_cast<std::size_t>(aircraft.next_flight)]);
  return next ? *next : nullptr;
}

}  // namespace

// ---- what is kept between two questions --------------------------------------------------------

CrewDeckPtr DeckPeople::DeckOf(const std::string& vertiport_id, const LayoutPtr& layout) {
  if (!layout->boarding.frame) return nullptr;
  for (const Known& known : decks_) {
    if (known.layout == layout && known.deck->vertiport_id == vertiport_id) return known.deck;
  }
  auto deck = std::make_shared<CrewDeck>();
  deck->vertiport_id = vertiport_id;
  deck->layout_id = reinterpret_cast<std::uintptr_t>(layout.get());
  deck->boarding = {layout, &layout->boarding};
  deck->ground = {layout, &layout->ground};
  decks_.push_back({layout, deck});  // for good: another layout must not come to lie at this address
  return deck;
}

const Json& DeckPeople::PartyAt(const std::string& vertiport_id, const LayoutPtr& layout, const std::string& stand, int count) {
  constexpr std::size_t kMost = 512;
  const PartyKey key{layout.get(), stand, count};
  if (const auto known = parties_.find(key); known != parties_.end()) return known->second;
  if (!DeckOf(vertiport_id, layout)) {  // which keeps the layout: without that nothing may be remembered by its address
    static const Json kNobody;
    return kNobody;
  }
  Json walk;
  if (const auto party = models::GatherParty(layout->boarding, stand, count)) {
    walk = party->ToRecord();
    walk.Set("datum", Json());
  }
  if (parties_.size() >= kMost) parties_.clear();
  return parties_.emplace(key, std::move(walk)).first->second;
}

// ---- the panel ---------------------------------------------------------------------------------

// The next passengers of a parked aircraft come up in the lift of its lounge and stand in the queue about ten minutes before the
// flight can be dispatched. For the screen only: nothing here changes when anybody boards.
Json::List Gathering(ScenarioEngine& engine, DeckPeople& people, double now_s) {
  Json::List rows;
  for (const auto& [id, aircraft] : *engine.fleet) {
    const FlightPtr flight = AwaitedFlight(engine, *aircraft);
    if (!flight || flight->origin != aircraft->vertiport || aircraft->stand.empty()) continue;
    const double expected_s = MaxOf(flight->off_block_s, aircraft->ready_s);
    if (now_s < expected_s - models::kGatherS) continue;
    const std::int64_t count = std::min(flight->passengers, flight->seats != 0 ? flight->seats : kSeatsOfAnUnknownCabin);
    const Json& walk =
        people.PartyAt(aircraft->vertiport, engine.Layout(aircraft->vertiport), aircraft->stand, static_cast<int>(count));
    if (walk.IsNull()) continue;
    Json::Record row{{"aircraft_id", aircraft->aircraft_id},
                     {"flight_id", flight->flight_id},
                     {"phase", "gathering"},
                     {"vertiport", aircraft->vertiport},
                     {"stand", aircraft->stand},
                     // held just short of the boarding until the aircraft is really dispatched
                     {"elapsed_s", RoundToDigits(MinOf(now_s - expected_s, kJustBeforeBoardingS), 1)},
                     {"duration_s", 0.0},
                     {"count", count},
                     {"on_board", 0},
                     {"deck_m", RoundToDigits(engine.DeckHeightOf(aircraft->vertiport), 2)}};
    row.Append("walk", walk);
    rows.push_back(Json(std::move(row)));
  }
  return rows;
}

Json::List GroundCrewRows(ScenarioEngine& engine, DeckPeople& people, double now_s) {
  EngineCrewDay day(engine, people);
  return RowsOf(people.crew.Rows(day, now_s));
}

// Only aircraft that are boarding or unloading are in `aircraft`: a handful even on a busy morning.
Json PassengersPanel(ScenarioEngine& engine, DeckPeople& people) {
  const double now_s = engine.time_s;
  Json::List walking, cabins;
  for (const auto& [id, aircraft] : *engine.fleet) {
    const Json flow = engine.PassengerFlow(aircraft, now_s);
    const Json* const seated = flow.Find("on_board");
    cabins.push_back(Json::Object({{"aircraft_id", aircraft->aircraft_id}, {"on_board", seated ? *seated : Json(0)}}));
    if (flow.IsNull() || flow.At("phase") == Json("aboard")) continue;
    const auto& unloading = aircraft->unloading;
    const std::shared_ptr<const PassengerWalk> walk =
        unloading ? unloading->schedule : aircraft->route ? aircraft->route->boarding : nullptr;
    if (!walk || !walk->record.Truthy()) continue;
    const Json* const named = flow.Find("flight_id");
    const Json flight_id = named && named->Truthy() ? *named
                           : aircraft->flight       ? Json(aircraft->flight->flight_id)
                           : unloading              ? Json(unloading->flight_id)
                                                    : Json();
    const Json& vertiport = flow.At("vertiport");
    Json::Record row{{"aircraft_id", aircraft->aircraft_id},
                     {"flight_id", flight_id},
                     {"phase", flow.At("phase")},
                     {"vertiport", vertiport},
                     {"stand", flow.At("stand")},
                     {"elapsed_s", flow.At("elapsed_s")},
                     {"duration_s", flow.At("duration_s")},
                     {"count", flow.At("count")},
                     {"on_board", flow.At("on_board")},
                     // People stand on the deck and not on the ground under it.
                     {"deck_m", vertiport.Truthy() ? Json(RoundToDigits(engine.DeckHeightOf(vertiport.AsText()), 2)) : Json()}};
    row.Append("walk", WalkOf(walk->record, flow.At("phase") == Json("alighting")));
    walking.push_back(Json(std::move(row)));
  }
  for (Json& row : Gathering(engine, people, now_s)) walking.push_back(std::move(row));
  Json::List parked = ParkedCarriers(engine);
  EngineCrewDay day(engine, people);
  Json::List crew = RowsOf(people.crew.Rows(day, now_s));
  Json stations = ToRecord(people.crew.Stations(day));
  // Member by member: a list in braces would copy every walk, and the day stands still meanwhile.
  Json::Record answer{{"schema_version", kSchemaVersion}, {"time_s", RoundToDigits(now_s, 1)}};
  answer.Append("parked_carriers", std::move(parked));
  answer.Append("clock", models::ClockText(now_s));
  answer.Append("aircraft", std::move(walking));
  answer.Append("cabins", std::move(cabins));
  answer.Append("crew", std::move(crew));
  answer.Append("crew_schema", kCrewSchema);
  answer.Append("crew_stations", std::move(stations));
  answer.Append("crew_asset_id", kCrewAsset);
  return Json(std::move(answer));
}

}  // namespace aerodt::solutions::aam::mission

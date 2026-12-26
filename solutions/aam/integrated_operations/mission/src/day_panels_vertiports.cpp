// The panels of the decks: one of them, all of them, and the planned movements of one.
#include <algorithm>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/pad_timeline.hpp"
#include "aerodt/engine/simulation/psu_seat.hpp"
#include "aerodt/engine/simulation/stand_tables.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_schedule_members.hpp"
#include "aerodt/models/terminal_board.hpp"
#include "aerodt/solutions/aam/mission/day_panels.hpp"

namespace aerodt::solutions::aam::mission {

using data::simulation::OperationsHistory;
using engine::simulation::Aircraft;
using engine::simulation::AircraftPtr;
using engine::simulation::CarrierPhase;
using engine::simulation::FlightPtr;
using engine::simulation::GroundJob;
using engine::simulation::RouteEnd;
using engine::simulation::ScenarioEngine;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::TextOrNull;
using models::BoardFlight;

namespace {

constexpr std::size_t kPadSlotsShown = 8;
constexpr double kStandsStillMps = 0.01;

// What the PSU reads of an aircraft in the picture of all decks. Flight histories, guidance and the energy stay away.
constexpr std::string_view kTrackMembers[]{
    "aircraft_id",    "flight_id",   "phase",       "origin",         "destination",     "vertiport",
    "latitude_deg",   "longitude_deg", "heading_deg", "altitude_m",     "battery_pct",     "ground_waiting",
    "carrier_pending", "carrier_wait_s", "hold_seconds", "engine",      "pilot_failed"};
constexpr std::string_view kInstructionMembers[]{"action",     "reason",       "clearance", "clearance_reason",
                                                 "traffic_id", "blocked_by",   "wait_seconds", "entry_s",
                                                 "ready_s",    "holding_slot", "holding_target"};

template <std::size_t kCount>
[[nodiscard]] Json::Record PartOf(const Json& row, const std::string_view (&members)[kCount]) {
  Json::Record part;
  for (const std::string_view name : members) {
    if (const Json* const value = row.Find(name)) part.Append(std::string(name), *value);
  }
  return part;
}

// ---- movements ---------------------------------------------------------------------------------

// Which end of a flight each stage on a deck belongs to: the operator of a deck answers for its own surface, so who taxies out
// is the departure deck's and who rolls in the arrival deck's, whatever the aircraft's own `vertiport` says in between.
enum class DeckEnd { kNone, kDeparture, kArrival };
[[nodiscard]] DeckEnd EndOf(std::string_view phase) {
  if (phase == "gate_out" || phase == "takeoff") return DeckEnd::kDeparture;
  if (phase == "landing" || phase == "gate_in" || phase == "charge") return DeckEnd::kArrival;
  return DeckEnd::kNone;
}

// The deck on whose surface the aircraft moves; null when it moves on none.
[[nodiscard]] const std::string* DeckUnder(const Aircraft& aircraft) {
  const DeckEnd end = EndOf(aircraft.phase);
  if (!aircraft.flight || !aircraft.route || end == DeckEnd::kNone) return nullptr;
  return end == DeckEnd::kDeparture ? &aircraft.flight->origin : &aircraft.flight->destination;
}

// Somebody has hold of it: it waits for a robot, or stands on one.
[[nodiscard]] bool IsHandled(const Aircraft& aircraft) {
  const std::shared_ptr<GroundJob> job = aircraft.ground;
  if (!job || job->carrier_gate.value_or("").empty()) return false;
  return !job->carrier || job->carrier->phase != CarrierPhase::kLoaded || aircraft.speed_mps < kStandsStillMps;
}

// ---- the board ---------------------------------------------------------------------------------

[[nodiscard]] std::string_view TextOf(const Json& row, std::string_view name) {
  const Json* const value = row.Find(name);
  return value && value->IsText() ? std::string_view(value->AsText()) : std::string_view();
}
[[nodiscard]] bool Says(const Json& row, std::string_view name) {
  const Json* const value = row.Find(name);
  return value && value->Truthy();
}

[[nodiscard]] models::BoardFlightState LiveOf(const Json& row) {
  models::BoardFlightState live;
  live.aircraft_id = TextOf(row, "aircraft_id");
  live.stage = models::StageOf(TextOf(row, "phase"));
  if (const Json* const carrier = row.Find("skid_carrier"); carrier && carrier->Truthy()) live.carrier_phase = TextOf(*carrier, "phase");
  live.carrier_pending = Says(row, "carrier_pending");
  live.airborne = Says(row, "airborne");
  live.holding = Says(row, "holding");
  return live;
}

// Who flies it, by flight; of two the last one counts.
[[nodiscard]] std::unordered_map<std::string, AircraftPtr> FliersOf(const ScenarioEngine& engine) {
  std::unordered_map<std::string, AircraftPtr> fliers;
  for (const auto& [id, aircraft] : *engine.fleet) {
    if (aircraft->flight && !aircraft->flight->flight_id.empty()) fliers[aircraft->flight->flight_id] = aircraft;
  }
  return fliers;
}

// The flights of the day that leave from or come to this deck when `wanted(due_s)` says so. The text in them belongs to the
// engine and to the rows of the fleet.
template <typename Wanted>
[[nodiscard]] std::vector<BoardFlight> FlightsOfDeck(FleetRows& fleet, const std::string& vertiport_id, Wanted&& wanted) {
  const ScenarioEngine& engine = fleet.Engine();
  const auto fliers = FliersOf(engine);
  std::vector<BoardFlight> day;
  for (const auto& [key, flight] : *engine.flights) {
    const bool leaves = flight->origin == vertiport_id, arrives = flight->destination == vertiport_id;
    if ((!leaves && !arrives) || flight->flight_id.empty()) continue;
    BoardFlight found;
    found.departure = {flight->origin, flight->origin_name, flight->departure_stand, flight->departure_fato,
                       flight->off_block_s, flight->lift_off_s};
    found.arrival = {flight->destination, flight->destination_name, flight->arrival_stand, flight->arrival_fato,
                     flight->in_block_s, flight->touchdown_s};
    const auto shown = [&](const models::BoardFlightEnd& end) {
      const std::optional<double> due = end.Due();
      return due && wanted(*due);
    };
    if (!(leaves && shown(found.departure)) && !(arrives && shown(found.arrival))) continue;
    found.flight_id = flight->flight_id;
    found.aircraft_id = flight->aircraft_id;
    found.passengers = flight->passengers;
    found.seats = flight->seats;
    if (const auto flier = fliers.find(flight->flight_id); flier != fliers.end()) found.live = LiveOf(fleet.Of(flier->second));
    day.push_back(std::move(found));
  }
  return day;
}

}  // namespace

// Where it goes from and to is a stand and a pad, or a pad on its own.
Json Movement(FleetRows& fleet, const AircraftPtr& aircraft, const std::string& vertiport_id) {
  const std::string* const deck = DeckUnder(*aircraft);
  if (!deck || *deck != vertiport_id) return {};
  const std::string& phase = aircraft->phase;
  const models::FlightRow& flight = *aircraft->flight;
  const bool departs = EndOf(phase) == DeckEnd::kDeparture;
  const std::shared_ptr<const RouteEnd> end = departs ? aircraft->route->departure : aircraft->route->arrival;
  std::string fato = end ? end->fato.value_or("") : "";
  if (fato.empty()) fato = departs ? flight.departure_fato : flight.arrival_fato;
  std::string stand = aircraft->stand;
  if (departs) {
    if (stand.empty() && end) stand = end->gate.value_or("");
    if (stand.empty()) stand = flight.departure_stand;
  } else if (phase != "charge") {
    stand = aircraft->clearance ? aircraft->clearance->stand.value_or("") : "";
  }
  const Json stand_id = TextOrNull(stand), fato_id = fato;
  Json from, to;
  if (phase == "gate_out") from = stand_id, to = fato_id;
  if (phase == "gate_in") from = fato_id, to = stand_id;
  if (phase == "takeoff") from = fato_id;
  if (phase == "landing") to = fato_id;
  if (phase == "charge") from = stand_id, to = stand_id;

  const Json& state = fleet.Of(aircraft);
  Json::Record row{{"aircraft_id", aircraft->aircraft_id}};
  if (IsHandled(*aircraft)) row.Append("taxiing", false);
  row.Append("flight_id", flight.flight_id);
  row.Append("phase", phase);
  row.Append("instruction", state.At("instruction"));
  row.Append("ground_waiting", state.At("ground_waiting"));
  row.Append("gate_assignment", ScenarioEngine::GateAssignment(aircraft));
  row.Append("direction", departs ? "departure" : "arrival");
  row.Append("stand", stand_id);
  row.Append("fato", fato_id);
  row.Append("from", std::move(from));
  row.Append("to", std::move(to));
  // The surface it is on right now: the way between the two, or the pad it stands on.
  row.Append("on_ground", phase == "gate_out" || phase == "gate_in");
  row.Append("counterpart", departs ? flight.destination : flight.origin);
  return Json(std::move(row));
}

Json VertiportPanel(FleetRows& fleet, const std::string& vertiport_id) {
  ScenarioEngine& engine = fleet.Engine();
  const double now_s = engine.time_s;
  Json::List standing, inbound, outbound, holding, movements;
  // The rows are made for those who are in the answer, not for the whole fleet: that is most of what it costs.
  for (const auto& [id, aircraft] : *engine.fleet) {
    const FlightPtr& flight = aircraft->flight;
    if (aircraft->IsParked() && aircraft->vertiport == vertiport_id) {
      standing.push_back(fleet.Of(aircraft));
    } else if (flight && flight->destination == vertiport_id) {
      const Json& state = fleet.Of(aircraft);
      (Says(state, "holding") ? holding : inbound).push_back(state);
    } else if ((flight ? flight->origin : aircraft->vertiport) == vertiport_id && aircraft->IsAirborne()) {
      outbound.push_back(fleet.Of(aircraft));
    }
  }
  for (const auto& [id, aircraft] : *engine.fleet) {
    if (Json found = Movement(fleet, aircraft, vertiport_id); !found.IsNull()) movements.push_back(std::move(found));
  }

  Json::Record pads;
  for (const auto& [pad, timeline] : engine.psu->Pads()) {
    if (pad.vertiport != vertiport_id) continue;
    Json::List booked;
    const auto& slots = timeline->slots;
    for (std::size_t i = slots.size() - std::min(slots.size(), kPadSlotsShown); i < slots.size(); ++i) {
      booked.push_back(Json::Object({{"from_s", RoundToDigits(slots[i].start_s, 1)},
                                     {"to_s", RoundToDigits(slots[i].end_s, 1)},
                                     {"flight_id", slots[i].flight_id},
                                     {"kind", engine::simulation::NameOf(slots[i].operation)}}));
    }
    pads.Set(pad.fato, Json(std::move(booked)));
  }
  const auto held = [&](const std::vector<engine::simulation::HeldResource>& rows) {
    Json::Record found;
    for (const auto& row : rows) {
      if (row.vertiport == vertiport_id) found.Set(row.resource_id, row.holder);
    }
    return Json(std::move(found));
  };
  engine::simulation::VertiportResourceMonitor* const monitor = engine.psu->ResourceMonitor();
  const auto report = monitor ? monitor->Latest(vertiport_id, now_s) : nullptr;

  // The board of the deck: the day as planned, and what each of those flights does now. It comes with this answer and not
  // with one of its own, so that two screens cannot disagree about one moment.
  const models::BoardWindow window;
  const std::vector<BoardFlight> day =
      FlightsOfDeck(fleet, vertiport_id, [&](double due_s) { return window.Shows(due_s, now_s); });
  Json board = models::TerminalBoardOf(day, vertiport_id, now_s, window).ToRecord();
  Json carriers = engine.CarrierStatus(vertiport_id);
  // Member by member: a list in braces would copy the rows, and the day stands still meanwhile.
  Json::Record answer{{"vertiport_id", vertiport_id}, {"clock", models::ClockText(now_s)}};
  answer.Append("board", std::move(board));
  answer.Append("time_s", RoundToDigits(now_s, 1));  // the bookings of the pads are in seconds of the day
  answer.Append("standing", std::move(standing));
  answer.Append("inbound", std::move(inbound));
  answer.Append("outbound", std::move(outbound));
  answer.Append("holding", std::move(holding));
  answer.Append("movements", std::move(movements));
  answer.Append("carriers", std::move(carriers));
  answer.Append("deck_m", engine.Layout(vertiport_id)->boarding.frame ? Json(engine.DeckHeightOf(vertiport_id)) : Json());
  answer.Append("pads", Json(std::move(pads)));
  answer.Append("stands", held(engine.psu->Stands().Occupants()));
  answer.Append("stand_reservations", held(engine.psu->Stands().Reservations()));
  answer.Append("resource_report", report ? report->ToRecord() : Json());
  return Json(std::move(answer));
}

Json VertiportSummary(FleetRows& fleet) {
  struct Deck {
    std::int64_t standing{}, inbound{}, outbound{}, holding{}, moving{};
    std::set<std::string> stands_taken, pads_busy;
  };
  ScenarioEngine& engine = fleet.Engine();
  const double now_s = engine.time_s;
  std::map<std::string, Deck, std::less<>> decks;
  const auto deck = [&decks](std::string_view id) -> Deck& { return decks[std::string(id)]; };
  Json::List traffic, arrivals;

  for (const auto& [id, aircraft] : *engine.fleet) {
    const FlightPtr& flight = aircraft->flight;
    // The PSU also watches those who wait to leave and have no permit yet. An off-block time in the future is a plan and no
    // queue.
    FlightPtr pending;
    if (!flight && aircraft->IsParked() && aircraft->instruction->action == "departure_wait" &&
        aircraft->HasNextFlight()) {
      const auto* const next = engine.flights->Find((*aircraft->flights)[static_cast<std::size_t>(aircraft->next_flight)]);
      if (next && (*next)->off_block_s <= now_s) pending = *next;
    }
    const Json* const state = flight || pending ? &fleet.Of(aircraft) : nullptr;  // parked aircraft are only counted
    if (state) {
      const Json& instruction = state->At("instruction");
      Json::Record track = PartOf(*state, kTrackMembers);
      if (pending) {
        track.Set("flight_id", pending->flight_id);
        track.Set("destination", pending->destination);
        track.Set("off_block_s", models::schedule_members::ClockValue(pending->off_block_s));
      }
      const Json* const clearance = state->Find("clearance");
      const Json* const released = clearance && clearance->Truthy() ? clearance->Find("released_s") : nullptr;
      if (flight && clearance && clearance->Truthy() && (!released || released->IsNull())) {
        Json arrival = *clearance;
        arrival.Set("aircraft_id", aircraft->aircraft_id);
        arrival.Set("phase", aircraft->phase);
        arrival.Set("ground_waiting", state->At("ground_waiting"));
        arrival.Set("instruction", instruction);
        arrivals.push_back(std::move(arrival));
      } else {
        track.Append("instruction", Json(PartOf(instruction, kInstructionMembers)));
      }
      traffic.push_back(Json(std::move(track)));
    }
    if (const std::string& origin = flight ? flight->origin : aircraft->vertiport;
        aircraft->IsParked() && !aircraft->vertiport.empty()) {
      ++deck(aircraft->vertiport).standing;
    } else if (flight && !flight->destination.empty()) {
      ++(Says(*state, "holding") ? deck(flight->destination).holding : deck(flight->destination).inbound);
    } else if (!origin.empty() && aircraft->IsAirborne()) {
      ++deck(origin).outbound;
    }
    // Whoever is on the surface of a deck is its business too. Asked for both ends: a flight back to its own deck counts twice.
    if (const std::string* const under = DeckUnder(*aircraft); under && !under->empty()) {
      for (const std::string* const place : {&flight->origin, &flight->destination}) {
        if (*place == *under) ++deck(*place).moving;
      }
    }
  }
  for (const auto& held : engine.psu->Stands().Occupants()) deck(held.vertiport).stands_taken.insert(held.resource_id);
  for (const auto& [pad, timeline] : engine.psu->Pads()) {
    const bool busy = std::any_of(timeline->slots.begin(), timeline->slots.end(),
                                  [&](const auto& slot) { return slot.start_s <= now_s && now_s < slot.end_s; });
    if (busy) deck(pad.vertiport).pads_busy.insert(pad.fato);
  }

  const auto list = [](const std::set<std::string>& names) {
    Json::List rows;
    for (const std::string& name : names) rows.emplace_back(name);
    return Json(std::move(rows));
  };
  Json::List rows;
  for (const auto& [id, found] : decks) {
    rows.push_back(Json::Object({{"vertiport_id", id},
                                 {"standing", found.standing},
                                 {"inbound", found.inbound},
                                 {"outbound", found.outbound},
                                 {"holding", found.holding},
                                 {"moving", found.moving},
                                 {"stands_taken", list(found.stands_taken)},
                                 {"pads_busy", list(found.pads_busy)}}));
  }
  Json::Record answer{{"clock", models::ClockText(now_s)}, {"time_s", now_s}};
  answer.Append("traffic", std::move(traffic));
  answer.Append("arrivals", std::move(arrivals));
  answer.Append("vertiports", std::move(rows));
  return Json(std::move(answer));
}

Json DeckSchedulePanel(FleetRows& fleet, const OperationsHistory& history, const std::string& vertiport_id) {
  const ScenarioEngine& engine = fleet.Engine();
  std::vector<BoardFlight> day = FlightsOfDeck(fleet, vertiport_id, [](double) { return true; });
  const auto real = [](const std::optional<foundation::records::Number>& time) {
    return time ? std::optional(time->Real()) : std::nullopt;
  };
  for (BoardFlight& flight : day) {
    const std::string id(flight.flight_id);
    if (const auto* const outcome = history.Outcomes().Find(id)) {
      flight.outcome = *outcome == OperationsHistory::Outcome::kInBlock ? models::BoardFlightOutcome::kInBlock
                                                                        : models::BoardFlightOutcome::kCancelled;
    }
    if (const auto* const seen = history.Times().Find(id)) {
      flight.observed = {real(seen->off_block_s), real(seen->takeoff_s), real(seen->touchdown_s), real(seen->in_block_s)};
    }
  }
  Json answer = models::DeckDayScheduleOf(day, vertiport_id, engine.time_s).ToRecord();
  answer.Set("date", engine.schedule->date);
  return answer;
}

}  // namespace aerodt::solutions::aam::mission

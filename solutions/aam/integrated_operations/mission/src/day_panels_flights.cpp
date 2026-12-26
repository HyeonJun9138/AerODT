// The panels of one aircraft, its flight and its track, the holds and the pilots, and what the analysis takes of the day.
#include <algorithm>
#include <cstdint>
#include <optional>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/mission/day_panels.hpp"

namespace aerodt::solutions::aam::mission {

using engine::simulation::AircraftPtr;
using engine::simulation::LogLine;
using engine::simulation::Permit;
using engine::simulation::ScenarioEngine;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::MissingField;

namespace {

constexpr std::int64_t kSchemaVersion = 1;
constexpr std::size_t kEventsOfAFlight = 20;

[[nodiscard]] AircraftPtr AircraftNamed(const ScenarioEngine& engine, const std::string& aircraft_id) {
  if (const AircraftPtr* const found = engine.fleet->Find(aircraft_id)) return *found;
  const std::size_t colon = aircraft_id.find(':');
  const AircraftPtr* const found = engine.fleet->Find(colon == std::string::npos ? aircraft_id : aircraft_id.substr(colon + 1));
  return found ? *found : nullptr;
}

[[nodiscard]] std::optional<std::string> RoleOf(models::PadRole role) {
  switch (role) {
    case models::PadRole::kTakeoff: return "takeoff";
    case models::PadRole::kLanding: return "landing";
    case models::PadRole::kBoth: return "both";
    case models::PadRole::kNone: break;
  }
  return std::nullopt;
}

// The rules of the pilots in the order of the rule book (bindings/decision_policy.cpp).
[[nodiscard]] Json RecordOf(const engine::simulation::PilotPolicy& rules) {
  return Json::Object({{"arrival_request_lead_s", rules.arrival_request_lead_s},
                       {"pilot_self_hold", rules.pilot_self_hold},
                       {"traffic_avoidance", rules.traffic_avoidance},
                       {"traffic_lookahead_s", rules.traffic_lookahead_s},
                       {"traffic_horizontal_m", rules.traffic_horizontal_m},
                       {"traffic_vertical_m", rules.traffic_vertical_m},
                       {"traffic_right_m", rules.traffic_right_m},
                       {"traffic_clear_s", rules.traffic_clear_s},
                       {"max_speed_mps", rules.max_speed_mps},
                       {"precision_capture_m", rules.precision_capture_m},
                       {"turn_capture_m", rules.turn_capture_m},
                       {"approach_brake_mps2", rules.approach_brake_mps2},
                       {"approach_gain", rules.approach_gain},
                       {"reverse_speed_mps", rules.reverse_speed_mps},
                       {"reverse_transition_s", rules.reverse_transition_s},
                       {"reverse_margin_m", rules.reverse_margin_m},
                       {"reverse_brake_span", rules.reverse_brake_span},
                       {"climb_rate_mps", rules.climb_rate_mps},
                       {"wing_altitude_gain", rules.wing_altitude_gain},
                       {"descent_rate_mps", rules.descent_rate_mps},
                       {"approach_horizontal_speed_mps", rules.approach_horizontal_speed_mps},
                       {"landing_rate_mps", rules.landing_rate_mps},
                       {"hover_capture_m", rules.hover_capture_m},
                       {"hover_settle_s", rules.hover_settle_s},
                       {"descent_settle_s", rules.descent_settle_s},
                       {"hold_speed_mps", rules.hold_speed_mps},
                       {"wing_stall_mps", rules.wing_stall_mps},
                       {"wing_recover_mps", rules.wing_recover_mps}});
}

}  // namespace

// ---- the rows of the fleet ---------------------------------------------------------------------

FleetRows::FleetRows(ScenarioEngine& engine, std::vector<Json> rows) : engine_(engine), complete_(true) {
  rows_.reserve(rows.size());
  for (Json& row : rows) {
    std::string id = row.At("aircraft_id").AsText();
    rows_.insert_or_assign(std::move(id), std::move(row));
  }
  for (const LogLine& line : *engine_.events) {
    const Json& flight_id = line->At("flight_id");
    if (flight_id.IsText()) lines_[flight_id.AsText()].push_back(line);
  }
}

const Json& FleetRows::Of(const AircraftPtr& aircraft) {
  if (const auto known = rows_.find(aircraft->aircraft_id); known != rows_.end()) return known->second;
  if (complete_) throw MissingField(aircraft->aircraft_id);
  return rows_.emplace(aircraft->aircraft_id, engine_.State(aircraft)).first->second;
}

Json FleetRows::FlightDetail(const std::string& flight_id) {
  if (!complete_) return engine_.FlightDetail(flight_id);
  const auto* const flight = engine_.flights->Find(flight_id);
  if (!flight) return {};
  const Permit clearance = engine_.psu->FindClearance(flight_id);
  Json::List events;
  if (const auto found = lines_.find(flight_id); found != lines_.end()) {
    const std::vector<LogLine>& lines = found->second;
    for (std::size_t i = lines.size() - std::min(lines.size(), kEventsOfAFlight); i < lines.size(); ++i) events.push_back(*lines[i]);
  }
  return Json::Object({{"flight", (*flight)->ToRecord()},
                       {"clearance", clearance ? clearance->ToRecord() : Json()},
                       {"events", std::move(events)}});
}

// ---- the panels --------------------------------------------------------------------------------

Json AircraftPanel(FleetRows& fleet, const std::string& aircraft_id) {
  const AircraftPtr aircraft = AircraftNamed(fleet.Engine(), aircraft_id);
  if (!aircraft) return {};
  const Json& state = fleet.Of(aircraft);
  const Json& flight_id = state.At("flight_id");
  Json detail = flight_id.Truthy() ? fleet.FlightDetail(flight_id.AsText()) : Json();
  const auto part = [&](const char* name) {
    Json* const found = detail.Find(name);
    return found ? std::move(*found) : Json();
  };
  Json flight = part("flight"), clearance = part("clearance"), events = detail.IsNull() ? Json::Array() : part("events");
  const auto flights = static_cast<std::int64_t>(aircraft->flights->size());
  return Json::Object({{"state", state},
                       {"flight", std::move(flight)},
                       {"clearance", std::move(clearance)},
                       {"events", std::move(events)},
                       {"turnaround_ready_s", RoundToDigits(aircraft->ready_s, 1)},
                       {"completed", aircraft->completed},
                       {"remaining", std::max<std::int64_t>(0, flights - aircraft->next_flight)}});
}

// The points stay the heights of the simulation. The map may draw a deck at another height than the ground under it says, so
// it is told the height of the decks at both ends, as with the live aircraft; it moves the line by that and nothing else.
Json TrackPanel(ScenarioEngine& engine, const std::string& aircraft_id) {
  Json track = engine.Track(aircraft_id);
  if (track.IsNull()) return track;
  Json::Record references;
  for (const char* const endpoint : {"origin", "destination"}) {
    const Json* const place = track.Find(endpoint);
    if (!place || !place->Truthy()) continue;
    const std::string& vertiport_id = place->AsText();
    const bool told = std::any_of(references.Members().begin(), references.Members().end(), [&](const Json::Member& other) {
      return other.second.At("vertiport_id").AsText() == vertiport_id;
    });
    if (told) continue;
    references.Append(endpoint, Json::Object({{"vertiport_id", vertiport_id}, {"altitude_m", engine.DeckHeightOf(vertiport_id)}}));
  }
  track.Set("surface_references", Json(std::move(references)));
  return track;
}

Json HoldsPanel(const ScenarioEngine& engine) {
  Json::List rows;
  for (const Permit& permit : engine.psu->Holds()) rows.push_back(permit->ToRecord());
  return Json(std::move(rows));
}

Json PilotsPanel(FleetRows& fleet, std::string_view state) {
  const ScenarioEngine& engine = fleet.Engine();
  Json::List flying;
  for (const auto& [id, aircraft] : *engine.fleet) {
    if (aircraft->flight) flying.push_back(fleet.Of(aircraft));
  }
  Json::Record answer{{"schema_version", kSchemaVersion},
                      {"loaded", true},
                      {"state", state},
                      {"time_s", engine.time_s},
                      {"clock", models::ClockText(engine.time_s)}};
  answer.Append("aircraft", std::move(flying));  // moved: a list in braces would copy the rows
  answer.Append("policy", RecordOf(engine.policy->pilot));
  return Json(std::move(answer));
}

Json PilotsPanelWithoutADay() {
  return Json::Object({{"schema_version", kSchemaVersion}, {"loaded", false}, {"aircraft", Json::Array()}});
}

std::string AnswerText(const Json& answer) {
  return answer.Dump({.ascii_only = false, .compact = true, .allow_nan = false});
}

// ---- for the analysis --------------------------------------------------------------------------

RunningDay CaptureDay(ScenarioEngine& engine) {
  RunningDay now;
  now.time_s = engine.time_s;
  now.opens_s = engine.opens_s;
  now.closes_s = engine.closes_s;
  now.flight_models = engine.pilots != nullptr;
  now.schedule = engine.schedule;
  now.aircraft.reserve(engine.fleet->Size());
  for (const auto& [id, aircraft] : *engine.fleet) {
    RunningDay::Aircraft& row = now.aircraft.emplace_back();
    row.seat_class = std::to_string(aircraft->seat_class);
    if (aircraft->flight) row.flight_id = aircraft->flight->flight_id;
    row.hold_s = aircraft->hold_seconds;
    row.phase = aircraft->phase;
    row.failed = aircraft->failed;
    const engine::simulation::BatteryState& battery = *aircraft->energy;
    RunningDay::Battery& shown = row.battery.emplace();
    shown.flight_id = battery.flight_id.value_or("");
    if (!shown.flight_id.empty()) shown.state = std::make_shared<const Json>(battery.Snapshot());
    shown.model = SharedRecord(battery.profile, &battery.profile->record);
  }
  for (const auto& [id, port] : *engine.vertiports) {
    RunningDay::Vertiport& place = now.vertiports.emplace_back();
    place.id = id;
    place.name = port->name.value_or("");
    for (const models::LayoutFato& pad : engine.Layout(id)->fatos) place.pads.push_back({pad.id, RoleOf(pad.role)});
  }
  return now;
}

}  // namespace aerodt::solutions::aam::mission

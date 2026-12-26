// The log of the day: what happened to the flights, for the operator, and the evidence behind it, for the developer.
#include "aerodt/engine/simulation/scenario_engine.hpp"

#include <map>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::RoundToDigits;
using foundation::records::OrNull;

namespace {

// More lines than `most` lose the oldest `cut`.
void Keep(std::vector<LogLine>& lines, Json::Record line, std::size_t most, std::ptrdiff_t cut) {
  lines.push_back(std::make_shared<const Json>(std::move(line)));
  if (lines.size() > most) lines.erase(lines.begin(), lines.begin() + cut);
}

// A name that the head has already keeps its place there.
void Add(Json::Record& line, DetailRecord& detail) {
  for (auto& [name, value] : detail.Members()) line.Set(name, std::move(value));
}

// What two decisions are compared by. A whole number and the same real number are two texts.
[[nodiscard]] std::string TextOf(const Json& state) { return state.Dump({.ascii_only = false, .sort_keys = true}); }

// The box of the decision chart that a decision belongs to.
[[nodiscard]] std::string_view ChartNodeOf(std::string_view node) {
  if (node == "allocate" || node == "arrival_allocate") return "allocate";
  if (node == "terminal_arrival") return "terminal";
  if (node == "terminal_departure") return "departure_terminal";
  return "pad";
}

}  // namespace

void ScenarioEngine::Record(double now_s, const std::string& kind, const FlightPtr& flight, DetailRecord detail) {
  Json::Record line{{"event_sequence", ++event_sequence},
                    {"departure_fato", flight->departure_fato},
                    {"arrival_fato", flight->arrival_fato},
                    {"time_s", RoundToDigits(now_s, 1)},
                    {"clock", models::ClockText(now_s)},
                    {"kind", kind},
                    {"flight_id", flight->flight_id},
                    {"aircraft_id", flight->aircraft_id},
                    {"origin", flight->origin},
                    {"destination", flight->destination}};
  Add(line, detail);
  Keep(*events, std::move(line), 20000, 5000);
}

void ScenarioEngine::RecordDecision(double now_s, const FlightPtr& flight, const std::string& node, const std::string& outcome,
                                    const std::string& reason, DetailRecord detail) {
  Json state = Json::Array({outcome, reason, std::move(detail)});
  std::string text = TextOf(state);
  std::string& last = decision_states[{flight->flight_id, node}];
  if (last == text) return;
  last = std::move(text);
  DetailRecord told{{"role", "psu"},       {"node", node},     {"chart_node", ChartNodeOf(node)},
                    {"outcome", outcome},  {"reason", reason}, {"policy_id", policy_id}};
  Add(told, state.AsList()[2].AsRecord());
  Record(now_s, "psu_decision", flight, std::move(told));
}

void ScenarioEngine::RecordDiagnostic(double now_s, const std::string& component, const std::string& kind, DetailRecord detail) {
  Json::Record line{{"diagnostic_sequence", ++diagnostic_sequence},
                    {"time_s", RoundToDigits(now_s, 3)},
                    {"clock", models::ClockText(now_s)},
                    {"component", component},
                    {"kind", kind}};
  Add(line, detail);
  Keep(*diagnostics, std::move(line), 50000, 10000);
}

// The ways over the deck that a departure could take, when they have changed. The operator reads what decides; the nodes and
// the pads that were turned down go to the developer's log only.
void ScenarioEngine::AuditGroundRouteProposals(double now_s, const FlightPtr& flight, const DepartureOptions& options) {
  std::map<std::pair<std::string, std::string>, const models::TaxiRoute*> proposals;
  for (const PlannedFlight& option : options.available) {
    const models::TaxiRoute* const way = option.flight->departure_ground_route.get();
    if (way && way->route_id && !way->route_id->empty()) proposals[{option.flight->departure_fato, *way->route_id}] = way;
  }
  if (proposals.empty()) return;
  Json::List rows, short_rows;
  for (const auto& [key, way] : proposals) {
    Json::Record row{{"departure_fato", key.first},
                     {"route_id", key.second},
                     {"rank", OrNull(way->rank)},
                     {"distance_m", RoundToDigits(way->distance_m, 2)},
                     {"clear_distance_m", RoundToDigits(way->clear_distance_m.value_or(0.0), 2)},
                     {"blocked_by", way->blocked_by ? TextsOf(*way->blocked_by) : Json::Array()}};
    short_rows.push_back(row);
    row.Append("nodes", TextsOf(way->nodes));
    rows.push_back(std::move(row));
  }
  Json all(std::move(rows));
  std::string text = TextOf(all);
  std::string& last = ground_proposal_states[flight->flight_id];
  if (last == text) return;
  last = std::move(text);
  const std::size_t count = proposals.size();
  Record(now_s, "ground_route_proposals", flight,
         {{"role", "vertiport"}, {"vertiport", flight->origin}, {"proposal_count", count}, {"proposals", std::move(short_rows)}});
  Json::List rejected;
  for (const RejectedPads& pads : options.rejected) {
    rejected.push_back(Json::Object(
        {{"departure_fato", pads.departure_fato}, {"arrival_fato", pads.arrival_fato}, {"reason", pads.reason}}));
  }
  RecordDiagnostic(now_s, "vertiport_ground_control", "route_proposals",
                   {{"flight_id", flight->flight_id},
                    {"aircraft_id", flight->aircraft_id},
                    {"vertiport", flight->origin},
                    {"proposals", std::move(all)},
                    {"rejected", std::move(rejected)}});
}

// Only what an answer means. A time that has moved stands in the permit and is no new decision.
void ScenarioEngine::AuditClearances(double now_s) {
  for (const Permit& permit : psu->Clearances(std::nullopt, PermitScope::kUnreleased)) {
    if (permit->released_s) continue;
    const auto* const flight = flights->Find(permit->flight_id);
    if (!flight) continue;
    RecordDecision(now_s, FlightPtr(*flight), "slot_" + std::string(NameOf(permit->kind)), std::string(NameOf(permit->state)),
                   permit->reason,
                   {{"vertiport", permit->vertiport},
                    {"fato", permit->fato},
                    {"stand", OrNull(permit->stand)},
                    {"sequence", permit->sequence}});
  }
}

}  // namespace aerodt::engine::simulation

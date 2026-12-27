// Which aircraft leaves its stand now, on which pads, and what has to be promised to it before.

#include <algorithm>
#include <cmath>
#include <iterator>
#include <limits>
#include <optional>
#include <ranges>
#include <set>
#include <stdexcept>
#include <string>
#include <unordered_set>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/fato_assignment.hpp"
#include "aerodt/engine/simulation/manual_takeover.hpp"
#include "aerodt/engine/simulation/psu_sequencing.hpp"
#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/engine/simulation/stand_tables.hpp"
#include "aerodt/engine/simulation/terminal_visits.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"

namespace aerodt::engine::simulation {

namespace {

using contracts::ResourceType;
using foundation::numeric::MaxOf;
using foundation::numeric::RoundToDigits;
using foundation::numeric::SumOf;
using foundation::records::IsOneOf;
using foundation::records::OrNull;
using foundation::records::ProblemKind;

constexpr const char* kInterrupted = "연계 출발 준비 중단";
constexpr double kWaitsOnThePadS = 45.0;

// It stays where it is, and says why. What else there is to say goes into the answer.
Instruction& TellToWait(Aircraft& aircraft, std::string reason) {
  auto told = std::make_shared<Instruction>();
  told->action = "departure_wait";
  told->reason = std::move(reason);
  aircraft.instruction = told;
  return *told;
}

[[nodiscard]] bool CouldLeave(const Aircraft& aircraft) {
  return aircraft.IsParked() && !aircraft.flight && !aircraft.external && !aircraft.failed;
}

// The next flight of its day: null when it has none, or when the plan does not know it.
[[nodiscard]] FlightPtr NextFlightOf(const Aircraft& aircraft, const Table<models::FlightRow>& flights) {
  const auto next = static_cast<std::size_t>(aircraft.next_flight);
  if (next >= aircraft.flights->size()) return nullptr;
  const auto* const flight = flights.Find((*aircraft.flights)[next]);
  return flight ? *flight : nullptr;
}

[[nodiscard]] double TaxiSeconds(const Route& route) {
  const Phase& first = *route.phases.at(0);
  return first.stage_name == "gate_out" ? first.duration_s : 0.0;
}

// The take-off and the climb as they are planned.
[[nodiscard]] double OutboundSeconds(const Route& route) {
  foundation::numeric::CompensatedSum seconds;
  for (const PhasePtr& phase : route.phases) {
    if (phase->stage_name == "takeoff" || phase->stage_name == "climb") seconds.Add(phase->duration_s);
  }
  return seconds.Value();
}

[[nodiscard]] TerminalMovement DepartureOf(const models::FlightRow& flight) {
  return {flight.flight_id, TerminalOperation::kDeparture, flight.origin, flight.departure_fato};
}

[[nodiscard]] Json RecordsOf(std::span<const PermitBlocker> blockers) {
  Json::List rows;
  for (const PermitBlocker& blocker : blockers) rows.push_back(blocker.ToRecord());
  return rows;
}
[[nodiscard]] Json RecordsOf(std::span<const RejectedPads> pads) {
  Json::List rows;
  for (const RejectedPads& pair : pads) {
    rows.push_back(Json::Object({{"departure_fato", pair.departure_fato}, {"arrival_fato", pair.arrival_fato}, {"reason", pair.reason}}));
  }
  return rows;
}
[[nodiscard]] PlanCandidate CandidateOf(const PlannedFlight& way) {
  const models::FlightRow& flight = *way.flight;
  PlanCandidate candidate;
  candidate.departure = {flight.origin, flight.departure_fato};
  candidate.arrival = {flight.destination, flight.arrival_fato};
  candidate.taxi_s = TaxiSeconds(*way.route);
  candidate.to_touchdown_s = way.route->RemainingToTouchdown(0, 0.0);
  if (const auto& ground = flight.departure_ground_route) {
    candidate.ground_route_id = ground->route_id.value_or("");
    if (const int rank = ground->rank.value_or(0)) candidate.ground_route_rank = rank;
    candidate.clear_distance_m = ground->clear_distance_m.value_or(0.0);
    candidate.ground_blocked = ground->blocked_by && !ground->blocked_by->empty();
  }
  return candidate;
}
[[nodiscard]] std::vector<PlanCandidate> CandidatesOf(std::span<const PlannedFlight> ways) {
  std::vector<PlanCandidate> candidates;
  candidates.reserve(ways.size());
  std::ranges::transform(ways, std::back_inserter(candidates), &CandidateOf);
  return candidates;
}

}  // namespace

// ---- what is in the way ------------------------------------------------------------------------

std::vector<PermitBlocker> ScenarioEngine::ResourceDepartureBlockers(const FlightPtr& flight, const RoutePtr& route) {
  DepartureSituation situation;
  situation.flight_id = flight->flight_id;
  situation.pad = {flight->origin, flight->departure_fato};
  situation.now_s = time_s;
  situation.predictive_arrivals = policy->psu.predictive_arrivals;
  situation.terminal_enabled = terminal->rules.enabled;
  situation.taxi_s = TaxiSeconds(*route);
  situation.climb_s = OutboundSeconds(*route);
  return psu->DepartureBlockers(situation);
}

// Whether the whole departure is over before an arrival needs the space. A forecast: the pad is not given free by it, and the
// arrival still stops before its final descent when the departure is late.
std::optional<DepartureWindow> ScenarioEngine::DepartureArrivalWindow(const FlightPtr& flight, const RoutePtr& route,
                                                                      const AircraftPtr& arrival) {
  if (!arrival->flight || !terminal->claims().Contains({arrival->flight->flight_id, TerminalOperation::kArrival})) return std::nullopt;
  if (!arrival->clearance || arrival->clearance->approach_mode != ApproachMode::kInitial) return std::nullopt;
  const DepartureWindow unproven{.fits = false, .reason = BlockerReason::kDepartureWindowUnproven};
  const auto* const departure = fleet->Find(flight->aircraft_id);
  if (!pilots || !departure || (*departure)->external || arrival->external || arrival->failed || !arrival->IsAirborne() ||
      arrival->speed_mps <= 0.05) {
    return unproven;
  }
  const double remaining_s = Remaining(arrival);
  PhaseList phases;
  std::set<std::string_view> stages;
  for (const PhasePtr& phase : route->phases) {
    if (phase->stage_name != "gate_out" && phase->stage_name != "takeoff" && phase->stage_name != "climb") continue;
    phases.push_back(phase);
    stages.insert(phase->stage_name);
  }
  if (stages.size() != 3) return unproven;
  const double seconds = SumOf(phases, [this](const PhasePtr& phase) {
    foundation::numeric::CompensatedSum legs;
    for (std::size_t i = 1; i < phase->points.size(); ++i) legs.Add(RouteLegEta(phase->points[i - 1], phase->points[i], phase));
    return MaxOf(phase->duration_s, legs.Value());
  });
  const PsuPolicy& rules = policy->psu;
  const double guard_s = MaxOf(rules.final_guard_s, psu->CurrentTuning().mixed_separation_s) + rules.prediction_buffer_s;
  if (!std::isfinite(seconds) || !std::isfinite(remaining_s)) return unproven;
  return DepartureWindow{.fits = seconds + guard_s < remaining_s,
                         .reason = BlockerReason::kArrivalWindowTooShort,
                         .departure_clear_s = time_s + seconds,
                         .arrival_guard_s = time_s + remaining_s - guard_s};
}

// The engine tells what it sees; what follows from that is the rule of the PSU.
std::vector<PermitBlocker> ScenarioEngine::DepartureBlockers(const FlightPtr& flight, const RoutePtr& route) {
  std::vector<std::string> adjacent;
  const LayoutPtr layout = Layout(flight->origin);
  for (const models::LayoutFato& pad : layout->fatos) {
    if (SameFato(flight->origin, flight->departure_fato, pad.id)) adjacent.push_back(pad.id);
  }
  std::vector<ArrivalConflict> arrivals;
  std::vector<Permit> permits;  // alive as long as the conflicts point at them
  if (terminal->rules.enabled) {
    for (const auto& [id, aircraft] : *fleet) {
      const Permit permit = aircraft->clearance;
      if (!permit || !aircraft->route) continue;
      auto overlap = terminal->Overlap(*route, TerminalOperation::kDeparture, *aircraft->route, TerminalOperation::kArrival);
      if (!overlap) continue;
      const auto* const bay = psu->Waiting().reservations->Find(permit->flight_id);
      const std::optional<BayState> bay_state = bay ? std::optional((*bay)->state) : std::nullopt;
      ArrivalConflict& conflict = arrivals.emplace_back();
      conflict.permit = permits.emplace_back(permit).get();
      conflict.overlap = std::move(overlap);
      conflict.window = DepartureArrivalWindow(flight, route, aircraft);
      conflict.airborne = aircraft->IsAirborne();
      conflict.failed = aircraft->failed;
      conflict.hold_seconds = aircraft->hold_seconds;
      conflict.bay = bay_state;
      conflict.return_clear = QueueReturnClear(aircraft);
      conflict.told_to_yield = aircraft->instruction->Yields();
    }
  }
  const std::vector<TerminalBlocker> claims = terminal->Blockers(DepartureOf(*flight), route);
  const std::vector<HeldResource> on_pads = ActivePadItems();
  DepartureSituation situation;
  situation.flight_id = flight->flight_id;
  situation.pad = {flight->origin, flight->departure_fato};
  situation.now_s = time_s;
  situation.terminal_conflicts = claims;
  situation.pad_occupants = on_pads;
  situation.adjacent_fatos = adjacent;
  situation.arrival_conflicts = arrivals;
  situation.predictive_arrivals = policy->psu.predictive_arrivals;
  situation.terminal_enabled = terminal->rules.enabled;
  situation.distinct_fatos_separated = terminal->rules.assume_distinct_fatos_separated;
  situation.taxi_s = TaxiSeconds(*route);
  situation.climb_s = OutboundSeconds(*route);
  return psu->DepartureBlockers(situation);
}

// ---- the pads ----------------------------------------------------------------------------------

PlannedFlight ScenarioEngine::SelectFatos(const FlightPtr& flight, double now_s) {
  const std::string identifier = flight->flight_id;
  const bool dynamic_ground = ground_control && ground_control->Abilities().propose_routes;
  const auto entry_wait_of = [this](const std::vector<PlannedFlight>& ways) {
    return [this, &ways](std::size_t index, double leave_s) {
      const auto& [row, route] = ways[index];
      const AircraftPtr aircraft = fleet->At(row->aircraft_id);
      return PreviewArrivalEntry(aircraft, row, route, leave_s, true)->departure_s - leave_s;
    };
  };

  if (const auto* const assigned = assigned_plans->Find(identifier)) {
    const PlannedFlight selected = *assigned;
    const AircraftPtr aircraft = fleet->At(flight->aircraft_id);
    // The place in the order of arrivals is a forecast, no permission to go. When somebody else takes the pad meanwhile,
    // another one that is free serves as well: the pad of the arrival and the place in the order stay as they are.
    if (!pilots || !entry_forecasts->Contains(identifier) || aircraft->flight || aircraft->pilot_active ||
        psu->FindClearance(identifier, PadOperation::kDeparture) || DepartureBlockers(selected.flight, selected.route).empty()) {
      return selected;
    }
    // A pad with another name is not enough: the way out must not meet that of anybody who leaves.
    const auto meets_a_departure = [&](const RoutePtr& route) {
      return std::ranges::any_of(terminal->claims(), [&](const auto& claim) {
        const auto& [key, claimed] = claim;
        return !terminal->rules.departures_in_turn && key.flight_id != identifier &&
               key.operation == TerminalOperation::kDeparture &&
               terminal->Overlap(*route, TerminalOperation::kDeparture, *claimed->route, TerminalOperation::kDeparture);
      });
    };
    std::vector<PlannedFlight> alternatives;
    const auto options = OptionsOf(flight, dynamic_ground);
    for (const PlannedFlight& way : options->available) {
      if (way.flight->arrival_fato == selected.flight->arrival_fato && way.flight->departure_fato != selected.flight->departure_fato &&
          DepartureBlockers(way.flight, way.route).empty() && !meets_a_departure(way.route)) {
        alternatives.push_back(way);
      }
    }
    if (alternatives.empty()) return selected;
    const auto is_blocked = [&](std::size_t index) {
      return !DepartureBlockers(alternatives[index].flight, alternatives[index].route).empty();
    };
    const PlanChoice choice =
        psu->SelectDeparturePlan(CandidatesOf(alternatives), now_s, {}, is_blocked, entry_wait_of(alternatives));
    const PlannedFlight& best = alternatives.at(choice.candidate);
    const PlannedFlight replacement{std::make_shared<models::FlightRow>(*best.flight), best.route};
    assigned_plans->Set(identifier, replacement);
    RecordDecision(now_s, replacement.flight, "allocate", "selected", "출발 허가 전 빈 FATO 재배정, 도착 순서 유지",
                   {{"previous_departure_fato", selected.flight->departure_fato},
                    {"departure_fato", replacement.flight->departure_fato},
                    {"arrival_fato", replacement.flight->arrival_fato}});
    return replacement;
  }

  const auto options = OptionsOf(flight, dynamic_ground);
  // A pad that is out of service is no place to set out for while another one of that port takes arrivals.
  std::vector<PlannedFlight> open;
  if (SharesDeckAir()) {
    std::ranges::copy_if(options->available, std::back_inserter(open), [&](const PlannedFlight& way) {
      return !PadClosed({way.flight->destination, way.flight->arrival_fato}, now_s);
    });
  }
  const std::vector<PlannedFlight>& available = open.empty() ? options->available : open;
  AuditGroundRouteProposals(now_s, flight, *options);
  // The PSU compares a pair only with the arrivals at its own pad.
  std::unordered_set<PadKey> pads;
  for (const PlannedFlight& way : available) pads.insert({way.flight->destination, way.flight->arrival_fato});
  std::vector<ArrivalEta> arrivals;
  for (const auto& [id, aircraft] : *fleet) {
    const FlightPtr flown = aircraft->flight;
    const RoutePtr route = aircraft->route;
    if (!flown || !route || aircraft->failed || aircraft->index > static_cast<std::int64_t>(route->landing_index.value())) continue;
    const PadKey pad{flown->destination, flown->arrival_fato};
    if (!pads.contains(pad)) continue;
    const double remaining_s = pilots ? Remaining(aircraft) : route->RemainingToTouchdown(aircraft->index, aircraft->elapsed);
    arrivals.push_back({flown->flight_id, pad, now_s + remaining_s});
  }
  std::vector<std::vector<PermitBlocker>> blockers(available.size());
  const auto is_blocked = [&](std::size_t index) {
    const auto& [row, route] = available[index];
    blockers[index] = pilots ? DepartureBlockers(row, route) : ResourceDepartureBlockers(row, route);
    return !blockers[index].empty();
  };
  const PsuSeat::EntryWait entry_wait = pilots ? PsuSeat::EntryWait(entry_wait_of(available)) : nullptr;
  const PlanChoice choice = psu->SelectDeparturePlan(CandidatesOf(available), now_s, arrivals, is_blocked, entry_wait);
  const auto& [selected, route] = available.at(choice.candidate);
  Json::List blocked_by;
  for (const PermitBlocker& blocker : blockers[choice.candidate]) blocked_by.emplace_back(blocker.flight_id);
  const auto& ground = selected->departure_ground_route;
  RecordDecision(now_s, selected, "allocate", "selected", "연결 항로와 FATO별 출발 및 진입 대기 비교",
                 {{"departure_fato", selected->departure_fato},
                  {"arrival_fato", selected->arrival_fato},
                  {"planned_departure_fato", flight->departure_fato},
                  {"planned_arrival_fato", flight->arrival_fato},
                  {"eligible_count", available.size()},
                  {"rejected", RecordsOf(options->rejected)},
                  {"blocked_by", std::move(blocked_by)},
                  {"ground_route_id", ground ? OrNull(ground->route_id) : Json()},
                  {"ground_route_rank", ground ? OrNull(ground->rank) : Json()},
                  {"ground_route_distance_m", ground ? Json(ground->distance_m) : Json()},
                  {"ground_route_blocked_by", ground && ground->blocked_by ? TextsOf(*ground->blocked_by) : Json(Json::List())}});
  return {std::make_shared<models::FlightRow>(*selected), route};
}

// Nobody rolls while the departures of a pass are looked at, so all of them see one picture; one that leaves renews it.
ObservationsPtr ScenarioEngine::DepartureObservations() { return dispatch_ground ? dispatch_ground : GroundObservations(); }

std::optional<DeckStamp> ScenarioEngine::GroundReviewStampOf(const std::string& vertiport) {
  if (!ground_control || !ground_control->Abilities().review_stamp) return std::nullopt;
  DeckStamp stamp;
  stamp.claims = ground_control->ReviewStamp(vertiport);
  if (!stamp.claims) return std::nullopt;
  const ObservationsPtr seen = DepartureObservations();
  std::ranges::copy_if(*seen, std::back_inserter(stamp.observations),
                       [&vertiport](const contracts::GroundObservation& observed) { return observed.vertiport_id == vertiport; });
  return stamp;
}

// A review looks at everybody on the deck, and most decks are quiet: the answer stays until its stamp changes. Without a
// ground controller there is nothing that could change it.
std::shared_ptr<const DepartureOptions> ScenarioEngine::OptionsOf(const FlightPtr& flight, bool dynamic_ground) {
  const std::pair key(flight->flight_id, flight->departure_stand);
  const auto known = assignment_options.find(key);
  std::optional<DeckStamp> stamp;
  if (dynamic_ground) stamp = GroundReviewStampOf(flight->origin);
  if (known != assignment_options.end()) {
    const auto kept = assignment_stamps.find(key);
    if (!dynamic_ground || (stamp && kept != assignment_stamps.end() && kept->second == stamp)) return known->second;
  }
  auto options = std::make_shared<const DepartureOptions>(DepartureOptionsOf(*this, flight));
  assignment_options[key] = options;
  // The first review of a port sets up its taxi ways, and that belongs to the stamp: the one after the review counts.
  if (dynamic_ground) assignment_stamps[key] = stamp ? GroundReviewStampOf(flight->origin) : std::nullopt;
  return options;
}

// ---- who is ready ------------------------------------------------------------------------------

// Who leaves is decided by the charge there is. Only the look ahead of the PSU, with a horizon, counts what is still to come.
bool ScenarioEngine::EnergyReady(const AircraftPtr& aircraft, const FlightPtr& flight, double horizon_s) const {
  if (!flight->required_departure_soc_pct) return true;
  const double required_pct = *flight->required_departure_soc_pct;
  const BatteryState& battery = *aircraft->energy;
  double soc_pct = battery.soc_pct;
  if (horizon_s > 0.0 && soc_pct < required_pct && battery.charge_state == ChargeState::kCharging) {
    soc_pct = models::ChargeStep(*battery.profile, soc_pct, horizon_s).soc_pct;
  }
  return soc_pct + 1e-6 >= required_pct;
}

FlightPtr ScenarioEngine::ReadyDeparture(const AircraftPtr& aircraft, double now_s) {
  FlightPtr flight = NextFlightOf(*aircraft, *flights);
  if (!flight || flight->origin != aircraft->vertiport || now_s < MaxOf(flight->off_block_s, aircraft->ready_s)) return nullptr;
  if (!EnergyReady(aircraft, flight)) return nullptr;
  if (const auto* const booked = entry_forecasts->Find(flight->flight_id); booked && now_s < (*booked)->departure_s) return nullptr;
  if (ClosingTooSoon(terminal_visits, *flight, *aircraft)) return nullptr;
  return flight;
}

std::shared_ptr<const ReadyDepartures> ScenarioEngine::ReadyDeparturesNow(double now_s) {
  if (dispatch && dispatch->ready) return dispatch->ready;
  auto ready = std::make_shared<ReadyDepartures>();
  const auto look_at = [&](const AircraftPtr& aircraft) {
    if (!CouldLeave(*aircraft)) return;
    if (const FlightPtr flight = ReadyDeparture(aircraft, now_s)) ready->flights.Set(flight->flight_id, flight);
  };
  if (dispatch) {
    for (const AircraftPtr& aircraft : dispatch->due) look_at(aircraft);
  } else {
    for (const auto& [id, aircraft] : *fleet) look_at(aircraft);
  }
  for (const auto& [id, flight] : ready->flights) {
    ready->in_order.push_back({flight->flight_id, flight->origin, flight->destination, flight->off_block_s});
  }
  SortBundle(ready->in_order);
  if (dispatch) dispatch->ready = ready;
  return ready;
}

std::shared_ptr<const ParkingBalances> ScenarioEngine::ParkingNow(double now_s) {
  VertiportResourceMonitor* const monitor = psu->ResourceMonitor();
  if (!dispatch || !monitor) return std::make_shared<const ParkingBalances>(ParkingAdmissionFacts(now_s));
  if (!dispatch->parking || dispatch->parking_reports != monitor->Mutations()) {
    dispatch->parking = std::make_shared<const ParkingBalances>(ParkingAdmissionFacts(now_s));
    dispatch->parking_reports = monitor->Mutations();
  }
  return dispatch->parking;
}

// Only departures that find a stand where they land. When a port is full, those that exchange places leave together.
void ScenarioEngine::MaybeDepart(const AircraftPtr& aircraft, double now_s) {
  if (!CouldLeave(*aircraft)) return;
  const FlightPtr requested = ReadyDeparture(aircraft, now_s);
  if (!requested) {
    const FlightPtr pending = NextFlightOf(*aircraft, *flights);
    if (pending && now_s >= pending->off_block_s && ClosingTooSoon(terminal_visits, *pending, *aircraft)) {
      TellToWait(*aircraft, "도착지 후속 운항용 주기장 확보 대기");
      return;
    }
    PrepareDeparture(aircraft, now_s);  // says what it waits for, or drops a flight nobody can fly
    return;
  }
  auto ready = ReadyDeparturesNow(now_s);
  const auto parking = ParkingNow(now_s);
  const auto without = [&ready](const std::string& flight_id) {
    auto fewer = std::make_shared<ReadyDepartures>(*ready);
    fewer->flights.Erase(flight_id);
    std::erase_if(fewer->in_order, [&flight_id](const BundleCandidate& flight) { return flight.flight_id == flight_id; });
    return fewer;
  };
  bool transit_blocked = false;
  while (ready->flights.Contains(requested->flight_id)) {
    std::vector<std::string> bundle = psu->DepartureBundle(requested->flight_id, ready->in_order, *parking);
    if (!bundle.empty() && StrandsTransit(terminal_visits, *fleet, *flights, bundle, *parking)) {
      transit_blocked = true;
      if (bundle.size() > 1) {  // another exchange, before a pad or a bay is reserved
        ready = without(bundle.back());
        continue;
      }
      bundle.clear();
    }
    if (bundle.empty()) {
      const std::string reason = transit_blocked ? "경유편 주기장 확보를 위한 연계 출발 순서 대기"
                                                 : "목적지 GATE 수용량 및 연계 출발 준비 대기 (GATE 유지)";
      TellToWait(*aircraft, reason);
      const auto found = parking->find(requested->destination);
      const ParkingBalance balance = found != parking->end() ? found->second : ParkingBalance();
      RecordDecision(now_s, requested, "gate_admission", "hold", reason,
                     {{"destination", requested->destination},
                      {"demand", static_cast<std::int64_t>(balance.demand)},
                      {"capacity", static_cast<std::int64_t>(balance.capacity)}});
      return;
    }

    std::vector<std::shared_ptr<PreparedDeparture>> prepared;
    const auto give_back = [&](const std::string& reason) {
      for (const auto& item : std::views::reverse(prepared)) DeferDeparture(item, now_s, reason);
    };
    std::optional<std::string> failed;
    leaves_together = bundle;
    try {
      for (const std::string& identifier : bundle) {
        const AircraftPtr member = fleet->At(ready->flights.At(identifier)->aircraft_id);
        auto item = PrepareMember(member, identifier, now_s);
        if (!item) {
          psu->DeferDeparture(identifier, member->instruction->reason.value_or("연계 출발 준비 대기"));
          failed = identifier;
          break;
        }
        prepared.push_back(std::move(item));
      }
    } catch (...) {
      leaves_together.clear();
      give_back(kInterrupted);
      throw;
    }
    leaves_together.clear();
    if (!failed) {
      for (const auto& item : prepared) {
        RecordDecision(now_s, item->flight, "gate_admission", "granted", "실제 기체의 도착 수요와 연계 출발 준비 확인",
                       {{"flights", TextsOf(bundle)}});
      }
      for (const auto& item : prepared) CommitDeparture(item, now_s);
      return;
    }
    give_back("연계 출발편 " + *failed + " 준비 대기 (GATE 유지)");
    ready = without(*failed);  // somebody else who is ready may make an exchange possible
  }
}

// The stands each port has, and how many aircraft will want one. Whoever is under way counts where it lands, though it still
// stands or rolls elsewhere.
ParkingBalances ScenarioEngine::ParkingAdmissionFacts(double now_s) {
  VertiportResourceMonitor* const monitor = psu->ResourceMonitor();
  ParkingBalances parking;
  for (const auto& [port, record] : *vertiports) {
    std::size_t stands = 0;
    if (!monitor) {
      stands = StandsOf(port).size();
    } else if (const auto report = monitor->Latest(port, now_s)) {
      stands = report->UsableCount(ResourceType::kStand);
    }
    parking[port].capacity = static_cast<double>(stands);
  }
  std::unordered_set<std::string> counted;
  for (const auto& [id, aircraft] : *fleet) {
    counted.insert(id);
    if (aircraft->flight) counted.insert(aircraft->flight->flight_id);
    parking[aircraft->flight ? aircraft->flight->destination : aircraft->vertiport].demand += 1.0;
  }
  // A stand that is held for somebody outside of this day is not to spare.
  const auto count_strangers = [&](const std::vector<HeldResource>& held) {
    for (const HeldResource& stand : held) {
      if (counted.insert(stand.holder).second) parking[stand.vertiport].demand += 1.0;
    }
  };
  count_strangers(monitor ? monitor->Occupants(ResourceType::kStand) : psu->Stands().Occupants());
  count_strangers(monitor ? monitor->Reservations(ResourceType::kStand) : psu->Stands().Reservations());
  return parking;
}

// ---- one departure -----------------------------------------------------------------------------

// Everything a departure needs is promised here and nothing moves. An error on the way leaves what was promised where it is:
// PrepareMember takes it back.
std::shared_ptr<PreparedDeparture> ScenarioEngine::PrepareDeparture(const AircraftPtr& aircraft, double now_s) {
  if (!aircraft->HasNextFlight()) return nullptr;
  const FlightPtr planned = NextFlightOf(*aircraft, *flights);
  if (!planned) {
    ++aircraft->next_flight;
    ForgetReadyDepartures();
    return nullptr;
  }
  const auto owner = manual_takeover::InitialDepartureOwner(*this, planned->origin, now_s, planned->destination, planned->arrival_fato);
  if (owner && *owner != aircraft->aircraft_id) {
    TellToWait(*aircraft, "초기 수동 출발편 " + *owner + " 우선 배정").blocked_by = {*owner};
    return nullptr;
  }
  if (const auto* const booked = entry_forecasts->Find(planned->flight_id); booked && now_s < (*booked)->departure_s) {
    Instruction& told = TellToWait(*aircraft, EntryWaitReason(*planned));
    told.entry_s = (*booked)->entry_s;
    told.ready_s = (*booked)->departure_s;
    return nullptr;
  }
  if (now_s < planned->off_block_s || now_s < aircraft->ready_s) {
    TellToWait(*aircraft, now_s < aircraft->ready_s ? "회항 준비 완료 대기" : "계획 출발 시각 대기");
    return nullptr;
  }
  if (!EnergyReady(aircraft, planned)) {
    const BatteryState& battery = *aircraft->energy;
    const double required_pct = planned->required_departure_soc_pct.value();
    const std::string reason = battery.charge_state == ChargeState::kUnavailable ? "충전기 사용 가능 대기"
                               : required_pct > battery.profile->charge_target_pct
                                   ? "필요 출발 잔량이 충전 목표를 초과해 기체 재배정 필요"
                                   : "필요 출발 잔량 확보 대기";
    const std::string charge_state(NameOf(battery.charge_state));
    Instruction& told = TellToWait(*aircraft, reason);
    told.soc_pct = RoundToDigits(battery.soc_pct, 3);
    told.required_soc_pct = required_pct;
    told.charge_state = charge_state;
    RecordDecision(now_s, planned, "departure_energy", "hold", reason,
                   {{"required_soc_pct", required_pct}, {"charge_state", charge_state}});
    return nullptr;
  }

  FlightPtr flight = planned;
  RoutePtr route;
  try {
    if (aircraft->vertiport != planned->origin) {
      throw std::invalid_argument("기체의 현재 버티포트와 출발지가 다릅니다. 재배치 비행이 필요합니다");
    }
    // The plan stays as it is; the aircraft leaves from the stand it really has.
    flight = std::make_shared<models::FlightRow>(*planned);
    flight->departure_stand = aircraft->stand;
    PlannedFlight chosen = SelectFatos(flight, now_s);
    flight = std::move(chosen.flight);
    route = std::move(chosen.route);
  } catch (const std::exception& problem) {
    if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
    // Nobody can fly it. The flight goes, and the aircraft waits for its next one.
    problems->push_back(flight->flight_id + ": " + problem.what());
    Record(now_s, "cancelled", flight, {{"reason", problem.what()}});
    psu->Waiting().Release(flight->flight_id);
    ++aircraft->next_flight;
    ++aircraft->cancelled;
    ForgetReadyDepartures();
    return nullptr;
  }

  const std::vector<PermitBlocker> on_resources = ResourceDepartureBlockers(flight, route);
  if (const DepartureDecision review = psu->AssessDeparture(on_resources); !review.Granted()) {
    TellToWait(*aircraft, review.reason);
    RecordDecision(now_s, flight, "departure_slot", "hold", review.reason,
                   {{"vertiport", flight->origin}, {"fato", flight->departure_fato}, {"blockers", RecordsOf(on_resources)}});
    return nullptr;
  }
  if (const auto ground = flight->departure_ground_route) {
    // The pads were chosen some time ago; whether the taxi way is still free is asked now.
    const auto in_the_way = SelectedGroundBlockers(flight, ground->route_id.value());
    if (!in_the_way || !in_the_way->empty()) {
      const std::string reason = "출발 지상이동 경로 확보 대기 (GATE 유지)";
      const std::vector<std::string> blocked_by = in_the_way.value_or(std::vector<std::string>());
      StandInLine(aircraft, flight, route, std::nullopt, blocked_by, now_s);
      TellToWait(*aircraft, reason).blocked_by = blocked_by;
      RecordDecision(now_s, flight, "departure_ground", "hold", reason, {{"blocked_by", TextsOf(blocked_by)}});
      return nullptr;
    }
  }
  if (const GateWait* const first = FirstInLine(aircraft, flight, route)) {
    const std::string reason = kWaitsInLine;
    TellToWait(*aircraft, reason).blocked_by = {first->aircraft_id};
    RecordDecision(now_s, flight, "departure_ground", "hold", reason, {{"blocked_by", TextsOf(std::vector{first->aircraft_id})}});
    return nullptr;
  }
  auto prepared = std::make_shared<PreparedDeparture>();
  prepared->aircraft = aircraft;
  prepared->flight = flight;
  prepared->route = prepared->base_route = route;
  if (pilots && !PromiseDeparture(*prepared, now_s)) return nullptr;
  return prepared;
}

// The place in the order of arrivals, a bay to wait in before the destination, the slot on the pad and the airspace above it.
bool ScenarioEngine::PromiseDeparture(PreparedDeparture& prepared, double now_s) {
  const AircraftPtr& aircraft = prepared.aircraft;
  const FlightPtr& flight = prepared.flight;
  const RoutePtr& base_route = prepared.base_route;
  if (!MeterArrivalEntry(aircraft, flight, base_route, now_s)) return false;
  const auto& end = base_route->departure->fato;
  const PadKey pad{flight->origin, end && !end->empty() ? *end : flight->departure_fato};
  const std::vector<PermitBlocker> blockers = DepartureBlockers(flight, base_route);
  const double taxi_s = TaxiSeconds(*base_route);
  bool committed_arrival = false;
  if (policy->psu.predictive_arrivals) {
    foundation::numeric::CompensatedSum takeoff;
    for (const PhasePtr& phase : base_route->phases) {
      if (phase->stage_name == "takeoff") takeoff.Add(phase->duration_s);
    }
    double clear_s = now_s + taxi_s + takeoff.Value();
    clear_s += psu->CurrentTuning().mixed_separation_s;
    std::vector<std::string> adjacent;
    const LayoutPtr layout = Layout(pad.vertiport);
    for (const models::LayoutFato& other : layout->fatos) {
      if (SameFato(pad.vertiport, pad.fato, other.id)) adjacent.push_back(other.id);
    }
    committed_arrival = psu->CommittedArrivalConflict(pad.vertiport, adjacent, clear_s);
  }
  if (blockers.empty() && !committed_arrival && SharesDeckAir() && !aircraft->external &&
      !psu->Deck().GoesFirst(flight->flight_id, now_s) && WaitsOnItsPad(*aircraft, *flight, pad.fato, taxi_s) > kWaitsOnThePadS) {
    const std::string reason = "이륙 순서 대기 (GATE 유지)";
    TellToWait(*aircraft, reason);
    RecordDecision(now_s, flight, "departure_slot", "hold", reason, {{"vertiport", pad.vertiport}, {"fato", pad.fato}});
    return false;
  }
  // Without a place to wait at the destination nobody leaves its stand: found out later, on the pad, the aircraft would block
  // that pad for the others too. The bay can be given back until the departure is committed.
  if (blockers.empty() && !committed_arrival) {
    const auto waiting = BuildWaitingRoute(aircraft, flight, base_route, now_s);
    if (!waiting) {
      TakesOtherPad(aircraft, flight, base_route, std::numeric_limits<double>::infinity(), now_s);
      const std::string reason = HoldingWaitReason();
      TellToWait(*aircraft, reason);
      RecordDecision(now_s, flight, "departure_slot", "hold", reason, {{"vertiport", pad.vertiport}, {"fato", pad.fato}});
      return false;
    }
    prepared.route = waiting->route;
    prepared.waiting = waiting->reservation;
    prepared.waiting_created = waiting->created;
  }
  const DepartureDecision authority =
      psu->AuthorizeDeparture({flight->flight_id, pad, now_s + taxi_s, now_s}, blockers, committed_arrival);
  if (authority.clearance) assigned_plans->Set(flight->flight_id, {flight, base_route});
  if (!authority.Granted()) {
    if (prepared.waiting_created) psu->Waiting().Release(flight->flight_id);
    Instruction& told = TellToWait(*aircraft, authority.reason);
    DetailRecord detail{{"vertiport", pad.vertiport}, {"fato", pad.fato}};
    if (!blockers.empty()) {
      std::set<std::string> in_the_way;
      for (const PermitBlocker& blocker : blockers) {
        const auto* const other = flights->Find(blocker.flight_id);
        in_the_way.insert(other ? (*other)->aircraft_id : blocker.flight_id);
      }
      told.blocked_by.emplace(in_the_way.begin(), in_the_way.end());
      StandInLine(aircraft, flight, base_route, pad.fato, *told.blocked_by, now_s);
      detail.Set("blockers", RecordsOf(blockers));
    }
    RecordDecision(now_s, flight, blockers.empty() ? "departure_slot" : "terminal_departure", "hold", authority.reason,
                   std::move(detail));
    return false;
  }
  prepared.terminal_created = !terminal->claims().Contains({flight->flight_id, TerminalOperation::kDeparture});
  if (!terminal->Acquire(DepartureOf(*flight), prepared.route).empty()) {
    if (prepared.waiting_created) psu->Waiting().Release(flight->flight_id);
    const std::string reason = "연계 출발 경로 점유 대기";
    TellToWait(*aircraft, reason);
    psu->DeferDeparture(flight->flight_id, reason);
    return false;
  }
  prepared.pad = pad;
  prepared.authority = authority;
  return true;
}

// One of a bundle: an error leaves nothing behind that was not there before.
std::shared_ptr<PreparedDeparture> ScenarioEngine::PrepareMember(const AircraftPtr& aircraft, const std::string& flight_id,
                                                                 double now_s) {
  const bool had_bay = psu->Waiting().reservations->Contains(flight_id);
  const bool had_airspace = terminal->claims().Contains({flight_id, TerminalOperation::kDeparture});
  try {
    return PrepareDeparture(aircraft, now_s);
  } catch (...) {
    if (!had_bay) psu->Waiting().Release(flight_id);
    if (!had_airspace) terminal->Release(flight_id, TerminalOperation::kDeparture);
    psu->DeferDeparture(flight_id, kInterrupted);
    throw;
  }
}

// Takes back what was promised, never what somebody has seen. The answer to the flight is logged once the other bundles have
// been tried: a line for each of them would change every tick.
void ScenarioEngine::DeferDeparture(const std::shared_ptr<PreparedDeparture>& prepared, double /*now_s*/, const std::string& reason) {
  const FlightPtr& flight = prepared->flight;
  if (pilots) {
    if (prepared->waiting_created) psu->Waiting().Release(flight->flight_id);
    if (prepared->terminal_created) terminal->Release(flight->flight_id, TerminalOperation::kDeparture);
    psu->DeferDeparture(flight->flight_id, reason);
    assigned_plans->Set(flight->flight_id, {flight, prepared->base_route});
  }
  TellToWait(*prepared->aircraft, reason);
}

void ScenarioEngine::CommitDeparture(const std::shared_ptr<PreparedDeparture>& prepared, double now_s) {
  const AircraftPtr aircraft = prepared->aircraft;
  const FlightPtr flight = prepared->flight;
  const RoutePtr route = prepared->route;
  if (pilots) {
    if (prepared->waiting) CommitWaitingRoute(prepared->waiting, flight, route, now_s);
    const PadKey& pad = prepared->pad.value();
    RecordDecision(now_s, flight, "terminal_departure", "granted", prepared->authority.value().reason,
                   {{"vertiport", pad.vertiport}, {"fato", pad.fato}});
    ObservePadOccupied(pad, flight->flight_id, now_s);
  }
  assigned_plans->Erase(flight->flight_id);
  const std::pair key(flight->flight_id, flight->departure_stand);
  assignment_options.erase(key);
  assignment_stamps.erase(key);
  scenario_energy::Depart(*this, aircraft, *flight, now_s);
  aircraft->flight = flight;
  aircraft->route = route;
  if (route->direct) ++direct_flights;
  aircraft->index = 0;
  aircraft->elapsed = 0.0;
  aircraft->phase = route->phases.empty() ? std::string(Aircraft::kParked) : route->phases.front()->stage_name;
  aircraft->clearance = nullptr;
  aircraft->hold = nullptr;
  aircraft->instruction = std::make_shared<Instruction>();
  aircraft->passengers = flight->passengers;
  // A new track, and the passengers of the last flight have long left.
  aircraft->trail = std::make_shared<std::vector<TrailPoint>>();
  aircraft->trail_flight = flight->flight_id;
  aircraft->unloading = nullptr;
  aircraft->departed_s.reset();
  aircraft->Remember(now_s);
  ++aircraft->next_flight;
  Record(now_s, "taxi_requested", flight, {{"direct", route->direct}});
  if (dispatch_ground) dispatch_ground = GroundObservations();
  ForgetReadyDepartures();
  if (dispatch) dispatch->parking = nullptr;  // it counts at its destination now
}

}  // namespace aerodt::engine::simulation

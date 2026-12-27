// Who is on the pads, what the ground controller offers between them and the stands, and how much of a deck one more landing
// may take.
//
// The engine observes; the operator of a port owns its pads and reports them, and whatever is decided reads the report. The
// table of the engine's own is only for a day without operators. A pad is held by a FLIGHT, a stand by an AIRCRAFT.
#include "aerodt/engine/simulation/scenario_engine.hpp"

#include <algorithm>
#include <cmath>
#include <set>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using contracts::ResourceType;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::MaxOf;
using foundation::records::IsOneOf;
using foundation::records::ProblemKind;

namespace {

constexpr int kWaysOffered = 2;

// Everything one question to the ground controller says.
struct TaxiQuestion {
  const std::string& vertiport;
  const std::string& start;
  const std::string& goal;
  const std::string& aircraft_id;
  ObservationsPtr observations;
  double radius_m;
};

[[nodiscard]] Proposals Ask(ScenarioEngine& engine, const TaxiQuestion& question) {
  const auto seat = engine.ground_control;
  const auto ask = [&] {
    return seat->ProposeRoutes(question.vertiport, question.start, question.goal, question.aircraft_id, *question.observations,
                               question.radius_m, kWaysOffered);
  };
  try {
    return ask();
  } catch (const std::exception& problem) {
    if (!IsOneOf(problem, {ProblemKind::kMissingKey})) throw;
  }
  // Somebody took the seat after the day was set out, and does not know the port yet.
  engine.ConfigureDeck(question.vertiport);
  return ask();
}

[[nodiscard]] bool OffersRoutes(const ScenarioEngine& engine) {
  return engine.ground_control && engine.ground_control->Abilities().propose_routes;
}

// The proposals as places on the globe.
[[nodiscard]] TaxiRoutes OnTheGlobe(const Proposals& proposals, const models::VertiportLayout& layout) {
  TaxiRoutes routes;
  routes.reserve(proposals.size());
  for (const auto& proposal : proposals) {
    auto route = std::make_shared<models::TaxiRoute>();
    route->route_id = proposal->route_id;
    route->rank = proposal->rank;
    route->nodes = proposal->node_ids;
    route->points.reserve(proposal->path_m.size());
    for (const contracts::GroundPoint& point : proposal->path_m) {
      route->points.push_back(models::LocalToGlobal(*layout.boarding.frame, point.east_m, point.north_m));
    }
    route->distance_m = proposal->distance_m;
    route->clear_distance_m = proposal->clear_distance_m;
    route->blocked_by = proposal->blocked_by;
    routes.push_back(std::move(route));
  }
  return routes;
}

}  // namespace

// ---- who is on a pad ---------------------------------------------------------------------------

std::vector<HeldResource> ScenarioEngine::ActivePadItems() const {
  if (psu->ResourceMonitor()) return psu->FatoOccupants(time_s);
  std::vector<HeldResource> held;
  held.reserve(legacy_active_pads->Size());
  for (const auto& [pad, flight_id] : *legacy_active_pads) held.push_back({pad.vertiport, pad.fato, flight_id});
  return held;
}

std::optional<std::string> ScenarioEngine::ActivePadOwner(const PadKey& pad) const {
  if (const VertiportResourceMonitor* const monitor = psu->ResourceMonitor()) {
    const auto* const reported = monitor->Resource(pad.vertiport, ResourceType::kFato, pad.fato, time_s);
    return reported ? reported->occupant_id : std::nullopt;
  }
  const std::string* const owner = legacy_active_pads->Find(pad);
  return owner ? std::optional(*owner) : std::nullopt;
}

void ScenarioEngine::ObservePadOccupied(const PadKey& pad, const std::string& flight_id, double now_s) {
  if (vertiport_operators) {
    vertiport_operators->ObserveOccupancy(pad.vertiport, ResourceType::kFato, pad.fato, flight_id, now_s);
  } else {
    legacy_active_pads->Set(pad, flight_id);
  }
}

// One arrival that has been checked gets its pad for good, unless somebody else is on it.
bool ScenarioEngine::CommitFinalArrival(const AircraftPtr& aircraft, const PadKey& pad, double now_s) {
  const FlightPtr flight = aircraft->flight;
  const Permit clearance = aircraft->clearance;
  if (!flight || !clearance || clearance->released_s) return false;
  const std::string& flight_id = flight->flight_id;
  if (psu->FindClearance(flight_id, PadOperation::kArrival) != clearance) return false;
  for (const HeldResource& held : ActivePadItems()) {
    if (held.vertiport == pad.vertiport && held.holder != flight_id && SameFato(held.vertiport, pad.fato, held.resource_id)) {
      return false;
    }
  }
  if (!PadTakes(*aircraft, pad, now_s)) return false;
  const bool first = !clearance->final_authorized_s;
  if (!psu->CommitFinalArrival(flight_id, now_s, false)) return false;
  if (ActivePadOwner(pad) != flight_id) ObservePadOccupied(pad, flight_id, now_s);
  if (first) Record(now_s, "final_arrival_authorized", flight, {{"vertiport", pad.vertiport}, {"fato", pad.fato}});
  return true;
}

bool ScenarioEngine::ReleasePadObservation(const PadKey& pad, const std::optional<std::string>& flight_id,
                                           std::optional<double> now_s) {
  const std::optional<std::string> owner = ActivePadOwner(pad);
  if (!owner || (flight_id && owner != flight_id)) return false;
  if (vertiport_operators) {
    vertiport_operators->ObserveOccupancy(pad.vertiport, ResourceType::kFato, pad.fato, std::nullopt, now_s.value_or(time_s));
  } else {
    legacy_active_pads->Erase(pad);
  }
  return true;
}

void ScenarioEngine::ReleasePadsByOwner(const std::string& flight_id, double now_s) {
  for (const HeldResource& held : ActivePadItems()) {
    if (held.holder == flight_id) ReleasePadObservation({held.vertiport, held.resource_id}, flight_id, now_s);
  }
}

void ScenarioEngine::TerminalRelease(const AircraftPtr& aircraft, TerminalOperation operation, double now_s) {
  const FlightPtr flight = aircraft->flight;
  if (!terminal->Release(flight->flight_id, operation)) return;
  const bool leaves = operation == TerminalOperation::kDeparture;
  RecordDecision(now_s, flight, "terminal_" + std::string(NameOf(operation)), "released", "관측된 구간 이탈",
                 {{"vertiport", leaves ? flight->origin : flight->destination},
                  {"fato", leaves ? flight->departure_fato : flight->arrival_fato}});
}

// The pad is free again once the aircraft has been seen to taxi clear of it. A rehearsal without pilots asks at the touchdown.
// With the early release switched off, a pad stays taken until its aircraft is on the stand.
void ScenarioEngine::ReleaseArrivalPad(const AircraftPtr& aircraft, double now_s) {
  const FlightPtr flight = aircraft->flight;
  if (!policy->psu.release_pad_at_touchdown || !flight) return;
  const RoutePtr route = aircraft->route;
  PadKey pad{flight->destination, flight->arrival_fato};
  if (route) {
    const Geodetic& landing = route->phases.at(route->landing_index.value())->points.back();
    const double north_m = (aircraft->latitude - landing.latitude_deg) * kMetresPerDegree;
    const double east_m = (aircraft->longitude - landing.longitude_deg) * kMetresPerDegree *
                          std::cos(foundation::numeric::Radians(landing.latitude_deg));
    if (foundation::numeric::Hypot(north_m, east_m) < policy->psu.pad_clear_radius_m) return;
    if (route->arrival && route->arrival->fato && !route->arrival->fato->empty()) pad.fato = *route->arrival->fato;
  }
  if (ActivePadOwner(pad) == flight->flight_id) ReleasePadObservation(pad, flight->flight_id, now_s);
  psu->Complete(flight->flight_id, PadOperation::kArrival, now_s);
  TerminalRelease(aircraft, TerminalOperation::kArrival, now_s);
}

// ---- the ways between stands and pads ----------------------------------------------------------

Proposals ScenarioEngine::LocalDepartureProposals(const FlightPtr& flight) {
  if (!OffersRoutes(*this)) return {};
  const ObservationsPtr observations = DepartureObservations();
  const double radius_m = GroundRadius(fleet->At(flight->aircraft_id));
  return Ask(*this, {flight->origin, flight->departure_stand, flight->departure_fato, flight->aircraft_id, observations, radius_m});
}

TaxiRoutes ScenarioEngine::DepartureGroundProposals(const FlightPtr& flight) {
  const Proposals proposals = LocalDepartureProposals(flight);
  return proposals.empty() ? TaxiRoutes() : OnTheGlobe(proposals, *Layout(flight->origin));
}

std::optional<std::vector<std::string>> ScenarioEngine::SelectedGroundBlockers(const FlightPtr& flight,
                                                                               const std::string& route_id) {
  if (HasProposalsOfItsOwn()) {
    for (const auto& way : DepartureGroundProposals(flight)) {
      if (way->route_id == route_id) return way->blocked_by.value_or(std::vector<std::string>());
    }
    return std::nullopt;
  }
  for (const auto& proposal : LocalDepartureProposals(flight)) {
    if (proposal->route_id == route_id) return proposal->blocked_by;
  }
  return std::nullopt;
}

TaxiRoutes ScenarioEngine::ArrivalGroundProposals(const AircraftPtr& aircraft, const std::string& stand,
                                                  const ObservationsPtr& observations) {
  if (!OffersRoutes(*this)) return {};
  const FlightPtr flight = aircraft->flight;
  const Permit clearance = aircraft->clearance;
  if (!flight || !clearance) return {};
  const ObservationsPtr seen = observations ? observations : GroundObservations();
  const double radius_m = GroundRadius(aircraft);
  const Proposals proposals =
      Ask(*this, {flight->destination, clearance->fato, stand, aircraft->aircraft_id, seen, radius_m});
  return proposals.empty() ? TaxiRoutes() : OnTheGlobe(proposals, *Layout(flight->destination));
}

// ---- pads for departures -----------------------------------------------------------------------

// The departures of a port that hold a permit, are on their way to a pad, or will be ready before the PSU stops looking ahead.
std::vector<std::string> ScenarioEngine::PendingDepartureIds(const std::string& vertiport, double now_s) {
  const double horizon_s = policy->psu.departure_reserve_lookahead_s;
  const double deadline_s = now_s + horizon_s;
  std::set<std::string> pending;
  for (const Permit& permit : psu->Clearances(PadOperation::kDeparture, PermitScope::kActive)) {
    if (permit->vertiport == vertiport) pending.insert(permit->flight_id);
  }
  for (const auto& [id, aircraft] : *fleet) {
    if (const FlightPtr active = aircraft->flight; active && active->origin == vertiport) {
      const Permit permit = psu->FindClearance(active->flight_id, PadOperation::kDeparture);
      const bool on_its_way = aircraft->phase == "gate_out" || aircraft->phase == "takeoff";
      if (permit ? !permit->released_s : on_its_way) pending.insert(active->flight_id);
    }
    if (!aircraft->HasNextFlight()) continue;
    const auto* const found = flights->Find((*aircraft->flights)[static_cast<std::size_t>(aircraft->next_flight)]);
    if (!found) continue;
    const FlightPtr planned = *found;
    if (planned->origin != vertiport || aircraft->failed || !aircraft->IsParked() || aircraft->vertiport != vertiport ||
        !EnergyReady(aircraft, planned, horizon_s)) {
      continue;
    }
    const std::shared_ptr<EntryBooking>* const booked = entry_forecasts->Find(planned->flight_id);
    const double ready_s =
        MaxOf(MaxOf(planned->off_block_s, aircraft->ready_s), booked && *booked ? (*booked)->departure_s : 0.0);
    if (ready_s <= deadline_s) pending.insert(planned->flight_id);
  }
  return {pending.begin(), pending.end()};
}

// Whether one more landing leaves pads for the departures. The layout and the reports are facts; what they mean is the PSU's
// decision. Final approaches that nothing can stop and aircraft that stand on a pad are in it, so that several landings that
// are decided at once do not all count on the same free pad.
ArrivalCapacityDecision ScenarioEngine::ArrivalDepartureCapacity(const std::string& vertiport, const std::string& fato,
                                                                 const std::string& flight_id, double now_s) {
  const LayoutPtr layout = Layout(vertiport);
  // Only pads that serve both ways are shared. One that has a direction of its own keeps it.
  std::vector<std::string> takeoff, dedicated;
  for (const models::LayoutFato& pad : layout->fatos) {
    if (pad.role == models::PadRole::kBoth) takeoff.push_back(pad.id);
    if (pad.role == models::PadRole::kTakeoff) dedicated.push_back(pad.id);
  }
  if (std::find(takeoff.begin(), takeoff.end(), fato) == takeoff.end()) return psu->ProtectDepartureCapacity({});
  // Where one order holds for the whole deck, it gives departures their turns. A share kept for them on top of it leaves an
  // arrival in the air whose turn has come.
  if (SharesDeckAir()) return psu->ProtectDepartureCapacity({});
  const std::vector<std::string> pending = PendingDepartureIds(vertiport, now_s);
  CapacityQuestion question;
  question.takeoff_fatos = takeoff;
  question.dedicated_takeoff_fatos = dedicated;
  question.pending_departures = pending;
  question.reserve_ratio = policy->psu.departure_fato_reserve_ratio;
  question.enabled = policy->psu.protect_departure_capacity;
  if (pending.empty() || !question.enabled) return psu->ProtectDepartureCapacity(question);

  const Permit own = psu->FindClearance(flight_id, PadOperation::kArrival);
  question.candidate_already_committed = own && own->final_authorized_s;
  question.arrival_id = flight_id;
  std::vector<std::string> unavailable;
  if (const VertiportResourceMonitor* const monitor = psu->ResourceMonitor()) {
    for (const std::string& pad : takeoff) {
      const auto* const reported = monitor->Resource(vertiport, ResourceType::kFato, pad, now_s);
      if (!reported || !reported->Usable()) unavailable.push_back(pad);
    }
  }
  std::set<std::string> landing_pads;
  for (const Permit& permit : psu->Clearances(PadOperation::kArrival, PermitScope::kActive)) {
    if (permit->vertiport == vertiport && (permit->final_authorized_s || permit->used_s)) landing_pads.insert(permit->fato);
  }
  for (const HeldResource& held : ActivePadItems()) {
    if (held.vertiport != vertiport || held.holder == flight_id) continue;
    const Permit arrival = psu->FindClearance(held.holder, PadOperation::kArrival);
    const Permit departure = psu->FindClearance(held.holder, PadOperation::kDeparture);
    // Somebody without any permit, who has failed there or is not known, closes the pad as a landing does.
    if ((arrival && !arrival->released_s) || !departure || departure->released_s) landing_pads.insert(held.resource_id);
  }
  std::vector<std::string> blocked, blocked_by_candidate;
  for (const std::string& pad : takeoff) {
    if (std::any_of(landing_pads.begin(), landing_pads.end(),
                    [&](const std::string& occupied) { return SameFato(vertiport, pad, occupied); })) {
      blocked.push_back(pad);
    }
    if (SameFato(vertiport, pad, fato)) blocked_by_candidate.push_back(pad);
  }
  std::int64_t simultaneous = 0;
  for (const models::LayoutFato& landing : layout->fatos) {
    if (!landing.Serves(models::PadUse::kLanding)) continue;
    const auto free = std::count_if(takeoff.begin(), takeoff.end(),
                                    [&](const std::string& pad) { return !SameFato(vertiport, pad, landing.id); });
    simultaneous = std::max<std::int64_t>(simultaneous, free);
  }
  question.unavailable_fatos = unavailable;
  question.currently_blocked_fatos = blocked;
  question.candidate_blocked_fatos = blocked_by_candidate;
  question.simultaneous_departure_capacity = simultaneous;
  return psu->ProtectDepartureCapacity(question);
}

}  // namespace aerodt::engine::simulation

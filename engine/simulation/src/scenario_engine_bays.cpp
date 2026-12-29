// The places where arrivals wait in the air: which ones there are, whether the way there is free, who is next.
//
// A departure gets its bay before it leaves its stand, so a shortage shows there and not over the destination. Nothing here
// moves an aircraft; only a route, a reservation or an instruction changes.

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <tuple>
#include <utility>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/scheduled_route.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::geodesy::GreatCircleDistance;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using models::FlightStage;

constexpr double kInfinity = std::numeric_limits<double>::infinity();
constexpr double kSamePlaceM = 1.0;
constexpr double kSeeksEveryS = 5.0;
constexpr double kFartherOutM = 400.0;  // than the outer ring of the operator

[[nodiscard]] const Phase& DescentOf(const Route& route) { return *route.phases.at(route.descent_index.value()); }
[[nodiscard]] const Geodetic& LandingStart(const Route& route) {
  return route.phases.at(route.landing_index.value())->points.at(0);
}

[[nodiscard]] Separation Apart(const PilotPolicy& rules) { return {rules.traffic_horizontal_m, rules.traffic_vertical_m}; }

[[nodiscard]] bool FreeAmong(const std::vector<TrafficObservation>& seen, const std::string& owner, const Geodetic& point,
                             const Separation& apart) {
  return std::all_of(seen.begin(), seen.end(), [&](const TrafficObservation& other) {
    return other.owner == owner || !Nearby(point, other.position, apart);
  });
}

}  // namespace

// ---- the corridors of the network --------------------------------------------------------------

struct ScenarioEngine::CorridorIndex {
  struct Corridor {
    models::RouteNode from;
    models::RouteNode to;
    double width_m{};
  };
  explicit CorridorIndex(const std::shared_ptr<const models::RouteNetwork>& given) : network(given) {
    if (!network) return;
    std::unordered_map<std::string, models::RouteNode> nodes;
    for (const models::RouteNode& node : network->Nodes()) nodes.insert_or_assign(node.id, node);
    for (const models::FatoEndpoint& pad : network->Pads()) {
      models::RouteNode node;  // a pad says no height over the sea
      node.id = pad.id;
      node.latitude_deg = pad.latitude_deg;
      node.longitude_deg = pad.longitude_deg;
      nodes.insert_or_assign(pad.id, std::move(node));
    }
    for (const models::RouteLink& link : network->Links()) {
      if (!link.from || !link.to) continue;
      const auto from = nodes.find(*link.from);
      const auto to = nodes.find(*link.to);
      if (from == nodes.end() || to == nodes.end()) continue;
      by_node[*link.from].push_back(corridors.size());
      by_node[*link.to].push_back(corridors.size());
      corridors.push_back({from->second, to->second, link.width_m.value_or(0.0)});
    }
  }

  // Those that touch one of the places, in the order of the network and each once.
  [[nodiscard]] std::vector<const Corridor*> Touching(const std::vector<std::string>& places) const {
    std::vector<std::size_t> found;
    for (const std::string& place : places) {
      if (const auto links = by_node.find(place); links != by_node.end()) {
        found.insert(found.end(), links->second.begin(), links->second.end());
      }
    }
    std::sort(found.begin(), found.end());
    found.erase(std::unique(found.begin(), found.end()), found.end());
    std::vector<const Corridor*> result;
    result.reserve(found.size());
    for (const std::size_t at : found) result.push_back(&corridors[at]);
    return result;
  }
  [[nodiscard]] std::vector<const Corridor*> All() const {
    std::vector<const Corridor*> result;
    result.reserve(corridors.size());
    for (const Corridor& corridor : corridors) result.push_back(&corridor);
    return result;
  }

  std::shared_ptr<const models::RouteNetwork> network;
  std::vector<Corridor> corridors;
  std::unordered_map<std::string, std::vector<std::size_t>> by_node;
};

bool HoldingCorridorBlocked(const Geodetic& point, const Geodetic& first, const Geodetic& second, const Separation& separation,
                            double width_m) {
  const LocalOffset a = Relative(point, first);
  const LocalOffset b = Relative(point, second);
  if (!(MinOf(a[2], b[2]) - separation.vertical_m <= 0 && 0 <= MaxOf(a[2], b[2]) + separation.vertical_m)) return false;
  return models::SegmentDistance({0., 0.}, {0., 0.}, {a[0], a[1]}, {b[0], b[1]}) <
         MaxOf(separation.horizontal_m, width_m / 2 + 30.);
}

bool SurveyedCorridorBlocked(const Geodetic& point, std::span<const CorridorEdge> corridors, double horizontal_m) {
  const auto flat = [](const Geodetic& place) { return Geodetic{place.latitude_deg, place.longitude_deg, 0.}; };
  return std::any_of(corridors.begin(), corridors.end(), [&](const CorridorEdge& edge) {
    return HoldingCorridorBlocked(flat(point), flat(edge.from), flat(edge.to), {horizontal_m, kInfinity}, edge.width_m);
  });
}

std::vector<Geodetic> WithoutMerge(const Phase& descent) {
  std::vector<Geodetic> points = descent.points;
  for (const Geodetic& turn : descent.detail.lane_merge) {
    std::erase_if(points, [&](const Geodetic& point) {
      return point.latitude_deg == turn.latitude_deg && point.longitude_deg == turn.longitude_deg;
    });
  }
  return points;
}

std::size_t HoldingSegment(std::span<const Geodetic> points, const Geodetic& pad, double radius_m) {
  std::size_t nearest = 0;
  double least = kInfinity;
  for (std::size_t at = 0; at + 1 < points.size(); ++at) {
    const Geodetic middle{(points[at].latitude_deg + points[at + 1].latitude_deg) / 2,
                          (points[at].longitude_deg + points[at + 1].longitude_deg) / 2, 0.};
    const double off = std::abs(GreatCircleDistance(middle, pad) - radius_m);
    if (off < least - kSamePlaceM) {  // of two as near the first
      least = off;
      nearest = at;
    }
  }
  return nearest;
}

// ---- a bay in the route of a departure ---------------------------------------------------------

// A route with a bay at its destination, without moving the aircraft. Nothing means that every safe bay is taken: the caller
// can keep the aircraft at its stand rather than discover the shortage after it has taxied onto its pad.
//
// The published cruise and approach entry remain intact. The pilot reaches that entry before it moves to its bay beside the
// corridor; replacing the last cruise waypoint with a low bay would create a long, unplanned diagonal descent over buildings
// while still reporting cruise. PSU holds departure from the bay rather than stopping it on the common leg. Only future
// guidance changes; observed position and the source plan stay unchanged.
std::optional<WaitingRoute> ScenarioEngine::BuildWaitingRoute(const AircraftPtr& aircraft, const FlightPtr& flight,
                                                              const RoutePtr& route, double now_s) {
  const std::string& owner = flight->flight_id;
  if (!route->descent_index || *route->descent_index < 1 ||
      aircraft->index >= static_cast<std::int64_t>(*route->descent_index) ||
      route->phases.at(*route->descent_index - 1)->stage != FlightStage::kCruise) {
    return WaitingRoute{route, nullptr, false};
  }
  const std::size_t index = *route->descent_index;
  const Phase& descent = *route->phases[index];
  const Phase& cruise = *route->phases[index - 1];
  HoldingQueue& queue = psu->Waiting();
  const auto* const found = queue.reservations->Find(owner);
  const std::shared_ptr<BayReservation> existing = found ? *found : nullptr;
  if (existing && descent.detail.psu_rejoin) return WaitingRoute{route, existing, false};

  const PilotPolicy rules = policy->pilot;
  const bool to_landing = policy->psu.assign_gate_after_touchdown;
  Geodetic entry = descent.points.at(0);
  std::int64_t bay_leg = 0;
  std::vector<Geodetic> prefix{entry};
  std::vector<Geodetic> approach;
  bool direct = true;
  if (obstacles) {
    const std::vector<Geodetic> published = WithoutMerge(descent);
    if (published.size() < 2) return std::nullopt;
    bay_leg = HoldingLegIndex(route);
    const auto split = published.begin() + bay_leg + 1;
    prefix.assign(published.begin(), split);
    entry = prefix.back();
    approach.assign(split, published.end());
  } else if (to_landing) {
    // The live queue is layered around the landing start. Release goes directly there instead of replaying the old entry.
    approach = {LandingStart(*route)};
  } else {
    direct = policy->psu.direct_approach && descent.points.size() > 1;
    approach.assign(descent.points.begin() + (direct ? 1 : 0), descent.points.end());
  }
  const Geodetic straight_back = approach.at(0);
  const std::vector<Geodetic>& lane_end = descent.detail.lane_merge;
  const auto goes_back_to = [](const std::shared_ptr<BayReservation>& claim, const Geodetic& place) {
    return GreatCircleDistance(claim->rejoin, place) <= kSamePlaceM;
  };
  std::shared_ptr<BayReservation> r = existing;
  if (r && !r->planned_route && !goes_back_to(r, straight_back) && (lane_end.empty() || !goes_back_to(r, lane_end.front()))) {
    queue.Release(owner);  // it was kept at the stand, for the approach to another pad
    r = nullptr;
  }
  const bool kept = r != nullptr;
  if (!r) {
    const std::unique_ptr<BayCandidates> candidates = QueueCandidates(aircraft, flight, route);
    r = queue.Reserve(owner, flight->destination, *candidates, straight_back, now_s, Apart(rules),
                      [](const Geodetic&) { return true; });
  }
  if (!r) return std::nullopt;
  if (!goes_back_to(r, straight_back)) approach.insert(approach.begin(), lane_end.begin(), lane_end.end());

  const Geodetic bay = r->target;
  const Geodetic rejoin = approach.front();
  // The line from the bay to the descent is not checked against the other bays here: it is checked when the aircraft is
  // released, against the traffic actually there (QueueReturnClear), and the aircraft keeps its bay until that line is clear.
  const auto transfer_s = [&rules](const Geodetic& start, const Geodetic& finish) {
    const double horizontal = GreatCircleDistance(start, finish) / MaxOf(1., rules.approach_horizontal_speed_mps);
    const double vertical = std::abs(start.altitude_m - finish.altitude_m) / MaxOf(.1, rules.descent_rate_mps);
    return MaxOf(horizontal, vertical);
  };
  // The authored descent already budgets the way from entry to rejoin. Add only the detour beyond that travel, while the
  // authored cruise still ends at the entry and the detour belongs to the descent.
  const double extra = MaxOf(0., transfer_s(entry, bay) + transfer_s(bay, rejoin) - transfer_s(entry, rejoin));
  PhaseDetail detail = descent.detail;
  detail.psu_rejoin = obstacles || to_landing ? rejoin : entry;
  detail.psu_original_entry = entry;
  detail.psu_direct = direct;
  detail.psu_bay_leg = bay_leg;
  const auto inbound = std::find_if(cruise.points.rbegin(), cruise.points.rend(),
                                    [&](const Geodetic& point) { return GreatCircleDistance(point, entry) > 5; });
  detail.psu_inbound = inbound == cruise.points.rend() ? entry : *inbound;

  std::vector<Geodetic> points = std::move(prefix);
  points.push_back(bay);
  points.insert(points.end(), approach.begin(), approach.end());
  PhaseList phases = route->phases;
  phases[index] = std::make_shared<const Phase>(descent.stage_name, descent.label, std::move(points),
                                                descent.duration_s + extra, descent.speed_mps, std::move(detail));
  auto prepared = std::make_shared<Route>(RouteKey::Of({route->key, "psu-bay", r->slot}), std::move(phases),
                                          std::make_shared<const RouteEnd>(*route->arrival),
                                          std::make_shared<const RouteEnd>(*route->departure), route->flight_model);
  prepared->boarding = route->boarding;
  prepared->alighting = route->alighting;
  prepared->direct = route->direct;
  return WaitingRoute{std::move(prepared), std::move(r), !kept};
}

// Whether it comes to another pad of its destination, and keeps its place in the order of arrivals: every place to wait at its
// own is taken, or it would leave later than `leaves_s` for that one, or its own is out of service.
bool ScenarioEngine::TakesOtherPad(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route, double leaves_s,
                                   double now_s) {
  if (!SharesDeckAir() || aircraft->external) return false;
  const std::string& flight_id = flight->flight_id;
  double& sought_s = psu->Deck().StopOf(flight_id).sought_s;
  if (PadClosed({flight->destination, flight->arrival_fato}, now_s)) {
    leaves_s = kInfinity;
  } else if (now_s - sought_s < kSeeksEveryS) {
    return false;
  }
  sought_s = now_s;
  const auto options = OptionsOf(flight, ground_control && ground_control->Abilities().propose_routes);
  const bool has_place = psu->Waiting().reservations->Contains(flight_id);
  const PlannedFlight* best = nullptr;
  for (const PlannedFlight& way : options->available) {
    if (way.flight->arrival_fato == flight->arrival_fato || way.flight->departure_fato != flight->departure_fato ||
        PadClosed({way.flight->destination, way.flight->arrival_fato}, now_s)) {
      continue;
    }
    const double then_s = PreviewArrivalEntry(aircraft, way.flight, way.route, now_s, true)->departure_s;
    if (then_s >= leaves_s || !BuildWaitingRoute(aircraft, way.flight, way.route, now_s)) continue;
    psu->Waiting().Release(flight_id);  // this was a question only
    leaves_s = then_s;
    best = &way;
  }
  if (!best) {
    if (has_place) BuildWaitingRoute(aircraft, flight, route, now_s);
    return false;
  }
  const PlannedFlight chosen{std::make_shared<models::FlightRow>(*best->flight), best->route};
  assigned_plans->Set(flight_id, chosen);
  if (const auto* const booked = entry_forecasts->Find(flight_id)) {
    **booked = *PreviewArrivalEntry(aircraft, chosen.flight, chosen.route, now_s, true);
  }
  RecordDecision(now_s, chosen.flight, "allocate", "selected", "먼저 내릴 수 있는 착륙장으로 변경, 도착 순서 유지",
                 {{"previous_arrival_fato", flight->arrival_fato}, {"arrival_fato", chosen.flight->arrival_fato}});
  ForgetReadyDepartures();
  return true;
}

// Publishes a bay only with the departure it protects.
void ScenarioEngine::CommitWaitingRoute(const std::shared_ptr<BayReservation>& reservation, const FlightPtr& flight,
                                        const RoutePtr& route, double now_s) {
  if (reservation->planned_route) return;
  const Phase& descent = DescentOf(*route);
  reservation->state = BayState::kEnroute;
  reservation->planned_route = true;
  reservation->direct = descent.detail.psu_direct.value_or(false);
  Record(now_s, "holding_route_assigned", flight,
         {{"slot", reservation->slot},
          {"target", PlaceOf(reservation->target)},
          {"rejoin", PlaceOf(reservation->rejoin)},
          {"entry", PlaceOf(descent.detail.psu_original_entry ? *descent.detail.psu_original_entry : descent.points.at(0))}});
}

// The same for a flight that is already on its way.
bool ScenarioEngine::PrepareWaitingRoute(const AircraftPtr& aircraft, double now_s) {
  RequireFlight(*aircraft);
  RequireRoute(*aircraft);
  const std::optional<WaitingRoute> waiting = BuildWaitingRoute(aircraft, aircraft->flight, aircraft->route, now_s);
  if (!waiting) {
    auto told = std::make_shared<Instruction>();
    told->action = "departure_wait";
    told->reason = HoldingWaitReason();
    aircraft->instruction = std::move(told);
    return false;
  }
  aircraft->route = waiting->route;
  if (waiting->reservation) CommitWaitingRoute(waiting->reservation, aircraft->flight, aircraft->route, now_s);
  return true;
}

// Somewhere to wait for a pilot who flies the aircraft themselves.
//
// The same bay an automatic arrival is given, off the same approach entry, reserved the same way so nobody else is sent to it.
// It does not become part of a route: there is a person flying here, who has to be told where the place is. Such an aircraft is
// usually already over the deck when it asks, so there is no test for still being short of the descent.
std::shared_ptr<BayReservation> ScenarioEngine::ReserveManualBay(const AircraftPtr& aircraft, double now_s) {
  const FlightPtr flight = aircraft->flight;
  if (!flight || !aircraft->route) return nullptr;
  const std::string& owner = flight->flight_id;
  const Geodetic position = aircraft->Position();
  HoldingQueue& queue = psu->Waiting();
  const PilotPolicy rules = policy->pilot;
  const Separation apart = Apart(rules);
  if (queue.reservations->Contains(owner)) {
    const std::vector<TrafficObservation> seen = QueueObservations();
    const std::unique_ptr<BayCandidates> candidates = QueueCandidates(aircraft);
    const Geodetic anchor = QueueAnchor(aircraft);
    const HoldingQueue::Allowed available = [&](const Geodetic& point) {
      return HoldingLegClear(position, point) && FreeAmong(seen, owner, point, apart);
    };
    std::shared_ptr<BayReservation> updated =
        queue.Retarget(owner, flight->destination, *candidates, anchor, now_s, apart, available);
    if (updated && aircraft->clearance) {
      aircraft->clearance->holding_assignment = std::make_shared<const BayReservation>(*updated);
      if (aircraft->hold) {
        aircraft->hold->fix = updated->target;
        aircraft->hold->slot = updated->slot;
        aircraft->hold->rejoin = updated->rejoin;
      }
    }
    return updated;
  }
  if (!aircraft->route->descent_index || *aircraft->route->descent_index < 1) return nullptr;
  const Geodetic rejoin = QueueAnchor(aircraft);
  const std::unique_ptr<BayCandidates> candidates = QueueCandidates(aircraft);
  std::shared_ptr<BayReservation> reservation =
      queue.Reserve(owner, flight->destination, *candidates, rejoin, now_s, apart,
                    [&](const Geodetic& point) { return HoldingLegClear(position, point); });
  if (!reservation) return nullptr;
  reservation->manual = true;
  auto hold = std::make_shared<Hold>();
  hold->fix = reservation->target;
  hold->slot = reservation->slot;
  hold->entered_s = reservation->assigned_s;
  hold->psu_queue = true;
  hold->manual = true;
  hold->rejoin = reservation->rejoin;
  aircraft->hold = hold;
  auto& port = holds->SetDefault(flight->destination);
  if (!port) port = std::make_shared<PortHolds>();
  port->Set(aircraft->aircraft_id, std::move(hold));
  if (aircraft->clearance) aircraft->clearance->holding_assignment = std::make_shared<const BayReservation>(*reservation);
  Record(now_s, "holding_bay_assigned", flight,
         {{"slot", reservation->slot},
          {"target", PlaceOf(reservation->target)},
          {"rejoin", PlaceOf(reservation->rejoin)}});
  return reservation;
}

// ---- the way to a bay and back -----------------------------------------------------------------

bool ScenarioEngine::NearQueueEntry(const AircraftPtr& aircraft) {
  RequireRoute(*aircraft);
  const RoutePtr route = aircraft->route;
  if (!route->descent_index) return false;
  const auto descent = static_cast<std::int64_t>(*route->descent_index);
  if (aircraft->index >= descent) return true;
  // A short climb can place the departure pad inside the arrival lookahead. A bay target would pull the pilot off its vertical
  // waypoint, alternate with takeoff and never release the departure. Keep the checks of sequence and traffic, defer the bay
  // until cruise or descent.
  const FlightStage stage = route->phases.at(static_cast<std::size_t>(aircraft->index))->stage;
  if (stage == FlightStage::kGateOut || stage == FlightStage::kTakeoff || stage == FlightStage::kClimb) return false;
  Geodetic current = aircraft->Position();
  // Every waypoint on the way is at most the walked distance from here, so the last one alone can say no. A later phase skips
  // its first waypoint, including a lone point.
  const std::vector<Geodetic>& last = route->phases[static_cast<std::size_t>(descent - 1)]->points;
  if (last.size() >= (descent - 1 == aircraft->index ? 1u : 2u) &&
      GreatCircleDistance(current, last.back()) > kQueueEntryNearM + 1.) {
    return false;
  }
  double distance = 0.;
  for (std::int64_t index = aircraft->index; index < descent; ++index) {
    const std::vector<Geodetic>& points = route->phases[static_cast<std::size_t>(index)]->points;
    const auto count = static_cast<std::int64_t>(points.size());
    const std::int64_t first =
        index == aircraft->index ? std::min(aircraft->telemetry->segment_index.value_or(0) + 1, count - 1) : 1;
    for (std::int64_t at = std::max<std::int64_t>(first, 0); at < count; ++at) {
      const Geodetic& point = points[static_cast<std::size_t>(at)];
      distance += GreatCircleDistance(current, point);
      current = point;
      if (distance > kQueueEntryNearM) return false;
    }
  }
  return true;
}

std::vector<TrafficObservation> ScenarioEngine::QueueObservations() {
  std::vector<TrafficObservation> seen;
  for (const auto& [identifier, aircraft] : *fleet) {
    if (!aircraft->flight || !aircraft->IsAirborne()) continue;
    const contracts::Telemetry& observed = *aircraft->telemetry;
    seen.push_back({aircraft->flight->flight_id,
                    aircraft->Position(),
                    {observed.north_mps.value_or(0.), observed.east_mps.value_or(0.), aircraft->climb_mps}});
  }
  return seen;
}

bool ScenarioEngine::QueueTransferClear(const AircraftPtr& aircraft, const Geodetic& target,
                                        const std::optional<Geodetic>& origin) {
  return QueueTransferOverGround(aircraft, target, origin) &&
         psu->Waiting().TransferClear(aircraft->flight->flight_id, origin.value_or(aircraft->Position()), target,
                                      QueueObservations(), Apart(policy->pilot), policy->pilot.traffic_lookahead_s);
}

// The same without the traffic: buildings and ground.
bool ScenarioEngine::QueueTransferOverGround(const AircraftPtr& aircraft, const Geodetic& target,
                                             const std::optional<Geodetic>& origin) {
  RequireFlight(*aircraft);
  const PilotPolicy rules = policy->pilot;
  const Geodetic position = origin.value_or(aircraft->Position());
  if (!HoldingLegClear(position, target)) return false;
  const double unknown = elevation ? kInfinity : 0.;
  const double start_ground = GroundHeightAt(position.latitude_deg, position.longitude_deg, unknown);
  const double clearance = MinOf(rules.traffic_vertical_m, MaxOf(5., position.altitude_m - start_ground));
  double end_clearance = clearance;
  HoldingQueue& queue = psu->Waiting();
  const std::string& owner = aircraft->flight->flight_id;
  const RoutePtr route = aircraft->route;
  if (const auto* const bay = queue.reservations->Find(owner);
      bay && route && route->landing_index && IsSamePlace(target, (*bay)->rejoin) && IsSamePlace(target, LandingStart(*route))) {
    // A checked, authored landing entry can be below the separation height between aircraft. Keeping 45 m over ground here
    // deadlocks an entry at 30 m even with no traffic. Taper the terrain margin to this entry; arbitrary detours, terrain
    // coverage and traffic remain checked.
    const double ground = GroundHeightAt(target.latitude_deg, target.longitude_deg, unknown);
    end_clearance = MinOf(clearance, MaxOf(5., target.altitude_m - ground));
  }
  for (int i = 0; i < 13; ++i) {
    const auto at = [i](double from, double to) { return from + (to - from) * i / 12; };
    const double latitude = at(position.latitude_deg, target.latitude_deg);
    const double longitude = at(position.longitude_deg, target.longitude_deg);
    const double altitude = at(position.altitude_m, target.altitude_m);
    if (altitude < GroundHeightAt(latitude, longitude, unknown) + at(clearance, end_clearance) - 1e-6) return false;
  }
  return true;
}

bool ScenarioEngine::QueueReturnClear(const AircraftPtr& aircraft) {
  RequireFlight(*aircraft);
  RequireRoute(*aircraft);
  const auto* const found = psu->Waiting().reservations->Find(aircraft->flight->flight_id);
  if (!found) return true;
  const std::shared_ptr<BayReservation> r = *found;
  // It has to reach its entry first. Where it turns off to its bay right there, whether it may go straight down is asked in the
  // last seconds before.
  if (r->state == BayState::kEnroute && aircraft->index < static_cast<std::int64_t>(aircraft->route->descent_index.value()) &&
      (aircraft->external || !SharesDeckAir() || !TurnsOffSoon(*aircraft))) {
    return false;
  }
  // The native route already owns its bay and rejoin waypoints. Its unflown leg is future intent, not a present traffic
  // obstruction; repeated full-leg screening deadlocks parallel arrivals on a shared approach. Native traffic advisories still
  // use actual aircraft, and the final checks of pad and ground remain independent.
  if (r->planned_route && r->direct.value_or(false) && !r->final_gate.value_or(false)) return true;
  if (QueueTransferClear(aircraft, r->rejoin)) return true;
  const Geodetic level{r->rejoin.latitude_deg, r->rejoin.longitude_deg, aircraft->altitude};
  return GreatCircleDistance(aircraft->Position(), level) > 15 && QueueTransferClear(aircraft, level);
}

// Whether it is still on its route to the bay that lies on it. The last leg there counts as a return already.
bool ScenarioEngine::FliesToBay(const AircraftPtr& aircraft, const std::shared_ptr<BayReservation>& reservation) {
  return (reservation->state == BayState::kEnroute || reservation->state == BayState::kReturning) && reservation->planned_route &&
         !PlannedBayPassed(aircraft, reservation);
}

bool ScenarioEngine::PlannedBayPassed(const AircraftPtr& aircraft, const std::shared_ptr<BayReservation>& reservation) {
  RequireRoute(*aircraft);
  if (reservation->bay_passed) return true;
  const auto& guidance = aircraft->telemetry->guidance;
  bool passed = false;
  if (guidance && guidance->waypoint_index) {
    // The pilot has one native waypoint for every edge of an airborne phase. The bay is the first target in the prepared
    // descent.
    const Route& route = *aircraft->route;
    std::int64_t bay_index = DescentOf(route).detail.psu_bay_leg.value_or(0);
    for (std::size_t at = 0; at < *route.descent_index; ++at) {
      const Phase& phase = *route.phases[at];
      if (!IsGroundPhase(phase.stage)) bay_index += static_cast<std::int64_t>(phase.points.size()) - 1;
    }
    passed = *guidance->waypoint_index > bay_index;
  } else {
    // Only pilots that cannot tell their waypoint use a settled physical capture; flying past the bay at speed is no proof.
    const LocalOffset delta = Relative(aircraft->Position(), reservation->target);
    passed = Across(delta) < 8 && std::abs(delta[2]) < 3 && aircraft->speed_mps < 1 && std::abs(aircraft->climb_mps) < .5;
  }
  if (passed) reservation->bay_passed = true;
  return passed;
}

// The part of an arrival that has to be kept free for it: from the place where it leaves its bay.
RoutePtr ScenarioEngine::ArrivalAuthorityRoute(const RoutePtr& route) {
  if (!route->descent_index || !DescentOf(*route).detail.psu_rejoin) return route;
  const Phase& descent = DescentOf(*route);
  const Geodetic& rejoin = *descent.detail.psu_rejoin;
  const auto first = std::find_if(descent.points.begin(), descent.points.end(), [&](const Geodetic& point) {
    return std::abs(point.latitude_deg - rejoin.latitude_deg) < 1e-9 &&
           std::abs(point.longitude_deg - rejoin.longitude_deg) < 1e-9 && std::abs(point.altitude_m - rejoin.altitude_m) < 1e-9;
  });
  if (first == descent.points.end()) return route;
  PhaseList phases = route->phases;
  phases[*route->descent_index] =
      std::make_shared<const Phase>(descent.stage_name, descent.label, std::vector<Geodetic>(first, descent.points.end()),
                                    descent.duration_s, descent.speed_mps, descent.detail);
  return std::make_shared<const Route>(RouteKey::Of({route->key, "terminal-authority"}), std::move(phases), route->arrival,
                                       route->departure, route->flight_model);
}

// ---- the queue of a pad ------------------------------------------------------------------------

// Where the way out of the bays of this approach begins.
Geodetic ScenarioEngine::QueueAnchor(const AircraftPtr& aircraft, const RoutePtr& route) {
  if (!route) RequireRoute(*aircraft);
  const RoutePtr& asked = route ? route : aircraft->route;
  if (obstacles) {
    const Phase& descent = DescentOf(*asked);
    if (descent.detail.psu_rejoin) return *descent.detail.psu_rejoin;
    const std::vector<Geodetic> published = WithoutMerge(descent);
    return published.at(std::min(published.size() - 1, static_cast<std::size_t>(HoldingLegIndex(asked) + 1)));
  }
  if (policy->psu.assign_gate_after_touchdown) return LandingStart(*asked);
  if (aircraft->clearance && aircraft->clearance->approach_started_s &&
      UnimpededRemaining(aircraft) <= policy->psu.final_guard_s + 60) {
    Geodetic point = LandingStart(*asked);
    const double floor = GroundHeightAt(point.latitude_deg, point.longitude_deg, elevation ? kInfinity : 0.);
    point.altitude_m = MaxOf(point.altitude_m, floor + policy->pilot.traffic_vertical_m);
    return point;
  }
  const Phase& descent = DescentOf(*asked);
  return descent.detail.psu_rejoin ? *descent.detail.psu_rejoin : descent.points.at(0);
}

// Its place among those that are still to land on the same pad, by the time each of them needs.
std::int64_t ScenarioEngine::ArrivalQueueRank(const AircraftPtr& aircraft) {
  if (!aircraft->flight || !aircraft->clearance) return 1;
  const std::string vertiport = aircraft->clearance->vertiport;
  const std::string fato = aircraft->clearance->fato;
  std::vector<std::tuple<double, double, std::string, std::string>> rows;
  for (const auto& [identifier, other] : *fleet) {
    const Permit permit = other->clearance;
    if (!other->IsAirborne() || !other->flight || !permit || permit->released_s || permit->state == PermitState::kRefused ||
        permit->vertiport != vertiport || permit->fato != fato) {
      continue;
    }
    rows.emplace_back(UnimpededRemaining(other), permit->requested_s, permit->flight_id, other->aircraft_id);
  }
  std::sort(rows.begin(), rows.end());
  for (std::size_t at = 0; at < rows.size(); ++at) {
    if (std::get<3>(rows[at]) == aircraft->aircraft_id) return static_cast<std::int64_t>(at) + 1;
  }
  return 1;
}

std::int64_t ScenarioEngine::HoldingLegIndex(const RoutePtr& route) {
  const Phase& descent = DescentOf(*route);
  if (descent.detail.psu_bay_leg) return *descent.detail.psu_bay_leg;
  // From its lane an arrival goes to the pad or to its bay, whichever is free, and from the bay straight to the pad.
  if (!descent.detail.lane_merge.empty()) return std::ssize(WithoutMerge(descent)) - 2;
  return static_cast<std::int64_t>(HoldingSegment(WithoutMerge(descent), LandingStart(*route), policy->psu.hold_min_radius_m));
}

// Before it has a permit: how many with a bay at this pad are to land shortly before it.
std::int64_t ScenarioEngine::PlannedHoldingRank(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route) {
  if (aircraft->clearance) return ArrivalQueueRank(aircraft);
  if (!flight->touchdown_s) return 1;
  const double eta = *flight->touchdown_s;
  const std::string pad = flight->destination + "/" + ArrivalPadOf(*route, *flight) + "/";
  const double horizon = policy->psu.approach_headway_s * policy->psu.approach_capacity;
  std::int64_t ahead = 0;
  for (const auto& [owner, claim] : *psu->Waiting().reservations) {
    const auto* const other = flights->Find(owner);
    if (!other || !(*other)->touchdown_s || claim->port != flight->destination || !claim->slot.starts_with(pad)) continue;
    const double other_eta = *(*other)->touchdown_s;
    const double gap = eta - other_eta;
    if (0 <= gap && gap <= horizon && std::tie(other_eta, owner) < std::tie(eta, flight->flight_id)) ++ahead;
  }
  return 1 + ahead;
}

// ---- which places there are --------------------------------------------------------------------

double ScenarioEngine::HoldingFloorAt(double latitude_deg, double longitude_deg, double radius_m,
                                      double open_ground_margin_m) const {
  if (!obstacles || !route_clearance) throw std::logic_error("no buildings to ask for the height of a bay");
  const std::optional<double> roof = obstacles->TopAgl(latitude_deg, longitude_deg, radius_m);
  if (!roof || !std::isfinite(*roof)) return kInfinity;
  const contracts::TerrainPeak ground = route_clearance->GroundPeak(latitude_deg, longitude_deg, radius_m, kInfinity);
  if (ground.missing) return kInfinity;
  return ground.height_m + (*roof > 0 ? *roof + kRoofMarginM + kTrackingMarginM : open_ground_margin_m);
}

std::string ScenarioEngine::HoldingWaitReason() const {
  return obstacles ? "PSU 지형, 건물과 교통 이격을 확인한 접근 대기점 확보 대기 (GATE 유지)"
                   : "PSU 접근 대기점 여유 확보 대기 (GATE 유지)";
}

bool ScenarioEngine::HoldingLegClear(const Geodetic& start, const Geodetic& target) const {
  if (!obstacles) return true;
  const HoldingFloor floor = [this](double latitude_deg, double longitude_deg, double radius_m, std::optional<double> margin) {
    return HoldingFloorAt(latitude_deg, longitude_deg, radius_m, margin.value_or(5.));
  };
  return target.altitude_m + 1.e-6 >= RequiredBayHeight(start, target, floor, route_clearance->SideM());
}

Geodetic ScenarioEngine::HoldingEndpoint(const models::RouteNode& node, double fallback) const {
  double altitude_m = fallback;
  if (node.altitude_given) {
    altitude_m = node.altitude_m;
    if (node.above_ground) altitude_m += GroundHeightAt(node.latitude_deg, node.longitude_deg, 0.);
  }
  return {node.latitude_deg, node.longitude_deg, altitude_m};
}

std::vector<BayCandidate> ScenarioEngine::HoldingPlaces(const Geodetic& anchor, std::int64_t rank, double horizontal_m) const {
  return FatoPositions(anchor, rank, horizontal_m);
}

// The bays of one arrival that keep out of the way of departures. Nothing is worked out before the first one is asked for:
// whoever has a bay and keeps it asks for none, and to look for the places moves the progress of the aircraft flown by hand.
class ScenarioEngine::QueueBays final : public BayCandidates {
 public:
  QueueBays(ScenarioEngine& engine, AircraftPtr aircraft, FlightPtr flight, RoutePtr route)
      : engine_(engine), aircraft_(std::move(aircraft)), flight_(std::move(flight)), route_(std::move(route)) {}

  [[nodiscard]] std::optional<BayCandidate> Next() override {
    if (!places_) Begin();
    const PilotPolicy& rules = engine_.policy->pilot;
    while (places_ && (next_ < places_->size() || AddOverLane())) {
      const BayCandidate& place = (*places_)[next_++];
      const Geodetic& point = place.point;
      const double clearance = to_landing_ ? 5. : rules.traffic_vertical_m;
      const double unknown = engine_.elevation ? kInfinity : 0.;
      if (point.altitude_m < engine_.GroundHeightAt(point.latitude_deg, point.longitude_deg, unknown) + clearance) continue;
      if (!Blocked(point, rules, place.ring)) {
        return BayCandidate{.slot = name_ + place.slot, .point = point, .rejoin = place.rejoin};
      }
    }
    return std::nullopt;
  }

 private:
  [[nodiscard]] bool Blocked(const Geodetic& point, const PilotPolicy& rules, int ring) const {
    Separation apart = Apart(rules);
    // The lanes lie beside the centreline. Without a survey the only places are those right beside the pad.
    if (surveyed_ && engine_.SharesDeckAir()) apart.horizontal_m += models::kRightOffsetM;
    if (surveyed_) return SurveyedCorridorBlocked(point, ring > 2 ? EdgesOf(corridors_->All()) : edges_, apart.horizontal_m);
    return std::any_of(protected_.begin(), protected_.end(), [&](const CorridorIndex::Corridor* corridor) {
      return HoldingCorridorBlocked(point, engine_.HoldingEndpoint(corridor->from, anchor_.altitude_m),
                                    engine_.HoldingEndpoint(corridor->to, anchor_.altitude_m), apart, corridor->width_m);
    });
  }

  void Begin() {
    const models::FlightRow& flight = flight_ ? *flight_ : *aircraft_->flight;
    if (!route_) route_ = aircraft_->route;
    const Route& route = *route_;
    places_.emplace();
    anchor_ = engine_.QueueAnchor(aircraft_, route_);
    surveyed_ = engine_.obstacles != nullptr;
    const std::string& port = flight.destination;
    fato_ = aircraft_->clearance && !aircraft_->clearance->fato.empty() ? aircraft_->clearance->fato : ArrivalPadOf(route, flight);
    name_ = port + "/" + fato_ + "/";
    if (surveyed_) {
      rank_ = engine_.PlannedHoldingRank(aircraft_, flight_ ? flight_ : aircraft_->flight, route_);
      places_ = SurveyedBackTo(anchor_);
    } else if (!engine_.policy->psu.assign_gate_after_touchdown) {
      places_ = Positions(anchor_, InboundOf(route), Apart(engine_.policy->pilot));
    } else {
      const std::int64_t rank = engine_.ArrivalQueueRank(aircraft_);
      places_ = engine_.HoldingPlaces(anchor_, rank, engine_.policy->pilot.traffic_horizontal_m);
    }

    // Protect the published first legs of the departures. Bays may sit near their landing pad, but never on the side used by a
    // corridor of the take-offs.
    corridors_ = engine_.ProtectableCorridors();
    std::vector<std::string> pads;
    const LayoutPtr layout = engine_.Layout(port);
    for (const models::LayoutFato& pad : layout->fatos) {
      if (surveyed_ || pad.Serves(models::PadUse::kTakeoff)) pads.push_back("fato:" + port + ":" + pad.id);
    }
    to_landing_ = engine_.policy->psu.assign_gate_after_touchdown;
    protected_ = to_landing_ ? corridors_->Touching(pads) : corridors_->All();
    if (surveyed_) edges_ = EdgesOf(protected_);
  }

  // The surveyed places from which the approach goes on at `rejoin`.
  [[nodiscard]] std::vector<BayCandidate> SurveyedBackTo(const Geodetic& rejoin) {
    const Phase& descent = DescentOf(*route_);
    const Geodetic entry = descent.detail.psu_original_entry
                               ? *descent.detail.psu_original_entry
                               : descent.points.at(static_cast<std::size_t>(engine_.HoldingLegIndex(route_)));
    const double inner_m = engine_.policy->psu.hold_min_radius_m;
    const HoldingArea area{LandingStart(*route_),
                           entry,
                           rejoin,
                           inner_m,
                           MaxOf(inner_m, engine_.policy->psu.hold_radius_m),
                           engine_.route_clearance->SideM(),
                           engine_.SharesDeckAir() ? engine_.policy->psu.hold_radius_m + kFartherOutM : 0.0};
    const HoldingFloor floor = [this](double latitude_deg, double longitude_deg, double radius_m, std::optional<double> margin) {
      return engine_.HoldingFloorAt(latitude_deg, longitude_deg, radius_m, margin.value_or(5.));
    };
    const std::string& port = (flight_ ? *flight_ : *aircraft_->flight).destination;
    return engine_.psu->Waiting().SurveyedCandidates(port, fato_, area, rank_, floor);
  }

  // Roofs can stand between a place and the pad that do not stand below the approach. From there an arrival goes back over the
  // last stretch of its lane. These places come after all from which it flies straight. False when there are none.
  [[nodiscard]] bool AddOverLane() {
    if (!surveyed_ || std::exchange(over_lane_, true)) return false;
    const std::vector<Geodetic>& lane_end = DescentOf(*route_).detail.lane_merge;
    if (lane_end.empty() || GreatCircleDistance(anchor_, lane_end.front()) <= kSamePlaceM) return false;
    for (BayCandidate& place : SurveyedBackTo(lane_end.front())) {
      if (std::ranges::find(*places_, place.slot, &BayCandidate::slot) != places_->end()) continue;
      place.rejoin = lane_end.front();
      places_->push_back(std::move(place));
    }
    return next_ < places_->size();
  }

  [[nodiscard]] static std::vector<CorridorEdge> EdgesOf(const std::vector<const CorridorIndex::Corridor*>& corridors) {
    std::vector<CorridorEdge> edges;
    edges.reserve(corridors.size());
    for (const CorridorIndex::Corridor* const corridor : corridors) {
      edges.push_back({{corridor->from.latitude_deg, corridor->from.longitude_deg, 0.},
                       {corridor->to.latitude_deg, corridor->to.longitude_deg, 0.},
                       corridor->width_m});
    }
    return edges;
  }

  // Where the approach comes from: the last place before the entry.
  [[nodiscard]] Geodetic InboundOf(const Route& route) const {
    if (const auto& known = DescentOf(route).detail.psu_inbound) return *known;
    for (std::size_t phase = *route.descent_index; phase-- > 0;) {
      const std::vector<Geodetic>& points = route.phases[phase]->points;
      for (auto point = points.rbegin(); point != points.rend(); ++point) {
        if (GreatCircleDistance(*point, anchor_) > 5) return *point;
      }
    }
    return route.phases.at(route.landing_index.value())->points.back();
  }

  ScenarioEngine& engine_;
  AircraftPtr aircraft_;
  FlightPtr flight_;  // null: that of the aircraft
  RoutePtr route_;
  std::string fato_;
  std::string name_;  // "VP001/F2/"
  std::int64_t rank_{1};
  Geodetic anchor_;
  bool surveyed_{};
  bool over_lane_{};  // those that go back over the lane have been added
  bool to_landing_{};
  std::optional<std::vector<BayCandidate>> places_;  // nothing before the first question
  std::size_t next_{0};
  std::shared_ptr<const CorridorIndex> corridors_;  // keeps what the next two point at
  std::vector<const CorridorIndex::Corridor*> protected_;
  std::vector<CorridorEdge> edges_;
};

std::unique_ptr<BayCandidates> ScenarioEngine::QueueCandidates(const AircraftPtr& aircraft, const FlightPtr& flight,
                                                               const RoutePtr& route) {
  return std::make_unique<QueueBays>(*this, aircraft, flight, route);
}

std::shared_ptr<const ScenarioEngine::CorridorIndex> ScenarioEngine::ProtectableCorridors() {
  if (!corridor_index_ || corridor_index_->network != network) corridor_index_ = std::make_shared<const CorridorIndex>(network);
  return corridor_index_;
}

// Who is in the way, for the operator. It decides nothing.
std::string ScenarioEngine::TerminalWaitReason(const std::vector<TerminalBlocker>& blockers) const {
  std::string reasons;
  for (const TerminalBlocker& blocker : blockers) {
    const TerminalMovement& owner = blocker.owner;
    const auto* const flight = flights->Find(owner.flight_id);
    std::string identity = flight ? (*flight)->aircraft_id : std::string();
    if (identity.empty()) identity = owner.flight_id.empty() ? "식별 정보 없음" : owner.flight_id;
    std::string place = owner.vertiport;
    if (owner.fato && !owner.fato->empty()) place += (place.empty() ? "" : " ") + *owner.fato;
    if (!reasons.empty()) reasons += ", ";
    reasons += identity + (place.empty() ? "" : " (" + place + ")") +
               (owner.operation == TerminalOperation::kDeparture ? " 이륙 경로" : " 착륙 경로");
  }
  return reasons.empty() ? "접근 경로 분리 대기" : reasons + "와 접근 경로 분리 대기";
}

}  // namespace aerodt::engine::simulation

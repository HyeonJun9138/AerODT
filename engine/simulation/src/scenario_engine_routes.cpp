// The heights of the decks, the places of the stands, and the ways that flights take between them.
#include "aerodt/engine/simulation/scenario_engine.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <unordered_set>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::records::IsOneOf;
using foundation::records::Problem;
using foundation::records::ProblemKind;

namespace {

constexpr double kUnknownHeight = std::numeric_limits<double>::quiet_NaN();
constexpr double kTaxiRadiusM = 7.0;  // the largest aircraft that will ask
constexpr int kTaxiAlternatives = 2;
constexpr std::int64_t kSeatsOfAirTaxi = 2;

// The ground as the engine knows it, also when a test tells it.
[[nodiscard]] GroundHeight GroundOf(const ScenarioEngine& engine) {
  return [&engine](double latitude_deg, double longitude_deg) -> std::optional<double> {
    const double height = engine.GroundHeightAt(latitude_deg, longitude_deg, kUnknownHeight);
    return std::isnan(height) ? std::nullopt : std::optional(height);
  };
}

// The names of a way as they stand in the key of a route and in the table of the ways that the plan names.
[[nodiscard]] RouteKey KeyOf(const models::FlightRow::Names& names) {
  return names ? RouteKey::Of({names->begin(), names->end()}) : RouteKey::Of({});
}

[[nodiscard]] std::string AssetOf(const models::FlightRow& flight) {
  return flight.asset_id.empty() ? std::string(models::SeatClassFor(flight.seats).asset_id) : flight.asset_id;
}

[[nodiscard]] std::int64_t CabinOf(const models::FlightRow& flight) {
  return std::min<std::int64_t>(flight.seats != 0 ? flight.seats : 1, models::kMaximumSeats);
}

[[nodiscard]] std::optional<std::string> IfNamed(const std::string& name) {
  return name.empty() ? std::nullopt : std::optional(name);
}

[[nodiscard]] std::shared_ptr<const RouteEnd> EndOf(const models::PlanEnd& end, bool arrival) {
  auto made = std::make_shared<RouteEnd>();
  made->fato = end.fato;
  made->gate = end.gate;
  made->others = end.ToRecord(arrival).AsRecord();
  made->others.Erase("fato");
  made->others.Erase("gate");
  return made;
}

[[nodiscard]] std::shared_ptr<const PassengerWalk> WalkOf(const std::shared_ptr<const models::BoardingSchedule>& schedule) {
  if (!schedule) return nullptr;
  return std::make_shared<const PassengerWalk>(PassengerWalk{schedule->duration_s, schedule->ToRecord()});
}

// Where the aircraft points when it reaches its pad.
[[nodiscard]] std::optional<double> HeadingAfterTaxi(const Route& route, const Aircraft& aircraft) {
  for (const PhasePtr& phase : route.phases) {
    if (phase->stage_name == "gate_out") return phase->AtFraction(1.0).heading_deg;
  }
  return aircraft.heading;
}

// A test that counts the builds stands between RouteOf and BuildRoute, and what passes it has only its kind and its text left.
[[nodiscard]] bool IsUnconnected(const Problem& problem) {
  static const std::string kText = models::UnconnectedAirRoute().what();
  return problem.Kind() == ProblemKind::kValue && kText == problem.what();
}

}  // namespace

// ---- heights and places ------------------------------------------------------------------------

double ScenarioEngine::GroundHeightAt(double latitude_deg, double longitude_deg, double fallback) const {
  return SampleHeight(elevation.get(), latitude_deg, longitude_deg).value_or(fallback);
}

double ScenarioEngine::ResolvedHeight(double altitude_m, const models::HeightDatum& datum, double latitude_deg,
                                      double longitude_deg, double unknown_ground_m) {
  const auto deck_at = [this](const std::string& vertiport) { return DeckHeightOf(vertiport); };
  return ResolveHeight(altitude_m, datum, latitude_deg, longitude_deg, unknown_ground_m, deck_at, GroundOf(*this));
}

double ScenarioEngine::DeckHeightOf(const std::string& vertiport) {
  if (const double* const known = deck_heights->Find(vertiport)) return *known;
  const double height = DeckHeight(*Layout(vertiport), GroundOf(*this));
  deck_heights->Set(vertiport, height);
  return height;
}

// The middle of the stand; an aircraft there looks along the taxiway that it will leave by.
StandPlace ScenarioEngine::StandPlaceOf(const std::string& vertiport, const std::string& stand) {
  const LayoutPtr layout = Layout(vertiport);
  const models::BoardingDeck::Stand* const gate = layout->boarding.stands ? layout->boarding.StandOf(stand) : nullptr;
  if (!gate) throw Problem(ProblemKind::kValue, vertiport + ": Gate " + stand + "가 실제 레이아웃에 없습니다");
  const models::LayoutFrame& frame = *layout->boarding.frame;
  StandPlace place{models::LocalToGlobal(frame, gate->center->east_m, gate->center->north_m), frame.heading_deg};
  if (const models::LayoutFato* const fato = layout->FatoFor(models::PadUse::kTakeoff)) {
    const auto taxi = layout->taxiways.Between(stand, fato->id);
    if (taxi && taxi->points.size() > 1) {
      const Geodetic &from = taxi->points[0], &to = taxi->points[1];
      place.heading_deg =
          foundation::geodesy::InitialBearing(from.latitude_deg, from.longitude_deg, to.latitude_deg, to.longitude_deg);
    }
  }
  place.position.altitude_m = DeckHeightOf(vertiport);
  return place;
}

// Which way the corridors leave and enter each deck. Nobody may wait in one. The links have a direction, so one that leaves a
// pad is the bearing of a departure and one that comes to it that of an arrival: both are kept and both are avoided.
Corridors ScenarioEngine::CorridorBearings() const {
  std::unordered_map<std::string_view, Geodetic> places;
  std::unordered_map<std::string_view, std::string_view> ports;  // of the pads
  for (const models::RouteNode& node : network->Nodes()) places[node.id] = {node.latitude_deg, node.longitude_deg};
  for (const models::FatoEndpoint& pad : network->Pads()) {
    places[pad.id] = {pad.latitude_deg, pad.longitude_deg};
    ports[pad.id] = pad.vertiport;
  }
  Corridors bearings;
  for (const models::RouteLink& link : network->Links()) {
    if (!link.from || !link.to) continue;
    const auto start = places.find(*link.from), end = places.find(*link.to);
    if (start == places.end() || end == places.end()) continue;
    for (const auto& [at, other] : {std::pair(start, end), std::pair(end, start)}) {
      const auto port = ports.find(at->first);
      if (port == ports.end() || port->second.empty()) continue;
      const Geodetic &here = at->second, &there = other->second;
      const double bearing_deg =
          foundation::geodesy::InitialBearing(here.latitude_deg, here.longitude_deg, there.latitude_deg, there.longitude_deg);
      bearings[std::string(port->second)].insert(foundation::numeric::RoundToInteger(bearing_deg));
    }
  }
  return bearings;
}

contracts::TaxiGraph ScenarioEngine::TaxiGraphOf(const std::string& vertiport) const {
  const auto known = taxi_graphs.find(vertiport);
  return known != taxi_graphs.end() ? *known->second : contracts::TaxiGraph();
}

void ScenarioEngine::ConfigureGroundRoutes() {
  if (!ground_control || !ground_control->Abilities().configure_vertiport) return;
  for (const std::string& port : vertiports->Keys()) ConfigureDeck(port);
}

void ScenarioEngine::ConfigureDeck(const std::string& vertiport) {
  ground_control->ConfigureVertiport(vertiport, TaxiGraphOf(vertiport), kTaxiRadiusM, kTaxiAlternatives);
}

// ---- routes ------------------------------------------------------------------------------------

std::shared_ptr<const AircraftType> ScenarioEngine::TypeOf(const std::string& asset_id) {
  std::shared_ptr<const AircraftType>& type = types[asset_id];
  if (!type) type = aircraft_types(asset_id);
  return type;
}

// Built by the first flight that flies it and then shared.
RoutePtr ScenarioEngine::RouteOf(const FlightPtr& flight) {
  const models::FlightRow& row = *flight;
  const std::string asset = AssetOf(row);
  const auto& ground = row.departure_ground_route;
  // How many people board is part of the way: the aircraft stays on its stand until the last of them is aboard.
  const std::int64_t aboard = std::min(row.passengers, CabinOf(row));
  RouteKey::Parts parts{TypeOf(asset)->package,
                        row.origin,
                        row.destination,
                        row.departure_stand,
                        row.arrival_stand,
                        row.seat_class,
                        KeyOf(row.route_path),
                        row.departure_fato,
                        row.arrival_fato,
                        asset,
                        ground && ground->route_id ? RouteKey(*ground->route_id) : RouteKey(),
                        aboard};
  if (SharesDeckAir()) parts.push_back("lane-to-deck");
  const RouteKey key = RouteKey::Of(std::move(parts));
  const auto known = routes.find(key);
  RoutePtr route;
  if (known != routes.end()) {
    route = known->second;
  } else {
    try {
      route = BuildRoute(flight, key);
    } catch (const Problem& problem) {
      // The network stays what it is while this engine lives, so this one kind of failure is remembered. What the ground
      // control proposes and what the PSU permits is asked anew every time.
      if (!IsUnconnected(problem)) throw;
    }
    routes[key] = route;
    route_order.push_back(key);
    while (route_order.size() > kRoutesKept) {
      routes.erase(route_order.front());
      route_order.erase(route_order.begin());
    }
  }
  if (!route) throw models::UnconnectedAirRoute();
  return route;
}

RoutePtr ScenarioEngine::BuildRoute(const FlightPtr& flight, const RouteKey& key) {
  const models::FlightRow& row = *flight;
  if (row.route_error && !row.route_error->empty()) throw Problem(ProblemKind::kValue, *row.route_error);
  models::PlanRequest request;
  request.from_vertiport = row.origin;
  request.to_vertiport = row.destination;
  request.from_gate = IfNamed(row.departure_stand);
  request.to_gate = IfNamed(row.arrival_stand);
  request.from_fato = IfNamed(row.departure_fato);
  request.to_fato = IfNamed(row.arrival_fato);
  // The cabin the schedule gave this flight and the people it put in it, so that the walk on and off is the flight's own.
  request.seat_capacity = static_cast<int>(CabinOf(row));
  request.passengers = static_cast<int>(std::min(row.passengers, CabinOf(row)));

  const auto* const named = supplied_routes->Find(KeyOf(row.route_path));
  const std::shared_ptr<const models::ResolvedAirPath> supplied = named ? *named : nullptr;
  if (row.route_path && !supplied) throw Problem(ProblemKind::kValue, "지정된 route_path를 해석하지 못했습니다");
  // An old plan may name no way. Its flights take the shortest one of the network, but never a line of their own when the
  // network does not join their pads.
  const auto type = TypeOf(AssetOf(row));
  const models::PlannedAircraft air_taxi = models::PlannedAircraft::AirTaxi(*energy->ForSeats(kSeatsOfAirTaxi));
  const auto* const from = vertiports->Find(row.origin);
  const auto* const to = vertiports->Find(row.destination);
  const models::FlightPlan plan = models::BuildPlan(request, {.departure = from ? from->get() : nullptr,
                                                              .arrival = to ? to->get() : nullptr,
                                                              .network = *network,
                                                              .air_taxi = air_taxi,
                                                              .aircraft = type->choice,
                                                              .door = type->door,
                                                              .profile = profile.value_or(models::OperatingProfile()),
                                                              .supplied = supplied.get(),
                                                              .departure_taxi = row.departure_ground_route.get()});

  const double decks_m = (DeckHeightOf(row.origin) + DeckHeightOf(row.destination)) / 2.0;
  const auto altitude_of = [&](const models::PlanPoint& point) {
    return ResolvedHeight(point.altitude_m, point.datum, point.latitude_deg, point.longitude_deg, decks_m);
  };
  const auto deck_at = [this](const std::string& vertiport) { return DeckHeightOf(vertiport); };
  const auto middle_of = [this](const std::string& vertiport) {
    return models::LocalToGlobal(*Layout(vertiport)->boarding.frame, 0.0, 0.0);
  };
  const std::optional<models::DeckPair> decks =
      SharesDeckAir() ? std::optional(models::DeckPair{middle_of(row.origin), middle_of(row.destination)}) : std::nullopt;
  PhaseList phases =
      ProjectedPhases(plan, supplied.get(), altitude_of, deck_at, route_clearance ? &*route_clearance : nullptr, decks);
  const auto route = std::make_shared<Route>(key, std::move(phases), EndOf(plan.arrival, true), EndOf(plan.departure, false),
                                             plan.choice.flight_model.At("id").AsText());
  route->boarding = WalkOf(plan.boarding);
  route->alighting = WalkOf(plan.alighting);
  return route;
}

// The flying times that the first departures of the day will ask for. Nothing is flown for them and the clock stands still.
// An estimate that fails is no failure of the flight: whoever admits it then uses a careful time of its own.
void ScenarioEngine::WarmEntryEstimates(const Progress& progress) {
  if (!pilots || !pilots->Abilities().entry_estimates) return;
  const auto tell = [&](std::string_view stage, std::size_t done, std::size_t total) {
    if (progress) progress(stage, static_cast<std::int64_t>(done), static_cast<std::int64_t>(total));
  };
  const auto survives = [](const std::exception& problem) {
    return IsOneOf(problem, {ProblemKind::kRuntime, ProblemKind::kValue, ProblemKind::kSystem});
  };
  std::vector<AircraftPtr> candidates;
  for (const auto& [id, aircraft] : *fleet) {
    if (!aircraft->flights->empty() && flights->Contains(aircraft->flights->front())) candidates.push_back(aircraft);
  }
  const auto first_flight = [&](const Aircraft& aircraft) {
    const auto flight = std::make_shared<models::FlightRow>(*flights->At(aircraft.flights->front()));
    flight->departure_stand = aircraft.stand;
    return flight;
  };

  if (!pilots->Abilities().warm_up_batch) {
    tell("forecast", 0, candidates.size());
    for (std::size_t at = 0; at < candidates.size(); ++at) {
      const Aircraft& aircraft = *candidates[at];
      try {
        const RoutePtr route = RouteOf(first_flight(aircraft));
        if (route->descent_index) pilots->EstimateToEntry({route, HeadingAfterTaxi(*route, aircraft)});
      } catch (const std::exception& problem) {
        if (!survives(problem)) {
          tell("forecast", at + 1, candidates.size());
          throw;
        }
      }
      tell("forecast", at + 1, candidates.size());
    }
    return;
  }

  // For every pair of pads that the first departure may choose. The pilots work with the geometry alone, and what they have not
  // been asked here is quick to find out later.
  std::vector<contracts::EntryRequest> requests;
  std::unordered_set<const Route*> asked;
  for (std::size_t at = 0; at < candidates.size(); ++at) {
    const Aircraft& aircraft = *candidates[at];
    tell("initialize", at, candidates.size());
    const FlightPtr flight = first_flight(aircraft);
    std::vector<RoutePtr> ways;
    try {
      const auto options = OptionsOf(flight, false);
      for (const PlannedFlight& option : options->available) ways.push_back(option.route);
    } catch (const std::exception& problem) {
      if (!survives(problem) && !IsOneOf(problem, {ProblemKind::kMissingKey})) throw;
      ways.clear();
    }
    if (ways.empty()) {
      try {
        ways.push_back(RouteOf(flight));
      } catch (const std::exception& problem) {
        if (!survives(problem)) throw;
        continue;
      }
    }
    for (const RoutePtr& route : ways) {
      if (!route->descent_index || !asked.insert(route.get()).second) continue;
      requests.push_back({route, HeadingAfterTaxi(*route, aircraft)});
    }
  }
  tell("initialize", candidates.size(), candidates.size());
  contracts::PilotSeat::Progress estimated;  // counts routes, not aircraft
  if (progress) estimated = [&](int done, int total) { progress("forecast", done, total); };
  pilots->EstimateMany(requests, estimated);
  if (requests.empty()) tell("forecast", candidates.size(), candidates.size());
}

}  // namespace aerodt::engine::simulation

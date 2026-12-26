#include "aerodt/engine/simulation/fato_assignment.hpp"

#include <algorithm>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/scheduled_route.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::records::IsOneOf;
using foundation::records::ProblemKind;
using models::PadUse;

// The planned pad first, then the others by name.
[[nodiscard]] std::vector<std::string> PadsFor(const ScenarioEngine& engine, const std::string& port, PadUse use,
                                               const std::string& planned) {
  std::vector<std::string> pads;
  const LayoutPtr layout = engine.Layout(port);
  for (const models::LayoutFato& pad : layout->fatos) {
    if (pad.Serves(use)) pads.push_back(pad.id);
  }
  std::ranges::stable_sort(pads, [&planned](const std::string& a, const std::string& b) {
    return std::forward_as_tuple(a != planned, a) < std::forward_as_tuple(b != planned, b);
  });
  return pads;
}

[[nodiscard]] RouteKey KeyOf(const std::vector<std::string>& names) { return RouteKey::Of({names.begin(), names.end()}); }

// Leads the way that the plan names to the pads of `candidate`. What was worked out for a way once is kept in the engine.
void JoinPads(ScenarioEngine& engine, const models::FlightRow& planned, const models::ResolvedAirPath* supplied,
              models::FlightRow& candidate) {
  if (!supplied) throw std::invalid_argument("기존 지정 항로를 해석할 수 없습니다");
  const std::string first = "fato:" + planned.origin + ":" + candidate.departure_fato;
  const std::string last = "fato:" + planned.destination + ":" + candidate.arrival_fato;
  const auto& places = supplied->waypoints;
  const std::string& after_first = places.size() == 2 ? last : places.at(1).id;
  const std::string& before_last = places.size() == 2 ? first : places.at(places.size() - 2).id;
  std::vector<std::string> path = *planned.route_path;
  if (candidate.departure_fato != planned.departure_fato) {
    if (!engine.network->LinkBetween(first, after_first)) throw std::invalid_argument("대체 출발 FATO의 연결 항로가 없습니다");
    path.front() = first;
  }
  if (candidate.arrival_fato != planned.arrival_fato) {
    if (!engine.network->LinkBetween(before_last, last)) throw std::invalid_argument("대체 도착 FATO의 연결 항로가 없습니다");
    path.back() = last;
  }
  if (path == *planned.route_path) return;
  const RouteKey key = KeyOf(path);
  if (!engine.supplied_routes->Contains(key)) {
    engine.supplied_routes->Set(key, std::make_shared<const models::ResolvedAirPath>(models::ResolveRoute(
                                         *engine.network, path, first, last, engine.provisional_names)));
  }
  candidate.route_path = std::make_shared<const std::vector<std::string>>(std::move(path));
}

}  // namespace

DepartureOptions DepartureOptionsOf(ScenarioEngine& engine, const FlightPtr& flight) {
  std::shared_ptr<const models::ResolvedAirPath> supplied;
  if (flight->route_path) {
    if (const auto* const known = engine.supplied_routes->Find(KeyOf(*flight->route_path))) supplied = *known;
  }
  std::vector<std::string> departures{flight->departure_fato}, arrivals{flight->arrival_fato};
  if (engine.policy->psu.allocate_fatos) {
    departures = PadsFor(engine, flight->origin, PadUse::kTakeoff, flight->departure_fato);
    arrivals = PadsFor(engine, flight->destination, PadUse::kLanding, flight->arrival_fato);
  }
  const bool needs_taxi_way = engine.ground_control && engine.ground_control->Abilities().propose_routes;
  const auto* const known_aircraft = engine.fleet->Find(flight->aircraft_id);
  const AircraftPtr aircraft = known_aircraft ? *known_aircraft : nullptr;

  DepartureOptions options;
  std::map<std::string, TaxiRoutes> taxi_ways;  // to each pad, the same for every arrival pad; the next call looks anew
  for (const std::string& departure : departures) {
    for (const std::string& arrival : arrivals) {
      const auto reject = [&](std::string reason) { options.rejected.push_back({departure, arrival, std::move(reason)}); };
      auto candidate = std::make_shared<models::FlightRow>(*flight);
      candidate->departure_fato = departure;
      candidate->arrival_fato = arrival;
      try {
        if (flight->route_path) JoinPads(engine, *flight, supplied.get(), *candidate);
        auto ways = taxi_ways.find(departure);
        if (ways == taxi_ways.end()) ways = taxi_ways.emplace(departure, engine.DepartureGroundProposals(candidate)).first;
        if (needs_taxi_way && ways->second.empty()) {
          throw std::invalid_argument("선택한 주기장에서 FATO로 연결되는 지상 경로가 없습니다");
        }
        const TaxiRoutes none{nullptr};
        for (const auto& way : ways->second.empty() ? none : ways->second) {
          FlightPtr routed = candidate;
          if (way) {
            routed = std::make_shared<models::FlightRow>(*candidate);
            routed->departure_ground_route = way;
          }
          const RoutePtr route = engine.RouteOf(routed);
          // A pad can be joined and still have no place to wait before it. Said while the aircraft stands: later its pad is fixed.
          if (engine.pilots && aircraft && route->descent_index && !engine.QueueCandidates(aircraft, routed, route)->Next()) {
            reject("도착 FATO의 안전한 접근 대기점이 없습니다");
            continue;
          }
          options.available.push_back({routed, route});
        }
      } catch (const std::exception& problem) {
        if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
        reject(problem.what());
      }
    }
  }
  if (options.available.empty()) {
    throw std::invalid_argument(options.rejected.empty() ? "사용 가능한 FATO가 없습니다" : options.rejected.front().reason);
  }
  return options;
}

}  // namespace aerodt::engine::simulation

// The departures that have waited long at their gates. The longest way to a pad crosses most of the others: whoever has a shorter
// one would find a gap again and again, and the one with the longest never. So whoever has waited longest for its taxi way or for
// its pad is the next to have it.
#include <algorithm>
#include <limits>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/holding_queue.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {
namespace {

constexpr double kLongWaitS = 180.0;

[[nodiscard]] double ReadySince(const Aircraft& aircraft, const models::FlightRow& flight) {
  return std::max(flight.off_block_s, aircraft.ready_s);
}

[[nodiscard]] const std::string* TaxiWayOf(const models::FlightRow& flight) {
  const auto& way = flight.departure_ground_route;
  return way && way->route_id ? &*way->route_id : nullptr;
}

[[nodiscard]] std::vector<models::PlanePoint> OnThePlane(const Route& route, const Geodetic& origin) {
  std::vector<models::PlanePoint> points;
  const Phase& taxi = *route.phases.at(0);
  if (taxi.stage_name != "gate_out") return points;
  points.reserve(taxi.points.size());
  for (const Geodetic& point : taxi.points) {
    const LocalOffset at = Relative(origin, point);
    points.push_back({at[0], at[1]});
  }
  return points;
}

}  // namespace

// It waits for its taxi way, or for a pad. Somebody parked in its way may stay for long: then the others need not wait with it.
void ScenarioEngine::StandInLine(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route,
                                 const std::optional<std::string>& pad, std::vector<std::string> blocked_by, double now_s) {
  const double since_s = ReadySince(*aircraft, *flight);
  if (!pilots || now_s - since_s < kLongWaitS || !TaxiWayOf(*flight)) return;
  const auto stays = [this](const std::string& other) {
    const auto* const found = fleet->Find(other);
    return found && (*found)->IsParked();
  };
  if (!pad && std::ranges::any_of(blocked_by, stays)) return;
  if (dispatch) {
    dispatch->waits.push_back(
        {aircraft->aircraft_id, flight->origin, since_s, pad, *TaxiWayOf(*flight), route, std::move(blocked_by)});
  }
  // At a busy destination there are few places to wait. Whoever needs one of them together with its way here would find one or
  // the other taken each time: it keeps the place from now on.
  if (SharesDeckAir() && !psu->Waiting().reservations->Contains(flight->flight_id) &&
      !BuildWaitingRoute(aircraft, flight, route, now_s)) {
    TakesOtherPad(aircraft, flight, route, std::numeric_limits<double>::infinity(), now_s);
  }
}

// Who has waited longer for what this one would take. As of the last pass. Null: nobody.
const GateWait* ScenarioEngine::FirstInLine(const AircraftPtr& aircraft, const FlightPtr& flight, const RoutePtr& route) {
  const std::string* const way = TaxiWayOf(*flight);
  if (!way || psu->Deck().GoesFirst(flight->flight_id, time_s)) return nullptr;
  const std::tuple own(ReadySince(*aircraft, *flight), std::string_view(aircraft->aircraft_id));
  const GateWait* first = nullptr;
  for (const GateWait& wait : gate_line) {
    if (wait.vertiport != flight->origin || wait.aircraft_id == aircraft->aircraft_id) continue;
    const std::tuple theirs(wait.since_s, std::string_view(wait.aircraft_id));
    if (theirs >= own || (first && theirs >= std::tuple(first->since_s, std::string_view(first->aircraft_id)))) continue;
    if (std::ranges::find(wait.blocked_by, aircraft->aircraft_id) != wait.blocked_by.end()) continue;
    if (wait.fato ? *wait.fato == flight->departure_fato : TaxiWaysMeet(wait, *way, *route, 2.0 * GroundRadius(aircraft)))
      first = &wait;
  }
  return first;
}

bool ScenarioEngine::TaxiWaysMeet(const GateWait& wait, const std::string& way_id, const Route& route, double clearance_m) {
  const auto [known, is_new] = taxi_ways_meet.try_emplace(wait.way_id + '|' + way_id, false);
  if (!is_new) return known->second;
  const Geodetic origin = route.phases.at(0)->points.at(0);
  const auto theirs = OnThePlane(*wait.route, origin), own = OnThePlane(route, origin);
  for (std::size_t i = 1; i < theirs.size() && !known->second; ++i) {
    for (std::size_t j = 1; j < own.size() && !known->second; ++j) {
      known->second = models::SegmentDistance(theirs[i - 1], theirs[i], own[j - 1], own[j]) < clearance_m;
    }
  }
  return known->second;
}

}  // namespace aerodt::engine::simulation

#include "aerodt/engine/simulation/terminal_visits.hpp"

#include <algorithm>
#include <cstdint>
#include <iterator>
#include <unordered_map>
#include <unordered_set>
#include <utility>

namespace aerodt::engine::simulation {

namespace {

using Ports = std::unordered_set<std::string>;

struct Exit {
  std::string destination;
  bool last{};  // of the aircraft
};

[[nodiscard]] bool StillToPass(const TransitVisit& visit) {
  return visit.aircraft->next_flight <= static_cast<std::int64_t>(visit.flight);
}

}  // namespace

TerminalVisits TerminalVisitsOf(const AircraftTable& fleet, const Table<models::FlightRow>& flights, const StandCountOf& stands) {
  TerminalVisits ports;
  for (const auto& [id, aircraft] : fleet) {
    const std::vector<std::string>& plan = *aircraft->flights;
    if (plan.empty()) ports[aircraft->vertiport].staying.push_back(aircraft);
    for (std::size_t at = 0; at < plan.size(); ++at) {
      const auto* const flight = flights.Find(plan[at]);
      if (!flight) continue;
      ClosingPort& port = ports[(*flight)->destination];
      if (at + 1 == plan.size()) {
        port.staying.push_back(aircraft);
      } else {
        port.passing.push_back({aircraft, at});
      }
    }
  }
  TerminalVisits closing;
  for (auto& [port, visits] : ports) {
    if (!visits.staying.empty() && !visits.passing.empty() && visits.staying.size() == stands(port)) {
      closing.Set(port, std::move(visits));
    }
  }
  return closing;
}

bool ClosingTooSoon(const TerminalVisits& visits, const models::FlightRow& flight, const Aircraft& aircraft) {
  if (aircraft.next_flight + 1 != static_cast<std::int64_t>(aircraft.flights->size())) return false;
  const ClosingPort* const closing = visits.Find(flight.destination);
  if (!closing) return false;
  const auto is_home = [&aircraft](const AircraftPtr& other) { return other.get() == &aircraft || !other->HasNextFlight(); };
  return std::ranges::all_of(closing->staying, is_home) && std::ranges::any_of(closing->passing, StillToPass);
}

bool StrandsTransit(const TerminalVisits& visits, const AircraftTable& fleet, const Table<models::FlightRow>& flights,
                    std::span<const std::string> departures, const ParkingBalances& parking) {
  const auto leaves = [departures](const std::string& flight) { return std::ranges::find(departures, flight) != departures.end(); };
  Ports waited_for;  // somebody still has to pass through, and one last aircraft can close the port
  for (const auto& [port, closing] : visits) {
    const auto on_the_way = [&leaves](const AircraftPtr& aircraft) {
      return aircraft->HasNextFlight() && !leaves(aircraft->flights->back());
    };
    const auto to_pass = [&leaves](const TransitVisit& visit) {
      return StillToPass(visit) && !leaves(visit.aircraft->flights->at(visit.flight));
    };
    if (std::ranges::count_if(closing.staying, on_the_way) == 1 && std::ranges::any_of(closing.passing, to_pass)) {
      waited_for.insert(port);
    }
  }
  if (waited_for.empty()) return false;

  std::unordered_map<std::string, double> demand;
  for (const auto& [port, balance] : parking) demand[port] = balance.demand;
  for (const std::string& departure : departures) {
    const models::FlightRow& leg = *flights.At(departure);
    demand.at(leg.origin) -= 1.0;
    demand.at(leg.destination) += 1.0;
  }
  Ports full;
  for (const auto& [port, count] : demand) {
    if (count >= parking.at(port).capacity) full.insert(port);
  }
  std::erase_if(waited_for, [&full](const std::string& port) { return !full.contains(port); });
  if (waited_for.empty()) return false;

  std::unordered_map<std::string, std::vector<Exit>> exits;
  for (const auto& [id, aircraft] : fleet) {
    const std::vector<std::string>& plan = *aircraft->flights;
    auto next = static_cast<std::size_t>(aircraft->next_flight);
    if (next < plan.size() && leaves(plan[next])) ++next;
    if (next >= plan.size()) continue;
    const models::FlightRow& leg = *flights.At(plan[next]);
    exits[leg.origin].push_back({leg.destination, next + 1 == plan.size()});
  }

  while (!waited_for.empty()) {
    // A full port without a way out blocks those before it. A ring of exchanges is fine even without one free stand.
    Ports blocked;
    const auto is_stuck = [&](const std::string& port) {
      return std::ranges::all_of(exits[port], [&](const Exit& exit) {
        return blocked.contains(exit.destination) || (exit.last && waited_for.contains(exit.destination));
      });
    };
    while (true) {
      std::vector<std::string> stuck;
      std::ranges::copy_if(full, std::back_inserter(stuck),
                           [&](const std::string& port) { return !blocked.contains(port) && is_stuck(port); });
      if (stuck.empty()) break;
      blocked.insert(stuck.begin(), stuck.end());
    }
    // Whoever can still pass through does, before the others are looked at again.
    if (std::ranges::all_of(waited_for, [&blocked](const std::string& port) { return blocked.contains(port); })) {
      return std::ranges::any_of(departures,
                                 [&](const std::string& flight) { return blocked.contains(flights.At(flight)->destination); });
    }
    std::erase_if(waited_for, [&blocked](const std::string& port) { return !blocked.contains(port); });
  }
  return false;
}

}  // namespace aerodt::engine::simulation

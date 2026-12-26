#pragma once

// The last way into a port that ends the day exactly full.
//
// While service runs a full port can exchange stands. But when every aircraft that stays there for the night is home, nobody
// else gets in: an aircraft that still has to pass through would wait outside for ever. So the last ones to come home wait
// for it.
//
// The aircraft are asked where they are now; the visits themselves are worked out once, when the day is set out.

#include <cstddef>
#include <functional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/simulation/psu_permits.hpp"
#include "aerodt/engine/simulation/scenario_state.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/flight_schedule.hpp"

namespace aerodt::engine::simulation {

// An aircraft that lands at a port and goes on from there. `flight` counts its flights of the day: the one that brings it.
struct TransitVisit {
  AircraftPtr aircraft;
  std::size_t flight{};
};
struct ClosingPort {
  std::vector<AircraftPtr> staying;  // who ends the day there
  std::vector<TransitVisit> passing;
};
// Only the ports that end exactly full and are passed through.
using TerminalVisits = foundation::records::OrderedMap<std::string, ClosingPort>;

using StandCountOf = std::function<std::size_t(const std::string& vertiport)>;
[[nodiscard]] TerminalVisits TerminalVisitsOf(const AircraftTable& fleet, const Table<models::FlightRow>& flights,
                                              const StandCountOf& stands);

// This is the last flight of the aircraft, everybody else who stays there is home, and somebody still has to pass through.
[[nodiscard]] bool ClosingTooSoon(const TerminalVisits& visits, const models::FlightRow& flight, const Aircraft& aircraft);

// Whether these departures together could leave a full port without a way out while somebody still has to pass through it. It
// assumes the best: every later departure is ready. An unknown departure, or one from or to a port that `parking` does not
// name, is a std::out_of_range.
[[nodiscard]] bool StrandsTransit(const TerminalVisits& visits, const AircraftTable& fleet,
                                  const Table<models::FlightRow>& flights, std::span<const std::string> departures,
                                  const ParkingBalances& parking);

}  // namespace aerodt::engine::simulation

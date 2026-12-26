// The last visits to a port that ends its day full, for Python. The engine asks in C++; here a fleet is any dict of objects that
// have `flights` and `next_flight`, as tests write it.
#include "aerodt/engine/simulation/terminal_visits.hpp"

#include <cstddef>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace models = aerodt::models;
namespace simulation = aerodt::engine::simulation;

namespace {

using namespace aerodt::communication::python;
using simulation::Table;
using simulation::TerminalVisits;

[[nodiscard]] simulation::AircraftTable FleetOf(const py::dict& given) {
  simulation::AircraftTable fleet;
  for (const auto& [id, told] : given) {
    models::FleetRow row;
    row.aircraft_id = id.cast<std::string>();
    row.seats = 4;
    row.flights = told.attr("flights").cast<std::vector<std::string>>();
    auto aircraft = std::make_shared<simulation::Aircraft>(row, nullptr);
    aircraft->next_flight = told.attr("next_flight").cast<std::int64_t>();
    if (row.flights.empty()) aircraft->vertiport = told.attr("vertiport").cast<std::string>();
    fleet.Set(row.aircraft_id, std::move(aircraft));
  }
  return fleet;
}

[[nodiscard]] Table<models::FlightRow> FlightsOf(const py::dict& given) {
  static const Key kOrigin("origin"), kDestination("destination");
  Table<models::FlightRow> flights;
  for (const auto& [id, told] : given) {
    auto flight = std::make_shared<models::FlightRow>();
    flight->flight_id = id.cast<std::string>();
    flight->origin = Field(told, kOrigin).cast<std::string>();
    flight->destination = Field(told, kDestination).cast<std::string>();
    flights.Set(id.cast<std::string>(), std::move(flight));
  }
  return flights;
}

// Python keeps it and hands it back: a type of its own, no dict.
struct KeptVisits {
  TerminalVisits ports;
};

[[nodiscard]] KeptVisits VisitsOf(const py::dict& aircraft, const py::dict& flights, const py::dict& capacity) {
  const auto stands = [&capacity](const std::string& port) {
    return capacity.contains(port) ? capacity[py::str(port)].cast<std::size_t>() : std::size_t{0};
  };
  return {simulation::TerminalVisitsOf(FleetOf(aircraft), FlightsOf(flights), stands)};
}

// `visits` were worked out some time ago; where the aircraft are is read anew.
[[nodiscard]] bool StrandsTransit(const KeptVisits& visits, const py::dict& aircraft, const py::dict& flights,
                                  const std::vector<std::string>& bundle, const py::dict& capacity, const py::dict& demand) {
  const simulation::AircraftTable fleet = FleetOf(aircraft);
  TerminalVisits now;
  for (const auto& [port, closing] : visits.ports) {
    simulation::ClosingPort& there = now[port];
    for (const auto& member : closing.staying) there.staying.push_back(fleet.At(member->aircraft_id));
    for (const auto& visit : closing.passing) there.passing.push_back({fleet.At(visit.aircraft->aircraft_id), visit.flight});
  }
  simulation::ParkingBalances parking;
  for (const auto& [port, count] : demand) {
    parking[port.cast<std::string>()] = {capacity[port].cast<double>(), count.cast<double>()};
  }
  return simulation::StrandsTransit(now, fleet, FlightsOf(flights), bundle, parking);
}

}  // namespace

AERODT_PYTHON_BINDING(terminal_visits) {
  py::class_<KeptVisits>(module, "TerminalVisits").def("__len__", [](const KeptVisits& visits) { return visits.ports.Size(); });
  module.def("terminal_visits", &VisitsOf, py::arg("aircraft"), py::arg("flights"), py::arg("capacity"));
  module.def("strands_transit", &StrandsTransit, py::arg("visits"), py::arg("aircraft"), py::arg("flights"), py::arg("bundle"),
             py::arg("capacity"), py::arg("demand"));
}

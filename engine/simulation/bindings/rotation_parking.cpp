#include "aerodt/engine/simulation/rotation_parking.hpp"

#include <cstddef>
#include <memory>
#include <string>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/record_casters.hpp"

namespace models = aerodt::models;
namespace simulation = aerodt::engine::simulation;

namespace {

using namespace aerodt::communication::python;
using simulation::StandCounts;

// To Python a schedule is a plain dict with rows of some thirty members, and only what parking looks at is read. Where an
// aircraft ends its day takes two of them; the others decide which flights are left out.
enum class Reading { kWhereItEnds, kWhatToLeaveOut };

[[nodiscard]] std::shared_ptr<const models::DaySchedule> DayOf(const py::dict& schedule, Reading reading) {
  static const Key kFlights("flights"), kAircraft("aircraft"), kFlightId("flight_id"), kAircraftId("aircraft_id"), kOrigin("origin"),
      kDestination("destination"), kResolved("resolved"), kOffBlock("off_block_s"), kHome("home");
  auto day = std::make_shared<models::DaySchedule>();
  for (const py::handle given : py::iter(Field(schedule, kFlights))) {
    auto row = std::make_shared<models::FlightRow>();
    row->flight_id = Field(given, kFlightId).cast<std::string>();
    row->destination = Field(given, kDestination).cast<std::string>();
    if (reading == Reading::kWhatToLeaveOut) {
      row->aircraft_id = Field(given, kAircraftId).cast<std::string>();
      row->origin = Field(given, kOrigin).cast<std::string>();
      row->resolved = Truthy(Field(given, kResolved));
      row->off_block_s = Real(Field(given, kOffBlock));
    }
    day->flights.push_back(std::move(row));
  }
  for (const py::handle given : py::iter(Field(schedule, kAircraft))) {
    auto row = std::make_shared<models::FleetRow>();
    for (const py::handle flight_id : py::iter(Field(given, kFlights))) row->flights.push_back(flight_id.cast<std::string>());
    if (row->flights.empty()) row->home = Field(given, kHome).cast<std::string>();
    day->aircraft.push_back(std::move(row));
  }
  return day;
}

[[nodiscard]] StandCounts StandsOf(const py::iterable& ports) {
  static const Key kId("id"), kLayout("layout"), kGates("gates");
  StandCounts stands;
  for (const py::handle port : ports) {
    const py::object layout = FieldIf(port, kLayout);
    if (!layout) continue;
    if (const py::object gates = FieldIf(layout, kGates)) {
      stands.Set(Field(port, kId).cast<std::string>(), static_cast<std::int64_t>(py::len(gates)));
    }
  }
  return stands;
}

[[nodiscard]] py::dict CopyOf(py::handle record) {
  py::dict copy;
  if (PyDict_Update(copy.ptr(), record.ptr()) != 0) throw py::error_already_set();
  return copy;
}

// The same schedule when it fits. Otherwise a copy, in which the flights that stay are the same rows.
[[nodiscard]] py::dict FitParking(const py::dict& schedule, const py::iterable& ports) {
  const StandCounts stands = StandsOf(ports);
  if (simulation::HasParking(*DayOf(schedule, Reading::kWhereItEnds), stands)) return schedule;
  const auto day = DayOf(schedule, Reading::kWhatToLeaveOut);
  const auto plan = simulation::FitParking(day, stands);
  py::list flights, aircraft, exclusions;
  std::size_t kept = 0, at = 0;
  for (const py::handle given : py::iter(schedule["flights"])) {
    if (kept < plan->flights.size() && plan->flights[kept] == day->flights[at++]) {
      flights.append(given);
      ++kept;
    }
  }
  at = 0;
  for (const py::handle given : py::iter(schedule["aircraft"])) {
    py::dict row = CopyOf(given);
    row["flights"] = plan->aircraft[at++]->flights;
    aircraft.append(std::move(row));
  }
  for (const models::PlanningExclusion& exclusion : plan->planning_exclusions) exclusions.append(FromJson(exclusion.ToRecord()));
  py::dict told = CopyOf(schedule);
  told["flights"] = std::move(flights);
  told["aircraft"] = std::move(aircraft);
  told["planning_exclusions"] = std::move(exclusions);
  return told;
}

}  // namespace

AERODT_PYTHON_BINDING(rotation_parking) {
  module.def("fit_parking", &FitParking);
  module.def("require_parking", [](const py::dict& schedule, const py::iterable& ports) {
    const StandCounts stands = StandsOf(ports);
    simulation::RequireParking(*DayOf(schedule, Reading::kWhereItEnds), stands);
  });
}

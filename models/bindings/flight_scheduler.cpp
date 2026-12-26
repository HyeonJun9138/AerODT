#include <vector>

#include "aerodt/models/flight_scheduler.hpp"
#include "day_values.hpp"

namespace python = aerodt::communication::python;
namespace models = aerodt::models;
using namespace aerodt::models::bindings;
using python::Field;
using python::FieldIf;
using python::Key;

namespace {

std::optional<double> TimeOf(py::handle flight, const Key& name) {
  const py::object value = Field(flight, name);
  return value.is_none() ? std::nullopt : std::optional(python::Real(value));
}

// A flight of the search as Python has it. The members are read in the order the file needs them, so that of several that are
// missing the same one is named.
models::PlannedFlight FlightFrom(py::handle record) {
  static const Key kSeats("seat_capacity"), kOffBlock("off_block_s"), kHandoff("departure_handoff_s"),
      kTouchdown("touchdown_s"), kInBlock("in_block_s"), kPath("route_path"), kId("flight_plan_id"), kAircraft("aircraft_id"),
      kType("aircraft_type_id"), kAsset("aircraft_asset_id"), kCharge("required_departure_soc_pct"),
      kPassengers("passenger_count"), kOrigin("origin_vertiport_id"), kOriginName("origin_vertiport_name"),
      kDestination("destination_vertiport_id"), kDestinationName("destination_vertiport_name"), kHour("demand_hour"),
      kDepartureStand("departure_stand_id"), kDepartureFato("departure_fato_id"), kArrivalStand("arrival_stand_id"),
      kArrivalFato("arrival_fato_id"), kLiftOff("lift_off_s"), kTurnaround("turnaround_complete_s"),
      kDepartureWait("departure_resource_wait_s"), kArrivalWait("arrival_resource_wait_s"), kStatus("flight_status");
  const auto text = [&](const Key& name) { return TextOrEmpty(Field(record, name)); };
  models::PlannedFlight flight;
  flight.seat_capacity = Whole(Field(record, kSeats));
  flight.off_block_s = TimeOf(record, kOffBlock);
  flight.departure_handoff_s = TimeOf(record, kHandoff);
  flight.touchdown_s = TimeOf(record, kTouchdown);
  flight.in_block_s = TimeOf(record, kInBlock);
  if (const py::object path = FieldIf(record, kPath))
    for (const auto node : path) flight.route_path.push_back(AnyText(node));
  flight.flight_plan_id = text(kId);
  flight.aircraft_id = text(kAircraft);
  flight.aircraft_type_id = text(kType);
  flight.aircraft_asset_id = TextOrEmpty(FieldIf(record, kAsset));
  if (const py::object charge = FieldIf(record, kCharge)) flight.required_departure_soc_pct = python::Real(charge);
  flight.passenger_count = Whole(Field(record, kPassengers));
  flight.origin_vertiport_id = text(kOrigin);
  flight.origin_vertiport_name = text(kOriginName);
  flight.destination_vertiport_id = text(kDestination);
  flight.destination_vertiport_name = text(kDestinationName);
  flight.demand_hour = Whole(Field(record, kHour));
  flight.departure_stand_id = text(kDepartureStand);
  flight.departure_fato_id = text(kDepartureFato);
  flight.arrival_stand_id = text(kArrivalStand);
  flight.arrival_fato_id = text(kArrivalFato);
  flight.lift_off_s = TimeOf(record, kLiftOff);
  flight.turnaround_complete_s = TimeOf(record, kTurnaround);
  flight.departure_resource_wait_s = Number(Field(record, kDepartureWait));
  flight.arrival_resource_wait_s = Number(Field(record, kArrivalWait));
  flight.flight_status = text(kStatus);
  return flight;
}

}  // namespace

AERODT_PYTHON_BINDING(flight_scheduler) {
  py::list columns;
  for (const std::string_view column : models::ScheduleColumns()) columns.append(column);
  module.attr("COLUMNS") = py::tuple(columns);

  module.def("schedule_text", [](const py::iterable& flights, const py::object& scenario_id, const py::object& scenario_date) {
    std::vector<models::PlannedFlight> rows;
    for (const auto record : flights) rows.push_back(FlightFrom(record));
    return python::FromJson(
        aerodt::foundation::records::Json(models::ScheduleText(rows, TextOrEmpty(scenario_id), TextOrEmpty(scenario_date))));
  }, py::arg("flights"), py::arg("scenario_id"), py::arg("scenario_date"));
}

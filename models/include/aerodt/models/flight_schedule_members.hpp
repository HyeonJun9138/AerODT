#pragma once

// The names of the members of a day and of its records, once and in the order they have in a record: for writing a record, for
// reading one (flight_schedule_record.cpp) and for the live face of a flight that Python sees (bindings/flight_schedule.cpp).
//
// `names` takes them one after the other:
//   Field(name, member)        always there
//   Clock(name, member)        always there, seconds: a whole number when they are whole
//   Nullable(name, member)     std::optional: there, null while it has no value
//   ClockOrNull(name, member)  the same, seconds
//   ListOrNull(name, member)   shared list of texts: there, null while there is none
//   Optional(name, member)     std::optional: missing while it has no value
//   ListIfAny(name, member)    shared list of texts: missing while there is none
//   Flag(name, member)         bool: missing while false
//   TaxiWay(name, member)      std::shared_ptr<const TaxiRoute>: missing while null
//   Others(member)             names that are none of these
// and of the day itself:
//   Always(name, value)        a value that every record has, whatever stands in one that is read
//   TextIfAny(name, member)    text: missing while empty
//   Rows(name, member)         shared records: always there
//   RowsIfAny(name, member)    records: missing while there are none
//   Part(name, member)         one record: always there

#include <cstdint>
#include <memory>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/flight_schedule.hpp"

namespace aerodt::models::schedule_members {

// Seconds as the file had them: whole ones are a whole number.
[[nodiscard]] foundation::records::Json ClockValue(double seconds);
// The number without its decimals. Beyond 64 bits it is the largest or the smallest there is.
[[nodiscard]] std::int64_t WholeOf(double number);

// A proposed way over the deck as a flight carries it: route_id, rank, nodes, points as [latitude, longitude], distance_m,
// clear_distance_m, blocked_by. What only a proposal has is left out where the way has none of it. An empty record is no way.
[[nodiscard]] foundation::records::Json TaxiWayRecord(const TaxiRoute& way);
[[nodiscard]] std::shared_ptr<const TaxiRoute> TaxiWayFromRecord(const foundation::records::Json& record);

template <typename Names>
void OfFlight(Names&& names) {
  names.Field("flight_id", &FlightRow::flight_id);
  names.Field("aircraft_id", &FlightRow::aircraft_id);
  names.Field("scenario_id", &FlightRow::scenario_id);
  names.Field("date", &FlightRow::date);
  names.Field("type_id", &FlightRow::type_id);
  names.Field("seats", &FlightRow::seats);
  names.Field("seat_class", &FlightRow::seat_class);
  names.Field("asset_id", &FlightRow::asset_id);
  names.Field("passengers", &FlightRow::passengers);
  names.Field("load_factor", &FlightRow::load_factor);
  names.Field("origin", &FlightRow::origin);
  names.Field("destination", &FlightRow::destination);
  names.Field("origin_name", &FlightRow::origin_name);
  names.Field("destination_name", &FlightRow::destination_name);
  names.Field("departure_stand", &FlightRow::departure_stand);
  names.Field("departure_fato", &FlightRow::departure_fato);
  names.Field("arrival_stand", &FlightRow::arrival_stand);
  names.Field("arrival_fato", &FlightRow::arrival_fato);
  names.Clock("off_block_s", &FlightRow::off_block_s);
  names.ClockOrNull("lift_off_s", &FlightRow::lift_off_s);
  names.ClockOrNull("handoff_s", &FlightRow::handoff_s);
  names.ClockOrNull("touchdown_s", &FlightRow::touchdown_s);
  names.ClockOrNull("in_block_s", &FlightRow::in_block_s);
  names.ClockOrNull("turnaround_s", &FlightRow::turnaround_s);
  names.Nullable("airborne_seconds", &FlightRow::airborne_seconds);
  names.Nullable("block_seconds", &FlightRow::block_seconds);
  names.Field("planned_departure_wait_s", &FlightRow::planned_departure_wait_s);
  names.Field("planned_arrival_wait_s", &FlightRow::planned_arrival_wait_s);
  names.Field("demand_hour", &FlightRow::demand_hour);
  names.Field("status", &FlightRow::status);
  names.Field("resolved", &FlightRow::resolved);
  names.ListOrNull("route_path", &FlightRow::route_path);
  names.Nullable("route_error", &FlightRow::route_error);
  names.Field("extra", &FlightRow::extra);
  names.Optional("required_departure_soc_pct", &FlightRow::required_departure_soc_pct);
  names.Flag("ferry", &FlightRow::ferry);
  names.ListIfAny("provisional_waypoints", &FlightRow::provisional_waypoints);
  names.TaxiWay("_departure_ground_route", &FlightRow::departure_ground_route);
  names.Others(&FlightRow::others);
}

template <typename Names>
void OfAircraft(Names&& names) {
  names.Field("aircraft_id", &FleetRow::aircraft_id);
  names.Field("type_id", &FleetRow::type_id);
  names.Field("seats", &FleetRow::seats);
  names.Field("seat_class", &FleetRow::seat_class);
  names.Field("asset_id", &FleetRow::asset_id);
  names.Field("label", &FleetRow::label);
  names.Field("home", &FleetRow::home);
  names.Field("stand", &FleetRow::stand);
  names.Clock("first_off_block_s", &FleetRow::first_off_block_s);
  names.Field("flights", &FleetRow::flights);
  names.ListIfAny("size_changes", &FleetRow::size_changes);
  names.Others(&FleetRow::others);
}

template <typename Names>
void OfExclusion(Names&& names) {
  names.Field("code", &PlanningExclusion::code);
  names.Field("flight_id", &PlanningExclusion::flight_id);
  names.Field("aircraft_id", &PlanningExclusion::aircraft_id);
  names.Field("origin", &PlanningExclusion::origin);
  names.Field("destination", &PlanningExclusion::destination);
  names.Field("required", &PlanningExclusion::required);
  names.Field("capacity", &PlanningExclusion::capacity);
}

template <typename Names>
void OfDay(Names&& names) {
  names.Always("schema_version", kScheduleSchemaVersion);
  names.Field("schedule_id", &DaySchedule::schedule_id);
  names.Field("name", &DaySchedule::name);
  names.Field("date", &DaySchedule::date);
  names.Field("scenario_id", &DaySchedule::scenario_id);
  names.Field("content_sha256", &DaySchedule::content_sha256);
  names.TextIfAny("fleet_policy", &DaySchedule::fleet_policy);
  names.Rows("flights", &DaySchedule::flights);
  names.Rows("aircraft", &DaySchedule::aircraft);
  names.Field("vertiports", &DaySchedule::vertiports);
  names.Part("window", &DaySchedule::window);
  names.Field("problems", &DaySchedule::problems);
  names.Field("problem_count", &DaySchedule::problem_count);
  names.RowsIfAny("planning_exclusions", &DaySchedule::planning_exclusions);
  names.Others(&DaySchedule::others);
}

}  // namespace aerodt::models::schedule_members

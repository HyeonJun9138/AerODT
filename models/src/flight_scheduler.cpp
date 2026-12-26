#include "aerodt/models/flight_scheduler.hpp"

#include <algorithm>
#include <array>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/csv_rows.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/flight_schedule.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::RoundToDigits;
using foundation::numeric::ShortestText;
using foundation::records::AppendCsvRow;
using foundation::records::Json;

constexpr std::array<std::string_view, 33> kColumns{
    "scenario_id", "scenario_date", "flight_plan_id", "aircraft_id", "aircraft_type_id",
    "seat_capacity", "passenger_count", "passenger_load_factor",
    "origin_vertiport_id", "origin_vertiport_name",
    "destination_vertiport_id", "destination_vertiport_name", "demand_hour",
    "departure_stand_id", "departure_fato_id", "arrival_stand_id", "arrival_fato_id",
    "off_block_time", "lift_off_time", "departure_handoff_time", "touchdown_time",
    "in_block_time", "turnaround_complete_time",
    "off_block_to_departure_handoff_sec", "departure_handoff_to_touchdown_sec",
    "touchdown_to_in_block_sec", "block_time_sec", "airborne_time_sec",
    "departure_resource_wait_sec", "arrival_resource_wait_sec",
    "flight_status", "route_waypoint_count", "route_path"};

std::string Clock(const std::optional<double>& seconds) { return seconds ? ClockText(*seconds) : std::string(); }
std::string Seconds(double seconds) { return ShortestText(RoundToDigits(seconds, 2)); }
// The time between two moments, blank when one of them is not known.
std::string Between(const std::optional<double>& start, const std::optional<double>& end) {
  return start && end ? Seconds(*end - *start) : std::string();
}

}  // namespace

std::span<const std::string_view> ScheduleColumns() { return kColumns; }

std::string ScheduleText(std::span<const PlannedFlight> flights, std::string_view scenario_id, std::string_view scenario_date) {
  const bool with_airframe =
      std::any_of(flights.begin(), flights.end(), [](const auto& flight) { return !flight.aircraft_asset_id.empty(); });
  const bool with_energy = std::any_of(flights.begin(), flights.end(),
                                       [](const auto& flight) { return flight.required_departure_soc_pct.has_value(); });

  std::string text;
  std::vector<std::string> cells;
  for (const std::string_view column : kColumns) {
    cells.emplace_back(column);
    if (with_airframe && column == "aircraft_type_id") cells.emplace_back("aircraft_asset_id");
  }
  if (with_energy) cells.emplace_back("required_departure_soc_pct");
  AppendCsvRow(text, cells);

  for (const PlannedFlight& flight : flights) {
    const std::int64_t seats = flight.seat_capacity == 0 ? 1 : flight.seat_capacity;
    cells.clear();
    // One line for each group of columns above.
    cells.insert(cells.end(), {std::string(scenario_id), std::string(scenario_date), flight.flight_plan_id, flight.aircraft_id,
                               flight.aircraft_type_id});
    if (with_airframe) cells.push_back(flight.aircraft_asset_id);
    cells.insert(cells.end(),
                 {std::to_string(seats), std::to_string(flight.passenger_count),
                  ShortestText(RoundToDigits(static_cast<double>(flight.passenger_count) / static_cast<double>(seats), 4))});
    cells.insert(cells.end(), {flight.origin_vertiport_id, flight.origin_vertiport_name});
    cells.insert(cells.end(),
                 {flight.destination_vertiport_id, flight.destination_vertiport_name, std::to_string(flight.demand_hour)});
    cells.insert(cells.end(),
                 {flight.departure_stand_id, flight.departure_fato_id, flight.arrival_stand_id, flight.arrival_fato_id});
    cells.insert(cells.end(), {Clock(flight.off_block_s), Clock(flight.lift_off_s), Clock(flight.departure_handoff_s),
                               Clock(flight.touchdown_s)});
    cells.insert(cells.end(), {Clock(flight.in_block_s), Clock(flight.turnaround_complete_s)});
    cells.insert(cells.end(), {Between(flight.off_block_s, flight.departure_handoff_s),
                               Between(flight.departure_handoff_s, flight.touchdown_s)});
    cells.insert(cells.end(), {Between(flight.touchdown_s, flight.in_block_s), Between(flight.off_block_s, flight.in_block_s),
                               Between(flight.lift_off_s, flight.touchdown_s)});
    cells.insert(cells.end(), {Seconds(flight.departure_resource_wait_s), Seconds(flight.arrival_resource_wait_s)});
    if (flight.route_path.empty()) {
      cells.insert(cells.end(), {flight.flight_status, "", ""});
    } else {
      const Json path(Json::List(flight.route_path.begin(), flight.route_path.end()));
      cells.insert(cells.end(),
                   {flight.flight_status, std::to_string(flight.route_path.size()), path.Dump({.ascii_only = false})});
    }
    if (with_energy)
      cells.push_back(flight.required_departure_soc_pct ? ShortestText(*flight.required_departure_soc_pct) : std::string());
    AppendCsvRow(text, cells);
  }
  return text;
}

}  // namespace aerodt::models

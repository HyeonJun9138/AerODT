#pragma once

// Model Library: a day of demand turned into a day of flights, written as the file the twin reads back.
//
// flight_schedule.hpp reads what a day is; this writes one. The search for the timetable itself is rotation_dispatch.

#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace aerodt::models {

// The columns written, in the order the twin's own example file has them, every one of them a column the reader knows.
// ScheduleText adds aircraft_asset_id behind aircraft_type_id and required_departure_soc_pct at the end when a flight has one.
[[nodiscard]] std::span<const std::string_view> ScheduleColumns();

// A flight that a timetable search came up with. Times are seconds from the day's midnight and may have fractions; a flight
// that found no stand to arrive at has none from its touchdown on.
struct PlannedFlight {
  std::string flight_plan_id;
  std::string aircraft_id;
  std::string aircraft_type_id;
  std::string aircraft_asset_id;  // empty when nobody chose an airframe
  std::int64_t seat_capacity{};
  std::int64_t passenger_count{};
  std::string origin_vertiport_id;
  std::string origin_vertiport_name;
  std::string destination_vertiport_id;
  std::string destination_vertiport_name;
  std::int64_t demand_hour{};
  std::string departure_stand_id;
  std::string departure_fato_id;
  std::string arrival_stand_id;
  std::string arrival_fato_id;
  std::optional<double> off_block_s;
  std::optional<double> lift_off_s;
  std::optional<double> departure_handoff_s;
  std::optional<double> touchdown_s;
  std::optional<double> in_block_s;
  std::optional<double> turnaround_complete_s;
  double departure_resource_wait_s{};
  double arrival_resource_wait_s{};
  std::string flight_status;
  std::vector<std::string> route_path;  // the network nodes to fly over; empty when there are none
  std::optional<double> required_departure_soc_pct;
};

// The day as the file the twin reads back. A day with no flights still gets its columns: an empty schedule is an answer, and a
// file with no header is a broken one.
[[nodiscard]] std::string ScheduleText(std::span<const PlannedFlight> flights, std::string_view scenario_id = {},
                                       std::string_view scenario_date = {});

}  // namespace aerodt::models

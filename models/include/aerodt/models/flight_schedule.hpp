#pragma once

// Model Library: a day of flights as an operator was handed it.
//
// A schedule is not a plan. The plan says how one aircraft gets from one deck to another, the taxi, the lift, the corridor,
// and flight_plan.hpp builds that. A schedule says which flights a day contains: who flies, from where to where, with how
// many seats and passengers, and at what clock times each part of it was supposed to happen. It is intent that somebody else
// produced, so it is read, checked against the vertiports there actually are, and refused where nobody could stand behind it
// rather than given an invented value to fill a hole.
//
// The times in the file are local wall clock on the scenario's date. They are kept as seconds from that date's midnight, so
// that arithmetic never depends on a time zone being installed, and the date is kept beside them so that a display can say
// what day it was.
//
// Nothing here runs anything. The engine that flies the day takes a DaySchedule; this only says what the day is.

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/aam_fleet.hpp"

namespace aerodt::models {

struct TaxiRoute;  // vertiport_layout.hpp

// ------------------------------------------------------------------------------------------------------ the file

inline constexpr std::int64_t kScheduleSchemaVersion = 1;
inline constexpr std::size_t kMostFlights = 20000;
inline constexpr std::size_t kLargestScheduleBytes = 32 * 1024 * 1024;
inline constexpr std::int64_t kDaySeconds = 24 * 3600;
// A step backwards bigger than this is midnight; anything smaller is a mistake in the file. Half a day is the only value
// that cannot be argued with: a genuine rollover is always a long way back, a typo never is.
inline constexpr double kRolloverSeconds = 43200.0;

// What the file must carry. Any column that is not in one of the two lists is kept in FlightRow::extra, so a column somebody
// adds later is not silently thrown away.
[[nodiscard]] std::span<const std::string_view> RequiredColumns();
[[nodiscard]] std::span<const std::string_view> OptionalColumns();
// The clock columns, in the order a flight passes through them. Every one of them is optional except the first: a flight that
// never resolved an arrival has no touchdown time, and that is a fact about the day, not a broken row.
[[nodiscard]] std::span<const std::string_view> TimeColumns();

// A flight the file already knows will not work as written. It is carried, not dropped: the whole point of running the day is
// to see what happens to it.
inline constexpr std::string_view kUnresolvedStatus = "arrival_unresolved";
inline constexpr std::string_view kReadyStatus = "ready";

// ----------------------------------------------------------------------------------------------------- the clock

// `HH:MM:SS` or `HH:MM` as seconds from midnight, nothing when it is blank. A blank is a real answer, so it is told apart from
// a malformed text, which throws std::invalid_argument with the words the user is shown.
[[nodiscard]] std::optional<std::int64_t> ClockSeconds(std::string_view text);
// Seconds from midnight as `HH:MM:SS`, past midnight included: "07:30:00", "25:10:00". A time that is not finite has no
// text: std::domain_error for NaN, std::overflow_error for an infinity.
[[nodiscard]] std::string ClockText(double seconds);

// ----------------------------------------------------------------------------------------------------- the cabin

// Cabin defaults for legacy files. The operator's aircraft_type_id is a code of theirs, not an asset selector; mixed days
// also pin an aircraft_asset_id for each tail.
// Since 2026-12-14 a class is the number of passengers its airframe seats at true size, the pilot not counted: the air taxi
// two, KP-2A four, AMVLab six. There is no eight-seat class. Every value goes with the airframe, as it had when the same
// airframe was the 4, 6 or 8-seat class: speeds, the battery (EnergyTable::ForSeats in models_uam_energy.hpp) and the
// turnaround, a servicing floor the engine sets beside the people's own walk off (`max(turnaround, unload)`), so not a
// function of the seat count (ADR 20261214_seat_classes_true_cabins.md).
// These are representative models, not manufacturer seating or performance claims.
struct SeatClass {
  std::int64_t seats{};
  std::string_view type_id;
  std::string_view label;
  std::string_view asset_id;
  double cruise_speed_mps{};
  double climb_speed_mps{};
  double descent_speed_mps{};
  double vertical_speed_mps{};
  double turnaround_seconds{};
  std::string_view note;
};

[[nodiscard]] std::span<const SeatClass> SeatClasses();  // small to large
// The airframe a cabin of this size flies in: the smallest that does, else the largest. A flight that sells more seats than
// the biggest airframe has (an eight-seat day written before 2026-12-14) still has to fly. It gets the biggest airframe, sells
// that cabin, and the schedule says so once.
[[nodiscard]] const SeatClass& SeatClassFor(std::int64_t seats);

// ------------------------------------------------------------------------------------------- the records of a day

// The members have the names and the order of the record that the program stores and shows (ToRecord). Clock times are seconds
// from the day's midnight; a whole number of seconds is a whole number in the record.
//
// FromRecord reads such a record, also one that other parts of the program or a test wrote by hand: a member that is not
// there keeps the default it has here, a name nobody knows stays in `others`.

// One flight. The day keeps its rows; an aircraft flies a copy with the pads and the ways that were chosen for it.
struct FlightRow {
  using Names = std::shared_ptr<const std::vector<std::string>>;

  std::string flight_id;
  std::string aircraft_id;
  std::string scenario_id;
  std::string date;
  std::string type_id;  // the operator's code
  std::int64_t seats{};
  std::int64_t seat_class{};  // SeatClass::seats
  std::string asset_id;       // the airframe; empty when nobody chose one
  std::int64_t passengers{};
  double load_factor{};
  std::string origin;
  std::string destination;
  std::string origin_name;
  std::string destination_name;
  std::string departure_stand;
  std::string departure_fato;
  std::string arrival_stand;
  std::string arrival_fato;
  double off_block_s{};
  std::optional<double> lift_off_s;
  std::optional<double> handoff_s;
  std::optional<double> touchdown_s;
  std::optional<double> in_block_s;
  std::optional<double> turnaround_s;
  std::optional<double> airborne_seconds;
  std::optional<double> block_seconds;
  double planned_departure_wait_s{};
  double planned_arrival_wait_s{};
  std::int64_t demand_hour{-1};
  std::string status{kReadyStatus};
  bool resolved{true};  // the plan knows when it touches down
  // The network nodes to fly over. Null when the file names none. Empty when it names some that cannot be used: an explicit
  // intent that is wrong must not fall back to a direct route.
  Names route_path;
  std::optional<std::string> route_error;
  foundation::records::Json::Record extra;  // columns of the file that nobody here knows

  // These are in the record only when there is something to say.
  std::optional<double> required_departure_soc_pct;
  bool ferry{false};            // an empty positioning flight that parking needs, sold to nobody
  Names provisional_waypoints;  // nodes of its route that are not in the network for good
  // Of the copy that is flown: the way over the deck to the pad, as the ground control proposed it.
  std::shared_ptr<const TaxiRoute> departure_ground_route;

  foundation::records::Json::Record others;

  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] static FlightRow FromRecord(const foundation::records::Json& record);
};

// One aircraft of the day: where it stands when the day opens and what it flies.
struct FleetRow {
  std::string aircraft_id;
  std::string type_id;
  std::int64_t seats{};
  std::int64_t seat_class{};
  std::string asset_id;
  std::string label;  // of the cabin
  std::string home;   // a vertiport
  std::string stand;  // empty when the plan names none
  double first_off_block_s{};
  std::vector<std::string> flights;  // their ids, in the order it flies them
  // Flights with another number of seats than its first one. A day that flies one aircraft in two sizes is a fault in the
  // file, not something to average: the first flight's cabin stands and it is said.
  std::vector<std::string> size_changes;
  foundation::records::Json::Record others;

  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] static FleetRow FromRecord(const foundation::records::Json& record);
};

// When the day opens and closes.
struct DayWindow {
  double start_s{};
  double end_s{};
  double seconds{};
  std::string start;  // `HH:MM:SS`
  std::string end;

  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] static DayWindow FromRecord(const foundation::records::Json& record);
};

// A flight that was left out of the plan, and why.
struct PlanningExclusion {
  std::string code;
  std::string flight_id;
  std::string aircraft_id;
  std::string origin;
  std::string destination;
  std::int64_t required{};
  std::int64_t capacity{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] static PlanningExclusion FromRecord(const foundation::records::Json& record);
};

inline constexpr std::string_view kMixedFleet = "aam_mix";  // DaySchedule::fleet_policy

struct DaySchedule {
  std::string schedule_id;
  std::string name;
  std::string date;
  std::string scenario_id;
  std::string content_sha256;
  std::string fleet_policy;  // kMixedFleet when tails have models of their own, else empty
  std::vector<std::shared_ptr<FlightRow>> flights;   // by off-block time, then id
  std::vector<std::shared_ptr<FleetRow>> aircraft;   // by id
  std::vector<std::string> vertiports;
  DayWindow window;
  std::vector<std::string> problems;  // the first kProblemsShown
  std::int64_t problem_count{};
  std::vector<PlanningExclusion> planning_exclusions;
  foundation::records::Json::Record others;

  static constexpr std::size_t kProblemsShown = 200;

  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] static DaySchedule FromRecord(const foundation::records::Json& record);
};

using FlightRows = std::span<const std::shared_ptr<FlightRow>>;

// ------------------------------------------------------------------------------------------------- reading a file

struct ScheduleSource {
  // What the twin actually has, with the markings of each deck as far as they are known. A flight to a deck that is not
  // placed cannot be flown, so it is refused by name rather than half-drawn: the user is told which ids are missing and can
  // place them and load again. Empty: nothing is checked.
  DeckTable vertiports;
  std::string name;
  std::string schedule_id;  // empty: the first 16 digits of the content's hash
  CatalogSource catalog;    // asked when the file names an airframe
};

// Reads a flight-plan file, UTF-8, into the day it describes. A row that cannot be used is left out and told in `problems`.
// Throws foundation::text::Refusal, with the words the user is shown, where the file as a whole cannot be used, and
// foundation::records::CsvError where it is no table.
[[nodiscard]] std::shared_ptr<DaySchedule> ReadSchedule(std::string_view text, const ScheduleSource& source = {});

// ---------------------------------------------------------------------------------------------- what a day says

// Every aircraft in the day, by id, with where it starts and what it flies. An aircraft's first flight says where it must
// already be parked when the day opens, and on which stand: the schedule gives a departure stand for that flight, so the fleet
// starts the day standing on it.
[[nodiscard]] std::vector<std::shared_ptr<FleetRow>> FleetOf(FlightRows flights);

// From the first off-block to the last time any flight gives. Throws std::invalid_argument for a day without flights.
[[nodiscard]] DayWindow WindowOf(FlightRows flights);

// What a panel says about a loaded day before anything is flown. `catalog` is asked for a day of mixed models.
[[nodiscard]] foundation::records::Json SummaryOf(const DaySchedule& day, const CatalogSource& catalog);

struct Placement {
  std::string aircraft_id;
  std::string vertiport_id;
  std::string stand_id;
  std::int64_t seats{};
  std::int64_t seat_class{};
  std::string asset_id;
  std::string type_id;
  double first_flight_s{};
  std::int64_t flights{};
};

struct InitialState {
  std::string schedule_id;
  double opens_s{};
  std::string opens;
  std::vector<Placement> placements;    // by vertiport, then by the first flight
  std::vector<std::string> reassigned;  // aircraft that did not get the stand the plan names

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

using StandInventory = foundation::records::OrderedMap<std::string, std::vector<std::string>>;  // the stands of each vertiport

// Where every aircraft stands when the day opens: one entry per aircraft, on the stand its first flight departs from. Two
// aircraft cannot share a stand, so a clash is moved to a free one at the same vertiport and reported; the schedule is
// somebody else's document and we do not get to edit it, but we do have to place them somewhere real. Without an inventory a
// free stand gets the next name of the same kind. Throws foundation::text::Refusal when a vertiport has fewer stands than
// aircraft.
[[nodiscard]] InitialState InitialStateOf(const DaySchedule& day, const StandInventory* inventory = nullptr);

}  // namespace aerodt::models

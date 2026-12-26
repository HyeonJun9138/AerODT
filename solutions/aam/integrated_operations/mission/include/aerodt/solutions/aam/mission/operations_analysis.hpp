#pragma once

// What became of every planned flight, and the sums over the day, its vertiports, its aircraft and its hours.
//
// Read-only evaluation of a scheduled day. Forecast slots are never actuals.

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/solutions/aam/mission/operations_day.hpp"
#include "aerodt/solutions/aam/mission/operations_decisions.hpp"
#include "aerodt/solutions/aam/mission/operations_statistics.hpp"

namespace aerodt::solutions::aam::mission {

// A flight that lands no later than this after its planned time is on time.
inline constexpr int kOnTimeSeconds = 300;

enum class SortieStatus : std::uint8_t { kCompleted, kFailed, kCancelled, kActive, kOverdue, kScheduled };
[[nodiscard]] std::string_view NameOf(SortieStatus status);

struct HoldInterval {
  foundation::records::Number begin_s;
  foundation::records::Number end_s;
};

// What became of one row of the plan.
struct SortieRow {
  const PlannedSortie* plan{};
  // Everything reported about it until now, by time, every fact once.
  std::span<const RecordedEvent* const> events;
  SortieStatus status{SortieStatus::kScheduled};
  std::optional<double> planned_departure_s;
  std::optional<double> actual_departure_s;
  std::optional<double> planned_arrival_s;
  std::optional<double> actual_arrival_s;
  std::optional<double> planned_in_block_s;
  std::optional<double> actual_in_block_s;
  std::optional<double> departure_delta_s;  // later than planned; early is negative
  std::optional<double> arrival_delta_s;
  foundation::records::Number hold_s{0};
  std::vector<HoldInterval> hold_intervals;
  std::vector<EventKind> battery_warnings;
  // What the records say, as they say it; nullptr where they say nothing.
  const foundation::records::Json* phase{};
  const foundation::records::Json* reason{};  // of a failure or a cancellation
  const foundation::records::Json* arrival_stand{};
  const foundation::records::Json* departure_fato{};
  const foundation::records::Json* arrival_fato{};
  const foundation::records::Json* sequence{};
  const foundation::records::Json* energy_used_kwh{};
  const foundation::records::Json* energy_deficit_kwh{};
  const foundation::records::Json* charge_grid_kwh{};
  const foundation::records::Json* battery_min_pct{};

  [[nodiscard]] foundation::records::Json ToRecord(bool with_events = true) const;
};

// One member of the record of a flight, for a table that shows only some of them. A name the record does not have, and the
// events, throw MissingField.
using SortieMember = foundation::records::Json (*)(const SortieRow& row);
[[nodiscard]] SortieMember SortieMemberOf(std::string_view name);

// The sums over some flights.
struct SortieTotals {
  std::size_t planned{};
  std::size_t departed{};
  std::size_t completed{};
  std::size_t in_progress{};
  std::size_t cancelled{};
  std::size_t failed{};
  std::size_t future{};
  std::size_t overdue{};
  std::size_t due_departures{};
  std::size_t due_arrivals{};
  std::optional<double> completion_pct;
  std::optional<double> due_departure_pct;
  std::optional<double> due_arrival_pct;
  std::size_t on_time_count{};
  std::size_t on_time_denominator{};
  std::optional<double> on_time_pct;
  // Without a value as soon as one of the flights does not say how many it carries.
  std::optional<foundation::records::Number> planned_passengers;
  std::optional<foundation::records::Number> transported_passengers;
  std::optional<foundation::records::Number> departed_passengers;
  std::optional<double> load_factor_pct;
  foundation::records::Number hold_total_s{0};
  std::size_t held_sorties{};
  DurationStatistics hold;
  DurationStatistics departure_delay;
  DurationStatistics arrival_delay;
  std::size_t observed_sorties{};
  std::size_t affected_sorties{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct VertiportUse {
  std::string identifier;
  foundation::records::Json name;
  SortieTotals departure;
  SortieTotals arrival;
  std::size_t movements{};
  std::optional<foundation::records::Number> passenger_movements;
  std::optional<double> congestion_pct;
  std::size_t affected_movements{};
  std::size_t observed_movements{};
  std::optional<std::size_t> peak_holding;  // only the engine itself records holds one by one

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct AircraftUse {
  std::string_view identifier;
  SortieTotals totals;
  foundation::records::Number operation_s{0};
  std::vector<const SortieRow*> held;  // the flights that waited in the air

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct HourUse {
  std::int64_t hour_s{};
  std::size_t planned_departures{};
  std::size_t actual_departures{};
  std::size_t planned_arrivals{};
  std::size_t actual_arrivals{};
  double hold_aircraft_minutes{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// 0 for a flight that landed in time or early, 1 to 4 for up to 5, 15 and 30 minutes and for more.
[[nodiscard]] std::size_t DelayBin(double delay_s);

struct OperationsReport {
  OperationsReport() = default;
  OperationsReport(OperationsReport&&) = default;  // not copied: its parts point into each other and into the day
  OperationsReport& operator=(OperationsReport&&) = default;

  std::shared_ptr<const OperationsDay> day;
  foundation::records::Json::Record meta;
  SortieTotals totals;
  std::optional<double> congestion_pct;
  std::vector<VertiportUse> vertiports;  // by identifier
  DecisionSummary decisions;
  std::vector<AircraftUse> aircraft;  // by identifier
  std::vector<SortieRow> sorties;     // by planned departure, then by identifier
  std::vector<HourUse> hourly;        // at most a week
  std::array<std::size_t, 5> delay_bins{};  // flights that landed, by DelayBin
  // The events of flights about which something was reported twice; SortieRow::events of the others lie in the day.
  std::vector<std::vector<const RecordedEvent*>> events_without_doubles;

  // Everything but the flights, which only leave page by page.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

[[nodiscard]] OperationsReport BuildReport(std::shared_ptr<const OperationsDay> day);

// What a person chooses in the list of flights. Empty texts and negative numbers choose nothing.
struct SortieFilter {
  std::string vertiport;
  std::string aircraft;
  std::string status;  // the name of a status, or "held"
  std::string query;   // without case: foundation::text::CaseFolded
  std::string fato;
  std::string decision_reason;
  std::int64_t hour{-1};
  std::int64_t hold_hour{-1};
  std::int64_t delay_bin{-1};
  std::int64_t page{1};
  std::int64_t page_size{25};
};

struct SortiePage {
  std::size_t total{};
  std::int64_t page{};
  std::int64_t pages{};
  std::int64_t page_size{};
  std::vector<const SortieRow*> rows;
};

[[nodiscard]] SortiePage SelectSorties(const OperationsReport& report, const SortieFilter& filter);

}  // namespace aerodt::solutions::aam::mission

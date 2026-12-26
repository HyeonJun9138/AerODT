#pragma once

// The records of one operating day, read once: what was planned, what was reported, what is known at the moment.
//
// The report, the pads, the waits, the comparison with the plan and the diagnostics are all taken from this one document, and
// while somebody looks at the analysis the whole day is evaluated again every few seconds. So it is read once, into rows that
// know their times as numbers and their flight as a position in the plan, and all evaluations share these rows.
//
// The records themselves are shared and never change. Whoever keeps the history of a running day copies its pointers while it
// holds the day, lets the day go on, and evaluates afterwards:
//
//   OperationsRecords records = ...;                  // of a stored day, or of one that is being flown: operations_capture.hpp
//   const auto day = std::make_shared<const OperationsDay>(std::move(records));
//   const OperationsReport report = BuildReport(day);  // operations_analysis.hpp
//   const Diagnostics diagnostics(day);                // operations_diagnostics.hpp

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"

namespace aerodt::solutions::aam::mission {

using SharedRecord = std::shared_ptr<const foundation::records::Json>;

// A value is there, but of a kind nothing can be calculated from: a text where a number is needed. Python sees a TypeError.
class WrongKind : public std::invalid_argument {
 public:
  using std::invalid_argument::invalid_argument;
};

// The day as the session hands it over.
struct OperationsRecords {
  foundation::records::Json::Record meta;  // observed_s, start_s, planned_end_s, engine, legacy ...
  std::vector<SharedRecord> plans;
  std::vector<SharedRecord> events;
  foundation::records::Json facilities = foundation::records::Json::Object();  // name by vertiport
  // Null when the document has none.
  foundation::records::Json active;          // hold_s, phase, failed by flight
  foundation::records::Json energy_current;  // the latest state of the battery by flight
  foundation::records::Json fatos;           // pads by vertiport: id, role
  foundation::records::Json planning_context;
  foundation::records::Json energy_models;  // what the batteries are calculated with, by class of cabin; only stored

  // The document as it is stored.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One flight of the plan.
struct PlannedSortie {
  // What the row says, as it says it; nullptr where it says nothing.
  struct Members {
    const foundation::records::Json* flight_id{};
    const foundation::records::Json* aircraft_id{};
    const foundation::records::Json* origin{};
    const foundation::records::Json* destination{};
    const foundation::records::Json* origin_name{};
    const foundation::records::Json* destination_name{};
    const foundation::records::Json* seats{};
    const foundation::records::Json* passengers{};
    const foundation::records::Json* off_block_s{};
    const foundation::records::Json* touchdown_s{};
    const foundation::records::Json* in_block_s{};
    const foundation::records::Json* turnaround_s{};
    const foundation::records::Json* departure_stand{};
    const foundation::records::Json* arrival_stand{};
    const foundation::records::Json* departure_fato{};
    const foundation::records::Json* arrival_fato{};
    const foundation::records::Json* manual{};
  };

  SharedRecord record;
  Members raw;
  // These four are always there, as texts.
  std::string_view flight_id;
  std::string_view aircraft_id;
  std::string_view origin;
  std::string_view destination;
  // Finite numbers. Anything else that stands there is not a time and counts as not known.
  std::optional<foundation::records::Number> off_block_s;
  std::optional<foundation::records::Number> touchdown_s;
  std::optional<foundation::records::Number> in_block_s;
  std::optional<foundation::records::Number> turnaround_s;
  std::uint32_t flight{};  // its place among OperationsDay::Flights

  // Throws MissingField without one of the four texts, WrongKind when one is something else.
  [[nodiscard]] static PlannedSortie FromRecord(SharedRecord record);
};

enum class EventKind : std::uint8_t {
  kOther,  // reported, but nothing here asks for it: see raw.kind
  kOffBlock,
  kTakeoff,
  kTouchdown,
  kInBlock,
  kPilotFailed,
  kCancelled,
  kHold,
  kHoldReleased,
  kPsuDecision,
  kGroundDecision,
  kArrivalRequest,
  kBatteryLow,
  kBatteryCritical,
  kBatteryDepleted,
};
inline constexpr std::size_t kEventKinds = 15;
// As the records write it; empty for kOther.
[[nodiscard]] std::string_view NameOf(EventKind kind);

// One thing that was reported.
struct RecordedEvent {
  static constexpr std::uint32_t kNoFlight = 0xFFFFFFFF;

  // What the event says, as it says it; nullptr where it says nothing. An event that is not an object says nothing at all.
  struct Members {
    const foundation::records::Json* event_sequence{};
    const foundation::records::Json* time_s{};
    const foundation::records::Json* kind{};
    const foundation::records::Json* flight_id{};
    const foundation::records::Json* node{};
    const foundation::records::Json* outcome{};
    const foundation::records::Json* action{};
    const foundation::records::Json* reason{};
    const foundation::records::Json* blockers{};
    const foundation::records::Json* vertiport{};
    const foundation::records::Json* fato{};
    const foundation::records::Json* departure_fato{};
    const foundation::records::Json* arrival_fato{};
    const foundation::records::Json* stand{};
    const foundation::records::Json* sequence{};
    const foundation::records::Json* seconds{};
    const foundation::records::Json* hold_s{};
    const foundation::records::Json* energy{};
    const foundation::records::Json* manual{};
    const foundation::records::Json* source{};
  };

  SharedRecord record;
  Members raw;
  EventKind kind{EventKind::kOther};
  std::uint32_t flight{kNoFlight};  // its place among OperationsDay::Flights, when the plan has it
  std::optional<foundation::records::Number> time_s;  // a finite number

  [[nodiscard]] static RecordedEvent FromRecord(SharedRecord record);
};

class OperationsDay {
 public:
  explicit OperationsDay(OperationsRecords records);
  OperationsDay(const OperationsDay&) = delete;  // the rows point into the records
  OperationsDay& operator=(const OperationsDay&) = delete;

  [[nodiscard]] const OperationsRecords& Records() const { return records_; }
  // The rows of the plan and the events, in the order they were handed over.
  [[nodiscard]] std::span<const PlannedSortie> Plans() const { return plans_; }
  [[nodiscard]] std::span<const RecordedEvent> Events() const { return events_; }
  // Every flight once, in the order of the plan. Of two rows with one identifier the later one counts.
  [[nodiscard]] std::span<const PlannedSortie* const> Flights() const { return flights_; }
  [[nodiscard]] std::optional<std::uint32_t> Find(std::string_view flight_id) const;
  // Everything reported about a flight at a time that is a number, by time; at the same time in the order of the reports.
  [[nodiscard]] std::span<const RecordedEvent* const> EventsOf(std::uint32_t flight) const {
    return std::span(timeline_).subspan(first_of_[flight], first_of_[flight + 1] - first_of_[flight]);
  }
  // A running engine numbers its events 1, 2, 3 and so on. Where every event has a higher number than the one before, none is
  // there twice, no two claim one number and none is without a place, so nobody has to look for that.
  [[nodiscard]] bool NumberedInOrder() const { return numbered_in_order_; }
  // Events that are no object, or name their flight, their kind or their number with a list or an object that is not empty.
  [[nodiscard]] std::span<const RecordedEvent* const> UnreadableEvents() const { return unreadable_; }

 private:
  OperationsRecords records_;
  std::vector<PlannedSortie> plans_;
  std::vector<const PlannedSortie*> flights_;
  std::unordered_map<std::string_view, std::uint32_t> flight_of_;
  std::vector<RecordedEvent> events_;
  std::vector<const RecordedEvent*> timeline_;  // of flight 0, then of flight 1 ...
  std::vector<std::size_t> first_of_;
  std::vector<const RecordedEvent*> unreadable_;
  bool numbered_in_order_{true};
};

// A finite number, whole or not; nothing for anything else, true and false included.
[[nodiscard]] std::optional<foundation::records::Number> FiniteNumber(const foundation::records::Json* value);
// The object, or the list, that has to stand there. Anything else throws WrongKind, which says `what` it should have been.
[[nodiscard]] const foundation::records::Json::Record& RecordOf(const foundation::records::Json& value, const char* what);
[[nodiscard]] const foundation::records::Json::List& ListOf(const foundation::records::Json& value, const char* what);
// Python's truth of a member that may be missing.
[[nodiscard]] inline bool Truthy(const foundation::records::Json* value) { return value && value->Truthy(); }
// True when the member is this text.
[[nodiscard]] inline bool Is(const foundation::records::Json* value, std::string_view text) {
  return value && value->IsText() && value->AsText() == text;
}
// True when two members say the same; one that is missing says as much as null.
[[nodiscard]] bool Same(const foundation::records::Json* a, const foundation::records::Json* b);
// For tables whose keys are members: 6 and 6.0 are one key. A list or an object throws WrongKind, nothing is found by one.
struct MemberHash {
  std::size_t operator()(const foundation::records::Json* value) const;
};
struct MemberEqual {
  bool operator()(const foundation::records::Json* a, const foundation::records::Json* b) const { return a == b || Same(a, b); }
};
// The member as a record of its own; null when it is missing.
[[nodiscard]] inline foundation::records::Json Said(const foundation::records::Json* value) {
  return value ? *value : foundation::records::Json();
}

}  // namespace aerodt::solutions::aam::mission

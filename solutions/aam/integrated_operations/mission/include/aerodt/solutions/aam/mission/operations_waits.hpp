#pragma once

// How long every flight was told to wait, why, and before which pad.
//
// Read-only instruction intervals: they are not pad occupancy and not causal loss. The instructions are looked at strictly
// first (OperationsFacts): what is there twice, claims a number that is taken or has no place in the order of its time is left
// out and counted, so that no wait depends on the order in which an old record was put together.

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/solutions/aam/mission/operations_day.hpp"
#include "aerodt/solutions/aam/mission/operations_statistics.hpp"

namespace aerodt::solutions::aam::mission {

// What was found wrong with the records of a day.
struct FactsQuality {
  struct Issue {
    std::string_view code;
    std::vector<std::string> flight_ids;  // in order, every one once
  };
  std::vector<std::pair<std::string_view, std::size_t>> counts;  // by code, the one found first in front
  std::vector<Issue> issues;                                     // the first hundred
  std::vector<bool> affected;                                    // by flight: something about it was left out
  std::vector<std::string_view> affected_flights;                // the same by name, in order
  bool legacy{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The instructions and milestones of a day that can be relied on.
class OperationsFacts {
 public:
  // Throws std::invalid_argument when the day does not say until when it was observed.
  explicit OperationsFacts(std::shared_ptr<const OperationsDay> day);

  [[nodiscard]] const OperationsDay& Day() const { return *day_; }
  [[nodiscard]] const std::shared_ptr<const OperationsDay>& SharedDay() const { return day_; }
  [[nodiscard]] const foundation::records::Number& Now() const { return now_s_; }
  [[nodiscard]] const FactsQuality& Quality() const { return quality_; }
  // By time, then by number.
  [[nodiscard]] std::span<const RecordedEvent* const> EventsOf(std::uint32_t flight) const {
    return std::span(events_).subspan(first_of_[flight], first_of_[flight + 1] - first_of_[flight]);
  }

 private:
  std::shared_ptr<const OperationsDay> day_;
  foundation::records::Number now_s_;
  FactsQuality quality_;
  std::vector<const RecordedEvent*> events_;  // of flight 0, then of flight 1 ...
  std::vector<std::size_t> first_of_;
};

// In the order of their names, in which they are listed.
enum class WaitCause : std::uint8_t {
  kAirborneHold,
  kArrivalStand,
  kCharging,
  kDestinationAdmission,
  kGroundConflict,
  kPadOccupancy,
  kSlotSequence,
  kTerminalProtection,
  kTrafficSeparation,
  kUnknown,
};
inline constexpr std::size_t kWaitCauses = 10;
[[nodiscard]] std::string_view NameOf(WaitCause cause);

class WaitCauses {
 public:
  WaitCauses() = default;
  WaitCauses(WaitCause cause) { Add(cause); }
  void Add(WaitCause cause) { bits_ |= 1u << static_cast<unsigned>(cause); }
  void Add(const WaitCauses& others) { bits_ |= others.bits_; }
  [[nodiscard]] bool Contains(WaitCause cause) const { return (bits_ >> static_cast<unsigned>(cause) & 1u) != 0; }
  [[nodiscard]] bool Empty() const { return bits_ == 0; }
  [[nodiscard]] std::size_t Count() const;
  [[nodiscard]] WaitCause First() const;
  [[nodiscard]] foundation::records::Json ToRecord() const;

 private:
  std::uint32_t bits_{};
};
// Structured reasons of the blockers come first; the texts of older records are only looked at without them.
[[nodiscard]] WaitCauses CausesOf(const RecordedEvent& event);
// The members of an instruction that show where a statement comes from.
[[nodiscard]] foundation::records::Json EvidenceOf(const RecordedEvent& event);

// A stretch of time in which the same instructions to wait were open.
struct WaitInterval {
  enum class Phase : std::uint8_t { kPredeparture, kDepartureGround, kAirborne, kArrivalGround };
  // Whether one reason was recorded for all of it, several, or whether only the last of several instructions is known.
  enum class Attribution : std::uint8_t { kRecorded, kLastInstruction, kMixed };
  enum class End : std::uint8_t {
    kTransition,
    kRecordedDuration,
    kReleased,
    kCancelled,
    kPilotFailed,
    kOffBlock,
    kTakeoff,
    kTouchdown,
    kInBlock,
    kObservedCutoff,
  };

  foundation::records::Number start_s;
  foundation::records::Number end_s;
  Phase phase{Phase::kPredeparture};
  WaitCauses causes;
  Attribution attribution{Attribution::kRecorded};
  End end{End::kTransition};
  std::vector<const RecordedEvent*> evidence;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One wait for the airspace above a pad, by the older definition: from the first refusal of a terminal node to the next answer
// of the same node, whatever happened in between.
struct TerminalWait {
  const RecordedEvent* refusal{};
  std::string_view operation;  // "departure" or "arrival"
  foundation::records::Number wait_s;
  bool ongoing{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct SortieWaits {
  const PlannedSortie* plan{};
  std::vector<WaitInterval> intervals;
  foundation::records::Number total_s{0};
  double completed_s{};
  double ongoing_s{};  // the uninterrupted wait that has not ended yet
  std::vector<TerminalWait> terminal_waits;
  std::size_t orphan_releases{};  // of holds nobody had ordered
  bool evidence_uncertain{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Of every flight, in the order of OperationsDay::Flights.
[[nodiscard]] std::vector<SortieWaits> AnalyzeWaits(const OperationsFacts& facts);

struct WaitSummary {
  struct Cause {
    std::string_view code;  // or "mixed"
    double total_s{};
  };
  struct Pad {
    const RecordedEvent* refusal{};  // names the vertiport and the pad
    std::string_view operation;
    foundation::records::Number total_s{0};
    std::size_t affected_sorties{};
    std::size_t affected_aircraft{};
    std::size_t ongoing_sorties{};
    DurationStatistics observed;
    DurationStatistics completed;
  };

  foundation::records::Number total_s{0};
  foundation::records::Number completed_s{0};
  foundation::records::Number ongoing_s{0};
  std::size_t affected_sorties{};
  std::size_t affected_aircraft{};
  std::size_t ongoing_sorties{};
  DurationStatistics observed;
  DurationStatistics completed;  // of flights that do not wait any more
  std::vector<Cause> causes;     // the longest first
  std::vector<Pad> pads;         // the longest first

  // wait_summary, cause_rows, fato_rows
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

[[nodiscard]] WaitSummary SummarizeWaits(std::span<const SortieWaits* const> sorties);

}  // namespace aerodt::solutions::aam::mission

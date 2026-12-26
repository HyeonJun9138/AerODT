#pragma once

// Recorded milestones of every flight against the planned ones, and the same for each route.
//
// It compares, and never calibrates the live planning: which flights would do for that is said with them (FitExclusions).

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/solutions/aam/mission/operations_day.hpp"
#include "aerodt/solutions/aam/mission/operations_statistics.hpp"
#include "aerodt/solutions/aam/mission/operations_waits.hpp"

namespace aerodt::solutions::aam::mission {

// The stretches of a flight that are compared.
enum class FitStretch : std::uint8_t { kOffBlockToTouchdown, kTouchdownToInBlock, kBlock };
inline constexpr std::size_t kFitStretches = 3;
[[nodiscard]] std::string_view NameOf(FitStretch stretch);

// Why a flight says nothing about the normal duration of its route. In the order in which they are listed.
enum class FitExclusion : std::uint8_t {
  kFailedOrCancelled,
  kManual,
  kRecordQuality,
  kRecordedWait,
  kNotNative,
  kMilestoneOrder,
  kFatoReassigned,
};
inline constexpr std::size_t kFitExclusions = 7;

class FitExclusions {
 public:
  constexpr FitExclusions() = default;
  template <typename... Exclusions>
  constexpr explicit FitExclusions(FitExclusion first, Exclusions... others) {
    Add(first);
    (Add(others), ...);
  }
  constexpr void Add(FitExclusion exclusion) { bits_ |= 1u << static_cast<unsigned>(exclusion); }
  [[nodiscard]] constexpr bool Empty() const { return bits_ == 0; }
  [[nodiscard]] constexpr bool AnyOf(const FitExclusions& others) const { return (bits_ & others.bits_) != 0; }
  [[nodiscard]] constexpr bool Contains(FitExclusion exclusion) const { return AnyOf(FitExclusions(exclusion)); }
  [[nodiscard]] foundation::records::Json ToRecord() const;

 private:
  std::uint32_t bits_{};
};

struct StretchFit {
  enum class Status : std::uint8_t { kUnavailable, kScheduled, kOngoing, kCompleted };

  std::optional<foundation::records::Number> planned_s;
  std::optional<foundation::records::Number> actual_s;
  std::optional<foundation::records::Number> delta_s;
  std::optional<foundation::records::Number> elapsed_lower_bound_s;  // of a stretch that has not ended
  Status status{Status::kUnavailable};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The flight an aircraft flew before, and what its delay took from the time between the two.
struct FlightConnection {
  const PlannedSortie* previous{};
  const PlannedSortie* next{};
  std::optional<foundation::records::Number> planned_margin_s;
  std::optional<foundation::records::Number> arrival_overlap_lower_bound_s;
  std::optional<foundation::records::Number> previous_in_block_s;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct SortieFit {
  const PlannedSortie* plan{};
  std::array<StretchFit, kFitStretches> stretches;
  std::optional<FlightConnection> connection;
  FitExclusions exclusions;
  std::optional<foundation::records::Number> departure_delay_s;
  bool milestone_order_invalid{};
  std::vector<const RecordedEvent*> evidence;

  [[nodiscard]] const StretchFit& Of(FitStretch stretch) const { return stretches[static_cast<std::size_t>(stretch)]; }
  [[nodiscard]] foundation::records::Json EvidenceToRecord(std::size_t event) const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Of every flight, in the order of OperationsDay::Flights, as `waits` are.
[[nodiscard]] std::vector<SortieFit> AnalyzePlanFit(const OperationsFacts& facts, std::span<const SortieWaits> waits);

struct PlanFitSummary {
  struct Stretch {
    DurationStatistics actual;
    DurationStatistics delta;
    DurationStatistics planned;
    std::size_t ongoing_sorties{};
    std::size_t scheduled_sorties{};
    std::size_t missing_sorties{};
  };
  // The flights of one route with one number of seats.
  struct Group {
    std::string_view origin;
    std::string_view destination;
    const foundation::records::Json* seats{};
    std::vector<const SortieFit*> members;
    std::array<Stretch, kFitStretches> stretches;
    std::size_t excluded_sorties{};

    [[nodiscard]] foundation::records::Json ToRecord() const;
  };

  std::vector<Group> groups;  // in the order in which the flights name them
  std::vector<const FlightConnection*> connections;
  std::size_t selected_sorties{};
  std::size_t quality_limited_sorties{};
  std::size_t excluded_sorties{};
  bool provisional{};  // some of the flights are still under way

  // `most_rows` cuts the groups and the connections and says how many there are.
  [[nodiscard]] foundation::records::Json ToRecord(std::optional<std::size_t> most_rows = std::nullopt) const;
};

// Fewer flights than this say nothing about a route.
inline constexpr int kMinimumSampleSorties = 5;

[[nodiscard]] PlanFitSummary SummarizePlanFit(std::span<const SortieFit* const> sorties);

}  // namespace aerodt::solutions::aam::mission

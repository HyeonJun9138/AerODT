#pragma once

// What every pad was used for, and why flights were told to wait. Only recorded facts count, never forecast slots.

#include <cstddef>
#include <span>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/mission/operations_day.hpp"

namespace aerodt::solutions::aam::mission {

struct SortieRow;  // operations_analysis.hpp

// One pad (FATO) of one vertiport.
struct PadUse {
  // As the day names them.
  foundation::records::Json vertiport;
  foundation::records::Json fato;
  foundation::records::Json role{"unknown"};
  std::size_t planned_departures{};
  std::size_t planned_arrivals{};
  std::size_t takeoffs{};
  std::size_t landings{};
  std::size_t assigned_departures{};
  std::size_t assigned_arrivals{};
  double terminal_wait_s{};  // from the first refusal of the terminal airspace to the answer
  double protected_s{};      // from its grant to its release; the pad itself may be free in that time
  std::size_t hold_decisions{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct HoldReason {
  foundation::records::Json reason;
  std::size_t count{};
};

struct DecisionSummary {
  std::vector<PadUse> pads;
  std::size_t total{};
  std::size_t fato_reassignments{};
  std::vector<HoldReason> hold_reasons;      // the most frequent first
  std::vector<const RecordedEvent*> recent;  // the latest first, at most 150

  [[nodiscard]] foundation::records::Json PadsToRecord() const;
  [[nodiscard]] foundation::records::Json DecisionsToRecord() const;
};

// Pads appear in the order in which the day names them first: its own list, then flight by flight.
[[nodiscard]] DecisionSummary SummarizeDecisions(const OperationsRecords& records, std::span<const SortieRow> sorties);

}  // namespace aerodt::solutions::aam::mission

#pragma once

// What a day teaches afterwards: how long flights waited and why, how they compare with the plan, and what follows from that,
// each statement with the records behind it. Never an authority to change a plan.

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
#include "aerodt/solutions/aam/mission/operations_plan_fit.hpp"
#include "aerodt/solutions/aam/mission/operations_waits.hpp"

namespace aerodt::solutions::aam::mission {

// Which flights a person looks at. Empty texts choose nothing.
struct DiagnosticsFilter {
  std::string vertiport;  // where a flight begins or ends
  std::string aircraft;
  std::string origin;
  std::string destination;
  std::optional<foundation::records::Number> seats;
  // Of the findings.
  std::int64_t page{1};
  std::int64_t page_size{25};
};

struct Finding {
  // Recorded, inferred from a sample, or not decidable from what is recorded.
  enum class Level : std::uint8_t { kObserved, kHypothesis, kInsufficient };

  std::string id;  // the same for the same statement about the same flights of the same scenario
  std::string_view code;
  Level level{Level::kObserved};
  std::string_view title;
  std::string detail;
  std::string_view next_check;
  std::vector<std::string_view> flight_ids;         // the first twenty
  std::size_t affected_sorties{};                   // all of them
  std::vector<foundation::records::Json> evidence;  // the first twenty records

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The evaluation of the flights a filter leaves.
struct DiagnosticsSelection {
  std::size_t sorties{};
  WaitSummary waits;
  PlanFitSummary fit;
  std::vector<Finding> findings;
};

// A day, evaluated. It keeps the day it was made of, and does not change any more.
class Diagnostics {
 public:
  // Throws std::invalid_argument when the day does not say until when it was observed.
  explicit Diagnostics(std::shared_ptr<const OperationsDay> day);

  // What the day says about itself, the rules of the evaluation, and `snapshot_id`: the identity of everything it was made of.
  // Plans count for it, not only events, because editing a saved day has to change its identity.
  [[nodiscard]] const OperationsFacts& Facts() const { return facts_; }
  // Of every flight, in the order of OperationsDay::Flights.
  [[nodiscard]] std::span<const SortieWaits> Waits() const { return waits_; }
  [[nodiscard]] std::span<const SortieFit> Fits() const { return fits_; }

  [[nodiscard]] DiagnosticsSelection Select(const DiagnosticsFilter& filter) const;

  // meta, quality, facilities, planning_context
  [[nodiscard]] foundation::records::Json ToRecord() const;
  // One page of findings with the sums behind them. Of long tables the first hundred rows are shown and all are counted.
  [[nodiscard]] foundation::records::Json PageToRecord(const DiagnosticsFilter& filter) const;
  // Everything about one flight; nothing when the plan does not have it.
  [[nodiscard]] std::optional<foundation::records::Json> SortieToRecord(std::string_view flight_id) const;
  // All findings and all rows, as the text of a file. A number JSON has no word for throws std::invalid_argument.
  [[nodiscard]] std::string ExportText(const DiagnosticsFilter& filter) const;

 private:
  [[nodiscard]] foundation::records::Json Answer(const DiagnosticsSelection& selection, foundation::records::Json fit,
                                                 foundation::records::Json findings,
                                                 foundation::records::Json pagination) const;

  OperationsFacts facts_;
  std::vector<SortieWaits> waits_;
  std::vector<SortieFit> fits_;
  foundation::records::Json::Record meta_;
};

}  // namespace aerodt::solutions::aam::mission

#pragma once

// When one pad is busy, and the first moment after a given time that it is not.

#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {

// What a flight needs a pad for: `kArrival` or `kDeparture`.
using PadOperation = models::TerminalOperation;
[[nodiscard]] std::string_view NameOf(PadOperation operation);  // "arrival"
// Throws std::invalid_argument for any other name.
[[nodiscard]] PadOperation PadOperationOf(std::string_view name);

// The numbers of one traffic manager (PSU), shared by its pads. An operator may move them during a run; nothing here checks
// them, the ranges belong to the chart that offers them.
struct Tuning {
  // One landing per pad per this long. A vertical landing plus the roll-off to the taxiway is what the pad is busy for, and
  // the next arrival cannot start its own descent onto it until that is done.
  double landing_separation_s{90.0};
  // A departure needs the pad for less time; it leaves on the vertical.
  double departure_separation_s{60.0};
  // A pad that takes both leaves this much between a landing and a departure.
  double mixed_separation_s{75.0};
  // A hold shorter than this is not worth leaving the corridor for: the aircraft simply flies the approach slower.
  double minimum_hold_s{20.0};
  // Nobody holds forever. Past this the flight is a diversion candidate.
  double maximum_hold_s{1800.0};
  // What an arrival waits when every stand on the deck is occupied: a look-again interval, because nobody knows when one frees.
  double stand_wait_s{120.0};
  bool reassign_stand{true};
  // A hand-flown aircraft books its pad before the automatic ones that are also still waiting. It never displaces an approach
  // already committed, and separation is unchanged: the most it can cost anyone else is one slot.
  bool manual_arrival_priority{false};
  // How far the sequencer's own answer must move before the pilot is told their approach time has changed.
  double eat_revision_s{20.0};
  contracts::ArrivalSequencePolicy arrival_sequence_policy{contracts::ArrivalSequencePolicy::kBalanced};
};

struct PadSlot {
  double start_s{};
  double end_s{};
  std::string flight_id;
  PadOperation operation{PadOperation::kArrival};
};

// An operation that really began, whatever was booked.
struct ObservedOperation {
  double start_s{};
  std::string flight_id;
  PadOperation operation{PadOperation::kArrival};
};

class PadTimeline {
 public:
  explicit PadTimeline(std::shared_ptr<const Tuning> tuning, std::string id = {})
      : id(std::move(id)), tuning_(std::move(tuning)) {}

  // From the start of one operation to the start of the next.
  [[nodiscard]] double Separation(PadOperation before, PadOperation after) const;

  // The first time at or after `wanted_s` this pad is free for `duration_s`. What `exclude` has booked does not count.
  //
  // A slot already is the time the pad is busy for, so the next operation starts when it ends rather than a separation after
  // that: counting both would put three minutes between two landings that need ninety seconds. The one case where the end is
  // not enough is a different kind of operation following: a landing behind a departure needs longer than the departure
  // occupied the pad for, so the gap is measured from the earlier operation's start as well.
  [[nodiscard]] double Earliest(double wanted_s, PadOperation operation, double duration_s,
                                std::optional<std::string_view> exclude = std::nullopt) const;

  void Hold(double start_s, double duration_s, const std::string& flight_id, PadOperation operation);
  // Everything the flight has booked here, or only its arrival or departure.
  void Release(std::string_view flight_id, std::optional<PadOperation> operation = std::nullopt);

  [[nodiscard]] const std::shared_ptr<const Tuning>& SharedTuning() const { return tuning_; }

  std::string id;  // "VP001:F1", for whoever looks at it
  std::vector<ObservedOperation> observed;
  std::vector<PadSlot> slots;  // by start time; of two that start together the one booked first comes first

 private:
  std::shared_ptr<const Tuning> tuning_;
};

}  // namespace aerodt::engine::simulation

#pragma once

// Bounded past feature samples of a few aircraft. No ownership of current simulation state.
//
// The learned forecast wants 25 evenly spaced rows of the last seconds; the samples come whenever somebody looked. This
// keeps the accepted samples of each aircraft and interpolates between them - only what was observed, nothing is
// extrapolated.
//
// `Context` says which flight a sample belongs to (run, mission, continuity ...): with another one the history of that
// aircraft begins again. `Target` is what the pilot was flying to. Both are only compared.

#include <array>
#include <cmath>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <iterator>
#include <list>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace aerodt::data::simulation {

// The rows of intelligence/prediction/uam/uam_features.hpp.
inline constexpr std::size_t kHistoryWidth = 21;
using HistoryRow = std::array<double, kHistoryWidth>;

struct HistoryLimits {
  std::size_t max_entities{8};
  std::size_t max_samples{240};
  double retention_s{40};
  double max_gap_s{2.5};
};

struct HistorySample {
  double time_s{};
  HistoryRow values{};
  // The pilot flew to another target than at the sample before this one.
  bool new_target{false};
};

struct HistoryWindow {
  // Nothing while the history is too short or has a hole; `reason` then says so, for the page.
  std::optional<std::vector<HistoryRow>> rows;
  double history_s{};
  double available_history_s{};
  std::string reason;
};

// `steps` rows, `step_s` apart, the last one at `end_s`, each between the two samples around it.
[[nodiscard]] HistoryWindow WindowOf(const std::deque<HistorySample>& samples, double end_s, double step_s, int steps,
                                     double max_gap_s);
[[nodiscard]] bool IsFinite(const HistoryRow& values);

template <std::equality_comparable Context, std::equality_comparable Target>
class PredictionHistory {
 public:
  struct Entry {
    std::string entity_id;
    Context context;
    std::deque<HistorySample> samples;
    std::deque<Target> targets;  // one for each sample
  };

  explicit PredictionHistory(HistoryLimits limits = {}) : limits_(limits) {}

  void Clear() { entries_.clear(); }

  // The entry of this aircraft when it is on this flight. Its last sample is the latest one.
  [[nodiscard]] const Entry* Find(std::string_view entity_id, const Context& context) const {
    const auto found = Locate(entity_id);
    return found != entries_.end() && found->context == context ? &*found : nullptr;
  }

  // False when the sample is not kept: not finite, or at the time of the last one. Going back in time begins again.
  bool Append(std::string_view entity_id, const Context& context, double time_s, const HistoryRow& values, Target target) {
    if (!std::isfinite(time_s) || !IsFinite(values)) return false;
    auto entry = Locate(entity_id);
    if (entry == entries_.end()) {
      entry = entries_.insert(entries_.end(), Entry{std::string(entity_id), context, {}, {}});
    } else if (!(entry->context == context) || (!entry->samples.empty() && time_s < entry->samples.back().time_s)) {
      *entry = Entry{std::string(entity_id), context, {}, {}};
    }
    auto& [id, held, samples, targets] = *entry;
    if (!samples.empty() && time_s == samples.back().time_s) return false;
    // Keep the latest endpoint in each fixed 0.2 s bin. Even dense reads cannot displace a 28.8 s window; current state
    // remains owned by the running day.
    if (!samples.empty() && std::floor(time_s / .2) == std::floor(samples.back().time_s / .2)) {
      samples.pop_back();
      targets.pop_back();
    }
    const bool new_target = !targets.empty() && !(targets.back() == target);
    samples.push_back({time_s, values, new_target});
    targets.push_back(std::move(target));
    if (samples.size() > limits_.max_samples) DropFirst(*entry);
    entries_.splice(entries_.end(), entries_, entry);  // the one used last is the last to go
    while (samples.size() > 2 && samples[1].time_s < time_s - limits_.retention_s) DropFirst(*entry);
    while (entries_.size() > limits_.max_entities) entries_.pop_front();
    return true;
  }

  [[nodiscard]] HistoryWindow Window(std::string_view entity_id, const Context& context, double end_s, double step_s,
                                     int steps = 25) const {
    static const std::deque<HistorySample> kNone;
    const Entry* const entry = Find(entity_id, context);
    return WindowOf(entry ? entry->samples : kNone, end_s, step_s, steps, limits_.max_gap_s);
  }

  // The aircraft, the one used last at the end.
  [[nodiscard]] const std::list<Entry>& Entries() const { return entries_; }

 private:
  static void DropFirst(Entry& entry) {
    entry.samples.pop_front();
    entry.targets.pop_front();
  }
  auto Locate(std::string_view entity_id) {
    auto at = entries_.begin();
    while (at != entries_.end() && at->entity_id != entity_id) ++at;
    return at;
  }
  auto Locate(std::string_view entity_id) const {
    auto at = entries_.begin();
    while (at != entries_.end() && at->entity_id != entity_id) ++at;
    return at;
  }

  HistoryLimits limits_;
  std::list<Entry> entries_;  // a handful
};

// An externally flown aircraft on one flight, as its receiver tells flights apart.
struct ReceivedFlight {
  std::string process_id;
  std::string mission_id;
  std::int64_t continuity{};
  friend bool operator==(const ReceivedFlight&, const ReceivedFlight&) = default;
};
// The leg of its route it flies.
struct ReceivedTarget {
  std::int64_t index{};
  std::array<double, 3> start{};
  std::array<double, 3> end{};
  double speed_mps{};
  friend bool operator==(const ReceivedTarget&, const ReceivedTarget&) = default;
};
using ReceivedFlightHistory = PredictionHistory<ReceivedFlight, ReceivedTarget>;

}  // namespace aerodt::data::simulation

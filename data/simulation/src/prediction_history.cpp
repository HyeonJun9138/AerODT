#include "aerodt/data/simulation/prediction_history.hpp"

#include <algorithm>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::data::simulation {

using foundation::numeric::FixedText;
using foundation::numeric::FloorModulo;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

namespace {

// Of a row: roll, pitch and yaw turn the shorter way round.
constexpr bool IsAngle(std::size_t index) { return index >= 4 && index <= 6; }
// Of a row: what describes the target. A changed target is discrete, not a waypoint between two legs.
constexpr std::size_t kFirstOfTarget = 16;

double ShorterTurn(double degrees) { return FloorModulo(degrees + 180, 360.0) - 180; }

// `new_target`: the pilot's target changed between the two samples.
HistoryRow Between(const HistorySample& before, const HistorySample& after, bool new_target, double share) {
  HistoryRow row{};
  for (std::size_t i = 0; i < row.size(); ++i) {
    const double x = before.values[i];
    const double y = after.values[i];
    if (i >= kFirstOfTarget && new_target) {
      row[i] = share < .5 ? x : y;
    } else if (IsAngle(i)) {
      row[i] = ShorterTurn(x + ShorterTurn(y - x) * share);
    } else {
      row[i] = x + (y - x) * share;
    }
  }
  return row;
}

}  // namespace

bool IsFinite(const HistoryRow& values) {
  return std::all_of(values.begin(), values.end(), [](double value) { return std::isfinite(value); });
}

HistoryWindow WindowOf(const std::deque<HistorySample>& samples, double end_s, double step_s, int steps, double max_gap_s) {
  HistoryWindow window;
  const double required = (steps - 1) * step_s;
  window.history_s = required;
  if (!samples.empty()) {
    window.available_history_s = MaxOf(0, MinOf(end_s, samples.back().time_s) - samples.front().time_s);
  }
  window.reason = "입력 이력 준비 중 (" + FixedText(MinOf(window.available_history_s, required), 1) + "/" +
                  FixedText(required, 1) + "초)";
  if (samples.empty() || samples.front().time_s > end_s - required + 1e-6 || samples.back().time_s < end_s - 1e-6) {
    return window;
  }
  std::vector<HistoryRow> rows;
  rows.reserve(static_cast<std::size_t>(std::max(steps, 0)));
  std::size_t at = 0;
  for (int n = 0; n < steps; ++n) {
    const double moment = end_s - required + n * step_s;
    while (at + 2 < samples.size() && samples[at + 1].time_s < moment - 1e-7) ++at;
    // With a single sample both are the same one.
    const bool is_single = at + 1 == samples.size();
    const HistorySample& before = samples[at];
    const HistorySample& after = is_single ? before : samples[at + 1];
    const double gap = after.time_s - before.time_s;
    if (gap > max_gap_s) {
      window.reason = "입력 이력 간격이 너무 큽니다. 연속 표본을 다시 모으는 중입니다.";
      return window;
    }
    const double share = gap == 0 ? 0.0 : MinOf(1, MaxOf(0, (moment - before.time_s) / gap));
    rows.push_back(Between(before, after, !is_single && after.new_target, share));
  }
  window.rows = std::move(rows);
  window.reason.clear();
  return window;
}

}  // namespace aerodt::data::simulation

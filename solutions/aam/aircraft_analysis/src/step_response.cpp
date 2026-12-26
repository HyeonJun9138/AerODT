#include "aerodt/solutions/aam/aircraft_analysis/step_response.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>

namespace aerodt::solutions::aam::aircraft_analysis {

using foundation::records::Json;

std::optional<StepResponse> ReadStep(std::span<const SceneMeasure::PlotPoint> curve) {
  std::size_t first = 1;
  while (first < curve.size() && curve[first].target == curve[first - 1].target) ++first;
  if (first >= curve.size()) return std::nullopt;
  std::size_t end = first + 1;
  while (end < curve.size() && curve[end].target == curve[first].target) ++end;

  const double before = curve[first - 1].target, change = curve[first].target - before;
  StepResponse answer{.command_s = curve[first - 1].time_s, .change = change};
  const auto reached = [&](std::size_t i) { return (curve[i].flown - before) / change; };
  // When the curve passes `share` between the samples i - 1 and i, counted from the command.
  const auto passes = [&](std::size_t i, double share) {
    const double a = reached(i - 1), b = reached(i);
    const double part = b == a ? 1. : std::clamp((share - a) / (b - a), 0., 1.);
    return curve[i - 1].time_s + part * (curve[i].time_s - curve[i - 1].time_s) - answer.command_s;
  };

  std::optional<std::size_t> last_outside;
  for (std::size_t i = first; i < end; ++i) {
    const double share = reached(i);
    if (!answer.rise_s && share >= kArrivedShare) answer.rise_s = passes(i, kArrivedShare);
    answer.overshoot_share = std::max(answer.overshoot_share, share - 1.);
    if (std::fabs(share - 1.) > kSettledWithin) last_outside = i;
  }
  if (last_outside && *last_outside + 1 < end) {
    const double edge = reached(*last_outside) > 1. ? 1. + kSettledWithin : 1. - kSettledWithin;
    answer.settling_s = passes(*last_outside + 1, edge);
  } else if (!last_outside) {
    answer.settling_s = passes(first, 1. - kSettledWithin);
  }
  return answer;
}

Json StepResponse::ToRecord() const {
  const auto or_null = [](const std::optional<double>& value) { return value ? Json(*value) : Json(); };
  return Json::Object({{"command_s", command_s},
                       {"change", change},
                       {"rise_s", or_null(rise_s)},
                       {"overshoot_pct", 100. * overshoot_share},
                       {"settling_s", or_null(settling_s)}});
}

}  // namespace aerodt::solutions::aam::aircraft_analysis

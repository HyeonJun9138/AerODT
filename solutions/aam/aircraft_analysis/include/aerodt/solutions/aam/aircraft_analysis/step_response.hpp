#pragma once

// How an aircraft answers a commanded step, read off the flown curve the way a control engineer reads it: how soon it gets
// there, how far it shoots past and how long it takes to stay.
//
//   const auto answer = ReadStep(Measure(run, cruise_mps).plot);
//   if (answer) answer->overshoot_share;

#include <optional>
#include <span>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/tuning.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

inline constexpr double kArrivedShare = .9;    // of the commanded change: the answer has arrived
inline constexpr double kSettledWithin = .05;  // of the commanded change, on either side of the new target

struct StepResponse {
  double command_s{};                 // on the clock of the curve
  double change{};                    // what was commanded, with its sign
  std::optional<double> rise_s{};     // from the command until it has arrived for the first time
  double overshoot_share{};           // the farthest beyond the new target, of the change
  std::optional<double> settling_s{}; // from the command until it stays; nothing when the next command comes first

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The first change of the target, read until the target changes again. Between two samples the curve runs straight.
// Nothing where the target never changes.
[[nodiscard]] std::optional<StepResponse> ReadStep(std::span<const SceneMeasure::PlotPoint> curve);

}  // namespace aerodt::solutions::aam::aircraft_analysis

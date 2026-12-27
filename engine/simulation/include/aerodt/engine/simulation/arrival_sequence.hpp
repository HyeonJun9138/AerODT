#pragma once

// Compare feasible touchdown sequences for one FATO using current arrival observations.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <vector>

#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/pad_timeline.hpp"

namespace aerodt::engine::simulation {

// The battery of an arrival as far as the order of landing needs it.
struct ArrivalBattery {
  double direct_pct{};  // at touchdown when there is no wait
  double burn_pct_per_s{};
  double reserve_pct{};
  double critical_pct{};
};
// Nothing when a number is missing or cannot be.
[[nodiscard]] std::optional<ArrivalBattery> BatteryOf(const contracts::ArrivalObservation& observed);
// `otherwise` when it is missing, not finite or negative.
[[nodiscard]] double DurationOr(const std::optional<double>& seconds, double otherwise);

// What the order of landing depends on: the arrival as it is observed now, and what its permit says.
struct WaitingArrival {
  const contracts::ArrivalObservation* observed{};
  std::int64_t sequence{};  // the number the pilot was given, one of a kind at its vertiport
  double requested_s{};
  double wanted_s{};                  // the first touchdown it asked for
  std::optional<double> cleared_s{};  // the slot it has at present
  std::optional<double> approach_started_s{};
  std::optional<double> final_authorized_s{};
  std::optional<contracts::ArrivalSequencePolicy> forecast_policy{};  // of the forecast it was given last
};

struct PlannedArrival {
  std::size_t arrival{};  // its place in the queue that was asked about
  double slot_s{};
  contracts::ArrivalForecast forecast;
};

// Who touches down when on one pad, in the order of landing.
//
// Grants and uncontested openings are kept, alternatives are compared only among pending arrivals. The queue comes in the
// order of committed approaches, manual priority and arrival times, which stands when there is nothing to compare: the policy
// is `kEta`, a battery is not known, or a person flies one of them and has priority. `occupied_until_s` is when the last
// aircraft that touched down has left the pad.
[[nodiscard]] std::vector<PlannedArrival> PlanArrivals(std::span<const WaitingArrival> queue, const PadTimeline& pad,
                                                       double now_s, double buffer_s, const Tuning& tuning,
                                                       std::optional<double> occupied_until_s = std::nullopt);

}  // namespace aerodt::engine::simulation

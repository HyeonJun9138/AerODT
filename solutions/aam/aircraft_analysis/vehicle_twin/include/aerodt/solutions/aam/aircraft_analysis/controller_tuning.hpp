#pragma once

// The search for a tuning of the KP-2 control law: seven factors on the aircraft's own values, moved a few at a time around the
// best so far.
//
//   ControllerSearch search(MeanCourseCost(untuned, baseline));
//   const std::vector<TuningFactors> tried = search.Candidates(12);
//   ... fly TuningRecord(profile, tried[i]) in every wind ...
//   search.Learn(tried, costs);

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/foundation/random/mersenne_twister.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/tuning_course.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// What the search may change, each as a share of the aircraft's own value: gains of the control law, and how hard a captured
// height and a hands-off hover position are held.
inline constexpr std::array<std::string_view, 5> kTunedGains{"attitude_radps", "yaw_radps", "damping", "velocity_gain",
                                                             "vertical_gain"};
inline constexpr std::array<std::string_view, 2> kTunedHolds{"altitude_hold_gain_per_s", "position_hold_gain_per_s"};
inline constexpr std::size_t kTunedValues = kTunedGains.size() + kTunedHolds.size();
// The gains, then the holds.
using TuningFactors = std::array<double, kTunedValues>;

// {gains, limits}: the tuning these factors stand for, in the control law's own terms. `profile` has the aircraft's gains.
[[nodiscard]] foundation::records::Json TuningRecord(const foundation::records::Json& profile, const TuningFactors& factors);

// Over the winds of a tuning. A flight that failed, and one that never answered, costs the most.
[[nodiscard]] double MeanCourseCost(std::span<const std::optional<CourseResult>> results, std::span<const CourseResult> baseline);

class ControllerSearch {
 public:
  explicit ControllerSearch(double untuned_cost, std::int64_t seed = 20261203);

  // One generation. Each moves a few of the values and leaves the rest: near a good tuning most all-at-once moves make
  // something worse.
  [[nodiscard]] std::vector<TuningFactors> Candidates(std::size_t count);
  // Keeps the first of the cheapest if it is better than the best so far, and looks closer next time. Answers its place.
  std::optional<std::size_t> Learn(std::span<const TuningFactors> tried, std::span<const double> costs);

  [[nodiscard]] const TuningFactors& Best() const { return best_; }
  [[nodiscard]] double BestCost() const { return best_cost_; }
  [[nodiscard]] double Spread() const { return spread_; }
  // Whether the untuned controller flew at all, and whether the best is worth a flight over the whole route.
  [[nodiscard]] bool UntunedFlies() const { return untuned_cost_ < 40; }
  [[nodiscard]] bool Improved() const { return best_cost_ < 0.99 * untuned_cost_; }
  [[nodiscard]] double ImprovementPct() const;

 private:
  foundation::random::MersenneTwister random_;
  double untuned_cost_;
  TuningFactors best_;
  double best_cost_;
  double spread_{0.22};
};

}  // namespace aerodt::solutions::aam::aircraft_analysis

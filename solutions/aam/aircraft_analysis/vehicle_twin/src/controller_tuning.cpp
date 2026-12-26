#include "aerodt/solutions/aam/aircraft_analysis/controller_tuning.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/engine/control/vdt_controller.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::records::Json;

namespace {

constexpr double kLowestFactor = 0.55, kHighestFactor = 1.8;
constexpr double kMoveChance = 0.4;
constexpr double kLeastSpread = 0.05;

}  // namespace

Json TuningRecord(const Json& profile, const TuningFactors& factors) {
  static const Json kLimits = engine::control::ControlLimits{}.ToRecord();
  Json::Record gains, limits;
  for (std::size_t i = 0; i < kTunedGains.size(); ++i) {
    const std::string key(kTunedGains[i]);
    gains.Set(key, profile.At(key).AsReal() * factors[i]);
  }
  for (std::size_t i = 0; i < kTunedHolds.size(); ++i) {
    const std::string key(kTunedHolds[i]);
    limits.Set(key, kLimits.At(key).AsReal() * factors[kTunedGains.size() + i]);
  }
  Json::Record tuning;
  tuning.Set("gains", Json(std::move(gains)));
  tuning.Set("limits", Json(std::move(limits)));
  return tuning;
}

double MeanCourseCost(std::span<const std::optional<CourseResult>> results, std::span<const CourseResult> baseline) {
  std::vector<double> costs;
  for (std::size_t i = 0; i < std::min(results.size(), baseline.size()); ++i) {
    const bool flown = results[i] && !results[i]->failed;
    costs.push_back(flown ? CourseCost(results[i]->figures, baseline[i].figures) : kFailedCourseCost);
  }
  return Quotient(foundation::numeric::Sum(costs), static_cast<double>(costs.size()));
}

ControllerSearch::ControllerSearch(double untuned_cost, std::int64_t seed)
    : random_(seed), untuned_cost_(untuned_cost), best_cost_(untuned_cost) {
  best_.fill(1.0);
}

std::vector<TuningFactors> ControllerSearch::Candidates(std::size_t count) {
  std::vector<TuningFactors> tried;
  for (std::size_t candidate = 0; candidate < count; ++candidate) {
    std::vector<std::size_t> moved;
    for (std::size_t i = 0; i < kTunedValues; ++i) {
      if (random_.Random() < kMoveChance) moved.push_back(i);
    }
    if (moved.empty()) moved.push_back(static_cast<std::size_t>(random_.Below(kTunedValues)));
    TuningFactors& factors = tried.emplace_back(best_);
    for (const std::size_t i : moved) {
      const double factor = std::exp(std::log(best_[i]) + spread_ * random_.Gauss(0.0, 1.0));
      factors[i] = MinOf(kHighestFactor, MaxOf(kLowestFactor, factor));
    }
  }
  return tried;
}

std::optional<std::size_t> ControllerSearch::Learn(std::span<const TuningFactors> tried, std::span<const double> costs) {
  if (costs.empty() || costs.size() != tried.size()) throw std::invalid_argument("a cost is needed for each candidate");
  std::optional<std::size_t> better;
  const auto cheapest = static_cast<std::size_t>(std::ranges::min_element(costs) - costs.begin());
  if (costs[cheapest] < best_cost_) {
    better = cheapest;
    best_ = tried[cheapest];
    best_cost_ = costs[cheapest];
  } else {
    spread_ *= 0.7;
  }
  spread_ = MaxOf(kLeastSpread, spread_ * 0.85);
  return better;
}

double ControllerSearch::ImprovementPct() const { return 100 * (1 - Quotient(best_cost_, untuned_cost_)); }

}  // namespace aerodt::solutions::aam::aircraft_analysis

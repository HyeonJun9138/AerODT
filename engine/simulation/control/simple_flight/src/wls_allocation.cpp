#include "aerodt/engine/control/wls_allocation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <stdexcept>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::control {
namespace {

using foundation::numeric::LargerOf;
using foundation::numeric::MaxOf;
using foundation::numeric::SmallerOf;

// The value within its bounds. One that is not a number stays so: a request that is none must not look like an answer.
[[nodiscard]] double Within(double value, double lower, double upper) { return SmallerOf(LargerOf(value, lower), upper); }

// The first of the smallest values. One that is not a number counts as the smallest.
[[nodiscard]] std::size_t PlaceOfLeast(std::span<const double> values) {
  std::size_t place = 0;
  for (std::size_t i = 1; i < values.size() && !std::isnan(values[place]); ++i) {
    if (!(values[place] <= values[i])) place = i;
  }
  return place;
}

// out = the sum of `rows[k] * factor(k)`, added in this order. No library decides the order here, so the same request gives
// the same thrusts on every computer.
template <typename Factor>
void Combine(std::span<const double> rows, std::size_t count, const Factor& factor, std::span<double> out) {
  std::fill(out.begin(), out.end(), 0.0);
  for (std::size_t k = 0; k < count; ++k) {
    const double* const row = rows.data() + k * out.size();
    const double by = factor(k);
    for (std::size_t i = 0; i < out.size(); ++i) out[i] += row[i] * by;
  }
}

// The objective without its bounds: its descent direction (minus half the gradient) is `linear - hessian u`.
class NormalEquations {
 public:
  explicit NormalEquations(const ThrustRequest& request)
      : count_(request.lower.size()), hessian_(count_ * count_), linear_(count_) {
    const std::size_t n = count_, components = request.wrench.size();
    std::vector<double> weighted(request.effect.begin(), request.effect.end());  // gamma Wv^2 B
    for (std::size_t k = 0; k < components; ++k) {
      const double weight = request.gamma * (request.wrench_weights[k] * request.wrench_weights[k]);
      for (std::size_t i = 0; i < n; ++i) weighted[k * n + i] *= weight;
    }
    Combine(weighted, components, [&](std::size_t k) { return request.wrench[k]; }, linear_);
    for (std::size_t j = 0; j < n; ++j) {
      const std::span<double> column(hessian_.data() + j * n, n);
      Combine(weighted, components, [&](std::size_t k) { return request.effect[k * n + j]; }, column);
      const double weight = request.thrust_weights.empty() ? 1.0 : request.thrust_weights[j] * request.thrust_weights[j];
      column[j] += weight;
      linear_[j] += weight * request.preferred[j];
    }
  }

  void DescentAt(std::span<const double> thrust, std::span<double> descent) const {
    Combine(hessian_, count_, [&](std::size_t j) { return thrust[j]; }, descent);
    for (std::size_t i = 0; i < count_; ++i) descent[i] = linear_[i] - descent[i];
  }
  [[nodiscard]] double Hessian(std::size_t i, std::size_t j) const { return hessian_[j * count_ + i]; }

 private:
  std::size_t count_;
  std::vector<double> hessian_;  // column after column
  std::vector<double> linear_;
};

void CheckLengths(const ThrustRequest& request, std::span<const double> start, std::span<const ActuatorHold> holds) {
  const std::size_t n = request.lower.size(), components = request.wrench.size();
  if (n == 0) throw std::invalid_argument("The allocation needs at least one actuator.");
  if (request.effect.size() != components * n || request.wrench_weights.size() != components) {
    throw std::invalid_argument("The effect needs a row and a weight for each component of the wrench.");
  }
  if (request.upper.size() != n || request.preferred.size() != n ||
      (!request.thrust_weights.empty() && request.thrust_weights.size() != n) || (!start.empty() && start.size() != n) ||
      (!holds.empty() && holds.size() != n)) {
    throw std::invalid_argument("The bounds, preferences and starting values need one number for each actuator.");
  }
}

}  // namespace

ThrustAllocation AllocateThrusts(const ThrustRequest& request, std::span<const double> start,
                                 std::span<const ActuatorHold> holds) {
  CheckLengths(request, start, holds);
  const std::span<const double> lower = request.lower, upper = request.upper;
  const std::size_t n = lower.size();
  const double tolerance = request.tolerance;
  const auto fixed = [&](std::size_t i) { return upper[i] - lower[i] <= tolerance; };
  const NormalEquations objective(request);

  ThrustAllocation answer;
  answer.holds.assign(holds.begin(), holds.end());
  answer.holds.resize(n, ActuatorHold::kFree);
  answer.thrust.resize(n);
  std::vector<double>& thrust = answer.thrust;
  for (std::size_t i = 0; i < n; ++i) {
    ActuatorHold& hold = answer.holds[i];
    if (fixed(i)) hold = ActuatorHold::kLower;
    thrust[i] = hold < ActuatorHold::kFree   ? lower[i]
                : hold > ActuatorHold::kFree ? upper[i]
                                             : Within(start.empty() ? request.preferred[i] : start[i], lower[i], upper[i]);
  }

  std::vector<double> descent(n), step(n), room(n), matrix(n * n), right(n);
  std::vector<std::size_t> free;
  free.reserve(n);
  for (int iteration = 0; iteration < request.iterations; ++iteration) {
    // Where the free actuators would go without their bounds.
    objective.DescentAt(thrust, descent);
    free.clear();
    for (std::size_t i = 0; i < n; ++i) {
      if (answer.holds[i] == ActuatorHold::kFree) free.push_back(i);
    }
    for (std::size_t row = 0; row < free.size(); ++row) {
      for (std::size_t column = 0; column < free.size(); ++column) {
        matrix[row * free.size() + column] = objective.Hessian(free[row], free[column]);
      }
      right[row] = descent[free[row]];
    }
    try {
      foundation::numeric::SolveByElimination(free.size(), std::span(matrix).first(free.size() * free.size()),
                                              std::span(right).first(free.size()));
    } catch (const std::invalid_argument& error) {
      throw std::domain_error(error.what());  // more than one answer
    }
    std::fill(step.begin(), step.end(), 0.0);
    for (std::size_t row = 0; row < free.size(); ++row) step[free[row]] = right[row];

    // How much of that step each one can take before it meets a bound.
    bool within = true;
    std::fill(room.begin(), room.end(), std::numeric_limits<double>::infinity());
    for (const std::size_t i : free) {
      const double target = thrust[i] + step[i];
      if (!(target < lower[i] - tolerance || target > upper[i] + tolerance)) continue;
      within = false;
      if (step[i] > 0) room[i] = (upper[i] - thrust[i]) / step[i];
      if (step[i] < 0) room[i] = (lower[i] - thrust[i]) / step[i];
    }
    if (within) {
      for (std::size_t i = 0; i < n; ++i) thrust[i] = Within(thrust[i] + step[i], lower[i], upper[i]);
      // Done, unless an actuator is held at a bound that the objective pulls it away from: the one pulled most is let go.
      objective.DescentAt(thrust, descent);
      std::vector<double>& multipliers = descent;
      for (std::size_t i = 0; i < n; ++i) {
        multipliers[i] = fixed(i) ? 0.0 : static_cast<double>(answer.holds[i]) * descent[i];
      }
      const std::size_t worst = PlaceOfLeast(multipliers);
      if (multipliers[worst] >= -tolerance) {
        answer.converged = true;
        return answer;
      }
      answer.holds[worst] = ActuatorHold::kFree;
      continue;
    }
    // Go as far as the first bound met, then hold that actuator there.
    const std::size_t hit = PlaceOfLeast(room);
    const double share = MaxOf(0.0, room[hit]);
    for (std::size_t i = 0; i < n; ++i) thrust[i] = Within(thrust[i] + share * step[i], lower[i], upper[i]);
    answer.holds[hit] = step[hit] > 0 ? ActuatorHold::kUpper : ActuatorHold::kLower;
  }
  return answer;
}

}  // namespace aerodt::engine::control

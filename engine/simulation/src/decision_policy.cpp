#include "aerodt/engine/simulation/decision_policy.hpp"

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

double EntrySpacing(const PsuPolicy& rules, double landing_separation_s) {
  using foundation::numeric::MaxOf;
  return MaxOf(MaxOf(rules.entry_spacing_s, 2 * rules.approach_headway_s), landing_separation_s);
}

}  // namespace aerodt::engine::simulation

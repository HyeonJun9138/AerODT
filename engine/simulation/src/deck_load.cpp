#include "aerodt/engine/simulation/deck_load.hpp"

#include <algorithm>
#include <vector>

namespace aerodt::engine::simulation {
namespace {

constexpr double kLearns = 0.02;       // of each new number
constexpr double kLongestS = 600.0;    // more says that the two do not go one behind the other at all
constexpr std::size_t kLooksBack = 4;  // whoever is farther in front has gone by then

}  // namespace

void DeckSpacing::Learn(bool first_lands, bool second_lands, bool same_pad, double seconds) {
  if (seconds > kLongestS) return;
  double& known = seconds_[At(first_lands, second_lands, same_pad)];
  known += kLearns * (std::max(0.0, seconds) - known);
}

double DeckSpacing::After(const DeckUse& first, const DeckUse& second) const {
  return seconds_[At(first.lands, second.lands, first.pad == second.pad)];
}

double BeginsBehind(std::span<const DeckUse> before, const DeckUse& own, const DeckSpacing& spacing, double now_s) {
  std::vector<double> begins;
  begins.reserve(before.size() + 1);
  const auto behind = [&](const DeckUse& use) {
    double begins_s = std::max(use.from_s, now_s);
    for (std::size_t back = 1; back <= std::min(kLooksBack, begins.size()); ++back) {
      const std::size_t at = begins.size() - back;
      begins_s = std::max(begins_s, begins[at] + spacing.After(before[at], use));
    }
    return begins_s;
  };
  for (const DeckUse& use : before) begins.push_back(use.begun ? use.from_s : behind(use));
  return behind(own);
}

}  // namespace aerodt::engine::simulation

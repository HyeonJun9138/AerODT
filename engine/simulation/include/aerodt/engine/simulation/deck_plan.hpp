#pragma once

// In which order those who wait for the air over a deck use it, so that all of them together wait as little as they can.
//
// A landing keeps the deck for some minutes, a take-off for two. One after the other, by the time each has asked, a landing and
// a take-off in turn fill a deck with half of what it can do: two landings, or two take-offs, follow each other closely. So the
// order is looked for among all of them at once, with the ways they fly. Whoever has waited for long, and whoever has little
// charge left, counts more.

#include <cstddef>
#include <limits>
#include <span>
#include <vector>

#include "aerodt/engine/simulation/flown_way.hpp"

namespace aerodt::engine::simulation {

// Times are seconds from now.
struct DeckJob {
  double ready_s{};                                       // when it can begin at the earliest
  double waited_s{};                                      // since it could have begun
  double weight{1.0};                                     // of a second it waits
  double patience_s{180.0};                               // after this wait a second counts twice as much
  double low_s{std::numeric_limits<double>::infinity()};  // from then on it lives on its reserve
  double due_s{std::numeric_limits<double>::infinity()};  // to be on its way by then
  std::vector<TurnGap> settled;                           // against each of those who are not asked any more, counted from now
};

struct DeckPlan {
  std::vector<std::size_t> order;
  std::vector<double> start_s;        // of each job
  std::vector<std::ptrdiff_t> after;  // the job that decides its start; -1: nobody of them
  double cost{};                      // of all their waits together
};

// `gaps`: for each pair, row by row the first and column by column the second, when the second one may begin. `known`: an order
// that was planned before; it stays as long as another one is not clearly better.
[[nodiscard]] DeckPlan PlanDeck(std::span<const DeckJob> jobs, std::span<const TurnGap> gaps,
                                std::span<const std::size_t> known = {});

}  // namespace aerodt::engine::simulation

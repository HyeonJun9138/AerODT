#pragma once

// The cheapest way through a graph whose nodes are numbered in the order of their names. Of two nodes that are equally far
// the one with the smaller name is gone on from first, so a deck laid out as a grid always gives the same one of its many
// equally short ways.

#include <algorithm>
#include <cstddef>
#include <functional>
#include <limits>
#include <queue>
#include <utility>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

// The nodes from `start` to `goal`, both included; empty when there is no way. `ways_out(node)` gives the steps out of a
// node, each with the node it leads `to` and what it `cost`s; a negative cost counts as none.
template <typename WaysOut>
[[nodiscard]] std::vector<std::size_t> CheapestWay(std::size_t node_count, std::size_t start, std::size_t goal,
                                                   const WaysOut& ways_out) {
  using Reached = std::pair<double, std::size_t>;
  std::vector<double> best(node_count, std::numeric_limits<double>::infinity());
  std::vector<std::size_t> came_from(node_count);
  std::vector<bool> settled(node_count);
  std::priority_queue<Reached, std::vector<Reached>, std::greater<>> queue;
  best[start] = 0.0;
  queue.emplace(0.0, start);
  while (!queue.empty()) {
    const auto [cost, node] = queue.top();
    queue.pop();
    if (settled[node]) continue;
    settled[node] = true;
    if (node == goal) {
      std::vector<std::size_t> way{goal};
      while (way.back() != start) way.push_back(came_from[way.back()]);
      std::reverse(way.begin(), way.end());
      return way;
    }
    for (const auto& step : ways_out(node)) {
      const double through = cost + foundation::numeric::MaxOf(step.cost, 0.0);
      if (settled[step.to] || !(through < best[step.to])) continue;
      best[step.to] = through;
      came_from[step.to] = node;
      queue.emplace(through, step.to);
    }
  }
  return {};
}

}  // namespace aerodt::models

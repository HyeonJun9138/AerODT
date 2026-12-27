#include "aerodt/engine/simulation/wait_cycles.hpp"

#include <algorithm>
#include <cstddef>
#include <map>
#include <utility>

namespace aerodt::engine::simulation {

std::vector<std::vector<std::string>> WaitCycles(std::span<const Wait> waits) {
  std::map<std::string, std::size_t> place;
  for (const Wait& wait : waits) {
    place.try_emplace(wait.who);
    place.try_emplace(wait.for_whom);
  }
  std::vector<const std::string*> names;
  names.reserve(place.size());
  for (auto& [name, at] : place) {
    at = names.size();
    names.push_back(&name);
  }
  std::vector<std::vector<std::size_t>> next(names.size());
  for (const Wait& wait : waits) next[place.at(wait.who)].push_back(place.at(wait.for_whom));

  // Tarjan's strongly connected components, with a stack of its own: a chain may be as long as the fleet.
  constexpr std::size_t kNew = static_cast<std::size_t>(-1);
  std::vector<std::size_t> found(names.size(), kNew), lowest(names.size()), open;
  std::vector<bool> is_open(names.size());
  std::size_t count = 0;
  std::vector<std::vector<std::string>> cycles;
  struct Visit {
    std::size_t at;
    std::size_t edge;
  };
  std::vector<Visit> path;
  const auto enter = [&](std::size_t at) {
    found[at] = lowest[at] = count++;
    open.push_back(at);
    is_open[at] = true;
    path.push_back({at, 0});
  };
  for (std::size_t from = 0; from < names.size(); ++from) {
    if (found[from] != kNew) continue;
    enter(from);
    while (!path.empty()) {
      const std::size_t at = path.back().at;
      if (path.back().edge < next[at].size()) {
        const std::size_t to = next[at][path.back().edge++];
        if (found[to] == kNew) {
          enter(to);
        } else if (is_open[to]) {
          lowest[at] = std::min(lowest[at], found[to]);
        }
        continue;
      }
      path.pop_back();
      if (!path.empty()) lowest[path.back().at] = std::min(lowest[path.back().at], lowest[at]);
      if (lowest[at] != found[at]) continue;
      std::vector<std::string> group;
      for (bool more = true; more;) {
        const std::size_t member = open.back();
        open.pop_back();
        is_open[member] = false;
        group.push_back(*names[member]);
        more = member != at;
      }
      if (group.size() < 2) continue;
      std::ranges::sort(group);
      cycles.push_back(std::move(group));
    }
  }
  std::ranges::sort(cycles);
  return cycles;
}

}  // namespace aerodt::engine::simulation

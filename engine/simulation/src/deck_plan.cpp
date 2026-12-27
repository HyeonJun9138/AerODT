#include "aerodt/engine/simulation/deck_plan.hpp"

#include <algorithm>
#include <numeric>

namespace aerodt::engine::simulation {
namespace {

constexpr std::size_t kMostJobs = 7;      // looked at in every order; those behind them follow one by one
constexpr double kClearlyBetterS = 12.0;  // a new order has to be better by this
constexpr double kLate = 2000.0;          // what it costs to begin after the time it is due
constexpr double kLatePerSecond = 20.0;
constexpr double kLowPerSecond = 5.0;  // a second of its reserve

class Search {
 public:
  Search(std::span<const DeckJob> jobs, std::span<const TurnGap> gaps) : jobs_(jobs), gaps_(gaps), start_s_(jobs.size()) {}

  // The best way to go on from `order`, of which the first `placed` stand.
  void Place(std::vector<std::size_t>& order, std::size_t placed, double cost) {
    if (cost >= best_) return;
    if (placed == order.size()) {
      best_ = cost;
      found_ = order;
      return;
    }
    // Each of the rest begins at least as late as it could next.
    double least = cost;
    for (std::size_t at = placed; at < order.size(); ++at) least += CostOf(order[at], StartOf(order, placed, order[at]).first);
    if (least >= best_) return;
    for (std::size_t at = placed; at < order.size(); ++at) {
      std::rotate(order.begin() + static_cast<std::ptrdiff_t>(placed), order.begin() + static_cast<std::ptrdiff_t>(at),
                  order.begin() + static_cast<std::ptrdiff_t>(at) + 1);
      const std::size_t job = order[placed];
      start_s_[job] = StartOf(order, placed, job).first;
      Place(order, placed + 1, cost + CostOf(job, start_s_[job]));
      std::rotate(order.begin() + static_cast<std::ptrdiff_t>(placed), order.begin() + static_cast<std::ptrdiff_t>(placed) + 1,
                  order.begin() + static_cast<std::ptrdiff_t>(at) + 1);
    }
  }
  double CostOfOrder(std::span<const std::size_t> order) {
    double cost = 0.0;
    for (std::size_t at = 0; at < order.size(); ++at) {
      start_s_[order[at]] = StartOf(order, at, order[at]).first;
      cost += CostOf(order[at], start_s_[order[at]]);
    }
    return cost;
  }
  void Keep(std::vector<std::size_t> order, double cost) {
    best_ = cost;
    found_ = std::move(order);
  }
  [[nodiscard]] const std::vector<std::size_t>& Found() const { return found_; }

  // When a job can begin behind the first `placed` of an order, and which of them decides it.
  [[nodiscard]] std::pair<double, std::ptrdiff_t> StartOf(std::span<const std::size_t> order, std::size_t placed,
                                                          std::size_t job) const {
    double start_s = jobs_[job].ready_s;
    std::ptrdiff_t after = -1;
    for (std::size_t at = 0; at < placed; ++at) {
      const double follows_s = start_s_[order[at]] + Follows(order[at], job);
      if (follows_s > start_s) {
        start_s = follows_s;
        after = static_cast<std::ptrdiff_t>(order[at]);
      }
    }
    for (bool moved = true; moved;) {
      moved = false;
      for (const TurnGap& gap : jobs_[job].settled) {
        if (start_s <= gap.until_s || start_s >= gap.from_s) continue;
        start_s = gap.from_s;
        after = -1;
        moved = true;
      }
    }
    return {start_s, after};
  }

 private:
  // How long after `first` begins `second` may follow it.
  [[nodiscard]] double Follows(std::size_t first, std::size_t second) const {
    return gaps_[first * jobs_.size() + second].from_s;
  }
  [[nodiscard]] double CostOf(std::size_t job, double start_s) const {
    const DeckJob& one = jobs_[job];
    const double wait_s = one.waited_s + start_s;
    const double late = start_s > one.due_s ? kLate + kLatePerSecond * (start_s - one.due_s) : 0.0;
    const double low = kLowPerSecond * std::max(0.0, start_s - one.low_s);
    return one.weight * (wait_s + wait_s * wait_s / (2.0 * one.patience_s)) + low + late;
  }

  std::span<const DeckJob> jobs_;
  std::span<const TurnGap> gaps_;
  std::vector<double> start_s_;
  std::vector<std::size_t> found_;
  double best_{std::numeric_limits<double>::infinity()};
};

}  // namespace

DeckPlan PlanDeck(std::span<const DeckJob> jobs, std::span<const TurnGap> gaps, std::span<const std::size_t> known) {
  Search search(jobs, gaps);
  std::vector<std::size_t> order;
  if (known.size() == jobs.size()) {
    order.assign(known.begin(), known.end());
  } else {
    order.resize(jobs.size());
    std::iota(order.begin(), order.end(), std::size_t{0});
    std::ranges::stable_sort(order, [&](std::size_t a, std::size_t b) {
      const auto urgent = [&](std::size_t job) { return jobs[job].due_s - jobs[job].weight * jobs[job].waited_s; };
      const double due_a = std::min(jobs[a].due_s, 1.0e6), due_b = std::min(jobs[b].due_s, 1.0e6);
      return due_a != due_b
                 ? urgent(a) < urgent(b)
                 : jobs[a].ready_s - jobs[a].weight * jobs[a].waited_s < jobs[b].ready_s - jobs[b].weight * jobs[b].waited_s;
    });
  }
  std::vector<std::size_t> rest;
  if (order.size() > kMostJobs) {
    rest.assign(order.begin() + kMostJobs, order.end());
    order.resize(kMostJobs);
  }
  search.Keep(order, search.CostOfOrder(order) - (known.size() == jobs.size() ? kClearlyBetterS : 0.0));
  search.Place(order, 0, 0.0);

  DeckPlan plan{.order = search.Found(),
                .start_s = std::vector<double>(jobs.size()),
                .after = std::vector<std::ptrdiff_t>(jobs.size(), -1)};
  plan.order.insert(plan.order.end(), rest.begin(), rest.end());
  static_cast<void>(search.CostOfOrder(plan.order));
  for (std::size_t at = 0; at < plan.order.size(); ++at) {
    const auto [start_s, after] = search.StartOf(plan.order, at, plan.order[at]);
    plan.start_s[plan.order[at]] = start_s;
    plan.after[plan.order[at]] = after;
  }
  return plan;
}

}  // namespace aerodt::engine::simulation

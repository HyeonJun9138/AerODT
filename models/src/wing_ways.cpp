#include "aerodt/models/wing_ways.hpp"

#include <algorithm>
#include <functional>
#include <queue>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/route_criteria.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::MaxOf;

constexpr std::size_t kNone = std::numeric_limits<std::size_t>::max();
// A place that is not flown on the wing costs a minute or more, the time of so much cruise.
constexpr double kOutsideCriteriaM = 5000.0;
// Over the pad of another deck only where nothing else joins the two.
constexpr double kOverPadM = 100'000.0;

// A way up to the end of its last leg. How that leg fits depends on the turn at its end, so it is counted with the next one.
struct Reached {
  WingWays::Step step;
  std::size_t before{};  // the way it goes on from
  RouteTrace trace;      // up to the start of the leg
  bool finished{};       // at a goal, with everything counted
};

}  // namespace

WingWays::WingWays(std::vector<std::vector<Leg>> legs, std::vector<bool> pads, std::vector<std::size_t> rank, double cost_per_m,
                   bool over_pads)
    : legs_(std::move(legs)), pads_(std::move(pads)), rank_(std::move(rank)), cost_per_m_(cost_per_m), over_pads_(over_pads) {
  std::vector<std::size_t> arrivals(legs_.size());
  arrival_.resize(legs_.size());
  first_turn_.resize(legs_.size());
  for (std::size_t from = 0; from < legs_.size(); ++from) {
    for (const Leg& leg : legs_[from]) arrival_[from].push_back(arrivals[leg.to]++);
  }
  for (std::size_t from = 0; from < legs_.size(); ++from) {
    for (std::size_t i = 0; i < legs_[from].size(); ++i) {
      first_turn_[from].push_back(turns_);
      turns_ += arrivals[from] + 1;
    }
  }
}

std::size_t WingWays::TurnInto(const Step& step, const Step* before) const {
  return first_turn_[step.from][step.leg] + (before ? arrival_[before->from][before->leg] + 1 : 0);
}

std::vector<WingWays::Way> WingWays::From(std::size_t start, const std::vector<bool>& goals, std::size_t enough) const {
  std::vector<Way> found;
  std::vector<std::size_t> place_in_found(legs_.size(), kNone);
  std::size_t finished = 0;
  std::vector<Reached> reached;
  std::vector<bool> settled(turns_);
  using Entry = std::tuple<double, std::size_t, std::size_t>;  // cost, rank of the place, which of `reached`
  std::priority_queue<Entry, std::vector<Entry>, std::greater<>> queue;

  const auto passed = [&](std::size_t way, std::size_t place) {
    for (; way != kNone; way = reached[way].before) {
      if (reached[way].step.from == place) return true;
    }
    return false;
  };
  const auto fly_on = [&](std::size_t from, std::size_t before, double cost, const RouteTrace& so_far) {
    const Step* const last = before == kNone ? nullptr : &reached[before].step;
    const Leg* const flown = last ? &legs_[last->from][last->leg] : nullptr;
    std::vector<Reached> next;  // `reached` stays where it is meanwhile
    for (std::size_t i = 0; i < legs_[from].size(); ++i) {
      const Leg& leg = legs_[from][i];
      const Step step{from, i};
      if (leg.to == from || passed(before, leg.to) || settled[TurnInto(step, last)]) continue;
      double through = cost + MaxOf(leg.cost, 0.0);
      RouteTrace trace = so_far;
      if (flown) {
        const double turn_deg = TurnDeg(flown->arriving_deg, leg.leaving_deg);
        const auto outside = trace.Fly(flown->length_m, turn_deg);
        through += outside.Count() * kOutsideCriteriaM * cost_per_m_;
        // The way along a curve is shorter than the one over its place. On a leg too short for it there is none.
        if (outside.Count() == 0 && leg.length_m >= CurveReachM(turn_deg)) {
          through -= CurveSavesM(turn_deg) * foundation::numeric::MinOf(cost_per_m_, leg.cost / leg.length_m);
        }
      }
      if (goals[leg.to] && place_in_found[leg.to] == kNone) {
        place_in_found[leg.to] = found.size();
        found.push_back({.to = leg.to, .cost = 0.0, .steps = {}});
      }
      queue.emplace(through, rank_[leg.to], reached.size() + next.size());
      next.push_back({step, before, trace, false});
    }
    reached.insert(reached.end(), next.begin(), next.end());
  };

  fly_on(start, kNone, 0.0, RouteTrace(pads_[start]));
  while (!queue.empty() && finished < enough) {
    const auto [cost, rank, index] = queue.top();
    queue.pop();
    const Reached here = reached[index];
    const Leg& leg = legs_[here.step.from][here.step.leg];
    if (here.finished) {
      Way& way = found[place_in_found[leg.to]];
      if (!way.steps.empty()) continue;
      way.cost = cost;
      way.steps.push_back(here.step);
      for (std::size_t at = here.before; at != kNone; at = reached[at].before) way.steps.push_back(reached[at].step);
      std::reverse(way.steps.begin(), way.steps.end());
      ++finished;
      continue;
    }
    const std::size_t turn = TurnInto(here.step, here.before == kNone ? nullptr : &reached[here.before].step);
    if (settled[turn]) continue;
    settled[turn] = true;
    if (goals[leg.to]) {
      RouteTrace trace = here.trace;
      const bool outside = pads_[leg.to] && trace.Land(leg.length_m);
      queue.emplace(cost + (outside ? kOutsideCriteriaM * cost_per_m_ : 0.0), rank, reached.size());
      reached.push_back({here.step, here.before, trace, true});
    }
    if (!pads_[leg.to]) {
      fly_on(leg.to, index, cost, here.trace);
    } else if (over_pads_) {
      fly_on(leg.to, index, cost + kOverPadM * cost_per_m_, here.trace);
    }
  }
  std::erase_if(found, [](const Way& way) { return way.steps.empty(); });
  return found;
}

}  // namespace aerodt::models

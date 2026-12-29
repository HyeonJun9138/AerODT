// Who goes first over a deck, who waits for whom, and how two ways through the same air are compared.

#include "aerodt/engine/simulation/deck_order.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <exception>
#include <iostream>
#include <limits>
#include <numbers>
#include <numeric>
#include <random>
#include <stdexcept>
#include <string>
#include <vector>

#include "aerodt/engine/simulation/deck_plan.hpp"
#include "aerodt/engine/simulation/flown_way.hpp"
#include "aerodt/engine/simulation/wait_cycles.hpp"

namespace {

using namespace aerodt::engine::simulation;
using aerodt::engine::contracts::FlownPlace;
using aerodt::foundation::geodesy::Geodetic;
using Groups = std::vector<std::vector<std::string>>;

constexpr double kNever = std::numeric_limits<double>::infinity();
constexpr AirLimits kLimits{.horizontal_m = 120.0, .vertical_m = 45.0};

void Expect(bool holds, const char* label) {
  if (!holds) throw std::runtime_error(label);
}

const Geodetic kHere{.latitude_deg = 37.5, .longitude_deg = 127.0, .altitude_m = 300.0};

[[nodiscard]] Geodetic Place(double north_m, double east_m, double up_m = 0.0) {
  constexpr double kPerDegree = aerodt::foundation::geodesy::kMetresPerDegree;
  return {.latitude_deg = kHere.latitude_deg + north_m / kPerDegree,
          .longitude_deg = kHere.longitude_deg + east_m / (kPerDegree * std::cos(kHere.latitude_deg * std::numbers::pi / 180.0)),
          .altitude_m = kHere.altitude_m + up_m};
}

[[nodiscard]] FlownWay Way(std::vector<FlownPlace> path, bool stays = false) { return {path, kHere, stays}; }

// ---- who waits for whom ----

void TestACircleOfWaitsIsFound() {
  const std::vector<Wait> waits{{"C", "A"}, {"A", "B"}, {"B", "C"}, {"D", "A"}};
  Expect(WaitCycles(waits) == Groups{{"A", "B", "C"}}, "three that wait for each other, and one behind them");
}

void TestAQueueIsNoCircle() {
  const std::vector<Wait> waits{{"A", "B"}, {"B", "C"}, {"C", "D"}, {"A", "D"}};
  Expect(WaitCycles(waits).empty(), "somebody at the front can go");
  Expect(WaitCycles({}).empty(), "nobody waits");
}

void TestCirclesAreToldApart() {
  const std::vector<Wait> waits{{"X", "Y"}, {"Y", "X"}, {"B", "A"}, {"A", "B"}, {"B", "X"}};
  Expect(WaitCycles(waits) == Groups{{"A", "B"}, {"X", "Y"}}, "one waits for the other as a whole");
}

void TestCirclesWithACommonMemberAreOne() {
  const std::vector<Wait> waits{{"A", "B"}, {"B", "A"}, {"B", "C"}, {"C", "B"}};
  Expect(WaitCycles(waits) == Groups{{"A", "B", "C"}}, "through B everybody waits for everybody");
}

void TestTheAnswerDoesNotDependOnTheOrderOfTheWaits() {
  std::vector<Wait> waits{{"A", "B"}, {"B", "C"}, {"C", "A"}, {"E", "F"}, {"F", "E"}, {"D", "A"}, {"C", "E"}};
  const Groups answer = WaitCycles(waits);
  Expect(answer == Groups{{"A", "B", "C"}, {"E", "F"}}, "two circles");
  std::mt19937 random(7);
  for (int round = 0; round < 50; ++round) {
    std::shuffle(waits.begin(), waits.end(), random);
    Expect(WaitCycles(waits) == answer, "the same circles in every order");
  }
}

// ---- two ways through the same air ----

void TestTwoThatCrossMeet() {
  const FlownWay north = Way({{0.0, Place(-1000.0, 0.0)}, {50.0, Place(1000.0, 0.0)}});
  const FlownWay east = Way({{0.0, Place(0.0, -1000.0)}, {50.0, Place(0.0, 1000.0)}});
  const FlownWay above = Way({{0.0, Place(0.0, -1000.0, 60.0)}, {50.0, Place(0.0, 1000.0, 60.0)}});
  const FlownWay later = Way({{0.0, Place(0.0, -2000.0)}, {75.0, Place(0.0, 1000.0)}});
  Expect(std::abs(MeetsIn(north, east, kLimits) - 23.0) <= 2.0, "they come too close shortly before the crossing");
  Expect(MeetsIn(north, above, kLimits) == kNever, "one is above the other");
  Expect(MeetsIn(north, later, kLimits) == kNever, "the other one is not there yet");
  AirLimits wrong_times = kLimits;
  wrong_times.slack_s = 25.0;
  Expect(MeetsIn(north, later, wrong_times) < kNever, "it may be there sooner than foreseen");
}

void TestHowNearTheyComeCountsWithHowLong() {
  const FlownWay own = Way({{0.0, Place(0.0, 0.0)}, {100.0, Place(3000.0, 0.0)}});
  const auto beside = [](double east_m, double until_s) {
    return Way({{0.0, Place(0.0, east_m)},
                {until_s, Place(30.0 * until_s, east_m)},
                {until_s + 20.0, Place(30.0 * until_s, east_m + 2000.0)}});
  };
  Expect(NearnessOf(own, beside(125.0, 100.0), kLimits) == 0.0, "they keep the limits");
  Expect(NearnessOf(own, beside(60.0, 80.0), kLimits) > NearnessOf(own, beside(100.0, 80.0), kLimits), "nearer is worse");
  Expect(NearnessOf(own, beside(60.0, 80.0), kLimits) > NearnessOf(own, beside(60.0, 20.0), kLimits), "longer is worse");
  const FlownWay across = Way({{0.0, Place(1500.0, -1500.0)}, {100.0, Place(1500.0, 1500.0)}});
  Expect(NearnessOf(own, across, kLimits) > NearnessOf(own, beside(100.0, 80.0), kLimits),
         "right through its place, though only for a moment");
}

void TestAPlaceFartherOnTheWayIsRoundItsCorner() {
  const FlownWay way = Way({{0.0, Place(0.0, 0.0)}, {50.0, Place(1000.0, 0.0)}, {100.0, Place(1000.0, 1000.0)}});
  const auto is_at = [&](double distance_m, const Geodetic& here, const Geodetic& there) {
    const Geodetic at = way.PlaceAfter(distance_m, here, kHere);
    return GreatCircleDistance(at, there) < 1.0;
  };
  Expect(is_at(600.0, Place(0.0, 0.0), Place(600.0, 0.0)), "before the corner");
  Expect(is_at(1500.0, Place(0.0, 0.0), Place(1000.0, 500.0)), "round the corner");
  Expect(is_at(1500.0, Place(200.0, 0.0), Place(1000.0, 700.0)), "counted from where it is by now");
  Expect(is_at(5000.0, Place(0.0, 0.0), Place(1000.0, 1000.0)), "no farther than its end");
  const auto passed = way.Passes(Place(1050.0, 300.0), kHere, 1500.0, 120.0);
  Expect(passed && std::abs(passed->ahead_m - 1300.0) < 25.0 && std::abs(passed->beside_m - 50.0) < 1.0 && passed->heads[1] > .99,
         "somebody round the corner is ahead on the way");
  Expect(!way.Passes(Place(1050.0, 300.0), kHere, 1000.0, 120.0), "farther ahead than asked");
  Expect(!way.Passes(Place(400.0, 200.0), kHere, 1500.0, 120.0), "beside the way");
  const FlownWay behind = Way({{0.0, Place(-2000.0, 0.0)}, {100.0, Place(0.0, 0.0)}}, true);
  Expect(MeetsIn(behind, Way({{0.0, Place(0.0, 0.0)}}, true), kLimits) < kNever, "it flies up to the one that stands there");
  Expect(MeetsIn(behind.Until(50.0), Way({{0.0, Place(0.0, 0.0)}}, true), kLimits) == kNever, "it stays where it stops before");
}

void TestWhenTheSecondMayBegin() {
  // Both climb at the same place and leave it in the same direction.
  const std::vector<FlownPlace> path{{0.0, Place(0.0, 0.0, -300.0)}, {60.0, Place(0.0, 0.0)}, {120.0, Place(1800.0, 0.0)}};
  const FlownWay first = Way(path), second = Way(path);
  const TurnGap gap = GapBetween(first, second, kLimits);
  Expect(gap.InTheWay(), "not both at once");
  Expect(gap.from_s > 4.0 && gap.from_s < 20.0, "a second one follows when the first is 45 m higher");
  Expect(std::abs(gap.from_s + gap.until_s) <= 2.0, "or it goes ahead by as much");
  const FlownWay away = Way({{0.0, Place(0.0, 500.0, -300.0)}, {60.0, Place(0.0, 500.0)}, {120.0, Place(0.0, 2300.0)}});
  Expect(!GapBetween(first, away, kLimits).InTheWay(), "beside each other there is no need to wait");
}

void TestWhoIsStillInTheWayIsFollowedOn() {
  // The first one crosses at 8 m/s, and is in the way of the second one from 85 s to 115 s.
  const FlownWay slow = Way({{0.0, Place(0.0, -800.0)}, {200.0, Place(0.0, 800.0)}});
  const FlownWay fast = Way({{0.0, Place(-6000.0, 0.0)}, {200.0, Place(6000.0, 0.0)}});
  AirLimits short_view = kLimits;
  short_view.horizon_s = 102.0;
  const double whole_s = GapBetween(slow, fast, kLimits).from_s, seen_s = GapBetween(slow, fast, short_view).from_s;
  Expect(whole_s > 12.0 && seen_s < whole_s - 8.0, "a short view tells too little of how much later the second one has to come");
  short_view.follows_on_s = 60.0;
  Expect(std::abs(GapBetween(slow, fast, short_view).from_s - whole_s) < 0.1, "followed on until it is out of the way");
  short_view.horizon_s = 60.0;
  Expect(!GapBetween(slow, fast, short_view).InTheWay(), "nobody is followed who is not in the way by then");
}

void TestHowLongItStaysFast() {
  const FlownWay way = Way({{0.0, Place(0.0, 0.0)}, {40.0, Place(2000.0, 0.0)}, {100.0, Place(2600.0, 0.0)}});
  Expect(std::abs(way.FasterFor(30.0) - 40.0) <= 4.0, "until it brakes");
  Expect(way.FasterFor(60.0) <= 2.0, "it never was as fast");
  Expect(way.LastsFor() == 100.0, "the end of the way");
}

void TestHowItFliesAtATime() {
  const FlownWay way = Way({{0.0, Place(0.0, 0.0)}, {40.0, Place(2000.0, 0.0)}, {100.0, Place(2000.0, 600.0)}});
  const auto [north, east] = way.VelocityAt(20.0);
  const auto [later_north, later_east] = way.VelocityAt(60.0);
  Expect(std::abs(north - 50.0) < 0.5 && std::abs(east) < 0.5, "northwards first");
  Expect(std::abs(later_north) < 0.5 && std::abs(later_east - 10.0) < 0.5, "eastwards then, and slower");
  Expect(way.VelocityAt(120.0) == std::array{0.0, 0.0}, "nothing after the end");
  Expect(std::abs(way.MeanSpeed(40.0) - 50.0) < 0.5, "as fast as that for the first part");
  Expect(std::abs(way.MeanSpeed(500.0) - 26.0) < 0.5, "and slower over the whole way");
}

void TestWhomItCanComePast() {
  const FlownWay north = Way({{0.0, Place(0.0, 0.0)}, {60.0, Place(2400.0, 0.0)}});
  Expect(PassesAlong(north, Way({{0.0, Place(1000.0, 0.0)}}, true), 20.0, 240.0), "one that stands on its way");
  Expect(PassesAlong(north, Way({{0.0, Place(500.0, 0.0)}, {60.0, Place(1100.0, 0.0)}}), 12.0, 240.0),
         "a slower one on the same way");
  Expect(!PassesAlong(north, Way({{0.0, Place(500.0, 0.0)}, {60.0, Place(4100.0, 0.0)}}), 12.0, 240.0), "not one that is faster");
  Expect(PassesAlong(north, Way({{0.0, Place(2400.0, 0.0)}, {60.0, Place(0.0, 0.0)}}), 28.0, 240.0),
         "one that comes the other way");
  Expect(!PassesAlong(north, Way({{0.0, Place(1000.0, -1000.0)}, {60.0, Place(1000.0, 1000.0)}}), 25.0, 240.0),
         "not one that crosses");
  Expect(PassesAlong(north, Way({{0.0, Place(1000.0, -125.0)}, {60.0, Place(1000.0, 175.0)}}), 25.0, 240.0),
         "but one that hardly moves");
  const FlownWay turns = Way({{0.0, Place(500.0, 0.0)}, {15.0, Place(650.0, 0.0)}, {60.0, Place(650.0, 450.0)}});
  Expect(!PassesAlong(north, turns, 12.0, 240.0), "not one that turns off before it is past");
}

void TestOnWhichSideItPasses() {
  const AirLimits limits{120.0, 45.0, 4.0, 0.04, 60.0};
  constexpr RightSide kRight{.right_m = 55.0, .until_s = 60.0};
  const FlownWay north = Way({{0.0, Place(0.0, 0.0)}, {60.0, Place(2400.0, 0.0)}});
  const auto comes = [&](double east_m) { return Way({{0.0, Place(2400.0, east_m)}, {60.0, Place(0.0, east_m)}}); };
  Expect(std::abs(ApartFrom(north, comes(-30.0), limits) - 30.0) < 1.0, "as far apart as their ways");
  Expect(std::abs(ApartFrom(north.ToTheRight(kRight), comes(-30.0), limits) - 85.0) < 1.0, "farther, away from the other one");
  Expect(std::abs(ApartFrom(north.ToTheRight(kRight), comes(60.0), limits) - 5.0) < 1.0, "nearer, on its side");
  // Its pilot moves over by two metres a second, and it takes half a minute to the other side of the corridor.
  const auto right_at = [&](const RightSide& moves, double at_s) { return north.ToTheRight(moves).PlaceAt(at_s).value()[1]; };
  Expect(std::abs(right_at(kRight, 10.0) - 20.0) < 1.0, "not there at once");
  Expect(std::abs(right_at({.right_m = 55.0, .until_s = 30.0}, 40.0) - 35.0) < 1.0, "back again as slowly");
  Expect(std::abs(right_at({.right_m = 55.0, .until_s = 60.0, .now_m = 30.0}, 10.0) - 20.0) < 1.0, "from where it is already");
  Expect(std::abs(right_at({.now_m = 30.0}, 10.0) + 20.0) < 1.0, "and back from there");
  const FlownWay above = Way({{0.0, Place(2400.0, 0.0, 400.0)}, {60.0, Place(0.0, 0.0, 400.0)}});
  Expect(std::isinf(ApartFrom(north, above, limits)), "one far above does not matter");
}

void TestItStandsFirstAndGoesOnThen() {
  const FlownWay north = Way({{0.0, Place(-1000.0, 0.0)}, {50.0, Place(1000.0, 0.0)}});
  const FlownWay later = north.After(60.0);
  const FlownWay east = Way({{0.0, Place(0.0, -1000.0)}, {50.0, Place(0.0, 1000.0)}});
  const FlownWay past = Way({{0.0, Place(-1000.0, -900.0)}, {60.0, Place(-1000.0, 900.0)}});
  Expect(later.LastsFor() == 110.0, "it arrives by as much later");
  Expect(MeetsIn(north, east, kLimits) < kNever && MeetsIn(later, east, kLimits) == kNever, "the other one has gone by");
  Expect(MeetsIn(north, past, kLimits) == kNever && MeetsIn(later, past, kLimits) < kNever,
         "but it is in the way where it stands");
}

void TestItLosesAFewSecondsAndGoesOn() {
  // On its rotors, 60 s ahead of somebody on the same way. It meets one that crosses, unless it comes 20 s later.
  const FlownWay own = Way({{0.0, Place(0.0, 0.0)}, {200.0, Place(3000.0, 0.0)}});
  const FlownWay behind = Way({{0.0, Place(-900.0, 0.0)}, {200.0, Place(2100.0, 0.0)}});
  const FlownWay across = Way({{0.0, Place(750.0, -1500.0)}, {120.0, Place(750.0, 2100.0)}});
  const TurnGap gap = GapBetween(across, own, kLimits);
  Expect(gap.InTheWay() && gap.from_s > 5.0 && gap.from_s < 25.0, "it has to lose a few seconds");
  const FlownWay slower = own.Slower(gap.from_s + 5.0, gap.meets_s);
  Expect(MeetsIn(slower, across, kLimits) == kNever, "and lets that one pass");
  Expect(MeetsIn(slower, behind, kLimits) == kNever, "the one behind it is far enough for that");
  Expect(MeetsIn(Way({{0.0, Place(0.0, 0.0)}}, true), behind, kLimits) < 60.0, "though it could not stay there");
}

// ---- the order over a deck ----

struct Deck {
  std::vector<DeckJob> jobs;
  std::vector<TurnGap> gaps;
};

// A second more counts for more the longer the wait lasts already.
[[nodiscard]] double CostOf(const Deck& deck, const std::vector<double>& start_s) {
  double cost = 0.0;
  for (std::size_t job = 0; job < deck.jobs.size(); ++job) {
    const double wait_s = deck.jobs[job].waited_s + start_s[job];
    cost += deck.jobs[job].weight * (wait_s + wait_s * wait_s / (2.0 * deck.jobs[job].patience_s));
  }
  return cost;
}

// Begun one after the other in this order, each as early as those before it let it.
[[nodiscard]] std::vector<double> StartsOf(const Deck& deck, const std::vector<std::size_t>& order) {
  const std::size_t count = deck.jobs.size();
  std::vector<double> start_s(count);
  for (std::size_t at = 0; at < order.size(); ++at) {
    const std::size_t job = order[at];
    double begin_s = deck.jobs[job].ready_s;
    for (std::size_t before = 0; before < at; ++before)
      begin_s = std::max(begin_s, start_s[order[before]] + deck.gaps[order[before] * count + job].from_s);
    start_s[job] = begin_s;
  }
  return start_s;
}

[[nodiscard]] Deck DrawnDeck(std::mt19937& random, std::size_t count) {
  std::uniform_real_distribution<double> ready(0.0, 200.0), waited(0.0, 120.0), share(0.0, 1.0);
  Deck deck;
  std::vector<bool> lands;
  for (std::size_t job = 0; job < count; ++job) {
    lands.push_back(share(random) < 0.5);
    deck.jobs.push_back({.ready_s = ready(random), .waited_s = waited(random), .weight = lands.back() ? 1.5 : 1.0});
  }
  for (std::size_t first = 0; first < count; ++first) {
    for (std::size_t second = 0; second < count; ++second) {
      const double after_s = lands[first] == lands[second] ? (lands[first] ? 54.0 : 38.0) : (lands[first] ? 290.0 : 95.0);
      deck.gaps.push_back(first == second ? TurnGap{} : TurnGap{.until_s = -after_s, .from_s = after_s, .meets_s = 60.0});
    }
  }
  return deck;
}

void TestTheOrderIsTheBestOfAll() {
  std::mt19937 random(11);
  for (int round = 0; round < 200; ++round) {
    const Deck deck = DrawnDeck(random, 2 + round % 5);
    const DeckPlan plan = PlanDeck(deck.jobs, deck.gaps);
    Expect(plan.order.size() == deck.jobs.size(), "everybody has a place");
    std::vector<std::size_t> order(deck.jobs.size());
    std::iota(order.begin(), order.end(), std::size_t{0});
    double best = kNever;
    do best = std::min(best, CostOf(deck, StartsOf(deck, order)));
    while (std::next_permutation(order.begin(), order.end()));
    const double cost = CostOf(deck, plan.start_s);
    Expect(cost <= best * (1.0 + 1e-9) + 1e-6, "no other order lets them wait less");
    Expect(std::abs(plan.cost - cost) <= 1e-6, "and the plan says how much that is");
    for (std::size_t first = 0; first < deck.jobs.size(); ++first) {
      for (std::size_t second = 0; second < deck.jobs.size(); ++second) {
        if (first == second || plan.start_s[second] < plan.start_s[first]) continue;
        const double after_s = plan.start_s[second] - plan.start_s[first];
        Expect(after_s >= deck.gaps[first * deck.jobs.size() + second].from_s - 1e-6, "nobody begins into the way of another");
      }
    }
  }
}

void TestLandingsFollowEachOther() {
  // A landing, a take-off and a landing are ready at once: the two landings go together.
  Deck deck{{{.ready_s = 0.0}, {.ready_s = 0.0}, {.ready_s = 0.0}}, {}};
  const double after_s[3][3] = {{0.0, 290.0, 54.0}, {95.0, 0.0, 95.0}, {54.0, 290.0, 0.0}};
  for (const auto& row : after_s) {
    for (const double gap_s : row)
      deck.gaps.push_back(gap_s == 0.0 ? TurnGap{} : TurnGap{.until_s = -gap_s, .from_s = gap_s, .meets_s = 60.0});
  }
  const DeckPlan plan = PlanDeck(deck.jobs, deck.gaps);
  Expect(plan.order.front() == 1 && plan.start_s[2] - plan.start_s[0] == 54.0,
         "the short take-off first, then both landings in a row");
}

void TestWhoRunsOutOfChargeGoesFirst() {
  std::mt19937 random(3);
  Deck deck = DrawnDeck(random, 5);
  for (std::size_t job = 0; job < deck.jobs.size(); ++job) deck.jobs[job] = {.ready_s = 0.0, .waited_s = job == 4 ? 0.0 : 200.0};
  deck.jobs[4].due_s = 30.0;
  Expect(PlanDeck(deck.jobs, deck.gaps).start_s[4] <= 30.0, "in time, although the others wait for longer");
}

void TestWhoLivesOnItsReserveCountsMore() {
  Deck deck{{{.ready_s = 0.0, .waited_s = 60.0, .weight = 1.5}, {.ready_s = 0.0, .waited_s = 0.0, .weight = 1.5}}, {}};
  for (int pair = 0; pair < 4; ++pair)
    deck.gaps.push_back(pair % 3 == 0 ? TurnGap{} : TurnGap{.until_s = -90.0, .from_s = 90.0, .meets_s = 20.0});
  Expect(PlanDeck(deck.jobs, deck.gaps).order.front() == 0, "the one that has waited for longer");
  deck.jobs[1].low_s = 0.0;
  Expect(PlanDeck(deck.jobs, deck.gaps).order.front() == 1, "unless the other one lives on its reserve");
}

void TestAPlanStaysUnlessAnotherIsClearlyBetter() {
  Deck deck{{{.ready_s = 0.0, .waited_s = 10.0}, {.ready_s = 0.0, .waited_s = 11.0}}, {}};
  for (int pair = 0; pair < 4; ++pair)
    deck.gaps.push_back(pair % 3 == 0 ? TurnGap{} : TurnGap{.until_s = -40.0, .from_s = 40.0, .meets_s = 20.0});
  const std::vector<std::size_t> known{0, 1};
  Expect(PlanDeck(deck.jobs, deck.gaps, known).order == known, "a second more or less turns nothing round");
  deck.jobs[1].waited_s = 400.0;
  Expect(PlanDeck(deck.jobs, deck.gaps, known).order == std::vector<std::size_t>{1, 0}, "one that has waited for long");
}

// ---- who asks ----

void TestARequestEndsWithTheWait() {
  DeckOrder order;
  order.Ask("A", 100.0, {});
  order.Ask("A", 101.0, {});
  Expect(order.Asks("A", 101.0) && order.WaitedFor("A", 101.0) == 1.0, "it asks");
  Expect(!order.Asks("A", 200.0), "a request nobody repeats counts no more");
  order.Ask("A", 200.0, {});
  Expect(order.WaitedFor("A", 203.0) == 103.0, "but it has waited since it asked first");
  order.Finish("A");
  Expect(order.WaitedFor("A", 203.0) == 0.0, "until it had its turn");
  order.LetGoFirst("A", 260.0);
  Expect(order.GoesFirst("A", 259.0) && !order.GoesFirst("A", 261.0), "it goes first for a while");
  order.Ask("A", 300.0, {});
  order.Reset();
  Expect(!order.GoesFirst("A", 259.0) && !order.Asks("A", 300.0), "a new day");
}

}  // namespace

int main() try {
  TestACircleOfWaitsIsFound();
  TestAQueueIsNoCircle();
  TestCirclesAreToldApart();
  TestCirclesWithACommonMemberAreOne();
  TestTheAnswerDoesNotDependOnTheOrderOfTheWaits();
  TestTwoThatCrossMeet();
  TestHowNearTheyComeCountsWithHowLong();
  TestAPlaceFartherOnTheWayIsRoundItsCorner();
  TestWhenTheSecondMayBegin();
  TestWhoIsStillInTheWayIsFollowedOn();
  TestHowLongItStaysFast();
  TestHowItFliesAtATime();
  TestWhomItCanComePast();
  TestOnWhichSideItPasses();
  TestItStandsFirstAndGoesOnThen();
  TestItLosesAFewSecondsAndGoesOn();
  TestTheOrderIsTheBestOfAll();
  TestLandingsFollowEachOther();
  TestWhoRunsOutOfChargeGoesFirst();
  TestWhoLivesOnItsReserveCountsMore();
  TestAPlanStaysUnlessAnotherIsClearlyBetter();
  TestARequestEndsWithTheWait();
  std::cout << "AERODT_DECK_ORDER=PASS\n";
  return 0;
} catch (const std::exception& error) {
  std::cerr << "AERODT_DECK_ORDER=FAIL: " << error.what() << '\n';
  return 1;
}

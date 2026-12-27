// How busy the air over a deck will be, and when somebody can begin there who lets the others pass.

#include "aerodt/engine/simulation/deck_load.hpp"

#include <cmath>
#include <exception>
#include <iostream>
#include <stdexcept>
#include <vector>

namespace {

using namespace aerodt::engine::simulation;

constexpr double kNow = 30000.0;

void Expect(bool holds, const char* label) {
  if (!holds) throw std::runtime_error(label);
}

[[nodiscard]] bool Near(double a, double b) { return std::abs(a - b) < 1.0e-9; }

[[nodiscard]] DeckUse Landing(double in_s, const char* pad) { return {.from_s = kNow + in_s, .lands = true, .pad = pad}; }
[[nodiscard]] DeckUse TakeOff(double in_s, const char* pad) { return {.from_s = kNow + in_s, .pad = pad}; }

void TestAloneItBeginsWhenItComes() {
  const DeckSpacing spacing;
  Expect(Near(BeginsBehind({}, Landing(200, "F2"), spacing, kNow), kNow + 200), "nobody is there");
  Expect(Near(BeginsBehind({}, TakeOff(-40, "F1"), spacing, kNow), kNow), "not before now");
}

void TestItWaitsForWhoeverComesBeforeIt() {
  const DeckSpacing spacing;
  const DeckUse first = Landing(100, "F2"), own = Landing(120, "F2"), beside = Landing(120, "F4");
  Expect(Near(BeginsBehind(std::vector{first}, own, spacing, kNow), kNow + 100 + spacing.After(first, own)),
         "the pad has to be free again");
  Expect(BeginsBehind(std::vector{first}, beside, spacing, kNow) < BeginsBehind(std::vector{first}, own, spacing, kNow),
         "another pad is free sooner");
  Expect(Near(BeginsBehind(std::vector{first}, Landing(700, "F2"), spacing, kNow), kNow + 700),
         "it comes long after the other one");
}

void TestThoseBeforeItWaitForEachOther() {
  const DeckSpacing spacing;
  const std::vector<DeckUse> queue{Landing(10, "F2"), Landing(20, "F2"), Landing(30, "F2")};
  const double gap_s = spacing.After(queue[0], queue[1]);
  Expect(Near(BeginsBehind(queue, Landing(40, "F2"), spacing, kNow), kNow + 10 + 3 * gap_s), "one behind the other");
}

void TestWhoeverHasBegunDoesNotMoveBack() {
  const DeckSpacing spacing;
  std::vector<DeckUse> before{Landing(-30, "F2"), Landing(-20, "F4")};
  for (DeckUse& use : before) use.begun = true;
  const DeckUse own = TakeOff(0, "F1");
  Expect(Near(BeginsBehind(before, own, spacing, kNow), kNow - 20 + spacing.After(before[1], own)),
         "behind the later one of them");
}

void TestItLearnsTheDeck() {
  DeckSpacing spacing;
  const DeckUse landing = Landing(0, "F2"), next = Landing(0, "F4"), take_off = TakeOff(0, "F1");
  const double before_s = spacing.After(landing, next), other_s = spacing.After(landing, take_off);
  for (int look = 0; look < 500; ++look) spacing.Learn(true, true, false, 40.0);
  Expect(before_s > 60.0 && std::abs(spacing.After(landing, next) - 40.0) < 1.0, "what the ways over this deck show");
  Expect(Near(spacing.After(landing, take_off), other_s), "each kind of pair for itself");
  spacing.Learn(true, true, false, 5000.0);
  Expect(std::abs(spacing.After(landing, next) - 40.0) < 1.0, "two that never go one behind the other say nothing");
}

}  // namespace

int main() try {
  TestAloneItBeginsWhenItComes();
  TestItWaitsForWhoeverComesBeforeIt();
  TestThoseBeforeItWaitForEachOther();
  TestWhoeverHasBegunDoesNotMoveBack();
  TestItLearnsTheDeck();
  std::cout << "AERODT_DECK_LOAD=PASS\n";
  return 0;
} catch (const std::exception& error) {
  std::cerr << "AERODT_DECK_LOAD=FAIL: " << error.what() << '\n';
  return 1;
}

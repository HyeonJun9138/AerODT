// The right-hand lane from deck to deck: two that fly the same corridor in opposite directions do not meet on it.

#include <algorithm>
#include <cmath>
#include <exception>
#include <iostream>
#include <limits>
#include <numbers>
#include <ranges>
#include <stdexcept>
#include <vector>

#include "aerodt/models/scheduled_route.hpp"

namespace {

using namespace aerodt::models;
using aerodt::foundation::geodesy::Geodetic;
using aerodt::foundation::geodesy::kMetresPerDegree;
using Points = std::vector<Geodetic>;

const Geodetic kDeck{.latitude_deg = 37.5, .longitude_deg = 127.0, .altitude_m = 60.0};

struct Metres {
  double north{}, east{};
};

void Expect(bool holds, const char* label) {
  if (!holds) throw std::runtime_error(label);
}

[[nodiscard]] double EastPerDegree() { return kMetresPerDegree * std::cos(kDeck.latitude_deg * std::numbers::pi / 180.0); }
[[nodiscard]] Geodetic Place(double north_m, double east_m, double altitude_m) {
  return {.latitude_deg = kDeck.latitude_deg + north_m / kMetresPerDegree,
          .longitude_deg = kDeck.longitude_deg + east_m / EastPerDegree(),
          .altitude_m = altitude_m};
}
[[nodiscard]] Metres At(const Geodetic& place) {
  return {(place.latitude_deg - kDeck.latitude_deg) * kMetresPerDegree,
          (place.longitude_deg - kDeck.longitude_deg) * EastPerDegree()};
}
[[nodiscard]] bool Is(const Geodetic& place, double north_m, double east_m, double altitude_m) {
  const Metres at = At(place);
  return std::abs(at.north - north_m) < 0.05 && std::abs(at.east - east_m) < 0.05 &&
         std::abs(place.altitude_m - altitude_m) < 1.0e-9;
}

[[nodiscard]] bool Same(const Geodetic& a, const Geodetic& b) {
  return a.latitude_deg == b.latitude_deg && a.longitude_deg == b.longitude_deg && a.altitude_m == b.altitude_m;
}
[[nodiscard]] bool Same(const Points& a, const Points& b) {
  return std::ranges::equal(a, b, [](const Geodetic& one, const Geodetic& other) { return Same(one, other); });
}

// From a deck 1.5 km north to its corridor, 6 km along that one with a bend, and 1.5 km down to the other deck.
[[nodiscard]] AirLegs There() {
  const Geodetic leaves = Place(1500, 0, 300), bends = Place(4000, 0, 300), arrives = Place(7000, 2000, 300);
  return {.climb = {Place(0, 0, 60), leaves}, .cruise = {leaves, bends, arrives}, .descent = {arrives, Place(8500, 2000, 60)}};
}
const DeckPair kThere{.departure = Place(0, 0, 60), .arrival = Place(8500, 2000, 60)};
const DeckPair kBack{.departure = kThere.arrival, .arrival = kThere.departure};
[[nodiscard]] AirLegs Back() {
  AirLegs way = There();
  std::swap(way.climb, way.descent);
  for (Points* const leg : {&way.climb, &way.cruise, &way.descent}) std::ranges::reverse(*leg);
  return way;
}

// Every 10 m of a whole way.
[[nodiscard]] std::vector<Metres> Along(const AirLegs& way) {
  std::vector<Metres> places;
  for (const Points* const leg : {&way.climb, &way.cruise, &way.descent}) {
    for (std::size_t i = 1; i < leg->size(); ++i) {
      const Metres a = At((*leg)[i - 1]), b = At((*leg)[i]);
      const int steps = std::max(1, static_cast<int>(std::hypot(b.north - a.north, b.east - a.east) / 10.0));
      for (int step = 0; step <= steps; ++step) {
        const double share = static_cast<double>(step) / steps;
        places.push_back({a.north + (b.north - a.north) * share, a.east + (b.east - a.east) * share});
      }
    }
  }
  return places;
}

void TestTheLaneBeginsAndEndsAtTheDecks() {
  const AirLegs lane = RightLane(There(), kThere, 75.0);
  Expect(Is(lane.climb.front(), 0, 0, 60) && Is(lane.descent.back(), 8500, 2000, 60), "from the pad and to the pad");
  Expect(Is(lane.climb[1], kDeckMergeLengthM, 75, 60 + 240.0 / 3.0), "in the lane after the first stretch, as high as before");
  Expect(Is(lane.descent[lane.descent.size() - 2], 8500 - kDeckMergeLengthM, 2075, 60 + 240.0 / 3.0),
         "out of the lane at the last one");
  Expect(Is(lane.climb.back(), 1500, 75, 300) && Is(lane.cruise.front(), 1500, 75, 300), "the legs hang together");
  Expect(Same(lane.cruise.back(), lane.descent.front()), "and down to the deck as well");
}

void TestTheTwoDirectionsStayApart() {
  const std::vector<Metres> there = Along(RightLane(There(), kThere, 75.0)), back = Along(RightLane(Back(), kBack, 75.0));
  double nearest = std::numeric_limits<double>::infinity();
  for (const Metres& a : there) {
    const double from_deck = std::min(std::hypot(a.north, a.east), std::hypot(a.north - 8500, a.east - 2000));
    if (from_deck < kDeckMergeLengthM + 100.0) continue;
    for (const Metres& b : back) nearest = std::min(nearest, std::hypot(a.north - b.north, a.east - b.east));
  }
  Expect(nearest > 149.0 && nearest < 151.0, "twice the offset between them, away from the decks");
}

// Its climb turns by a right angle into the corridor, and the other one out of it into its descent.
void TestTheTwoDirectionsStayApartRoundABend() {
  const Geodetic bends = Place(1500, 0, 300), arrives = Place(1500, 6000, 300);
  const AirLegs way{.climb = {Place(0, 0, 60), bends}, .cruise = {bends, arrives}, .descent = {arrives, Place(3000, 6000, 60)}};
  AirLegs back{.climb = way.descent, .cruise = way.cruise, .descent = way.climb};
  for (Points* const leg : {&back.climb, &back.cruise, &back.descent}) std::ranges::reverse(*leg);
  const DeckPair decks{.departure = Place(0, 0, 60), .arrival = Place(3000, 6000, 60)};
  const std::vector<Metres> there = Along(RightLane(way, decks, 75.0)),
                            other = Along(RightLane(back, {decks.arrival, decks.departure}, 75.0));
  double nearest = std::numeric_limits<double>::infinity();
  for (const Metres& a : there) {
    if (std::min(std::hypot(a.north, a.east), std::hypot(a.north - 3000, a.east - 6000)) < kDeckMergeLengthM + 100.0) continue;
    for (const Metres& b : other) nearest = std::min(nearest, std::hypot(a.north - b.north, a.east - b.east));
  }
  Expect(nearest > 149.0, "twice the offset between them there as well");
}

void TestTheCruiseIsTheSameFromEveryPad() {
  AirLegs beside = There();
  beside.climb.front() = Place(0, 45, 60);
  Expect(Same(RightLane(beside, kThere, 75.0).cruise, RightLane(There(), kThere, 75.0).cruise), "from the pad beside");
}

void TestAShortWayToTheCorridor() {
  AirLegs way = There();
  way.climb.front() = Place(1100, 0, 60);  // 400 m only
  const AirLegs lane = RightLane(way, kThere, 75.0);
  Expect(Is(lane.climb[1], 1300, 75, 180), "half of it at the most");
}

void TestNothingToShift() {
  const AirLegs way = There();
  Expect(Same(RightLane(way, kThere, 0.0).climb, way.climb), "no offset");
  AirLegs hop = way;
  hop.cruise.clear();
  Expect(Same(RightLane(hop, kThere, 75.0).descent, way.descent), "no cruise");
}

}  // namespace

int main() try {
  TestTheLaneBeginsAndEndsAtTheDecks();
  TestTheTwoDirectionsStayApart();
  TestTheTwoDirectionsStayApartRoundABend();
  TestTheCruiseIsTheSameFromEveryPad();
  TestAShortWayToTheCorridor();
  TestNothingToShift();
  std::cout << "AERODT_RIGHT_LANE=PASS\n";
  return 0;
} catch (const std::exception& error) {
  std::cerr << "AERODT_RIGHT_LANE=FAIL: " << error.what() << '\n';
  return 1;
}

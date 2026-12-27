// Where the waiting places around a deck are, ring by ring.

#include <algorithm>
#include <cmath>
#include <exception>
#include <iostream>
#include <numbers>
#include <optional>
#include <stdexcept>
#include <vector>

#include "aerodt/engine/simulation/holding_queue.hpp"

namespace {

using namespace aerodt::engine::simulation;
using aerodt::foundation::geodesy::Geodetic;

constexpr double kPerDegree = aerodt::foundation::geodesy::kMetresPerDegree;
const Geodetic kDeck{.latitude_deg = 37.5, .longitude_deg = 127.0, .altitude_m = 150.0};

void Expect(bool holds, const char* label) {
  if (!holds) throw std::runtime_error(label);
}

[[nodiscard]] Geodetic Place(double north_m, double east_m, double altitude_m) {
  const double parallel = std::cos(kDeck.latitude_deg * std::numbers::pi / 180.0);
  return {.latitude_deg = kDeck.latitude_deg + north_m / kPerDegree,
          .longitude_deg = kDeck.longitude_deg + east_m / (kPerDegree * parallel),
          .altitude_m = altitude_m};
}

// A deck that is approached from the north.
[[nodiscard]] HoldingArea Area(double farther_m) {
  return {.anchor = kDeck,
          .entry = Place(1500.0, 0.0, 330.0),
          .rejoin = Place(500.0, 0.0, 260.0),
          .inner_m = 400.0,
          .outer_m = 600.0,
          .side_m = 60.0,
          .farther_m = farther_m};
}

[[nodiscard]] double OnFlatGround(double, double, double, std::optional<double>) { return 60.0; }

[[nodiscard]] double FromDeck(const Geodetic& point) { return Across(Relative(kDeck, point)); }

void TestTwoRingsAsLongAsNobodyAsksForMore() {
  const std::vector<SurveyedSite> sites = SurveyedSites(Area(0.0), OnFlatGround);
  Expect(sites.size() == 24, "twelve on each of two rings");
  Expect(std::ranges::all_of(sites, [](const SurveyedSite& site) { return site.ring == 1 || site.ring == 2; }),
         "and no other ring");
}

void TestAThirdRingLiesFartherOut() {
  const std::vector<SurveyedSite> before = SurveyedSites(Area(0.0), OnFlatGround);
  const std::vector<SurveyedSite> sites = SurveyedSites(Area(1000.0), OnFlatGround);
  Expect(sites.size() == 36, "twelve more");
  for (std::size_t at = 0; at < before.size(); ++at) {
    Expect(sites[at].ring == before[at].ring && sites[at].bearing_deg == before[at].bearing_deg &&
               IsSamePlace(sites[at].point, before[at].point),
           "the first two rings stay as they are");
  }
  for (std::size_t at = before.size(); at < sites.size(); ++at) {
    Expect(sites[at].ring == 3 && std::abs(FromDeck(sites[at].point) - 1000.0) < 2.0, "the third one at its distance");
  }
}

void TestAHillTakesPlacesOfOneRingOnly() {
  // It rises east of the deck, 800 m away and farther.
  const HoldingFloor hill = [](double, double longitude_deg, double, std::optional<double>) {
    const double east_m =
        (longitude_deg - kDeck.longitude_deg) * kPerDegree * std::cos(kDeck.latitude_deg * std::numbers::pi / 180.0);
    return east_m > 800.0 ? 900.0 : 60.0;
  };
  const std::vector<SurveyedSite> sites = SurveyedSites(Area(1000.0), hill);
  Expect(std::ranges::count(sites, 1, &SurveyedSite::ring) == 12 && std::ranges::count(sites, 2, &SurveyedSite::ring) == 12,
         "near the deck all remain");
  Expect(std::ranges::count(sites, 3, &SurveyedSite::ring) < 12, "over the hill there are none");
  Expect(std::ranges::none_of(sites, [](const SurveyedSite& site) { return site.ring == 3 && site.bearing_deg == 90; }),
         "not the one above it");
}

}  // namespace

int main() try {
  TestTwoRingsAsLongAsNobodyAsksForMore();
  TestAThirdRingLiesFartherOut();
  TestAHillTakesPlacesOfOneRingOnly();
  std::cout << "AERODT_HOLDING_AREA=PASS\n";
  return 0;
} catch (const std::exception& error) {
  std::cerr << "AERODT_HOLDING_AREA=FAIL: " << error.what() << '\n';
  return 1;
}

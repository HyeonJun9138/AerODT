// How high an aircraft hovers before the straight way out of a deck, or at the end of the way in, passes the roofs beside it.

#include "aerodt/engine/simulation/route_clearance.hpp"

#include <cmath>
#include <exception>
#include <iostream>
#include <limits>
#include <optional>
#include <stdexcept>
#include <vector>

#include "aerodt/engine/contracts/obstacle_source.hpp"

namespace {

using namespace aerodt::engine::simulation;
using aerodt::foundation::geodesy::GreatCircleDistance;
using aerodt::foundation::geodesy::Geodetic;

constexpr double kDeckM = 50.0;    // of the deck over the ellipsoid
constexpr double kGroundM = 40.0;  // of the ground all around
constexpr double kFarM = 800.0;    // to the end of the climb ...
constexpr double kLevelM = 345.0;  // ... and its altitude

void Expect(bool holds, const char* label) {
  if (!holds) throw std::runtime_error(label);
}

[[nodiscard]] Geodetic East(double metres, double altitude_m) {
  constexpr double kPerDegree = aerodt::foundation::geodesy::kMetresPerDegree;
  return {.latitude_deg = 37.5, .longitude_deg = 127.0 + metres / (kPerDegree * std::cos(37.5 * 0.017453292519943295)),
          .altitude_m = altitude_m};
}

struct Tower {
  double east_m{}, top_agl_m{};
};

class Towers final : public aerodt::engine::contracts::ObstacleSource {
 public:
  explicit Towers(std::vector<Tower> towers) : towers_(std::move(towers)) {}
  [[nodiscard]] std::optional<double> TopAgl(double latitude_deg, double longitude_deg, double radius_m) const override {
    if (towers_.empty()) return std::nullopt;
    double top = 0.0;
    for (const Tower& tower : towers_) {
      if (GreatCircleDistance(East(tower.east_m, 0.0), {.latitude_deg = latitude_deg, .longitude_deg = longitude_deg}) <= radius_m)
        top = std::max(top, tower.top_agl_m);
    }
    return top;
  }

 private:
  std::vector<Tower> towers_;
};

[[nodiscard]] double Hover(std::vector<Tower> towers, double hover_m = 30.0, const GroundHeight& ground = [](double, double) {
  return std::optional(kGroundM);
}) {
  return HoverOverRoofs(Towers(std::move(towers)), ground, East(0.0, kDeckM), East(kFarM, kLevelM), hover_m);
}

// The free height over a tower on the straight way out of a hover this high.
[[nodiscard]] double FreeOver(const Tower& tower, double hover_m) {
  const double share = tower.east_m / kFarM;
  return kDeckM + hover_m + (kLevelM - kDeckM - hover_m) * share - (kGroundM + tower.top_agl_m);
}

void TestLeavesAHoverThatIsHighEnough() {
  Expect(Hover({}) == 30.0, "a place nobody knows asks for nothing");
  Expect(Hover({{120.0, 20.0}}) == 30.0, "a low roof asks for nothing");
  Expect(Hover({{120.0, 20.0}}, 70.0) == 70.0, "the hover height of the deck itself is kept");
  Expect(Hover({{120.0, 155.0}}, 30.0, [](double, double) { return std::optional<double>(); }) == 30.0,
         "a roof on ground that nobody knows asks for nothing");
  Expect(Hover({{780.0, 600.0}}) == 30.0, "a roof at the height of the route is not a matter of the hover");
}

void TestRisesUntilTheWayPassesTheRoof() {
  const Tower tower{120.0, 155.0};
  const double hover = Hover({tower});
  Expect(hover > 30.0 && std::fmod(hover, 5.0) == 0.0, "a tower beside the deck raises the hover in steps of five metres");
  Expect(FreeOver(tower, 30.0) < 0.0, "without that the way goes through the tower");
  // The tower counts up to 15 m before and behind its middle, where the way is a few metres lower.
  Expect(FreeOver({tower.east_m - kHoverSideM, tower.top_agl_m}, hover) >= kRoofMarginM - 1.0, "the way passes the roof");
  Expect(FreeOver(tower, hover - 12.0) < kRoofMarginM, "and no higher than it takes");
  Expect(Hover({tower, {400.0, 60.0}}) == hover, "a roof farther out that is passed anyway changes nothing");
}

void TestNeverAboveTheRoute() {
  Expect(Hover({{100.0, 900.0}}) == kLevelM - kDeckM, "at most straight up to the end of the climb");
}

}  // namespace

int main() {
  try {
    TestLeavesAHoverThatIsHighEnough();
    TestRisesUntilTheWayPassesTheRoof();
    TestNeverAboveTheRoute();
  } catch (const std::exception& problem) {
    std::cerr << problem.what() << '\n';
    return 1;
  }
  return 0;
}

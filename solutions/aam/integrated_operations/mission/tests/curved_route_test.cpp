#include "aerodt/solutions/aam/mission/curved_route.hpp"

#include <cmath>
#include <iostream>
#include <numbers>
#include <stdexcept>
#include <vector>

using aerodt::solutions::aam::mission::CurvedRoute;
using aerodt::solutions::aam::mission::RouteWaypoint;

namespace {

constexpr double kPi = std::numbers::pi;

void Require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

bool Near(double a, double b, double within) { return std::abs(a - b) <= within; }

RouteWaypoint At(double north_m, double east_m, double up_m) { return {.position_ned_m = {north_m, east_m, -up_m}, .speed_mps = 60.0}; }

void StraightLegGoesDownAtItsEnd() {
  const std::vector<RouteWaypoint> points{At(0, 0, 30), At(0, 5000, 300), At(0, 5800, 30)};
  CurvedRoute way(points);
  Require(Near(way.LengthM(), 5800, 1e-6) && way.Curves().empty(), "a straight way is as long as its legs");
  Require(Near(way.HeadingAt(100), kPi / 2, 1e-9) && Near(way.UpAt(2500), 165, 1e-6), "heading and height along a leg");
  Require(Near(way.DescentFromM(), 5000, 1e-6) && Near(way.SlopeAt(5400), -270.0 / 800, 1e-9), "where the last leg goes down");
  const CurvedRoute::Place place = way.Follow(-7, 150);
  Require(Near(place.along_m, 150, 1e-6) && Near(place.right_m, 7, 1e-6), "south of a way to the east is to its right");
}

void CornerIsFlownRoundACurveOfTheCriteria() {
  const std::vector<RouteWaypoint> points{At(0, 0, 300), At(8000, 0, 300), At(8000, 8000, 300)};
  CurvedRoute way(points);
  Require(way.Curves().size() == 1 && Near(way.Curves()[0].radius_m, 2000, 1.0), "a right angle has a curve of two kilometres");
  Require(Near(way.LengthM(), 12000 + 2000 * kPi / 2, 2.0), "the curve is shorter than the corner");
  double along = 0;
  for (int step = 1; step <= 60; ++step) {
    const double turn = kPi / 2 * step / 60, north = 6000 + 2000 * std::sin(turn), east = 2000 - 2000 * std::cos(turn);
    if (step == 1) {
      for (double leg = 0; leg < 6000; leg += 100) Require(Near(way.Follow(leg, 0).right_m, 0, 1e-6), "on the first leg");
    }
    const CurvedRoute::Place place = way.Follow(north, east);
    Require(Near(place.right_m, 0, 0.5) && place.along_m > along, "on the curve");
    Require(Near(way.HeadingAt(place.along_m), turn, 1e-3), "the heading turns with the curve");
    along = place.along_m;
  }
  Require(Near(way.BendAt(6000 + 1000), 1.0 / 2000, 1e-6) && way.BendAt(100) == 0.0, "how much the way bends");
}

void DescentBeginsWithTheCurveBeforeIt() {
  const std::vector<RouteWaypoint> points{At(0, 0, 300), At(6000, 0, 300), At(6000, 800, 40)};
  const CurvedRoute way(points);
  const auto& curve = way.Curves().at(0);
  Require(Near(curve.radius_m, 800, 1.0) && way.DescentFromM() == curve.from_m, "a curve as long as the last leg, down from its beginning");
  Require(Near(way.UpAt(curve.from_m), 300, 1e-6) && Near(way.UpAt(curve.to_m), 40, 1e-6), "the height changes along the curve");
  Require(Near(way.UpAt((curve.from_m + curve.to_m) / 2), 170, 1e-6), "evenly");
}

void CurvesShareALegThatIsTooShortForBoth() {
  const std::vector<RouteWaypoint> points{At(0, 0, 300), At(6000, 0, 300), At(6000, 1500, 300), At(12000, 1500, 300)};
  const CurvedRoute way(points);
  const auto& curves = way.Curves();
  Require(curves.size() == 2 && curves[0].to_m <= curves[1].from_m + 1e-6, "one curve ends before the next begins");
  Require(Near(curves[0].radius_m, 750, 1.0) && Near(curves[1].radius_m, 750, 1.0), "and both take half of the leg");
}

void WayTurnsOnTheSpotWhereItIsTooSharpForACurve() {
  const std::vector<RouteWaypoint> points{At(0, 0, 80), At(1100, 0, 300), At(-2000, 150, 300)};
  const CurvedRoute way(points);
  const auto& curves = way.Curves();
  Require(curves.size() == 1 && curves[0].radius_m == 0.0, "nearly back where it came from");
  Require(Near(curves[0].from_m, 1100, 1e-6) && Near(way.WaypointAtM(1), 1100, 1e-6), "at the place itself");
}

void WayThatComesBackIsFollowedInItsOrder() {
  const std::vector<RouteWaypoint> points{At(0, 0, 300), At(1000, 0, 300), At(400, 0, 300), At(3000, 0, 300)};
  CurvedRoute way(points);
  Require(Near(way.LengthM(), 1000 + 600 + 2600, 1e-6), "there, back and there again");
  for (double north = 0; north <= 1000; north += 25) Require(Near(way.Follow(north, 0).along_m, north, 1e-6), "out");
  for (double north = 975; north >= 400; north -= 25) Require(Near(way.Follow(north, 0).along_m, 2000 - north, 1e-6), "back");
  for (double north = 425; north <= 3000; north += 25) Require(Near(way.Follow(north, 0).along_m, 1200 + north, 1e-6), "and on");
}

void AircraftCarriedOffFindsItsWayAgain() {
  const std::vector<RouteWaypoint> points{At(0, 0, 300), At(1000, 0, 300), At(1000, 4000, 300)};
  CurvedRoute way(points);
  way.Follow(200, 0);
  const CurvedRoute::Place off = way.Follow(700, -900);
  Require(off.right_m < -800 && Near(off.off_m, std::abs(off.right_m), 60), "it is left of the way, and how far");
  Require(way.Follow(1000, 1200).along_m > off.along_m + 500, "farther on than anybody gets who stays on the way");
}

}  // namespace

int main() {
  try {
    StraightLegGoesDownAtItsEnd();
    CornerIsFlownRoundACurveOfTheCriteria();
    DescentBeginsWithTheCurveBeforeIt();
    CurvesShareALegThatIsTooShortForBoth();
    WayTurnsOnTheSpotWhereItIsTooSharpForACurve();
    WayThatComesBackIsFollowedInItsOrder();
    AircraftCarriedOffFindsItsWayAgain();
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
  return 0;
}

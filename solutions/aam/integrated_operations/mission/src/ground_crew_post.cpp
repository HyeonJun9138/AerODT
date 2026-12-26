// Where a marshaller stands.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/mission/ground_crew.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using models::EastNorth;

namespace {

constexpr double kPersonRoomM = 2.0;  // between somebody and what may pass them

[[nodiscard]] double Metres(const EastNorth& a, const EastNorth& b) { return Hypot(a.east_m - b.east_m, a.north_m - b.north_m); }

// The platform as a rectangle in its own axes, so that posts on a rotated deck stay on it.
struct Rectangle {
  EastNorth origin;
  EastNorth along;
  EastNorth across;
  double width_m{};
  double height_m{};
  double corner_m{};

  [[nodiscard]] bool Holds(const EastNorth& p) const {
    const EastNorth from{p.east_m - origin.east_m, p.north_m - origin.north_m};
    const double x = foundation::numeric::Sum({from.east_m * along.east_m, from.north_m * along.north_m});
    const double y = foundation::numeric::Sum({from.east_m * across.east_m, from.north_m * across.north_m});
    if (!(1 <= x && x <= width_m - 1 && 1 <= y && y <= height_m - 1)) return false;
    if (corner_m <= 1) return true;
    const double cx = MaxOf(corner_m, MinOf(width_m - corner_m, x));
    const double cy = MaxOf(corner_m, MinOf(height_m - corner_m, y));
    return Hypot(x - cx, y - cy) <= corner_m - 1;
  }
};

[[nodiscard]] std::optional<Rectangle> RectangleOf(const models::DeckGround& ground) {
  if (ground.corners.size() != 4) return std::nullopt;
  const EastNorth& origin = ground.corners[0];
  const EastNorth u{ground.corners[1].east_m - origin.east_m, ground.corners[1].north_m - origin.north_m};
  const EastNorth v{ground.corners[3].east_m - origin.east_m, ground.corners[3].north_m - origin.north_m};
  const double width = Hypot(u.east_m, u.north_m);
  const double height = Hypot(v.east_m, v.north_m);
  if (MinOf(width, height) <= 2) return std::nullopt;
  return Rectangle{origin, {u.east_m / width, u.north_m / width}, {v.east_m / height, v.north_m / height}, width, height,
                   MinOf(MinOf(ground.corner_radius_m, width / 2), height / 2)};
}

// Out of the way of everything that passes or stands here.
[[nodiscard]] bool IsClear(const EastNorth& p, const models::DeckGround& ground, double aircraft_radius_m) {
  for (const models::DeckTaxiway& taxiway : ground.taxiways) {
    const double clearance = MaxOf(aircraft_radius_m, taxiway.width_m / 2) + kPersonRoomM;
    for (std::size_t i = 1; i < taxiway.points.size(); ++i) {
      if (SegmentDistance(p, taxiway.points[i - 1], taxiway.points[i]) < clearance) return false;
    }
  }
  for (const models::DeckPlace& gate : ground.gates) {
    if (Metres(p, *gate.center) < MaxOf(aircraft_radius_m, gate.radius_m.value_or(0.0)) + kPersonRoomM) return false;
  }
  const auto near = [&p](const models::DeckPlace& place) {
    return Metres(p, *place.center) < place.safety_radius_m.value_or(place.radius_m.value_or(2.0)) + kPersonRoomM;
  };
  return !(ground.fatos && std::any_of(ground.fatos->begin(), ground.fatos->end(), near)) &&
         std::none_of(ground.chargers.begin(), ground.chargers.end(), near) &&
         std::none_of(ground.boarding_points.begin(), ground.boarding_points.end(), near);
}

}  // namespace

double SegmentDistance(const EastNorth& p, const EastNorth& a, const EastNorth& b) {
  const double dx = b.east_m - a.east_m;
  const double dy = b.north_m - a.north_m;
  const double length = dx * dx + dy * dy;
  const double t = length != 0.0 ? MaxOf(0.0, MinOf(1.0, ((p.east_m - a.east_m) * dx + (p.north_m - a.north_m) * dy) / length)) : 0.0;
  return Hypot(p.east_m - a.east_m - t * dx, p.north_m - a.north_m - t * dy);
}

std::optional<EastNorth> MarshallerPost(const models::DeckGround& ground, const models::BoardingDeck& deck, const models::DeckPlace& gate,
                                        double aircraft_radius_m) {
  const std::optional<Rectangle> platform = RectangleOf(ground);
  if (!platform) return std::nullopt;
  const models::DeckAxes axes(*deck.frame);
  const models::DeckObstacles facilities = models::ObstaclesOf(deck);
  const EastNorth& centre = *gate.center;
  const double radius = MaxOf(gate.radius_m.value_or(6.0), aircraft_radius_m) + 3;
  for (const double distance : {radius, radius + 4, radius + 8}) {
    for (int i = 0; i < 24; ++i) {
      const double angle = i * (2 * foundation::numeric::kPi) / 24;
      const EastNorth point{centre.east_m + distance * std::cos(angle), centre.north_m + distance * std::sin(angle)};
      if (platform->Holds(point) && !models::Blocked(axes.ToDeck(point), facilities.boxes) && IsClear(point, ground, aircraft_radius_m)) {
        return point;
      }
    }
  }
  return std::nullopt;
}

}  // namespace aerodt::solutions::aam::mission

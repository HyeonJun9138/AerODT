// Where a stand's ground crew waits and stands, and how they walk there.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <optional>
#include <span>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::models {

using foundation::numeric::Hypot;
using foundation::numeric::MinOf;

DeckPoint ClearOf(DeckPoint point, DeckPoint away, std::span<const DeckBox> boxes, std::span<const DeckRing> rings, double limit_m,
                  double clearance_m) {
  const int steps = static_cast<int>(limit_m / 0.05);
  for (int k = 0; k <= steps; ++k) {
    const DeckPoint candidate{point.x_m + away.x_m * k * 0.05, point.y_m + away.y_m * k * 0.05};
    const DeckPoint reach{candidate.x_m - away.x_m * clearance_m, candidate.y_m - away.y_m * clearance_m};
    if (!Blocked(candidate, boxes, rings) && !Blocked(reach, {}, rings)) return candidate;
  }
  return {point.x_m + away.x_m * limit_m, point.y_m + away.y_m * limit_m};
}

std::optional<CrewStation> StationOf(const BoardingDeck& deck, std::string_view gate, CrewRole role) {
  const auto point = std::find_if(deck.boarding_points.begin(), deck.boarding_points.end(),
                                  [&](const BoardingDeck::BoardingPoint& p) { return p.gate && *p.gate == gate; });
  if (point == deck.boarding_points.end() || !point->lounge || !point->lounge->crew) return std::nullopt;
  const StandLounge::CrewPlaces& crew = *point->lounge->crew;
  const DeckAxes axes(*deck.frame);
  std::vector<DeckPoint> way = axes.ToDeck(*crew.way);
  // A diagonal lounge's box reaches past its real doorway. Continue straight out
  // through that doorway until the walks over the deck can begin.
  const DeckBox room = BoxOf(*point->lounge, axes);
  if (way.size() >= 2 && Blocked(way.back(), std::span(&room, 1))) {
    const DeckPoint before = way[way.size() - 2];
    const DeckPoint door = way.back();
    const double distance = Hypot(before.x_m - door.x_m, before.y_m - door.y_m);
    if (distance > .001) {
      const DeckPoint out{(door.x_m - before.x_m) / distance, (door.y_m - before.y_m) / distance};
      double run = std::numeric_limits<double>::infinity();
      if (std::abs(out.x_m) > 1e-6) run = MinOf(run, ((out.x_m > 0 ? room.max_x_m : room.min_x_m) - door.x_m) / out.x_m);
      if (std::abs(out.y_m) > 1e-6) run = MinOf(run, ((out.y_m > 0 ? room.max_y_m : room.min_y_m) - door.y_m) / out.y_m);
      run += .02;
      const DeckPoint outside{door.x_m + out.x_m * run, door.y_m + out.y_m * run};
      const DeckObstacles others = ObstaclesOf(deck, &*point);
      if (others.bounds.Contains(outside) && std::none_of(others.boxes.begin(), others.boxes.end(), [&](const DeckBox& box) {
            return Crosses(door, outside, box);
          })) {
        way.push_back(outside);
      }
    }
  }
  const std::vector<EastNorth>& spots = *crew.spots;
  const std::int64_t place = foundation::numeric::FloorModulo(static_cast<std::int64_t>(role), static_cast<std::int64_t>(spots.size()));
  const DeckPoint spot = axes.ToDeck(spots[static_cast<std::size_t>(place)]);
  return CrewStation{spot, std::move(way), *crew.bearing_deg};
}

std::vector<DeckPoint> CrewWay(const CrewStation& station, DeckPoint target, const DeckObstacles& deck, std::span<const DeckRing> rings) {
  std::vector<DeckPoint> way{station.spot};
  way.insert(way.end(), station.way.begin(), station.way.end());
  for (std::size_t i = 1; i < way.size(); ++i) {
    if (std::any_of(rings.begin(), rings.end(), [&](const DeckRing& ring) { return Crosses(way[i - 1], way[i], ring); })) return {};
  }
  const std::vector<DeckPoint> outside = FindWalk(way.back(), target, deck, rings);
  if (outside.empty()) return {};
  way.insert(way.end(), outside.begin() + 1, outside.end());
  return way;
}

}  // namespace aerodt::models

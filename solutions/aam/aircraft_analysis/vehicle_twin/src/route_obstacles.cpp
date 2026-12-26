#include "aerodt/solutions/aam/aircraft_analysis/route_obstacles.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/integer_set.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::FloorDivide;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::IntegerSet;
using foundation::records::Json;

constexpr const char* kNothingToCompare = "min() iterable argument is empty";

[[nodiscard]] bool Inside(const std::vector<GroundPoint>& ring, const GroundPoint& place) {
  bool inside = false;
  const GroundPoint* previous = &ring.back();
  for (const GroundPoint& point : ring) {
    if ((point.north_m > place.north_m) != (previous->north_m > place.north_m)) {
      const double cross = previous->east_m + (place.north_m - previous->north_m) * (point.east_m - previous->east_m) /
                                                  (point.north_m - previous->north_m);
      if (place.east_m < cross) inside = !inside;
    }
    previous = &point;
  }
  return inside;
}

// The distance from a place to a line of two points or more.
[[nodiscard]] double LineDistance(const GroundPoint& place, std::span<const GroundPoint> line) {
  if (line.size() < 2) throw std::invalid_argument(kNothingToCompare);
  double nearest = NearestOnSegment(place, line[0], line[1]).distance_m;
  for (std::size_t i = 2; i < line.size(); ++i)
    nearest = MinOf(nearest, NearestOnSegment(place, line[i - 1], line[i]).distance_m);
  return nearest;
}

// The number of the grid's row or column a coordinate lies in.
[[nodiscard]] std::int64_t SquareOf(double metres) {
  const double number = FloorDivide(metres, kGridM);
  if (std::isnan(number)) throw std::invalid_argument("cannot convert float NaN to integer");
  // Farther out than this nothing is built; the squares there need not be told apart.
  constexpr double kFarthest = 1e15;
  return static_cast<std::int64_t>(ClampOf(number, -kFarthest, kFarthest));
}

}  // namespace

double ClimbSlope(double cruise_mps) { return MinOf(kClimbSlope, kConversionClimbMps / MaxOf(1.0, 0.7 * cruise_mps)); }

SegmentPoint NearestOnSegment(const GroundPoint& place, const GroundPoint& a, const GroundPoint& b) {
  const double an = place.north_m - a.north_m;
  const double ae = place.east_m - a.east_m;
  const double bn = b.north_m - a.north_m;
  const double be = b.east_m - a.east_m;
  const double length = bn * bn + be * be;
  const double t = length <= 0 ? 0.0 : ClampOf((an * bn + ae * be) / length, 0.0, 1.0);
  return {t, Hypot(an - t * bn, ae - t * be)};
}

std::vector<GroundPoint> RoutePolyline(std::span<const RouteCorner> corners) {
  std::vector<GroundPoint> line{{0.0, 0.0}};
  for (const RouteCorner& corner : corners) line.push_back(corner.place);
  return line;
}

Building::Building(double top, std::string building_name, std::vector<GroundPoint> corners)
    : top_m(top), name(std::move(building_name)), ring(std::move(corners)) {
  if (ring.empty()) throw std::invalid_argument(kNothingToCompare);
  low = high = ring.front();
  for (const GroundPoint& point : ring) {
    low = {MinOf(low.north_m, point.north_m), MinOf(low.east_m, point.east_m)};
    high = {MaxOf(high.north_m, point.north_m), MaxOf(high.east_m, point.east_m)};
  }
}

double Building::Distance(const GroundPoint& place) const {
  if (Inside(ring, place)) return 0.0;
  double nearest = NearestOnSegment(place, ring.back(), ring.front()).distance_m;  // the wall that closes the ring
  for (std::size_t i = 1; i < ring.size(); ++i)
    nearest = MinOf(nearest, NearestOnSegment(place, ring[i - 1], ring[i]).distance_m);
  return nearest;
}

DeckDisc DeckDisc::FromPlatform(const GroundPoint& vertiport, const Json& platform) {
  // A pair of the layout: east and north, or length and width.
  const auto pair = [&](std::string_view name, double otherwise) {
    const Json* given = platform.Find(name);
    return given ? std::array{given->At(0).AsReal(), given->At(1).AsReal()} : std::array{otherwise, otherwise};
  };
  const auto [east_m, north_m] = pair("outline_center_m", 0.0);
  double radius_m = platform.RealIf("outline_radius_m").value_or(0.0);
  if (radius_m == 0) {
    const auto [length_m, width_m] = pair("size_m", 60.0);
    radius_m = Hypot(length_m, width_m) / 2;
  }
  return {vertiport.north_m + north_m, vertiport.east_m + east_m, radius_m};
}

std::size_t ObstacleField::SquareHash::operator()(const Square& square) const {
  return std::hash<std::uint64_t>{}(static_cast<std::uint64_t>(square.north) * 0x9E3779B97F4A7C15ULL ^
                                    static_cast<std::uint64_t>(square.east));
}

ObstacleField::ObstacleField(const std::vector<BuildingPointer>& buildings, std::vector<DeckDisc> decks,
                             std::optional<BuildingSource> source)
    : decks_(std::move(decks)), source_(std::move(source)) {
  for (const BuildingPointer& building : buildings) {
    const bool of_a_deck = std::any_of(decks_.begin(), decks_.end(), [&](const DeckDisc& deck) {
      return building->Distance({deck.north_m, deck.east_m}) < deck.radius_m;
    });
    if (!of_a_deck) buildings_.push_back(building);
  }
  cleared_ = buildings.size() - buildings_.size();
  for (std::size_t index = 0; index < buildings_.size(); ++index) {
    const Building& building = *buildings_[index];
    const Square first{SquareOf(building.low.north_m), SquareOf(building.low.east_m)};
    const Square last{SquareOf(building.high.north_m), SquareOf(building.high.east_m)};
    for (std::int64_t north = first.north; north <= last.north; ++north) {
      for (std::int64_t east = first.east; east <= last.east; ++east)
        grid_[{north, east}].push_back(static_cast<std::int64_t>(index));
    }
  }
}

std::vector<ObstacleField::BuildingPointer> ObstacleField::Near(const GroundPoint& place, double radius_m) const {
  const Square first{SquareOf(place.north_m - radius_m), SquareOf(place.east_m - radius_m)};
  const Square last{SquareOf(place.north_m + radius_m), SquareOf(place.east_m + radius_m)};
  IntegerSet found;
  for (std::int64_t north = first.north; north <= last.north; ++north) {
    for (std::int64_t east = first.east; east <= last.east; ++east) {
      const auto square = grid_.find({north, east});
      if (square == grid_.end()) continue;
      for (const std::int64_t index : square->second) found.Insert(index);
    }
  }
  std::vector<BuildingPointer> near;
  for (const std::int64_t index : found) {
    const BuildingPointer& building = buildings_[static_cast<std::size_t>(index)];
    const GroundPoint& low = building->low;
    const GroundPoint& high = building->high;
    if (low.north_m - radius_m <= place.north_m && place.north_m <= high.north_m + radius_m &&
        low.east_m - radius_m <= place.east_m && place.east_m <= high.east_m + radius_m &&
        building->Distance(place) <= radius_m) {
      near.push_back(building);
    }
  }
  return near;
}

ObstacleField::BuildingPointer ObstacleField::Highest(const GroundPoint& place, double radius_m) const {
  BuildingPointer highest;
  for (const BuildingPointer& building : Near(place, radius_m)) {
    if (!highest || building->top_m > highest->top_m) highest = building;
  }
  return highest;
}

double ObstacleField::TopNear(const GroundPoint& place, double radius_m) const {
  const BuildingPointer building = Highest(place, radius_m);
  return building ? building->top_m : 0.0;
}

ObstacleField::BuildingPointer ObstacleField::Hit(const GroundPoint& place, double height_m) const {
  for (const BuildingPointer& building : Near(place, 0.0)) {
    if (height_m < building->top_m) return building;
  }
  return nullptr;
}

bool ObstacleField::OnDeck(const GroundPoint& place) const {
  return std::any_of(decks_.begin(), decks_.end(), [&](const DeckDisc& deck) {
    return GroundDistance(place, {deck.north_m, deck.east_m}) <= deck.radius_m + kDeckMarginM;
  });
}

RouteBuildings RouteBuildings::FromRecord(const Json& document) {
  RouteBuildings kept;
  const Json& origin = document.At("origin");
  kept.latitude_deg = origin.At("latitude").AsReal();
  kept.longitude_deg = origin.At("longitude").AsReal();
  // Each building: its height, its name and its corners in one row, north, east, north, east, ...
  for (const Json& entry : document.At("buildings").AsList()) {
    const Json::List& flat = entry.At(2).AsList();
    std::vector<GroundPoint> ring;
    ring.reserve(flat.size() / 2);
    for (std::size_t i = 1; i < flat.size(); i += 2) ring.push_back({flat[i - 1].AsReal(), flat[i].AsReal()});
    kept.buildings.emplace_back(entry.At(0).AsReal(), entry.At(1).AsText(), std::move(ring));
  }
  for (const Json& point : document.At("route").At("line").AsList())
    kept.line.push_back({point.At(0).AsReal(), point.At(1).AsReal()});
  kept.corridor_m = document.At("corridor_m").AsReal();
  kept.source = document.At("source").AsText();
  kept.fetched = document.At("fetched").AsText();
  return kept;
}

ObstacleField RouteField(const RouteBuildings& kept, const SiteFrame& frame, std::span<const GroundPoint> route,
                         std::vector<DeckDisc> decks) {
  // The file's footprints are about its own origin; a deck moved since (VertiSim) moves the frame with it.
  const double shift_north_m = (kept.latitude_deg - frame.latitude_deg) * frame.north_m_per_deg;
  const double shift_east_m = (kept.longitude_deg - frame.longitude_deg) * frame.east_m_per_deg;
  const auto shifted = [&](std::vector<GroundPoint> points) {
    for (GroundPoint& point : points) point = {point.north_m + shift_north_m, point.east_m + shift_east_m};
    return points;
  };
  std::vector<ObstacleField::BuildingPointer> buildings;
  buildings.reserve(kept.buildings.size());
  for (const Building& building : kept.buildings)
    buildings.push_back(std::make_shared<const Building>(building.top_m, building.name, shifted(building.ring)));
  // The route's corners must lie well inside the kept strip (its bend is flown up to 90 m inside the corner).
  const std::vector<GroundPoint> line = shifted(kept.line);
  const double reach_m = kept.corridor_m - kWingSideM - 100.0;
  const bool covered = std::all_of(route.begin(), route.end(),
                                   [&](const GroundPoint& corner) { return LineDistance(corner, line) < reach_m; });
  return ObstacleField(buildings, std::move(decks), BuildingSource{false, kept.source, kept.fetched, kept.corridor_m, covered});
}

}  // namespace aerodt::solutions::aam::aircraft_analysis

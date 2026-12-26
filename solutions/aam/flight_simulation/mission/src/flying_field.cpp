#include "aerodt/solutions/aam/flight_simulation/flying_field.hpp"

#include <algorithm>
#include <array>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::AircraftState;
using foundation::numeric::CeilToInteger;
using foundation::numeric::FloorToInteger;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using models::PlanBounds;

constexpr double kSquareM = 48.0;
constexpr std::size_t kFewBuildings = 48;
// A return is looked along in steps of this length.
constexpr double kLookM = 10.0;
constexpr std::array kBesideTheWay{-1.0, -.5, .5, 1.0};  // of its reach

PlanBounds BoundsOf(const FlightSite::Building& building) {
  if (building.footprint.empty()) throw std::invalid_argument("A building without an outline.");
  PlanBounds bounds{building.footprint[0].north_m, building.footprint[0].north_m, building.footprint[0].east_m,
                    building.footprint[0].east_m};
  for (const PlanPoint& corner : building.footprint) {
    bounds.south_m = MinOf(bounds.south_m, corner.north_m);
    bounds.north_m = MaxOf(bounds.north_m, corner.north_m);
    bounds.west_m = MinOf(bounds.west_m, corner.east_m);
    bounds.east_m = MaxOf(bounds.east_m, corner.east_m);
  }
  return bounds;
}

bool WithinReach(const PlanBounds& bounds, double north_m, double east_m, double reach_m) {
  return bounds.south_m - reach_m <= north_m && north_m <= bounds.north_m + reach_m && bounds.west_m - reach_m <= east_m &&
         east_m <= bounds.east_m + reach_m;
}

}  // namespace

FlyingField::FlyingField(FlightSite site, std::shared_ptr<const FlightSurroundings> surroundings)
    : site_(std::move(site)), surroundings_(std::move(surroundings)), landmarks_(LandmarksOf(site_)) {
  roofs_.reserve(site_.buildings.size());
  for (std::size_t i = 0; i < site_.buildings.size(); ++i) {
    const FlightSite::Building& building = site_.buildings[i];
    const auto landmark =
        std::find_if(landmarks_.begin(), landmarks_.end(), [i](const Landmark& item) { return item.building == i; });
    Roof roof{.building = i, .shape = landmark == landmarks_.end() ? nullptr : landmark->shape};
    const std::optional<PlanBounds> covered = roof.shape != nullptr ? roof.shape->Bounds() : std::nullopt;
    roof.bounds = covered ? *covered : BoundsOf(building);
    // A tower in the valley under a hilltop pad is no obstacle up here.
    roof.top_m = roof.shape != nullptr ? roof.shape->HeightM() + GroundRise(roof.shape->NorthM(), roof.shape->EastM())
                                       : building.height_m + GroundRise((roof.bounds.south_m + roof.bounds.north_m) / 2,
                                                                        (roof.bounds.west_m + roof.bounds.east_m) / 2);
    roofs_.push_back(roof);
  }
  by_squares_ = roofs_.size() > kFewBuildings;
  if (!by_squares_) return;
  for (std::size_t index = 0; index < roofs_.size(); ++index) {
    const Squares own = covered_.emplace_back(SquaresOf(roofs_[index].bounds));
    for (std::int64_t i = own.south; i <= own.north; ++i) {
      for (std::int64_t j = own.west; j <= own.east; ++j) squares_[{i, j}].push_back(index);
    }
  }
}

FlyingField::Squares FlyingField::SquaresOf(const PlanBounds& box) {
  return {FloorToInteger(box.south_m / kSquareM), FloorToInteger(box.north_m / kSquareM), FloorToInteger(box.west_m / kSquareM),
          FloorToInteger(box.east_m / kSquareM)};
}

std::optional<double> FlyingField::TerrainRise(double north_m, double east_m) const {
  if (!site_.terrain) {
    const double distance = Hypot(north_m, east_m);
    if (surroundings_ && distance > surroundings_->RadiusM()) return surroundings_->Rise(north_m, east_m);
    return distance <= site_.range_m.Or(0.0) ? std::optional<double>(0.0) : std::nullopt;
  }
  const FlightSite::Terrain& grid = *site_.terrain;
  const std::int64_t size = 2 * grid.half_cells;
  const double row = north_m / grid.spacing_m + static_cast<double>(grid.half_cells);
  const double column = east_m / grid.spacing_m + static_cast<double>(grid.half_cells);
  const double edge = MinOf(MinOf(MinOf(row, column), static_cast<double>(size) - row), static_cast<double>(size) - column);
  if (edge < 0) return surroundings_ ? surroundings_->Rise(north_m, east_m) : std::nullopt;
  const std::int64_t south = std::min(FloorToInteger(row), size - 1), west = std::min(FloorToInteger(column), size - 1);
  const double up = row - static_cast<double>(south), across = column - static_cast<double>(west);
  const std::vector<double>& low = grid.rise_m.at(static_cast<std::size_t>(south));
  const std::vector<double>& high = grid.rise_m.at(static_cast<std::size_t>(south) + 1);
  const auto between = [&](const std::vector<double>& heights) {
    return heights.at(static_cast<std::size_t>(west)) * (1 - across) + heights.at(static_cast<std::size_t>(west) + 1) * across;
  };
  const double local = between(low) * (1 - up) + between(high) * up;
  // Only the last cell, outside the exercise, joins the ground of the map.
  if (edge < 1.0 && surroundings_) {
    if (const std::optional<double> regional = surroundings_->Rise(north_m, east_m)) {
      return *regional + (local - *regional) * edge;
    }
  }
  return local;
}

double FlyingField::GroundRise(double north_m, double east_m) const {
  const std::optional<double> rise = TerrainRise(north_m, east_m);
  return rise && *rise != 0.0 ? *rise : 0.0;
}

bool FlyingField::Touches(const Roof& roof, double north_m, double east_m, double altitude_m, double reach_m) const {
  if (roof.shape != nullptr) {
    const double height = altitude_m - roof.top_m + roof.shape->HeightM();
    return roof.shape->Touches(north_m, east_m, height, height, reach_m);
  }
  const std::vector<PlanPoint>& footprint = site_.buildings[roof.building].footprint;
  return Contains(footprint, north_m, east_m) || DistanceToEdge(footprint, north_m, east_m) < reach_m;
}

std::string FlyingField::NameOf(const Roof& roof) const {
  if (roof.shape != nullptr) return roof.shape->Name();
  const std::string& label = site_.buildings[roof.building].label;
  return label.empty() ? "건물" : label;
}

std::optional<std::string> FlyingField::ObstacleAt(double north_m, double east_m, double altitude_m, double reach_m) const {
  std::optional<std::string> obstacle;
  VisitNear({north_m - reach_m, north_m + reach_m, east_m - reach_m, east_m + reach_m}, [&](const Roof& roof) {
    if (altitude_m > roof.top_m + reach_m || !WithinReach(roof.bounds, north_m, east_m, reach_m)) return false;
    if (!Touches(roof, north_m, east_m, altitude_m, reach_m)) return false;
    obstacle = NameOf(roof);
    return true;
  });
  return obstacle;
}

std::optional<std::string> FlyingField::ObstacleBetween(const AircraftState& before, const AircraftState& now,
                                                        double reach_m) const {
  const double south = MinOf(now.north_m, before.north_m), north = MaxOf(now.north_m, before.north_m);
  const double west = MinOf(now.east_m, before.east_m), east = MaxOf(now.east_m, before.east_m);
  std::optional<std::string> obstacle;
  VisitNear({south - reach_m, north + reach_m, west - reach_m, east + reach_m}, [&](const Roof& roof) {
    if (now.altitude_m > roof.top_m + reach_m) return false;
    if (north < roof.bounds.south_m - reach_m || south > roof.bounds.north_m + reach_m || east < roof.bounds.west_m - reach_m ||
        west > roof.bounds.east_m + reach_m) {
      return false;
    }
    if (!Touches(roof, now.north_m, now.east_m, now.altitude_m, reach_m) &&
        !Touches(roof, before.north_m, before.east_m, before.altitude_m, reach_m)) {
      return false;
    }
    obstacle = NameOf(roof);
    return true;
  });
  return obstacle;
}

double FlyingField::HighestOnTheWayHome(double north_m, double east_m, double reach_m, Ground ground) const {
  if (Hypot(north_m, east_m) < 1.0 || (!site_.terrain && !by_squares_ && !surroundings_)) return 0.0;
  return HighestBetween({north_m, east_m}, {0.0, 0.0}, reach_m, ground);
}

double FlyingField::HighestBetween(const PlanPoint& from, const PlanPoint& to, double reach_m, Ground look) const {
  const double way_north = from.north_m - to.north_m, way_east = from.east_m - to.east_m;
  double highest = 0.0;
  const std::int64_t steps = std::max<std::int64_t>(1, CeilToInteger(Hypot(way_north, way_east) / kLookM));
  for (std::int64_t k = 0; k <= steps; ++k) {
    const double left = 1 - static_cast<double>(k) / static_cast<double>(steps);
    const double north = to.north_m + way_north * left, east = to.east_m + way_east * left;
    const double ground = GroundRise(north, east);
    // The squares of the map are good enough to climb over, never for a contact.
    highest = MaxOf(highest, ground + (surroundings_ ? surroundings_->Roof(north, east, reach_m) : 0.0));
    if (look == Ground::kBeside) {
      const double way = MaxOf(1.0, Hypot(way_north, way_east));
      for (const double share : kBesideTheWay) {
        const double side_m = share * reach_m / way;
        highest = MaxOf(highest, GroundRise(north - side_m * way_east, east + side_m * way_north));
      }
    }
    VisitNear({north - reach_m, north + reach_m, east - reach_m, east + reach_m}, [&](const Roof& roof) {
      const std::vector<PlanPoint>& footprint = site_.buildings[roof.building].footprint;
      if (WithinReach(roof.bounds, north, east, reach_m) &&
          (Contains(footprint, north, east) || DistanceToEdge(footprint, north, east) < reach_m)) {
        highest = MaxOf(highest, roof.top_m);
      }
      return false;
    });
  }
  return highest;
}

}  // namespace aerodt::solutions::aam::flight_simulation

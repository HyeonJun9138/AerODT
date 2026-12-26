#include "aerodt/models/operations_buildings.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {
namespace {

using foundation::geodesy::kMetresPerDegree;
using foundation::geodesy::LonLat;
using foundation::geodesy::LonLatRing;
using foundation::numeric::FloorDivide;
using foundation::numeric::FloorToInteger;
using foundation::numeric::MaxOf;
using foundation::numeric::Radians;

constexpr std::int64_t kTileSize = BuildingSurvey::kTileSize;

[[nodiscard]] std::int64_t BinOf(double degrees) { return FloorToInteger(degrees * static_cast<double>(BuildingSurvey::kBinsPerDegree)); }

}  // namespace

void BuildingSurvey::AddTile(Cell cell, std::span<const std::byte> heights) {
  if (heights.size() != 2 * kTileBins) throw std::invalid_argument("Incomplete operations building tile");
  auto tile = std::make_shared<Tile>();
  for (std::size_t bin = 0; bin < kTileBins; ++bin) {
    (*tile)[bin] = static_cast<std::uint16_t>(std::to_integer<unsigned>(heights[2 * bin]) |
                                              std::to_integer<unsigned>(heights[2 * bin + 1]) << 8);
  }
  tiles_[cell] = std::move(tile);
}

void BuildingSurvey::AddHost(HostBuilding building) {
  if (std::any_of(building.bins.begin(), building.bins.end(), [](std::uint16_t bin) { return bin >= kTileBins; })) {
    throw std::out_of_range("a building of the survey lies outside its tile");
  }
  hosts_.push_back(std::move(building));
}

LonLatRing DeckOutline(LonLat place, std::span<const DeckCorner> corners) {
  const double metres_per_degree_east = kMetresPerDegree * std::cos(Radians(place.latitude_deg));
  LonLatRing outline;
  outline.reserve(corners.size());
  for (const DeckCorner& corner : corners) {
    outline.push_back({.longitude_deg = place.longitude_deg + corner.east_m / metres_per_degree_east,
                       .latitude_deg = place.latitude_deg + corner.north_m / kMetresPerDegree});
  }
  return outline;
}

OperationsBuildings::OperationsBuildings(const BuildingSurvey& survey, const ClearedGround& decks) : tiles_(survey.AllTiles()) {
  // The survey is shared: a tile is copied before the first building comes back to it.
  std::unordered_map<BuildingSurvey::Cell, std::shared_ptr<BuildingSurvey::Tile>, BuildingSurvey::CellHash> changed;
  for (const BuildingSurvey::HostBuilding& building : survey.Hosts()) {
    if (decks.Takes(building.outline)) continue;
    const auto surveyed = tiles_.find(building.cell);
    if (surveyed == tiles_.end()) {
      throw foundation::records::MissingField("(" + std::to_string(building.cell.column) + ", " + std::to_string(building.cell.row) + ")");
    }
    std::shared_ptr<BuildingSurvey::Tile>& tile = changed[building.cell];
    if (!tile) {
      tile = std::make_shared<BuildingSurvey::Tile>(*surveyed->second);
      surveyed->second = tile;
    }
    for (const std::uint16_t bin : building.bins) (*tile)[bin] = std::max((*tile)[bin], building.height_dm);
  }
}

std::optional<double> OperationsBuildings::TopAgl(double latitude_deg, double longitude_deg, double radius_m) const {
  const double reach_north = radius_m / kMetresPerDegree;
  const double reach_east = reach_north / MaxOf(0.001, std::cos(Radians(latitude_deg)));
  const std::int64_t west = BinOf(longitude_deg - reach_east);
  const std::int64_t south = BinOf(latitude_deg - reach_north);
  const std::int64_t east = BinOf(longitude_deg + reach_east);
  const std::int64_t north = BinOf(latitude_deg + reach_north);
  std::uint16_t highest = 0;
  for (std::int64_t row = FloorDivide(south, kTileSize); row <= FloorDivide(north, kTileSize); ++row) {
    for (std::int64_t column = FloorDivide(west, kTileSize); column <= FloorDivide(east, kTileSize); ++column) {
      const auto tile = tiles_.find({column, row});
      if (tile == tiles_.end()) return std::nullopt;
      const std::int64_t first = std::max<std::int64_t>(0, west - column * kTileSize);
      const std::int64_t last = std::min(kTileSize - 1, east - column * kTileSize);
      const std::int64_t top = std::min(kTileSize - 1, north - row * kTileSize);
      for (std::int64_t y = std::max<std::int64_t>(0, south - row * kTileSize); y <= top; ++y) {
        const std::uint16_t* const bins = tile->second->data() + y * kTileSize;
        for (std::int64_t x = first; x <= last; ++x) highest = std::max(highest, bins[x]);
      }
    }
  }
  return highest / 10.0;
}

}  // namespace aerodt::models

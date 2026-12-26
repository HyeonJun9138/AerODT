#pragma once

// Conservative building heights for simulated operating corridors, in metres above the ground.
//
// The survey of a region is a grid of 6,400 bins to a degree. A bin holds the highest roof that touches it, so an answer is
// never too low. The region is made of tiles of 64 by 64 bins; a tile that is missing was not surveyed.

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/contracts/obstacle_source.hpp"
#include "aerodt/foundation/geodesy/lon_lat.hpp"
#include "aerodt/models/route_conflicts.hpp"

namespace aerodt::models {

// The buildings of a region as its file has them. It is read once and never changes afterwards, so any number of days and
// threads may share it.
class BuildingSurvey {
 public:
  static constexpr std::int64_t kTileSize = 64;  // bins along each side of a tile
  static constexpr std::size_t kTileBins = static_cast<std::size_t>(kTileSize * kTileSize);
  static constexpr std::int64_t kBinsPerDegree = 100 * kTileSize;

  // Roofs in tenths of a metre, one row of bins after the other from the south, each from west to east.
  using Tile = std::array<std::uint16_t, kTileBins>;

  // Tiles are counted from longitude 0 and latitude 0.
  struct Cell {
    std::int64_t column{};
    std::int64_t row{};
    friend bool operator==(const Cell&, const Cell&) = default;
  };
  struct CellHash {
    [[nodiscard]] std::size_t operator()(const Cell& cell) const {
      return static_cast<std::size_t>(cell.row) * 1000003u + static_cast<std::size_t>(cell.column);
    }
  };
  using Tiles = std::unordered_map<Cell, std::shared_ptr<const Tile>, CellHash>;

  // A building where a vertiport may stand. The tiles leave it out: whether it is still there depends on the decks.
  struct HostBuilding {
    Cell cell;
    std::uint16_t height_dm{};
    foundation::geodesy::LonLatRing outline;
    std::vector<std::uint16_t> bins;  // of its tile
  };

  // `heights` as the file has them: two bytes for each bin, the lower one first. A tile that comes twice counts as it came last.
  void AddTile(Cell cell, std::span<const std::byte> heights);
  void AddHost(HostBuilding building);

  [[nodiscard]] const Tiles& AllTiles() const { return tiles_; }
  [[nodiscard]] const std::vector<HostBuilding>& Hosts() const { return hosts_; }

 private:
  Tiles tiles_;
  std::vector<HostBuilding> hosts_;
};

// The outline of a deck on the map, from its corners in metres east and north of the vertiport's place.
struct DeckCorner {
  double east_m{};
  double north_m{};
};
[[nodiscard]] foundation::geodesy::LonLatRing DeckOutline(foundation::geodesy::LonLat place, std::span<const DeckCorner> corners);

// The buildings of a survey that are left once the decks of a set of vertiports stand.
class OperationsBuildings final : public engine::contracts::ObstacleSource {
 public:
  OperationsBuildings(const BuildingSurvey& survey, const ClearedGround& decks);

  // The highest roof touched by the square that encloses the radius.
  [[nodiscard]] std::optional<double> TopAgl(double latitude_deg, double longitude_deg, double radius_m) const override;
  // A corridor over ground nobody surveyed is refused.
  [[nodiscard]] bool RequireCoverage() const override { return true; }

 private:
  BuildingSurvey::Tiles tiles_;  // those of the survey itself, except where a building came back
};

}  // namespace aerodt::models

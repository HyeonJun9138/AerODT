#pragma once

// The ground as the map draws it: tiles of heights in degrees (a Cesium GeographicTilingScheme), and single cells of the finest
// ones. For the picture only, never what a simulation flies over.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <vector>

#include "aerodt/engine/contracts/terrain_source.hpp"
#include "aerodt/foundation/geodesy/lon_lat.hpp"
#include "aerodt/visualization/han_bank_terrain.hpp"

namespace aerodt::visualization {

inline constexpr std::int64_t kTilePosts = 65;  // along a side. The last ones are the first ones of the next tile
inline constexpr std::int64_t kCoarsestLevel = 6;
inline constexpr std::int64_t kFinestLevel = 14;

// The square between four neighbouring posts of a tile of the finest level, counted from the north-west corner of the tile.
struct TileCell {
  std::int64_t x{};
  std::int64_t y{};
  std::int64_t column{};
  std::int64_t row{};
};

// Answers are heights above the ellipsoid in metres and coverages from 0 to 1, rounded to the 32 bits the map reads them with.
// Nothing is remembered: the browser keeps what it was sent. Several threads may ask at once.
class LocalTerrainTiles {
 public:
  // `sheets` is what the source covers. `banks` may be null.
  LocalTerrainTiles(std::shared_ptr<const engine::contracts::TerrainSource> source,
                    std::vector<foundation::geodesy::LonLatBox> sheets, std::shared_ptr<const HanBankTerrain> banks);

  // 65 x 65 heights, one row after the other from the north-west corner, then the 65 x 65 coverages. Nothing when no sheet
  // touches the tile. Throws std::invalid_argument when there is no such tile.
  [[nodiscard]] std::optional<std::vector<float>> Tile(std::int64_t level, std::int64_t x, std::int64_t y) const;

  // The same for any square; `side_deg` is its width and its height.
  [[nodiscard]] std::vector<float> Square(double west_deg, double north_deg, double side_deg) const;

  // Four heights and four coverages for every cell: north-west, north-east, south-west, south-east. They are the numbers of the
  // whole tile, bit for bit, so the end of a route lies on the ground that is drawn.
  [[nodiscard]] std::vector<float> Cells(std::span<const TileCell> cells) const;

 private:
  std::shared_ptr<const engine::contracts::TerrainSource> source_;
  std::vector<foundation::geodesy::LonLatBox> sheets_;
  std::shared_ptr<const HanBankTerrain> banks_;
};

// Where the posts of a package's geoid lie: the first one in the north-west, then every dx to the east and every dy to the
// south.
struct GeoidRaster {
  double west_deg{};
  double north_deg{};
  double dx_deg{};
  double dy_deg{};
  std::int64_t width{};
  std::int64_t height{};
};

// The part of a geoid the map needs, on the raster's own posts.
struct GeoidWindow {
  std::int64_t first_column{};
  std::int64_t first_row{};
  std::int64_t width{};
  std::int64_t height{};
  std::vector<std::optional<double>> height_m;  // row by row from the north, to the centimetre
};

// The posts over all sheets and half a degree around them. Nothing when the raster has no two rows and columns there.
[[nodiscard]] std::optional<GeoidWindow> GeoidOver(
    std::span<const foundation::geodesy::LonLatBox> sheets, const GeoidRaster& raster,
    const std::function<std::optional<double>(double longitude_deg, double latitude_deg)>& height_at);

}  // namespace aerodt::visualization

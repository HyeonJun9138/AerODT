#include "aerodt/visualization/local_terrain.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::visualization {
namespace {

using foundation::geodesy::LonLatBox;
using foundation::numeric::CeilToInteger;
using foundation::numeric::FloorDivide;
using foundation::numeric::FloorToInteger;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

// Tiles of a level are squares of this many degrees, 2 * 2^level round the earth from the date line on, 2^level from the north
// pole down. Every corner and every post is a sum of few powers of two times 45 degrees, so none of them is rounded.
[[nodiscard]] constexpr double TileSideDeg(std::int64_t level) { return 180.0 / static_cast<double>(std::int64_t{1} << level); }
[[nodiscard]] constexpr double WestOf(std::int64_t x, double side_deg) { return -180.0 + static_cast<double>(x) * side_deg; }
[[nodiscard]] constexpr double NorthOf(std::int64_t y, double side_deg) { return 90.0 - static_cast<double>(y) * side_deg; }

constexpr double kTileCells = static_cast<double>(kTilePosts - 1);

}  // namespace

LocalTerrainTiles::LocalTerrainTiles(std::shared_ptr<const engine::contracts::TerrainSource> source,
                                     std::vector<LonLatBox> sheets, std::shared_ptr<const HanBankTerrain> banks)
    : source_(std::move(source)), sheets_(std::move(sheets)), banks_(std::move(banks)) {}

std::optional<std::vector<float>> LocalTerrainTiles::Tile(std::int64_t level, std::int64_t x, std::int64_t y) const {
  if (level < kCoarsestLevel || level > kFinestLevel || x < 0 || x >= std::int64_t{2} << level || y < 0 ||
      y >= std::int64_t{1} << level) {
    throw std::invalid_argument("Invalid terrain tile");
  }
  const double side = TileSideDeg(level);
  const double west = WestOf(x, side);
  const double north = NorthOf(y, side);
  const double east = west + side;
  const double south = north - side;
  const bool touched = std::ranges::any_of(sheets_, [&](const LonLatBox& sheet) {
    return sheet.west_deg <= east && sheet.east_deg >= west && sheet.south_deg <= north && sheet.north_deg >= south;
  });
  if (!touched) return std::nullopt;
  return Square(west, north, side);
}

std::vector<float> LocalTerrainTiles::Square(double west_deg, double north_deg, double side_deg) const {
  std::array<double, kTilePosts> longitudes;
  std::array<double, kTilePosts> latitudes;
  for (std::size_t i = 0; i < longitudes.size(); ++i) {
    const double share = static_cast<double>(i) / kTileCells;
    longitudes[i] = west_deg + side_deg * share;
    latitudes[i] = north_deg - side_deg * share;
  }
  std::vector<double> heights(longitudes.size() * latitudes.size());
  std::vector<double> coverages(heights.size());
  source_->SampleGrid(longitudes, latitudes, heights, coverages);
  if (banks_) banks_->ApplyGrid(longitudes, latitudes, heights, coverages);

  std::vector<float> answer;
  answer.reserve(2 * heights.size());
  for (const double height : heights) answer.push_back(static_cast<float>(height));
  for (const double coverage : coverages) answer.push_back(static_cast<float>(coverage));
  return answer;
}

std::vector<float> LocalTerrainTiles::Cells(std::span<const TileCell> cells) const {
  constexpr std::size_t kCorners = 4;
  constexpr double kSide = TileSideDeg(kFinestLevel);
  constexpr double kSpan = kSide / kTileCells;
  std::vector<double> longitudes;
  std::vector<double> latitudes;
  longitudes.reserve(kCorners * cells.size());
  latitudes.reserve(kCorners * cells.size());
  for (const TileCell& cell : cells) {
    const double west = WestOf(cell.x, kSide) + static_cast<double>(cell.column) * kSpan;
    const double north = NorthOf(cell.y, kSide) - static_cast<double>(cell.row) * kSpan;
    longitudes.insert(longitudes.end(), {west, west + kSpan, west, west + kSpan});
    latitudes.insert(latitudes.end(), {north, north, north - kSpan, north - kSpan});
  }
  std::vector<double> heights(longitudes.size());
  std::vector<double> coverages(longitudes.size());
  source_->SampleMany(longitudes, latitudes, heights, coverages);
  if (banks_) banks_->Apply(longitudes, latitudes, heights, coverages);

  std::vector<float> answer;
  answer.reserve(2 * heights.size());
  for (std::size_t first = 0; first < heights.size(); first += kCorners) {
    for (std::size_t i = first; i < first + kCorners; ++i) answer.push_back(static_cast<float>(heights[i]));
    for (std::size_t i = first; i < first + kCorners; ++i) answer.push_back(static_cast<float>(coverages[i]));
  }
  return answer;
}

std::optional<GeoidWindow> GeoidOver(std::span<const LonLatBox> sheets, const GeoidRaster& raster,
                                     const std::function<std::optional<double>(double, double)>& height_at) {
  constexpr double kAroundDeg = 0.5;
  if (sheets.empty()) return std::nullopt;
  LonLatBox all = sheets.front();
  for (const LonLatBox& sheet : sheets) {
    all = {MinOf(all.west_deg, sheet.west_deg), MinOf(all.south_deg, sheet.south_deg), MaxOf(all.east_deg, sheet.east_deg),
           MaxOf(all.north_deg, sheet.north_deg)};
  }
  // The last post before a place and the first one behind it.
  const auto before = [](double degrees, double step) { return FloorToInteger(FloorDivide(degrees, step)); };
  const auto behind = [](double degrees, double step) { return CeilToInteger(-FloorDivide(-degrees, step)); };
  const std::int64_t first_column =
      std::max<std::int64_t>(0, before(all.west_deg - kAroundDeg - raster.west_deg, raster.dx_deg));
  const std::int64_t last_column =
      std::min(raster.width - 1, behind(all.east_deg + kAroundDeg - raster.west_deg, raster.dx_deg));
  const std::int64_t first_row =
      std::max<std::int64_t>(0, before(raster.north_deg - (all.north_deg + kAroundDeg), raster.dy_deg));
  const std::int64_t last_row =
      std::min(raster.height - 1, behind(raster.north_deg - (all.south_deg - kAroundDeg), raster.dy_deg));
  if (last_column <= first_column || last_row <= first_row) return std::nullopt;

  GeoidWindow window{first_column, first_row, last_column - first_column + 1, last_row - first_row + 1, {}};
  window.height_m.reserve(static_cast<std::size_t>(window.width * window.height));
  for (std::int64_t row = first_row; row <= last_row; ++row) {
    for (std::int64_t column = first_column; column <= last_column; ++column) {
      std::optional<double> height = height_at(raster.west_deg + static_cast<double>(column) * raster.dx_deg,
                                               raster.north_deg - static_cast<double>(row) * raster.dy_deg);
      if (height) height = foundation::numeric::RoundToDigits(*height, 2);
      window.height_m.push_back(height);
    }
  }
  return window;
}

}  // namespace aerodt::visualization

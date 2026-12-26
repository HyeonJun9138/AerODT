#include "aerodt/data/terrain/local_dem.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::data::terrain {

using engine::contracts::TerrainSample;
using foundation::numeric::ClampOf;
using foundation::numeric::MinOf;
using foundation::records::Json;

static_assert(std::endian::native == std::endian::little, "the rasters are little-endian");

namespace {

// What stands for "not known" while a height is put together. It survives every sum it enters, and no height is NaN by
// itself, because only finite posts count.
constexpr double kUnknown = std::numeric_limits<double>::quiet_NaN();
[[nodiscard]] constexpr bool IsKnown(double height) { return height == height; }

constexpr std::int64_t kSmallestSide = 2;
constexpr std::int64_t kLargestSide = 10000;
constexpr std::size_t kMostSheets = 256;

// A number of the manifest; `true` counts as 1, as everywhere in Python.
[[nodiscard]] bool IsNumeric(const Json& value) { return value.IsNumber() || value.IsBool(); }

// Where a coordinate falls among the posts of a row or a column.
struct AxisPlace {
  std::int64_t post{};  // the one before it. There is always a next one
  double share{};       // of the way to the next one
  bool inside{};
};

[[nodiscard]] AxisPlace PlaceAmong(std::int64_t count, double position) {
  const double last = static_cast<double>(count - 1);
  if (!(-1e-7 <= position && position <= last + 1e-7)) return {};
  position = ClampOf(position, 0.0, last);
  const std::int64_t post = std::min(count - 2, static_cast<std::int64_t>(position));
  return {post, position - static_cast<double>(post), true};
}

[[nodiscard]] AxisPlace ColumnOf(const RasterGrid& grid, double longitude) {
  return PlaceAmong(grid.width, (longitude - grid.west) / grid.dx);
}
[[nodiscard]] AxisPlace RowOf(const RasterGrid& grid, double latitude) {
  return PlaceAmong(grid.height, (grid.north - latitude) / grid.dy);
}

// The smallest and the largest of some coordinates. One that is not a number does not count.
struct Extent {
  double low{std::numeric_limits<double>::infinity()};
  double high{-std::numeric_limits<double>::infinity()};
};

[[nodiscard]] Extent ExtentOf(std::span<const double> degrees) {
  Extent extent;
  for (const double value : degrees) {
    if (value < extent.low) extent.low = value;
    if (value > extent.high) extent.high = value;
  }
  return extent;
}

// Between two neighbouring posts of a raster row that begins at `row`. One unknown post is enough to know nothing,
// also when its share is zero.
template <typename Post>
[[nodiscard]] double BlendPosts(const std::byte* row, const AxisPlace& x, double nodata) {
  std::array<Post, 2> posts;
  std::memcpy(posts.data(), row + static_cast<std::size_t>(x.post) * sizeof(Post), sizeof(posts));
  const double before = static_cast<double>(posts[0]);
  const double after = static_cast<double>(posts[1]);
  const auto counts = [nodata](double post) { return post != nodata && std::fabs(post) <= std::numeric_limits<double>::max(); };
  return counts(before) && counts(after) ? before * (1 - x.share) + after * x.share : kUnknown;
}

[[nodiscard]] double Interpolate(const RasterGrid& grid, const std::byte* posts, const AxisPlace& x, const AxisPlace& y) {
  const std::size_t stride = grid.RowBytes();
  const std::byte* const row = posts + static_cast<std::size_t>(y.post) * stride;
  const auto blend = grid.post == RasterGrid::Post::kInt16 ? &BlendPosts<std::int16_t> : &BlendPosts<float>;
  return blend(row, x, grid.nodata) * (1 - y.share) + blend(row + stride, x, grid.nodata) * y.share;
}

// The heights of a raster along one parallel after the other. What a raster row gives at the meridians serves the
// parallels on both of its sides, so it is worked out once.
class ParallelReader {
 public:
  ParallelReader(const RasterGrid& grid, const std::byte* posts, std::span<const AxisPlace> meridians)
      : grid_(grid), posts_(posts), meridians_(meridians) {}

  // `use(c, height)` for every meridian c. The height is kUnknown where one of the four posts is.
  template <typename Use>
  void Read(const AxisPlace& y, Use use) {
    const std::vector<double>& north = Row(y.post);
    const std::vector<double>& south = Row(y.post + 1);
    for (std::size_t c = 0; c < meridians_.size(); ++c) use(c, north[c] * (1 - y.share) + south[c] * y.share);
  }

 private:
  struct Kept {
    std::int64_t row{-1};
    std::vector<double> heights;
  };

  const std::vector<double>& Row(std::int64_t row) {
    Kept& kept = kept_[static_cast<std::size_t>(row % 2)];  // a row and the next one never take the same place
    if (kept.row != row) {
      kept.row = row;
      kept.heights.resize(meridians_.size());
      const std::byte* const first = posts_ + static_cast<std::size_t>(row) * grid_.RowBytes();
      if (grid_.post == RasterGrid::Post::kInt16) {
        BlendRow<std::int16_t>(first, kept.heights);
      } else {
        BlendRow<float>(first, kept.heights);
      }
    }
    return kept.heights;
  }

  template <typename Post>
  void BlendRow(const std::byte* first, std::vector<double>& heights) const {
    for (std::size_t c = 0; c < meridians_.size(); ++c) {
      heights[c] = meridians_[c].inside ? BlendPosts<Post>(first, meridians_[c], grid_.nodata) : kUnknown;
    }
  }

  const RasterGrid& grid_;
  const std::byte* posts_;
  std::span<const AxisPlace> meridians_;
  std::array<Kept, 2> kept_;
};

// Two lengths that differ in the last bit for one pair in six. The question for one place was written with Python's
// own hypot, the one for many places with numpy's, which is the plain root for lengths like these. Decisions of the
// simulation rest on the first, the bytes of the map tiles on the second.
struct LengthForOnePlace {
  double operator()(double x, double y) const { return foundation::numeric::Hypot(x, y); }
};
struct LengthForManyPlaces {
  double operator()(double x, double y) const { return std::sqrt(x * x + y * y); }
};

}  // namespace

std::size_t RasterGrid::RowBytes() const {
  return static_cast<std::size_t>(width) * (post == Post::kInt16 ? sizeof(std::int16_t) : sizeof(float));
}
std::size_t RasterGrid::ByteCount() const { return RowBytes() * static_cast<std::size_t>(height); }

RasterGrid RasterGrid::FromRecord(const Json& record) {
  RasterGrid grid;
  grid.file = record.At("file").AsText();
  const Json& type = record.At("dtype");
  if (type == Json("int16")) {
    grid.post = Post::kInt16;
  } else if (type == Json("float32")) {
    grid.post = Post::kFloat32;
  } else {
    throw std::invalid_argument("Invalid raster path or type");
  }
  const double columns = record.At("width").AsReal();
  const double rows = record.At("height").AsReal();
  const auto fits = [](double side) { return kSmallestSide <= side && side <= kLargestSide; };
  grid.dx = record.At("dx").AsReal();
  grid.dy = record.At("dy").AsReal();
  if (!fits(columns) || !fits(rows) || !(grid.dx > 0) || !(grid.dy > 0)) throw std::invalid_argument("Invalid raster geometry");
  if (columns != std::floor(columns) || rows != std::floor(rows)) throw std::invalid_argument("Invalid raster length");
  grid.width = static_cast<std::int64_t>(columns);
  grid.height = static_cast<std::int64_t>(rows);
  grid.west = record.At("west").AsReal();
  grid.north = record.At("north").AsReal();
  if (const Json* const nodata = record.Find("nodata"); nodata && IsNumeric(*nodata)) grid.nodata = nodata->AsReal();
  return grid;
}

Bounds Bounds::FromRecord(const Json& record) {
  const Json::List& sides = record.AsList();
  if (sides.size() != 4) throw std::invalid_argument("Invalid raster bounds");
  return {sides[0].AsReal(), sides[1].AsReal(), sides[2].AsReal(), sides[3].AsReal()};
}

LocalDem::LocalDem(const std::filesystem::path& directory, const Json& manifest)
    : directory_(std::filesystem::weakly_canonical(directory)) {
  const Json version = manifest.Get("schema_version");
  const Json datum = manifest.Get("vertical_datum");
  const bool above_sea_level = datum == Json("egm96");
  if (!(version == Json(1)) || !(above_sea_level || datum == Json("ellipsoid"))) {
    throw std::invalid_argument("Unsupported DEM package");
  }
  const Json& tiles = manifest.At("tiles");
  if (tiles.Size() < 1 || tiles.Size() > kMostSheets) throw std::invalid_argument("Invalid raster count");
  if (const Json* const blend = manifest.Find("blend_degrees")) {
    if (!IsNumeric(*blend) || !(0 < blend->AsReal() && blend->AsReal() <= 1)) {
      throw std::invalid_argument("Invalid terrain blend distance");
    }
    blend_deg_ = blend->AsReal();
  }
  std::vector<RasterGrid> grids;
  for (const Json& tile : tiles.AsList()) grids.push_back(Checked(tile));
  if (above_sea_level) geoid_.emplace(Checked(manifest.At("geoid")));
  for (std::size_t i = 0; i < grids.size(); ++i) {
    sheets_.emplace_back(std::move(grids[i]), Bounds::FromRecord(tiles.At(i).At("bounds")));
  }
  FindEdges();
}

// A raster lies in the folder of its package and has exactly the length its size asks for.
RasterGrid LocalDem::Checked(const Json& record) const {
  RasterGrid grid = RasterGrid::FromRecord(record);
  const std::filesystem::path path = std::filesystem::weakly_canonical(directory_ / PathOf(grid.file));
  if (path.parent_path() != directory_) throw std::invalid_argument("Invalid raster path or type");
  if (std::filesystem::file_size(path) != grid.ByteCount()) throw std::invalid_argument("Invalid raster length");
  return grid;
}

// Only exposed boundaries are feathered; adjoining source sheets remain continuous.
void LocalDem::FindEdges() {
  constexpr double kBeyond = 1e-7;
  for (const Sheet& sheet : sheets_) {
    const auto [west, south, east, north] = sheet.bounds;
    const std::array<std::pair<Edge, double>, 4> sides{{{{true, west, south, north}, -kBeyond},
                                                       {{true, east, south, north}, kBeyond},
                                                       {{false, south, west, east}, -kBeyond},
                                                       {{false, north, west, east}, kBeyond}}};
    for (const auto& [edge, beyond] : sides) {
      const double middle = (edge.low + edge.high) / 2;
      const double longitude = edge.meridian ? edge.at + beyond : middle;
      const double latitude = edge.meridian ? middle : edge.at + beyond;
      const auto reaches = [=](const Sheet& other) { return other.bounds.Contains(longitude, latitude); };
      if (std::none_of(sheets_.begin(), sheets_.end(), reaches)) edges_.push_back(edge);
    }
  }
}

const std::byte* LocalDem::Posts(const Raster& raster) const {
  if (const std::byte* const posts = raster.posts.load(std::memory_order_acquire)) return posts;
  const std::scoped_lock lock(opening_);
  if (!raster.file) {
    auto file = std::make_unique<const MappedFile>(directory_ / PathOf(raster.grid.file));
    if (file->Bytes().size() != raster.grid.ByteCount()) throw std::invalid_argument("Invalid raster length");
    raster.file = std::move(file);
    raster.posts.store(raster.file->Bytes().data(), std::memory_order_release);
  }
  return raster.file->Bytes().data();
}

double LocalDem::Read(const Raster& raster, double longitude_deg, double latitude_deg) const {
  const AxisPlace x = ColumnOf(raster.grid, longitude_deg);
  const AxisPlace y = RowOf(raster.grid, latitude_deg);
  return x.inside && y.inside ? Interpolate(raster.grid, Posts(raster), x, y) : kUnknown;
}

// From the first sheet that knows the place.
double LocalDem::SheetHeight(double longitude_deg, double latitude_deg) const {
  for (const Sheet& sheet : sheets_) {
    if (!sheet.bounds.Contains(longitude_deg, latitude_deg)) continue;
    const double height = Read(sheet.raster, longitude_deg, latitude_deg);
    if (IsKnown(height)) return height;
  }
  return kUnknown;
}

double LocalDem::EllipsoidHeight(double longitude_deg, double latitude_deg) const {
  const double height = SheetHeight(longitude_deg, latitude_deg);
  if (!IsKnown(height) || !geoid_) return height;
  return height + Read(*geoid_, longitude_deg, latitude_deg);  // h = H + N, not H - N.
}

template <typename Length>
double LocalDem::Coverage(std::span<const Edge> edges, double longitude_deg, double latitude_deg, Length length) const {
  double distance = blend_deg_;  // further away an edge no longer matters
  for (const Edge& edge : edges) {
    const double across = (edge.meridian ? longitude_deg : latitude_deg) - edge.at;
    if (std::fabs(across) >= distance) continue;  // no length is shorter than its own side
    const double along = edge.meridian ? latitude_deg : longitude_deg;
    distance = MinOf(distance, length(across, along - ClampOf(along, edge.low, edge.high)));
  }
  const double t = distance / blend_deg_;
  return t * t * (3 - 2 * t);
}

TerrainSample LocalDem::Sample(double longitude_deg, double latitude_deg) const {
  const std::shared_lock reading(in_use_);
  const double height = EllipsoidHeight(longitude_deg, latitude_deg);
  if (!IsKnown(height)) return {};
  return {height, Coverage(edges_, longitude_deg, latitude_deg, LengthForOnePlace())};
}

void LocalDem::SampleMany(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                          std::span<double> height_m, std::span<double> coverage) const {
  const std::shared_lock reading(in_use_);
  if (geoid_) static_cast<void>(Posts(*geoid_));  // without its geoid the package answers nothing, whatever the places
  for (std::size_t i = 0; i < longitude_deg.size(); ++i) {
    const double height = EllipsoidHeight(longitude_deg[i], latitude_deg[i]);
    const bool known = IsKnown(height);
    height_m[i] = known ? height : 0.0;
    coverage[i] = known ? Coverage(edges_, longitude_deg[i], latitude_deg[i], LengthForManyPlaces()) : 0.0;
  }
}

// The answers of SampleMany. Which posts a place lies between and which edges come near depends on the meridian or on
// the parallel alone, so that is worked out once for each of them.
void LocalDem::SampleGrid(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                          std::span<double> height_m, std::span<double> coverage) const {
  if (longitude_deg.empty() || latitude_deg.empty()) return;
  const std::shared_lock reading(in_use_);
  const std::size_t columns = longitude_deg.size();
  const std::size_t rows = latitude_deg.size();
  const auto [west, east] = ExtentOf(longitude_deg);
  const auto [south, north] = ExtentOf(latitude_deg);
  std::vector<AxisPlace> meridians(columns);

  std::fill(height_m.begin(), height_m.end(), kUnknown);
  for (const auto& [raster, bounds] : sheets_) {
    if (west > bounds.east || east < bounds.west || south > bounds.north || north < bounds.south) continue;
    for (std::size_t c = 0; c < columns; ++c) {
      const bool covered = bounds.west <= longitude_deg[c] && longitude_deg[c] <= bounds.east;
      meridians[c] = covered ? ColumnOf(raster.grid, longitude_deg[c]) : AxisPlace{};
    }
    ParallelReader reader(raster.grid, Posts(raster), meridians);
    for (std::size_t r = 0; r < rows; ++r) {
      if (!(bounds.south <= latitude_deg[r] && latitude_deg[r] <= bounds.north)) continue;
      const AxisPlace y = RowOf(raster.grid, latitude_deg[r]);
      if (!y.inside) continue;
      double* const heights = height_m.data() + r * columns;
      reader.Read(y, [heights](std::size_t c, double height) { heights[c] = IsKnown(heights[c]) ? heights[c] : height; });
    }
  }
  if (geoid_) {
    for (std::size_t c = 0; c < columns; ++c) meridians[c] = ColumnOf(geoid_->grid, longitude_deg[c]);
    ParallelReader reader(geoid_->grid, Posts(*geoid_), meridians);
    for (std::size_t r = 0; r < rows; ++r) {
      const AxisPlace y = RowOf(geoid_->grid, latitude_deg[r]);
      double* const heights = height_m.data() + r * columns;
      if (y.inside) {
        reader.Read(y, [heights](std::size_t c, double height) { heights[c] += height; });
      } else {
        std::fill_n(heights, columns, kUnknown);
      }
    }
  }
  // Away from the outer border no edge is near enough to matter.
  std::vector<Edge> edges;
  for (const Edge& edge : edges_) {
    const Extent across = edge.meridian ? Extent{west, east} : Extent{south, north};
    const Extent along = edge.meridian ? Extent{south, north} : Extent{west, east};
    if (across.low - edge.at < blend_deg_ && edge.at - across.high < blend_deg_ && along.low - edge.high < blend_deg_ &&
        edge.low - along.high < blend_deg_) {
      edges.push_back(edge);
    }
  }
  for (std::size_t r = 0; r < rows; ++r) {
    for (std::size_t c = 0; c < columns; ++c) {
      double& height = height_m[r * columns + c];
      const bool known = IsKnown(height);
      if (!known) height = 0.0;
      coverage[r * columns + c] = !known          ? 0.0
                                  : edges.empty() ? 1.0
                                                  : Coverage(edges, longitude_deg[c], latitude_deg[r], LengthForManyPlaces());
    }
  }
}

std::optional<double> LocalDem::SampleMsl(double longitude_deg, double latitude_deg) const {
  if (!geoid_) return std::nullopt;
  const std::shared_lock reading(in_use_);
  const double height = SheetHeight(longitude_deg, latitude_deg);
  return IsKnown(height) ? std::optional(height) : std::nullopt;
}

std::optional<double> LocalDem::RasterValue(std::string_view file, double longitude_deg, double latitude_deg) const {
  const std::shared_lock reading(in_use_);
  const Raster* raster = geoid_ && geoid_->grid.file == file ? &*geoid_ : nullptr;
  for (const Sheet& sheet : sheets_) {
    if (!raster && sheet.raster.grid.file == file) raster = &sheet.raster;
  }
  if (!raster) throw std::invalid_argument("the package has no raster " + std::string(file));
  const double value = Read(*raster, longitude_deg, latitude_deg);
  return IsKnown(value) ? std::optional(value) : std::nullopt;
}

void LocalDem::Close() {
  const std::unique_lock closing(in_use_);
  const auto release = [](Raster& raster) {
    raster.posts.store(nullptr, std::memory_order_relaxed);
    raster.file.reset();
  };
  for (Sheet& sheet : sheets_) release(sheet.raster);
  if (geoid_) release(*geoid_);
}

}  // namespace aerodt::data::terrain

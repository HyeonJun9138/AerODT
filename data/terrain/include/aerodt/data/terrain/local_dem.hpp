#pragma once

// Read-only, bounded local height rasters. No renderer or network dependency.
//
// A package is a folder with `manifest.json` and raw rasters beside it: little-endian posts, the northernmost row
// first. Its sheets hold heights above mean sea level (EGM96) and come with a coarse raster of the geoid, or they
// hold heights above the ellipsoid. A height is interpolated between four posts.

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <filesystem>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <shared_mutex>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/data/terrain/mapped_file.hpp"
#include "aerodt/engine/contracts/terrain_source.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::data::terrain {

// How one raster is stored and where its posts lie.
struct RasterGrid {
  enum class Post { kInt16, kFloat32 };

  std::string file;
  Post post{Post::kFloat32};
  std::int64_t width{};
  std::int64_t height{};
  double west{};   // longitude of the first column
  double north{};  // latitude of the first row
  double dx{};     // degrees from one column to the next
  double dy{};     // degrees from one row to the next
  double nodata{std::numeric_limits<double>::quiet_NaN()};  // the post that means "not known"; NaN when there is none

  [[nodiscard]] std::size_t RowBytes() const;
  [[nodiscard]] std::size_t ByteCount() const;
  [[nodiscard]] static RasterGrid FromRecord(const foundation::records::Json& record);
};

struct Bounds {
  double west{};
  double south{};
  double east{};
  double north{};

  [[nodiscard]] bool Contains(double longitude_deg, double latitude_deg) const {
    return west <= longitude_deg && longitude_deg <= east && south <= latitude_deg && latitude_deg <= north;
  }
  [[nodiscard]] static Bounds FromRecord(const foundation::records::Json& record);
};

class LocalDem final : public engine::contracts::TerrainSource {
 public:
  // `manifest` is the content of manifest.json in `directory`. Everything is checked here, but no raster is opened:
  // each one is mapped when the first height in it is asked for. Throws std::invalid_argument for a package that
  // cannot be used and std::filesystem::filesystem_error for a raster that is not there.
  LocalDem(const std::filesystem::path& directory, const foundation::records::Json& manifest);

  // The coverage falls from 1 to 0 over the last `blend_degrees` before the outer border of all sheets together.
  [[nodiscard]] engine::contracts::TerrainSample Sample(double longitude_deg, double latitude_deg) const override;
  // The heights are those of Sample. The coverages may differ from it in the last bit: see local_dem.cpp.
  void SampleMany(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                  std::span<double> height_m, std::span<double> coverage) const override;
  void SampleGrid(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                  std::span<double> height_m, std::span<double> coverage) const override;

  // Height above mean sea level (EGM96), or nothing where the package has none. That is the raster value itself;
  // Sample adds the geoid to give the ellipsoidal height a globe draws with. A package kept on the ellipsoid carries
  // no geoid here, so it cannot answer.
  [[nodiscard]] std::optional<double> SampleMsl(double longitude_deg, double latitude_deg) const;

  // The value of one raster of the package (a sheet, or the geoid) between its own posts.
  [[nodiscard]] std::optional<double> RasterValue(std::string_view file, double longitude_deg, double latitude_deg) const;

  // Lets go of the files as soon as nobody reads them. The next question maps them again.
  void Close();

 private:
  struct Raster {
    explicit Raster(RasterGrid described) : grid(std::move(described)) {}
    RasterGrid grid;
    mutable std::unique_ptr<const MappedFile> file;
    mutable std::atomic<const std::byte*> posts{nullptr};  // those of `file`, once it is mapped
  };
  struct Sheet {
    Sheet(RasterGrid described, const Bounds& covered) : raster(std::move(described)), bounds(covered) {}
    Raster raster;
    Bounds bounds;
  };
  // A side of a sheet with no other sheet behind it.
  struct Edge {
    bool meridian{};  // runs north and south, at longitude `at`; otherwise along the parallel `at`
    double at{};
    double low{};
    double high{};
  };

  [[nodiscard]] RasterGrid Checked(const foundation::records::Json& record) const;
  void FindEdges();
  [[nodiscard]] const std::byte* Posts(const Raster& raster) const;
  [[nodiscard]] double Read(const Raster& raster, double longitude_deg, double latitude_deg) const;
  [[nodiscard]] double SheetHeight(double longitude_deg, double latitude_deg) const;
  [[nodiscard]] double EllipsoidHeight(double longitude_deg, double latitude_deg) const;
  template <typename Length>
  [[nodiscard]] double Coverage(std::span<const Edge> edges, double longitude_deg, double latitude_deg, Length length) const;

  std::filesystem::path directory_;
  double blend_deg_{0.02};
  std::deque<Sheet> sheets_;
  std::optional<Raster> geoid_;  // only in a package kept on EGM96
  std::vector<Edge> edges_;
  // Everybody who reads holds it shared; Close waits for them.
  mutable std::shared_mutex in_use_;
  mutable std::mutex opening_;
};

}  // namespace aerodt::data::terrain

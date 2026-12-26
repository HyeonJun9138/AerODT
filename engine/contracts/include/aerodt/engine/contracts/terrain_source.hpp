#pragma once

// The ground, as the simulation and the map ask for it: how high it is and how well that is known.
//
// Where the heights come from (a package of rasters, several of them behind each other) stays behind this
// class, so the engine needs nothing of `data`. A calculation takes a `const TerrainSource*`; none at all is
// normal, terrain is optional. A question may throw when a file cannot be read: whoever flies on goes on with
// the height it knows. Every question may be asked by several threads at once.

#include <cstdint>
#include <span>

namespace aerodt::engine::contracts {

struct TerrainSample {
  double height_m{};  // above the WGS84 ellipsoid
  double coverage{};  // 0: nothing is known here. 1: inside the data. Between them close to its outer border
};

// Posts of a regular grid over the earth, counted from latitude 0 and longitude 0: post (row, column) lies at
// row / posts_per_degree and column / posts_per_degree. The window includes all four of its ends.
struct PostWindow {
  std::int64_t south{};
  std::int64_t north{};
  std::int64_t west{};
  std::int64_t east{};
  double posts_per_degree{};
};

struct TerrainPeak {
  double height_m{};  // of the highest post that is known; -infinity when none is
  bool missing{};     // at least one post of the window is not known
};

class TerrainSource {
 public:
  virtual ~TerrainSource() = default;

  // {0, 0} where nothing is known.
  [[nodiscard]] virtual TerrainSample Sample(double longitude_deg, double latitude_deg) const = 0;

  // The same for a list of places. All four spans have the same length.
  virtual void SampleMany(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                          std::span<double> height_m, std::span<double> coverage) const;

  // The same for every crossing of the given meridians and parallels, one parallel after the other. The answers
  // have longitude_deg.size() * latitude_deg.size() places. Map tiles and windows are asked for this way.
  virtual void SampleGrid(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                          std::span<double> height_m, std::span<double> coverage) const;

  // The highest ground of a window. An empty window has no height and nothing missing.
  [[nodiscard]] TerrainPeak PeakIn(const PostWindow& window) const;

  // An answer comes from a Python object, so it needs Python's lock.
  [[nodiscard]] virtual bool IsPython() const { return false; }
};

}  // namespace aerodt::engine::contracts

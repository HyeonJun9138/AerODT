#include "aerodt/engine/contracts/terrain_source.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <vector>

namespace aerodt::engine::contracts {
namespace {

// Rows of a window read together: whatever its size, the heights stay in the processor's cache.
constexpr std::int64_t kRowsAtOnce = 64;
constexpr double kLargest = std::numeric_limits<double>::max();

// Where the posts first, first + 1, ... last lie, in degrees.
void PlacePosts(std::int64_t first, std::int64_t last, double posts_per_degree, std::vector<double>& degrees) {
  degrees.clear();
  for (std::int64_t post = first; post <= last; ++post) degrees.push_back(static_cast<double>(post) / posts_per_degree);
}

}  // namespace

void TerrainSource::SampleMany(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                               std::span<double> height_m, std::span<double> coverage) const {
  for (std::size_t i = 0; i < longitude_deg.size(); ++i) {
    const TerrainSample sample = Sample(longitude_deg[i], latitude_deg[i]);
    height_m[i] = sample.height_m;
    coverage[i] = sample.coverage;
  }
}

void TerrainSource::SampleGrid(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                               std::span<double> height_m, std::span<double> coverage) const {
  std::vector<double> longitudes;
  std::vector<double> latitudes;
  longitudes.reserve(height_m.size());
  latitudes.reserve(height_m.size());
  for (const double latitude : latitude_deg) {
    longitudes.insert(longitudes.end(), longitude_deg.begin(), longitude_deg.end());
    latitudes.insert(latitudes.end(), longitude_deg.size(), latitude);
  }
  SampleMany(longitudes, latitudes, height_m, coverage);
}

TerrainPeak TerrainSource::PeakIn(const PostWindow& window) const {
  TerrainPeak peak{-std::numeric_limits<double>::infinity(), false};
  if (window.north < window.south || window.east < window.west) return peak;
  std::vector<double> longitudes;
  std::vector<double> latitudes;
  std::vector<double> heights;
  std::vector<double> coverages;
  PlacePosts(window.west, window.east, window.posts_per_degree, longitudes);
  for (std::int64_t row = window.south; row <= window.north; row += kRowsAtOnce) {
    PlacePosts(row, std::min(window.north, row + kRowsAtOnce - 1), window.posts_per_degree, latitudes);
    heights.resize(longitudes.size() * latitudes.size());
    coverages.resize(heights.size());
    SampleGrid(longitudes, latitudes, heights, coverages);
    for (std::size_t i = 0; i < heights.size(); ++i) {
      if (coverages[i] == 0 || !(std::fabs(heights[i]) <= kLargest)) {  // not a number and infinite are not known either
        peak.missing = true;
      } else if (heights[i] > peak.height_m) {
        peak.height_m = heights[i];
      }
    }
  }
  return peak;
}

}  // namespace aerodt::engine::contracts

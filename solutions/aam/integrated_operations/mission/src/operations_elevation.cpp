#include "aerodt/solutions/aam/mission/operations_elevation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <utility>

namespace aerodt::solutions::aam::mission {

using engine::contracts::TerrainSample;

OperationsElevation::OperationsElevation(std::vector<Source> sources) : sources_(std::move(sources)) {
  std::erase(sources_, nullptr);
}

TerrainSample OperationsElevation::Sample(double longitude_deg, double latitude_deg) const {
  for (const Source& source : sources_) {
    const TerrainSample sample = source->Sample(longitude_deg, latitude_deg);
    if (sample.coverage != 0) return sample;
  }
  return {};
}

void OperationsElevation::SampleGrid(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                                     std::span<double> height_m, std::span<double> coverage) const {
  std::fill(height_m.begin(), height_m.end(), 0.0);
  std::fill(coverage.begin(), coverage.end(), 0.0);
  bool holes = !height_m.empty();
  std::vector<double> heights;
  std::vector<double> coverages;
  for (const Source& source : sources_) {
    if (!holes) return;
    heights.resize(height_m.size());
    coverages.resize(coverage.size());
    source->SampleGrid(longitude_deg, latitude_deg, heights, coverages);
    holes = false;
    for (std::size_t i = 0; i < heights.size(); ++i) {
      if (coverage[i] != 0) continue;
      if (coverages[i] != 0 && std::fabs(heights[i]) <= std::numeric_limits<double>::max()) {
        height_m[i] = heights[i];
        coverage[i] = coverages[i];
      } else {
        holes = true;
      }
    }
  }
}

bool OperationsElevation::IsPython() const {
  return std::any_of(sources_.begin(), sources_.end(), [](const Source& source) { return source->IsPython(); });
}

}  // namespace aerodt::solutions::aam::mission

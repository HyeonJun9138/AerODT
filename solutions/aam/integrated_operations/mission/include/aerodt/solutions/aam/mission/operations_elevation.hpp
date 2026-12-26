#pragma once

// The ground under the operating area out of several read-only terrain packages: each one fills what those before it
// do not know. A flight's own fallback height never enters here.
//
// The Python version kept the last 4,096 places and 256 blocks of posts. Nothing is kept here: a place costs less
// than looking it up did, and so the class holds nothing that threads would have to share.

#include <memory>
#include <span>
#include <vector>

#include "aerodt/engine/contracts/terrain_source.hpp"

namespace aerodt::solutions::aam::mission {

class OperationsElevation final : public engine::contracts::TerrainSource {
 public:
  using Source = std::shared_ptr<const engine::contracts::TerrainSource>;

  // In the order in which they are asked. Missing packages are left out.
  explicit OperationsElevation(std::vector<Source> sources);

  [[nodiscard]] engine::contracts::TerrainSample Sample(double longitude_deg, double latitude_deg) const override;
  void SampleGrid(std::span<const double> longitude_deg, std::span<const double> latitude_deg,
                  std::span<double> height_m, std::span<double> coverage) const override;
  [[nodiscard]] bool IsPython() const override;  // when one of the sources is

 private:
  std::vector<Source> sources_;
};

}  // namespace aerodt::solutions::aam::mission

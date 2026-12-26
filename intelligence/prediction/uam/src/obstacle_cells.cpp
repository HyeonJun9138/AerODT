#include "aerodt/intelligence/prediction/landing_assist/obstacle_cells.hpp"

#include <cmath>

namespace aerodt::intelligence::prediction::landing_assist {

float RuleCellModel::Judge(const CellFeatures& cell) const {
  const float persistence = cell[CellFeature::kPersistence];
  const float frames = cell[CellFeature::kFramesSeen] * 10.0F * persistence;
  const float elevated = cell[CellFeature::kElevatedShare] * std::expm1(cell[CellFeature::kReturnsLog]);
  const bool hit = cell[CellFeature::kZMax] >= height_m_ && elevated >= returns_ && frames >= frames_ && persistence >= 0.5F;
  return hit ? 0.95F : 0.05F;
}

std::vector<float> RuleCellModel::Predict(std::span<const CellFeatures> cells) {
  std::vector<float> probability;
  probability.reserve(cells.size());
  for (const CellFeatures& cell : cells) probability.push_back(Judge(cell));
  return probability;
}

}  // namespace aerodt::intelligence::prediction::landing_assist

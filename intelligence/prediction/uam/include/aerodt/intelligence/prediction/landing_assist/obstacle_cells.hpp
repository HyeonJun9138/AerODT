#pragma once

// Is there an obstacle in this cell? The seat of a model that answers from the grid's features, and the rule.
//
// A model answers only for cells with deck returns in the remembered frames. A cell nothing reached keeps what was said about
// it when it was last measured, or stays unknown: no model is allowed to guess at it (ADR 20261123_uam_landing_assist).

#include <span>
#include <vector>

#include "aerodt/intelligence/prediction/landing_assist/observation_grid.hpp"

namespace aerodt::intelligence::prediction::landing_assist {

class CellClassifier {
 public:
  virtual ~CellClassifier() = default;
  // The probability of an obstacle for each row.
  [[nodiscard]] virtual std::vector<float> Predict(std::span<const CellFeatures> cells) = 0;
};

// Elevated returns (above 0.3 m) at least twice, in at least two frames, and back in half the frames the cell was seen in
// (dust and rain are raised returns that do not come back).
class RuleCellModel final : public CellClassifier {
 public:
  explicit RuleCellModel(double height_m = 0.3, double returns = 2.0, double frames = 2.0)
      : height_m_(static_cast<float>(height_m)),
        returns_(static_cast<float>(returns)),
        frames_(static_cast<float>(frames - 1e-6)) {}

  [[nodiscard]] float Judge(const CellFeatures& cell) const;
  [[nodiscard]] std::vector<float> Predict(std::span<const CellFeatures> cells) override;

 private:
  float height_m_;
  float returns_;
  float frames_;
};

}  // namespace aerodt::intelligence::prediction::landing_assist

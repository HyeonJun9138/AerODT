#pragma once

// Seoul Olympic Park's World Peace Gate, shared by the mesh and the flight's contact test.
//
// Metres from the centre of the registered roof, x across the entrance, y towards Peace Plaza.
// Overall dimensions from KSPO (https://www.ksponco.or.kr/menu.es?mid=a20107010000).
// The arch section and pier openings are estimates from the elevations, not construction drawings.

#include "aerodt/models/landmark_shape.hpp"

namespace aerodt::models {

class PeaceGate final : public LandmarkShape {
 public:
  static constexpr double kHalfLengthM = 18.5;
  static constexpr double kHalfWidthM = 31.0;
  // The middle of the entrance is open this far to each side; the piers beside it end here.
  static constexpr double kAisleM = 4.2;
  static constexpr double kPierEdgeM = 8.85;
  // The longer sides of the piers are open too: nearer to the centre than this, and lower than this.
  static constexpr double kSideOpeningM = 7.5;
  static constexpr double kSideClearanceM = 9.4;
  static constexpr double kBeamInnerM = 8.1;
  static constexpr double kBeamOuterM = 11.2;
  static constexpr double kBeamBottomM = 15.1;
  static constexpr double kBeamTopM = 18.65;
  static constexpr double kHearthRadiusM = 1.86;
  static constexpr double kHearthHeightM = .92;

  PeaceGate();

  // The turn of the gate from the grid: 20 degrees.
  [[nodiscard]] double Cosine() const { return cosine_; }
  [[nodiscard]] double Sine() const { return sine_; }

  // Plan radius of the concave outer eaves through (22, 0) and (31, ±18.5). Beyond their circle std::domain_error.
  [[nodiscard]] static double Edge(double y_m);
  // Lower and upper face of the roof.
  [[nodiscard]] static double Soffit(double y_m);
  [[nodiscard]] static double Crown(double y_m);

  [[nodiscard]] bool Touches(double north_m, double east_m, double bottom_m, double top_m, double radius_m) const override;

 private:
  double cosine_;
  double sine_;
};

}  // namespace aerodt::models

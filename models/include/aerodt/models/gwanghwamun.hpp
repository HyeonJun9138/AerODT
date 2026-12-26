#pragma once

// Gwanghwamun. Plan in the Gwanghwamun Square survey, arch sections estimated from the elevation.
//
// The mesh of the flying place (tools/ground_tiles/flight_landmarks.py) is made from the same numbers.

#include <array>

#include "aerodt/models/landmark_shape.hpp"

namespace aerodt::models {

class Gwanghwamun final : public LandmarkShape {
 public:
  struct Arch {
    double centre_m{};  // across the facade
    double spring_m{};  // height at which the arch begins
    double radius_m{};
  };
  struct Storey {
    double half_span_m{};
    double half_depth_m{};
    double floor_m{};  // of the gallery
    double eaves_m{};
    double rise_m{};  // from the eaves to the ridge
  };
  static constexpr double kHalfWidthM = 14.9;
  static constexpr double kHalfDepthM = 6.4;
  static constexpr double kParapetM = 7.94;
  static constexpr std::array<Arch, 3> kArches{{{-8.3, 2.9, 1.85}, {0.0, 3.35, 2.23}, {8.3, 2.9, 1.85}}};
  static constexpr std::array<Storey, 2> kStoreys{{{10.8, 4.05, 7.28, 11.5, 2.12}, {9.6, 3.05, 12.45, 15.94, 3.05}}};
  // How far the roofs reach over the walls, along the facade and across it.
  static constexpr double kOverhangAlongM = 2.2;
  static constexpr double kOverhangAcrossM = 2.25;

  Gwanghwamun() : LandmarkShape("광화문", 282.3, 12.0, 19.5) {}

  [[nodiscard]] bool Touches(double north_m, double east_m, double bottom_m, double top_m, double radius_m) const override;
};

}  // namespace aerodt::models

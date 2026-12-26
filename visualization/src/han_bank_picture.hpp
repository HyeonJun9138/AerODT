#pragma once

// What the parts of han_bank_terrain share: the limits of water and land in the picture, and two small functions.

#include <algorithm>
#include <cstddef>
#include <vector>

#include "aerodt/foundation/geodesy/lon_lat.hpp"

namespace aerodt::visualization {

inline constexpr foundation::geodesy::LonLat kPictureCentre{127.0, 37.56};

// Farther out than this a place is certainly water, or certainly land. Between them lies the shore line as drawn.
inline constexpr double kOnWaterM = 12.0;
inline constexpr double kOnLandM = -14.0;

// From 0 to 1 while x goes from 0 to 1, without a kink at either end.
[[nodiscard]] inline double Fade(double x) {
  const double t = std::clamp(x, 0.0, 1.0);
  return t * t * (3 - 2 * t);
}

// Between the four values round column x and row y of a grid stored row by row.
template <typename Value>
[[nodiscard]] double Interpolate(const std::vector<Value>& grid, std::size_t columns, double x, double y) {
  const auto column = static_cast<std::size_t>(x);
  const auto row = static_cast<std::size_t>(y);
  const double u = x - static_cast<double>(column);
  const double v = y - static_cast<double>(row);
  const Value* const near = grid.data() + row * columns + column;
  const Value* const far = near + columns;
  return (static_cast<double>(near[0]) * (1 - u) + static_cast<double>(near[1]) * u) * (1 - v) +
         (static_cast<double>(far[0]) * (1 - u) + static_cast<double>(far[1]) * u) * v;
}

}  // namespace aerodt::visualization

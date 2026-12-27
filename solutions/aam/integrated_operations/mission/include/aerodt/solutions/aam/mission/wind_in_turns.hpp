#pragma once

// A wing turns by its speed through the air. With the wind from behind an aircraft has to be that much faster over the ground.

#include <algorithm>
#include <array>
#include <cmath>

namespace aerodt::solutions::aam::mission {

// North and east. A wind is told by where the air moves to.
using GroundVector = std::array<double, 2>;

// The most of the wind that comes from behind while a course turns the short way from one direction into the other; 0 in still
// air or against the wind. The directions may have any length.
[[nodiscard]] inline double WindFromBehind(const GroundVector& wind_mps, const GroundVector& from, const GroundVector& to) {
  const double wind = std::hypot(wind_mps[0], wind_mps[1]);
  const double before = std::hypot(from[0], from[1]), after = std::hypot(to[0], to[1]);
  if (wind <= 0.0 || before <= 0.0 || after <= 0.0) return 0.0;
  const auto across = [](const GroundVector& a, const GroundVector& b) { return a[0] * b[1] - a[1] * b[0]; };
  const auto along = [](const GroundVector& a, const GroundVector& b) { return a[0] * b[0] + a[1] * b[1]; };
  const double turns = across(from, to);
  // Somewhere in the turn the course points where the wind blows.
  if (across(from, wind_mps) * turns > 0.0 && across(wind_mps, to) * turns > 0.0) return wind;
  return std::max({0.0, along(from, wind_mps) / before, along(to, wind_mps) / after});
}

}  // namespace aerodt::solutions::aam::mission

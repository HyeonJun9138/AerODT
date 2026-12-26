#include "aerodt/intelligence/prediction/landing_assist/map_structures.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::intelligence::prediction::landing_assist {
namespace {

namespace numeric = foundation::numeric;

// Points in the frame of one structure.
class Footprint {
 public:
  explicit Footprint(const MapStructure& structure)
      : structure_(structure),
        cos_(std::cos(numeric::Radians(structure.yaw_deg))),
        sin_(std::sin(numeric::Radians(structure.yaw_deg))) {}

  [[nodiscard]] CellCentre OffsetOf(double x, double y) const { return {x - structure_.x, y - structure_.y}; }
  // The distances from the middle of a box along its two sides.
  [[nodiscard]] CellCentre AlongSides(double x, double y) const {
    const auto [dx, dy] = OffsetOf(x, y);
    return {std::abs(cos_ * dx + sin_ * dy), std::abs(-sin_ * dx + cos_ * dy)};
  }

 private:
  const MapStructure& structure_;
  double cos_;
  double sin_;
};

}  // namespace

double KnownDistance(double x, double y, std::span<const MapStructure> structures) {
  double nearest = std::numeric_limits<double>::infinity();
  for (const MapStructure& item : structures) {
    const Footprint footprint(item);
    double distance = 0.0;
    if (item.is_box) {
      const auto [u, v] = footprint.AlongSides(x, y);
      distance = numeric::Hypot(numeric::MaxOf(u - item.length_m / 2.0, 0.0), numeric::MaxOf(v - item.width_m / 2.0, 0.0));
    } else {
      const auto [dx, dy] = footprint.OffsetOf(x, y);
      distance = numeric::MaxOf(numeric::Hypot(dx, dy) - item.radius_m, 0.0);
    }
    nearest = numeric::MinOf(nearest, distance);
  }
  return nearest;
}

CellMask KnownCellMask(std::span<const CellCentre> centres, std::span<const MapStructure> structures, double margin_m) {
  CellMask known(centres.size(), 0);
  for (const MapStructure& item : structures) {
    const Footprint footprint(item);
    for (std::size_t i = 0; i < centres.size(); ++i) {
      if (item.is_box) {
        const auto [u, v] = footprint.AlongSides(centres[i].x, centres[i].y);
        known[i] |= u <= item.length_m / 2.0 + margin_m && v <= item.width_m / 2.0 + margin_m;
      } else {
        const auto [dx, dy] = footprint.OffsetOf(centres[i].x, centres[i].y);
        known[i] |= std::hypot(dx, dy) <= item.radius_m + margin_m;
      }
    }
  }
  return known;
}

std::vector<float> StructureHeightMap(std::span<const CellCentre> centres, std::span<const MapStructure> structures,
                                      double cell_m) {
  std::vector<float> height(centres.size(), 0.0F);
  const double half = cell_m / 2.0;
  for (const MapStructure& item : structures) {
    const Footprint footprint(item);
    const auto top = static_cast<float>(item.base_z_m + item.height_m);
    for (std::size_t i = 0; i < centres.size(); ++i) {
      bool inside = false;
      if (item.is_box) {
        const auto [u, v] = footprint.AlongSides(centres[i].x, centres[i].y);
        inside = u <= item.length_m / 2.0 + half && v <= item.width_m / 2.0 + half;
      } else {
        const auto [dx, dy] = footprint.OffsetOf(centres[i].x, centres[i].y);
        const double beyond_x = std::max(std::abs(dx) - half, 0.0);
        const double beyond_y = std::max(std::abs(dy) - half, 0.0);
        inside = beyond_x * beyond_x + beyond_y * beyond_y <= item.radius_m * item.radius_m;
      }
      if (inside && top > height[i]) height[i] = top;
    }
  }
  return height;
}

}  // namespace aerodt::intelligence::prediction::landing_assist

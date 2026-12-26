#pragma once

// The fixed things on the deck that the vertiport's own map knows, as the grid sees them.

#include <span>
#include <vector>

#include "aerodt/intelligence/prediction/landing_assist/observation_grid.hpp"

namespace aerodt::intelligence::prediction::landing_assist {

// An upright box, or a cylinder of `radius_m`.
struct MapStructure {
  bool is_box{true};
  double x{};
  double y{};
  double yaw_deg{};
  double length_m{};
  double width_m{};
  double radius_m{};
  double height_m{};
  double base_z_m{};
};

// How far a point is from the nearest footprint (m), infinite without structures.
[[nodiscard]] double KnownDistance(double x, double y, std::span<const MapStructure> structures);

// Cells on or within `margin_m` of a structure. Those are the map, not something found on the deck: they are left out of the
// groups perception reports as objects. The margin is wide because a return that grazes a rail's face is shifted along its ray
// by the range noise, which puts raised returns in the cells beside it.
[[nodiscard]] CellMask KnownCellMask(std::span<const CellCentre> centres, std::span<const MapStructure> structures,
                                     double margin_m = 1.6);

// The height (m) the map gives each cell: its structures, drawn into the grid.
[[nodiscard]] std::vector<float> StructureHeightMap(std::span<const CellCentre> centres,
                                                    std::span<const MapStructure> structures, double cell_m = 1.0);

}  // namespace aerodt::intelligence::prediction::landing_assist

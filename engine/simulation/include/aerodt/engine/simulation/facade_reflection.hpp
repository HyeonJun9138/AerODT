#pragma once

// Finite vertical-wall image-source reflections for a single selected radio link.
//
// Footprints with holes define solid volumes up to local terrain plus roof height. The two straight legs use geometric
// visibility. The adjustable single reflection loss is a study assumption, independent of incidence angle and material.
//
//   const auto buildings = PlaceBuildings(grid, outlines);   // nothing when an outline is malformed or there are too many
//   const ReflectionStudy study = ReflectedPaths(grid, site, *buildings, link, loss_db);

#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/simulation/radio_coverage.hpp"
#include "aerodt/foundation/geodesy/lon_lat.hpp"

namespace aerodt::engine::simulation {

// A building as the map draws it: the outer ring, then its courtyards. Every ring ends where it starts.
struct BuildingOutline {
  std::string id;
  std::vector<foundation::geodesy::LonLatRing> rings;
  std::optional<double> height_m;  // of the roof above the terrain; nothing when nobody knows it
};

// Metres east and north of the south-west corner of the area.
struct PlanePoint {
  double east_m{};
  double north_m{};
};

// The same building on that plane, with the box round its outer ring.
struct SolidBuilding {
  std::string id;
  std::vector<std::vector<PlanePoint>> rings;
  PlanePoint low;
  PlanePoint high;
  std::optional<double> height_m;
};

// Nothing when a ring is open, too short or leaves the area, a height is impossible, or there are more buildings and edges than
// are looked at. A malformed footprint is never dropped while the rays it could block are accepted.
[[nodiscard]] std::optional<std::vector<SolidBuilding>> PlaceBuildings(const RadioGrid& grid,
                                                                       std::span<const BuildingOutline> outlines);

// The direct link the reflections are compared with.
struct DirectLink {
  foundation::geodesy::LonLat aircraft;
  double altitude_m{};         // of the aircraft above the terrain
  double aircraft_eirp_dbm{};  // for 1090ES, where it transmits
  double rx_dbm{};
};

struct ReflectedPath {
  std::string building_id;
  foundation::geodesy::LonLat point;  // where the ray meets the wall
  double distance_m{};                // of both legs together
  double excess_delay_ns{};           // behind the direct ray
  double height_agl_m{};              // of the point on the wall
  double relative_db{};               // to the direct link
};

struct ReflectionStudy {
  std::vector<ReflectedPath> paths;  // the strongest first, three at most
  int checked_facades{};
  int clipped_facades{};  // cut off by the border of the area: no wall of the building
  int candidate_paths{};
  int visibility_checks{};
  bool truncated{};  // more candidates than are looked at
};

// Estimate individually visible reflected rays relative to the selected direct-link power.
[[nodiscard]] ReflectionStudy ReflectedPaths(const RadioGrid& grid, const RadioSite& site,
                                             std::span<const SolidBuilding> buildings, const DirectLink& link,
                                             double reflection_loss_db);

}  // namespace aerodt::engine::simulation

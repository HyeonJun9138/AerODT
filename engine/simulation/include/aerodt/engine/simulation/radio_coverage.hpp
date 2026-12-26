#pragma once

// Local outdoor radio planning on a north-first grid of terrain and roof heights.
//
// Ground sites use AGL antenna heights. Terrain and profile heights use the input ellipsoid datum. Sites transmit towards an
// isotropic aircraft except for 1090ES, where the aircraft transmits and the same ground antenna pattern receives.
//
//   const RadioPlan plan = ReadRadioPlan(area, sites, settings);   // std::invalid_argument names the first wrong value
//   const RadioStudy study = StudyCoverage(plan);
//
// Numbers of an answer are rounded to four decimals, as the page shows and stores them.

#include <algorithm>
#include <cstddef>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/geodesy/lon_lat.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation {

inline constexpr double kRadioEarthM = 6371008.8;
inline constexpr double kEffectiveEarthM = 4.0 / 3.0 * kRadioEarthM;
inline constexpr double kLightMps = 299792458.0;

// ---- the area ------------------------------------------------------------------------------------------------------------

// Heights on the nodes of a grid over a rectangle: rows from north to south, columns from west to east.
struct RadioGrid {
  foundation::geodesy::LonLatBox bounds;
  int rows{};
  int cols{};
  double column_deg{};  // from one column to the next
  double row_deg{};
  double east_scale{};  // metres in a degree
  double north_scale{};
  std::vector<double> terrain_m;   // NaN where nobody knows the height
  std::vector<double> building_m;  // height of the roof above the terrain, 0 in the open

  struct Heights {
    double terrain_m{};
    double roof_m{};
  };
  // At a column and a row between 0 and the last one.
  [[nodiscard]] Heights At(double column, double row) const;

  [[nodiscard]] bool Contains(const foundation::geodesy::LonLat& place) const {
    return bounds.west_deg <= place.longitude_deg && place.longitude_deg <= bounds.east_deg &&
           bounds.south_deg <= place.latitude_deg && place.latitude_deg <= bounds.north_deg;
  }
};

inline RadioGrid::Heights RadioGrid::At(double column, double row) const {
  const int col = static_cast<int>(column);
  const int line = static_cast<int>(row);
  const int east = std::min(col + 1, cols - 1);
  const int south = std::min(line + 1, rows - 1);
  const double fx = column - col;
  const double fy = row - line;
  const double* const upper = terrain_m.data() + static_cast<std::ptrdiff_t>(line) * cols;
  const double* const lower = terrain_m.data() + static_cast<std::ptrdiff_t>(south) * cols;
  // A missing neighbour with zero interpolation weight cannot affect this point.
  const auto part = [](double height, double weight) { return weight > 1e-10 ? height * weight : 0.0; };
  double terrain = 0.0;
  terrain += part(upper[col], (1 - fx) * (1 - fy));
  terrain += part(upper[east], fx * (1 - fy));
  terrain += part(lower[col], (1 - fx) * fy);
  terrain += part(lower[east], fx * fy);
  // A rasterized roof occupies its nearest-node cell. Do not taper building edges by interpolating a height with a
  // neighbouring empty cell.
  const auto roof = static_cast<std::ptrdiff_t>(row + 0.5) * cols + static_cast<std::ptrdiff_t>(column + 0.5);
  return {terrain, building_m[static_cast<std::size_t>(roof)]};
}

// ---- sites and conditions ------------------------------------------------------------------------------------------------

enum class RadioService { kVhf, kLte, kNr, kAdsb };
[[nodiscard]] std::string_view NameOf(RadioService service);  // "vhf", "lte", "nr", "adsb"

struct RadioSite {
  std::string id;
  RadioService service{};
  foundation::geodesy::LonLat place;
  double height_m{};
  double frequency_mhz{};
  double bandwidth_mhz{};
  double eirp_dbm{};  // 0 for 1090ES, where the site only receives
  double azimuth_deg{};
  double tilt_deg{};
  double h_beam_deg{360.0};  // 360: the same in every direction
  double v_beam_deg{180.0};  // 180: the same at every height
};

struct RadioSettings {
  RadioService service{};
  double altitude_m{120.0};  // of the aircraft above the terrain
  double sensitivity_dbm{-100.0};
  double min_sinr_db{6.0};
  double noise_figure_db{7.0};
  double aircraft_eirp_dbm{51.0};
};

struct RouteSample {
  foundation::geodesy::LonLat place;
  double distance_m{};  // from the start of the route
};

// What a study looks at. Everything is checked, the sites stand in the order of their ids.
struct RadioPlan {
  RadioGrid grid;
  std::vector<RadioSite> sites;
  RadioSettings settings;
  std::optional<foundation::geodesy::LonLat> probe;
  std::vector<RouteSample> route;
};

// Reading what the page sends. The first wrong value is named in a std::invalid_argument with the words the user reads.
[[nodiscard]] RadioGrid ReadRadioGrid(const foundation::records::Json& area);
[[nodiscard]] std::vector<RadioSite> ReadRadioSites(const RadioGrid& grid, const foundation::records::Json& sites);
[[nodiscard]] RadioPlan ReadRadioPlan(const foundation::records::Json& area, const foundation::records::Json& sites,
                                      const foundation::records::Json& settings);
// The part of the area a map shows: west, south, east, north.
[[nodiscard]] foundation::geodesy::LonLatBox ReadRadioView(const RadioGrid& grid, const foundation::records::Json& bounds);

// Boresight-referenced parabolic planning pattern, capped at 30 dB. `square` says how a number is squared: the study
// multiplies, the reflections go through Power, and the two differ in the last bit now and then.
template <typename Square>
[[nodiscard]] double AntennaLossDb(const RadioSite& site, double bearing_deg, double elevation_deg, Square&& square) {
  double loss = 0.0;
  if (site.h_beam_deg != 360.0) {
    const double offset = foundation::numeric::FloorModulo(bearing_deg - site.azimuth_deg + 180.0, 360.0) - 180.0;
    loss = 12.0 * square(offset / site.h_beam_deg);
  }
  if (site.v_beam_deg != 180.0) loss += 12.0 * square((elevation_deg + site.tilt_deg) / site.v_beam_deg);
  return std::min(30.0, loss);
}

// ---- the answer ----------------------------------------------------------------------------------------------------------

// Why a point has the answer it has.
enum class RadioReason {
  kCovered,
  kWeakSignal,
  kLowSnr,
  kInterference,
  kNoSite,          // nobody offers the service
  kUnknownTerrain,  // from here on nothing can be said about the point
  kUnknownBuilding,
  kIndoor,
  kNearField,
};
[[nodiscard]] std::string_view NameOf(RadioReason reason);  // "covered", "weak_signal", ...

struct RadioCell {
  RadioReason reason{RadioReason::kNoSite};
  int site{-1};  // the serving one among the sites of the plan; -1 when none is, and then the rest means nothing
  double rx_dbm{};
  double sinr_db{};
  bool line_of_sight{};

  [[nodiscard]] bool Known() const { return reason < RadioReason::kUnknownTerrain; }
  [[nodiscard]] bool Covered() const { return reason == RadioReason::kCovered; }
};

struct RouteCell {
  RadioCell cell;
  foundation::geodesy::LonLat place;
  double distance_m{};
};

// The edge that weakens a link most.
struct RadioObstacle {
  bool building{};  // or the terrain
  double distance_m{};
  double clearance_m{};
};

struct RadioProfilePoint {
  double distance_m{};
  double terrain_m{};
  double roof_m{};
  double ray_m{};
};

// The budget of one link and the ground below it.
struct RadioLink {
  double distance_m{};
  double fspl_db{};
  double antenna_loss_db{};
  double diffraction_db{};
  std::optional<RadioObstacle> obstacle;
  std::vector<RadioProfilePoint> profile;
  double noise_dbm{};
  std::optional<double> interference_dbm;
};

struct RadioProbe {
  RadioCell cell;
  foundation::geodesy::LonLat place;
  std::optional<RadioLink> link;  // with a serving site
};

struct CoverageSummary {
  int total{};
  int known{};
  int covered{};
  std::optional<double> coverage_pct;                // of the known points
  std::vector<std::pair<RadioReason, int>> reasons;  // in the order they were met
};

struct RadioStudy {
  foundation::geodesy::LonLatBox bounds;
  int rows{};
  int cols{};
  std::vector<RadioCell> cells;  // from the north-west corner, row by row
  CoverageSummary summary;
  std::optional<RadioProbe> probe;
  std::vector<RouteCell> route;
  std::optional<CoverageSummary> route_summary;
};

// Channel power and SINR at grid nodes, along the route, and at the exact probe.
//
// Resolution is capped only for the output map. Profiles follow the input grid boundaries and include a sample inside each
// traversed roof cell. Reports use dBm for total in-band power, including LTE/NR (not RSRP).
[[nodiscard]] RadioStudy StudyCoverage(const RadioPlan& plan,
                                       const std::optional<foundation::geodesy::LonLatBox>& view = std::nullopt);

}  // namespace aerodt::engine::simulation

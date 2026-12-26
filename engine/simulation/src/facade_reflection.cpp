#include "aerodt/engine/simulation/facade_reflection.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <tuple>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::geodesy::LonLat;
using foundation::numeric::Degrees;
using foundation::numeric::Distance;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::RoundToDigits;

constexpr std::size_t kMaxBuildings = 3000;
constexpr std::size_t kMaxEdges = 20000;
constexpr std::size_t kMaxBuildingEdges = 2048;
constexpr int kMaxVisibilityChecks = 48;
constexpr std::size_t kMaxPaths = 3;
constexpr double kEps = 1e-8;
constexpr double kEarthDiameterM = 2 * kEffectiveEarthM;

using SpacePoint = std::array<double, 3>;  // east, north, height above the ellipsoid; metres

[[nodiscard]] PlanePoint Foot(const SpacePoint& point) { return {point[0], point[1]}; }
[[nodiscard]] PlanePoint Subtract(const PlanePoint& p, const PlanePoint& q) {
  return {p.east_m - q.east_m, p.north_m - q.north_m};
}
[[nodiscard]] double Cross(const PlanePoint& p, const PlanePoint& q) { return p.east_m * q.north_m - p.north_m * q.east_m; }
[[nodiscard]] double Dot(const PlanePoint& p, const PlanePoint& q) { return p.east_m * q.east_m + p.north_m * q.north_m; }
[[nodiscard]] PlanePoint Along(const PlanePoint& p, const PlanePoint& d, double t) {
  return {p.east_m + t * d.east_m, p.north_m + t * d.north_m};
}

// Even-odd polygon fill; clipped exterior and interior ring winding can differ.
[[nodiscard]] bool Inside(const PlanePoint& point, const SolidBuilding& building) {
  bool inside = false;
  for (const auto& ring : building.rings) {
    for (std::size_t i = 1; i < ring.size(); ++i) {
      const PlanePoint& a = ring[i - 1];
      const PlanePoint& b = ring[i];
      if ((a.north_m > point.north_m) != (b.north_m > point.north_m) &&
          point.east_m < a.east_m + (point.north_m - a.north_m) * (b.east_m - a.east_m) / (b.north_m - a.north_m)) {
        inside = !inside;
      }
    }
  }
  return inside;
}

// A stretch of a leg inside a building, as fractions of the leg.
struct SolidInterval {
  double from{};
  double to{};
  double height_m{};
};

// What stands in the way of the rays between two points of the area.
class Sight {
 public:
  Sight(const RadioGrid& grid, std::span<const SolidBuilding> buildings) : grid_(grid), buildings_(buildings) {}

  [[nodiscard]] double GroundAt(const SpacePoint& point) const {
    const double column = point[0] / (grid_.column_deg * grid_.east_scale);
    const double row = grid_.rows - 1 - point[1] / (grid_.row_deg * grid_.north_scale);
    return grid_.At(Column(column), Row(row)).terrain_m;
  }

  [[nodiscard]] bool Clear(const SpacePoint& a, const SpacePoint& b) {
    solids_.clear();
    if (!CollectSolids(Foot(a), Foot(b))) return false;
    const double column_m = grid_.column_deg * grid_.east_scale;
    const double row_m = grid_.row_deg * grid_.north_scale;
    const double x = a[0] / column_m;
    const double y = grid_.rows - 1 - a[1] / row_m;
    const double end_x = b[0] / column_m;
    const double end_y = grid_.rows - 1 - b[1] / row_m;
    cuts_.assign({0.0, 1.0});
    AddGridCuts(x, end_x);
    AddGridCuts(y, end_y);
    for (const SolidInterval& solid : solids_) cuts_.insert(cuts_.end(), {solid.from, solid.to});
    std::sort(cuts_.begin(), cuts_.end());
    cuts_.erase(std::unique(cuts_.begin(), cuts_.end()), cuts_.end());

    const double square = Power(Hypot(b[0] - a[0], b[1] - a[1]), 2);
    bool known = true;
    const auto clearance_at = [&](double fraction) {
      const auto [ground, raster] = grid_.At(Column(x + (end_x - x) * fraction), Row(y + (end_y - y) * fraction));
      known = known && std::isfinite(ground) && std::isfinite(raster);
      return a[2] + (b[2] - a[2]) * fraction - ground - square * fraction * (1 - fraction) / kEarthDiameterM;
    };
    // Between cuts, terrain is bilinear in x,y and hence quadratic along the ray. End/mid samples determine its exact minimum
    // clearance on that interval.
    double from = Fraction(cuts_.front());
    double g0 = clearance_at(from);
    for (std::size_t i = 1; i < cuts_.size(); ++i) {
      const double to = Fraction(cuts_[i]);
      const double middle = (from + to) / 2;
      const double g1 = clearance_at(to);
      const double quadratic = 2 * (g0 + g1 - 2 * clearance_at(middle));
      if (!known) return false;
      const double linear = g1 - g0 - quadratic;
      double minimum = std::min(g0, g1);
      if (quadratic > kEps) {
        const double t = Fraction(-linear / (2 * quadratic));
        minimum = std::min(minimum, g0 + t * (linear + t * quadratic));
      }
      double roof = 0.0;
      for (const SolidInterval& solid : solids_) {
        if (solid.from < middle && middle < solid.to) roof = std::max(roof, solid.height_m);
      }
      if (!(minimum > roof + kEps)) return false;
      from = to;
      g0 = g1;
    }
    return true;
  }

 private:
  [[nodiscard]] static double Fraction(double value) { return std::min(std::max(value, 0.0), 1.0); }
  [[nodiscard]] double Column(double value) const { return std::min(std::max(value, 0.0), grid_.cols - 1.0); }
  [[nodiscard]] double Row(double value) const { return std::min(std::max(value, 0.0), grid_.rows - 1.0); }

  // Integer grid lines change the bilinear terrain patch, half-integers the roof cell.
  void AddGridCuts(double start, double end) {
    if (std::fabs(end - start) <= kEps) return;
    const double first = std::floor(2 * std::min(start, end)) + 1;
    const double behind = std::ceil(2 * std::max(start, end));
    for (double k = first; k < behind; ++k) cuts_.push_back((k / 2 - start) / (end - start));
  }

  // Exact segment intervals inside footprint solids, including narrow crossings. False when the segment meets a building
  // nobody knows the height of.
  [[nodiscard]] bool CollectSolids(const PlanePoint& p, const PlanePoint& q) {
    const PlanePoint d = Subtract(q, p);
    const double length_sq = Dot(d, d);
    const auto [west, east] = std::minmax(p.east_m, q.east_m);
    const auto [south, north] = std::minmax(p.north_m, q.north_m);
    for (const SolidBuilding& building : buildings_) {
      if (east < building.low.east_m || west > building.high.east_m || north < building.low.north_m ||
          south > building.high.north_m) {
        continue;
      }
      const auto add = [&](double from, double to) {
        if (building.height_m) solids_.push_back({from, to, *building.height_m});
        return building.height_m.has_value();
      };
      crossings_.assign({0.0});
      for (const auto& ring : building.rings) {
        for (std::size_t i = 1; i < ring.size(); ++i) {
          const PlanePoint edge = Subtract(ring[i], ring[i - 1]);
          const PlanePoint ap = Subtract(ring[i - 1], p);
          const PlanePoint bp = Subtract(ring[i], p);
          const double denominator = Cross(d, edge);
          if (std::fabs(denominator) < kEps) {
            if (std::fabs(Cross(ap, d)) < kEps && length_sq > 0) {
              const double ta = Dot(ap, d) / length_sq;
              const double tb = Dot(bp, d) / length_sq;
              const double from = MaxOf(MinOf(ta, tb), 0.0);
              const double to = MinOf(MaxOf(ta, tb), 1.0);
              if (to - from > kEps && !add(from, to)) return false;
            }
            continue;
          }
          // Half-open ray crossing convention. A ray grazing a vertex crosses zero or two incident edges, preserving
          // inside/outside.
          if ((Cross(d, ap) > 0) != (Cross(d, bp) > 0)) {
            const double t = Cross(ap, edge) / denominator;
            if (kEps < t && t < 1 - kEps) crossings_.push_back(t);
          }
        }
      }
      std::sort(crossings_.begin() + 1, crossings_.end());
      crossings_.push_back(1.0);
      bool inside = Inside(Along(p, d, crossings_[1] / 2), building);
      for (std::size_t i = 1; i < crossings_.size(); ++i) {
        if (inside && crossings_[i] - crossings_[i - 1] > kEps && !add(crossings_[i - 1], crossings_[i])) return false;
        inside = !inside;
      }
    }
    return true;
  }

  const RadioGrid& grid_;
  std::span<const SolidBuilding> buildings_;
  // Of the leg looked at.
  std::vector<SolidInterval> solids_;
  std::vector<double> crossings_;
  std::vector<double> cuts_;
};

// Intersection of the source image-to-receiver line with the finite wall from p to q.
[[nodiscard]] std::optional<SpacePoint> ImagePoint(const SpacePoint& a, const SpacePoint& b, const PlanePoint& p,
                                                   const PlanePoint& q) {
  const PlanePoint edge = Subtract(q, p);
  const double length = Hypot(edge.east_m, edge.north_m);
  if (length <= kEps) return std::nullopt;
  const double nx = -edge.north_m / length;
  const double ny = edge.east_m / length;
  const double da = (a[0] - p.east_m) * nx + (a[1] - p.north_m) * ny;
  const double db = (b[0] - p.east_m) * nx + (b[1] - p.north_m) * ny;
  if (da * db <= kEps) return std::nullopt;
  const PlanePoint image{a[0] - 2 * da * nx, a[1] - 2 * da * ny};
  const double t = da / (da + db);
  const PlanePoint point = Along(image, Subtract(Foot(b), image), t);
  const double u = Dot(Subtract(point, p), edge) / Power(length, 2);
  if (!(kEps < u && u < 1 - kEps)) return std::nullopt;
  return SpacePoint{point.east_m, point.north_m, a[2] + (b[2] - a[2]) * t};
}

struct Candidate {
  double rx_dbm{};
  double distance_m{};
  const SolidBuilding* building{};
  SpacePoint bounce{};
  double height_agl_m{};
};

// The strongest first, then the shortest; the id and the place decide between equal ones.
[[nodiscard]] bool Before(const Candidate& a, const Candidate& b) {
  if (a.rx_dbm != b.rx_dbm) return a.rx_dbm > b.rx_dbm;
  return std::tie(a.distance_m, a.building->id, a.bounce) < std::tie(b.distance_m, b.building->id, b.bounce);
}

}  // namespace

std::optional<std::vector<SolidBuilding>> PlaceBuildings(const RadioGrid& grid, std::span<const BuildingOutline> outlines) {
  if (outlines.size() > kMaxBuildings) return std::nullopt;
  std::vector<SolidBuilding> buildings;
  buildings.reserve(outlines.size());
  std::size_t edges = 0;
  for (const BuildingOutline& outline : outlines) {
    if (outline.rings.empty() || (outline.height_m && !(0 <= *outline.height_m && *outline.height_m <= 2500)))
      return std::nullopt;
    SolidBuilding building{outline.id, {}, {}, {}, outline.height_m};
    std::size_t building_edges = 0;
    for (const auto& ring : outline.rings) {
      if (ring.size() < 4 || ring.front() != ring.back()) return std::nullopt;
      edges += ring.size() - 1;
      building_edges += ring.size() - 1;
      if (edges > kMaxEdges || building_edges > kMaxBuildingEdges) return std::nullopt;
      auto& points = building.rings.emplace_back();
      points.reserve(ring.size());
      for (const LonLat& corner : ring) {
        if (!grid.Contains(corner)) return std::nullopt;
        points.push_back({(corner.longitude_deg - grid.bounds.west_deg) * grid.east_scale,
                          (corner.latitude_deg - grid.bounds.south_deg) * grid.north_scale});
      }
    }
    building.low = building.high = building.rings.front().front();
    for (const PlanePoint& point : building.rings.front()) {
      building.low = {std::min(building.low.east_m, point.east_m), std::min(building.low.north_m, point.north_m)};
      building.high = {std::max(building.high.east_m, point.east_m), std::max(building.high.north_m, point.north_m)};
    }
    buildings.push_back(std::move(building));
  }
  return buildings;
}

ReflectionStudy ReflectedPaths(const RadioGrid& grid, const RadioSite& site, std::span<const SolidBuilding> buildings,
                               const DirectLink& link, double reflection_loss_db) {
  ReflectionStudy study;
  Sight sight(grid, buildings);
  const auto placed = [&](const LonLat& place, double height_m) {
    SpacePoint point{(place.longitude_deg - grid.bounds.west_deg) * grid.east_scale,
                     (place.latitude_deg - grid.bounds.south_deg) * grid.north_scale, 0.0};
    point[2] = sight.GroundAt(point) + height_m;
    return point;
  };
  const SpacePoint tx = placed(site.place, site.height_m);
  const SpacePoint rx = placed(link.aircraft, link.altitude_m);
  const double width = grid.east_scale * (grid.bounds.east_deg - grid.bounds.west_deg);
  const double height = grid.north_scale * (grid.bounds.north_deg - grid.bounds.south_deg);
  const double power = site.service == RadioService::kAdsb ? link.aircraft_eirp_dbm : site.eirp_dbm;
  const double wavelength = kLightMps / (site.frequency_mhz * 1e6);
  const auto on_border = [&](const PlanePoint& p, const PlanePoint& q) {
    const auto both_at = [](double first, double second, double line) {
      return std::fabs(first - line) < .02 && std::fabs(second - line) < .02;
    };
    return both_at(p.east_m, q.east_m, 0) || both_at(p.east_m, q.east_m, width) || both_at(p.north_m, q.north_m, 0) ||
           both_at(p.north_m, q.north_m, height);
  };
  std::vector<Candidate> candidates;
  for (const SolidBuilding& building : buildings) {
    if (!building.height_m) continue;
    for (const auto& ring : building.rings) {
      for (std::size_t i = 1; i < ring.size(); ++i) {
        if (on_border(ring[i - 1], ring[i])) {
          ++study.clipped_facades;
          continue;
        }
        ++study.checked_facades;
        const auto bounce = ImagePoint(tx, rx, ring[i - 1], ring[i]);
        if (!bounce) continue;
        const double agl = (*bounce)[2] - sight.GroundAt(*bounce);
        if (!(kEps < agl && agl < *building.height_m - kEps)) continue;
        const PlanePoint leg = Subtract(Foot(*bounce), Foot(tx));
        const double ground_m = Hypot(leg.east_m, leg.north_m);
        const double azimuth = Degrees(std::atan2(leg.east_m, leg.north_m));
        const double elevation = Degrees(std::atan2((*bounce)[2] - tx[2] - Power(ground_m, 2) / kEarthDiameterM, ground_m));
        const double distance = Distance(tx, *bounce) + Distance(*bounce, rx);
        const double antenna = AntennaLossDb(site, azimuth, elevation, [](double offset) { return Power(offset, 2); });
        const double rx_dbm = power - 20 * std::log10(4 * kPi * distance / wavelength) - antenna - reflection_loss_db;
        candidates.push_back({rx_dbm, distance, &building, *bounce, agl});
      }
    }
  }
  std::stable_sort(candidates.begin(), candidates.end(), Before);
  study.candidate_paths = static_cast<int>(candidates.size());
  const double direct_distance = Distance(tx, rx);
  std::vector<SpacePoint> seen;
  for (const Candidate& candidate : candidates) {
    SpacePoint position{};
    std::transform(candidate.bounce.begin(), candidate.bounce.end(), position.begin(),
                   [](double value) { return RoundToDigits(value, 3); });
    if (std::find(seen.begin(), seen.end(), position) != seen.end()) continue;
    seen.push_back(position);
    if (study.visibility_checks >= kMaxVisibilityChecks) {
      study.truncated = true;
      break;
    }
    ++study.visibility_checks;
    if (!sight.Clear(tx, candidate.bounce) || !sight.Clear(candidate.bounce, rx)) continue;
    const double excess_m = MaxOf(0.0, candidate.distance_m - direct_distance);
    study.paths.push_back({candidate.building->id,
                           {grid.bounds.west_deg + candidate.bounce[0] / grid.east_scale,
                            grid.bounds.south_deg + candidate.bounce[1] / grid.north_scale},
                           RoundToDigits(candidate.distance_m, 3),
                           RoundToDigits(excess_m / kLightMps * 1e9, 3),
                           RoundToDigits(candidate.height_agl_m, 3),
                           RoundToDigits(candidate.rx_dbm - link.rx_dbm, 3)});
    if (study.paths.size() == kMaxPaths) break;
  }
  return study;
}

}  // namespace aerodt::engine::simulation

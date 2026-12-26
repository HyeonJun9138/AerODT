#include "aerodt/solutions/aam/flight_simulation/flight_surroundings.hpp"

#include <algorithm>
#include <cmath>
#include <utility>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/gwanghwamun.hpp"
#include "aerodt/models/peace_gate.hpp"
#include "aerodt/models/sebitseom.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using foundation::geodesy::kWgs84EccentricitySquared;
using foundation::geodesy::kWgs84SemiMajorM;
using foundation::numeric::Hypot;
using foundation::numeric::Power;
using foundation::numeric::Radians;

// A field without a survey is a plane. It joins the ground of the map over this distance, one interval of the surveys.
constexpr double kJoinM = 30.0;

const FlightSite::Origin& OriginOf(const FlightSite& site) {
  if (!site.origin) throw foundation::records::MissingField("origin");
  return *site.origin;
}

std::vector<const models::LandmarkShape*> ShapesOf(const std::string& site_id) {
  static const models::PeaceGate kPeaceGate;
  static const models::Gwanghwamun kGwanghwamun;
  if (site_id == "olympic_park") return {&kPeaceGate};
  if (site_id == "gwanghwamun_square") return {&kGwanghwamun};
  if (site_id != "banpo_hangang") return {};
  std::vector<const models::LandmarkShape*> islands;
  for (const models::FloatingIsland& island : models::SebitseomIslands()) islands.push_back(&island);
  return islands;
}

}  // namespace

FlightSurroundings::FlightSurroundings(const FlightSite& site, ElevationSource elevation_msl_m, RoofSource roof_agl_m)
    : elevation_msl_m_(std::move(elevation_msl_m)),
      roof_agl_m_(std::move(roof_agl_m)),
      radius_m_(site.range_m.Value()),
      gridded_(site.terrain.has_value()),
      pad_msl_m_(OriginOf(site).orthometric_height_m.Value()),
      latitude_deg_(OriginOf(site).latitude_deg),
      longitude_deg_(OriginOf(site).longitude_deg) {
  const double latitude = Radians(latitude_deg_);
  const double normal = 1 - kWgs84EccentricitySquared * Power(std::sin(latitude), 2.0);
  latitude_per_m_ = Power(normal, 1.5) / (Radians(kWgs84SemiMajorM) * (1 - kWgs84EccentricitySquared));
  longitude_per_m_ = std::sqrt(normal) / (Radians(kWgs84SemiMajorM) * std::cos(latitude));
}

std::optional<double> FlightSurroundings::Rise(double north_m, double east_m) const {
  if (!elevation_msl_m_) return std::nullopt;
  const double outside_m = Hypot(north_m, east_m) - radius_m_;
  if (outside_m <= 0) return std::nullopt;
  const std::optional<double> height =
      elevation_msl_m_(longitude_deg_ + east_m * longitude_per_m_, latitude_deg_ + north_m * latitude_per_m_);
  if (!height || !std::isfinite(*height)) return std::nullopt;
  double rise = *height - pad_msl_m_;
  if (!gridded_ && outside_m < kJoinM) {
    const double t = outside_m / kJoinM;
    rise *= t * t * (3.0 - 2.0 * t);
  }
  return rise;
}

double FlightSurroundings::Roof(double north_m, double east_m, double reach_m) const {
  if (!roof_agl_m_ || Hypot(north_m, east_m) <= radius_m_) return 0.0;
  const std::optional<double> height =
      roof_agl_m_(latitude_deg_ + north_m * latitude_per_m_, longitude_deg_ + east_m * longitude_per_m_, reach_m);
  return height && std::isfinite(*height) && *height > 0.0 ? *height : 0.0;
}

std::vector<Landmark> LandmarksOf(const FlightSite& site) {
  std::vector<Landmark> landmarks;
  for (const models::LandmarkShape* shape : ShapesOf(site.id)) {
    const auto around = std::find_if(site.buildings.begin(), site.buildings.end(), [&](const FlightSite::Building& building) {
      return Contains(building.footprint, shape->NorthM(), shape->EastM());
    });
    if (around == site.buildings.end()) continue;
    const auto building = static_cast<std::size_t>(around - site.buildings.begin());
    const auto taken =
        std::find_if(landmarks.begin(), landmarks.end(), [&](const Landmark& other) { return other.building == building; });
    // One building around two landmarks stands for the later one.
    if (taken != landmarks.end()) {
      taken->shape = shape;
    } else {
      landmarks.push_back({building, shape});
    }
  }
  return landmarks;
}

}  // namespace aerodt::solutions::aam::flight_simulation

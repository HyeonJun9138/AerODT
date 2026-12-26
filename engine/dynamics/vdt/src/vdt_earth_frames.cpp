#include "aerodt/engine/dynamics/vdt/vdt_earth_frames.hpp"

#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/math/fused_products.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::geodesy::Geodetic;
using foundation::geodesy::kWgs84SemiMajorM;
using foundation::math::Vector3;
using foundation::numeric::Degrees;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::Radians;

// From the axis of the Earth to its surface, along the vertical of a latitude.
[[nodiscard]] double NormalRadius(double sin_latitude) {
  return kWgs84SemiMajorM / std::sqrt(1.0 - kDeliveryEccentricitySquared * sin_latitude * sin_latitude);
}

[[nodiscard]] Geodetic GeodeticOf(const Vector3& ecef_m) {
  const double longitude = std::atan2(ecef_m.y, ecef_m.x);
  const double from_axis = foundation::numeric::Hypot(ecef_m.x, ecef_m.y);
  if (from_axis < 1e-9) {  // at a pole
    return {Degrees(std::copysign(kPi * 0.5, ecef_m.z)), Degrees(longitude),
            std::abs(ecef_m.z) - kWgs84SemiMajorM * (1.0 - kDeliveryFlattening)};
  }
  const auto altitude_at = [&](double latitude, double radius) {
    return from_axis / MaxOf(std::cos(latitude), 1e-12) - radius;
  };
  double latitude = std::atan2(ecef_m.z, from_axis * (1.0 - kDeliveryEccentricitySquared));
  for (int i = 0; i < 10; ++i) {
    const double radius = NormalRadius(std::sin(latitude));
    const double altitude = altitude_at(latitude, radius);
    const double before = latitude;
    latitude = std::atan2(ecef_m.z, from_axis * (1.0 - kDeliveryEccentricitySquared * radius / (radius + altitude)));
    if (std::abs(latitude - before) < 1e-12) break;
  }
  return {Degrees(latitude), Degrees(longitude), altitude_at(latitude, NormalRadius(std::sin(latitude)))};
}

}  // namespace

LocalEarthFrame::LocalEarthFrame(const Geodetic& origin) : origin_(origin) {
  const double latitude = Radians(origin.latitude_deg);
  const double longitude = Radians(origin.longitude_deg);
  if (std::isinf(latitude) || std::isinf(longitude)) throw std::domain_error("math domain error");
  const double sin_lat = std::sin(latitude), cos_lat = std::cos(latitude);
  const double sin_lon = std::sin(longitude), cos_lon = std::cos(longitude);
  const double radius = NormalRadius(sin_lat);
  origin_ecef_m_ = {(radius + origin.altitude_m) * cos_lat * cos_lon, (radius + origin.altitude_m) * cos_lat * sin_lon,
                    (radius * (1.0 - kDeliveryEccentricitySquared) + origin.altitude_m) * sin_lat};
  ecef_to_ned_ = {{{
      -sin_lat * cos_lon,
      -sin_lat * sin_lon,
      cos_lat,  //
      -sin_lon,
      cos_lon,
      0.0,  //
      -cos_lat * cos_lon,
      -cos_lat * sin_lon,
      -sin_lat,
  }}};
}

EarthPlace LocalEarthFrame::At(const Vector3& position_ned_m) const {
  const Vector3 ecef = origin_ecef_m_ + foundation::math::TransposedProduct(ecef_to_ned_, position_ned_m);
  return {GeodeticOf(ecef), {ecef.x, ecef.y, ecef.z}};
}

}  // namespace aerodt::engine::dynamics::vdt

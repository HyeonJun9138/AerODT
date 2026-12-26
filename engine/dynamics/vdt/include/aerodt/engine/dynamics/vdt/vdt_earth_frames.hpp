#pragma once

// Where on the Earth an aircraft of the VDT delivery is (vendor/dynamic/physic/earth_frames.py). It flies over a plane that
// touches the WGS84 ellipsoid at the origin of the flight.
//
// foundation/geodesy has the same conversions for the rest of AerODT, with an eccentricity that is rounded and another
// iteration, so its answers differ in the last digits.

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

inline constexpr double kDeliveryFlattening = 1.0 / 298.257223563;
inline constexpr double kDeliveryEccentricitySquared = kDeliveryFlattening * (2.0 - kDeliveryFlattening);

struct EarthPlace {
  foundation::geodesy::Geodetic geodetic;
  foundation::geodesy::Ecef ecef_m{};
};

class LocalEarthFrame {
 public:
  // Throws std::domain_error for an infinite latitude or longitude.
  explicit LocalEarthFrame(const foundation::geodesy::Geodetic& origin);

  [[nodiscard]] const foundation::geodesy::Geodetic& Origin() const { return origin_; }
  // `position_ned_m` is counted from the origin.
  [[nodiscard]] EarthPlace At(const foundation::math::Vector3& position_ned_m) const;

 private:
  foundation::geodesy::Geodetic origin_;
  foundation::math::Vector3 origin_ecef_m_;
  foundation::math::Matrix3 ecef_to_ned_;
};

}  // namespace aerodt::engine::dynamics::vdt

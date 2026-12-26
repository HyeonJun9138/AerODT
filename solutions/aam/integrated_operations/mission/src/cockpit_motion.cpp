#include "aerodt/solutions/aam/mission/cockpit_motion.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::geodesy::kSphereRadiusM;
using foundation::numeric::kPi;
using foundation::numeric::Radians;

LocalPosition LocalPositionOf(const Geodetic& place, const Geodetic& origin) {
  // Written out in this order and not with Radians(): the two round differently.
  return {(place.latitude_deg - origin.latitude_deg) * kPi / 180 * kSphereRadiusM,
          (place.longitude_deg - origin.longitude_deg) * kPi / 180 * kSphereRadiusM * std::cos(Radians(origin.latitude_deg)),
          origin.altitude_m - place.altitude_m};
}

}  // namespace aerodt::solutions::aam::mission

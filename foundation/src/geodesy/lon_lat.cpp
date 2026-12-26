#include "aerodt/foundation/geodesy/lon_lat.hpp"

#include <limits>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::foundation::geodesy {

LonLatBox BoxOf(std::span<const LonLat> ring) {
  using numeric::MaxOf;
  using numeric::MinOf;
  constexpr double kInfinity = std::numeric_limits<double>::infinity();
  LonLatBox box{kInfinity, kInfinity, -kInfinity, -kInfinity};
  for (const LonLat& corner : ring) {
    box.west_deg = MinOf(box.west_deg, corner.longitude_deg);
    box.east_deg = MaxOf(box.east_deg, corner.longitude_deg);
    box.south_deg = MinOf(box.south_deg, corner.latitude_deg);
    box.north_deg = MaxOf(box.north_deg, corner.latitude_deg);
  }
  return box;
}

}  // namespace aerodt::foundation::geodesy

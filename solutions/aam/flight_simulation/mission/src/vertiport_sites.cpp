#include "aerodt/solutions/aam/flight_simulation/vertiport_sites.hpp"

#include <cmath>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {

using foundation::geodesy::LonLat;

LonLat PlaceOnDeck(const LonLat& frame, const models::EastNorth& offset) {
  const auto degree = foundation::geodesy::DegreeLengthsAt(frame.latitude_deg);
  return {.longitude_deg = frame.longitude_deg + offset.east_m / degree.longitude_m,
          .latitude_deg = frame.latitude_deg + offset.north_m / degree.latitude_m};
}

WayToPort WayTo(double north_m, double east_m) {
  using namespace foundation::numeric;
  return {.distance_m = Hypot(north_m, east_m), .bearing_deg = FloorModulo(Degrees(std::atan2(east_m, north_m)), 360.0)};
}

}  // namespace aerodt::solutions::aam::flight_simulation

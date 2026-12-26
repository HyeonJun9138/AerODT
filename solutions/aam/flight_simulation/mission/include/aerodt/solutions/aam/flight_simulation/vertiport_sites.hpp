#pragma once

// Where the pads and the ports around a flight lie, seen from the place it begins at.

#include "aerodt/foundation/geodesy/lon_lat.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// A place of a deck on the ellipsoid the aircraft measure their position on. `frame` is the origin of the deck's layout.
[[nodiscard]] foundation::geodesy::LonLat PlaceOnDeck(const foundation::geodesy::LonLat& frame, const models::EastNorth& offset);

struct WayToPort {
  double distance_m{};
  double bearing_deg{};  // 0 to 360, clockwise from north
};
[[nodiscard]] WayToPort WayTo(double north_m, double east_m);

}  // namespace aerodt::solutions::aam::flight_simulation

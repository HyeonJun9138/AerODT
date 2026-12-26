#include "aerodt/solutions/aam/flight_simulation/vertiport_sites.hpp"

#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"

using namespace aerodt::solutions::aam::flight_simulation;

AERODT_PYTHON_BINDING(vertiport_sites) {
  module.def(
      "metres_per_degree",
      [](double latitude_deg) {
        const auto degree = aerodt::foundation::geodesy::DegreeLengthsAt(latitude_deg);
        return std::pair(degree.latitude_m, degree.longitude_m);
      },
      py::arg("latitude"), "North and east metres of one degree at a latitude, as the KP-2 runtime measures its position.");
  module.def(
      "place_on_deck",
      [](double latitude_deg, double longitude_deg, double east_m, double north_m) {
        const auto place = PlaceOnDeck({.longitude_deg = longitude_deg, .latitude_deg = latitude_deg},
                                       {.east_m = east_m, .north_m = north_m});
        return std::pair(place.latitude_deg, place.longitude_deg);
      },
      py::arg("latitude"), py::arg("longitude"), py::arg("east_m"), py::arg("north_m"));
  module.def(
      "way_to",
      [](double north_m, double east_m) {
        const WayToPort way = WayTo(north_m, east_m);
        return std::pair(way.distance_m, way.bearing_deg);
      },
      py::arg("north_m"), py::arg("east_m"), "(metres, bearing from north)");
}

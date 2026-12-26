#include "aerodt/foundation/geodesy/geodesy.hpp"

#include <tuple>

#include "aerodt/communication/python/binding.hpp"

namespace geodesy = aerodt::foundation::geodesy;

AERODT_PYTHON_BINDING(geodesy) {
  module.def("to_ecef", [](double latitude, double longitude, double altitude) {
    const auto [x, y, z] = geodesy::ToEcef(latitude, longitude, altitude);
    return std::tuple(x, y, z);
  }, py::arg("latitude"), py::arg("longitude"), py::arg("altitude"));
  module.def("from_ecef", [](const std::array<double, 3>& position) {
    const auto place = geodesy::FromEcef(position);
    return std::tuple(place.latitude_deg, place.longitude_deg, place.altitude_m);
  }, py::arg("position"));
  module.def("velocity_ecef", [](double latitude, double longitude, double track, double speed, double climb) {
    const auto [x, y, z] = geodesy::VelocityEcef(latitude, longitude, track, speed, climb);
    return std::tuple(x, y, z);
  }, py::arg("latitude"), py::arg("longitude"), py::arg("track"), py::arg("speed"), py::arg("climb"));
  // The two spherical functions belong to `models/flight_plan.py` and `engine/simulation/mission_phases.py`.
  module.def("great_circle_distance", py::overload_cast<double, double, double, double>(&geodesy::GreatCircleDistance));
  module.def("initial_bearing", &geodesy::InitialBearing);
}

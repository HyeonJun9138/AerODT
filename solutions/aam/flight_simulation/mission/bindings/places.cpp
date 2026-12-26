#include <pybind11/functional.h>

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "flight_binding.hpp"

#include "aerodt/solutions/aam/flight_simulation/flight_surroundings.hpp"

using namespace aerodt::solutions::aam::flight_simulation;

AERODT_PYTHON_BINDING(places) {
  py::class_<FlightSurroundings, std::shared_ptr<FlightSurroundings>>(
      module, "FlightSurroundings", "Optional local map data around a simulator field. No network lookups.")
      .def(py::init([](const py::object& site, FlightSurroundings::ElevationSource elevation_msl,
                       FlightSurroundings::RoofSource roof_agl) {
             return std::make_shared<FlightSurroundings>(SiteFrom(site), std::move(elevation_msl), std::move(roof_agl));
           }),
           py::arg("site"), py::kw_only(), py::arg("elevation_msl") = py::none(), py::arg("roof_agl") = py::none())
      .def_property_readonly("radius", &FlightSurroundings::RadiusM)
      .def("rise", &FlightSurroundings::Rise, py::arg("north"), py::arg("east"))
      .def("roof", &FlightSurroundings::Roof, py::arg("north"), py::arg("east"), py::arg("reach"));

  // The place in the register and the name of each landmark on a field.
  module.def("landmarks", [](const py::object& site) {
    std::vector<std::pair<std::size_t, std::string>> landmarks;
    for (const Landmark& landmark : LandmarksOf(SiteFrom(site))) {
      landmarks.emplace_back(landmark.building, landmark.shape->Name());
    }
    return landmarks;
  }, py::arg("site"));
}

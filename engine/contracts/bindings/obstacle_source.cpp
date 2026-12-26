#include "aerodt/engine/contracts/obstacle_source.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_obstacles.hpp"

using aerodt::engine::contracts::ObstacleSource;

// What Python can ask of every source of buildings, whichever class it is.
AERODT_PYTHON_BINDING(obstacle_source) {
  py::class_<ObstacleSource, std::shared_ptr<ObstacleSource>>(module, "ObstacleSource")
      .def("top_agl", &ObstacleSource::TopAgl, py::arg("latitude"), py::arg("longitude"), py::arg("radius_m"),
           "Highest roof within the radius in metres above the ground. None where the survey has a gap.")
      .def_property_readonly("require_coverage", &ObstacleSource::RequireCoverage)
      .def_property_readonly("is_python", &ObstacleSource::IsPython);
  module.def("obstacle_source", [](const py::object& obstacles) {
    return std::const_pointer_cast<ObstacleSource>(aerodt::communication::python::ObstaclesFrom(obstacles));
  }, py::arg("obstacles"), "The source behind what a calculation takes as its `obstacles`, or None.");
}

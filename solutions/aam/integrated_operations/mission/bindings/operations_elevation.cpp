#include "aerodt/solutions/aam/mission/operations_elevation.hpp"

#include <memory>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_terrain.hpp"

using aerodt::engine::contracts::TerrainSource;
using aerodt::solutions::aam::mission::OperationsElevation;

AERODT_PYTHON_BINDING(operations_elevation, "terrain_source") {
  py::class_<OperationsElevation, TerrainSource, std::shared_ptr<OperationsElevation>>(module, "OperationsElevation")
      .def(py::init([](const py::args& sources) {
        std::vector<OperationsElevation::Source> found;
        for (const auto source : sources) {
          found.push_back(aerodt::communication::python::TerrainFrom(py::reinterpret_borrow<py::object>(source)));
        }
        return std::make_shared<OperationsElevation>(std::move(found));
      }))
      .def("__call__", [](const OperationsElevation& elevation, double longitude, double latitude) {
        const auto [height, coverage] = elevation.Sample(longitude, latitude);
        return std::tuple(height, coverage);
      }, py::arg("longitude"), py::arg("latitude"));
}

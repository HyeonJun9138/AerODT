// The reading of a step as the flight laboratory's server knows it.

#include "aerodt/solutions/aam/aircraft_analysis/step_response.hpp"

#include <array>
#include <vector>

#include "aerodt/communication/python/binding.hpp"

using namespace aerodt::solutions::aam::aircraft_analysis;

AERODT_PYTHON_BINDING(step_response) {
  module.def("read", [](const std::vector<std::array<double, 3>>& curve) -> py::object {
    std::vector<SceneMeasure::PlotPoint> points;
    points.reserve(curve.size());
    for (const auto& [time_s, flown, target] : curve) points.push_back({time_s, flown, target});
    const auto answer = ReadStep(points);
    return answer ? py::cast(answer->ToRecord()) : py::none();
  }, py::arg("curve"), "The first step of a curve of (time, flown, target). None where nothing was commanded.");
}

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/models/terminal_plan.hpp"

namespace models = aerodt::models;
using aerodt::foundation::records::Json;

using Ring = std::vector<models::FloorPoint>;

AERODT_PYTHON_BINDING(terminal_plan) {
  module.attr("LANE_M") = py::make_tuple(models::kScreeningLaneM[0], models::kScreeningLaneM[1]);
  module.def("plan", [](const std::optional<Ring>& outline_m, const std::vector<Json>& cores,
                        const std::optional<double>& heading_deg) {
    std::vector<models::TerminalCore> stairs;
    stairs.reserve(cores.size());
    for (const Json& core : cores) stairs.push_back(models::TerminalCore::FromRecord(core));
    const auto plan = models::PlanTerminal(outline_m.value_or(Ring{}), stairs, heading_deg.value_or(0.0));
    return plan ? plan->ToRecord() : Json();
  }, py::arg("outline_m"), py::arg("cores"), py::arg("heading_deg"));

  // What the tests ask of a finished floor.
  module.def("rectangle", &models::FloorRectangleAt, py::arg("centre"), py::arg("along"), py::arg("size"));
  module.def("contains", [](Ring ring) {
    return py::cpp_function(
        [ring = std::move(ring)](const models::FloorPoint& point) { return models::RingContains(ring, point); });
  }, py::arg("ring"));
  module.def("overlap", [](const models::FloorRectangle& first, const models::FloorRectangle& second, double gap) {
    return models::FloorFootprint(first).Meets(models::FloorFootprint(second), gap);
  }, py::arg("first"), py::arg("second"), py::arg("gap") = 0.0);
}

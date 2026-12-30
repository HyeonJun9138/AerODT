#include <optional>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/simulation/terminal_flow.hpp"

namespace simulation = aerodt::engine::simulation;
namespace models = aerodt::models;
using aerodt::foundation::records::Json;
using simulation::TerminalFloor;

AERODT_PYTHON_BINDING(terminal_flow) {
  py::dict states;
  for (std::size_t i = 0; i < simulation::kWalkerStates.size(); ++i) states[simulation::kWalkerStates[i]] = i;
  module.attr("STATES") = states;
  module.attr("MAX_REPLICATIONS") = simulation::kMaxTerminalRuns;
  module.attr("GRID_M") = simulation::kTerminalGridM;
  module.attr("GRID_COARSE_M") = simulation::kTerminalCoarseGridM;

  py::class_<TerminalFloor>(module, "Floor", "The floor as a grid of walkable cells.")
      .def(py::init([](const Json& terminal) { return TerminalFloor(models::TerminalDesign::FromRecord(terminal)); }),
           py::arg("terminal"))
      .def_property_readonly("g", &TerminalFloor::GridM)
      .def_property_readonly("nx", &TerminalFloor::Columns)
      .def_property_readonly("ny", &TerminalFloor::Rows)
      .def_property_readonly("blocked",
                             [](const TerminalFloor& floor) {
                               const auto cells = floor.Blocked();
                               return py::bytes(reinterpret_cast<const char*>(cells.data()), cells.size());
                             })
      .def("col", &TerminalFloor::ColumnAt, py::arg("x"))
      .def("row", &TerminalFloor::RowAt, py::arg("y"))
      .def("path", &TerminalFloor::Path, py::arg("start"), py::arg("target"));

  module.def(
      "concourse",
      [](const Json& terminal, const std::vector<Json>& movements) {
        py::gil_scoped_release release;
        return simulation::ConcourseDay(terminal, movements);
      },
      py::arg("terminal"), py::arg("movements"));

  module.def(
      "simulate",
      [](const Json& terminal, const std::vector<Json>& flights, const Json& operations, int replications, std::int64_t seed,
         const std::optional<Json>& window) {
        Json report;
        {
          const py::gil_scoped_release release;
          std::vector<simulation::TerminalFlight> schedule;
          for (const Json& flight : flights) schedule.push_back(simulation::TerminalFlight::FromRecord(flight));
          simulation::TerminalRunPlan plan{replications, seed, std::nullopt};
          if (window) plan.window_s = {window->At(0).AsNumber(), window->At(1).AsNumber()};
          report = simulation::SimulateTerminal(models::TerminalDesign::FromRecord(terminal), schedule,
                                                simulation::TerminalOperations::FromRecord(operations), plan)
                       .ToRecord();
        }
        return report;
      },
      py::arg("terminal"), py::arg("flights"), py::arg("operations"), py::kw_only(), py::arg("replications") = 10,
      py::arg("seed") = 1, py::arg("window") = py::none());
}

// The pads a waiting flight could use, for Python.
#include "aerodt/engine/simulation/fato_assignment.hpp"

#include <memory>

#include "aerodt/communication/python/binding.hpp"
#include "replaceable_engine.hpp"

namespace simulation = aerodt::engine::simulation;

AERODT_PYTHON_BINDING(fato_assignment, "scenario_engine") {
  module.def(
      "options",
      [](simulation::ReplaceableEngine& engine, const simulation::FlightPtr& flight) {
        engine.CheckThread();
        return std::make_shared<const simulation::DepartureOptions>(simulation::DepartureOptionsOf(engine, flight));
      },
      py::arg("engine"), py::arg("flight").none(false));
}

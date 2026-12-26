// The review of an arrival's pad and stand, for Python.
#include "aerodt/engine/simulation/arrival_allocation.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "replaceable_engine.hpp"

namespace simulation = aerodt::engine::simulation;

AERODT_PYTHON_BINDING(arrival_allocation, "scenario_engine") {
  module.def(
      "review",
      [](simulation::ReplaceableEngine& engine, const simulation::AircraftPtr& aircraft, double now_s,
         const simulation::ObservationsPtr& observations) {
        engine.CheckThread();
        return simulation::ReviewArrival(engine, aircraft, now_s, observations);
      },
      py::arg("engine"), py::arg("aircraft").none(false), py::arg("now"), py::arg("ground_observations") = py::none());
}

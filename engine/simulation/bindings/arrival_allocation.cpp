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
  // Without the answers that a review keeps.
  module.def(
      "candidate_route",
      [](simulation::ReplaceableEngine& engine, const simulation::AircraftPtr& aircraft, const std::string& fato,
         const std::string& stand) -> py::object {
        engine.CheckThread();
        simulation::ArrivalReview::Routes known;
        const auto plan = simulation::ReroutedArrival(engine, *aircraft, fato, stand, known);
        if (!plan) return py::none();
        return py::make_tuple(plan->flight, plan->route);
      },
      py::arg("engine"), py::arg("aircraft").none(false), py::arg("fato"), py::arg("stand"));
}

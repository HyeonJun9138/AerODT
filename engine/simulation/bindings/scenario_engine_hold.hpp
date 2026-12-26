#pragma once

// The methods of scenario_engine_hold.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineHoldMethods(EngineClass& engine) {
  DefineMethod(engine, "_hold_phases", &ScenarioEngine::HoldPhases, py::arg("aircraft").none(false),
               py::arg("finished").none(false), py::arg("now"), py::arg("ground_observations") = py::none());
  DefineMethod(engine, "_holding_fix", &ScenarioEngine::HoldingFixAt, py::arg("vertiport_id"), py::arg("entry"),
               py::arg("radius_m") = py::none());
}

inline void DefineHoldFunctions(py::module_& module) {
  module.def("_arrival_ahead", &ArrivalAhead, py::arg("clearance").none(false), py::arg("clearances"), py::arg("vertiport"),
             py::arg("fato"));
}

}  // namespace aerodt::engine::simulation

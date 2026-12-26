#pragma once

// The methods of scenario_engine_report.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineReportMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineReplaceable(engine, methods, "states", &ScenarioEngine::States);
  DefineMethod(engine, "_passenger_flow", &ScenarioEngine::PassengerFlow, py::arg("aircraft").none(false), py::arg("now"));
  DefineReplaceable(engine, methods, "_state", &ScenarioEngine::State, py::arg("aircraft").none(false));
  engine.def_static("_gate_assignment", &ScenarioEngine::GateAssignment, py::arg("aircraft").none(false));
  DefineReplaceable(engine, methods, "summary", &ScenarioEngine::Summary);
  DefineMethod(engine, "track", &ScenarioEngine::Track, py::arg("aircraft_id"));
  DefineReplaceable(engine, methods, "flight_detail", &ScenarioEngine::FlightDetail, py::arg("flight_id"));
}

}  // namespace aerodt::engine::simulation

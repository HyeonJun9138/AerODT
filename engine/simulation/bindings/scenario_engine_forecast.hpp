#pragma once

// The methods of scenario_engine_forecast.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineForecastMethods(EngineClass& engine) {
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineReplaceable(engine, methods, "_refresh_predictions", &ScenarioEngine::RefreshPredictions, py::arg("now"));
  DefineMethod(engine, "_pilot_arrival_request_decision", &ScenarioEngine::PilotArrivalRequestDecision, Given("aircraft"));
  DefineReplaceable(engine, methods, "_ask_psu", &ScenarioEngine::AskPsu, Given("aircraft"), py::arg("now"));
  DefineReplaceable(engine, methods, "_review_arrival_allocation", &ScenarioEngine::ReviewArrivalAllocation,
                    Given("aircraft"), py::arg("now"), py::arg("ground_observations") = py::none());
}

}  // namespace aerodt::engine::simulation

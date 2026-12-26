#pragma once

// The methods of scenario_engine_queue.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineQueueMethods(EngineClass& engine) {
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineReplaceable(engine, methods, "_queue_instruction", &ScenarioEngine::QueueInstruction, Given("aircraft"),
                    py::arg("waiting"), py::arg("now"), py::arg("step"), py::kw_only(), py::arg("hold_reason") = "",
                    py::arg("pause_return") = false);
  DefineMethod(engine, "_separation_observations", &ScenarioEngine::SeparationObservations, Given("aircraft"));
  DefineMethod(engine, "_holding_above_final", &ScenarioEngine::HoldingAboveFinal, Given("aircraft"));
  DefineMethod(engine, "_separation_fix", &ScenarioEngine::SeparationFix, Given("aircraft"));
}

}  // namespace aerodt::engine::simulation

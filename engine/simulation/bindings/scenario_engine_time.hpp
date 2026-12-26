#pragma once

// The methods of scenario_engine_time.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineTimeMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineMethod(engine, "_under_active_final", &ScenarioEngine::UnderActiveFinal, Given("aircraft"), py::arg("pad"));
  DefineReplaceable(engine, methods, "_at_final_gate", &ScenarioEngine::AtFinalGate, Given("aircraft"));
  DefineMethod(engine, "_unimpeded_remaining", &ScenarioEngine::UnimpededRemaining, Given("aircraft"));
  DefineReplaceable(engine, methods, "_remaining_native", &ScenarioEngine::Remaining, Given("aircraft"), py::kw_only(),
                    py::arg("include_queue") = true);
  DefineReplaceable(engine, methods, "_compute_remaining_native", &ScenarioEngine::ComputeRemaining, Given("aircraft"),
                    py::arg("include_queue") = true);
  DefineReplaceable(engine, methods, "_route_leg_eta", &ScenarioEngine::RouteLegEta, py::arg("a"), py::arg("b"),
                    Given("phase"));
  DefineMethod(engine, "_phase_leg_etas", &ScenarioEngine::PhaseLegEtas, Given("phase"));
  // {} begins a step and None ends it.
  engine.def_property(
      "_remaining_step_cache",
      [](const ReplaceableEngine& self) -> py::object {
        self.CheckThread();
        return self.remaining_times ? py::object(py::dict()) : py::none();
      },
      [](ReplaceableEngine& self, const py::object& given) {
        self.CheckThread();
        self.remaining_times.reset();
        if (!given.is_none()) self.remaining_times.emplace();
      });
  DefineMethod(engine, "_manual_route_projection", &ScenarioEngine::ManualRouteProjection, Given("aircraft"));
  DefineMethod(engine, "_manual_remaining_route_eta", &ScenarioEngine::ManualRemainingRouteEta, Given("aircraft"));
}

}  // namespace aerodt::engine::simulation

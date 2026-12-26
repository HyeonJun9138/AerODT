#pragma once

// The methods of scenario_engine_tick.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineTickMethods(EngineClass& engine) {
  using communication::python::DefineReplaceable;
  using communication::python::detail::RememberReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  // `enough` is the session's, and C++.
  RememberReplaceable(engine, "advance_playback");
  engine.def("advance_playback", [](ReplaceableEngine& self, double to_s) {
    const ReplaceableEngine::Asked asked(self, ReplaceableEngine::kAdvancePlayback);
    return self.AdvancePlayback(to_s, {});
  }, py::arg("to_s"));
  engine.def("advance", [](const py::object& self, double to_s) {  // the engine itself, so that calls can be chained
    auto& flying = self.cast<ReplaceableEngine&>();
    const ReplaceableEngine::Flying run(flying);
    flying.Advance(to_s);
    return self;
  }, py::arg("to_s"));
  // What a step asks in Python as the engine stands now. Nothing: it flies without Python's lock.
  engine.def("_python_parts", [](ReplaceableEngine& self) {
    self.CheckThread();
    self.LookAtSeats();
    return self.PythonParts();
  });
  DefineReplaceable(engine, methods, "_step", &ScenarioEngine::Step, py::arg("now"), py::arg("step"));
  DefineReplaceable(engine, methods, "_step_observations", &ScenarioEngine::StepObservations, py::arg("now"), py::arg("step"));
}

}  // namespace aerodt::engine::simulation

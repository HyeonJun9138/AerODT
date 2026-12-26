#pragma once

// The methods of scenario_engine_flight.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineFlightMethods(EngineClass& engine) {
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineReplaceable(engine, methods, "_fly", &ScenarioEngine::Fly, py::arg("aircraft").none(false), py::arg("now"),
                    py::arg("step"), py::arg("ground_observations") = py::none());
  DefineMethod(engine, "_fly_native", &ScenarioEngine::FlyNative, py::arg("aircraft").none(false), py::arg("now"),
               py::arg("step"), py::arg("ground_observations") = py::none());
  DefineReplaceable(engine, methods, "_observe_native", &ScenarioEngine::ObserveNative, py::arg("aircraft").none(false),
                    py::arg("route").none(false), py::arg("target"), py::arg("sample"), py::arg("now"));
  DefineReplaceable(engine, methods, "_native_failed", &ScenarioEngine::NativeFailed, py::arg("aircraft").none(false), py::arg("now"),
                    py::arg("problem"));
  DefineReplaceable(engine, methods, "_arrive", &ScenarioEngine::Arrive, py::arg("aircraft").none(false), py::arg("now"));
}

}  // namespace aerodt::engine::simulation

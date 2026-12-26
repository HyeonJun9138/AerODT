#pragma once

// The methods of scenario_engine_entry.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineEntryMethods(EngineClass& engine) {
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineReplaceable(engine, methods, "_preview_arrival_entry", &ScenarioEngine::PreviewArrivalEntry, Given("aircraft"),
                    Given("flight"), Given("route"), py::arg("now"), py::kw_only(), py::arg("cached_only") = false,
                    py::arg("mature_booking") = py::none());
  DefineReplaceable(engine, methods, "_meter_arrival_entry", &ScenarioEngine::MeterArrivalEntry, Given("aircraft"),
                    Given("flight"), Given("route"), py::arg("now"));
}

}  // namespace aerodt::engine::simulation

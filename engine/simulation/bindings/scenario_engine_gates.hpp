#pragma once

// The methods of scenario_engine_gates.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineGatesMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineMethod(engine, "_arrival_candidate", &ScenarioEngine::ArrivalCandidate, Given("aircraft"), py::arg("stand"));
  DefineMethod(engine, "_taxi_clear_time", &ScenarioEngine::TaxiClearTime, py::arg("aircraft_id"), Given("geometry"),
               py::arg("radius"), py::arg("now"));
  DefineMethod(engine, "_taxi_clears_before", &ScenarioEngine::TaxiClearsBefore, py::arg("aircraft_id"), Given("geometry"),
               py::arg("radius"), py::arg("now"), py::arg("deadline"));
  DefineReplaceable(engine, methods, "_arrival_entry_route", &ScenarioEngine::ArrivalEntryRoute, Given("aircraft"),
                    py::arg("remaining"));
  DefineMethod(engine, "_arrival_staging_clear", &ScenarioEngine::ArrivalStagingClear, Given("aircraft"),
               Given("departure"), Given("observations"));
  DefineMethod(engine, "_forecast_arrival_gate", &ScenarioEngine::ForecastArrivalGate, Given("aircraft"), py::arg("now"),
               py::arg("observations"), py::arg("clear_by_s"), py::arg("native_final"));
  DefineReplaceable(engine, methods, "_gate_path_blockers", &ScenarioEngine::GatePathBlockers, Given("aircraft"),
                    Given("phase"), py::arg("observations") = py::none(), py::kw_only(), py::arg("now") = py::none(),
                    py::arg("clear_by_s") = py::none(), py::arg("geometry") = py::none());
  DefineReplaceable(engine, methods, "_assign_landed_gates", &ScenarioEngine::AssignLandedGates, py::arg("now"),
                    py::arg("observations") = py::none());
  DefineReplaceable(engine, methods, "_ensure_arrival_gate", &ScenarioEngine::EnsureArrivalGate, Given("aircraft"),
                    py::arg("now"), py::arg("observations") = py::none(), py::kw_only(), py::arg("clear_by_s") = py::none(),
                    py::arg("clear_by") = py::none());
  engine.def("_retarget_arrival_gate", [](ReplaceableEngine& self, const AircraftPtr& aircraft, const std::string& stand,
                                          std::optional<std::string> expected_departure,
                                          std::shared_ptr<const models::TaxiRoute> ground_route, bool post_touchdown,
                                          std::optional<std::string> reason) {
    self.CheckThread();
    return self.RetargetArrivalGate(aircraft, stand, {std::move(expected_departure), std::move(ground_route), post_touchdown,
                                                      std::move(reason)});
  }, Given("aircraft"), py::arg("stand"), py::kw_only(), py::arg("expected_departure") = py::none(),
     py::arg("ground_route") = py::none(), py::arg("post_touchdown") = false, py::arg("reason") = py::none());
}

}  // namespace aerodt::engine::simulation

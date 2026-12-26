#pragma once

// The methods of scenario_engine_pads.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefinePadsMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  using communication::python::detail::RememberReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineMethod(engine, "_active_pad_items", &ScenarioEngine::ActivePadItems);
  DefineReplaceable(engine, methods, "_active_pad_owner", &ScenarioEngine::ActivePadOwner, py::arg("pad"));
  DefineMethod(engine, "_observe_pad_occupied", &ScenarioEngine::ObservePadOccupied, py::arg("pad"), py::arg("flight_id"),
               py::arg("now_s"));
  DefineReplaceable(engine, methods, "_commit_final_arrival", &ScenarioEngine::CommitFinalArrival,
                    py::arg("aircraft").none(false), py::arg("pad"), py::arg("now"));
  DefineMethod(engine, "_release_pad_observation", &ScenarioEngine::ReleasePadObservation, py::arg("pad"),
               py::arg("flight_id") = py::none(), py::arg("now_s") = py::none());
  DefineReplaceable(engine, methods, "_release_pads_by_owner", &ScenarioEngine::ReleasePadsByOwner, py::arg("flight_id"),
                    py::arg("now_s"));
  DefineReplaceable(engine, methods, "_departure_ground_proposals", &ScenarioEngine::DepartureGroundProposals,
                    py::arg("flight").none(false));
  DefineReplaceable(engine, methods, "_arrival_ground_proposals", &ScenarioEngine::ArrivalGroundProposals,
                    py::arg("aircraft").none(false), py::arg("stand"), py::arg("observations") = py::none());
  RememberReplaceable(engine, "_pending_departure_ids");
  engine.def("_pending_departure_ids", [](ReplaceableEngine& self, const std::string& vertiport, double now_s) {
    const ReplaceableEngine::Asked asked(self, ReplaceableEngine::kPendingDepartureIds);
    return py::tuple(py::cast(self.PendingDepartureIds(vertiport, now_s)));
  }, py::arg("vertiport_id"), py::arg("now_s"));
  DefineReplaceable(engine, methods, "_arrival_departure_capacity", &ScenarioEngine::ArrivalDepartureCapacity,
                    py::arg("vertiport_id"), py::arg("fato_id"), py::arg("flight_id"), py::arg("now_s"));
}

}  // namespace aerodt::engine::simulation

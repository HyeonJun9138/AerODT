#pragma once

// The methods of scenario_engine_bays.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineBaysMethods(EngineClass& engine) {
  using communication::python::DefineMethod;
  using communication::python::DefineReplaceable;
  const auto methods = &ReplaceableEngine::methods;
  DefineReplaceable(engine, methods, "_build_waiting_route", &ScenarioEngine::BuildWaitingRoute, Given("aircraft"),
                    Given("flight"), Given("route"), py::arg("now"));
  DefineMethod(engine, "_commit_waiting_route",
               &ScenarioEngine::CommitWaitingRoute, Given("reservation"), Given("flight"), Given("route"), py::arg("now"));
  DefineMethod(engine, "_prepare_waiting_route", &ScenarioEngine::PrepareWaitingRoute, Given("aircraft"), py::arg("now"));
  DefineMethod(engine, "reserve_manual_bay", &ScenarioEngine::ReserveManualBay, Given("aircraft"), py::arg("now"));
  DefineReplaceable(engine, methods, "_near_queue_entry", &ScenarioEngine::NearQueueEntry, Given("aircraft"));
  DefineReplaceable(engine, methods, "_queue_observations", &ScenarioEngine::QueueObservations);
  DefineReplaceable(engine, methods, "_queue_transfer_clear", &ScenarioEngine::QueueTransferClear, Given("aircraft"),
                    py::arg("target"), py::arg("origin") = py::none());
  DefineReplaceable(engine, methods, "_queue_return_clear", &ScenarioEngine::QueueReturnClear, Given("aircraft"));
  DefineMethod(engine, "_planned_bay_passed", &ScenarioEngine::PlannedBayPassed, Given("aircraft"), Given("reservation"));
  DefineMethod(engine, "_arrival_authority_route", &ScenarioEngine::ArrivalAuthorityRoute, Given("route"));
  DefineReplaceable(engine, methods, "_queue_anchor", &ScenarioEngine::QueueAnchor, Given("aircraft"),
                    py::arg("route") = py::none());
  DefineReplaceable(engine, methods, "_arrival_queue_rank", &ScenarioEngine::ArrivalQueueRank, Given("aircraft"));
  DefineMethod(engine, "_holding_leg_index", &ScenarioEngine::HoldingLegIndex, Given("route"));
  DefineMethod(engine, "_planned_holding_rank",
               &ScenarioEngine::PlannedHoldingRank, Given("aircraft"), Given("flight"), Given("route"));
  DefineMethod(engine, "_holding_floor", &ScenarioEngine::HoldingFloorAt, py::arg("latitude"), py::arg("longitude"),
               py::arg("radius"), py::arg("open_ground_margin_m") = 5.0);
  DefineReplaceable(engine, methods, "_holding_leg_clear", &ScenarioEngine::HoldingLegClear, py::arg("start"), py::arg("target"));
  DefineMethod(engine, "_holding_endpoint", &ScenarioEngine::HoldingEndpoint, py::arg("node"), py::arg("fallback"));
  DefineReplaceable(engine, methods, "_holding_places", &ScenarioEngine::HoldingPlaces, py::arg("anchor"), py::arg("rank"),
                    py::arg("horizontal_m"));
  DefineReplaceable(engine, methods, "_queue_candidates", &ScenarioEngine::QueueCandidates, Given("aircraft"), py::kw_only(),
                    py::arg("flight") = py::none(), py::arg("route") = py::none(), py::keep_alive<0, 1>());
  DefineMethod(engine, "_terminal_wait_reason", &ScenarioEngine::TerminalWaitReason, py::arg("blockers"));
}

inline void DefineBaysFunctions(py::module_& module) {
  module.def("_offset", [](const std::array<double, 2>& point, double bearing_deg, double distance_m) {
    const Geodetic place = Offset({point[0], point[1], 0.0}, bearing_deg, distance_m);
    return std::pair(place.latitude_deg, place.longitude_deg);
  }, py::arg("point"), py::arg("bearing_deg"), py::arg("distance_m"));
  module.def("_holding_corridor_blocked",
             [](const Geodetic& point, const Geodetic& first, const Geodetic& second, double horizontal_m, double vertical_m,
                double width_m) { return HoldingCorridorBlocked(point, first, second, {horizontal_m, vertical_m}, width_m); },
             py::arg("point"), py::arg("first"), py::arg("second"), py::arg("horizontal"), py::arg("vertical"),
             py::arg("width"));
  // An edge: latitude and longitude of both ends, and the width.
  module.def("_surveyed_corridor_blocked",
             [](const std::array<double, 2>& point, const std::vector<std::array<double, 5>>& edges, double horizontal_m) {
               std::vector<CorridorEdge> corridors;
               corridors.reserve(edges.size());
               for (const auto& edge : edges) corridors.push_back({{edge[0], edge[1], 0.}, {edge[2], edge[3], 0.}, edge[4]});
               return SurveyedCorridorBlocked({point[0], point[1], 0.}, corridors, horizontal_m);
             },
             py::arg("point"), py::arg("edges"), py::arg("horizontal"));
}

}  // namespace aerodt::engine::simulation

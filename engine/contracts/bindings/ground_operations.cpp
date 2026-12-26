#include "aerodt/engine/contracts/ground_operations.hpp"

#include <algorithm>
#include <memory>
#include <string>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/ground_records.hpp"

namespace contracts = aerodt::engine::contracts;

namespace {

using namespace aerodt::communication::python;

// Each of these fills the C++ record from the values Python gave, in the order in which the record is checked: of two mistakes
// the first one is reported.

void Settle(GroundObservationObject& made) {
  auto& observation = made.record;
  auto& [aircraft_id, vertiport_id, point_m, radius_m, sweep_m, sweep_start_m, sweep_end_m] = made.values;
  observation.aircraft_id = TakeIdentifier(aircraft_id);
  observation.vertiport_id = TakeIdentifier(vertiport_id);
  if (observation.aircraft_id.empty() || observation.vertiport_id.empty()) observation.Validate();
  observation.point_m = TakePoint(point_m);
  observation.radius_m = TakeNumber(radius_m);
  observation.Validate();
  if (!Truthy(sweep_m)) return;
  observation.sweep = TakeRoute(sweep_m);
  observation.sweep_start_m = TakeNumber(sweep_start_m);
  observation.sweep_end_m = TakeNumber(sweep_end_m);
  observation.Validate();
}

void Settle(GroundRequestObject& made) {
  auto& request = made.record;
  auto& [aircraft_id, flight_id, vertiport_id, route_id, path_m, distance_m, speed_mps, max_speed_mps, radius_m, requested_s,
         arrival] = made.values;
  request.aircraft_id = TakeIdentifier(aircraft_id);
  request.flight_id = TakeIdentifier(flight_id);
  request.vertiport_id = TakeIdentifier(vertiport_id);
  request.route_id = TakeIdentifier(route_id);
  if (request.aircraft_id.empty() || request.flight_id.empty() || request.vertiport_id.empty() || request.route_id.empty()) {
    request.Validate();
  }
  request.route = TakeRoute(path_m);
  request.distance_m = TakeNumber(distance_m);
  request.speed_mps = TakeNumber(speed_mps);
  request.max_speed_mps = TakeNumber(max_speed_mps);
  request.radius_m = TakeNumber(radius_m);
  request.requested_s = TakeNumber(requested_s);
  request.arrival = Truthy(arrival);
  request.Validate();
}

void Settle(GroundRouteProposalObject& made) {
  auto proposal = std::make_shared<contracts::GroundRouteProposal>();
  auto& [vertiport_id, route_id, start_id, goal_id, node_ids, path_m, distance_m, rank, clear_distance_m, blocked_by] = made.values;
  proposal->vertiport_id = TakeIdentifier(vertiport_id);
  proposal->route_id = TakeIdentifier(route_id);
  proposal->start_id = TakeIdentifier(start_id);
  proposal->goal_id = TakeIdentifier(goal_id);
  if (proposal->vertiport_id.empty() || proposal->route_id.empty() || proposal->start_id.empty() || proposal->goal_id.empty()) {
    proposal->Validate();
  }
  py::list nodes;
  for (const py::handle node : py::iter(node_ids)) {
    nodes.append(py::str(node));
    proposal->node_ids.push_back(nodes[nodes.size() - 1].cast<std::string>());
  }
  if (nodes.size() < 2 || proposal->node_ids.front() != proposal->start_id || proposal->node_ids.back() != proposal->goal_id) {
    proposal->Validate();
  }
  proposal->path_m = TakePath(path_m);
  proposal->distance_m = TakeNumber(distance_m);
  proposal->clear_distance_m = TakeNumber(clear_distance_m);
  proposal->rank = 1;
  proposal->Validate();
  const py::int_ whole = PyBool_Check(rank.ptr()) ? py::int_(0) : py::int_(rank);
  proposal->rank = whole.cast<int>();
  proposal->Validate();
  auto& blockers = proposal->blocked_by;
  for (const py::handle blocker : py::iter(blocked_by)) blockers.push_back(py::str(blocker).cast<std::string>());
  std::sort(blockers.begin(), blockers.end());
  blockers.erase(std::unique(blockers.begin(), blockers.end()), blockers.end());
  node_ids = py::tuple(nodes);
  rank = whole;
  blocked_by = py::tuple(py::cast(blockers));
  made.record = std::move(proposal);
}

// Taken as it is: only a ground control says it.
void Settle(MovementAuthorityObject& made) {
  auto& authority = made.record;
  const auto& [stop_distance_m, speed_limit_mps, reason, blocked_by, route_id] = made.values;
  authority.stop_distance_m = TakeNumber(stop_distance_m);
  authority.speed_limit_mps = TakeNumber(speed_limit_mps);
  authority.reason = TakeIdentifier(reason);
  for (const py::handle blocker : py::iter(blocked_by)) authority.blocked_by.push_back(py::str(blocker).cast<std::string>());
  authority.route_id = TakeIdentifier(route_id);
}

}  // namespace

AERODT_PYTHON_BINDING(ground_operations, "ground_routes") {
  constexpr const char* kPythonModule = "engine.contracts.ground_operations";
  const py::float_ zero(0.0);
  const py::tuple nobody;
  const py::str nothing("");

  DefineFrozen<GroundObservationObject>(module, "GroundObservation", kPythonModule,
                                        "Somebody on a deck or low above it, as seen in this tick.",
                                        {{"aircraft_id"},
                                         {"vertiport_id"},
                                         {"point_m"},
                                         {"radius_m", py::float_(7.0)},
                                         {"sweep_m", nobody},
                                         {"sweep_start_m", zero},
                                         {"sweep_end_m", zero}},
                                        &Settle);
  DefineFrozen<GroundRouteProposalObject>(module, "GroundRouteProposal", kPythonModule,
                                          "One taxi alternative a vertiport offers for the PSU to compare, with what blocks it now.",
                                          {{"vertiport_id"},
                                           {"route_id"},
                                           {"start_id"},
                                           {"goal_id"},
                                           {"node_ids"},
                                           {"path_m"},
                                           {"distance_m"},
                                           {"rank"},
                                           {"clear_distance_m"},
                                           {"blocked_by", nobody}},
                                          &Settle)
      .def_property_readonly("clear", [](const GroundRouteProposalObject& self) { return self.record->Clear(); });
  DefineFrozen<GroundRequestObject>(module, "GroundRequest", kPythonModule,
                                    "An aircraft on its taxi route that asks how far it may go.",
                                    {{"aircraft_id"},
                                     {"flight_id"},
                                     {"vertiport_id"},
                                     {"route_id"},
                                     {"path_m"},
                                     {"distance_m"},
                                     {"speed_mps"},
                                     {"max_speed_mps"},
                                     {"radius_m"},
                                     {"requested_s"},
                                     {"arrival", py::bool_(false)}},
                                    &Settle);
  DefineFrozen<MovementAuthorityObject>(module, "MovementAuthority", kPythonModule,
                                        "How far an aircraft may roll until the next answer.",
                                        {{"stop_distance_m"},
                                         {"speed_limit_mps"},
                                         {"reason", nothing},
                                         {"blocked_by", nobody},
                                         {"route_id", nothing}},
                                        &Settle);
}

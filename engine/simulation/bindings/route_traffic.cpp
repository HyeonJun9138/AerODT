#include "aerodt/engine/simulation/route_traffic.hpp"

#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/text_values.hpp"
#include "route_ports.hpp"

namespace models = aerodt::models;
namespace simulation = aerodt::engine::simulation;
using aerodt::communication::python::AnyText;
using aerodt::foundation::records::Json;
using simulation::StudyTraffic;

namespace {

[[nodiscard]] Json Analyze(const Json& network, const Json& traffic) {
  const py::gil_scoped_release unlocked;
  auto study = models::StudyNetwork::Validated(network);
  return simulation::AnalyzeStudy(std::move(study), StudyTraffic::Validated(traffic)).ToRecord();
}

[[nodiscard]] Json Validate(const Json& raw, const py::object& network) {
  if (network.is_none()) return StudyTraffic::Validated(raw).ToRecord();
  const auto ports = simulation::bindings::FleetPortsFrom(network);
  return StudyTraffic::Validated(raw, &ports).ToRecord();
}

// Of `reachable` only the order of the names counts: {origin: {destination: anything}}.
[[nodiscard]] Json Demand(const py::object& network, const Json& traffic, const py::dict& reachable) {
  const StudyTraffic profile = StudyTraffic::FromRecord(traffic);
  const bool scheduled = profile.demand_mode == simulation::DemandMode::kSchedule;
  std::vector<std::string> known;
  if (scheduled)
    for (const py::handle port : network["vertiports"]) known.push_back(AnyText(port["id"]));
  simulation::ReachableVertiports ports;
  for (const auto& [origin, destinations] : reachable) {
    std::vector<std::string> names;
    for (const py::handle destination : destinations) names.push_back(AnyText(destination));
    ports.Set(AnyText(origin), std::move(names));
  }
  Json::List records;
  for (const simulation::StudyRequest& request : simulation::StudyRequests(profile, ports, known)) {
    Json::Record record;
    if (!scheduled) record.Append("id", request.id);
    record.Append("origin", request.origin);
    record.Append("destination", request.destination);
    record.Append("requested_s", request.requested_s);
    record.Append("requested_passengers", request.passengers);
    if (scheduled) record.Append("id", request.id);  // named after they were put in order
    records.emplace_back(std::move(record));
  }
  return records;
}

}  // namespace

AERODT_PYTHON_BINDING(route_traffic) {
  aerodt::communication::python::TranslateRefusals();
  module.attr("SCHEMA_VERSION") = simulation::kStudyTrafficSchemaVersion;
  module.attr("MAX_FLIGHTS") = simulation::kMaxStudyFlights;
  module.attr("REPLAY_FLIGHTS") = simulation::kReplayFlights;
  py::dict managements, defaults;
  for (const simulation::ArrivalManagement management : simulation::kArrivalManagements)
    managements[py::cast(NameOf(management))] = LabelOf(management);
  module.attr("ARRIVAL_MANAGEMENT") = managements;
  const Json standard = StudyTraffic().ToRecord();
  for (const char* const field :
       {"daily_flights", "start_minutes", "end_minutes", "weights", "seed", "cruise_mps", "terminal_mps", "takeoff_s",
        "landing_s", "departure_separation_s", "arrival_separation_s", "link_separation_m", "turnaround_s",
        "arrival_management", "max_hold_s", "seats", "load_factor", "on_time_s"})
    defaults[field] = standard.At(field);
  module.attr("DEFAULT_TRAFFIC") = defaults;

  module.def("describe", &simulation::StudyTrafficOptions);
  module.def("validate_traffic", &Validate, py::arg("raw") = py::none(), py::arg("network") = py::none());
  module.def("demand", &Demand, py::arg("network"), py::arg("traffic"), py::arg("reachable"));
  module.def("analyze", &Analyze, py::arg("network"), py::arg("traffic") = py::none());
}

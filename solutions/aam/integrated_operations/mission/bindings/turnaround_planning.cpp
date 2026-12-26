#include "aerodt/solutions/aam/mission/turnaround_planning.hpp"

#include <map>
#include <optional>
#include <string>

#include "aerodt/communication/python/fleet_values.hpp"
#include "aerodt/communication/python/python_ground.hpp"
#include "aerodt/communication/python/python_obstacles.hpp"
#include "aerodt/communication/python/route_network_face.hpp"
#include "aerodt/models/boarding_records.hpp"
#include "timetable_values.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace models = aerodt::models;
namespace python = aerodt::solutions::aam::mission::python;
using mission::GroundVisits;
using mission::PlanningSurvey;
using mission::TimedAircraft;

namespace {

[[nodiscard]] TimedAircraft AircraftFrom(const py::dict& air_taxi, const py::dict& choice, const py::dict& door) {
  return {.air_taxi = models::PlannedAircraft::FromRecord(python::ToJson(air_taxi)),
          .choice = {.asset_id = python::AnyText(choice["asset_id"]),
                     .name = python::AnyText(choice["name"]),
                     .flight_model_label = python::AnyText(choice["flight_model_label"]),
                     .flight_model = python::ToJson(choice["flight_model"])},
          .door = models::boarding_records::DoorOf(python::PythonRecord(door))};
}

[[nodiscard]] std::unique_ptr<PlanningSurvey> SurveyFrom(const py::iterable& records, const py::object& elevation,
                                                         const py::object& obstacles, const py::dict& pilot,
                                                         const py::dict& profile, std::shared_ptr<TimedAircraft> aircraft) {
  PlanningSurvey::Sources sources{.ports = python::PortsFrom(records),
                                  .terrain = python::ElevationFrom(elevation),
                                  .terrain_window = python::WindowFrom(py::getattr(elevation, "terrain_window", py::none())),
                                  .obstacles = python::ObstaclesFrom(obstacles),
                                  .profile = python::ProfileFrom(profile),
                                  .aircraft = std::move(aircraft)};
  if (pilot.contains("landing_rate_mps")) sources.landing_rate_mps = python::Real(pilot["landing_rate_mps"]);
  if (pilot.contains("turn_capture_m")) sources.turn_capture_m = python::Real(pilot["turn_capture_m"]);
  return std::make_unique<PlanningSurvey>(std::move(sources));
}

// The caller's own leg: its vertical parts as long as the roofs ask for.
void Protect(PlanningSurvey& survey, py::dict leg, const py::object& network, const std::vector<std::string>& route,
             const std::string& origin, const std::string& destination, double layer_m) {
  const auto least = survey.ClearApproved(origin, destination, *python::NetworkOf(network), route, layer_m);
  const auto raise = [&](const char* name, const std::optional<std::int64_t>& seconds) {
    if (!seconds) return;
    if (!leg.contains(name)) throw py::key_error(name);
    if (static_cast<double>(*seconds) > python::Real(leg[name])) leg[name] = *seconds;
  };
  raise("takeoff_s", least.takeoff_s);
  raise("landing_s", least.landing_s);
  leg["surveyed"] = true;
}

using NameIf = std::optional<std::string>;

}  // namespace

AERODT_PYTHON_BINDING(turnaround_planning, "network_slots", "aam_fleet", "terrain_source", "obstacle_source") {
  py::class_<TimedAircraft, std::shared_ptr<TimedAircraft>>(module, "TimedAircraft", "The aircraft that routes are timed for.")
      .def(py::init(&AircraftFrom), py::arg("air_taxi"), py::arg("choice"), py::arg("door"));
  py::class_<PlanningSurvey, std::shared_ptr<PlanningSurvey>>(module, "PlanningSurvey")
      .def(py::init(&SurveyFrom), py::arg("records"), py::arg("elevation"), py::arg("obstacles"), py::arg("pilot"),
           py::arg("profile"), py::arg("aircraft"))
      .def("blocked_pads", [](PlanningSurvey& survey, const py::object& network) {
        py::dict problems;
        for (const auto& [pad, problem] : survey.BlockedPads(*python::NetworkOf(network))) problems[py::str(pad)] = problem;
        return problems;
      }, py::arg("network"), "Why nobody can go up or come down over a pad, by its id.")
      .def("protect", &Protect, py::arg("leg"), py::arg("network"), py::arg("route"), py::arg("origin"), py::arg("destination"),
           py::kw_only(), py::arg("layer_m") = 0.0);
  py::class_<GroundVisits, models::GroundVisitSource, std::shared_ptr<GroundVisits>>(module, "GroundVisits")
      .def(py::init([](const py::dict& layouts, const py::object& catalog) {
             return std::make_shared<GroundVisits>(python::PortsFromLayouts(layouts), python::CatalogFrom(catalog));
           }),
           py::arg("layouts"), py::arg("catalog"))
      .def(
          "fits",
          [](GroundVisits& visits, const std::string& port, const NameIf& asset_id, const NameIf& stand, const NameIf& fato) {
            return visits.Fits(port, asset_id.value_or(""), stand.value_or(""), fato.value_or(""));
          },
          py::arg("port"), py::arg("asset_id"), py::arg("stand") = py::none(), py::arg("fato") = py::none())
      .def(
          "skid",
          [](GroundVisits& visits, std::int64_t seats, const std::string& identifier, const NameIf& asset_id) {
            return visits.OnCarrier(seats, identifier, asset_id.value_or(""));
          },
          py::arg("seats"), py::arg("identifier"), py::arg("asset_id") = py::none())
      .def("speed", &GroundVisits::TaxiSpeed, py::arg("speed"), py::arg("skid"))
      .def("walk", &GroundVisits::WalkSeconds, py::arg("port"), py::arg("gate"), py::arg("seats"), py::arg("inbound"))
      .def(
          "access",
          [](GroundVisits& visits, const std::string& port, const std::vector<std::string>& nodes,
             bool inbound) -> py::object {
            const auto access = visits.Access(port, nodes, inbound);
            if (!access) return py::none();
            return py::make_tuple(access->approach_s, access->returning_s, py::tuple(py::cast(access->carriers)));
          },
          py::arg("port"), py::arg("nodes"), py::arg("inbound"))
      .def(
          "service",
          [](GroundVisits& visits, const std::string& port, const std::vector<std::string>& nodes, std::int64_t seats,
             bool skid, bool inbound) -> py::object {
            const auto service = visits.Service(port, nodes, seats, skid, inbound);
            if (!service) return py::none();
            return py::make_tuple(service->walk_s, service->approach_s, service->returning_s,
                                  py::tuple(py::cast(service->carriers)));
          },
          py::arg("port"), py::arg("nodes"), py::arg("seats"), py::arg("skid"), py::arg("inbound"),
          "(walk, approach, return, carriers), or None when no carrier gets there.");
}

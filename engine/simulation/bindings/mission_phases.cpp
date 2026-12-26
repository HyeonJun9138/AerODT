// Phase and Route as the Python around the engine and its tests know them: the same attributes, `detail` like a dict, `points`
// and `phases` like lists.
#include "aerodt/engine/simulation/mission_phases.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/engine_casters.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/route_casters.hpp"
#include "aerodt/communication/python/taxi_profile_face.hpp"

namespace simulation = aerodt::engine::simulation;
using aerodt::foundation::geodesy::Geodetic;
using simulation::Phase;
using simulation::PhaseDetail;
using simulation::Route;

namespace {

using namespace aerodt::communication::python;

// Latitude and longitude only: the centreline of a taxi route has no heights.
py::tuple FlatFace(const std::vector<Geodetic>& places) {
  py::tuple all(places.size());
  for (std::size_t at = 0; at < places.size(); ++at) all[at] = py::make_tuple(places[at].latitude_deg, places[at].longitude_deg);
  return all;
}
std::vector<Geodetic> FlatFrom(const py::object& given) {
  std::vector<Geodetic> places;
  for (auto item : given) {
    const auto place = py::reinterpret_borrow<py::object>(item);
    places.push_back({place[py::int_(0)].cast<double>(), place[py::int_(1)].cast<double>()});
  }
  return places;
}

PhaseDetail DetailFrom(const py::object& given) {
  if (given.is_none()) return {};
  if (py::isinstance<PhaseDetail>(given)) return given.cast<const PhaseDetail&>();
  return py::type::of<PhaseDetail>()(given).cast<const PhaseDetail&>();
}

std::shared_ptr<const simulation::RouteEnd> EndFrom(const py::object& given) {
  if (given.is_none()) return nullptr;
  if (py::isinstance<simulation::RouteEnd>(given)) return given.cast<std::shared_ptr<simulation::RouteEnd>>();
  return py::type::of<simulation::RouteEnd>()(given).cast<std::shared_ptr<simulation::RouteEnd>>();
}
auto ReadEnd(std::shared_ptr<const simulation::RouteEnd> Route::* member) {
  return [member](const Route& route) { return std::const_pointer_cast<simulation::RouteEnd>(route.*member); };
}

py::tuple PoseTuple(const simulation::PhasePose& pose) {
  return py::make_tuple(pose.place.latitude_deg, pose.place.longitude_deg, pose.place.altitude_m, pose.heading_deg);
}

simulation::PhaseList PhasesFrom(const py::object& given) {
  simulation::PhaseList phases;
  for (auto item : given) phases.push_back(item.cast<std::shared_ptr<Phase>>());
  return phases;
}

}  // namespace

AERODT_PYTHON_BINDING(mission_phases) {

  BindList<Geodetic>(module, "PlaceList");
  BindList<double>(module, "NumberList");

  RecordClass<simulation::BuildingClearance>(module, "BuildingClearance")
      .Field("samples", &simulation::BuildingClearance::samples)
      .Field("covered_samples", &simulation::BuildingClearance::covered_samples)
      .Field("terrain_fallback_samples", &simulation::BuildingClearance::terrain_fallback_samples)
      .Field("clearance_m", &simulation::BuildingClearance::clearance_m)
      .Field("maximum_raise_m", &simulation::BuildingClearance::maximum_raise_m);
  RecordClass<PhaseDetail>(module, "PhaseDetail")
      .Optional("segment", &PhaseDetail::segment)
      .Optional("right_offset_m", &PhaseDetail::right_offset_m)
      .Optional("right_room_m", &PhaseDetail::right_room_m)
      .Optional("supplied_waypoints", &PhaseDetail::supplied_waypoints)
      .Optional("taxi_nodes", &PhaseDetail::taxi_nodes)
      .Optional("tilt", &PhaseDetail::tilt_deg)
      .Custom("ground_motion", [](const PhaseDetail& detail) { return detail.ground_motion != nullptr; },
              [](const PhaseDetail& detail) { return ProfileFace(detail.ground_motion); },
              [](PhaseDetail& detail, const py::object& given) { detail.ground_motion = ProfileFrom(given); },
              [](PhaseDetail& detail) { detail.ground_motion.reset(); })
      .Shared("building_clearance", &PhaseDetail::building_clearance)
      .Custom("taxi_waypoints", [](const PhaseDetail& detail) { return detail.taxi_waypoints.has_value(); },
              [](const PhaseDetail& detail) -> py::object { return FlatFace(*detail.taxi_waypoints); },
              [](PhaseDetail& detail, const py::object& given) { detail.taxi_waypoints = FlatFrom(given); },
              [](PhaseDetail& detail) { detail.taxi_waypoints.reset(); })
      .Optional("vertiport_route_id", &PhaseDetail::vertiport_route_id)
      .Optional("vertiport_route_rank", &PhaseDetail::vertiport_route_rank)
      .Optional("psu_rejoin", &PhaseDetail::psu_rejoin)
      .Optional("psu_original_entry", &PhaseDetail::psu_original_entry)
      .Optional("psu_direct", &PhaseDetail::psu_direct)
      .Optional("psu_bay_leg", &PhaseDetail::psu_bay_leg)
      .Optional("psu_inbound", &PhaseDetail::psu_inbound)
      .Optional("hold_seconds", &PhaseDetail::hold_seconds)
      .Optional("sequence", &PhaseDetail::sequence)
      .Others(&PhaseDetail::others);
  RecordClass<simulation::RouteEnd>(module, "RouteEnd")
      .Optional("fato", &simulation::RouteEnd::fato)
      .Optional("gate", &simulation::RouteEnd::gate)
      .Others(&simulation::RouteEnd::others);

  py::class_<Phase, std::shared_ptr<Phase>> phase_class(module, "Phase");
  phase_class
      .def(py::init([](const std::string& stage, std::string label, const py::object& points, double duration_s, double speed_mps,
                       const py::object& detail) {
             return std::make_shared<Phase>(stage, std::move(label), ItemsFrom<Geodetic>(points), duration_s, speed_mps,
                                            DetailFrom(detail));
           }),
           py::arg("stage"), py::arg("label"), py::arg("points"), py::arg("duration_s"), py::arg("speed_mps") = 0.0,
           py::arg("detail") = py::none())
      .def_property("stage", [](const Phase& phase) { return phase.stage_name; }, [](Phase& phase, const std::string& name) {
        phase.stage_name = name;
        phase.stage = aerodt::models::StageOf(name);
      })
      .def_readwrite("label", &Phase::label)
      .def_property("points", ReadList(&Phase::points), WriteList(&Phase::points))
      .def_property("marks", ReadList(&Phase::marks), WriteList(&Phase::marks))
      .def_readwrite("distance_m", &Phase::distance_m)
      .def_readwrite("duration_s", &Phase::duration_s)
      .def_readwrite("speed_mps", &Phase::speed_mps)
      .def_property("detail", [](Phase& phase) -> PhaseDetail& { return phase.detail; },
                    [](Phase& phase, const py::object& given) { phase.detail = DetailFrom(given); },
                    py::return_value_policy::reference_internal)
      .def("__copy__", [](const Phase& phase) { return std::make_shared<Phase>(phase); })
      .def("__deepcopy__", [](const Phase& phase, const py::object&) { return std::make_shared<Phase>(phase); }, py::arg("memo"))
      .def("at", [](const Phase& phase, double elapsed) { return PoseTuple(phase.At(elapsed)); }, py::arg("elapsed"))
      .def("at_fraction", [](const Phase& phase, double fraction, double elapsed) {
        return PoseTuple(phase.AtFraction(fraction, elapsed));
      }, py::arg("fraction"), py::arg("elapsed") = 0.0);

  BindList<std::shared_ptr<const Phase>>(module, "PhaseList");

  py::class_<Route, std::shared_ptr<Route>>(module, "Route")
      .def(py::init([](simulation::RouteKey key, const py::object& phases, const py::object& arrival, const py::object& departure,
                       std::optional<std::string> flight_model) {
             return std::make_shared<Route>(std::move(key), PhasesFrom(phases), EndFrom(arrival), EndFrom(departure),
                                            std::move(flight_model));
           }),
           py::arg("key"), py::arg("phases"), py::arg("arrival"), py::arg("departure"), py::arg("flight_model") = py::none())
      .def_readwrite("key", &Route::key)
      .def_property("phases", ReadList(&Route::phases), [](Route& route, const py::object& given) { route.phases = PhasesFrom(given); })
      .def_property("arrival", ReadEnd(&Route::arrival), [](Route& route, const py::object& given) { route.arrival = EndFrom(given); })
      .def_property("departure", ReadEnd(&Route::departure),
                    [](Route& route, const py::object& given) { route.departure = EndFrom(given); })
      .def_readwrite("flight_model", &Route::flight_model)
      .def_readwrite("descent_index", &Route::descent_index)
      .def_readwrite("landing_index", &Route::landing_index)
      .def_readwrite("distance_m", &Route::distance_m)
      .def_readwrite("duration_s", &Route::duration_s)
      .def_readwrite("direct", &Route::direct)
      .def_property("boarding", [](const Route& route) { return FromWalk(route.boarding); },
                    [](Route& route, const py::object& given) { route.boarding = ToWalk(given); })
      .def_property("alighting", [](const Route& route) { return FromWalk(route.alighting); },
                    [](Route& route, const py::object& given) { route.alighting = ToWalk(given); })
      .def("__copy__", [](const Route& route) { return std::make_shared<Route>(route); })
      .def("__deepcopy__", [](const Route& route, const py::object&) {  // with phases of its own
        auto copy = std::make_shared<Route>(route);
        for (auto& phase : copy->phases) phase = std::make_shared<const Phase>(*phase);
        return copy;
      }, py::arg("memo"))
      .def("elapsed_at", &Route::ElapsedAt, py::arg("index"), py::arg("elapsed"))
      .def("share_at", &Route::ShareAt, py::arg("index"), py::arg("elapsed"))
      .def("remaining_to_touchdown", &Route::RemainingToTouchdown, py::arg("index"), py::arg("elapsed"));
}

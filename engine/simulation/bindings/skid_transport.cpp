// The carrier robots for Python: a point is (north, east), a home (bay, junction, heading), a layout the dict a deck is
// authored in.
#include "aerodt/engine/simulation/skid_transport.hpp"

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/models/deck_ground_records.hpp"
#include "aerodt/models/layout_records.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using aerodt::foundation::geodesy::GroundPoint;
using simulation::CarrierHome;
using simulation::CarrierSpeeds;
using simulation::EmptyRun;
using simulation::SkidTransfer;

namespace {

[[nodiscard]] GroundPoint PointFrom(py::handle point) {
  const python::Items parts(point);
  if (parts.Size() != 2) throw py::value_error("a point on the deck is a north and an east coordinate");
  return {python::Real(parts[0]), python::Real(parts[1])};
}
[[nodiscard]] std::vector<GroundPoint> PointsFrom(py::handle line) {
  const python::Items items(line);
  std::vector<GroundPoint> points;
  points.reserve(items.Size());
  for (std::size_t i = 0; i < items.Size(); ++i) points.push_back(PointFrom(items[i]));
  return points;
}

[[nodiscard]] py::tuple TupleOf(const GroundPoint& point) { return py::make_tuple(point.north_m, point.east_m); }
[[nodiscard]] py::list ListOf(const std::vector<GroundPoint>& points) {
  py::list list(points.size());
  for (std::size_t i = 0; i < points.size(); ++i) list[i] = TupleOf(points[i]);
  return list;
}
[[nodiscard]] py::list ListOf(const models::EastNorth& place) {
  py::list pair(2);
  pair[0] = place.east_m;
  pair[1] = place.north_m;
  return pair;
}

struct Deck {
  models::DeckGround ground;
  models::TaxiwayGraph taxiways;
  GroundPoint origin;

  Deck(py::handle layout, py::handle place)
      : ground(models::deck_ground_records::GroundOf(python::PythonRecord(layout))),
        taxiways(models::layout_records::TaxiwaysOf(python::PythonRecord(layout))),
        origin(PointFrom(place)) {}
  [[nodiscard]] simulation::CarrierDeck Of() const { return {ground, taxiways, origin}; }
};

[[nodiscard]] std::optional<CarrierHome> HomeFrom(py::handle home) {
  if (home.is_none()) return std::nullopt;
  const python::Items parts(home);
  if (parts.Size() != 3) throw py::value_error("a home is a place, a junction and a heading");
  return CarrierHome{PointFrom(parts[0]), std::string(python::Text(parts[1])), python::Real(parts[2])};
}

[[nodiscard]] py::dict CarrierBays(const std::string& port, py::handle layout, py::handle origin) {
  const Deck deck(layout, origin);
  py::dict bays;
  for (const auto& [equipment, home] : simulation::CarrierBays(port, deck.Of())) {
    bays[py::str(equipment)] = py::make_tuple(TupleOf(home.bay_m), home.junction_id, home.heading_deg);
  }
  return bays;
}

[[nodiscard]] std::vector<simulation::CarrierTraffic> TrafficFrom(py::handle traffic) {
  std::vector<simulation::CarrierTraffic> found;
  for (const py::handle item : py::iter(traffic)) {
    const python::Items parts(item);
    if (parts.Size() != 5) throw py::value_error("traffic is a key, a route, a radius and the two ends of a stretch");
    auto route = parts[1].cast<std::shared_ptr<models::RouteGeometry>>();
    if (!route) throw py::type_error("traffic needs a route");  // None is a null pointer to pybind11
    found.push_back({std::string(python::Text(parts[0])), std::move(route), python::Real(parts[2]), python::Real(parts[3]), python::Real(parts[4])});
  }
  return found;
}

[[nodiscard]] std::vector<simulation::GroundObstacle> ObstaclesFrom(py::handle obstacles) {
  std::vector<simulation::GroundObstacle> found;
  for (const py::handle item : py::iter(obstacles)) {
    const python::Items parts(item);
    if (parts.Size() != 2) throw py::value_error("an obstacle is a point and a radius");
    found.push_back({PointFrom(parts[0]), python::Real(parts[1])});
  }
  return found;
}

[[nodiscard]] py::dict Sample(const SkidTransfer& job, py::handle position, double heading, double distance) {
  const auto pose = job.Sample(PointFrom(position), heading, distance);
  py::dict record;
  record["equipment"] = pose.equipment;
  record["phase"] = pose.phase;
  record["north_m"] = pose.north_m.Real();
  record["east_m"] = pose.east_m.Real();
  record["heading_deg"] = pose.heading_deg.Real();
  record["reverse"] = pose.reverse;
  record["lift_m"] = pose.lift_m.Real();
  record["grip"] = pose.grip.Real();
  record["travel_m"] = pose.travel_m.Real();
  return record;
}

[[nodiscard]] py::dict DeckPosition(const SkidTransfer& job, py::handle aircraft, double heading, double distance) {
  const simulation::CarrierOnDeck deck = job.DeckPosition(PointFrom(aircraft), heading, distance);
  py::list remaining(deck.remaining.size());
  for (std::size_t i = 0; i < deck.remaining.size(); ++i) remaining[i] = ListOf(deck.remaining[i]);
  py::dict record;
  record["position_m"] = ListOf(deck.position);
  record["heading_deg"] = deck.heading_deg;
  record["remaining_m"] = remaining;
  return record;
}

}  // namespace

AERODT_PYTHON_BINDING(skid_transport, "ground_routes") {
  // The pairs of routes the engine keeps asking about while a robot waits. Used with the interpreter lock held; never
  // destroyed, as the interpreter is gone by the time the library is.
  static auto* const overlaps = new models::RouteOverlapTable;

  module.attr("LIFT_M") = simulation::kCarrierLiftM;
  module.attr("GRIP_S") = simulation::kCarrierGripS;
  module.attr("LIFT_S") = simulation::kCarrierLiftS;
  module.attr("CLEAR_M") = simulation::kCarrierClearM;
  module.attr("CARRY_MPS") = simulation::kCarryMps;
  module.attr("EMPTY_RADIUS_M") = simulation::kEmptyCarrierRadiusM;

  auto& unavailable = py::register_exception<simulation::CarrierRouteUnavailable>(module, "CarrierRouteUnavailable", PyExc_ValueError);
  unavailable.attr("__module__") = "engine.simulation.skid_transport";

  constexpr CarrierSpeeds kDefault;
  py::class_<CarrierSpeeds> speeds(module, "CarrierSpeeds");
  speeds.def(py::init([](double empty, double dock, double loaded) { return CarrierSpeeds{empty, dock, loaded}; }),
             py::arg("empty_mps") = kDefault.empty_mps, py::arg("dock_mps") = kDefault.dock_mps, py::arg("loaded_mps") = kDefault.loaded_mps);
  speeds.def("__eq__", [](const CarrierSpeeds& a, const CarrierSpeeds& b) { return a == b; }, py::is_operator());
  python::DefineAttribute(speeds, "empty_mps", &CarrierSpeeds::empty_mps, python::Access::kRead);
  python::DefineAttribute(speeds, "dock_mps", &CarrierSpeeds::dock_mps, python::Access::kRead);
  python::DefineAttribute(speeds, "loaded_mps", &CarrierSpeeds::loaded_mps, python::Access::kRead);
  module.attr("EMPTY_MPS") = kDefault.empty_mps;
  module.attr("MANUAL_SPEEDS") = simulation::kManualCarrierSpeeds;

  module.def("skid_variant", [](py::handle asset, const std::string& aircraft_id) {
    return PyUnicode_Check(asset.ptr()) && simulation::OnSkids(python::Text(asset), aircraft_id);
  }, py::arg("asset"), py::arg("aircraft_id"));
  module.def("carrier_bays", &CarrierBays, py::arg("port"), py::arg("layout"), py::arg("origin") = py::make_tuple(0.0, 0.0));

  py::class_<EmptyRun, std::shared_ptr<EmptyRun>>(module, "EmptyRun")
      .def(py::init([](py::handle route, py::handle target, double heading, double bay_heading, bool returning, const CarrierSpeeds& pace) {
             return std::make_shared<EmptyRun>(PointsFrom(route), PointFrom(target), heading, bay_heading, returning, pace);
           }),
           py::arg("route"), py::arg("target"), py::arg("heading"), py::arg("bay_heading"), py::arg("returning"), py::kw_only(),
           py::arg("speeds") = kDefault)
      .def("remaining", [](const EmptyRun& run, double seconds) {
        const models::ArcInterval left = run.Remaining(seconds);
        return std::pair(left.low_m, left.high_m);
      }, py::arg("seconds"))
      .def("blocked_by", [](const EmptyRun& run, py::handle traffic) {
        return py::tuple(py::cast(run.BlockedBy(TrafficFrom(traffic), *overlaps)));
      }, py::arg("traffic"))
      .def("at", [](const EmptyRun& run, double seconds) {
        const simulation::CarrierPlace place = run.At(seconds);
        return py::make_tuple(TupleOf(place.point_m), place.heading_deg, place.travel_m);
      }, py::arg("seconds"))
      .def_property_readonly("path", [](const EmptyRun& run) { return ListOf(run.Path()); })
      .def_property_readonly("marks", [](const EmptyRun& run) { return run.Marks(); })
      .def_property_readonly("target", [](const EmptyRun& run) { return TupleOf(run.Target()); })
      .def_property_readonly("heading", &EmptyRun::HeadingDeg)
      .def_property_readonly("bay_heading", &EmptyRun::BayHeadingDeg)
      .def_property_readonly("returning", &EmptyRun::Returning)
      .def_property_readonly("travel", &EmptyRun::TravelS)
      .def_property_readonly("dock", &EmptyRun::DockS)
      .def_property_readonly("duration", &EmptyRun::DurationS)
      .def_property_readonly("corridor", [](const EmptyRun& run) { return std::const_pointer_cast<models::RouteGeometry>(run.Corridor()); });

  py::class_<SkidTransfer, std::shared_ptr<SkidTransfer>> transfer(module, "SkidTransfer");
  transfer
      .def(py::init([](std::string equipment, py::handle line, bool inbound, double heading, py::handle layout, py::handle origin,
                       py::handle home, bool board, const CarrierSpeeds& pace) {
             const std::vector<GroundPoint> points = PointsFrom(line);
             return std::make_shared<SkidTransfer>(simulation::SkidAssignment{std::move(equipment), points, inbound, heading, board},
                                                   Deck(layout, origin).Of(), HomeFrom(home), pace);
           }),
           py::arg("equipment"), py::arg("line"), py::arg("inbound"), py::arg("heading"), py::arg("layout"),
           py::arg("origin") = py::make_tuple(0.0, 0.0), py::kw_only(), py::arg("home") = py::none(), py::arg("board") = false,
           py::arg("speeds") = kDefault)
      .def_property_readonly("duration", &SkidTransfer::DurationS)
      .def("unload", [](SkidTransfer& job, double heading, py::handle position) {
        job.Unload(heading, position.is_none() ? std::nullopt : std::optional(PointFrom(position)));
      }, py::arg("heading"), py::kw_only(), py::arg("position") = py::none())
      .def("advance", [](SkidTransfer& job, double seconds, py::handle obstacles) { job.Advance(seconds, ObstaclesFrom(obstacles)); },
           py::arg("seconds"), py::arg("obstacles") = py::tuple())
      .def("sample", &Sample, py::arg("position"), py::arg("heading"), py::arg("distance") = 0.0)
      .def("deck_position", &DeckPosition, py::arg("aircraft_ne"), py::arg("heading"), py::arg("distance"))
      .def_property("phase", [](const SkidTransfer& job) { return simulation::NameOf(job.phase); },
                    [](SkidTransfer& job, const std::string& name) { job.phase = simulation::CarrierPhaseOf(name); })
      .def_property_readonly("equipment", &SkidTransfer::Equipment)
      .def_property_readonly("inbound", &SkidTransfer::Inbound)
      .def_property_readonly("board", &SkidTransfer::Board)
      .def_property_readonly("reverse", &SkidTransfer::Reverse)
      .def_property_readonly("bay", [](const SkidTransfer& job) { return TupleOf(job.Bay()); })
      .def_property_readonly("bearing", &SkidTransfer::BearingDeg)
      .def_property_readonly("speeds", [](const SkidTransfer& job) { return job.Speeds(); })
      .def_property_readonly("line", [](const SkidTransfer& job) { return ListOf(job.Line()); })
      .def_property_readonly("run", [](const SkidTransfer& job) { return std::const_pointer_cast<EmptyRun>(job.Run()); })
      // Never moved: the aircraft knows how far it has been carried. The comparison of whole days still asks.
      .def_property_readonly("distance", [](const SkidTransfer&) { return 0.0; });
  python::DefineAttribute(transfer, "elapsed", &SkidTransfer::elapsed_s);
}

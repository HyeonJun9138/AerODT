#include "aerodt/communication/python/ground_records.hpp"

#include <pybind11/gil_safe_call_once.h>
#include <pybind11/stl.h>

#include <limits>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/models/ground_routes.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
namespace contracts = engine::contracts;

// Every record of a list, or of anything else that can be walked.
template <typename Object, typename Use>
void ForEachRecord(py::handle source, const Use& use) {
  const Items items(source);
  for (std::size_t i = 0; i < items.Size(); ++i) {
    if (const Object* const own = FrozenInside<Object>(items[i])) {
      use(own->record);
    } else {
      const py::object made = FrozenFrom<Object>(items[i]);
      use(FrozenInside<Object>(made)->record);
    }
  }
}

[[nodiscard]] py::object RouteObject(const py::object& path) {
  PYBIND11_CONSTINIT static py::gil_safe_call_once_and_store<py::object> route_geometry;
  return route_geometry
      .call_once_and_store_result([] {
        return py::object(py::module_::import("foundation.native").attr("load")("ground_routes").attr("route_geometry"));
      })
      .get_stored()(path);
}

[[nodiscard]] py::object PathOf(const contracts::SharedRoute& route) {
  if (!route) return py::tuple();
  return py::cast(std::const_pointer_cast<models::RouteGeometry>(route)).attr("points");
}

[[nodiscard]] py::tuple Texts(const std::vector<std::string>& texts) {
  py::tuple all(texts.size());
  for (std::size_t i = 0; i < texts.size(); ++i) all[i] = py::str(texts[i]);
  return all;
}

[[nodiscard]] std::vector<std::string> TextsOf(py::handle source) {
  std::vector<std::string> texts;
  for (const py::handle item : py::iter(source)) texts.push_back(py::str(item).cast<std::string>());
  return texts;
}

// An aircraft's path is the same tuple for as long as it rolls, tick after tick. The object finds what was made of it without
// another look at its few hundred points; the entry keeps the tuple alive, so that its address cannot come to mean another one.
// Used with the interpreter lock held.
struct KnownPath {
  py::object given;
  py::object checked;
  contracts::SharedRoute route;
};
constexpr std::size_t kKnownPaths = 1024;
[[nodiscard]] std::unordered_map<PyObject*, KnownPath>& KnownPaths() {
  static auto* const known = new std::unordered_map<PyObject*, KnownPath>;  // the interpreter is gone before the library is
  return *known;
}
// A tuple of lists is not: the same object can be another path tomorrow.
[[nodiscard]] bool StaysAsItIs(py::handle path) {
  if (!PyTuple_CheckExact(path.ptr())) return false;
  for (const py::handle point : py::reinterpret_borrow<py::tuple>(path)) {
    if (!PyTuple_CheckExact(point.ptr())) return false;
  }
  return true;
}

}  // namespace

double TakeNumber(py::handle value) {
  if (PyFloat_Check(value.ptr())) return PyFloat_AS_DOUBLE(value.ptr());
  return PyLong_Check(value.ptr()) ? Real(value) : std::numeric_limits<double>::quiet_NaN();
}

std::string TakeIdentifier(py::handle value) { return Truthy(value) ? py::str(value).cast<std::string>() : std::string(); }

contracts::GroundPoint TakePoint(py::object& point) {
  if (py::len(point) != 2) throw std::invalid_argument("ground points require north/east coordinates");
  if (!PyTuple_CheckExact(point.ptr())) point = py::tuple(point);
  return {TakeNumber(PyTuple_GET_ITEM(point.ptr(), 0)), TakeNumber(PyTuple_GET_ITEM(point.ptr(), 1))};
}

std::vector<contracts::GroundPoint> TakePath(py::object& path) {
  const py::tuple given = py::tuple(path);
  py::tuple checked(given.size());
  std::vector<contracts::GroundPoint> points(given.size());
  for (std::size_t i = 0; i < points.size(); ++i) {
    py::object point = given[i];
    points[i] = TakePoint(point);
    contracts::ValidatePath({&points[i], 1});  // one after the other: the first bad point is the one to complain about
    checked[i] = std::move(point);
  }
  contracts::ValidatePath(points);
  path = std::move(checked);
  return points;
}

contracts::SharedRoute TakeRoute(py::object& path) {
  auto& known = KnownPaths();
  const py::object given = path;
  if (const auto found = known.find(given.ptr()); found != known.end()) {
    path = found->second.checked;
    return found->second.route;
  }
  static_cast<void>(TakePath(path));
  contracts::SharedRoute route = RouteObject(path).cast<std::shared_ptr<models::RouteGeometry>>();
  if (StaysAsItIs(given)) {
    if (known.size() >= kKnownPaths) known.clear();
    known.emplace(given.ptr(), KnownPath{given, path, route});
  }
  return route;
}

contracts::SharedRoute ToRoute(py::handle path) {
  py::object given = py::reinterpret_borrow<py::object>(path);
  return TakeRoute(given);
}

std::vector<contracts::GroundObservation> ToObservations(py::handle source) {
  std::vector<contracts::GroundObservation> observations;
  ForEachRecord<GroundObservationObject>(source, [&](const auto& observation) { observations.push_back(observation); });
  return observations;
}

std::vector<contracts::GroundObservation> ToObservationsAt(py::handle source, std::string_view vertiport_id) {
  std::vector<contracts::GroundObservation> observations;
  ForEachRecord<GroundObservationObject>(source, [&](const auto& observation) {
    if (observation.vertiport_id == vertiport_id) observations.push_back(observation);
  });
  return observations;
}

std::vector<contracts::GroundRequest> ToRequests(py::handle source) {
  std::vector<contracts::GroundRequest> requests;
  ForEachRecord<GroundRequestObject>(source, [&](const auto& request) { requests.push_back(request); });
  return requests;
}

std::shared_ptr<const contracts::GroundRouteProposal> ToProposal(py::handle source) {
  if (const auto* const own = FrozenInside<GroundRouteProposalObject>(source)) return own->record;
  const auto given = [&source](const char* name) { return py::object(py::getattr(source, name, py::none())); };
  auto proposal = std::make_shared<contracts::GroundRouteProposal>();
  proposal->vertiport_id = TakeIdentifier(given("vertiport_id"));
  proposal->route_id = TakeIdentifier(given("route_id"));
  proposal->start_id = TakeIdentifier(given("start_id"));
  proposal->goal_id = TakeIdentifier(given("goal_id"));
  if (const py::object nodes = given("node_ids"); !nodes.is_none()) proposal->node_ids = TextsOf(nodes);
  if (py::object path = given("path_m"); !path.is_none()) proposal->path_m = TakePath(path);
  if (const py::object distance = given("distance_m"); !distance.is_none()) proposal->distance_m = Real(distance);
  if (const py::object rank = given("rank"); !rank.is_none()) proposal->rank = rank.cast<int>();
  if (const py::object clear = given("clear_distance_m"); !clear.is_none()) proposal->clear_distance_m = Real(clear);
  if (const py::object blockers = given("blocked_by"); !blockers.is_none()) proposal->blocked_by = TextsOf(blockers);
  return proposal;
}

contracts::MovementAuthority ToAuthority(py::handle source) {
  if (const auto* const own = FrozenInside<MovementAuthorityObject>(source)) return own->record;
  contracts::MovementAuthority authority;
  authority.stop_distance_m = Real(source.attr("stop_distance_m"));
  authority.speed_limit_mps = Real(source.attr("speed_limit_mps"));
  authority.reason = TakeIdentifier(py::getattr(source, "reason", py::none()));
  authority.blocked_by = TextsOf(py::getattr(source, "blocked_by", py::tuple()));
  authority.route_id = TakeIdentifier(py::getattr(source, "route_id", py::none()));
  return authority;
}

py::tuple FromPoints(std::span<const contracts::GroundPoint> points) {
  py::tuple path(points.size());
  for (std::size_t i = 0; i < points.size(); ++i) path[i] = py::make_tuple(points[i].north_m, points[i].east_m);
  return path;
}

py::object FromObservation(const contracts::GroundObservation& observation) {
  auto made = std::make_unique<GroundObservationObject>();
  made->record = observation;
  made->values = {py::str(observation.aircraft_id),
                  py::str(observation.vertiport_id),
                  py::make_tuple(observation.point_m.north_m, observation.point_m.east_m),
                  py::float_(observation.radius_m),
                  PathOf(observation.sweep),
                  py::float_(observation.sweep_start_m),
                  py::float_(observation.sweep_end_m)};
  return py::cast(std::move(made));
}

py::object FromRequest(const contracts::GroundRequest& request) {
  auto made = std::make_unique<GroundRequestObject>();
  made->record = request;
  made->values = {py::str(request.aircraft_id),    py::str(request.flight_id),      py::str(request.vertiport_id),
                  py::str(request.route_id),       PathOf(request.route),           py::float_(request.distance_m),
                  py::float_(request.speed_mps),   py::float_(request.max_speed_mps), py::float_(request.radius_m),
                  py::float_(request.requested_s), py::bool_(request.arrival)};
  return py::cast(std::move(made));
}

py::object FromProposal(const std::shared_ptr<const contracts::GroundRouteProposal>& proposal) {
  if (!proposal) return py::none();
  auto made = std::make_unique<GroundRouteProposalObject>();
  made->record = proposal;
  made->values = {py::str(proposal->vertiport_id),  py::str(proposal->route_id),
                  py::str(proposal->start_id),      py::str(proposal->goal_id),
                  Texts(proposal->node_ids),        FromPoints(proposal->path_m),
                  py::float_(proposal->distance_m), py::int_(proposal->rank),
                  py::float_(proposal->clear_distance_m), Texts(proposal->blocked_by)};
  return py::cast(std::move(made));
}

py::object FromTaxiRoute(const std::shared_ptr<const models::TaxiRoute>& route) {
  if (!route) return py::none();
  py::list points;
  for (const foundation::geodesy::Geodetic& point : route->points) {
    points.append(py::make_tuple(point.latitude_deg, point.longitude_deg));
  }
  py::dict told;
  told["route_id"] = route->route_id;
  told["rank"] = route->rank;
  told["nodes"] = route->nodes;
  told["points"] = points;
  told["distance_m"] = route->distance_m;
  told["clear_distance_m"] = route->clear_distance_m;
  told["blocked_by"] = route->blocked_by;
  return told;
}

py::dict FromGateOffer(const contracts::ArrivalGateOffer& offer) {
  py::dict told;
  told["stand"] = offer.stand;
  told["proposal"] = FromTaxiRoute(offer.proposal);
  told["exit_access"] = py::make_tuple(offer.exit_access.blocked, offer.exit_access.lost_m);
  told["expected_taxi_s"] = offer.expected_taxi_s;
  told["charger_id"] = offer.charger_id;
  return told;
}

py::object FromAuthority(const contracts::MovementAuthority& authority) {
  auto made = std::make_unique<MovementAuthorityObject>();
  made->record = authority;
  made->values = {py::float_(authority.stop_distance_m), py::float_(authority.speed_limit_mps), py::str(authority.reason),
                  Texts(authority.blocked_by), py::str(authority.route_id)};
  return py::cast(std::move(made));
}

}  // namespace aerodt::communication::python

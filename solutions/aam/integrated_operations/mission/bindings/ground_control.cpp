#include "aerodt/solutions/aam/mission/ground_control.hpp"

#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/ground_records.hpp"
#include "aerodt/communication/python/taxi_graph.hpp"

namespace contracts = aerodt::engine::contracts;
namespace mission = aerodt::solutions::aam::mission;
namespace models = aerodt::models;

namespace {

using namespace aerodt::communication::python;
using mission::GroundClaim;
using mission::VertiportGroundControl;

[[nodiscard]] std::string Name(const py::object& value) { return py::str(value).cast<std::string>(); }
// Nothing for None, 0 and an empty text: that is no name.
[[nodiscard]] std::string NameIfAny(const py::object& value) { return Truthy(value) ? Name(value) : std::string(); }
// What int() makes of it. A truth value is no count, and 0 is refused by everybody who counts here.
[[nodiscard]] int Count(const py::object& value) {
  return py::isinstance<py::bool_>(value) ? 0 : py::int_(value).cast<int>();
}

void ConfigureVertiport(VertiportGroundControl& self, const py::object& vertiport_id, const py::object& layout, double radius_m,
                        const py::object& alternatives) {
  self.ConfigureVertiport(NameIfAny(vertiport_id), ToTaxiGraph(layout), radius_m, Count(alternatives));
}

// Without exactly two coordinates it is no point, and is refused like one that is not finite when its turn comes.
[[nodiscard]] models::GroundPoint PointOf(const Items& given) {
  constexpr double kNone = std::numeric_limits<double>::quiet_NaN();
  return given.Size() == 2 ? models::GroundPoint{Real(given[0]), Real(given[1])} : models::GroundPoint{kNone, kNone};
}

void ConfigureRoutes(VertiportGroundControl& self, const py::object& vertiport_id, const py::object& paths_m, double radius_m) {
  std::vector<std::vector<models::GroundPoint>> paths;
  for (const py::handle path : py::iter(paths_m)) {
    std::vector<models::GroundPoint>& points = paths.emplace_back();
    for (const py::handle point : py::iter(path)) points.push_back(PointOf(Items(point)));
  }
  self.ConfigureRoutes(NameIfAny(vertiport_id), paths, radius_m);
}

[[nodiscard]] py::tuple ProposeRoutes(VertiportGroundControl& self, const py::object& vertiport_id, const py::object& start_id,
                                      const py::object& goal_id, const std::optional<std::string>& aircraft_id,
                                      const py::object& observations, double radius_m, const py::object& limit) {
  const std::string port = Name(vertiport_id);
  const auto proposals = self.ProposeRoutes(port, Name(start_id), Name(goal_id), aircraft_id,
                                            ToObservationsAt(observations, port), radius_m, Count(limit));
  py::tuple told(proposals.size());
  for (std::size_t i = 0; i < proposals.size(); ++i) told[i] = FromProposal(proposals[i]);
  return told;
}

[[nodiscard]] py::tuple ReviewStamp(const VertiportGroundControl& self, const py::object& vertiport_id) {
  const auto stamp = self.ReviewStamp(Name(vertiport_id));
  py::tuple claims(stamp->claims.size());
  for (std::size_t i = 0; i < claims.size(); ++i) {
    const auto& claim = stamp->claims[i];
    claims[i] = py::make_tuple(claim.aircraft_id, claim.route_id, claim.radius_m, claim.start_m, claim.end_m);
  }
  return py::make_tuple(stamp->configuration, claims);
}

[[nodiscard]] py::dict Authorize(VertiportGroundControl& self, const py::object& requests, const py::object& observations,
                                 double now_s) {
  py::dict told;
  for (const auto& [aircraft_id, authority] : self.Authorize(ToRequests(requests), ToObservations(observations), now_s)) {
    told[py::str(aircraft_id)] = FromAuthority(authority);
  }
  return told;
}

[[nodiscard]] py::dict Claims(const VertiportGroundControl& self) {
  py::dict told;
  for (const auto& [aircraft_id, claim] : self.HeldClaims()) {
    told[py::str(aircraft_id)] = std::const_pointer_cast<GroundClaim>(claim);
  }
  return told;
}

}  // namespace

AERODT_PYTHON_BINDING(ground_control, "ground_operations", "ground_control_seat") {
  py::class_<GroundClaim, std::shared_ptr<GroundClaim>>(module, "GroundClaim", "The stretch of its taxi route an aircraft holds.")
      .def_readonly("aircraft_id", &GroundClaim::aircraft_id)
      .def_readonly("vertiport_id", &GroundClaim::vertiport_id)
      .def_readonly("route_id", &GroundClaim::route_id)
      .def_property_readonly("geometry",
                             [](const GroundClaim& self) { return std::const_pointer_cast<models::RouteGeometry>(self.geometry); })
      .def_readonly("radius_m", &GroundClaim::radius_m)
      .def_readonly("start_m", &GroundClaim::start_m)
      .def_readonly("end_m", &GroundClaim::end_m)
      .def_readonly("sequence", &GroundClaim::sequence)
      .def_readonly("entered", &GroundClaim::entered);

  // Its Python face is the class in ground_control.py, which passes every argument on in this order.
  py::class_<VertiportGroundControl, contracts::GroundControlSeat, std::shared_ptr<VertiportGroundControl>>(
      module, "VertiportGroundControl")
      .def(py::init<>())
      .def("reset", &VertiportGroundControl::Reset)
      .def("configure_vertiport", &ConfigureVertiport)
      .def("configure_routes", &ConfigureRoutes)
      .def("propose_routes", &ProposeRoutes)
      .def("review_stamp", &ReviewStamp)
      .def("release", &VertiportGroundControl::Release)
      .def("authorize", &Authorize)
      .def("claims", &Claims);
}

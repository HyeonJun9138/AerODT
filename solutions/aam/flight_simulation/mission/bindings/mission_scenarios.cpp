#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/solutions/aam/flight_simulation/mission_scenarios.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;

namespace {

[[nodiscard]] std::vector<PlanPoint> OutlineFrom(const py::object& polygon) {
  const Items corners(polygon);
  std::vector<PlanPoint> outline(corners.Size());
  for (std::size_t i = 0; i < outline.size(); ++i) {
    const Items corner(corners[i]);
    if (corner.Size() != 2) throw py::value_error("a corner is a pair of north and east");
    outline[i] = {Real(corner[0]), Real(corner[1])};
  }
  return outline;
}

[[nodiscard]] std::vector<FieldPoint> GatesFrom(const py::object& waypoints) {
  static const Key kNorth("north_m"), kEast("east_m"), kAltitude("altitude_m");
  std::vector<FieldPoint> gates;
  if (!Truthy(waypoints)) return gates;
  const Items items(waypoints);
  for (std::size_t i = 0; i < items.Size(); ++i) {
    gates.push_back({Real(Field(items[i], kNorth)), Real(Field(items[i], kEast)), 0.0});
  }
  for (std::size_t i = 0; i < items.Size(); ++i) gates[i].altitude_m = Real(Field(items[i], kAltitude));
  return gates;
}

}  // namespace

AERODT_PYTHON_BINDING(mission_scenarios) {
  module.attr("GRAVITY_MPS2") = kGravityMps2;
  module.attr("DEPARTURE_GATE_RADIUS_M") = kDepartureGateRadiusM;
  module.def("departure_path", [](const py::object& waypoints, double cruise_speed) {
    py::list path;
    for (const FieldPoint& point : DeparturePath(GatesFrom(waypoints), cruise_speed)) {
      path.append(py::make_tuple(point.north_m, point.east_m, point.altitude_m));
    }
    return path;
  }, py::arg("waypoints"), py::arg("cruise_speed"));
  module.def(
      "contains",
      [](const py::object& polygon, double north, double east) { return Contains(OutlineFrom(polygon), north, east); },
      py::arg("polygon"), py::arg("north"), py::arg("east"));
  module.def(
      "distance_to_edge",
      [](const py::object& polygon, double north, double east) { return DistanceToEdge(OutlineFrom(polygon), north, east); },
      py::arg("polygon"), py::arg("north"), py::arg("east"));
}

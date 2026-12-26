#include "aerodt/solutions/aam/flight_simulation/vdt_turn_course.hpp"

#include <cstddef>
#include <tuple>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

// The waypoints are the records of the catalogue. Numbers that go through a calculation unchanged stay what they were there,
// whole numbers too.

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;

namespace {

const Key& North() {
  static const Key key("north_m");
  return key;
}
const Key& East() {
  static const Key key("east_m");
  return key;
}
const Key& Altitude() {
  static const Key key("altitude_m");
  return key;
}

// Without its names, which no calculation asks for.
[[nodiscard]] RouteWaypoint WaypointFrom(py::handle record) {
  static const Key kArc("arc"), kRadius("radius_m"), kSweep("sweep_deg");
  RouteWaypoint point;
  point.north_m = Real(Field(record, North()));
  point.east_m = Real(Field(record, East()));
  point.altitude_m = Real(Field(record, Altitude()));
  const py::object arc = FieldIf(record, kArc);
  if (Truthy(arc)) {
    point.arc = {Real(Field(arc, North())), Real(Field(arc, East())), Real(Field(arc, kRadius)), Real(Field(arc, kSweep))};
  }
  return point;
}

[[nodiscard]] std::vector<RouteWaypoint> WaypointsFrom(const Items& records) {
  std::vector<RouteWaypoint> points;
  points.reserve(records.Size());
  for (std::size_t i = 0; i < records.Size(); ++i) points.push_back(WaypointFrom(records[i]));
  return points;
}

[[nodiscard]] py::list TurnRecords(const py::dict& pad, const py::object& height, double airspeed, const py::object& sweep_deg,
                                   int direction, double lateral_accel) {
  RouteWaypoint end;  // only where the pad is counts
  end.north_m = Real(Field(pad, North()));
  end.east_m = Real(Field(pad, East()));
  const auto points = TurnWaypoints(end, {.height_m = Real(height),
                                          .airspeed_mps = airspeed,
                                          .sweep_deg = Real(sweep_deg),
                                          .direction = direction,
                                          .lateral_accel_mps2 = lateral_accel});
  const std::vector<py::object> sweeps{py::int_(direction * 180), py::int_(direction) * sweep_deg,
                                       py::int_(-direction) * sweep_deg};
  py::list records;
  std::size_t arcs = 0;
  for (std::size_t i = 0; i + 1 < points.size(); ++i) {
    const RouteWaypoint& point = points[i];
    py::dict record;
    record["id"] = point.id;
    record["label"] = point.label;
    record["label_en"] = point.label_en;
    record["north_m"] = point.north_m;
    record["east_m"] = point.east_m;
    record["altitude_m"] = height;
    if (point.arc) {
      py::dict arc;
      arc["north_m"] = point.arc->north_m;
      arc["east_m"] = point.arc->east_m;
      arc["radius_m"] = point.arc->radius_m;
      arc["sweep_deg"] = sweeps.at(arcs++);
      record["arc"] = arc;
    }
    records.append(record);
  }
  records.append(pad.attr("copy")());
  return records;
}

[[nodiscard]] py::list TrackOf(const py::object& points, double step_deg) {
  const Items records(points);
  const auto track = GroundTrack(WaypointsFrom(records), step_deg);
  py::list lines;
  for (std::size_t i = 0; i < track.size(); ++i) {
    const GroundTrackPoint& point = track[i];
    const py::handle leg = records[point.leg];
    py::list place;
    if (point.at_waypoint) {
      place.append(Field(leg, North()));
      place.append(Field(leg, East()));
    } else {
      place.append(point.north_m);
      place.append(point.east_m);
    }
    const bool on_pad = i == 0 || i + 1 == track.size();
    if (on_pad) {
      place.append(point.altitude_m);
    } else {
      place.append(Field(point.at_waypoint ? records[0] : leg, Altitude()));
    }
    lines.append(place);
  }
  return lines;
}

[[nodiscard]] py::tuple LegFrom(const py::object& points, std::size_t index, const py::object& state, double airspeed,
                                const py::object& wind) {
  static const Key kNorthSpeed("north_mps"), kEastSpeed("east_mps"), kAirspeed("airspeed_mps");
  aerodt::engine::contracts::AircraftState now;
  now.north_m = Real(Field(state, North()));
  now.east_m = Real(Field(state, East()));
  now.north_mps = Real(Field(state, kNorthSpeed));
  now.east_mps = Real(Field(state, kEastSpeed));
  const Items air(wind);
  if (air.Size() != 3) throw std::invalid_argument("expected 3 numbers of a wind");
  const LegGuidance leg = TurnLeg(WaypointsFrom(Items(points)), index, now, Real(Field(state, kAirspeed)), airspeed,
                                  {Real(air[0]), Real(air[1]), Real(air[2])});
  return py::make_tuple(leg.heading_deg, leg.distance_m, leg.passed, leg.turn_rate_deg_s, leg.speed_offset_mps);
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_turn_course) {
  module.def("turn_waypoints", &TurnRecords, py::arg("pad"), py::arg("height"), py::arg("airspeed"), py::arg("sweep_deg"),
             py::arg("direction") = 1, py::arg("lateral_accel") = 2.4,
             "An outbound reversal, then two tangent opposite turns ending on the line to the pad.");
  module.def("plot_path", &TrackOf, py::arg("points"), py::arg("step_deg") = kGroundTrackStepDeg,
             "Ground-track legs for the map, with exact arc endpoints and the arrival above the pad.");
  module.def("turn_leg", &LegFrom, py::arg("points"), py::arg("index"), py::arg("state"), py::arg("airspeed"), py::arg("wind"),
             "Track a line or circular arc over the ground and capture its exit cross-section.\n\n"
             "Answers the heading, the distance to the waypoint, whether it is passed, the turn rate of the arc and an offset\n"
             "of the airspeed.");
}

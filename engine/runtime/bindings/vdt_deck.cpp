#include "aerodt/engine/runtime/vdt_deck.hpp"

#include <array>
#include <memory>
#include <optional>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace runtime = aerodt::engine::runtime;
using aerodt::communication::python::Items;
using aerodt::communication::python::Real;
using runtime::DeckFrame;
using runtime::DeckStand;
using runtime::LevelMotion;
using runtime::LevelVector;

namespace {

using Pair = std::pair<double, double>;
using Triple = std::tuple<double, double, double>;

[[nodiscard]] LevelVector VectorOf(const Pair& pair) { return {pair.first, pair.second}; }
[[nodiscard]] Pair PairOf(const LevelVector& vector) { return {vector.north, vector.east}; }

// What stands behind the two axes (a climb, a yaw rate) goes through as it is.
[[nodiscard]] py::tuple WithRest(const LevelVector& turned, const Items& given) {
  py::tuple all(given.Size());
  all[0] = turned.north;
  all[1] = turned.east;
  for (std::size_t i = 2; i < all.size(); ++i) all[i] = given[i];
  return all;
}
[[nodiscard]] LevelVector LevelOf(const Items& given) {
  if (given.Size() < 2) throw py::type_error("a value for north and one for east are needed");
  return {Real(given[0]), Real(given[1])};
}

[[nodiscard]] LevelMotion MotionOf(const py::dict& state) {
  return {{Real(state["north_m"]), Real(state["east_m"])},
          {Real(state["north_mps"]), Real(state["east_mps"])},
          Real(state["heading_deg"])};
}

// The observation of a runtime is changed where it is; on the deck the wheels say how fast it turns, not the solver.
[[nodiscard]] py::dict Locate(const DeckFrame& self, py::dict state) {
  const py::dict sensors = state["sensors"], vdt = state["vdt"];
  py::dict gps = sensors["gps"], control = vdt["control"], wind = vdt["wind"];
  const Items gps_velocity(gps["velocity_ned_mps"]), wind_ned(wind["ned_mps"]);
  const LevelVector velocity = LevelOf(gps_velocity);
  runtime::LocatedObservation seen{.motion = MotionOf(state),
                                   .gps_velocity_ned_mps = {velocity.north, velocity.east, 0.0},
                                   .gps_latitude_deg = Real(gps["latitude_deg"]),
                                   .gps_longitude_deg = Real(gps["longitude_deg"]),
                                   .heading_reference_deg = Real(control["heading_ref_deg"]),
                                   .wind_mps = LevelOf(wind_ned),
                                   .wind_speed_mps = Real(wind["speed_mps"]),
                                   .wind_from_deg = Real(wind["from_deg"])};
  self.Locate(seen);
  gps["velocity_ned_mps"] = py::list(WithRest({seen.gps_velocity_ned_mps[0], seen.gps_velocity_ned_mps[1]}, gps_velocity));
  gps["latitude_deg"] = seen.gps_latitude_deg;
  gps["longitude_deg"] = seen.gps_longitude_deg;
  sensors["magnetometer"]["heading_deg"] = seen.compass_deg;
  control["heading_ref_deg"] = seen.heading_reference_deg;
  if (self.Stand()) {
    vdt["rates_deg_s"][py::int_(2)] = seen.yaw_rate_deg_s;
    sensors["imu"]["angular_velocity_radps"][py::int_(2)] = seen.gyro_yaw_radps;
  }
  if (self.TurnDeg() != 0.0) {
    wind["ned_mps"] = WithRest(seen.wind_mps, wind_ned);
    wind["from_deg"] = seen.wind_from_deg;
  }
  state["north_m"] = seen.motion.place_m.north;
  state["east_m"] = seen.motion.place_m.east;
  state["north_mps"] = seen.motion.velocity_mps.north;
  state["east_mps"] = seen.motion.velocity_mps.east;
  state["heading_deg"] = seen.motion.heading_deg;
  return state;
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_deck) {
  py::class_<DeckFrame, std::shared_ptr<DeckFrame>>(module, "DeckFrame",
                                                    R"(Pilot steers on the deck. The plant still owns gear, power, wind and the clock.

At liftoff the solver keeps its settled state. A rigid horizontal transform carries
positions, velocities, headings and wind between solver axes and the site axes.)")
      .def(py::init([](const Triple& stand, const std::array<double, 2>& metres_per_degree) {
        const auto [north, east, heading] = stand;
        return std::make_shared<DeckFrame>(DeckStand{{north, east}, heading}, metres_per_degree);
      }), py::arg("stand"), py::arg("metres_per_degree"))
      .def("drive", [](DeckFrame& self, const std::vector<Pair>& line, double heading, double limit, double dock_radius_m) {
        std::vector<LevelVector> points;
        for (const Pair& point : line) points.push_back(VectorOf(point));
        self.Drive(std::move(points), heading, limit, dock_radius_m);
      }, py::arg("line"), py::arg("heading"), py::arg("limit"), py::kw_only(), py::arg("dock_radius_m") = 2.0)
      .def("guidance", [](const DeckFrame& self) {
        const auto guidance = self.Guidance();
        py::dict report;
        report["north_m"] = guidance.next_corner_m.north;
        report["east_m"] = guidance.next_corner_m.east;
        report["bearing_deg"] = guidance.bearing_deg;
        report["next_m"] = guidance.next_m;
        report["remaining_m"] = guidance.remaining_m;
        report["speed_mps"] = guidance.speed_mps;
        report["blocked"] = guidance.blocked;
        report["dock_radius_m"] = guidance.dock_radius_m;
        report["can_dock"] = guidance.can_dock;
        return report;
      })
      .def("advance", &DeckFrame::Advance, py::arg("dt"), py::arg("drive"), py::arg("steer"))
      .def("park", &DeckFrame::Park)
      .def("to_native", [](const DeckFrame& self, const py::args& site) {
        const Items given(site);
        return WithRest(self.ToNative(LevelOf(given)), given);
      })
      .def("to_site", [](const DeckFrame& self, const py::args& native) {
        const Items given(native);
        return WithRest(self.ToSite(LevelOf(given)), given);
      })
      .def("release", [](DeckFrame& self, const py::dict& native) {
        self.Release({{Real(native["north_m"]), Real(native["east_m"])}, {}, Real(native["heading_deg"])});
      }, py::arg("native"))
      .def("pose", [](const DeckFrame& self, const py::dict& state) {
        const auto pose = self.Pose(self.Stand() ? LevelMotion{} : MotionOf(state));
        return std::tuple(pose.place_m.north, pose.place_m.east, pose.heading_deg, pose.velocity_mps.north,
                          pose.velocity_mps.east);
      }, py::arg("state"), "Common kinematics for full telemetry and the lighter practice report.")
      .def("locate", &Locate, py::arg("state"),
           "Project a fresh observation, including its GPS, into the site coordinates.")
      .def_property("stand", [](const DeckFrame& self) -> std::optional<Triple> {
        if (!self.Stand()) return std::nullopt;
        return Triple(self.Stand()->place_m.north, self.Stand()->place_m.east, self.Stand()->heading_deg);
      }, [](DeckFrame& self, const std::optional<Triple>& stand) {
        if (!stand) return self.SetStand(std::nullopt);
        const auto [north, east, heading] = *stand;
        self.SetStand(DeckStand{{north, east}, heading});
      })
      .def_property("speed", &DeckFrame::SpeedMps, &DeckFrame::SetSpeedMps)
      .def_property("offset", [](const DeckFrame& self) { return PairOf(self.OffsetM()); },
                    [](DeckFrame& self, const Pair& offset) { self.SetOffsetM(VectorOf(offset)); })
      .def_property_readonly("motion", [](const DeckFrame& self) {
        return self.Driving() ? py::object(py::str("drive")) : py::object(py::none());
      })
      .def_property_readonly("line", [](const DeckFrame& self) {
        std::vector<Pair> line;
        for (const LevelVector& point : self.Line()) line.push_back(PairOf(point));
        return line;
      })
      .def_property_readonly("limit", &DeckFrame::SpeedLimitMps)
      .def_property_readonly("travel", &DeckFrame::TravelM)
      .def_property_readonly("blocked", &DeckFrame::Blocked)
      .def_property_readonly("turning", &DeckFrame::Turning)
      .def_property_readonly("angle", &DeckFrame::TurnDeg);
}

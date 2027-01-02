#include "aerodt/solutions/aam/mission/vdt_route_runner.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace mission = aerodt::solutions::aam::mission;
using aerodt::communication::python::Field;
using aerodt::communication::python::FieldIf;
using aerodt::communication::python::Items;
using aerodt::communication::python::Key;
using aerodt::communication::python::Real;
using aerodt::communication::python::Truthy;
using aerodt::solutions::aam::aircraft_analysis::StoppingTable;
using namespace pybind11::literals;

namespace {

// The aircraft is a Python object as long as its plant is: a class that has these methods.
class PythonVehicle : public mission::RouteVehicle {
 public:
  void SetCruise(bool on_the_wing) override {
    PYBIND11_OVERRIDE_PURE_NAME(void, mission::RouteVehicle, "set_cruise", SetCruise, on_the_wing);
  }
  void SetCruiseSpeed(double air_speed_mps) override {
    PYBIND11_OVERRIDE_PURE_NAME(void, mission::RouteVehicle, "set_cruise_speed", SetCruiseSpeed, air_speed_mps);
  }
  void SetGroundHeight(double above_sea_m) override {
    PYBIND11_OVERRIDE_PURE_NAME(void, mission::RouteVehicle, "set_ground_height", SetGroundHeight, above_sea_m);
  }
};

[[nodiscard]] double RealIf(py::handle record, const Key& key, double otherwise) {
  const py::object value = FieldIf(record, key);
  return value ? Real(value) : otherwise;
}

[[nodiscard]] std::vector<mission::RouteWaypoint> WaypointsOf(py::handle rows) {
  static const Key kNorth("north_m"), kEast("east_m"), kDown("down_m"), kSpeed("speed_mps"), kOnWing("fixed_wing"), kCapture("capture_m");
  std::vector<mission::RouteWaypoint> waypoints;
  const Items items(rows);
  for (std::size_t i = 0; i < items.Size(); ++i) {
    const py::handle row = items[i];
    waypoints.push_back({.position_ned_m = {Real(Field(row, kNorth)), Real(Field(row, kEast)), Real(Field(row, kDown))},
                         .speed_mps = Real(Field(row, kSpeed)),
                         .fixed_wing = Truthy(Field(row, kOnWing)),
                         .capture_m = Real(Field(row, kCapture))});
  }
  return waypoints;
}

[[nodiscard]] py::dict ToRecord(const mission::RouteOptions& options) {
  py::list waypoints;
  for (const mission::RouteWaypoint& waypoint : options.waypoints)
    waypoints.append(py::dict("north_m"_a = waypoint.position_ned_m.x, "east_m"_a = waypoint.position_ned_m.y,
                              "down_m"_a = waypoint.position_ned_m.z, "speed_mps"_a = waypoint.speed_mps, "fixed_wing"_a = waypoint.fixed_wing,
                              "capture_m"_a = waypoint.capture_m));
  py::object weather = py::none();
  if (options.weather)
    weather = py::dict("temperature_c"_a = options.weather->temperature_c, "pressure_hpa"_a = options.weather->pressure_hpa,
                       "wind_north_mps"_a = options.weather->wind_north_mps, "wind_east_mps"_a = options.weather->wind_east_mps,
                       "rain_mm_h"_a = options.weather->rain_mm_h, "snow_water_mm_h"_a = options.weather->snow_water_mm_h);
  return py::dict("emit"_a = options.emit_s, "capture"_a = options.capture_m, "timeout"_a = options.timeout_s,
                  "initial_yaw"_a = options.initial_yaw_deg, "landing_yaw"_a = options.landing_yaw_deg, "weather"_a = weather,
                  "waypoints"_a = waypoints);
}

// The profile of the aircraft (models/vdt_kp2.py), as far as the pilot needs it.
[[nodiscard]] mission::RouteProfile ProfileOf(py::handle profile) {
  static const Key kClimb("climb_mps"), kDescent("descent_mps"), kCruise("cruise_mps"), kFullTilt("full_tilt_mps"), kTurn("route_turn_accel_mps2"),
      kTransition("transition_tuning"), kDeceleration("route_max_deceleration_mps2");
  mission::RouteProfile result{.climb_mps = Real(Field(profile, kClimb)), .descent_mps = Real(Field(profile, kDescent)),
                               .cruise_mps = Real(Field(profile, kCruise)), .full_tilt_mps = Real(Field(profile, kFullTilt))};
  result.turn_acceleration_mps2 = RealIf(profile, kTurn, result.turn_acceleration_mps2);
  if (const py::object transition = FieldIf(profile, kTransition))
    result.return_deceleration_mps2 = RealIf(transition, kDeceleration, result.return_deceleration_mps2);
  return result;
}

// An observation of the runtime.
[[nodiscard]] mission::RouteSample SampleOf(py::handle s, double up_m) {
  static const Key kTime("time_s"), kNorth("north_m"), kEast("east_m"), kNorthSpeed("north_mps"), kEastSpeed("east_mps"), kClimb("climb_mps"),
      kAirSpeed("airspeed_mps"), kHeading("heading_deg"), kVdt("vdt"), kControl("control"), kReference("heading_ref_deg"), kTilt("front_tilt_deg"),
      kAltitude("altitude_m"), kGrounded("grounded");
  return {.time_s = Real(Field(s, kTime)),
          .north_m = Real(Field(s, kNorth)),
          .east_m = Real(Field(s, kEast)),
          .up_m = up_m,
          .north_mps = Real(Field(s, kNorthSpeed)),
          .east_mps = Real(Field(s, kEastSpeed)),
          .climb_mps = Real(Field(s, kClimb)),
          .airspeed_mps = Real(Field(s, kAirSpeed)),
          .heading_deg = Real(Field(s, kHeading)),
          .heading_reference_deg = Real(Field(Field(Field(s, kVdt), kControl), kReference)),
          .front_tilt_deg = Real(Field(s, kTilt)),
          .height_m = Real(Field(s, kAltitude)),
          .grounded = Truthy(Field(s, kGrounded))};
}

[[nodiscard]] mission::RouteAirframe AirframeOf(py::handle s) {
  static const Key kPitch("pitch_deg"), kRoll("roll_deg"), kVdt("vdt"), kTilts("tilt_from_vertical_deg"), kRotors("rotors_rpm");
  return {.pitch_deg = Real(Field(s, kPitch)),
          .roll_deg = Real(Field(s, kRoll)),
          .tilt_from_vertical_deg = py::cast<std::array<double, 2>>(Field(Field(s, kVdt), kTilts)),
          .rotors_rpm = py::cast<std::array<double, 4>>(Field(s, kRotors))};
}

[[nodiscard]] const char* NameOf(mission::RouteStage stage) {
  switch (stage) {
    case mission::RouteStage::kSpinUp: return "spin_up";
    case mission::RouteStage::kClimb: return "climb";
    case mission::RouteStage::kAlign: return "align";
    case mission::RouteStage::kRunup: return "runup";
    case mission::RouteStage::kWing: return "wing";
    case mission::RouteStage::kRecover: return "recover";
    case mission::RouteStage::kApproach: return "approach";
    case mission::RouteStage::kLand: return "land";
    case mission::RouteStage::kParked: return "parked";
    case mission::RouteStage::kComplete: return "complete";
  }
  return "";
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_route_runner, "stopping") {
  using mission::VdtRoutePilot;
  module.attr("CONTROL_S") = mission::kRouteControlS;

  py::class_<mission::RouteOptionsReader>(module, "RouteOptionsReader")
      .def(py::init<>())
      .def("take", &mission::RouteOptionsReader::Take, py::arg("line"))
      .def("finish", [](const mission::RouteOptionsReader& reader) { return ToRecord(reader.Finish()); });

  py::class_<mission::RouteVehicle, PythonVehicle>(module, "RouteVehicle").def(py::init<>());

  py::class_<VdtRoutePilot>(module, "VdtRoutePilot")
      .def(py::init([](mission::RouteVehicle& vehicle, const py::object& waypoints, const py::dict& profile, double start_sl_m, double datum,
                       const std::array<double, 3>& wind_ned_mps, double initial_yaw, std::optional<double> landing_yaw,
                       const std::optional<StoppingTable>& stopping) {
             return VdtRoutePilot(vehicle, WaypointsOf(waypoints), ProfileOf(profile),
                                  {.body_above_sea_m = start_sl_m, .body_above_deck_m = datum, .yaw_deg = initial_yaw,
                                   .wind_north_mps = wind_ned_mps[0], .wind_east_mps = wind_ned_mps[1]},
                                  landing_yaw, stopping);
           }), py::keep_alive<1, 2>(), py::arg("vehicle"), py::arg("waypoints"), py::arg("profile"), py::kw_only(), py::arg("start_sl_m"),
           py::arg("datum"), py::arg("wind_ned_mps"), py::arg("initial_yaw"), py::arg("landing_yaw"), py::arg("stopping"))
      .def("command", [](VdtRoutePilot& pilot, const py::object& s, double up) {
        const mission::RouteCommand command = pilot.Command(SampleOf(s, up));
        return std::tuple(command.north_mps, command.east_mps, command.climb_mps, command.yaw_dps);
      }, py::arg("s"), py::arg("up"))
      .def("set_wind_program", &VdtRoutePilot::SetWindProgram)
      .def("complete", &VdtRoutePilot::Complete)
      .def("reached", &VdtRoutePilot::Reached)
      .def_property_readonly("index", &VdtRoutePilot::Index)
      .def_property_readonly("stage", [](const VdtRoutePilot& pilot) { return NameOf(pilot.Stage()); });

  module.def("state_line", [](const py::object& s, double down, std::size_t index) {
    return mission::StateLine(SampleOf(s, -down), AirframeOf(s), index);
  }, py::arg("s"), py::arg("down"), py::arg("index"));
}

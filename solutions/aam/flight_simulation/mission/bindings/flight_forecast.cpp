// The forecast as the tests and the tools know it: states and motions are dicts, a command is a tuple of north, east and climb in
// m/s and the yaw rate in deg/s.
#include "aerodt/solutions/aam/flight_simulation/flight_forecast.hpp"

#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "flight_response.hpp"

#include "aerodt/communication/python/python_aircraft.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::flight_simulation;
using aerodt::engine::contracts::AircraftState;
using aerodt::engine::contracts::VelocityCommand;

namespace {

[[nodiscard]] VelocityCommand CommandFrom(const py::object& request) {
  const Items parts(request);
  if (parts.Size() != 4) throw py::value_error("a velocity command has four parts");
  return {Real(parts[0]), Real(parts[1]), Real(parts[2]), Real(parts[3])};
}

[[nodiscard]] PilotMotion MotionFrom(const py::object& motion) {
  static const NumberField<PilotMotion> kFields[] = {
      {Key("north_m"), &PilotMotion::north_m},          {Key("east_m"), &PilotMotion::east_m},
      {Key("altitude_m"), &PilotMotion::altitude_m},    {Key("north_mps"), &PilotMotion::north_mps},
      {Key("east_mps"), &PilotMotion::east_mps},        {Key("climb_mps"), &PilotMotion::climb_mps},
      {Key("heading_rad"), &PilotMotion::heading_rad},  {Key("accel_n"), &PilotMotion::accel_north_mps2},
      {Key("accel_e"), &PilotMotion::accel_east_mps2}};
  PilotMotion read;
  ReadNumbers<PilotMotion>(motion, kFields, read);
  return read;
}

[[nodiscard]] std::optional<AircraftState> StateIf(const py::object& state) {
  if (state.is_none()) return std::nullopt;
  return VelocityStateFrom(state.cast<py::dict>());
}

[[nodiscard]] py::dict DictOf(const AircraftState& state) {
  py::dict face;
  face["north_m"] = state.north_m;
  face["east_m"] = state.east_m;
  face["altitude_m"] = state.altitude_m;
  face["north_mps"] = state.north_mps;
  face["east_mps"] = state.east_mps;
  face["climb_mps"] = state.climb_mps;
  face["heading_deg"] = state.heading_deg;
  face["grounded"] = state.grounded;
  face["time_s"] = state.time_s;
  return face;
}

[[nodiscard]] py::object ModelValue(const FlightForecast::Model& model, const std::string& name) {
  const PilotMotion& m = model.motion;
  const std::pair<const char*, double> values[] = {
      {"time_s", model.time_s},      {"north_m", m.north_m},          {"east_m", m.east_m},
      {"altitude_m", m.altitude_m},  {"north_mps", m.north_mps},      {"east_mps", m.east_mps},
      {"climb_mps", m.climb_mps},    {"heading_rad", m.heading_rad},  {"yaw_radps", model.yaw_radps},
      {"accel_n", m.accel_north_mps2}, {"accel_e", m.accel_east_mps2}};
  for (const auto& [known, value] : values) {
    if (name == known) return py::float_(value);
  }
  if (name == "pilot") return py::cast(model.pilot);
  throw py::key_error(name);
}

[[nodiscard]] py::list PathOf(const FlightForecast& forecast, const py::object& state, const py::function& command,
                              const py::object& previous, const PilotLayer* pilot, double horizon_s, double interval_s,
                              double step_s) {
  bool first = true;
  const auto ask = [&](const AircraftState& ahead) {
    // The first question is of the state that Python gave, with everything else it holds.
    return CommandFrom(command(std::exchange(first, false) ? state : py::object(DictOf(ahead))));
  };
  const std::optional<AircraftState> now = StateIf(state), before = StateIf(previous);
  if (!now) throw py::type_error("a forecast starts from a state");
  py::list rows;
  for (const FlightForecast::Point& point :
       forecast.Path(*now, ask, before ? &*before : nullptr, pilot, {horizon_s, interval_s, step_s})) {
    py::list row(4);
    row[0] = point.north_m;
    row[1] = point.east_m;
    row[2] = point.altitude_m;
    row[3] = point.heading_deg;
    rows.append(std::move(row));
  }
  return rows;
}

}  // namespace

AERODT_PYTHON_BINDING(flight_forecast, "velocity_runtime") {
  module.attr("HEADING_LEAD_RAD") = kHeadingLeadRad;
  module.attr("GRAVITY_MPS2") = kGravityMps2;

  py::class_<PilotLayer, std::shared_ptr<PilotLayer>>(module, "PilotLayer", "What the native pilot layer has in hand.")
      .def(py::init([](const py::object& response, double heading_rad) {
             return std::make_shared<PilotLayer>(ResponseFrom(response), heading_rad);
           }),
           py::arg("response"), py::arg("heading_rad") = 0.0)
      .def("reset", &PilotLayer::Reset, py::arg("heading_rad"))
      .def("copy", [](const PilotLayer& layer) { return std::make_shared<PilotLayer>(layer); })
      .def(
          "shape",
          [](PilotLayer& layer, const py::object& request, const py::object& motion, double dt) {
            const VelocityGoal goal = layer.Shape(CommandFrom(request), MotionFrom(motion), dt);
            return py::make_tuple(goal.north_mps, goal.east_mps, goal.climb_mps);
          },
          py::arg("request"), py::arg("motion"), py::arg("dt"))
      .def(
          "follow",
          [](PilotLayer& layer, const py::object& request, const py::dict& previous, const py::dict& state, int steps) {
            layer.Follow(CommandFrom(request), VelocityStateFrom(previous), VelocityStateFrom(state), steps);
          },
          py::arg("request"), py::arg("previous"), py::arg("state"), py::arg("steps") = 4)
      .def_readwrite("command_n", &PilotLayer::command_north_mps)
      .def_readwrite("command_e", &PilotLayer::command_east_mps)
      .def_readwrite("command_climb", &PilotLayer::command_climb_mps)
      .def_readwrite("command_yaw", &PilotLayer::command_yaw_radps)
      .def_readwrite("target_heading", &PilotLayer::target_heading_rad)
      .def_readwrite("hold_altitude", &PilotLayer::hold_altitude_m)
      .def_property_readonly("hover", [](const PilotLayer& layer) {
        return layer.hover ? py::object(py::make_tuple(layer.hover->north_m, layer.hover->east_m)) : py::object(py::none());
      });

  py::class_<FlightForecast::Model>(module, "ForecastModel", "The forecast flight at one moment; its values by name.")
      .def("__getitem__", &ModelValue, py::arg("name"));

  py::class_<FlightForecast>(module, "FlightForecast", "The response model of one airframe in one wind (flight_forecast.hpp).")
      .def(py::init([](const py::object& response, const py::object& wind_ned_mps) {
             const Items wind(wind_ned_mps);
             if (wind.Size() < 2) throw py::index_error("a wind has a part north and one east");
             return FlightForecast(ResponseFrom(response), {Real(wind[0]), Real(wind[1]), 0.0});
           }),
           py::arg("response"), py::arg("wind_ned_mps") = py::make_tuple(0.0, 0.0, 0.0))
      .def_property_readonly(
          "wind", [](const FlightForecast& forecast) { return py::make_tuple(forecast.WindNorthMps(), forecast.WindEastMps()); })
      .def(
          "start",
          [](const FlightForecast& forecast, const py::dict& state, const py::object& previous, const PilotLayer* pilot) {
            const std::optional<AircraftState> before = StateIf(previous);
            return forecast.Start(VelocityStateFrom(state), before ? &*before : nullptr, pilot);
          },
          py::arg("state"), py::arg("previous") = py::none(), py::arg("pilot") = py::none())
      .def(
          "advance",
          [](const FlightForecast& forecast, const py::object& model, const py::object& request, double dt) {
            forecast.Advance(model.cast<FlightForecast::Model&>(), CommandFrom(request), dt);
            return model;
          },
          py::arg("model"), py::arg("request"), py::arg("dt"))
      .def_static(
          "observed", [](const FlightForecast::Model& model) { return DictOf(FlightForecast::Observed(model)); },
          py::arg("model"))
      .def("path", &PathOf, py::arg("state"), py::arg("command"), py::kw_only(), py::arg("previous") = py::none(),
           py::arg("pilot") = py::none(), py::arg("horizon_s") = 5.0, py::arg("interval_s") = .25, py::arg("step_s") = .05);
}

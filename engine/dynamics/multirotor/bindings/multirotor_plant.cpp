// The plant as Python knows it: the state as one array, loads and telemetry as dicts of arrays. plant.py adds what is
// Python's own: reading the package, FlightState.
#include "aerodt/engine/dynamics/multirotor/multirotor_plant.hpp"

#include <algorithm>
#include <array>
#include <memory>
#include <optional>
#include <span>
#include <stdexcept>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/number_arrays.hpp"
#include "rotor_numbers.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::engine::dynamics::multirotor;
using aerodt::foundation::math::Vector3;

namespace {

using Three = std::array<double, 3>;
constexpr std::size_t kBody = 13;  // position, velocity, quaternion and body rates stand before the rotor speeds

[[nodiscard]] Vector3 VectorFrom(const Three& v) { return {v[0], v[1], v[2]}; }
[[nodiscard]] py::tuple TupleFace(const Vector3& v) { return py::make_tuple(v.x, v.y, v.z); }
// The same as numpy's numbers, which flow, loads and telemetry have always answered with. The runtime adds some of them up,
// and Python's sum() corrects the rounding of its own floats but not of these.
[[nodiscard]] py::tuple NumpyTuple(double x, double y, double z) { return py::tuple(NewArray(Three{x, y, z})); }
[[nodiscard]] py::tuple NumpyTuple(const Vector3& v) { return NumpyTuple(v.x, v.y, v.z); }

[[nodiscard]] py::array_t<bool> FlagArray(const std::vector<bool>& flags) {
  py::array_t<bool> values(static_cast<py::ssize_t>(flags.size()));
  std::copy(flags.begin(), flags.end(), values.mutable_data());
  return values;
}

[[nodiscard]] NumberArray StateArray(const MultirotorState& state) {
  NumberArray values(static_cast<py::ssize_t>(kBody + state.rotor_speeds_radps.size()));
  const auto& [position, velocity, q, rates, speeds] = state;
  const std::array<double, kBody> body{position.x, position.y, position.z, velocity.x, velocity.y, velocity.z, q.w,
                                       q.x,        q.y,        q.z,        rates.x,    rates.y,    rates.z};
  std::copy(speeds.begin(), speeds.end(), std::copy(body.begin(), body.end(), values.mutable_data()));
  return values;
}
[[nodiscard]] MultirotorState StateFrom(const MultirotorPlant& plant, const NumberArray& given) {
  const std::span<const double> x = Numbers(given);
  if (x.size() != kBody + plant.RotorCount())
    throw std::invalid_argument("the state has 13 numbers and the speed of each rotor");
  return {.position_ned_m = {x[0], x[1], x[2]},
          .velocity_ned_mps = {x[3], x[4], x[5]},
          .attitude = {x[6], x[7], x[8], x[9]},
          .rates_radps = {x[10], x[11], x[12]},
          .rotor_speeds_radps = {x.begin() + kBody, x.end()}};
}

[[nodiscard]] py::tuple FlowFace(const MultirotorPlant& plant, const std::optional<NumberArray>& x) {
  MultirotorFlow flow;
  if (x)
    plant.ReadFlow(StateFrom(plant, *x), flow);
  else
    plant.ReadFlow(flow);
  const auto row = [&](int i) { return NumpyTuple(flow.body_to_ned(i, 0), flow.body_to_ned(i, 1), flow.body_to_ned(i, 2)); };
  return py::make_tuple(py::make_tuple(row(0), row(1), row(2)), NumpyTuple(flow.air_body_mps), NewArray(flow.axial_mps),
                        NewArray(flow.edge_mps));
}

[[nodiscard]] py::dict LoadsFace(MultirotorPlant& plant) {
  using namespace py::literals;
  const MultirotorLoads& loads = plant.Loads();
  return py::dict("thrust"_a = NewArray(loads.thrust_n), "torque"_a = NewArray(loads.torque_nm),
                  "motor"_a = NewArray(loads.motor_torque_nm), "axial"_a = NewArray(loads.flow.axial_mps),
                  "edge"_a = NewArray(loads.flow.edge_mps), "induced"_a = NewArray(loads.induced_mps),
                  "contact"_a = loads.contact_n, "download"_a = loads.download_n, "drag"_a = NumpyTuple(loads.drag_body_n),
                  "power"_a = loads.bus_power_w, "accel"_a = NumpyTuple(loads.acceleration_ned_mps2));
}

[[nodiscard]] py::dict TelemetryFace(MultirotorPlant& plant) {
  using namespace py::literals;
  const MultirotorTelemetry telemetry = plant.Telemetry();
  const MultirotorLoads& loads = plant.Loads();
  const Battery& pack = plant.Pack();
  const BatteryState& now = pack.State();
  const py::dict battery("soc"_a = now.soc, "voltage_v"_a = now.voltage_v, "ocv_v"_a = pack.OpenCircuitVoltage(),
                         "current_a"_a = now.current_a, "power_w"_a = now.power_w, "energy_wh"_a = now.energy_wh,
                         "charge_ah"_a = now.charge_ah, "cell_v"_a = pack.CellVoltage(), "enabled"_a = pack.Enabled());
  return py::dict(
      "rotor_speed_radps"_a = NewArray(plant.Motion().rotor_speeds_radps), "rotor_rpm"_a = NewArray(telemetry.rotor_rpm),
      "target_rpm"_a = NewArray(telemetry.target_rpm), "thrust_n"_a = NewArray(loads.thrust_n),
      "aero_torque_nm"_a = NewArray(loads.torque_nm), "motor_torque_nm"_a = NewArray(loads.motor_torque_nm),
      "motor_bus_power_w"_a = NewArray(telemetry.motor_bus_power_w), "axial_inflow_mps"_a = NewArray(loads.flow.axial_mps),
      "edgewise_mps"_a = NewArray(loads.flow.edge_mps), "induced_mps"_a = NewArray(loads.induced_mps),
      "failed"_a = FlagArray(plant.FailedRotors()), "seized"_a = FlagArray(plant.SeizedRotors()),
      "thrust_total_n"_a = telemetry.thrust_total_n, "download_n"_a = loads.download_n,
      "airframe_drag_body_n"_a = NumpyTuple(loads.drag_body_n), "contact_normal_n"_a = loads.contact_n,
      "accel_ned_mps2"_a = NumpyTuple(loads.acceleration_ned_mps2), "battery"_a = battery);
}

void StepUnder(MultirotorPlant& plant, const py::object& controls) {
  if (!controls.is_none()) {
    const py::object speeds = py::hasattr(controls, "get") ? controls.attr("get")("rotor_speed_radps") : controls;
    if (!speeds.is_none()) plant.Command(Numbers(NumberArray(speeds)));
  }
  plant.Step();
}

}  // namespace

AERODT_PYTHON_BINDING(multirotor_plant, "multirotor_airframe", "multirotor_battery") {
  using py::arg;
  module.attr("ENGINE_ID") = kMultirotorEngineId;
  constexpr Three kStill{0.0, 0.0, 0.0};
  py::class_<MultirotorPlant, std::shared_ptr<MultirotorPlant>>(module, "MultirotorPlant")
      .def(py::init([](std::shared_ptr<Airframe> airframe, double step_s, const Battery& battery) {
             return std::make_shared<MultirotorPlant>(std::move(airframe), step_s, battery);
           }),
           arg("airframe").none(false), arg("dt"), arg("battery"),
           py::keep_alive<1, 2>())  // the airframe Python knows, not a second face
      .def(
          "reset",
          [](MultirotorPlant& plant, double altitude_m, double north_m, double east_m, double heading_deg,
             const Three& velocity_ned_mps, const Three& wind_ned_mps, double soc, double rho,
             const std::optional<NumberArray>& rotor_speed_radps) {
            MultirotorStart start{.altitude_m = altitude_m,
                                  .north_m = north_m,
                                  .east_m = east_m,
                                  .heading_deg = heading_deg,
                                  .velocity_ned_mps = VectorFrom(velocity_ned_mps),
                                  .wind_ned_mps = VectorFrom(wind_ned_mps),
                                  .soc = soc,
                                  .density_kgm3 = rho,
                                  .rotor_speeds_radps = std::nullopt};
            if (rotor_speed_radps) {
              const auto speeds = Numbers(*rotor_speed_radps);
              start.rotor_speeds_radps.emplace(speeds.begin(), speeds.end());
            }
            plant.Reset(start);
          },
          py::kw_only(), arg("altitude_m") = 0.0, arg("north_m") = 0.0, arg("east_m") = 0.0, arg("heading_deg") = 0.0,
          arg("velocity_ned_mps") = kStill, arg("wind_ned_mps") = kStill, arg("soc") = 1.0, arg("rho") = kSeaLevelDensityKgm3,
          arg("rotor_speed_radps") = py::none(),
          R"(On the skids at rest (altitude 0) or airborne with the rotors at the speeds that hold the weight.
`altitude_m`: skid bottoms above the ground.)")
      .def(
          "set_wind",
          [](MultirotorPlant& plant, const NumberArray& wind_ned_mps) {
            if (wind_ned_mps.size() != 3) throw std::invalid_argument(kThreeWindsNeeded);
            const double* wind = wind_ned_mps.data();
            plant.SetWind({wind[0], wind[1], wind[2]});
          },
          arg("wind_ned_mps"))
      .def(
          "set_failed_rotors",
          [](MultirotorPlant& plant, const py::iterable& rotors, bool seized) {
            plant.SetFailedRotors(RotorNumbers(rotors, plant.RotorCount()), seized);
          },
          arg("rotors"), py::kw_only(), arg("seized") = false,
          R"(Stop the motors of these rotors (indices; empty to repair them all). A failed motor leaves its rotor to run
down on its own drag; `seized` stops the rotor at once (a seized bearing, a lost blade): its thrust is gone
in an instant and its spin's angular momentum passes to the body.)")
      .def("step", &StepUnder, arg("controls") = py::none(),
           "One step of `dt`. `controls`: {'rotor_speed_radps': [...]} or the speeds themselves; none keeps the last ones.")
      .def("flow", &FlowFace, arg("x") = py::none(),
           R"(The rotation from body to NED, the velocity through the air in the body frame, and the axial and edgewise air
speed at each hub (m/s): positive axial is the hub moving along its thrust axis.)")
      .def("loads", &LoadsFace,
           R"(The loads recorded at the start of the last step (thrust, torque, motor torque, inflow, contact, download,
drag, bus power, acceleration), worked out for the present state if no step has been taken.)")
      .def("telemetry", &TelemetryFace,
           R"(Rotor by rotor, the battery and the totals, at the start of the last step (the loads of the present state
if no step has been taken).)")
      .def("_state",
           [](const MultirotorPlant& plant) {
             const auto state = plant.State();
             return py::make_tuple(state.time_s, TupleFace(state.position_ned_m), TupleFace(state.velocity_ned_mps),
                                   TupleFace(state.velocity_body_mps), TupleFace(state.attitude_rad),
                                   TupleFace(state.rates_radps), state.airspeed_mps, state.alpha_rad, state.beta_rad,
                                   state.on_ground);
           })
      .def_property_readonly("airframe",
                             [](const MultirotorPlant& plant) { return std::const_pointer_cast<Airframe>(plant.Aircraft()); })
      .def_property_readonly(
          "battery", [](MultirotorPlant& plant) -> Battery& { return plant.Pack(); },
          py::return_value_policy::reference_internal)
      .def_property_readonly("bus_v", [](const MultirotorPlant& plant) { return plant.Pack().State().voltage_v; })
      .def_property_readonly("n", &MultirotorPlant::RotorCount)
      .def_property_readonly("vertical", &MultirotorPlant::VerticalAxes)
      .def_property_readonly("attitude", [](const MultirotorPlant& plant) { return TupleFace(plant.Attitude()); })
      .def_property_readonly("on_ground", &MultirotorPlant::OnGround)
      .def_property_readonly("wind", [](const MultirotorPlant& plant) { return TupleFace(plant.Wind()); })
      .def_property_readonly("failed", [](const MultirotorPlant& plant) { return Locked(FlagArray(plant.FailedRotors())); })
      .def_property_readonly("seized", [](const MultirotorPlant& plant) { return Locked(FlagArray(plant.SeizedRotors())); })
      .def_property("dt", &MultirotorPlant::StepSeconds, &MultirotorPlant::SetStepSeconds)
      .def_property("time_s", &MultirotorPlant::Time, &MultirotorPlant::SetTime)
      .def_property("rho", &MultirotorPlant::Density, &MultirotorPlant::SetDensity)
      .def_property(
          "targets", [](const MultirotorPlant& plant) { return Locked(NewArray(plant.Targets())); },
          [](MultirotorPlant& plant, const NumberArray& speeds) { plant.SetTargets(Numbers(speeds)); })
      .def_property(
          "x", [](const MultirotorPlant& plant) { return Locked(StateArray(plant.Motion())); },
          [](MultirotorPlant& plant, const NumberArray& x) { plant.SetMotion(StateFrom(plant, x)); },
          "Position and velocity (NED), quaternion (body to NED), body rates and rotor speeds. Assign it as a whole.");
}

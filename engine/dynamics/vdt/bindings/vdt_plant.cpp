#include "aerodt/engine/dynamics/vdt/vdt_plant.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <filesystem>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "vdt_databases.hpp"

namespace vdt = aerodt::engine::dynamics::vdt;

namespace {

using aerodt::foundation::geodesy::Geodetic;
using aerodt::foundation::math::Vector3;
using Three = std::array<double, 3>;

// Where a command goes. Throws std::invalid_argument for a name no actuator has.
void Command(vdt::ActuatorCommands& commands, const std::string& name, double value) {
  constexpr std::array<std::string_view, 3> kSurfaces{"ail", "lrv", "rrv"};
  for (std::size_t i = 0; i < kSurfaces.size(); ++i) {
    if (name == kSurfaces[i]) commands.surfaces_deg[i] = value;
  }
  const auto numbered = [&](std::string_view stem, std::size_t& index) {
    if (name.size() != stem.size() + 1 || !name.starts_with(stem) || name.back() < '1' || name.back() > '4') return false;
    index = static_cast<std::size_t>(name.back() - '1');
    return true;
  };
  std::size_t i = 0;
  if (name == "tilt_L") {
    commands.tilt_deg.left = value;
  } else if (name == "tilt_R") {
    commands.tilt_deg.right = value;
  } else if (name == "prop_pitch") {
    commands.shared_blade_pitch_deg = value;
  } else if (numbered("throttle", i)) {
    commands.throttle[i] = value;
  } else if (numbered("prop_pitch", i)) {
    commands.blade_pitch_deg[i] = value;
  } else if (name != "ail" && name != "lrv" && name != "rrv") {
    throw std::invalid_argument(name);
  }
}

[[nodiscard]] py::tuple TupleOf(const Vector3& value) { return py::make_tuple(value.x, value.y, value.z); }

// The blackboard of the delivery: groups of readings, those of the rotors one level deeper.
[[nodiscard]] py::dict BlackboardOf(const vdt::Plant& plant) {
  py::dict board;
  plant.Dynamics().ForEachReading([&](std::string_view group, std::string_view name, const auto& value) {
    py::dict place = board;
    for (std::size_t from = 0; from < group.size();) {
      const std::size_t to = std::min(group.find('/', from), group.size());
      const py::str key(group.data() + from, to - from);
      if (!place.contains(key)) place[key] = py::dict();
      place = place[key].cast<py::dict>();
      from = to + 1;
    }
    place[py::str(name.data(), name.size())] = value;
  });
  return board;
}

// Time, position, velocity over the ground and in the body, attitude, rates, airspeed, both angles of the air, on the ground.
[[nodiscard]] py::tuple StateOf(const vdt::Plant& plant) {
  using aerodt::foundation::numeric::Radians;
  const vdt::RigidBodyReadings& now = plant.Dynamics().Body().Readings();
  return py::make_tuple(now.time_s, TupleOf(now.motion.position_ned_m), TupleOf(now.velocity_ned_mps),
                        TupleOf(now.motion.velocity_body_mps), TupleOf(now.motion.attitude_rad),
                        TupleOf(now.motion.rates_radps), now.airspeed_mps, Radians(now.alpha_deg), Radians(now.beta_deg),
                        now.last_stage.on_wheels);
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_plant) {
  py::class_<vdt::Plant, std::shared_ptr<vdt::Plant>>(module, "Plant")
      .def(py::init([](const std::string& folder, const std::string& id, double dt, bool centre_on_rotors,
                       std::optional<int> drive_substeps, std::optional<int> ground_substeps) {
             return std::make_shared<vdt::Plant>(
                 vdt::DatabaseIn(folder, id, centre_on_rotors),
                 vdt::PlantClocks{.step_s = dt, .electrical_steps = drive_substeps, .ground_steps = ground_substeps});
           }),
           py::arg("folder"), py::arg("id"), py::kw_only(), py::arg("dt"), py::arg("centre_on_rotors"),
           py::arg("drive_substeps"), py::arg("ground_substeps"), "None for a number of substeps: as many as it takes.")
      .def("reset", [](vdt::Plant& plant, double altitude_m, double north_m, double east_m, double heading_deg,
                       std::optional<double> soc, const Three& wind, const std::optional<Three>& home) {
             plant.Reset({.altitude_m = altitude_m,
                          .north_m = north_m,
                          .east_m = east_m,
                          .heading_deg = heading_deg,
                          .charge = soc,
                          .wind_ned_mps = {wind[0], wind[1], wind[2]},
                          .home = home ? std::optional(Geodetic{(*home)[0], (*home)[1], (*home)[2]}) : std::nullopt});
           }, py::kw_only(), py::arg("altitude_m") = 0.0, py::arg("north_m") = 0.0, py::arg("east_m") = 0.0,
           py::arg("heading_deg") = 0.0, py::arg("soc") = py::none(), py::arg("wind_ned_mps") = Three{},
           py::arg("home") = py::none())
      .def("set_wind", [](vdt::Plant& plant, const Three& ned) { plant.SetWind({ned[0], ned[1], ned[2]}); }, py::arg("ned_mps"))
      .def("use_hub_flow", &vdt::Plant::UseHubFlow, py::arg("reach_m"), py::arg("rotor_diameter_m"))
      .def("use_rate_axis_blend", [](vdt::Plant& plant, double low_deg, double high_deg) {
             plant.Dynamics().Body().SetRateAxisBlend(vdt::RateAxisBlend{low_deg, high_deg});
           }, py::arg("low_deg"), py::arg("high_deg"))
      .def("step", [](vdt::Plant& plant, const std::optional<py::dict>& controls) {
             vdt::ActuatorCommands commands = plant.Commands();
             if (controls) {
               for (const auto& [name, value] : *controls) Command(commands, name.cast<std::string>(), value.cast<double>());
             }
             plant.Step(commands);
           }, py::arg("controls") = py::none())
      .def("near_ground", &vdt::Plant::NearGround)
      .def("telemetry", &BlackboardOf, "The blackboard of the delivery as it stands after the last step.")
      .def("_state", &StateOf)
      .def_property_readonly("aircraft_id", [](const vdt::Plant& plant) { return plant.Aircraft().id; })
      .def_property_readonly("dt", &vdt::Plant::StepSeconds)
      .def_property_readonly("time_s", &vdt::Plant::TimeS)
      .def_property_readonly("wind", [](const vdt::Plant& plant) { return TupleOf(plant.Dynamics().Body().Wind()); })
      .def_property_readonly("drive_substeps", &vdt::Plant::ElectricalSteps)
      .def_property_readonly("ground_substeps", &vdt::Plant::GroundSteps)
      .def_property_readonly("ground_drive_substeps", &vdt::Plant::ElectricalStepsNearGround)
      .def_property_readonly("ground_forces", &vdt::Plant::GroundForcesN)
      .def_property_readonly("ground_gains", &vdt::Plant::GroundGains);
}

// The database of an aircraft, the harness by itself, and all rotors on their battery, for the comparison with the
// delivery. Flights do not use this module.

#include "aerodt/engine/dynamics/vdt/vdt_aircraft.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <filesystem>
#include <iterator>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <variant>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_harness.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_powertrain.hpp"
#include "as_dict.hpp"

namespace vdt = aerodt::engine::dynamics::vdt;

namespace {

using aerodt::foundation::math::Vector3;

[[nodiscard]] py::tuple AsTuple(const Vector3& value) { return py::make_tuple(value.x, value.y, value.z); }

[[nodiscard]] py::dict AsRecord(const vdt::RotorInstallation& rotor) {
  using namespace pybind11::literals;
  return py::dict("id"_a = rotor.id, "pmsm"_a = rotor.drive->kind == vdt::MotorKind::kPmsm,
                  "motor"_a = rotor.drive->motor.Text("name"), "inverter"_a = rotor.drive->inverter.Text("name"),
                  "propeller"_a = rotor.drive->propeller.Text("name"), "direction"_a = rotor.direction,
                  "station_m"_a = AsTuple(rotor.station_m), "pitch_deg"_a = rotor.pitch_deg, "roll_deg"_a = rotor.roll_deg,
                  "yaw_deg"_a = rotor.yaw_deg, "throttle_actuator"_a = rotor.throttle_actuator, "tiltable"_a = rotor.tiltable,
                  "tilt_actuator"_a = rotor.tilt_actuator, "hover_pitch_deg"_a = rotor.hover_pitch_deg,
                  "cruise_pitch_deg"_a = rotor.cruise_pitch_deg, "runs_in_hover"_a = rotor.runs_in_hover,
                  "runs_in_cruise"_a = rotor.runs_in_cruise);
}

[[nodiscard]] py::dict AsRecord(const vdt::LandingGear& wheel) {
  using namespace pybind11::literals;
  return py::dict("name"_a = wheel.name, "position_body_m"_a = AsTuple(wheel.position_body_m),
                  "spring_n_per_m"_a = wheel.spring_n_per_m,
                  "compression_damping_n_s_per_m"_a = wheel.compression_damping_n_s_per_m,
                  "rebound_damping_n_s_per_m"_a = wheel.rebound_damping_n_s_per_m, "static_friction"_a = wheel.static_friction,
                  "dynamic_friction"_a = wheel.dynamic_friction);
}

[[nodiscard]] py::dict AsRecord(const vdt::AircraftDatabase& aircraft) {
  using namespace pybind11::literals;
  py::list rotors;
  py::list wheels;
  for (const vdt::RotorInstallation& rotor : aircraft.rotors) rotors.append(AsRecord(rotor));
  for (const vdt::LandingGear& wheel : aircraft.wheels) wheels.append(AsRecord(wheel));
  const vdt::MassProperties& mass = aircraft.mass;
  return py::dict("id"_a = aircraft.id, "mass_kg"_a = mass.mass_kg,
                  "inertia_kg_m2"_a = py::make_tuple(mass.inertia_xx_kg_m2, mass.inertia_yy_kg_m2, mass.inertia_zz_kg_m2,
                                                     mass.inertia_xz_kg_m2),
                  "centre_of_gravity_m"_a = AsTuple(aircraft.centre_of_gravity_m), "rotors"_a = rotors,
                  "battery"_a = aircraft.battery.has_value(), "wheels"_a = wheels);
}

// Throttle, inflow, pitch of the thrust axis, blade pitch.
using Command = std::tuple<double, double, std::optional<double>, std::optional<double>>;

[[nodiscard]] std::vector<vdt::RotorCommand> CommandsFrom(const std::vector<Command>& commands) {
  std::vector<vdt::RotorCommand> result;
  std::transform(commands.begin(), commands.end(), std::back_inserter(result), [](const Command& command) {
    const auto& [throttle, inflow_mps, pitch_deg, blade_pitch_deg] = command;
    return vdt::RotorCommand{throttle, inflow_mps, pitch_deg, blade_pitch_deg};
  });
  return result;
}

[[nodiscard]] vdt::Battery& BatteryOf(vdt::Powertrain& powertrain) {
  if (vdt::Battery* const battery = powertrain.SharedBattery()) return *battery;
  throw std::invalid_argument("an aircraft without a battery");
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_aircraft) {
  py::class_<vdt::AircraftDatabase, std::shared_ptr<vdt::AircraftDatabase>>(module, "AircraftDatabase")
      .def_static("read", [](const std::string& folder, const std::string& id) {
        return vdt::AircraftDatabase::Read(std::filesystem::path(std::u8string(folder.begin(), folder.end())), id);
      }, py::arg("folder"), py::arg("id") = "")
      .def("move_centre_of_gravity_to_rotors", &vdt::AircraftDatabase::MoveCentreOfGravityToRotors)
      .def("values", [](const vdt::AircraftDatabase& aircraft) { return AsRecord(aircraft); });

  py::class_<vdt::Harness>(module, "Harness")
      .def(py::init<>())
      .def("set_time_step", &vdt::Harness::SetTimeStep, py::arg("seconds"))
      .def("initialize", &vdt::Harness::Initialize)
      .def("run", &vdt::Harness::Run, py::arg("source_voltage_v"), py::arg("motor_current_a"),
           py::arg("aux_current_a") = vdt::Harness::kStandingCurrentA)
      .def("voltage_behind", &vdt::Harness::VoltageBehind, py::arg("source_voltage_v"))
      .def("readings", [](const vdt::Harness& harness) {
        return vdt::AsDict(vdt::PowerReadings{harness.Readings(), harness.AvionicsSupply()});
      });

  py::class_<vdt::Powertrain>(module, "Powertrain")
      .def(py::init([](const vdt::AircraftDatabase& aircraft, double time_step_s) {
        return vdt::Powertrain(std::make_shared<const vdt::AircraftDatabase>(aircraft), time_step_s);
      }), py::arg("aircraft"), py::arg("time_step_s"))
      .def("set_time_step", &vdt::Powertrain::SetTimeStep, py::arg("seconds"))
      .def("set_initial_charge", &vdt::Powertrain::SetInitialCharge, py::arg("charge"))
      .def("initialize", [](vdt::Powertrain& powertrain, const std::vector<std::array<double, 4>>& starts) {
        std::vector<vdt::ChannelStart> channels;
        for (const auto& [speed_rpm, current_a, angle_rad, converter_current_a] : starts) {
          channels.push_back({speed_rpm, current_a, angle_rad, converter_current_a});
        }
        powertrain.Initialize(channels);
      }, py::arg("starts") = std::vector<std::array<double, 4>>{},
         "`starts`: speed (rpm), motor current, angle (rad) and converter current of each rotor.")
      .def("run", [](vdt::Powertrain& powertrain, const std::vector<Command>& commands, double density_kg_m3,
                     double kinematic_viscosity_m2_s, double servo_current_a, int steps) {
        const std::vector<vdt::RotorCommand> rotors = CommandsFrom(commands);
        vdt::Environment environment;
        environment.density_kg_m3 = density_kg_m3;
        environment.kinematic_viscosity_m2_s = kinematic_viscosity_m2_s;
        for (int step = 0; step < steps; ++step) powertrain.Run(rotors, environment, servo_current_a);
        const vdt::BodyLoads loads = powertrain.LoadsAt(rotors);
        return py::make_tuple(AsTuple(loads.force_body_n), AsTuple(loads.moment_body_nm));
      }, py::arg("commands"), py::arg("density_kg_m3"), py::arg("kinematic_viscosity_m2_s"), py::arg("servo_current_a") = 0.0,
         py::arg("steps") = 1, "Force and moment after `steps` steps with the same commands.")
      .def_property("charge", [](vdt::Powertrain& powertrain) { return BatteryOf(powertrain).Charge(); },
                    [](vdt::Powertrain& powertrain, double charge) { BatteryOf(powertrain).SetCharge(charge); })
      .def("battery", [](const vdt::Powertrain& powertrain) {
        return powertrain.SharedBattery() ? vdt::AsDict(powertrain.SharedBattery()->Readings()) : py::dict();
      })
      .def("power", [](const vdt::Powertrain& powertrain) { return vdt::AsDict(powertrain.PowerNow()); })
      .def("rotors", [](const vdt::Powertrain& powertrain) {
        py::list rotors;
        for (const vdt::MotorChannel& channel : powertrain.Channels()) {
          py::dict readings;
          std::visit([&](const auto& kind) {
            kind.ForEachReading([&](std::string_view part, std::string_view name, const auto& value) {
              readings[py::str(std::string(part) + "_" + std::string(name))] = value;
            });
          }, channel);
          rotors.append(readings);
        }
        return rotors;
      });
}

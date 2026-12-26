// A whole aircraft in flight, for the comparison with the delivery. Flights do not use this module.

#include "aerodt/engine/dynamics/vdt/vdt_flight_dynamics.hpp"

#include <array>
#include <cstddef>
#include <filesystem>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"

namespace vdt = aerodt::engine::dynamics::vdt;

namespace {

using aerodt::foundation::math::Vector3;
using Three = std::array<double, 3>;
using Four = std::array<double, vdt::kRotorActuators>;

[[nodiscard]] vdt::FlightDynamics FlightOf(const std::string& folder, double step_s, bool centre_on_rotors) {
  const std::filesystem::path database(std::u8string(folder.begin(), folder.end()));
  vdt::AircraftDatabase aircraft = vdt::AircraftDatabase::Read(database);
  if (centre_on_rotors) aircraft.MoveCentreOfGravityToRotors();
  return {std::make_shared<const vdt::AircraftDatabase>(std::move(aircraft)),
          std::make_shared<const vdt::Aerodynamics>(vdt::Aerodynamics::Read(database)), step_s,
          vdt::FlightStart::FromCsv(vdt::ReadDataFile(database / "0_initial.csv"))};
}

// The motion in the order of the delivery: u v w, p q r, roll pitch yaw, x y z.
[[nodiscard]] std::vector<double> MotionOf(const vdt::FlightDynamics& flight) {
  std::vector<double> values;
  flight.Body().Readings().motion.ForEach([&](std::string_view, double value) { values.push_back(value); });
  return values;
}

[[nodiscard]] py::dict ReadingsOf(const vdt::FlightDynamics& flight) {
  py::dict groups;
  flight.ForEachReading([&](std::string_view group, std::string_view name, const auto& value) {
    const py::str key(group.data(), group.size());
    if (!groups.contains(key)) groups[key] = py::dict();
    groups[key][py::str(name.data(), name.size())] = value;
  });
  return groups;
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_flight_dynamics) {
  py::class_<vdt::FlightDynamics>(module, "FlightDynamics")
      .def(py::init(&FlightOf), py::arg("folder"), py::arg("step_s"), py::arg("centre_on_rotors") = false,
           "At the start that 0_initial.csv in the folder of the aircraft names.")
      .def("initialize", [](vdt::FlightDynamics& flight, const std::array<double, 12>& s, const Three& origin,
                            const std::vector<std::array<double, 4>>& starts) {
        std::vector<vdt::ChannelStart> rotors;
        for (const auto& [speed_rpm, current_a, angle_rad, converter_current_a] : starts) {
          rotors.push_back({speed_rpm, current_a, angle_rad, converter_current_a});
        }
        flight.Initialize({{{s[0], s[1], s[2]}, {s[3], s[4], s[5]}, {s[6], s[7], s[8]}, {s[9], s[10], s[11]}},
                           {origin[0], origin[1], origin[2]}}, rotors);
      }, py::arg("motion"), py::arg("origin"), py::arg("rotors") = std::vector<std::array<double, 4>>{})
      .def("set_initial_charge", [](vdt::FlightDynamics& flight, double charge) {
        flight.Propulsion().SetInitialCharge(charge);
      }, py::arg("charge"))
      .def("set_steps", [](vdt::FlightDynamics& flight, double body_s, double electrical_s) {
        flight.Body().SetStepSeconds(body_s);
        flight.Propulsion().SetTimeStep(electrical_s);
      }, py::arg("body_s"), py::arg("electrical_s"))
      .def("set_wind", [](vdt::FlightDynamics& flight, const Three& ned) { flight.Body().SetWind({ned[0], ned[1], ned[2]}); },
           py::arg("ned_mps"))
      .def("set_commands", [](vdt::FlightDynamics& flight, const Four& throttle, const Three& surfaces_deg,
                              const std::pair<double, double>& tilt_deg,
                              const std::array<std::optional<double>, vdt::kRotorActuators>& blade_pitch_deg,
                              const std::optional<double>& shared_blade_pitch_deg) {
        flight.Body().SetCommands({.throttle = throttle,
                                   .surfaces_deg = surfaces_deg,
                                   .tilt_deg = {tilt_deg.first, tilt_deg.second},
                                   .blade_pitch_deg = blade_pitch_deg,
                                   .shared_blade_pitch_deg = shared_blade_pitch_deg});
      }, py::arg("throttle"), py::arg("surfaces_deg"), py::arg("tilt_deg"), py::arg("blade_pitch_deg"),
         py::arg("shared_blade_pitch_deg"))
      .def("step", [](vdt::FlightDynamics& flight, int electrical_steps) { flight.Step(electrical_steps); },
           py::arg("electrical_steps") = 1)
      .def("step_with", [](vdt::FlightDynamics& flight, int electrical_steps, const std::vector<double>& inflow_mps,
                           const Three& force_n, const Three& moment_nm) {
        flight.Step(
            electrical_steps,
            [&](const vdt::PropulsionConditions&, std::span<vdt::RotorCommand> rotors) {
              for (std::size_t i = 0; i < rotors.size(); ++i) rotors[i].inflow_mps = inflow_mps.at(i);
            },
            [&](const vdt::PropulsionConditions&, std::span<const vdt::RotorCommand>, vdt::BodyLoads& loads) {
              loads.force_body_n = loads.force_body_n + Vector3{force_n[0], force_n[1], force_n[2]};
              loads.moment_body_nm = loads.moment_body_nm + Vector3{moment_nm[0], moment_nm[1], moment_nm[2]};
            });
      }, py::arg("electrical_steps"), py::arg("inflow_mps"), py::arg("force_n"), py::arg("moment_nm"),
         "Each rotor in an inflow of its own, and a force and a moment beside those of the rotors.")
      .def("motion", &MotionOf)
      .def("readings", &ReadingsOf);
}

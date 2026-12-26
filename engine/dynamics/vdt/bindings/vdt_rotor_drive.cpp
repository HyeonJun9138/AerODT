// The drives of an aircraft of the delivery, for the comparison with their first version. The program itself uses them from
// C++.

#include "aerodt/engine/dynamics/vdt/vdt_rotor_drive.hpp"

#include <cstddef>
#include <string>

#include "aerodt/communication/python/binding.hpp"
#include "vdt_databases.hpp"

namespace vdt = aerodt::engine::dynamics::vdt;

AERODT_PYTHON_BINDING(vdt_rotor_drive) {
  using vdt::RotorDrive;
  py::class_<RotorDrive>(module, "RotorDrive")
      .def(py::init([](const std::string& folder, std::size_t rotor) {
             return RotorDrive(vdt::DatabaseIn(folder, {}, false).aircraft->rotors.at(rotor).drive);
           }), py::arg("folder"), py::arg("rotor"))
      .def("thrust", [](const RotorDrive& drive, double n, double speed, double pitch, double rho) {
             return drive.ThrustN(n, {speed, pitch, rho});
           })
      .def("load_torque", [](const RotorDrive& drive, double n, double speed, double pitch, double rho) {
             return drive.LoadTorqueNm(n, {speed, pitch, rho});
           })
      .def("current_for", [](const RotorDrive& drive, double n, double speed, double pitch, double rho) {
             return drive.CurrentA(n, {speed, pitch, rho});
           })
      .def("supply", &RotorDrive::SupplyV)
      .def("feedforward", [](const RotorDrive& drive, double n, double speed, double pitch, double rho, double bus_v) {
             return drive.Feedforward(n, {speed, pitch, rho}, bus_v);
           })
      .def("max_speed", [](const RotorDrive& drive, double speed, double pitch, double rho, double bus_v, double throttle) {
             return drive.MaxSpeedRps({speed, pitch, rho}, {bus_v, throttle});
           })
      .def("speed_for", [](const RotorDrive& drive, double thrust, double speed, double pitch, double rho, double top) {
             return drive.SpeedForRps(thrust, {speed, pitch, rho}, top);
           })
      .def("capacity", [](RotorDrive& drive, double speed, double pitch, double rho, double bus_v, double throttle) {
             return drive.CapacityN({speed, pitch, rho}, {bus_v, throttle});
           })
      .def("demand", [](RotorDrive& drive, double thrust, double speed, double pitch, double rho, double bus_v,
                        double throttle) { drive.Demand(thrust, {speed, pitch, rho}, {bus_v, throttle}); })
      .def("advance", [](RotorDrive& drive, double measured, double speed, double pitch, double rho, double bus_v,
                         double throttle, double dt) {
             return drive.Advance(measured, {speed, pitch, rho}, {bus_v, throttle}, dt);
           })
      .def("reset", &RotorDrive::Reset)
      .def_property_readonly("target_rps", &RotorDrive::TargetRps)
      .def_property_readonly("target_thrust", &RotorDrive::TargetThrustN)
      .def_property_readonly("throttle", &RotorDrive::Throttle)
      .def_property_readonly("limited", &RotorDrive::Limited);
  py::class_<vdt::PitchSchedule>(module, "PitchSchedule")
      .def(py::init<RotorDrive&, double, double, double>(), py::arg("drive"), py::arg("low"), py::arg("high"), py::arg("bus_v"))
      .def("at", &vdt::PitchSchedule::At, py::arg("speed"));
}

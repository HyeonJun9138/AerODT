#pragma once

// The aircraft and the log of a flight as a binding is handed them: one written in C++ as it is, or a Python object made into
// one.
//
//   module.def("fly", [](const py::object& runtime, const py::object& logger) {
//     Fly(VelocityRuntimeFrom(runtime), FlightLogFrom(logger));
//   });
//
// The binding names "velocity_runtime" among the submodules it needs.
//
// A Python aircraft has observe(), step(...) and close(), and as much of set_cruise, live_wind, set_wind, change_wind,
// step_camera_imu, wind_ned_mps, local_wind_ned_mps and wind_profile as its flight model offers. Its reports are dictionaries and reach the
// screen and the log with everything they hold. What goes wrong in it is passed on. These objects take Python's lock
// whenever they need it, so a flight may be flown without it.

#include <pybind11/pybind11.h>

#include <memory>

#include "aerodt/engine/contracts/flight_log.hpp"
#include "aerodt/engine/contracts/velocity_runtime.hpp"

namespace aerodt::communication::python {

[[nodiscard]] std::shared_ptr<engine::contracts::VelocityRuntime> VelocityRuntimeFrom(const pybind11::object& runtime);
// For a flight that follows the camera's inertial sensor.
[[nodiscard]] std::shared_ptr<engine::contracts::CameraDroneRuntime> CameraDroneRuntimeFrom(const pybind11::object& runtime);
[[nodiscard]] std::shared_ptr<engine::contracts::StickRuntime> StickRuntimeFrom(const pybind11::object& runtime);

// `log(event, message, data=...)` and `finish(status, error)`, as data/python/aerodt/data/run_logger.py has them. No log for
// None.
[[nodiscard]] std::shared_ptr<engine::contracts::FlightLog> FlightLogFrom(const pybind11::object& logger);

// What a flight reads of a report. A number the report does not have is NaN.
[[nodiscard]] engine::contracts::VelocityState VelocityStateFrom(const pybind11::dict& report);
[[nodiscard]] engine::contracts::StickState StickStateFrom(const pybind11::dict& report);

}  // namespace aerodt::communication::python

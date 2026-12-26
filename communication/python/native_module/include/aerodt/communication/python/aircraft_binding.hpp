#pragma once

// What every C++ aircraft of a flight offers to Python, whichever flight model it has:
//
//   py::class_<CivilDrone, CameraDroneRuntime, std::shared_ptr<CivilDrone>> type(module, "DroneRuntime");
//   type.def(py::init(...));
//   DefineAircraft(type);
//
// A report crosses as the dictionary the screen and the log know. The binding names "velocity_runtime" among the submodules it
// needs.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <memory>
#include <optional>
#include <vector>

#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/engine/contracts/velocity_runtime.hpp"

namespace aerodt::communication::python {

[[nodiscard]] inline pybind11::dict ReportOf(const engine::contracts::AircraftState& state) {
  DictWriter record;
  state.report->WriteTo(record);
  return record.Record();
}

[[nodiscard]] inline pybind11::tuple WindTuple(const engine::contracts::WindVelocity& wind) {
  return pybind11::make_tuple(wind[0], wind[1], wind[2]);
}

// Three numbers in a row, or nothing.
[[nodiscard]] inline std::optional<std::array<double, 3>> ThreeOf(const std::vector<double>& values) {
  if (values.size() != 3) return std::nullopt;
  return std::array<double, 3>{values[0], values[1], values[2]};
}

// observe, set_wind, live_wind, wind_ned_mps, close and `with`.
template <typename Aircraft, typename... Bases>
void DefineAircraft(pybind11::class_<Aircraft, Bases...>& type) {
  namespace py = pybind11;
  type.def("observe", [](Aircraft& self) { return ReportOf(self.Observe()); })
      .def(
          "set_wind", [](Aircraft& self, const engine::contracts::WindVelocity& velocity) { self.SetWind(velocity); },
          py::arg("velocity"))
      .def_property_readonly("live_wind", &Aircraft::HasLiveWind)
      .def_property_readonly("wind_ned_mps", [](const Aircraft& self) { return WindTuple(self.Wind()->ned_mps); })
      .def("close", &Aircraft::Close)
      .def("__enter__", [](const py::object& self) { return self; })
      .def("__exit__", [](Aircraft& self, const py::args&) { self.Close(); });
}

// The commands of an aircraft that takes a velocity.
template <typename Aircraft, typename... Bases>
void DefineVelocityCommands(pybind11::class_<Aircraft, Bases...>& type) {
  namespace py = pybind11;
  type.def(
          "step",
          [](Aircraft& self, double north_mps, double east_mps, double climb_mps, double yaw_rate_deg_s, double elapsed_s) {
            return ReportOf(self.Step({north_mps, east_mps, climb_mps, yaw_rate_deg_s}, elapsed_s));
          },
          py::arg("north_mps"), py::arg("east_mps"), py::arg("climb_mps"), py::arg("yaw_rate_deg_s"), py::arg("elapsed_s"))
      .def(
          "set_cruise",
          [](Aircraft& self, const py::object& enabled) {
            if (!PyBool_Check(enabled.ptr())) throw std::invalid_argument("Cruise command must be a boolean.");
            self.SetCruise(enabled.ptr() == Py_True);
            return ReportOf(self.Observe());
          },
          py::arg("enabled"));
}

}  // namespace aerodt::communication::python

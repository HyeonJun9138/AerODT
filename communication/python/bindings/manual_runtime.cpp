#include "aerodt/communication/python/manual_runtime.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cstddef>
#include <filesystem>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/library_casters.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"

using namespace aerodt::communication::python;
using aerodt::engine::contracts::FlightWeather;
using aerodt::engine::contracts::PilotGuidanceGoal;
using aerodt::engine::contracts::PilotVehicleCommand;

namespace {

[[nodiscard]] std::shared_ptr<ManualRuntime> Create(double yaw, const std::u8string& path, const py::object& flight_weather) {
  std::shared_ptr<const ManualLibrary> library;
  {
    const py::gil_scoped_release release;
    library = std::make_shared<const ManualLibrary>(std::filesystem::path(path));
  }
  std::optional<FlightWeather> weather;
  // A library that knows no weather refuses it whatever is in it.
  if (!flight_weather.is_none()) {
    weather = library->KnowsWeather() ? FlightWeather::FromRecord(ToJson(flight_weather)) : FlightWeather();
  }
  const py::gil_scoped_release release;
  return std::make_shared<ManualRuntime>(std::move(library), yaw, weather);
}

[[nodiscard]] py::list ListOf(const CockpitOutput& output) {
  const auto numbers = std::bit_cast<std::array<double, 13>>(output);
  py::list result(numbers.size());
  for (std::size_t i = 0; i < numbers.size(); ++i) result[i] = numbers[i];
  return result;
}

// The parts of a PilotVehicleCommand the aircraft is told.
[[nodiscard]] PilotVehicleCommand CommandOf(const py::handle& command) {
  static const Key kThrottle("throttle"), kRoll("roll"), kPitch("pitch"), kYaw("yaw"), kFlightMode("flight_mode"),
      kDirect("direct_power"), kGuidance("guidance"), kHeading("heading_deg"), kDown("down_m"), kSpeed("speed_mps");
  PilotVehicleCommand told;
  told.throttle = Real(Attribute(command, kThrottle));
  told.roll = Real(Attribute(command, kRoll));
  told.pitch = Real(Attribute(command, kPitch));
  told.yaw = Real(Attribute(command, kYaw));
  told.flight_mode = Text(Attribute(command, kFlightMode));
  told.direct_power = Truthy(Attribute(command, kDirect));
  if (const py::object goal = Attribute(command, kGuidance); !goal.is_none()) {
    told.guidance =
        PilotGuidanceGoal{Real(Attribute(goal, kHeading)), Real(Attribute(goal, kDown)), Real(Attribute(goal, kSpeed))};
  }
  return told;
}

// `[(north, east), ...]`, read one number after the other: too few are filled up with 0.
[[nodiscard]] std::vector<std::array<double, 2>> OutlineOf(const py::handle& points) {
  const Items items(points);
  std::vector<double> numbers;
  for (std::size_t i = 0; i < items.Size(); ++i) {
    const std::vector<double> point = Reals(items[i]);
    numbers.insert(numbers.end(), point.begin(), point.end());
  }
  if (numbers.size() > 2 * items.Size()) throw std::out_of_range("invalid index");
  numbers.resize(2 * items.Size());
  std::vector<std::array<double, 2>> outline(items.Size());
  for (std::size_t i = 0; i < outline.size(); ++i) outline[i] = {numbers[2 * i], numbers[2 * i + 1]};
  return outline;
}

void SetWind(ManualRuntime& runtime, const py::handle& velocity) {
  std::array<double, 3> wind{};
  if (runtime.CanChangeWind()) {
    const std::vector<double> values = Reals(velocity);
    if (values.size() != wind.size()) throw py::type_error("a wind has three numbers: north, east, down");
    std::copy(values.begin(), values.end(), wind.begin());
  }
  runtime.SetWind(wind);
}

}  // namespace

// The lock of Python stays taken during a step. It takes 0.04 to 0.4 ms; getting the lock back while another thread
// calculates would take up to 5 ms, a tenth of the time between two pictures of the cockpit.
AERODT_PYTHON_BINDING(manual_runtime) {
  TranslateLibraryProblems();

  py::class_<CockpitPhysics, std::shared_ptr<CockpitPhysics>>(module, "CockpitPhysics");
  py::class_<ManualRuntime, CockpitPhysics, std::shared_ptr<ManualRuntime>>(module, "ManualRuntime")
      .def(py::init(&Create), py::arg("yaw"), py::arg("path"), py::arg("flight_weather") = py::none())
      .def_property_readonly("path", [](const ManualRuntime& runtime) { return runtime.Library()->File().u8string(); })
      .def(
          "step",
          [](ManualRuntime& runtime, double throttle, double roll, double pitch, double wing, int steps, double yaw) {
            return ListOf(
                runtime.Step({.throttle = throttle, .roll = roll, .pitch = pitch, .on_wing = wing, .yaw = yaw}, steps));
          },
          py::arg("throttle") = 0.0, py::arg("roll") = 0.0, py::arg("pitch") = 0.0, py::arg("wing") = false,
          py::arg("steps") = 12, py::arg("yaw") = 0.0)
      .def(
          "fly",
          [](ManualRuntime& runtime, const py::handle& command, int steps) {
            return ListOf(runtime.Fly(CommandOf(command), steps));
          },
          py::arg("command"), py::arg("steps") = 12, "One PilotVehicleCommand, as a cockpit in C++ hands it over.")
      .def("guidance", &ManualRuntime::Guide, py::arg("enabled"), py::arg("heading") = 0.0, py::arg("down") = 0.0,
           py::arg("speed") = 0.0)
      .def_property_readonly("guidance_writer", &ManualRuntime::CanGuide,
                             "Whether it follows a goal; an older library does not.")
      .def("direct_power", &ManualRuntime::SetDirectPower, py::arg("enabled"),
           "Whether the throttle is the share of the thrust, 0 with the motors off, or asks for a height and a climb.")
      .def("operating_speed", &ManualRuntime::SetOperatingSpeed, py::arg("speed"))
      .def("surface", &ManualRuntime::SetGround, py::arg("down"))
      .def(
          "deck",
          [](ManualRuntime& runtime, const py::handle& points, double down) { runtime.AddDeck(OutlineOf(points), down); },
          py::arg("points"), py::arg("down"))
      .def("set_wind", &SetWind, py::arg("velocity"))
      .def_property_readonly("live_wind", &ManualRuntime::CanChangeWind)
      .def_property_readonly("cockpit_wind", &ManualRuntime::CanOverrideWind)
      .def("collective", &ManualRuntime::Collective)
      .def("control_surfaces",
           [](const ManualRuntime& runtime) -> py::object {
             const auto degrees = runtime.ControlSurfaces();
             if (!degrees) return py::none();
             return py::make_tuple((*degrees)[0], (*degrees)[1], (*degrees)[2], (*degrees)[3]);
           })
      .def("actuator_observation", [](const ManualRuntime& runtime) { return FromActuatorText(runtime.ActuatorObservation()); })
      .def("close", &ManualRuntime::Close);
}

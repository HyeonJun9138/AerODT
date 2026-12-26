// The flight as Python sees it: DroneSim's runtime shape, its reports as dicts. runtime.py reads the package.
#include "aerodt/engine/dynamics/multirotor/multirotor_runtime.hpp"

#include <limits>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "rotor_numbers.hpp"

namespace contracts = aerodt::engine::contracts;
using namespace aerodt::communication::python;
using namespace aerodt::engine::dynamics::multirotor;

namespace {

[[nodiscard]] py::dict RecordOf(const MultirotorObservation& observation) {
  DictWriter record;
  observation.WriteTo(record);
  return record.Record();
}

[[nodiscard]] contracts::WindVelocity WindFrom(const py::object& given, const char* refusal) {
  const Items parts(given);
  if (parts.Size() != 3) throw std::invalid_argument(refusal);
  return {Real(parts[0]), Real(parts[1]), Real(parts[2])};
}

[[nodiscard]] contracts::AircraftWind WindOf(const MultirotorRuntime& self) {
  const py::gil_scoped_release unlocked;
  return *self.Wind();
}

// What is no number becomes one the runtime refuses.
[[nodiscard]] double Commanded(py::handle value) {
  return PyFloat_Check(value.ptr()) || PyLong_Check(value.ptr()) ? Real(value) : std::numeric_limits<double>::quiet_NaN();
}

}  // namespace

AERODT_PYTHON_BINDING(multirotor_runtime, "velocity_runtime", "multirotor_plant", "multirotor_controller") {
  using py::arg;
  py::class_<MultirotorRuntime, contracts::CameraDroneRuntime, std::shared_ptr<MultirotorRuntime>>(module, "MultirotorRuntime")
      .def(py::init([](std::shared_ptr<MultirotorPlant> plant,
                       std::shared_ptr<aerodt::engine::control::MultirotorController> controller, double heading_deg,
                       const py::object& home, const py::object& wind_ned_mps, const py::object& wind_profile, double altitude_m) {
             const char* const refusal = "GPS origin and wind must each have three components.";
             const auto [latitude, longitude, height] = WindFrom(home, refusal);
             return std::make_shared<MultirotorRuntime>(std::move(plant), std::move(controller),
                                                        FlightStart{.heading_deg = heading_deg,
                                                                    .home = {latitude, longitude, height},
                                                                    .wind_ned_mps = WindFrom(wind_ned_mps, refusal),
                                                                    .wind_profile = py::str(wind_profile),
                                                                    .altitude_m = altitude_m});
           }),
           arg("plant").none(false), arg("controller").none(false), py::kw_only(), arg("heading_deg"), arg("home"),
           arg("wind_ned_mps"), arg("wind_profile"), arg("altitude_m"))
      .def(
          "step",
          [](MultirotorRuntime& self, py::handle north, py::handle east, py::handle climb, py::handle yaw_rate,
             py::handle elapsed_s) {
            const contracts::VelocityCommand command{Commanded(north), Commanded(east), Commanded(climb), Commanded(yaw_rate)};
            const double seconds = Commanded(elapsed_s);
            MultirotorRuntime::ObservationPointer seen;
            {
              const py::gil_scoped_release unlocked;
              seen = self.Fly(command, seconds);
            }
            return RecordOf(*seen);
          },
          arg("north_mps"), arg("east_mps"), arg("climb_mps"), arg("yaw_rate_deg_s"), arg("elapsed_s"))
      .def(
          "step_camera_imu",
          [](MultirotorRuntime& self, const py::object& command, py::handle elapsed_s) {
            const Items parts(command);
            if (parts.Size() != 4) throw py::type_error("a command is north, east, climb and turn");
            const contracts::VelocityCommand wanted{Commanded(parts[0]), Commanded(parts[1]), Commanded(parts[2]),
                                                    Commanded(parts[3])};
            const double seconds = Commanded(elapsed_s);
            MultirotorRuntime::ObservationPointer seen;
            std::vector<contracts::CameraImuSample> samples;
            {
              const py::gil_scoped_release unlocked;
              seen = self.Fly(wanted, seconds, &samples);
            }
            py::list listed;
            for (const auto& [sequence, time_s, rates, force] : samples) {
              listed.append(py::make_tuple(sequence, time_s, rates[0], rates[1], rates[2], force[0], force[1], force[2]));
            }
            return py::make_tuple(RecordOf(*seen), listed);
          },
          arg("command"), arg("elapsed_s"), "Hold one velocity command, collecting an IMU sample each physics step.")
      .def("observe", [](MultirotorRuntime& self) {
        MultirotorRuntime::ObservationPointer seen;
        {
          const py::gil_scoped_release unlocked;
          seen = self.Look();
        }
        return RecordOf(*seen);
      })
      .def(
          "set_wind",
          [](MultirotorRuntime& self, const py::object& velocity) {
            const auto wind = WindFrom(velocity, kThreeWindsNeeded);
            const py::gil_scoped_release unlocked;
            self.SetWind(wind);
          },
          arg("velocity"), "A new base wind (north, east, down), the profile kept: its gusts start again from it.")
      .def(
          "change_wind",
          [](MultirotorRuntime& self, const py::object& base, const py::object& profile) {
            const auto wind = WindFrom(base, kThreeWindsNeeded);
            const std::string kind = py::str(profile);
            const py::gil_scoped_release unlocked;
            self.ChangeWind(wind, kind);
          },
          arg("base"), arg("profile"),
          R"(A new base wind and profile ("steady", "gust" or "veer"), as the VDT runtimes take them.)")
      .def(
          "set_failed_rotors",
          [](MultirotorRuntime& self, const py::iterable& rotors, bool seized) {
            const std::vector<int> numbers = RotorNumbers(rotors, self.RotorCount());
            MultirotorRuntime::ObservationPointer seen;
            {
              const py::gil_scoped_release unlocked;
              seen = self.SetFailedRotors(numbers, seized);
            }
            return RecordOf(*seen);
          },
          arg("rotors"), py::kw_only(), arg("seized") = false,
          R"(Stop these rotors' motors (indices into `model_info()["rotor_ids"]`; empty to repair them). `seized` stops the
rotors themselves at once (a seized bearing, a lost blade) instead of letting them run down.)")
      .def("model_info", &MultirotorRuntime::ModelInfo, py::call_guard<py::gil_scoped_release>())
      .def(
          "set_cruise",
          [](MultirotorRuntime& self, const py::object& enabled) {
            if (!PyBool_Check(enabled.ptr())) throw std::invalid_argument("Cruise command must be a boolean.");
            const bool wanted = enabled.is(py::bool_(true));
            MultirotorRuntime::ObservationPointer seen;
            {
              const py::gil_scoped_release unlocked;
              self.SetCruise(wanted);
              seen = self.Look();
            }
            return RecordOf(*seen);
          },
          arg("enabled"),
          "A multirotor has no wing to cruise on: asking for cruise is refused as the native runtime refuses it.")
      .def("_close", &MultirotorRuntime::Close, py::call_guard<py::gil_scoped_release>())
      .def_property_readonly("wind_ned_mps",
                             [](const MultirotorRuntime& self) { return py::tuple(py::cast(WindOf(self).ned_mps)); })
      .def_property_readonly("wind_profile", [](const MultirotorRuntime& self) { return *WindOf(self).profile; })
      .def_property_readonly("tick", &MultirotorRuntime::Tick, py::call_guard<py::gil_scoped_release>())
      .def_property_readonly("datum", &MultirotorRuntime::Datum);
}

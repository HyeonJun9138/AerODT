// The civil drones for Python. communication/python/drone_runtime.py hands them on.
#include "aerodt/communication/python/aircraft_binding.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/platform/drone_native/civil_drone.hpp"

#include <array>
#include <memory>
#include <string>
#include <vector>

using namespace aerodt::communication::python;
using namespace aerodt::engine::contracts;
using aerodt::platform::drone_native::CivilDrone;

AERODT_PYTHON_BINDING(drone_runtime, "velocity_runtime") {
  py::class_<CivilDrone, CameraDroneRuntime, std::shared_ptr<CivilDrone>> type(module, "DroneRuntime");
  type.def(py::init([](const std::string& model, double heading_deg, const std::vector<double>& home,
                       const std::vector<double>& wind) {
             CivilDrone::Start start;
             const auto place = ThreeOf(home);
             const auto air = ThreeOf(wind);
             if (!place || !air) throw std::invalid_argument("GPS origin and wind must each have three components.");
             start.heading_deg = heading_deg;
             start.home = *place;
             start.wind_ned_mps = *air;
             return std::make_shared<CivilDrone>(model, start);
           }),
           py::arg("model_id"), py::kw_only(), py::arg("heading_deg") = 0.0,
           py::arg("home") = std::vector<double>{37.5665, 126.9780, 38.0},
           py::arg("wind_ned_mps") = std::vector<double>{0.0, 0.0, 0.0});
  DefineAircraft(type);
  DefineVelocityCommands(type);
  type.def("step_camera_imu", [](CivilDrone& self, const std::array<double, 4>& command, double elapsed_s) {
        std::vector<CameraImuSample> samples;
        const VelocityState state = self.StepCameraImu({command[0], command[1], command[2], command[3]}, elapsed_s, samples);
        py::list readings;
        for (const CameraImuSample& sample : samples) {
          const auto& rate = sample.angular_velocity_radps;
          const auto& force = sample.specific_force_mps2;
          readings.append(
              py::make_tuple(sample.sequence, sample.time_s, rate[0], rate[1], rate[2], force[0], force[1], force[2]));
        }
        return py::make_tuple(ReportOf(state), readings);
      }, py::arg("command"), py::arg("elapsed_s"))
      .def("model_info", [](const CivilDrone& self) {
        const auto model = self.Identify();
        return py::dict(py::arg("model") = model.model, py::arg("airframe") = model.airframe,
                        py::arg("mass_kg") = model.mass_kg, py::arg("step_ns") = model.step_ns,
                        py::arg("powered_rotor_count") = model.powered_rotor_count, py::arg("tilt_count") = model.tilt_count);
      });
}

// The civil runway aircraft for Python. communication/python/drone_conventional_runtime.py hands them on.
#include "aerodt/communication/python/aircraft_binding.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/platform/drone_conventional/runway_aircraft.hpp"

#include <memory>
#include <string>
#include <vector>

using namespace aerodt::communication::python;
using namespace aerodt::engine::contracts;
using aerodt::platform::drone_conventional::RunwayAircraft;

AERODT_PYTHON_BINDING(drone_conventional_runtime, "velocity_runtime") {
  py::class_<RunwayAircraft, StickRuntime, std::shared_ptr<RunwayAircraft>> type(module, "ConventionalDroneRuntime");
  type.def(py::init([](const std::string& model, double heading_deg, const std::vector<double>& home,
                       const std::vector<double>& wind, double runway_length_m, double runway_width_m) {
             RunwayAircraft::Start start;
             const auto place = ThreeOf(home);
             const auto air = ThreeOf(wind);
             if (!place || !air) throw std::invalid_argument("Home and wind must each have three components.");
             start.heading_deg = heading_deg;
             start.home = *place;
             start.wind_ned_mps = *air;
             start.runway_length_m = runway_length_m;
             start.runway_width_m = runway_width_m;
             return std::make_shared<RunwayAircraft>(model, start);
           }),
           py::arg("model_id"), py::kw_only(), py::arg("heading_deg") = 0.0,
           py::arg("home") = std::vector<double>{0.0, 0.0, 0.0}, py::arg("wind_ned_mps") = std::vector<double>{0.0, 0.0, 0.0},
           py::arg("runway_length_m") = 160.0, py::arg("runway_width_m") = 30.0);
  DefineAircraft(type);
  type.def("step", [](RunwayAircraft& self, double throttle, double pitch, double roll, double yaw, double elapsed_s) {
        return ReportOf(self.Step({throttle, pitch, roll, yaw}, elapsed_s));
      }, py::arg("throttle"), py::arg("pitch"), py::arg("roll"), py::arg("yaw"), py::arg("elapsed_s"))
      .def("model_info", [](const RunwayAircraft& self) {
        const auto model = self.Identify();
        return py::dict(py::arg("model") = model.model, py::arg("airframe") = model.airframe,
                        py::arg("mass_kg") = model.mass_kg, py::arg("step_ns") = model.step_ns,
                        py::arg("powered_rotor_count") = model.powered_rotor_count, py::arg("tilt_count") = model.tilt_count);
      });
}

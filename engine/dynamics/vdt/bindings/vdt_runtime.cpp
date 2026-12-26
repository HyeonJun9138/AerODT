#include "aerodt/engine/dynamics/vdt/vdt_runtime.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <memory>
#include <string>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_wind.hpp"

namespace control = aerodt::engine::control;
namespace runtime = aerodt::engine::runtime;
namespace vdt = aerodt::engine::dynamics::vdt;
using namespace aerodt::communication::python;
using aerodt::foundation::math::Vector3;
using aerodt::foundation::records::Json;

namespace {

// A flight Python made. A wind field written in Python may lead back to it.
class RuntimeForPython final : public vdt::VdtRuntime, public HoldsPython {
 public:
  using VdtRuntime::VdtRuntime;

  int VisitPython(visitproc visit, void* arg) const override { return VisitWind(WindSetting().field.get(), visit, arg); }
  // A circle never consists of flights alone: the Python objects in it let go.
  void ReleasePython() override {}
};

[[nodiscard]] py::tuple TupleOf(const Vector3& vector) { return py::make_tuple(vector.x, vector.y, vector.z); }
template <std::size_t Count>
[[nodiscard]] py::tuple TupleOf(const std::array<double, Count>& values) {
  return py::tuple(py::cast(values));
}

// What the law was shown, under the names a plant in Python gives it.
[[nodiscard]] py::dict MeasuredBy(const RuntimeForPython& self) {
  const runtime::Kp2Measurement s = self.Feedback();
  py::dict record;
  record["angles"] = TupleOf(s.attitude_rad);
  record["rates"] = TupleOf(s.rates_radps);
  record["velocity"] = py::make_tuple(s.north_mps, s.east_mps, s.climb_mps);
  record["body_air"] = TupleOf(s.body_air_mps);
  record["forward"] = s.forward_mps;
  record["front_tilts"] = py::make_tuple(s.front_tilts_deg.left, s.front_tilts_deg.right);
  record["tilt_deg"] = s.tilt_deg;
  record["height"] = s.height_m;
  record["position"] = py::make_tuple(s.north_m, s.east_m);
  record["grounded"] = s.grounded;
  record["wind"] = TupleOf(s.wind_mps);
  record["bus_v"] = s.bus_v;
  record["qbar"] = s.dynamic_pressure_pa;
  record["rho"] = s.air_density_kgpm3;
  record["thrust"] = TupleOf(s.rotor_thrust_n);
  record["rpm"] = TupleOf(s.rotor_rpm);
  record["drag_torque"] = TupleOf(s.rotor_drag_nm);
  record["aero_force"] = TupleOf(s.aero_force_n);
  record["aero_moment"] = TupleOf(s.aero_moment_nm);
  record["surfaces"] = TupleOf(s.surfaces);
  return record;
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_runtime, "flown_kp2", "vdt_controller", "vdt_plant", "vdt_definition") {
  py::class_<vdt::VdtStand>(module, "VdtStand", "The aircraft on its wheels after it has settled.")
      .def(py::init([](vdt::Plant& plant, const vdt::DeliveredAircraft& aircraft, const std::array<double, 3>& home,
                       double heading_deg, const runtime::Kp2Wind& wind) {
             return vdt::StandOnWheels(plant, aircraft, {.home = {home[0], home[1], home[2]},
                                                         .heading_deg = heading_deg,
                                                         .wind_mps = wind.base_mps});
           }), py::arg("plant"), py::arg("aircraft"), py::kw_only(), py::arg("home"), py::arg("heading_deg"), py::arg("wind"));

  py::class_<RuntimeForPython, runtime::FlownKp2, std::shared_ptr<RuntimeForPython>>(module, "VdtRuntime",
                                                                                     CollectsCycles<RuntimeForPython>())
      .def(py::init([](const vdt::VdtStand& stand, std::string identifier, Json profile, std::shared_ptr<vdt::Plant> plant,
                       std::shared_ptr<vdt::DeliveredAircraft> aircraft, std::shared_ptr<control::Kp2Controller> controller,
                       const runtime::Kp2Wind& wind) {
             return std::make_shared<RuntimeForPython>(std::move(identifier), std::move(profile), stand, std::move(plant),
                                                       std::move(aircraft), std::move(controller), wind);
           }), py::arg("stand"), py::kw_only(), py::arg("identifier"), py::arg("profile"), py::arg("plant").none(false),
           py::arg("model").none(false), py::arg("controller").none(false), py::arg("wind"))
      .def("_feedback", &MeasuredBy)
      .def("_available_rps", [](const RuntimeForPython& self, double axial, double rho, double blade, double bus_v,
                                double duty_limit) {
             return self.Drives().front().MaxSpeedRps({std::max(0.0, axial), blade, rho}, {bus_v, duty_limit});
           }, py::arg("axial"), py::arg("rho"), py::arg("blade"), py::arg("bus_v"), py::arg("duty_limit") = 1.0)
      .def("_thrust_capacity", [](const RuntimeForPython& self, std::size_t rotor, double axial, double rho, double blade,
                                  double bus_v, double duty_limit) {
             return self.Rotors().ThrustLimitN(rotor, {.axial_mps = axial, .air_density_kgpm3 = rho, .blade_deg = blade},
                                               bus_v, duty_limit);
           }, py::arg("rotor"), py::arg("axial"), py::arg("rho"), py::arg("blade"), py::arg("bus_v"), py::arg("duty_limit"))
      .def("_rotor_blade", [](const RuntimeForPython& self, std::size_t rotor, double axial, double blade) {
             return self.Rotors().PointOf(rotor, {axial, blade}).blade_deg;
           }, py::arg("rotor"), py::arg("axial"), py::arg("blade"));
}

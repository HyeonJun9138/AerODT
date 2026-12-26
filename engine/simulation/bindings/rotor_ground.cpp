#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/simulation/rotor_ground.hpp"

namespace simulation = aerodt::engine::simulation;
using aerodt::foundation::math::Vector3;

namespace {

using Triple = std::array<double, 3>;

[[nodiscard]] Vector3 ToVector(const Triple& values) { return {values[0], values[1], values[2]}; }

}  // namespace

AERODT_PYTHON_BINDING(rotor_ground) {
  module.def("thrust_gain", &simulation::ThrustGain, py::arg("height"), py::arg("radius"), py::arg("up"),
             py::arg("crossflow_sq"), py::arg("thrust"), py::arg("rho"));
  module.def("disk_height", [](double cg_agl, double roll, double pitch, const Triple& arm) {
    return simulation::DiskHeight(cg_agl, roll, pitch, ToVector(arm));
  }, py::arg("cg_agl"), py::arg("roll"), py::arg("pitch"), py::arg("arm"));
  module.def("disk_gain", [](double cg_agl, double roll, double pitch, const Triple& arm, double radius, double forward,
                             double up, const Triple& air, const Triple& rates, double thrust, double rho) {
    return simulation::DiskGain({.centre_height_m = cg_agl,
                                 .roll_rad = roll,
                                 .pitch_rad = pitch,
                                 .arm_m = ToVector(arm),
                                 .radius_m = radius,
                                 .axis_forward = forward,
                                 .axis_up = up,
                                 .air_mps = ToVector(air),
                                 .rates_radps = ToVector(rates),
                                 .thrust_n = thrust,
                                 .air_density_kgpm3 = rho});
  }, py::arg("cg_agl"), py::arg("roll"), py::arg("pitch"), py::arg("arm"), py::arg("radius"), py::arg("forward"), py::arg("up"),
             py::arg("air"), py::arg("rates"), py::arg("thrust"), py::arg("rho"));
}

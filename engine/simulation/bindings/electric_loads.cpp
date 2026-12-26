#include "aerodt/engine/simulation/electric_loads.hpp"

#include <array>
#include <stdexcept>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"
#include "aerodt/communication/python/number_arrays.hpp"

namespace simulation = aerodt::engine::simulation;
namespace electric = aerodt::models::electric_lab;
using namespace aerodt::communication::python;
using aerodt::foundation::math::Vector3;
using aerodt::foundation::records::Json;
using electric::DesignReport;
using electric::PowerLimits;

namespace {

using Three = std::array<double, 3>;

[[nodiscard]] Vector3 VectorFrom(const Three& v) { return {v[0], v[1], v[2]}; }
[[nodiscard]] NumberArray ArrayOf(const Vector3& v) { return NewArray(Three{v.x, v.y, v.z}); }

void CheckEqual(const NumberArray& thrust, const NumberArray& axial) {
  if (thrust.size() != axial.size()) throw std::invalid_argument("every thrust needs its axial speed");
}

}  // namespace

AERODT_PYTHON_BINDING(electric_loads, "design") {
  using py::arg;
  module.def("polar", [](const Json& c, double alpha) {
    const auto [lift, drag] = simulation::PolarOf(electric::DesignCoefficients::FromRecord(c), alpha);
    return py::make_tuple(lift, drag);
  }, arg("c"), arg("alpha"), "Lift and drag coefficient at an angle of attack (rad).");
  module.def("aero_loads", [](const py::dict& d, const Json& report, const Three& relative, const Three& rates, double brake) {
    const electric::ElectricDesign design = ReadDesign(d, false);
    const simulation::AirLoads loads =
        simulation::AirLoadsOf(design, ReadReport(design, report), VectorFrom(relative), VectorFrom(rates), brake);
    return py::make_tuple(ArrayOf(loads.force_n), ArrayOf(loads.moment_nm), loads.lift_n, loads.drag_n, loads.alpha_rad);
  }, arg("d"), arg("report"), arg("relative"), arg("rates"), arg("brake"), "Force, moment, lift, drag and angle of attack.");
  module.def("power", [](const py::object&, double rho, const Json& spec, const NumberArray& thrust, const NumberArray& axial) {
    CheckEqual(thrust, axial);
    const PowerLimits drive = PowerLimits::FromRecord(spec);
    const auto thrusts = Numbers(thrust), speeds = Numbers(axial);
    std::vector<double> electric, induced;
    for (std::size_t i = 0; i < thrusts.size(); ++i) {
      const simulation::DrivePower power = simulation::PowerOf(drive, rho, thrusts[i], speeds[i]);
      electric.push_back(power.electric_w);
      induced.push_back(power.induced_mps);
    }
    return py::make_tuple(NewArray(electric), NewArray(induced));
  }, arg("d"), arg("rho"), arg("spec"), arg("thrust"), arg("axial"), "Electric power and induced speed of each drive.");
  module.def("available", [](const Json& spec, const NumberArray& axial, double rho) {
    const PowerLimits drive = PowerLimits::FromRecord(spec);
    std::vector<double> thrust;
    for (const double speed : Numbers(axial)) thrust.push_back(simulation::AvailableThrust(drive, speed, rho));
    return NewArray(thrust);
  }, arg("spec"), arg("axial"), arg("rho"), "The most thrust of each drive.");
  module.def("sweep", [](const py::dict& d, const Json& report, double speed, double alpha) {
    return simulation::SweepOf(ReadDesign(d, false), DesignReport::FromRecord(report), speed, alpha).ToRecord();
  }, arg("d"), arg("report"), arg("speed"), arg("alpha"));
}

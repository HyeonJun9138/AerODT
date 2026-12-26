#include "aerodt/engine/control/electric_design.hpp"

#include <array>
#include <memory>
#include <tuple>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"
#include "aerodt/communication/python/number_arrays.hpp"

namespace control = aerodt::engine::control;
namespace electric = aerodt::models::electric_lab;
using namespace aerodt::communication::python;
using aerodt::foundation::math::Vector3;
using aerodt::foundation::records::Json;
using control::DesignController;
using electric::ElectricDesign;

namespace {

using Three = std::array<double, 3>;

[[nodiscard]] Vector3 VectorFrom(const Three& v) { return {v[0], v[1], v[2]}; }
[[nodiscard]] NumberArray ArrayOf(const Vector3& v) { return NewArray(Three{v.x, v.y, v.z}); }

}  // namespace

AERODT_PYTHON_BINDING(electric_design, "design") {
  using py::arg;
  module.def("clip", &control::HeldWithin, arg("x"), arg("limit"));
  module.def("wrap", &control::WrappedHeading, arg("x"));
  module.def("smooth", &control::SmoothShare, arg("x"));
  module.def("tune", [](const ElectricDesign& d, const Three& inertia) {
    return control::GainsOf(d, VectorFrom(inertia)).ToRecord();
  }, arg("d"), arg("inertia"));

  // What it answers is a copy: writing into it would change nothing, so it is an error.
  py::class_<DesignController>(module, "DesignController")
      .def(py::init([](const ElectricDesign& d, const Json& report, double heading) {
             return std::make_unique<DesignController>(d, ReadReport(d, report), heading);
           }), arg("d"), arg("report"), arg("heading"))
      .def("steer",
           [](DesignController& controller, double dt, const std::array<double, 4>& command, const Three& angles,
              const Three& rates, const Three& velocity, double airspeed, double rho, const Three& load, const Three& aero,
              double tilt, double wind_down) {
             const DesignController::Goal goal = controller.Steer(dt, {command[0], command[1], command[2], command[3]},
                                                                  {.attitude_rad = VectorFrom(angles),
                                                                   .rates_radps = VectorFrom(rates),
                                                                   .velocity_ned_mps = VectorFrom(velocity),
                                                                   .airspeed_mps = airspeed,
                                                                   .rho_kgpm3 = rho,
                                                                   .air_moment_nm = VectorFrom(load),
                                                                   .air_force_n = VectorFrom(aero),
                                                                   .tilt_rad = tilt,
                                                                   .wind_down_mps = wind_down});
             return py::make_tuple(goal.tilt_rad, NewArray(goal.wrench));
           },
           arg("dt"), arg("command"), arg("angles"), arg("rates"), arg("velocity"), arg("airspeed"), arg("rho"), arg("load"),
           arg("aero"), arg("tilt"), py::kw_only(), arg("wind_down") = 0.)
      .def("mix",
           [](DesignController& controller, double tilt, const DesignController::Wrench& goal, const NumberArray& upper) {
             return NewArray(controller.Mix(tilt, goal, Numbers(upper)));
           },
           arg("tilt"), arg("goal"), arg("upper"))
      .def_property_readonly("n", &DesignController::DriveCount)
      .def_property_readonly("gains", [](const DesignController& controller) { return controller.Gains().ToRecord(); })
      .def_property_readonly("fwd", [](const DesignController& controller) { return Locked(NewArray(controller.Forward())); })
      .def_property_readonly("up", [](const DesignController& controller) { return Locked(NewArray(controller.Upward())); })
      .def_property_readonly("effect", [](const DesignController& controller) {
        return Locked(NewArray(controller.Effect()).reshape({5, static_cast<int>(controller.DriveCount())}));
      })
      .def_property_readonly("servo_request", [](const DesignController& controller) {
        return Locked(ArrayOf(controller.MomentRequest()));
      })
      .def_property_readonly("limits", [](const DesignController& controller) {
        return Locked(ArrayOf(controller.SurfaceLimits()));
      })
      .def_property_readonly("trim", &DesignController::Trim)
      .def_property_readonly("yaw", &DesignController::Heading);
}

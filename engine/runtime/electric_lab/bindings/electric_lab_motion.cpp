// The laboratory flight as Python knows it: its design and report as dicts, vectors as arrays, a state as a dict.

#include "aerodt/engine/runtime/electric_lab_motion.hpp"

#include <algorithm>
#include <array>
#include <memory>
#include <optional>
#include <stdexcept>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"
#include "aerodt/communication/python/number_arrays.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/foundation/math/rotation.hpp"

using namespace aerodt::communication::python;
using aerodt::engine::control::VelocityDemand;
using aerodt::engine::runtime::ElectricFlight;
using aerodt::engine::runtime::ElectricFlightStart;
using aerodt::foundation::math::Matrix3;
using aerodt::foundation::math::Quaternion;
using aerodt::foundation::math::Vector3;

namespace {

using Four = std::array<double, 4>;

// A flight with the two dicts Python reads off it.
class LaboratoryFlight final : public HoldsPython {
 public:
  LaboratoryFlight(const py::dict& given, const ElectricFlightStart& start) : design(given), flight(ReadDesign(given), start) {}

  const py::object& Report() {
    if (!report_) report_ = py::cast(flight.Report().ToRecord());
    return report_;
  }
  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(design.ptr());
    Py_VISIT(report_.ptr());
    return 0;
  }
  void ReleasePython() override { design = report_ = py::object(); }

  py::object design;
  ElectricFlight flight;

 private:
  py::object report_;  // made when somebody reads it, then always the same dict
};

[[nodiscard]] Vector3 VectorFrom(const py::object& velocity) {
  const std::vector<double> numbers = Reals(velocity);
  if (numbers.size() != 3) throw std::invalid_argument("a velocity has three components");
  return {numbers[0], numbers[1], numbers[2]};
}
[[nodiscard]] VelocityDemand DemandFrom(const Four& command) { return {command[0], command[1], command[2], command[3]}; }

}  // namespace

AERODT_PYTHON_BINDING(electric_lab_motion, "design") {
  using py::arg;
  module.def("attitude", [](const Four& q) {
    const Matrix3 rotation = aerodt::foundation::math::RotationMatrix(Quaternion{q[0], q[1], q[2], q[3]});
    return NumberArray({3, 3}, rotation.values.data());
  }, arg("q"), "The rotation from the body to NED.");
  module.def("euler", [](const NumberArray& r) {
    if (r.size() != 9) throw std::invalid_argument("a rotation has three rows of three");
    Matrix3 rotation;
    std::copy_n(r.data(), 9, rotation.values.begin());
    const auto [roll, pitch, yaw] = aerodt::foundation::math::RollPitchYaw(rotation);
    return py::make_tuple(roll, pitch, yaw);
  }, arg("r"), "Roll, pitch and yaw (rad).");

  py::class_<LaboratoryFlight> flight(module, "ElectricFlight", CollectsCycles<LaboratoryFlight>());
  flight.attr("DT") = ElectricFlight::kStepS;
  flight
      .def(py::init([](const py::dict& d, double heading_deg, const py::object& wind_ned_mps, double rho, double battery_pct,
                       double altitude) {
             const ElectricFlightStart start{.heading_deg = heading_deg,
                                             .wind_ned_mps = VectorFrom(wind_ned_mps),
                                             .rho_kgpm3 = rho,
                                             .battery_pct = battery_pct,
                                             .altitude_m = altitude};
             return std::make_unique<LaboratoryFlight>(d, start);
           }),
           arg("d"), py::kw_only(), arg("heading_deg") = 0., arg("wind_ned_mps") = py::make_tuple(0., 0., 0.),
           arg("rho") = aerodt::models::electric_lab::kSeaLevelDensity, arg("battery_pct") = 100., arg("altitude") = 0.)
      .def("set_cruise", [](LaboratoryFlight& self, bool enabled) { self.flight.SetCruise(enabled); }, arg("enabled"))
      .def("set_wind", [](LaboratoryFlight& self, const py::object& velocity) {
        self.flight.SetWind(VectorFrom(velocity));
      }, arg("velocity"))
      .def("advance", [](LaboratoryFlight& self, double dt, const Four& command) {
        self.flight.Advance(dt, DemandFrom(command));
      }, arg("dt"), arg("command"))
      .def("step",
           [](LaboratoryFlight& self, double north_mps, double east_mps, double climb_mps, double yaw_rate_deg_s,
              double elapsed_s) {
             return self.flight.Step({north_mps, east_mps, climb_mps, yaw_rate_deg_s}, elapsed_s).ToRecord();
           },
           arg("north_mps"), arg("east_mps"), arg("climb_mps"), arg("yaw_rate_deg_s"), arg("elapsed_s"))
      .def("observe", [](const LaboratoryFlight& self) { return self.flight.Observe().ToRecord(); })
      .def("close", [](LaboratoryFlight& self) { self.flight.Close(); })
      .def_readonly("d", &LaboratoryFlight::design)
      .def_property_readonly("r", &LaboratoryFlight::Report)
      .def_property_readonly("g", [](LaboratoryFlight& self) { return self.Report().attr("__getitem__")("geometry"); })
      .def_property_readonly("time", [](const LaboratoryFlight& self) { return self.flight.Time(); })
      .def_property_readonly("wind_ned_mps", [](const LaboratoryFlight& self) {
        const auto& [north, east, down] = self.flight.Wind();
        return py::make_tuple(north, east, down);
      })
      .def_property_readonly("velocity", [](const py::object& self) {  // the flight's own memory: may be written to
        return NumberArray(3, &self.cast<LaboratoryFlight&>().flight.Velocity().x, self);
      })
      .def_property_readonly("thrust", [](const LaboratoryFlight& self) { return Locked(NewArray(self.flight.Thrust())); })
      .def_property_readonly("induced", [](const LaboratoryFlight& self) { return Locked(NewArray(self.flight.Induced())); })
      .def_property_readonly("brake", [](const LaboratoryFlight& self) { return self.flight.Brake(); })
      .def_property_readonly("aborted", [](const LaboratoryFlight& self) {
        const auto reason = self.flight.Aborted();
        return reason ? std::optional(NameOf(*reason)) : std::nullopt;
      })
      .def_property("lost", [](const LaboratoryFlight& self) { return self.flight.LostDrive(); },
                    [](LaboratoryFlight& self, std::optional<int> drive) { self.flight.SetLostDrive(drive); });
}

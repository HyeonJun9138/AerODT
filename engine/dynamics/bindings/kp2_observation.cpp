#include "aerodt/engine/dynamics/kp2_observation.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/engine/contracts/actuator_message.hpp"

namespace dynamics = aerodt::engine::dynamics;
using aerodt::communication::python::Field;
using aerodt::communication::python::Items;
using aerodt::communication::python::Key;
using aerodt::communication::python::Real;
using aerodt::foundation::records::Json;
using aerodt::models::NacelleValues;

namespace {

[[nodiscard]] NacelleValues NacellesOf(const py::object& pair) {
  const Items values(pair);
  if (values.Size() != 2) throw py::value_error("one value for the left and one for the right nacelle are needed");
  return {.left = Real(values[0]), .right = Real(values[1])};
}

// What of the observation of a VDT runtime the message is made of.
[[nodiscard]] dynamics::Kp2ActuatorSample SampleOf(const py::handle& observation) {
  static const Key kVdt("vdt"), kTime("time_s"), kDrives("drives"), kThrust("thrust_n"), kSpeed("rpm");
  static const Key kTilt("tilt_from_vertical_deg"), kTarget("tilt_target_from_vertical_deg"), kRate("tilt_rate_deg_s");
  const py::object vdt = Field(observation, kVdt);
  const Items drives(Field(vdt, kDrives));
  if (drives.Size() < dynamics::kKp2DriveCount) throw py::index_error("a KP-2 has four drives");
  dynamics::Kp2ActuatorSample sample{.time_s = Real(Field(observation, kTime)),
                                     .drives = {},
                                     .tilt_deg = NacellesOf(Field(vdt, kTilt)),
                                     .tilt_target_deg = NacellesOf(Field(vdt, kTarget)),
                                     .tilt_rate_deg_s = NacellesOf(Field(vdt, kRate))};
  for (std::size_t i = 0; i < sample.drives.size(); ++i) {
    sample.drives[i] = {.thrust_n = Real(Field(drives[i], kThrust)), .rpm = Real(Field(drives[i], kSpeed))};
  }
  return sample;
}

}  // namespace

AERODT_PYTHON_BINDING(kp2_observation) {
  module.attr("PACKAGE_ID") = dynamics::kKp2PackageId;
  module.attr("PACKAGE_VERSION") = dynamics::kKp2PackageVersion;
  module.attr("CONTROLLER_ID") = dynamics::kKp2ControllerId;
  module.def("actuator_observation", [](const py::object& sample, double mass_kg) -> Json {
    return aerodt::engine::contracts::MessageOf(dynamics::ActuatorsOf(SampleOf(sample), mass_kg));
  }, py::arg("sample"), py::arg("mass_kg"),
             "`sample` is a Kp2Runtime/VdtRuntime observation; nacelle angles are from vertical, forward positive.");
}

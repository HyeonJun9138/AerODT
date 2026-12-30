#include "aerodt/solutions/aam/mission/manual_hold.hpp"

#include <optional>
#include <string>
#include <tuple>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cockpit_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace mission = aerodt::solutions::aam::mission;
using aerodt::communication::python::AircraftMotionOf;
using aerodt::communication::python::Key;
using aerodt::communication::python::NeedPlace;
using aerodt::communication::python::PilotInputOf;
using aerodt::communication::python::Real;
using aerodt::communication::python::Text;
using aerodt::communication::python::Truthy;
using mission::HoldMode;
using mission::ManualHold;

namespace {

[[nodiscard]] std::string Engage(ManualHold& hold, const py::handle& mode, const py::handle& sample, const py::handle& command,
                                 const py::handle& ground_locked) {
  const HoldMode wanted = py::isinstance<py::str>(mode) ? mission::HoldModeOf(Text(mode)) : HoldMode::kOff;
  const bool flown = Truthy(sample);
  const mission::AircraftMotion motion = flown ? AircraftMotionOf(sample) : mission::AircraftMotion{};
  const mission::AircraftMotion* const last = flown ? &motion : nullptr;
  const mission::PilotInput pilot = PilotInputOf(command);
  const bool locked = Truthy(ground_locked);
  if (!ManualHold::Refusal(wanted, last, pilot, locked)) NeedPlace(sample, {"latitude", "longitude", "altitude_m"});
  hold.Engage(wanted, last, pilot, locked);
  return hold.Reason();
}

// The command with the axes of the hold in it. Everything else in the pilot's dict stays, and the dict itself too.
[[nodiscard]] py::object Update(ManualHold& hold, const py::handle& sample, const py::handle& command,
                                const py::handle& elapsed) {
  static const Key kThrottle("throttle"), kPitch("pitch"), kRoll("roll");
  if (hold.Mode() == HoldMode::kOff || !Truthy(sample)) return py::none();
  const mission::AircraftMotion motion = AircraftMotionOf(sample);
  const mission::PilotInput pilot = PilotInputOf(command);
  double elapsed_s = 0.0;
  if (!hold.ReasonToLetGo(motion, pilot)) {
    if (Truthy(elapsed)) elapsed_s = Real(elapsed);
    NeedPlace(sample);
  }
  const auto stick = hold.Update(&motion, pilot, elapsed_s);
  if (!stick) return py::none();
  py::object flown = command.attr("copy")();
  const auto put = [&flown](const Key& axis, const std::optional<double>& value) {
    if (value) flown[py::handle(axis.ptr())] = *value;
  };
  put(kThrottle, stick->throttle);
  if (stick->throttle) flown.attr("pop")("direct_power", py::none());  // the lever of a hold asks for a height
  put(kPitch, stick->pitch);
  put(kRoll, stick->roll);
  return flown;
}

[[nodiscard]] py::dict Snapshot(const ManualHold& hold) {
  const mission::ManualHoldState state = hold.State();
  py::dict seen;
  seen["mode"] = mission::NameOf(state.mode);
  seen["engaged"] = state.Engaged();
  seen["message"] = state.message;
  seen["altitude_m"] = state.altitude_m;
  return seen;
}

}  // namespace

AERODT_PYTHON_BINDING(manual_hold) {
  module.attr("ALTITUDE") = mission::NameOf(HoldMode::kAltitude);
  module.attr("POSITION") = mission::NameOf(HoldMode::kPosition);
  module.attr("OFF") = mission::NameOf(HoldMode::kOff);
  module.attr("RELEASE") = mission::kStickRelease;
  module.attr("THROTTLE_RELEASE") = ManualHold::kThrottleRelease;
  module.attr("AUTHORITY") = ManualHold::kAuthority;
  module.attr("CLIMB_LIMIT") = ManualHold::kClimbLimitMps;
  module.attr("GROUND_SPEED_LIMIT") = ManualHold::kGroundSpeedLimitMps;
  module.attr("ENGAGE_SPEED_LIMIT") = ManualHold::kEngageSpeedLimitMps;
  module.attr("CLIMB_GAIN") = ManualHold::kClimbGain;
  module.attr("CLIMB_TRIM") = ManualHold::kClimbTrim;

  py::class_<ManualHold>(module, "ManualHold")
      .def(py::init<>())
      .def("engage", &Engage, py::arg("mode"), py::arg("sample"), py::arg("command"), py::kw_only(),
           py::arg("ground_locked") = false)
      .def("disable", &ManualHold::Disable, py::arg("reason") = "HOLD OFF")
      .def("update", &Update, py::arg("sample"), py::arg("command"), py::arg("dt"))
      .def("snapshot", &Snapshot)
      .def_property_readonly("mode", [](const ManualHold& hold) { return mission::NameOf(hold.Mode()); })
      .def_property_readonly("engaged", [](const ManualHold& hold) { return hold.State().Engaged(); })
      .def_property_readonly("reason", &ManualHold::Reason)
      .def_property_readonly("target",
                             [](const ManualHold& hold) -> std::optional<std::tuple<double, double, double>> {
                               if (!hold.Target()) return std::nullopt;
                               return std::tuple(hold.Target()->latitude_deg, hold.Target()->longitude_deg,
                                                 hold.Target()->altitude_m);
                             })
      .def_property_readonly("trim", &ManualHold::Trim)
      .def_property_readonly("entry_throttle", &ManualHold::EntryThrottle);
}

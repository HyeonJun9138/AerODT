#include "aerodt/solutions/aam/mission/manual_autopilot.hpp"

#include <optional>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cockpit_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace mission = aerodt::solutions::aam::mission;
using aerodt::communication::python::AircraftMotionOf;
using aerodt::communication::python::Field;
using aerodt::communication::python::FieldIf;
using aerodt::communication::python::Key;
using aerodt::communication::python::NeedPlace;
using aerodt::communication::python::PilotInputOf;
using aerodt::communication::python::StartPointOf;
using aerodt::communication::python::ToJson;
using aerodt::communication::python::Truthy;
using aerodt::foundation::records::Json;
using mission::ManualAutopilot;

namespace {

using Triple = std::tuple<double, double, double>;

[[nodiscard]] ManualAutopilot FromPlan(const py::handle& plan, const py::handle& origin) {
  static const Key kLegs("legs");
  static const Key kRequest("request");
  Json route = Json::Object();
  if (const py::object legs = FieldIf(plan, kLegs)) route.Set("legs", ToJson(legs));
  if (const py::object request = FieldIf(plan, kRequest)) route.Set("request", ToJson(request));
  return ManualAutopilot(route, StartPointOf(origin));
}

void Engage(ManualAutopilot& autopilot, const py::handle& sample) {
  static const Key kHeading("heading_deg");
  const bool flown = !autopilot.Segments().empty() && Truthy(sample);  // without a route nothing looks at the sample
  const mission::AircraftMotion motion = flown ? AircraftMotionOf(sample) : mission::AircraftMotion{};
  const mission::AircraftMotion* const last = flown ? &motion : nullptr;
  if (!autopilot.Refusal(last)) {
    NeedPlace(sample, {"longitude", "latitude", "altitude_m"});
    static_cast<void>(Field(sample, kHeading));
  }
  autopilot.Engage(last);
}

[[nodiscard]] std::optional<Triple> Update(ManualAutopilot& autopilot, const py::handle& sample, const py::handle& command) {
  if (!autopilot.Enabled()) return std::nullopt;
  const mission::AircraftMotion motion = AircraftMotionOf(sample);
  const mission::PilotInput pilot = PilotInputOf(command);
  if (!ManualAutopilot::ReasonToLetGo(motion, pilot)) NeedPlace(sample, {"longitude", "latitude", "altitude_m"});
  const auto goal = autopilot.Update(motion, pilot);
  if (!goal) return std::nullopt;
  return Triple(goal->heading_deg, goal->down_m, goal->speed_mps);
}

[[nodiscard]] py::dict Snapshot(const ManualAutopilot& autopilot) {
  const mission::AutopilotState state = autopilot.State();
  py::dict seen;
  seen["enabled"] = state.enabled;
  seen["mode"] = "NAV_ALT_SPEED";
  seen["autothrottle"] = true;
  seen["target_speed_mps"] = state.target_speed_mps;
  seen["waypoint"] = state.waypoint;
  seen["message"] = state.message;
  return seen;
}

[[nodiscard]] Triple Tuple(const mission::LocalPosition& place) { return {place.north_m, place.east_m, place.down_m}; }

}  // namespace

AERODT_PYTHON_BINDING(manual_autopilot) {
  py::class_<ManualAutopilot>(module, "ManualAutopilot")
      .def(py::init(&FromPlan), py::arg("plan"), py::arg("origin"))
      .def("engage", &Engage, py::arg("s"))
      .def("update", &Update, py::arg("s"), py::arg("command"))
      .def("disable", &ManualAutopilot::Disable, py::arg("reason") = "AP OFF")
      .def("snapshot", &Snapshot)
      .def("set_turn", [](ManualAutopilot& autopilot, double acceleration_mps2,
                          double slowest_mps) { autopilot.SetTurn({acceleration_mps2, slowest_mps}); },
           py::arg("acceleration_mps2"), py::arg("slowest_mps"),
           "What the aircraft can fly; the default is for every aircraft.")
      .def_property("enabled", &ManualAutopilot::Enabled,
                    [](ManualAutopilot& autopilot, bool enabled) { autopilot.Assume(enabled, autopilot.Reason()); })
      .def_property(
          "reason", &ManualAutopilot::Reason,
          [](ManualAutopilot& autopilot, std::string reason) { autopilot.Assume(autopilot.Enabled(), std::move(reason)); })
      .def_property_readonly("index", &ManualAutopilot::Index)
      .def_property_readonly("segments",
                             [](const ManualAutopilot& autopilot) {
                               std::vector<std::pair<Triple, Triple>> pieces;
                               for (const auto& segment : autopilot.Segments()) {
                                 pieces.emplace_back(Tuple(segment.from), Tuple(segment.to));
                               }
                               return pieces;
                             })
      .def_property_readonly("speeds", [](const ManualAutopilot& autopilot) {
        std::vector<double> speeds;
        for (const auto& segment : autopilot.Segments()) speeds.push_back(segment.speed_mps);
        return speeds;
      });
}

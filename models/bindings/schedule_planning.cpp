#include "aerodt/models/schedule_planning.hpp"
#include "day_values.hpp"

namespace python = aerodt::communication::python;
namespace models = aerodt::models;
using namespace aerodt::models::bindings;
using aerodt::foundation::records::Json;
using python::Field;
using python::FieldIf;
using python::Key;

namespace {

// ToJson for texts with half a character as well: they are refused in the words of the calculation.
Json ValueFrom(py::handle value) { return PyUnicode_Check(value.ptr()) ? Json(AnyText(value)) : python::ToJson(value); }

Json FloorsFrom(py::handle floors) {
  Json::Record record;
  for (const auto& [phase, given] : py::reinterpret_borrow<py::dict>(floors))
    record.Append(AnyText(py::str(phase)), ValueFrom(given));
  return Json(std::move(record));
}

// Only what the calculation knows is read: a request may carry anything besides.
models::PlanningValues PlanningFrom(const py::object& request) {
  static const Key kKnown[]{Key("fato_headway_s"), Key("arrival_entry_headway_s"), Key("turnaround_recovery_s"),
                            Key("native_air_allowance_s"), Key("phase_floor_s")};
  if (request.is_none()) return {};
  if (!PyDict_Check(request.ptr())) return models::PlanningValues::FromRecord(Json(Json::List()));  // refused in its words
  Json::Record known;
  for (const Key& name : kKnown) {
    if (PyObject* const value = PyDict_GetItemWithError(request.ptr(), name.ptr())) {
      known.Append(std::string(python::Text(name.ptr())), PyDict_Check(value) ? FloorsFrom(value) : ValueFrom(value));
    } else if (PyErr_Occurred()) {
      throw py::error_already_set();
    }
  }
  return models::PlanningValues::FromRecord(Json(std::move(known)));
}

// `float(record.get(name) or 0)`
double SecondsOrNone(py::handle record, const Key& name) {
  const py::object value = FieldIf(record, name);
  return python::Truthy(value) ? Number(value) : 0.0;
}

py::dict ApplyPhaseFloors(const py::object& timing, const py::object& planning) {
  struct Phase {
    Key name;
    double models::LegOption::* value;
  };
  using Leg = models::LegOption;
  static const Phase kPhases[]{{Key("gate_out_s"), &Leg::gate_out_s}, {Key("takeoff_s"), &Leg::takeoff_s},
                               {Key("climb_s"), &Leg::climb_s},       {Key("descent_s"), &Leg::descent_s},
                               {Key("landing_s"), &Leg::landing_s},   {Key("gate_in_s"), &Leg::gate_in_s}};
  static const Key kCruise("cruise_s");
  const models::PlanningValues values = PlanningFrom(planning);
  py::dict result = NewDict(timing);
  Leg leg;
  for (const auto& [name, value] : kPhases) leg.*value = SecondsOrNone(result, name);
  leg.cruise_s = SecondsOrNone(result, kCruise);
  models::ApplyPhaseFloors(leg, values);
  for (const auto& [name, value] : kPhases) result[py::handle(name.ptr())] = leg.*value;
  result["airborne_reference_s"] = leg.airborne_reference_s;
  result["air_s"] = leg.air_s;
  result["planning_calibration_id"] = models::kPlanningCalibration;
  return result;
}

py::list EventSpecs(const py::object& origin, const py::object& destination, const py::object& timing,
                    const py::object& planning) {
  static const Key kGateOut("gate_out_s"), kTakeoff("takeoff_s"), kAir("air_s"), kLanding("landing_s"), kDescent("descent_s"),
      kFrom("from_fato"), kTo("to_fato"), kPath("route_path");
  const models::PlanningValues values = PlanningFrom(planning);
  models::LegOption leg;
  leg.gate_out_s = Number(Field(timing, kGateOut));
  leg.takeoff_s = Number(Field(timing, kTakeoff));
  leg.air_s = Number(Field(timing, kAir));
  leg.landing_s = Number(Field(timing, kLanding));
  leg.descent_s = SecondsOrNone(timing, kDescent);
  leg.from_fato = TextOrEmpty(FieldIf(timing, kFrom));
  leg.to_fato = TextOrEmpty(FieldIf(timing, kTo));
  if (const py::object path = FieldIf(timing, kPath)) {
    std::vector<std::string> nodes;
    for (const auto node : path) nodes.push_back(AnyText(node));
    leg.route_path = std::make_shared<const std::vector<std::string>>(std::move(nodes));
  }
  py::list events;
  for (const models::SlotEvent& event : models::SlotEventsOf(AnyText(origin), AnyText(destination), leg, values))
    events.append(py::make_tuple(python::FromJson(Json(event.Key())), event.offset_s, event.headway_s, event.KindText()));
  return events;
}

}  // namespace

AERODT_PYTHON_BINDING(schedule_planning) {
  TranslateRefusals();
  module.attr("SCHEMA_VERSION") = models::kPlanningSchemaVersion;
  module.attr("CALIBRATION_ID") = models::kPlanningCalibration;
  module.def("validate", [](const py::object& raw) { return PlanningFrom(raw).ToRecord(); }, py::arg("raw") = py::none(),
             "Validated planning parameters; partial mappings may override defaults.");
  module.def("apply_phase_floors", &ApplyPhaseFloors, py::arg("timing"), py::arg("planning") = py::none(),
             "Apply calibrated terminal floors while keeping route cruise time exact.");
  module.def("event_specs", &EventSpecs, py::arg("origin"), py::arg("destination"), py::arg("timing"),
             py::arg("planning") = py::none(),
             "Capacity events (key, offset from off-block, headway, kind) of one planned leg.");
}

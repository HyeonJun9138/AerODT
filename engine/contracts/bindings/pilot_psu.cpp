// The messages between a pilot and the traffic manager for Python: frozen records with the abilities of a frozen dataclass.
#include "aerodt/engine/contracts/pilot_psu.hpp"

#include <cstddef>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/frozen_record.hpp"

namespace contracts = aerodt::engine::contracts;

namespace {

using namespace aerodt::communication::python;

using RequestObject = FrozenObject<contracts::PilotPsuRequest, 10>;
using ReportObject = FrozenObject<contracts::PilotPsuReport, 11>;
using AnswerObject = FrozenObject<contracts::PsuPilotMessage, 16>;

// ---- members from Python -----------------------------------------------------------------------------------------------

// None is an identifier that was left out.
[[nodiscard]] std::string Identifier(const py::object& value) { return value.is_none() ? "" : std::string(Text(value)); }
[[nodiscard]] std::optional<std::string> TextIf(const py::object& value) {
  if (value.is_none()) return std::nullopt;
  return std::string(Text(value));
}
[[nodiscard]] std::string Shown(const py::object& value) { return py::str(value).cast<std::string>(); }
// 1.0 is version 1 as well.
[[nodiscard]] std::int64_t Version(const py::object& value) {
  return value.equal(py::int_(contracts::kPilotPsuSchemaVersion)) ? contracts::kPilotPsuSchemaVersion : 0;
}
// What float() makes of it, with its errors.
[[nodiscard]] double TakeTime(py::object& value) {
  value = py::float_(value);
  return Real(value);
}
// Only a whole number counts, and True is none.
[[nodiscard]] std::int64_t Count(const py::object& value) {
  if (!PyLong_Check(value.ptr()) || PyBool_Check(value.ptr())) return 0;
  int overflow = 0;
  const long long count = PyLong_AsLongLongAndOverflow(value.ptr(), &overflow);
  return overflow ? 0 : count;
}

// Each of these fills the C++ message in the order in which it is checked, so that the first mistake is the one reported.

void Settle(RequestObject& made) {
  auto& [message_id, flight_id, aircraft_id, pilot_id, psu_id, kind, issued_at_s, sequence, eta_s, schema_version] =
      made.values;
  made.record = {.message_id = Identifier(message_id),
                 .flight_id = Identifier(flight_id),
                 .aircraft_id = Identifier(aircraft_id),
                 .pilot_id = Identifier(pilot_id),
                 .psu_id = Identifier(psu_id),
                 .eta_s = std::nullopt,
                 .schema_version = Version(schema_version)};
  contracts::PilotPsuRequest& message = made.record;
  message.Validate();
  message.kind = contracts::PilotRequestKindOf(Shown(kind));
  message.issued_at_s = TakeTime(issued_at_s);
  message.Validate();
  message.sequence = Count(sequence);
  message.Validate();
  if (!eta_s.is_none()) message.eta_s = TakeTime(eta_s);
  message.Validate();
}

void Settle(ReportObject& made) {
  auto& [message_id, flight_id, aircraft_id, pilot_id, psu_id, kind, issued_at_s, sequence, reference_message_id, reason,
         schema_version] = made.values;
  made.record = {.message_id = Identifier(message_id),
                 .flight_id = Identifier(flight_id),
                 .aircraft_id = Identifier(aircraft_id),
                 .pilot_id = Identifier(pilot_id),
                 .psu_id = Identifier(psu_id),
                 .reference_message_id = TextIf(reference_message_id),
                 .reason = Identifier(reason),
                 .schema_version = Version(schema_version)};
  contracts::PilotPsuReport& message = made.record;
  message.Validate();
  message.kind = contracts::PilotReportKindOf(Shown(kind));
  message.issued_at_s = TakeTime(issued_at_s);
  message.Validate();
  message.sequence = Count(sequence);
  message.Validate();
}

void Settle(AnswerObject& made) {
  auto& [message_id, request_message_id, flight_id, aircraft_id, psu_id, pilot_id, kind, outcome, reason, issued_at_s,
         expires_at_s, sequence, vertiport_id, fato_id, stand_id, schema_version] = made.values;
  made.record = {.message_id = Identifier(message_id),
                 .request_message_id = Identifier(request_message_id),
                 .flight_id = Identifier(flight_id),
                 .aircraft_id = Identifier(aircraft_id),
                 .psu_id = Identifier(psu_id),
                 .pilot_id = Identifier(pilot_id),
                 .reason = Identifier(reason),
                 .vertiport_id = TextIf(vertiport_id),
                 .fato_id = TextIf(fato_id),
                 .stand_id = TextIf(stand_id),
                 .schema_version = Version(schema_version)};
  contracts::PsuPilotMessage& message = made.record;
  message.Validate();
  message.kind = contracts::PsuMessageKindOf(Shown(kind));
  message.outcome = contracts::PsuOutcomeOf(Shown(outcome));
  message.issued_at_s = message.expires_at_s = TakeTime(issued_at_s);
  message.Validate();
  message.expires_at_s = TakeTime(expires_at_s);
  message.Validate();
  message.sequence = Count(sequence);
  message.Validate();
}

// ---- the wire ----------------------------------------------------------------------------------------------------------

// The fixed envelope is checked before a typed message is made.
template <typename Object>
[[nodiscard]] py::object FromWire(const py::object& payload, const char* message_type, const char* direction) {
  const auto dict = py::reinterpret_borrow<py::object>(reinterpret_cast<PyObject*>(&PyDict_Type));
  const py::dict members = dict(payload);
  for (const auto& [name, expected] : {std::pair{"message_type", message_type}, std::pair{"direction", direction}}) {
    if (!members.attr("pop")(name, expected).equal(py::str(expected))) {
      throw std::invalid_argument(std::string("expected ") + name + " " + expected);
    }
  }
  return py::type::of<Object>()(**members);
}

// `message.__dict__`, as every dataclass has it. A type that exists does not let anybody set this name, so it goes directly
// into the table where Python looks for the attributes of the objects.
void AddMembersDict(py::handle type) {
  const py::cpp_function members([](const py::object& self) {
    py::dict found;
    for (const py::handle name : py::type::of(self).attr("__match_args__")) found[name] = self.attr(name);
    return found;
  });
  const py::object property = py::handle(reinterpret_cast<PyObject*>(&PyProperty_Type))(members);
  auto* const python_type = reinterpret_cast<PyTypeObject*>(type.ptr());
  if (PyDict_SetItemString(python_type->tp_dict, "__dict__", property.ptr()) != 0) throw py::error_already_set();
  PyType_Modified(python_type);
}

template <typename Object>
void AddWire(py::class_<Object>& type, const char* message_type, const char* direction) {
  type.def("as_dict", [](const Object& self) { return self.record.ToRecord(); })
      .def_static("from_dict", [message_type, direction](const py::object& payload) {
        return FromWire<Object>(payload, message_type, direction);
      }, py::arg("payload"));
  AddMembersDict(type);
}

// ---- names -------------------------------------------------------------------------------------------------------------

template <typename Value, std::size_t kCount>
[[nodiscard]] py::frozenset NamesOf(const Value (&values)[kCount]) {
  py::list names;
  for (const Value value : values) names.append(contracts::NameOf(value));
  return py::frozenset(names);
}

template <typename Value, std::size_t kCount>
[[nodiscard]] std::optional<Value> Known(const Value (&values)[kCount], const py::object& name) {
  for (const Value value : values) {
    if (name.equal(py::str(contracts::NameOf(value)))) return value;
  }
  return std::nullopt;
}

[[nodiscard]] std::string_view AnswerKind(const py::object& pilot_kind, const py::object& outcome) {
  auto asked = Known(contracts::kPilotRequestKinds, pilot_kind);
  if (!asked) asked = Known(contracts::kPilotReportKinds, pilot_kind);
  // An outcome nobody knows holds nobody back.
  const auto told = Known(contracts::kPsuOutcomes, outcome).value_or(contracts::PsuOutcome::kInformation);
  const auto answer = contracts::AnswerKind(asked.value_or(contracts::PilotMessageKind::kDeparture), told);
  if (!asked && answer == contracts::PsuMessageKind::kDepartureResponse) {
    PyErr_SetObject(PyExc_KeyError, py::handle(PyExc_KeyError)(pilot_kind).ptr());  // KeyError(None) as well
    throw py::error_already_set();
  }
  return contracts::NameOf(answer);
}

constexpr const char* kPythonModule = "engine.contracts.pilot_psu";

}  // namespace

AERODT_PYTHON_BINDING(pilot_psu) {
  module.attr("SCHEMA_VERSION") = contracts::kPilotPsuSchemaVersion;
  module.attr("PILOT_REQUEST_KINDS") = NamesOf(contracts::kPilotRequestKinds);
  module.attr("PILOT_REPORT_KINDS") = NamesOf(contracts::kPilotReportKinds);
  module.attr("PSU_MESSAGE_KINDS") = NamesOf(contracts::kPsuMessageKinds);
  module.attr("PSU_OUTCOMES") = NamesOf(contracts::kPsuOutcomes);
  module.def("new_message_id", &contracts::NewMessageId, py::arg("prefix"));
  module.def("psu_message_kind", &AnswerKind, py::arg("pilot_kind"), py::arg("outcome"),
             "Map a request or report result to the PSU message it is answered with.");

  const py::object none = py::none(), version = py::int_(contracts::kPilotPsuSchemaVersion);
  auto request = DefineFrozen<RequestObject>(
      module, "PilotPsuRequest", kPythonModule, "Pilot -> PSU request. Sending it never grants authority by itself.",
      {{"message_id"}, {"flight_id"}, {"aircraft_id"}, {"pilot_id"}, {"psu_id"}, {"kind"}, {"issued_at_s"}, {"sequence"},
       {"eta_s", none}, {"schema_version", version}},
      &Settle);
  AddWire(request, "pilot_psu_request", "pilot_to_psu");
  auto report = DefineFrozen<ReportObject>(
      module, "PilotPsuReport", kPythonModule, "Pilot -> PSU report of an observed fact, acknowledgement or inability.",
      {{"message_id"}, {"flight_id"}, {"aircraft_id"}, {"pilot_id"}, {"psu_id"}, {"kind"}, {"issued_at_s"}, {"sequence"},
       {"reference_message_id", none}, {"reason", py::str("")}, {"schema_version", version}},
      &Settle);
  AddWire(report, "pilot_psu_report", "pilot_to_psu");
  auto answer = DefineFrozen<AnswerObject>(
      module, "PsuPilotMessage", kPythonModule, "PSU -> Pilot response, clearance, directive or information message.",
      {{"message_id"}, {"request_message_id"}, {"flight_id"}, {"aircraft_id"}, {"psu_id"}, {"pilot_id"}, {"kind"}, {"outcome"},
       {"reason"}, {"issued_at_s"}, {"expires_at_s"}, {"sequence"}, {"vertiport_id", none}, {"fato_id", none},
       {"stand_id", none}, {"schema_version", version}},
      &Settle);
  AddWire(answer, "psu_pilot_message", "psu_to_pilot");
}

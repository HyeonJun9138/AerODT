#include "aerodt/engine/contracts/vertiport_resources.hpp"

#include <pybind11/operators.h>

#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"

namespace contracts = aerodt::engine::contracts;

namespace {

using aerodt::communication::python::Access;
using aerodt::communication::python::DefineAttribute;
using contracts::VertiportResourceReport;
using contracts::VertiportResourceState;

constexpr const char* kStateFields[] = {"resource_id", "resource_type", "operational_state",
                                        "occupant_id", "reservation_id", "revision"};
constexpr const char* kReportFields[] = {"vertiport_id", "sequence", "observed_s", "valid_until_s",
                                         "resources", "operator_id", "schema_version"};

// Numbers are read as int() and float() read them, with their errors. True is no number of anything here.
[[nodiscard]] std::int64_t Whole(const py::object& value) { return py::int_(value).cast<std::int64_t>(); }
[[nodiscard]] std::int64_t Count(const py::object& value) { return PyBool_Check(value.ptr()) ? -1 : Whole(value); }
[[nodiscard]] double Real(const py::object& value) { return py::float_(value).cast<double>(); }
// None is an identifier that was left out.
[[nodiscard]] std::string Identifier(const py::object& value) { return value.is_none() ? "" : value.cast<std::string>(); }
[[nodiscard]] std::string Shown(const py::object& value) { return py::str(value).cast<std::string>(); }

[[nodiscard]] VertiportResourceState StateOf(const py::object& resource_id, const py::object& resource_type,
                                             const py::object& operational_state, std::optional<std::string> occupant_id,
                                             std::optional<std::string> reservation_id, const py::object& revision) {
  VertiportResourceState state;
  state.resource_id = Identifier(resource_id);
  if (state.resource_id.empty()) state.Validate();  // the first thing a report is refused for
  state.resource_type = contracts::ResourceTypeOf(Shown(resource_type));
  state.operational_state = contracts::OperationalStateOf(Shown(operational_state));
  state.occupant_id = std::move(occupant_id);
  state.reservation_id = std::move(reservation_id);
  state.revision = Count(revision);
  state.Validate();
  return state;
}

[[nodiscard]] std::shared_ptr<VertiportResourceReport> ReportOf(const py::object& vertiport_id, const py::object& sequence,
                                                                const py::object& observed_s, const py::object& valid_until_s,
                                                                const py::object& resources, const py::object& operator_id,
                                                                const py::object& schema_version) {
  auto report = std::make_shared<VertiportResourceReport>();
  report->schema_version = Whole(schema_version);
  report->vertiport_id = Identifier(vertiport_id);
  report->operator_id = Identifier(operator_id);
  report->sequence = Count(sequence);
  report->observed_s = Real(observed_s);
  report->valid_until_s = Real(valid_until_s);
  for (const py::handle resource : py::iter(resources)) {
    report->resources.push_back(resource.cast<const VertiportResourceState&>());
  }
  report->Validate();
  return report;
}

// The message as another program sent it. A field that is missing counts as None, whatever its default is.
[[nodiscard]] VertiportResourceState StateFromMessage(const py::object& message) {
  const auto given = [&message](const char* name) -> py::object { return message.attr("get")(name); };
  return StateOf(given("resource_id"), given("resource_type"), given("operational_state"),
                 given("occupant_id").cast<std::optional<std::string>>(),
                 given("reservation_id").cast<std::optional<std::string>>(), given("revision"));
}

[[nodiscard]] std::shared_ptr<VertiportResourceReport> ReportFromMessage(const py::object& message) {
  const auto get = message.attr("get");
  if (!get("message_type", "vertiport_resource_report").equal(py::str("vertiport_resource_report"))) {
    throw std::invalid_argument("not a vertiport resource report");
  }
  py::list resources;
  for (const py::handle resource : py::iter(get("resources", py::tuple()))) {
    resources.append(StateFromMessage(py::reinterpret_borrow<py::object>(resource)));
  }
  return ReportOf(get("vertiport_id"), get("sequence"), get("observed_s"), get("valid_until_s"), resources,
                  get("operator_id"), get("schema_version"));
}

[[nodiscard]] py::tuple States(const py::object& self) {
  const auto& resources = self.cast<const VertiportResourceReport&>().resources;
  py::tuple states(resources.size());
  for (std::size_t i = 0; i < resources.size(); ++i) {
    states[i] = py::cast(resources[i], py::return_value_policy::reference_internal, self);
  }
  return states;
}

// The manners of a frozen dataclass: compared, hashed, printed, copied and pickled by its fields, in the order in which the
// constructor takes them.
template <typename Class, std::size_t kCount>
void AddFieldManners(Class& type, const char* name, const char* const (&fields)[kCount]) {
  type.attr("__module__") = "engine.contracts.vertiport_resources";  // where another process imports it from
  const auto values = [&fields](const py::object& self) {
    py::tuple result(kCount);
    for (std::size_t i = 0; i < kCount; ++i) result[i] = self.attr(fields[i]);
    return result;
  };
  type.def(py::self == py::self)
      .def("__hash__", [values](const py::object& self) { return py::hash(values(self)); })
      .def("__reduce__", [values](const py::object& self) { return py::make_tuple(py::type::of(self), values(self)); })
      .def("__repr__", [values, &fields, name](const py::object& self) {
        const py::tuple shown = values(self);
        std::string text = std::string(name) + "(";
        for (std::size_t i = 0; i < kCount; ++i) {
          text += std::string(i ? ", " : "") + fields[i] + "=" + py::repr(shown[i]).template cast<std::string>();
        }
        return text + ")";
      });
}

// Nothing for a kind of resource no operator reports: a question about it has the empty answer.
[[nodiscard]] std::optional<contracts::ResourceType> Reported(std::string_view name) {
  for (const auto type : contracts::kResourceTypes) {
    if (contracts::NameOf(type) == name) return type;
  }
  return std::nullopt;
}

[[nodiscard]] std::string_view View(const py::handle& text) {
  if (!PyUnicode_Check(text.ptr())) return {};
  Py_ssize_t size = 0;
  const char* const data = PyUnicode_AsUTF8AndSize(text.ptr(), &size);
  if (!data) throw py::error_already_set();
  return {data, static_cast<std::size_t>(size)};
}

}  // namespace

AERODT_PYTHON_BINDING(vertiport_resources) {
  module.attr("SCHEMA_VERSION") = contracts::kVertiportReportSchemaVersion;
  py::list types;
  for (const auto type : contracts::kResourceTypes) types.append(contracts::NameOf(type));
  module.attr("RESOURCE_TYPES") = py::frozenset(types);
  py::list states;
  for (const auto state : contracts::kOperationalStates) states.append(contracts::NameOf(state));
  module.attr("OPERATIONAL_STATES") = py::frozenset(states);

  py::class_<VertiportResourceState> state(module, "VertiportResourceState",
                                           "One resource as reported by the operator that owns the facility.");
  state
      .def(py::init(&StateOf), py::arg("resource_id"), py::arg("resource_type"), py::arg("operational_state") = "available",
           py::arg("occupant_id") = py::none(), py::arg("reservation_id") = py::none(), py::arg("revision") = 0)
      .def_property_readonly("resource_type",
                             [](const VertiportResourceState& self) { return contracts::NameOf(self.resource_type); })
      .def_property_readonly("operational_state",
                             [](const VertiportResourceState& self) { return contracts::NameOf(self.operational_state); })
      .def_property_readonly("usable", &VertiportResourceState::Usable)
      .def("as_dict", &VertiportResourceState::ToRecord)
      .def_static("from_dict", &StateFromMessage, py::arg("value"));
  DefineAttribute(state, "resource_id", &VertiportResourceState::resource_id, Access::kRead);
  DefineAttribute(state, "occupant_id", &VertiportResourceState::occupant_id, Access::kRead);
  DefineAttribute(state, "reservation_id", &VertiportResourceState::reservation_id, Access::kRead);
  DefineAttribute(state, "revision", &VertiportResourceState::revision, Access::kRead);
  AddFieldManners(state, "VertiportResourceState", kStateFields);

  py::class_<VertiportResourceReport, std::shared_ptr<VertiportResourceReport>> report(
      module, "VertiportResourceReport", "Immutable ICD payload emitted by exactly one vertiport operator.");
  report
      .def(py::init(&ReportOf), py::arg("vertiport_id"), py::arg("sequence"), py::arg("observed_s"), py::arg("valid_until_s"),
           py::arg("resources"), py::arg("operator_id"), py::arg("schema_version") = contracts::kVertiportReportSchemaVersion)
      .def_property_readonly("resources", &States)
      .def(
          "resource",
          [](const py::object& self, const py::handle& resource_type, const py::handle& resource_id) -> py::object {
            const std::string_view type = View(resource_type);
            const std::string_view id = View(resource_id);
            for (const auto& resource : self.cast<const VertiportResourceReport&>().resources) {
              if (resource.resource_id == id && contracts::NameOf(resource.resource_type) == type) {
                return py::cast(resource, py::return_value_policy::reference_internal, self);
              }
            }
            return py::none();
          },
          py::arg("resource_type"), py::arg("resource_id"))
      // Whole questions, so that a caller does not walk the resources one by one.
      .def(
          "usable_by",
          [](const VertiportResourceReport& self, std::string_view type, std::string_view id,
             std::optional<std::string_view> owner) {
            const auto reported = Reported(type);
            return reported && self.UsableBy(*reported, id, owner);
          },
          py::arg("resource_type"), py::arg("resource_id"), py::arg("owner") = py::none())
      .def(
          "usable_count",
          [](const VertiportResourceReport& self, std::string_view type) {
            const auto reported = Reported(type);
            return reported ? self.UsableCount(*reported) : 0;
          },
          py::arg("resource_type"))
      .def(
          "occupants",
          [](const VertiportResourceReport& self, std::string_view type) {
            const auto reported = Reported(type);
            return reported ? self.Occupants(*reported) : std::vector<VertiportResourceReport::Holder>{};
          },
          py::arg("resource_type"))
      .def(
          "reservations",
          [](const VertiportResourceReport& self, std::string_view type) {
            const auto reported = Reported(type);
            return reported ? self.Reservations(*reported) : std::vector<VertiportResourceReport::Holder>{};
          },
          py::arg("resource_type"))
      .def("as_dict", &VertiportResourceReport::ToRecord)
      .def_static("from_dict", &ReportFromMessage, py::arg("value"));
  DefineAttribute(report, "vertiport_id", &VertiportResourceReport::vertiport_id, Access::kRead);
  DefineAttribute(report, "sequence", &VertiportResourceReport::sequence, Access::kRead);
  DefineAttribute(report, "observed_s", &VertiportResourceReport::observed_s, Access::kRead);
  DefineAttribute(report, "valid_until_s", &VertiportResourceReport::valid_until_s, Access::kRead);
  DefineAttribute(report, "operator_id", &VertiportResourceReport::operator_id, Access::kRead);
  DefineAttribute(report, "schema_version", &VertiportResourceReport::schema_version, Access::kRead);
  AddFieldManners(report, "VertiportResourceReport", kReportFields);
}

// `aircraft.external` as the Python around it knows it: `external['since_s']`, `external.setdefault('reports', {})`.
#include "hand_flying.hpp"  // first: the casters have to be known before anything uses them

#include "aerodt/engine/simulation/hand_leg.hpp"

#include <memory>
#include <utility>
#include <variant>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "aerodt/communication/python/map_view.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/route_casters.hpp"

namespace python = aerodt::communication::python;
namespace contracts = aerodt::engine::contracts;
using aerodt::foundation::records::OrderedMap;
using python::HeldObject;
using python::RecordClass;

namespace aerodt::engine::simulation {

namespace {

struct ModuleNames {
  py::object time, psu_id, pilot_id;

  [[nodiscard]] bool operator==(const ModuleNames& other) const {
    return time.is(other.time) && psu_id.is(other.psu_id) && pilot_id.is(other.pilot_id);
  }
};

[[nodiscard]] std::shared_ptr<const HandFlyingSources> SourcesOf(const ModuleNames& names) {
  auto sources = std::make_shared<HandFlyingSources>(*HandFlyingSources::OfProgram());
  if (!PyModule_Check(names.time.ptr())) {
    sources->steady_clock = [clock = std::make_shared<const HeldObject>(names.time)] {
      const py::gil_scoped_acquire lock;
      return clock->Get().attr("monotonic")().cast<double>();
    };
  }
  sources->new_message_id = [psu = std::make_shared<const HeldObject>(names.psu_id),
                             pilot = std::make_shared<const HeldObject>(names.pilot_id)](std::string_view prefix) {
    const py::gil_scoped_acquire lock;
    return (prefix == "psu" ? psu : pilot)->Get()(py::str(prefix.data(), prefix.size())).cast<std::string>();
  };
  return sources;
}

}  // namespace

std::shared_ptr<const HandFlyingSources> SourcesOfModules() {
  static const python::Key kTime("time"), kNewId("new_message_id");
  static auto* const procedure = new py::object(py::module_::import("engine.simulation.manual_procedure"));
  static auto* const takeover = new py::object(py::module_::import("engine.simulation.manual_takeover"));
  static auto* const written = new py::object(py::module_::import("engine.contracts.pilot_psu").attr("new_message_id"));
  // The last ones are kept as long as they stand there.
  static auto* const last = new std::pair<std::optional<ModuleNames>, std::shared_ptr<const HandFlyingSources>>;
  ModuleNames names{python::Attribute(*procedure, kTime), python::Attribute(*procedure, kNewId),
                    python::Attribute(*takeover, kNewId)};
  if (PyModule_Check(names.time.ptr()) && names.psu_id.is(*written) && names.pilot_id.is(*written)) {
    *last = {};
    return HandFlyingSources::OfProgram();
  }
  if (!last->first || !(*last->first == names)) *last = {names, SourcesOf(names)};
  return last->second;
}

namespace {

using Reports = OrderedMap<std::string, double>;
using Requests = OrderedMap<std::string, PilotMessagePtr>;
using Answered = OrderedMap<std::string, AnsweredMessage>;

template <typename Class>
[[nodiscard]] py::object MessageClass() {
  const char* const name = std::is_same_v<Class, contracts::PilotPsuRequest> ? "PilotPsuRequest" : "PilotPsuReport";
  return py::module_::import("engine.contracts.pilot_psu").attr(name);
}
[[nodiscard]] py::object FromMessage(const PilotMessage& message) {
  return std::visit(
      [](const auto& sent) {
        return MessageClass<std::decay_t<decltype(sent)>>().attr("from_dict")(python::FromJson(sent.ToRecord()));
      },
      message);
}
[[nodiscard]] PilotMessagePtr ToMessage(const py::handle& given) {
  const Json told = python::ToJson(given.attr("as_dict")());
  const auto fill = [&told](auto message, contracts::PilotMessageKind kind) {
    message.message_id = told.At("message_id").AsText();
    message.flight_id = told.At("flight_id").AsText();
    message.aircraft_id = told.At("aircraft_id").AsText();
    message.pilot_id = told.At("pilot_id").AsText();
    message.psu_id = told.At("psu_id").AsText();
    message.kind = kind;
    message.issued_at_s = told.At("issued_at_s").AsReal();
    message.sequence = told.At("sequence").AsInteger();
    return message;
  };
  const std::string& kind = told.At("kind").AsText();
  if (py::isinstance(given, MessageClass<contracts::PilotPsuRequest>())) {
    auto request = fill(contracts::PilotPsuRequest(), contracts::PilotRequestKindOf(kind));
    request.eta_s = told.RealIf("eta_s");
    return std::make_shared<const PilotMessage>(std::move(request));
  }
  auto report = fill(contracts::PilotPsuReport(), contracts::PilotReportKindOf(kind));
  report.reference_message_id = told.TextIf("reference_message_id");
  report.reason = told.TextOr("reason", "");
  return std::make_shared<const PilotMessage>(std::move(report));
}

[[nodiscard]] py::object FromProgress(const RouteProgress& progress) {
  py::dict told;
  told["route_key"] = python::FromRouteKey(progress.route_key);
  told["phase_index"] = progress.phase_index;
  told["segment_index"] = progress.segment_index;
  told["fraction"] = progress.fraction;
  return std::move(told);
}
[[nodiscard]] std::optional<RouteProgress> ToProgress(const py::object& given) {
  static const python::Key kRoute("route_key"), kPhase("phase_index"), kSegment("segment_index"), kFraction("fraction");
  if (!python::Truthy(given)) return std::nullopt;
  RouteProgress progress;
  if (const py::object key = python::FieldIf(given, kRoute)) progress.route_key = python::ToRouteKey(key);
  progress.phase_index = python::Field(given, kPhase).cast<std::int64_t>();
  progress.segment_index = python::Field(given, kSegment).cast<std::int64_t>();
  if (const py::object fraction = python::FieldIf(given, kFraction)) progress.fraction = python::Real(fraction);
  return progress;
}

// The answers and what was asked for them are two dicts in Python and one map here.
void DefineAnswered(RecordClass<HandLeg>& leg) {
  const auto has = [](const HandLeg& self) { return self.answered != nullptr; };
  const auto erase = [](HandLeg& self) { self.answered.reset(); };
  const auto fill = [](HandLeg& self, const py::object& given, const auto& put) {
    auto answered = std::make_shared<Answered>();
    if (!given.is_none()) {
      for (const auto& [id, value] : py::dict(given)) {
        const std::string message_id = id.template cast<std::string>();
        const AnsweredMessage* const known = self.answered ? self.answered->Find(message_id) : nullptr;
        AnsweredMessage message = known ? *known : AnsweredMessage();
        put(message, python::ToJson(value));
        answered->Set(message_id, std::move(message));
      }
    }
    self.answered = std::move(answered);
  };
  const auto deepen = [](HandLeg& copy, const py::dict&) {
    if (copy.answered) copy.answered = std::make_shared<Answered>(*copy.answered);
  };
  leg.Custom("pilot_message_results", has,
             [](const HandLeg& self) {
               py::dict told;
               for (const auto& [id, message] : *self.answered) told[py::str(id)] = python::FromJson(Json(message.answer));
               return py::object(std::move(told));
             },
             [fill](HandLeg& self, const py::object& given) {
               fill(self, given, [](AnsweredMessage& message, Json value) { message.answer = std::move(value.AsRecord()); });
             },
             erase, deepen)
      .Custom("pilot_message_inputs", has,
              [](const HandLeg& self) {
                py::dict told;
                for (const auto& [id, message] : *self.answered)
                  told[py::str(id)] = py::tuple(python::FromJson(Json(message.inputs)));
                return py::object(std::move(told));
              },
              [fill](HandLeg& self, const py::object& given) {
                fill(self, given, [](AnsweredMessage& message, Json value) { message.inputs = std::move(value.AsList()); });
              },
              erase);
}

void DefineLeg(const py::module_& module) {
  RecordClass<HandLeg> leg(module, "HandLeg");
  leg.Optional("since_s", &HandLeg::since_s)
      .Optional("flight_id", &HandLeg::flight_id)
      .Optional("departed", &HandLeg::departed)
      .List("violations", &HandLeg::violations)
      .Optional("initial_priority_from_s", &HandLeg::initial_priority_from_s)
      .Optional("initial_priority_until_s", &HandLeg::initial_priority_until_s)
      .Optional("initial_prepare_s", &HandLeg::initial_prepare_s)
      .Flag("departure_pending", &HandLeg::departure_pending)
      .Optional("departure_requested_s", &HandLeg::departure_requested_s)
      .Optional("departure_check_s", &HandLeg::departure_check_s)
      .Optional("pose_received", &HandLeg::pose_received)
      .Optional("observed_takeoff_s", &HandLeg::observed_takeoff_s)
      .Optional("observed_landing_s", &HandLeg::observed_landing_s)
      .Optional("takeoff_cleared_s", &HandLeg::takeoff_cleared_s)
      .Optional("approach_cleared_s", &HandLeg::approach_cleared_s)
      .Optional("landing_cleared_s", &HandLeg::landing_cleared_s)
      .Flag("arrival_request_ready", &HandLeg::arrival_request_ready)
      .Flag("completed", &HandLeg::completed)
      .Custom("reports", [](const HandLeg& self) { return self.reports != nullptr; },
              [](const HandLeg& self) { return py::cast(python::MapView<Reports>(self.reports)); },
              [](HandLeg& self, const py::object& given) {
                auto reports = std::make_shared<Reports>();
                if (!given.is_none()) python::detail::FillFrom(*reports, given);
                self.reports = std::move(reports);
              },
              [](HandLeg& self) { self.reports.reset(); },
              [](HandLeg& copy, const py::dict&) {
                if (copy.reports) copy.reports = std::make_shared<Reports>(*copy.reports);
              })
      .List("communications", &HandLeg::communications)
      .Shared("last_answer", &HandLeg::last_answer)
      .Shared("last_psu_message", &HandLeg::last_psu_message)
      .Optional("psu_message_sequence", &HandLeg::psu_message_sequence)
      .Optional("pilot_message_sequence", &HandLeg::pilot_message_sequence)
      .Custom("active_psu_requests", [](const HandLeg& self) { return self.active_psu_requests != nullptr; },
              [](const HandLeg& self) {
                py::dict told;
                for (const auto& [kind, message] : *self.active_psu_requests) told[py::str(kind)] = FromMessage(*message);
                return py::object(std::move(told));
              },
              [](HandLeg& self, const py::object& given) {
                auto requests = std::make_shared<Requests>();
                if (!given.is_none()) {
                  for (const auto& [kind, message] : py::dict(given))
                    requests->Set(kind.cast<std::string>(), ToMessage(message));
                }
                self.active_psu_requests = std::move(requests);
              },
              [](HandLeg& self) { self.active_psu_requests.reset(); },
              [](HandLeg& copy, const py::dict&) {
                if (copy.active_psu_requests) copy.active_psu_requests = std::make_shared<Requests>(*copy.active_psu_requests);
              });
  DefineAnswered(leg);
  leg.Custom("pilot_route_progress", [](const HandLeg& self) { return self.pilot_route_progress.has_value(); },
             [](const HandLeg& self) { return FromProgress(*self.pilot_route_progress); },
             [](HandLeg& self, const py::object& given) { self.pilot_route_progress = ToProgress(given); },
             [](HandLeg& self) { self.pilot_route_progress.reset(); })
      .Others(&HandLeg::others);
}

}  // namespace

AERODT_PYTHON_BINDING(hand_leg, "scenario_engine", "pilot_psu") {
  python::BindMap<Reports>(module, "Reports");
  RecordClass<ManualViolation>(module, "ManualViolation")
      .Optional("kind", &ManualViolation::kind)
      .Optional("reason", &ManualViolation::reason)
      .Optional("time_s", &ManualViolation::time_s)
      .Nullable("flight_id", &ManualViolation::flight_id);
  RecordClass<Communication>(module, "Communication")
      .Optional("time_s", &Communication::time_s)
      .Optional("kind", &Communication::kind)
      .Optional("state", &Communication::state)
      .Optional("reason", &Communication::reason)
      .Optional("flight_id", &Communication::flight_id);
  python::BindList<std::shared_ptr<ManualViolation>>(module, "ManualViolationList");
  python::BindList<std::shared_ptr<Communication>>(module, "CommunicationList");
  DefineLeg(module);
}

}  // namespace aerodt::engine::simulation

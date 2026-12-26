#pragma once

// The methods of scenario_engine_log.cpp under their Python names.

#include "replaceable_engine.hpp"

namespace aerodt::engine::simulation {

template <typename EngineClass>
void DefineLogMethods(EngineClass& engine) {
  using communication::python::DefineReplaceable;
  using communication::python::detail::RememberReplaceable;
  using Asked = ReplaceableEngine::Asked;
  const auto methods = &ReplaceableEngine::methods;
  // What a line says besides its head: `**detail` in Python.
  RememberReplaceable(engine, "_record");
  engine.def("_record", [](ReplaceableEngine& self, double now_s, const std::string& kind, const FlightPtr& flight,
                           const py::kwargs& detail) {
    const Asked asked(self, ReplaceableEngine::kRecord);
    self.Record(now_s, kind, flight, DetailOf(detail));
  }, py::arg("now"), py::arg("kind"), py::arg("flight").none(false));
  engine.def("_decision", [](ReplaceableEngine& self, double now_s, const FlightPtr& flight, const std::string& node,
                             const std::string& outcome, const std::string& reason, const py::kwargs& detail) {
    self.CheckThread();
    self.RecordDecision(now_s, flight, node, outcome, reason, DetailOf(detail));
  }, py::arg("now"), py::arg("flight").none(false), py::arg("node"), py::arg("outcome"), py::arg("reason"));
  engine.def("_diagnostic", [](ReplaceableEngine& self, double now_s, const std::string& component, const std::string& kind,
                               const py::kwargs& detail) {
    self.CheckThread();
    self.RecordDiagnostic(now_s, component, kind, DetailOf(detail));
  }, py::arg("now"), py::arg("component"), py::arg("kind"));
  DefineReplaceable(engine, methods, "_audit_clearances", &ScenarioEngine::AuditClearances, py::arg("now"));
  engine.def_property_readonly("_decision_states", [](const ReplaceableEngine& self) { return self.decision_states; });
  engine.def_property_readonly("_ground_proposal_states",
                               [](const ReplaceableEngine& self) { return self.ground_proposal_states; });
}

}  // namespace aerodt::engine::simulation

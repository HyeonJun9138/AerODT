#include <memory>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/text_values.hpp"
#include "aerodt/solutions/aam/stakeholders/psu_rulebook.hpp"

namespace simulation = aerodt::engine::simulation;
namespace stakeholders = aerodt::solutions::aam::stakeholders;
using aerodt::foundation::records::Json;

namespace {

[[nodiscard]] stakeholders::RuleFigures FiguresFrom(const py::dict& context) {
  stakeholders::RuleFigures figures;
  for (std::size_t i = 0; i < figures.size(); ++i) {
    const std::string_view name = NameOf(static_cast<stakeholders::RuleField>(i));
    const py::str key(name.data(), name.size());
    if (context.contains(key) && !context[key].is_none()) figures[i] = context[key].cast<double>();
  }
  return figures;
}

}  // namespace

AERODT_PYTHON_BINDING(psu_rulebook, "managed_traffic") {
  aerodt::communication::python::TranslateRefusals();
  py::tuple situations(simulation::kTrafficSituations.size());
  for (std::size_t i = 0; i < situations.size(); ++i) situations[i] = NameOf(simulation::kTrafficSituations[i]);
  module.attr("SITUATIONS") = situations;
  module.def(
      "validate", [](const Json& raw) { return stakeholders::Rulebook::Validated(raw).ToRecord(); }, py::arg("raw"));
  module.def("templates", &stakeholders::RulebookTemplates);
  module.def("describe", &stakeholders::RulebookOptions);
  // A Python class may derive from it and decide differently: the engine calls its `decide` then.
  py::class_<stakeholders::RulebookSeat, simulation::TrafficSeat, std::shared_ptr<stakeholders::RulebookSeat>>(
      module, "RulebookSeat")
      .def(py::init([](const Json& rulebook) {
             return std::make_shared<stakeholders::RulebookSeat>(stakeholders::Rulebook::Validated(rulebook));
           }),
           py::arg("rulebook"))
      .def_property_readonly("rulebook", [](const stakeholders::RulebookSeat& self) { return self.Rules().ToRecord(); })
      .def(
          "decide",
          [](const stakeholders::RulebookSeat& self, const std::string& situation, const py::dict& context,
             const py::iterable& refused) -> py::object {
            const auto asked = simulation::TrafficSituationNamed(situation);
            if (!asked) return py::none();
            std::vector<std::string> rules;
            for (const py::handle rule : refused) rules.push_back(aerodt::communication::python::TextOrEmpty(rule));
            const auto answer = self.Answer(*asked, FiguresFrom(context), rules);
            if (!answer) return py::none();
            py::dict record;
            record["rule"] = *answer->rule;
            record["action"] = NameOf(answer->action);
            if (answer->limit) record["limit"] = *answer->limit;
            return record;
          },
          py::arg("situation"), py::arg("context"), py::arg("refused") = py::tuple());
}

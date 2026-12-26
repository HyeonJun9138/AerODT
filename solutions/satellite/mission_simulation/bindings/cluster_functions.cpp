#include "aerodt/solutions/satellite/mission_simulation/cluster_functions.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace sdc = aerodt::engine::contracts::sdc;
using aerodt::foundation::records::Json;
using aerodt::solutions::satellite::mission_simulation::ClusterFunctions;
using aerodt::solutions::satellite::mission_simulation::ClusterRules;

namespace {

[[nodiscard]] ClusterRules RulesOf(const py::iterable& watch, bool urgent, bool reroute, bool rereplicate) {
  ClusterRules rules{{}, urgent, reroute, rereplicate};
  for (const py::handle target : watch) rules.watch.insert(target.cast<std::string>());
  return rules;
}

}  // namespace

AERODT_PYTHON_BINDING(cluster_functions, "sdc") {
  module.attr("KEEP_BELOW_CLOUD") = ClusterFunctions::kKeepBelowCloud;
  module.attr("HOLDERS") = ClusterFunctions::kHolders;

  py::class_<ClusterFunctions, sdc::OperatingFunctions, std::shared_ptr<ClusterFunctions>>(module, "ClusterFunctions")
      .def(py::init([](const py::iterable& watch, bool urgent, bool reroute, bool rereplicate) {
        return std::make_shared<ClusterFunctions>(RulesOf(watch, urgent, reroute, rereplicate));
      }), py::arg("watch") = py::tuple(), py::arg("urgent") = true, py::arg("reroute") = true, py::arg("rereplicate") = true)
      .def_property_readonly("watch", [](const ClusterFunctions& self) { return py::frozenset(py::cast(self.Rules().watch)); })
      .def_property_readonly("urgent", [](const ClusterFunctions& self) { return self.Rules().urgent; })
      .def_property_readonly("reroute", [](const ClusterFunctions& self) { return self.Rules().reroute; })
      .def_property_readonly("rereplicate", [](const ClusterFunctions& self) { return self.Rules().rereplicate; });

  module.def(
      "decide",
      [](const Json& view, const py::iterable& watch, bool urgent, bool reroute, bool rereplicate) {
        std::vector<Json> commands;
        for (const auto& command :
             ClusterFunctions(RulesOf(watch, urgent, reroute, rereplicate)).Decide(sdc::SatelliteView::FromRecord(view)))
          commands.push_back(command.ToRecord());
        return commands;
      },
      py::arg("view"), py::arg("watch") = py::tuple(), py::arg("urgent") = true, py::arg("reroute") = true,
      py::arg("rereplicate") = true);
}

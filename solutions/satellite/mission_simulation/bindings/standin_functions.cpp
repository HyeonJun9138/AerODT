#include "aerodt/solutions/satellite/mission_simulation/standin_functions.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace sdc = aerodt::engine::contracts::sdc;
using aerodt::foundation::records::Json;
using aerodt::solutions::satellite::mission_simulation::StandInOperatingFunctions;

// The twin's copy. What Python imports as `standin_functions` is the file that is handed out.
AERODT_PYTHON_BINDING(standin_functions, "sdc") {
  module.attr("KEEP_BELOW_CLOUD") = StandInOperatingFunctions::kKeepBelowCloud;
  module.attr("COPIES") = StandInOperatingFunctions::kCopies;
  module.attr("BACKLOG_TO_SHARE") = StandInOperatingFunctions::kBacklogToShare;
  module.attr("SOONER_BY_S") = StandInOperatingFunctions::kSoonerByS;

  py::class_<StandInOperatingFunctions, sdc::OperatingFunctions, std::shared_ptr<StandInOperatingFunctions>>(
      module, "StandInOperatingFunctions")
      .def(py::init<>());
  module.def("decide", [](const Json& view) {
    std::vector<Json> commands;
    for (const auto& command : StandInOperatingFunctions().Decide(sdc::SatelliteView::FromRecord(view)))
      commands.push_back(command.ToRecord());
    return commands;
  }, py::arg("view"));
}

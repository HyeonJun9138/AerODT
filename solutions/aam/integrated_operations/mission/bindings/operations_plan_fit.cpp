#include <memory>
#include <vector>

#include "aerodt/solutions/aam/mission/operations_plan_fit.hpp"
#include "operations_records.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::solutions::aam::mission::python;
using Facts = python::Shown<mission::OperationsFacts>;
using Waits = python::Shown<mission::SortieWaits>;
using Fit = python::Shown<mission::SortieFit>;

AERODT_PYTHON_BINDING(operations_plan_fit, "operations_waits") {
  Fit::Bind(module, "SortieFit");
  module.def("analyze_plan_fit", [](const Facts& facts, const py::dict& waits) {
    std::vector<mission::SortieWaits> given;
    for (const mission::PlannedSortie* plan : facts.Get()->Day().Flights())
      given.push_back(*waits[py::str(plan->flight_id)].cast<const Waits&>().Get());
    return python::ByFlight(facts.Get()->SharedDay(), mission::AnalyzePlanFit(*facts.Get(), given));
  }, py::arg("facts"), py::arg("waits"));
  module.def("summarize_plan_fit", [](const std::vector<const Fit*>& rows) {
    std::vector<const mission::SortieFit*> sorties;
    for (const Fit* row : rows) sorties.push_back(row->Get().get());
    return mission::SummarizePlanFit(sorties).ToRecord();
  }, py::arg("rows"));
}

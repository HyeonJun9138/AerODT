#include <memory>
#include <vector>

#include "aerodt/solutions/aam/mission/operations_waits.hpp"
#include "operations_records.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::solutions::aam::mission::python;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::Number;
using Facts = python::Shown<mission::OperationsFacts>;
using Waits = python::Shown<mission::SortieWaits>;

namespace {

// The facts of a day, shown with the rows and events of the document itself.
[[nodiscard]] Facts PrepareFacts(const py::dict& source, const py::dict& report) {
  const auto facts = std::make_shared<const mission::OperationsFacts>(
      std::make_shared<const mission::OperationsDay>(python::ReadDay(source).records));
  const mission::OperationsDay& day = facts->Day();
  const py::list plans(source["plans"]);
  const py::list events(source.contains("events") ? py::object(source["events"]) : py::list());
  py::dict plan_of;
  py::dict events_of;
  for (std::uint32_t flight = 0; flight < day.Flights().size(); ++flight) {
    const py::str name(day.Flights()[flight]->flight_id);
    plan_of[name] = plans[static_cast<std::size_t>(day.Flights()[flight] - day.Plans().data())];
    py::list told;
    for (const mission::RecordedEvent* event : facts->EventsOf(flight))
      told.append(events[static_cast<std::size_t>(event - day.Events().data())]);
    events_of[name] = told;
  }
  py::dict row_of;
  if (report.contains("sorties")) {
    for (const auto& row : py::iterable(report["sorties"])) row_of[row["flight_id"]] = row;
  }
  using namespace py::literals;
  return {facts, py::dict("meta"_a = py::dict(source["meta"]), "plans"_a = plan_of, "events"_a = events_of, "rows"_a = row_of,
                          "quality"_a = python::FromJson(facts->Quality().ToRecord()))};
}

}  // namespace

AERODT_PYTHON_BINDING(operations_waits, "operations_analysis") {
  Facts::Bind(module, "OperationsFacts");
  Waits::Bind(module, "SortieWaits");
  module.def("prepare_facts", &PrepareFacts, py::arg("source"), py::arg("report"));
  module.def("analyze_waits", [](const Facts& facts) {
    return python::ByFlight(facts.Get()->SharedDay(), mission::AnalyzeWaits(*facts.Get()));
  }, py::arg("facts"));
  module.def("summarize_waits", [](const std::vector<const Waits*>& rows) {
    std::vector<const mission::SortieWaits*> sorties;
    for (const Waits* row : rows) sorties.push_back(row->Get().get());
    return mission::SummarizeWaits(sorties).ToRecord();
  }, py::arg("rows"));

  // For the comparison in tests/native_parity.
  module.def("finite_time", [](const Json& value) {
    const auto time = mission::FiniteNumber(&value);
    return time && time->Real() >= 0.0;
  });
  module.def("statistics", [](const std::vector<Json>& values) {
    std::vector<Number> numbers;
    for (const Json& value : values) numbers.push_back(value.AsNumber());
    return mission::StatisticsOf(numbers).ToRecord(true);
  });
  const auto event_of = [](const Json& event) {
    return mission::RecordedEvent::FromRecord(std::make_shared<const Json>(event));
  };
  module.def("evidence", [event_of](const Json& event) { return mission::EvidenceOf(event_of(event)); });
  module.def("causes", [event_of](const Json& event) { return mission::CausesOf(event_of(event)).ToRecord(); });
}

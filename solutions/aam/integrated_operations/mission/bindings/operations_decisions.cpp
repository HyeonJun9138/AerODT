#include <deque>
#include <memory>
#include <vector>

#include "operations_records.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::solutions::aam::mission::python;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::MissingField;

namespace {

// Rows of a report that Python holds as dicts. The rows point into the records, the plans and the events beside them.
struct HeldRows {
  std::deque<mission::PlannedSortie> plans;
  std::deque<mission::RecordedEvent> events;
  std::deque<std::vector<const mission::RecordedEvent*>> timelines;
  std::vector<mission::SortieRow> rows;

  void Add(const mission::SharedRecord& record) {
    const Json::Record& given = mission::RecordOf(*record, "a flight of the report");
    const auto needed = [&](const char* name) -> const Json& {
      const Json* const value = given.Find(name);
      if (!value) throw MissingField(name);
      return *value;
    };
    mission::PlannedSortie& plan = plans.emplace_back();
    plan.raw.origin = &needed("origin");
    plan.raw.destination = &needed("destination");
    plan.raw.departure_fato = given.Find("planned_departure_fato");
    plan.raw.arrival_fato = given.Find("planned_arrival_fato");
    auto& timeline = timelines.emplace_back();
    for (const Json& event : mission::ListOf(needed("events"), "the events of a flight")) {
      const auto& read = events.emplace_back(mission::RecordedEvent::FromRecord(mission::SharedRecord(record, &event)));
      if (!read.raw.kind) throw MissingField("kind");
      if (!read.time_s) throw mission::WrongKind("the time of an event has to be a number");
      timeline.push_back(&read);
    }
    mission::SortieRow& row = rows.emplace_back();
    row.plan = &plan;
    row.events = timeline;
    if (!needed("actual_departure_s").IsNull()) row.actual_departure_s = 0.0;  // only whether there is one matters here
    row.departure_fato = given.Find("departure_fato");
    row.arrival_fato = given.Find("arrival_fato");
  }
};

}  // namespace

AERODT_PYTHON_BINDING(operations_decisions, "operations_analysis") {
  module.def("summarize", [](const py::dict& source, const py::object& sorties) {
    mission::OperationsRecords records;
    if (!source.contains("meta")) throw MissingField("meta");
    records.meta = mission::RecordOf(python::ReadValue(source["meta"]), "the meta of a day");
    if (source.contains("fatos")) records.fatos = python::ReadValue(source["fatos"]);
    const auto given = python::ReadRecords(python::OwnList(sorties));
    const py::gil_scoped_release others;
    HeldRows held;
    for (const auto& record : given) held.Add(record);
    const mission::DecisionSummary summary = mission::SummarizeDecisions(records, held.rows);
    return Json::Object({{"fatos", summary.PadsToRecord()}, {"decisions", summary.DecisionsToRecord()}});
  }, py::arg("source"), py::arg("sorties"));
}

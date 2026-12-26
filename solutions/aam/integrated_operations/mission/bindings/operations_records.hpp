#pragma once

// The document of a day as Python hands it over, and the rows of a report as Python sees them. All five parts of the daily
// analysis work on these (operations_analysis, operations_decisions, operations_waits, operations_plan_fit,
// operations_diagnostics).

#include <pybind11/eval.h>

#include <cstdint>
#include <limits>
#include <memory>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/solutions/aam/mission/operations_analysis.hpp"

namespace aerodt::solutions::aam::mission::python {

using communication::python::FromJson;
using communication::python::ToJson;

// Like ToJson, and quicker for the hundred thousands of small dicts of a day: with room for all members at once.
[[nodiscard]] inline foundation::records::Json ReadValue(py::handle source, int depth = 0) {
  communication::python::CheckDepth(depth);
  if (PyList_Check(source.ptr())) {
    foundation::records::Json::List list;
    list.reserve(static_cast<std::size_t>(PyList_GET_SIZE(source.ptr())));
    for (Py_ssize_t at = 0; at < PyList_GET_SIZE(source.ptr()); ++at)
      list.push_back(ReadValue(PyList_GET_ITEM(source.ptr(), at), depth + 1));
    return foundation::records::Json(std::move(list));
  }
  if (!PyDict_Check(source.ptr())) return ToJson(source);
  foundation::records::Json::Record record;
  auto& members = record.Members();
  members.reserve(static_cast<std::size_t>(PyDict_GET_SIZE(source.ptr())));
  PyObject* key = nullptr;
  PyObject* value = nullptr;
  Py_ssize_t at = 0;
  while (PyDict_Next(source.ptr(), &at, &key, &value)) {
    if (!PyUnicode_Check(key)) throw py::type_error("a record needs text keys");
    Py_ssize_t size = 0;
    const char* const text = PyUnicode_AsUTF8AndSize(key, &size);
    if (!text) throw py::error_already_set();
    members.emplace_back(std::string(text, static_cast<std::size_t>(size)), ReadValue(value, depth + 1));
  }
  return foundation::records::Json(std::move(record));
}

// The items in a list of our own, which nobody changes while other threads have their turn.
[[nodiscard]] inline py::list OwnList(const py::object& items) {
  auto own = py::reinterpret_steal<py::list>(PySequence_List(items.ptr()));
  if (!own) throw py::error_already_set();
  return own;
}

// Lets a thread have Python's lock that has waited for it as long as Python asks of it: Python looks after that where a
// function of its own begins. To give the lock back and take it again would not help, that is over before the others wake,
// and their wait begins anew.
class TurnForOthers {
 public:
  void operator()() const { nothing_(); }

 private:
  py::object nothing_ = py::eval("lambda: None");
};

// Every record of `items`, a list of our own. A whole day takes a while, so other threads get their turn in between.
[[nodiscard]] inline std::vector<SharedRecord> ReadRecords(const py::list& items) {
  constexpr std::size_t kInOneGo = 64;
  const TurnForOthers turn_for_others;
  std::vector<SharedRecord> records;
  records.reserve(items.size());
  for (const py::handle item : items) {
    records.push_back(std::make_shared<const foundation::records::Json>(ReadValue(item)));
    if (records.size() % kInOneGo == 0) turn_for_others();
  }
  return records;
}

struct DayDocument {
  OperationsRecords records;
  py::list events;  // what `records.events` was read from, one by one
};

[[nodiscard]] inline DayDocument ReadDay(const py::dict& source) {
  const auto needed = [&](const char* name) {
    if (!source.contains(name)) throw foundation::records::MissingField(name);
    return py::object(source[name]);
  };
  DayDocument document;
  OperationsRecords& records = document.records;
  records.meta = RecordOf(ReadValue(needed("meta")), "the meta of a day");
  if (source.contains("events")) document.events = OwnList(source["events"]);
  records.events = ReadRecords(document.events);
  records.plans = ReadRecords(OwnList(needed("plans")));
  for (const auto& [name, table] : {std::pair{"facilities", &records.facilities}, {"active", &records.active},
                                    {"energy_current", &records.energy_current}, {"fatos", &records.fatos},
                                    {"planning_context", &records.planning_context}}) {
    if (source.contains(name)) *table = ReadValue(source[name]);
  }
  // The other tables may be None. This one is asked for every flight.
  if (source.contains("energy_current") && !records.plans.empty())
    (void)RecordOf(records.energy_current, "the energy by flight");
  return document;
}

// A day has some hundred thousand parts. They are taken down without Python's lock, so that nobody waits for that.
template <typename Value>
[[nodiscard]] std::shared_ptr<const Value> FreedWithoutLock(Value value) {
  return {new Value(std::move(value)), [](const Value* gone) {
            if (!PyGILState_Check()) {
              delete gone;
              return;
            }
            const py::gil_scoped_release others;
            delete gone;
          }};
}

// The flights of a report: a sequence for Python whose rows become dicts when somebody looks at them. A report of a busy day is
// made every few seconds, and what a person sees of it is a page of 25.
class SortieRows final : public communication::python::HoldsPython {
 public:
  // `events` are those of the day of the report, in the same order.
  SortieRows(std::shared_ptr<const OperationsReport> report, py::dict source, py::list events)
      : report_(std::move(report)), source_(std::move(source)), events_(std::move(events)) {}

  [[nodiscard]] const OperationsReport& Report() const { return *report_; }
  // The report itself, for as long as somebody works on it without Python's lock.
  [[nodiscard]] const std::shared_ptr<const OperationsReport>& SharedReport() const { return report_; }
  // Copies of the events as Python handed them over. A place in them is a tuple, which a record does not know.
  [[nodiscard]] py::list EventsOf(std::span<const RecordedEvent* const> events) const {
    const auto dict = py::reinterpret_borrow<py::object>(reinterpret_cast<PyObject*>(&PyDict_Type));
    const RecordedEvent* const first = report_->day->Events().data();
    py::list own(events.size());
    for (std::size_t at = 0; at < events.size(); ++at) own[at] = dict(events_[static_cast<std::size_t>(events[at] - first)]);
    return own;
  }
  // The day the report was made of, when `source` is the document it was read from; nothing when it is another one or was
  // changed since then.
  [[nodiscard]] std::shared_ptr<const OperationsDay> DayOf(const py::dict& source) const {
    const auto length = [&](const char* name) { return source.contains(name) ? py::len(source[name]) : 0; };
    const OperationsDay& day = *report_->day;
    const bool same = source.is(source_) && length("plans") == day.Plans().size() && length("events") == day.Events().size() &&
                      source.contains("meta") && ReadValue(source["meta"]) == foundation::records::Json(day.Records().meta);
    return same ? report_->day : nullptr;
  }
  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(source_.ptr());
    Py_VISIT(events_.ptr());
    return 0;
  }
  void ReleasePython() override {
    source_ = py::dict();
    events_ = py::list();
  }

 private:
  std::shared_ptr<const OperationsReport> report_;
  py::dict source_;
  py::list events_;
};

// A part of the evaluation as Python holds it, to look at one step by itself: what C++ goes on calculating with, and the dict
// that shows it. Writing into the dict does not change the calculation.
template <typename Part>
class Shown final : public communication::python::HoldsPython {
 public:
  Shown(std::shared_ptr<const Part> part, py::object record) : part_(std::move(part)), record_(std::move(record)) {}

  [[nodiscard]] const std::shared_ptr<const Part>& Get() const { return part_; }
  [[nodiscard]] const py::object& Record() const { return record_; }
  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(record_.ptr());
    return 0;
  }
  void ReleasePython() override { record_ = py::object(); }

  static void Bind(py::module_& module, const char* name) {
    py::class_<Shown>(module, name, communication::python::CollectsCycles<Shown>())
        .def("__getitem__", [](const Shown& self, const py::object& key) { return self.record_.attr("__getitem__")(key); })
        .def("keys", [](const Shown& self) { return self.record_.attr("keys")(); })
        .def("__repr__", [](const Shown& self) { return py::repr(self.record_); });
  }

 private:
  std::shared_ptr<const Part> part_;
  py::object record_;
};

// One row for every flight, by its name. The rows point into the day, so every one of them keeps it.
template <typename Row>
[[nodiscard]] py::dict ByFlight(std::shared_ptr<const OperationsDay> day, std::vector<Row> rows) {
  struct Kept {
    std::shared_ptr<const OperationsDay> day;
    std::vector<Row> rows;
  };
  const auto kept = std::make_shared<const Kept>(Kept{std::move(day), std::move(rows)});
  py::dict shown;
  for (const Row& row : kept->rows)
    shown[py::str(row.plan->flight_id)] = Shown<Row>(std::shared_ptr<const Row>(kept, &row), FromJson(row.ToRecord()));
  return shown;
}

// A whole number of any size. One that is too large for 64 bits is as good as the largest.
[[nodiscard]] inline std::int64_t WholeOf(const py::int_& value) {
  int beyond = 0;
  const long long whole = PyLong_AsLongLongAndOverflow(value.ptr(), &beyond);
  if (beyond != 0) return beyond > 0 ? std::numeric_limits<std::int64_t>::max() : std::numeric_limits<std::int64_t>::min();
  return whole;
}

}  // namespace aerodt::solutions::aam::mission::python

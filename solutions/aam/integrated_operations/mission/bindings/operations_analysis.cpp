#include <algorithm>
#include <cstdint>
#include <optional>
#include <span>
#include <string>

#include "operations_records.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::solutions::aam::mission::python;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::Number;
using python::SortieRows;

namespace {

// Without `rows` it leaves out the events.
[[nodiscard]] py::dict RowOf(const mission::SortieRow& sortie, const SortieRows* rows = nullptr) {
  const Json record = sortie.ToRecord(false);
  py::dict row;
  for (const auto& [name, value] : record.AsRecord().Members()) {
    if (name != "hold_intervals") {
      row[py::str(name)] = python::FromJson(value);
      continue;
    }
    if (rows) row["events"] = rows->EventsOf(sortie.events);
    py::list intervals(sortie.hold_intervals.size());
    for (std::size_t at = 0; at < sortie.hold_intervals.size(); ++at) {
      const auto& [begin_s, end_s] = sortie.hold_intervals[at];
      intervals[at] = py::make_tuple(python::FromJson(begin_s), python::FromJson(end_s));
    }
    row[py::str(name)] = intervals;
  }
  return row;
}

[[nodiscard]] py::list ListOfRows(const SortieRows& rows) {
  const auto& sorties = rows.Report().sorties;
  py::list all(sorties.size());
  for (std::size_t at = 0; at < sorties.size(); ++at) all[at] = RowOf(sorties[at], &rows);
  return all;
}

// Some members of every flight for a table file: one list for each flight. The events of a flight are not among them.
[[nodiscard]] py::list TableOf(const SortieRows& rows, const std::vector<std::string>& names) {
  const auto report = rows.SharedReport();
  std::vector<mission::SortieMember> columns;
  for (const std::string& name : names) columns.push_back(mission::SortieMemberOf(name));
  std::vector<Json> values;
  {
    const py::gil_scoped_release others;
    values.reserve(report->sorties.size() * columns.size());
    for (const mission::SortieRow& sortie : report->sorties) {
      for (const mission::SortieMember column : columns) values.push_back(column(sortie));
    }
  }
  py::list table(report->sorties.size());
  auto value = values.cbegin();
  for (std::size_t at = 0; at < report->sorties.size(); ++at) {
    py::list line(columns.size());
    for (std::size_t column = 0; column < columns.size(); ++column) line[column] = python::FromJson(*value++);
    table[at] = std::move(line);
  }
  return table;
}

[[nodiscard]] py::dict BuildReport(const py::dict& source) {
  python::DayDocument document = python::ReadDay(source);
  std::shared_ptr<const mission::OperationsReport> report;
  Json parts;
  {
    const py::gil_scoped_release others;
    report = python::FreedWithoutLock(mission::BuildReport(std::make_shared<const mission::OperationsDay>(std::move(document.records))));
    parts = report->ToRecord();
  }
  const SortieRows rows(report, source, std::move(document.events));
  py::dict result;
  for (const auto& [name, value] : parts.AsRecord().Members()) {
    result[py::str(name)] = python::FromJson(value);
    if (name == "aircraft") result["sorties"] = rows;
  }
  result["decisions"]["recent"] = rows.EventsOf(report->decisions.recent);
  return result;
}

[[nodiscard]] py::dict SelectSorties(const py::dict& report, const mission::SortieFilter& filter) {
  const auto evaluated = report["sorties"].cast<const SortieRows&>().SharedReport();
  mission::SortiePage page;
  {
    const py::gil_scoped_release others;
    page = mission::SelectSorties(*evaluated, filter);
  }
  py::list shown(page.rows.size());
  for (std::size_t at = 0; at < page.rows.size(); ++at) shown[at] = RowOf(*page.rows[at]);
  using namespace py::literals;
  return py::dict("schema_version"_a = 1, "meta"_a = report["meta"], "total"_a = page.total, "page"_a = page.page,
                  "pages"_a = page.pages, "page_size"_a = page.page_size, "rows"_a = shown);
}

// A copy the caller may edit without reaching the ledger it came from.
//
// Two levels: the record, and the lists or dicts held directly in it (blocked_by, blockers, proposals, energy). Every reader of
// a capture only reads, so the records inside those lists are shared as they are. The day stands still while its events are
// copied, therefore this works on Python's own objects.
[[nodiscard]] py::object OwnValue(PyObject* value) {
  PyObject* const copy = PyDict_Check(value)   ? PyDict_Copy(value)
                         : PyList_Check(value) ? PyList_GetSlice(value, 0, PY_SSIZE_T_MAX)
                                               : Py_NewRef(value);
  if (!copy) throw py::error_already_set();
  return py::reinterpret_steal<py::object>(copy);
}

[[nodiscard]] py::object OwnEvent(const py::object& event) {
  py::object own = PyDict_Check(event.ptr()) ? OwnValue(event.ptr()) : py::object(py::dict(event));
  PyObject* key = nullptr;
  PyObject* value = nullptr;
  Py_ssize_t at = 0;
  while (PyDict_Next(own.ptr(), &at, &key, &value)) {
    if (!PyDict_Check(value) && !PyList_Check(value)) continue;
    py::object copy = OwnValue(value);
    for (Py_ssize_t i = 0; PyList_Check(copy.ptr()) && i < PyList_GET_SIZE(copy.ptr()); ++i) {
      PyObject* const item = PyList_GET_ITEM(copy.ptr(), i);
      if (PyDict_Check(item) || PyList_Check(item)) PyList_SetItem(copy.ptr(), i, OwnValue(item).release().ptr());
    }
    if (PyDict_SetItem(own.ptr(), key, copy.ptr()) != 0) throw py::error_already_set();  // a key that is there: nothing moves
  }
  return own;
}

}  // namespace

AERODT_PYTHON_BINDING(operations_analysis) {
  py::register_exception<mission::WrongKind>(module, "WrongKind", PyExc_TypeError);

  py::class_<SortieRows>(module, "SortieRows", aerodt::communication::python::CollectsCycles<SortieRows>())
      .def("__len__", [](const SortieRows& self) { return self.Report().sorties.size(); })
      .def("__getitem__", [](const SortieRows& self, py::ssize_t at) {
        const auto& sorties = self.Report().sorties;
        const auto count = static_cast<py::ssize_t>(sorties.size());
        if (at < 0) at += count;
        if (at < 0 || at >= count) throw py::index_error("list index out of range");
        return RowOf(sorties[static_cast<std::size_t>(at)], &self);
      })
      .def("__getitem__", [](const SortieRows& self, const py::slice& range) {
        const auto& sorties = self.Report().sorties;
        std::size_t start = 0, stop = 0, step = 0, count = 0;
        if (!range.compute(sorties.size(), &start, &stop, &step, &count)) throw py::error_already_set();
        py::list part(count);
        for (std::size_t at = 0; at < count; ++at, start += step) part[at] = RowOf(sorties[start], &self);
        return part;
      })
      .def("__iter__", [](const py::object& self) { return py::reinterpret_steal<py::object>(PySeqIter_New(self.ptr())); })
      .def("__eq__", [](const SortieRows& self, const py::object& other) {
        return ListOfRows(self).equal(py::isinstance<SortieRows>(other) ? ListOfRows(other.cast<const SortieRows&>()) : other);
      }, py::is_operator())
      .def("__repr__", [](const SortieRows& self) { return py::repr(ListOfRows(self)); })
      // Copied or stored it is the list it stands for.
      .def("__reduce__", [](const SortieRows& self) {
        return py::make_tuple(py::module_::import("builtins").attr("list"), py::make_tuple(ListOfRows(self)));
      })
      .def("find", [](const SortieRows& self, const std::string& flight_id) -> py::object {
        for (const mission::SortieRow& sortie : self.Report().sorties) {
          if (sortie.plan->flight_id == flight_id) return RowOf(sortie, &self);
        }
        return py::none();
      }, py::arg("flight_id"))
      .def("table", &TableOf, "The members `names` of every flight, but not its events.", py::arg("names"))
      .attr("__hash__") = py::none();
  py::module_::import("collections.abc").attr("Sequence").attr("register")(module.attr("SortieRows"));

  module.def("build_report", &BuildReport, py::arg("source"));
  module.def(
      "select_sorties",
      [](const py::dict& report, std::string vertiport, std::string aircraft, std::string status, std::string query,
         std::string fato, std::string decision_reason, std::int64_t hour, std::int64_t hold_hour, std::int64_t delay_bin,
         const py::int_& page, const py::int_& page_size) {
        return SelectSorties(report, {std::move(vertiport), std::move(aircraft), std::move(status), std::move(query),
                                      std::move(fato), std::move(decision_reason), hour, hold_hour, delay_bin,
                                      python::WholeOf(page), python::WholeOf(page_size)});
      },
      py::arg("report"), py::kw_only(), py::arg("vertiport") = "", py::arg("aircraft") = "", py::arg("status") = "",
      py::arg("query") = "", py::arg("fato") = "", py::arg("decision_reason") = "", py::arg("hour") = -1,
      py::arg("hold_hour") = -1, py::arg("delay_bin") = -1, py::arg("page") = 1, py::arg("page_size") = 25);
  module.def("own_event", &OwnEvent, py::arg("event"));

  // For the comparison in tests/native_parity.
  module.def("percentile", [](const std::vector<Json>& values, double share) {
    std::vector<Number> numbers;
    for (const Json& value : values) numbers.push_back(value.AsNumber());
    if (!(share >= 0.0 && share <= 1.0)) throw py::value_error("a share lies between 0 and 1");
    return mission::Percentile(numbers, share);
  });
  module.def("ratio", &mission::Percentage);
  module.def("number", [](const Json& value) -> std::optional<double> {
    const auto number = mission::FiniteNumber(&value);
    return number ? std::optional(number->Real()) : std::nullopt;
  });
}

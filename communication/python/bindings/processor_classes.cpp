#include "aerodt/communication/python/processor_classes.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace processors = aerodt::communication::python;

namespace {

using Row = std::tuple<std::uint32_t, int, int, int, int>;  // id, group, logical, physical, efficiency

// Nothing is None, as everywhere in this module.
[[nodiscard]] py::object Tuples(const std::vector<processors::ProcessorUnit>& units) {
  if (units.empty()) return py::none();
  py::list all;
  for (const auto& unit : units) all.append(py::tuple(py::cast(unit)));
  return py::tuple(all);
}

[[nodiscard]] std::vector<processors::CpuSet> SetsOf(const std::optional<std::vector<Row>>& rows) {
  std::vector<processors::CpuSet> sets;
  for (const auto& [id, group, logical, physical, efficiency] : rows.value_or(std::vector<Row>())) {
    sets.push_back({.id = id, .group = group, .logical = logical, .physical = physical, .efficiency = efficiency});
  }
  return sets;
}

}  // namespace

AERODT_PYTHON_BINDING(processor_classes) {
  module.def("cpu_sets", []() -> py::object {
    py::list rows;
    for (const auto& set : processors::CpuSets()) rows.append(Row(set.id, set.group, set.logical, set.physical, set.efficiency));
    return py::len(rows) ? py::object(py::tuple(rows)) : py::none();
  }, "(id, group, logical index, physical index, efficiency class) of every CPU set, or None.");
  module.def("performance_sets", [](const std::optional<std::vector<Row>>& rows) { return Tuples(processors::PerformanceSets(SetsOf(rows))); });
  module.def("efficiency_sets", [](const std::optional<std::vector<Row>>& rows) { return Tuples(processors::EfficiencySets(SetsOf(rows))); });
  module.def("scenario_worker_counts", [](int logical, std::optional<int> requested_workers, int performance_units) {
    const auto counts = processors::ScenarioWorkerCounts(logical, requested_workers.value_or(0), performance_units);
    return std::tuple(counts.workers, counts.fast_workers);
  }, py::arg("logical"), py::arg("requested_workers"), py::arg("performance_units"),
             "The size of the shared native pool and the subset for heavy aircraft.");
  module.def("pin_current_thread", [](const py::object& ids) {
    std::vector<std::uint32_t> selected;
    try {
      if (!ids.is_none()) {
        for (const py::handle id : ids) selected.push_back(static_cast<std::uint32_t>(PyLong_AsUnsignedLongMask(py::int_(py::reinterpret_borrow<py::object>(id)).ptr())));
      }
      if (PyErr_Occurred()) throw py::error_already_set();
    } catch (const py::error_already_set&) {  // an unpinned thread is the fallback, not an error
      return false;
    }
    return processors::PinCurrentThread(selected);
  }, py::arg("ids"), "Limit the calling thread to these CPU sets. False when that is not possible.");
}

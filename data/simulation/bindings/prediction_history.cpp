#include "aerodt/data/simulation/prediction_history.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/history_window.hpp"

namespace simulation = aerodt::data::simulation;
namespace python = aerodt::communication::python;

namespace {

// What Python calls the flight and the target: anything that can be compared.
struct Named {
  py::object value;

  friend bool operator==(const Named& a, const Named& b) { return a.value.equal(b.value); }
};
using History = simulation::PredictionHistory<Named, Named>;
using simulation::ReceivedFlightHistory;

py::object ToPython(const Named& named) { return named.value; }
py::object ToPython(const simulation::ReceivedTarget& target) {
  return py::make_tuple(target.index, python::ToPython(target.start), python::ToPython(target.end), target.speed_mps);
}

// (process, mission, continuity)
simulation::ReceivedFlight FlightOf(const py::object& context) {
  const py::object parts = python::CheckedItems(context, 3);
  simulation::ReceivedFlight flight;
  python::Read(parts[py::int_(0)], flight.process_id);
  python::Read(parts[py::int_(1)], flight.mission_id);
  python::Read(parts[py::int_(2)], flight.continuity);
  return flight;
}

template <typename Entry>
py::tuple SampleOf(const Entry& entry, std::size_t index) {
  const auto& sample = entry.samples[index];
  return py::make_tuple(sample.time_s, python::ToTuple(sample.values), ToPython(entry.targets[index]));
}

template <typename Kept, typename Context>
py::object Latest(const Kept& history, const std::string& entity_id, const Context& context) {
  const auto* const entry = history.Find(entity_id, context);
  if (!entry || entry->samples.empty()) return py::none();
  return SampleOf(*entry, entry->samples.size() - 1);
}

bool Append(History& history, const std::string& entity_id, py::object context, double moment, const py::object& values,
            py::object target_key) {
  const py::tuple given(values);
  simulation::HistoryRow row;
  if (given.size() != row.size()) return false;
  python::Read(given, row);
  return history.Append(entity_id, {std::move(context)}, moment, row, {std::move(target_key)});
}

template <typename Kept, typename Context>
py::dict Window(const Kept& history, const std::string& entity_id, const Context& context, double end, double step, int steps) {
  return python::WindowRecord(history.Window(entity_id, context, end, step, steps));
}

// {aircraft: (context, [(time, values, target), ...])}, a picture of this moment.
py::dict Entries(const History& history) {
  py::dict entries;
  for (const auto& entry : history.Entries()) {
    py::list samples;
    for (std::size_t i = 0; i < entry.samples.size(); ++i) samples.append(SampleOf(entry, i));
    entries[py::str(entry.entity_id)] = py::make_tuple(entry.context.value, samples);
  }
  return entries;
}

}  // namespace

AERODT_PYTHON_BINDING(prediction_history) {
  py::class_<History>(module, "PredictionHistory", "Bounded past feature samples. No ownership of current simulation state.")
      .def(py::init([](std::size_t max_entities, std::size_t max_samples, double retention_seconds, double max_gap_seconds) {
             return History({max_entities, max_samples, retention_seconds, max_gap_seconds});
           }),
           py::kw_only(), py::arg("max_entities") = 8, py::arg("max_samples") = 240, py::arg("retention_seconds") = 40.0,
           py::arg("max_gap_seconds") = 2.5)
      .def("clear", &History::Clear)
      .def("latest", [](const History& history, const std::string& entity_id, py::object context) {
        return Latest(history, entity_id, Named{std::move(context)});
      }, py::arg("entity_id"), py::arg("context"))
      .def("append", &Append, py::arg("entity_id"), py::arg("context"), py::arg("moment"), py::arg("values"), py::kw_only(),
           py::arg("target_key") = py::none())
      .def("window", [](const History& history, const std::string& entity_id, py::object context, double end, double step,
                        int steps) { return Window(history, entity_id, Named{std::move(context)}, end, step, steps); },
           py::arg("entity_id"), py::arg("context"), py::arg("end"), py::arg("step"), py::kw_only(), py::arg("steps") = 25)
      .def_property_readonly("entries", &Entries);

  py::class_<ReceivedFlightHistory>(module, "ReceivedFlightHistory",
                                    "The same of externally flown aircraft. The step of the live picture adds the samples.")
      .def(py::init([](std::size_t max_entities) { return ReceivedFlightHistory({.max_entities = max_entities}); }), py::kw_only(),
           py::arg("max_entities") = 8)
      .def("clear", &ReceivedFlightHistory::Clear)
      .def("latest", [](const ReceivedFlightHistory& history, const std::string& entity_id, const py::object& context) {
        return Latest(history, entity_id, FlightOf(context));
      }, py::arg("entity_id"), py::arg("context"))
      .def("window", [](const ReceivedFlightHistory& history, const std::string& entity_id, const py::object& context, double end,
                        double step, int steps) { return Window(history, entity_id, FlightOf(context), end, step, steps); },
           py::arg("entity_id"), py::arg("context"), py::arg("end"), py::arg("step"), py::kw_only(), py::arg("steps") = 25);
}

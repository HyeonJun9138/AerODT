#include "aerodt/communication/python/operations_history_face.hpp"

#include <memory>

namespace python = aerodt::communication::python;
using aerodt::data::simulation::OperationsHistory;
using python::HistoryFace;

namespace {

[[nodiscard]] py::dict Outcomes(const HistoryFace& history) {
  py::dict outcomes;
  for (const auto& [flight_id, outcome] : history.Outcomes())
    outcomes[py::str(flight_id)] = outcome == OperationsHistory::Outcome::kInBlock ? "in_block" : "cancelled";
  return outcomes;
}

[[nodiscard]] py::dict Times(const HistoryFace& history) {
  py::dict flights;
  for (const auto& [flight_id, times] : history.Times()) {
    py::dict seen;
    const auto put = [&seen](const char* kind, const auto& moment) {
      if (moment) seen[kind] = *moment;
    };
    put("off_block", times.off_block_s);
    put("takeoff", times.takeoff_s);
    put("touchdown", times.touchdown_s);
    put("in_block", times.in_block_s);
    flights[py::str(flight_id)] = seen;
  }
  return flights;
}

}  // namespace

AERODT_PYTHON_BINDING(operations_history) {
  py::class_<HistoryFace, std::shared_ptr<HistoryFace>>(module, "OperationsHistory", python::CollectsCycles<HistoryFace>(),
                      "Retain daily facts as the engine's short inspection ring rolls over.")
      .def(py::init<>())
      .def("observe", &HistoryFace::Look,
           "Takes in what is new at the end of the engine's list and answers the whole day, `events`.", py::arg("events"))
      .def_property_readonly("events", &HistoryFace::Rows)
      .def_property_readonly("flight_outcomes", &Outcomes)
      .def_property_readonly("flight_times", &Times);
}

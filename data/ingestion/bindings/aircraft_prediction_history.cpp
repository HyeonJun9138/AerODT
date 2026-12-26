#include "aerodt/data/ingestion/aircraft_prediction_history.hpp"

#include <cstddef>
#include <memory>
#include <string>
#include <tuple>
#include <unordered_set>

#include "aerodt/communication/python/binding.hpp"

using aerodt::data::ingestion::AircraftPredictionHistory;
using aerodt::foundation::geodesy::Ecef;

namespace {

[[nodiscard]] std::tuple<double, double, double> ToTuple(const Ecef& vector) { return {vector[0], vector[1], vector[2]}; }

}  // namespace

AERODT_PYTHON_BINDING(aircraft_prediction_history) {
  py::class_<AircraftPredictionHistory, std::shared_ptr<AircraftPredictionHistory>>(module, "AircraftPredictionHistory")
      .def(py::init<>())
      .def("clear", &AircraftPredictionHistory::Clear)
      // Anything that answers `in`. It is asked before the history is locked, for Python code may run in it.
      .def("keep", [](AircraftPredictionHistory& self, const py::object& identifiers) {
        std::unordered_set<std::string> wanted;
        for (const std::string& identifier : self.Identifiers()) {
          if (identifiers.contains(identifier)) wanted.insert(identifier);
        }
        self.Keep([&wanted](const std::string& identifier) { return wanted.contains(identifier); });
      }, py::arg("identifiers"))
      .def("observe", [](AircraftPredictionHistory& self, const std::string& identifier, double moment, const Ecef& position,
                         const Ecef& velocity, bool reset) {
        self.Observe(identifier, {moment, position, velocity}, reset);
      }, py::arg("identifier"), py::arg("moment"), py::arg("position"), py::arg("velocity"), py::arg("reset") = false)
      // ((time, position, velocity), ...), oldest first.
      .def("read", [](const AircraftPredictionHistory& self, const std::string& identifier) {
        const auto reports = self.Read(identifier);
        py::tuple rows(reports.size());
        for (std::size_t i = 0; i < reports.size(); ++i) {
          rows[i] = py::make_tuple(reports[i].time_s, ToTuple(reports[i].position_m), ToTuple(reports[i].velocity_mps));
        }
        return rows;
      }, py::arg("identifier"));
}

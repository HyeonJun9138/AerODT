#include "aerodt/solutions/aam/aircraft_analysis/stopping.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "unpacked.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::foundation::records::Json;
using analysis::StoppingRow;
using analysis::StoppingTable;

namespace {

// Rows in any container, a number also as its text: what float() takes.
[[nodiscard]] StoppingTable TableFrom(const py::object& rows) {
  std::vector<StoppingRow> measured;
  for (const py::handle row : rows) {
    const auto [speed, distance, time] = analysis::Unpacked<3>(row);
    measured.push_back({py::float_(speed), py::float_(distance), py::float_(time)});
  }
  return StoppingTable(std::move(measured));
}

template <typename Value>
[[nodiscard]] py::tuple TupleOf(const std::vector<StoppingRow>& rows, Value&& value) {
  py::tuple result(rows.size());
  for (std::size_t i = 0; i < rows.size(); ++i) result[i] = value(rows[i]);
  return result;
}

}  // namespace

AERODT_PYTHON_BINDING(stopping) {
  module.attr("STOP_SHARE") = analysis::kStopShare;
  module.attr("STOP_SHORT_M") = analysis::kStopShortM;
  module.attr("ENTRY_S") = analysis::kEntryS;

  py::class_<StoppingTable>(module, "StoppingTable")
      .def(py::init(&TableFrom), py::arg("rows"))
      .def_property_readonly("rows", [](const StoppingTable& table) {
        return TupleOf(table.Rows(), [](const StoppingRow& row) { return py::make_tuple(row.speed_mps, row.distance_m, row.time_s); });
      })
      .def_property_readonly("speeds", [](const StoppingTable& table) {
        return TupleOf(table.Rows(), [](const StoppingRow& row) { return row.speed_mps; });
      })
      .def_property_readonly("distances", [](const StoppingTable& table) {
        return TupleOf(table.Rows(), [](const StoppingRow& row) { return row.distance_m; });
      })
      .def_property_readonly("top_deceleration", &StoppingTable::TopDecelerationMps2)
      .def("at", [](const StoppingTable& table, double speed) {
        const analysis::Stop stop = table.At(speed);
        return std::tuple(stop.distance_m, stop.time_s);
      }, py::arg("speed"))
      .def("speed_at", &StoppingTable::SpeedAt, py::arg("distance"));

  module.def("ground_stop", &analysis::GroundStop, py::arg("table"), py::arg("ground_speed"), py::arg("tailwind"));
  module.def("crosswind_reserve", &analysis::CrosswindReserve, py::arg("table"), py::arg("ground_speed"), py::arg("tailwind"),
             py::arg("crosswind"));
  module.def("ground_speed_for", &analysis::GroundSpeedFor, py::arg("table"), py::arg("distance"), py::arg("tailwind"),
             py::arg("highest") = 150.0);
  module.def("table_key", &analysis::StoppingTableKey, py::arg("model"), py::arg("engine") = py::none());

  py::class_<analysis::StoppingDistances, std::shared_ptr<analysis::StoppingDistances>>(module, "StoppingDistances")
      .def(py::init<Json>(), py::arg("document"))
      .def("table_of", &analysis::StoppingDistances::TableOf, py::arg("model"), py::arg("mode"), py::arg("engine") = py::none());
}

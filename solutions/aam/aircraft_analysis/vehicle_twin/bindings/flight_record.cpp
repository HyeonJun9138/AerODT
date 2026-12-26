#include "aerodt/solutions/aam/aircraft_analysis/flight_record.hpp"

#include <cmath>
#include <string>
#include <vector>

#include "kp2_state.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::communication::python::Key;
using aerodt::foundation::records::Json;
using analysis::FlightRecord;
using analysis::StageSpan;

namespace {

[[nodiscard]] py::object ValueOf(double value) {
  return std::isnan(value) ? py::object(py::none()) : py::object(py::float_(value));
}
[[nodiscard]] py::object ValueOf(const std::optional<double>& value) { return ValueOf(value.value_or(analysis::kNoValue)); }

// The height the flight asked for with its last command, in what the screen shows of its mission.
[[nodiscard]] double HeightReferenceOf(const py::handle& state) {
  static const Key kMission("mission"), kHeight("height_ref_m");
  return analysis::StateReader(state).In(kMission).In(kHeight).Number();
}

[[nodiscard]] py::list RowsOf(const FlightRecord& record) {
  py::list rows;
  for (const FlightRecord::Row& kept : record.Rows()) {
    py::list row(kept.size());
    for (std::size_t i = 0; i < kept.size(); ++i) row[i] = ValueOf(kept[i]);
    rows.append(std::move(row));
  }
  return rows;
}

[[nodiscard]] py::dict DictOf(const StageSpan& span) {
  py::dict record;
  record["id"] = span.id;
  record["start_s"] = span.start_s;
  record["end_s"] = span.end_s;
  return record;
}
[[nodiscard]] std::vector<StageSpan> SpansFrom(const Json& stages) {
  std::vector<StageSpan> spans;
  for (const Json& stage : stages.AsList()) {
    spans.push_back({stage.At("id").AsText(), stage.RealOr("start_s", 0.0), stage.RealOr("end_s", 0.0)});
  }
  return spans;
}

[[nodiscard]] py::dict DictOf(const analysis::MetricField& field) {
  py::dict record;
  record["id"] = field.id;
  record["name"] = field.name;
  record["name_en"] = field.name_en;
  record["unit"] = field.unit;
  record["group"] = field.group;
  return record;
}

void BindRecord(py::module_& module) {
  py::class_<FlightRecord>(module, "FlightRecord", "The samples of one flight on its own clock (flight_record.hpp).")
      .def(py::init<double, double>(), py::arg("mass_kg"), py::arg("interval_s") = analysis::kRecordPeriodS)
      .def("sample", [](FlightRecord& self, const py::dict& state) {
        const std::string stage = state["mission"]["test_phase"].cast<std::string>();
        const double height = HeightReferenceOf(state);
        self.Sample(stage, analysis::ObservationFrom(state), std::isnan(height) ? std::nullopt : std::optional(height));
      }, py::arg("s"), "Keep this state if its time has come. Every stage change is kept, whenever it comes.")
      .def("series", [](const FlightRecord& self, const std::string& key) {
        const std::size_t at = analysis::ColumnNamed(key);
        py::list values;
        for (const FlightRecord::Row& row : self.Rows()) values.append(ValueOf(row[at]));
        return values;
      }, py::arg("key"))
      .def("__len__", [](const FlightRecord& self) { return self.Rows().size(); })
      .def_property_readonly("rows", &RowsOf)
      .def_property("stages", [](const FlightRecord& self) {
        py::list stages;
        for (const StageSpan& span : self.stages) stages.append(DictOf(span));
        return stages;
      }, [](FlightRecord& self, const Json& stages) { self.stages = SpansFrom(stages); })
      .def_readwrite("next_s", &FlightRecord::next_s)
      .def_property_readonly("track", &FlightRecord::TrackM)
      .def_property_readonly("mass_kg", &FlightRecord::MassKg)
      .def_property_readonly("interval_s", &FlightRecord::IntervalS);
}

}  // namespace

AERODT_PYTHON_BINDING(flight_record) {
  module.attr("SAMPLE_S") = analysis::kRecordPeriodS;
  BindRecord(module);
  module.def("columns", [] {
    py::list rows;
    for (const analysis::RecordColumn& column : analysis::RecordColumns()) {
      rows.append(py::make_tuple(column.id, column.name, column.name_en, column.unit, column.group, column.decimals,
                                 column.reference.empty() ? py::object(py::none()) : py::object(py::str(column.reference)),
                                 static_cast<bool>(column.read)));
    }
    return rows;
  }, "(id, name, name_en, unit, group, decimals, reference column, whether a single state has it)");
  module.def("read_column", [](const std::string& id, const py::dict& state) {
    const auto& read = analysis::RecordColumns()[analysis::ColumnNamed(id)].read;
    return ValueOf(read(analysis::ObservationFrom(state), HeightReferenceOf(state)));
  }, py::arg("id"), py::arg("state"));
  module.def("metric_catalog", [] {
    py::list fields;
    for (const analysis::MetricField& field : analysis::MetricFields()) {
      py::dict record = DictOf(field);
      record["decimals"] = field.decimals;
      fields.append(std::move(record));
    }
    return fields;
  }, "Display fields for the test summaries and the saved per-flight records.");
  module.def("flight_metrics", [](const FlightRecord& record, const Json& final) {
    py::list metrics;
    for (const auto& [field, value] : analysis::FlightMetrics(record, final.At("mission").At("metrics"))) {
      py::dict metric = DictOf(*field);
      metric["value"] = ValueOf(value);
      metric["decimals"] = field->decimals;
      metrics.append(std::move(metric));
    }
    return metrics;
  }, py::arg("record"), py::arg("final"), "The same ordered measurements in the file and in the case summary.");
  module.def("last_flight_stage", [](const Json& stages) { return analysis::LastFlightStage(SpansFrom(stages)); },
             py::arg("stages"));
}

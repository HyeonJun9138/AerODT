#include "aerodt/data/simulation/proximity_records.hpp"

#include <limits>
#include <optional>
#include <span>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/replaceable.hpp"

namespace simulation = aerodt::data::simulation;
namespace python = aerodt::communication::python;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::Number;
using aerodt::foundation::records::OrNull;
using simulation::ProximityReport;
using simulation::ProximitySample;

namespace {

// `float(state[key])` with the kind of number it was; what is none, or is not there, is a place that does not exist.
[[nodiscard]] Number Coordinate(py::handle state, const python::Key& key) {
  constexpr double kNowhere = std::numeric_limits<double>::quiet_NaN();
  const py::object value = python::FieldIf(state, key);
  if (!value) return kNowhere;
  if (PyFloat_Check(value.ptr())) return PyFloat_AS_DOUBLE(value.ptr());
  if (PyLong_Check(value.ptr())) return value.cast<std::int64_t>();
  const auto number = py::reinterpret_steal<py::object>(PyNumber_Float(value.ptr()));
  if (number) return PyFloat_AS_DOUBLE(number.ptr());
  if (!PyErr_ExceptionMatches(PyExc_TypeError) && !PyErr_ExceptionMatches(PyExc_ValueError)) throw py::error_already_set();
  PyErr_Clear();
  return kNowhere;
}

[[nodiscard]] std::optional<Number> NumberIf(py::handle row, const python::Key& key) {
  const py::object value = python::FieldIf(row, key);
  if (!value) return std::nullopt;
  if (PyFloat_Check(value.ptr())) return Number(PyFloat_AS_DOUBLE(value.ptr()));
  if (PyLong_Check(value.ptr())) return Number(value.cast<std::int64_t>());
  return std::nullopt;
}

[[nodiscard]] std::optional<std::string> TextIf(py::handle row, const python::Key& key) {
  std::optional<std::string> text;
  if (const py::object value = python::FieldIf(row, key)) python::Read(value, text.emplace());
  return text;
}

// The samples as the recorder in Python writes them, for a function that stands in for `observe`.
[[nodiscard]] Json RowsOf(std::span<const ProximitySample> aircraft) {
  Json::List rows;
  for (const ProximitySample& sample : aircraft) {
    rows.push_back(Json::Object({{"aircraft_id", sample.aircraft_id},
                                 {"flight_id", OrNull(sample.flight_id)},
                                 {"phase", OrNull(sample.phase)},
                                 {"latitude_deg", sample.latitude_deg},
                                 {"longitude_deg", sample.longitude_deg},
                                 {"altitude_m", sample.altitude_m},
                                 {"airborne", sample.airborne},
                                 {"hold_seconds", OrNull(sample.hold_s)}}));
  }
  return rows;
}

class Records final : public simulation::ProximityRecords, public python::HoldsPython {
 public:
  using ProximityRecords::ProximityRecords;
  ~Records() override {
    {
      // A checkpoint that writes with a function of Python needs the lock to get to its end.
      std::optional<py::gil_scoped_release> unlocked;
      if (PyGILState_Check()) unlocked.emplace();
      WaitForCheckpoint();
    }
    if (!methods.Any()) return;
    const py::gil_scoped_acquire lock;  // the last owner may be a thread of C++
    methods.ReleasePython();
  }

  // From C++, on the thread of the recorder or of the checkpoint.
  void Observe(Number time_s, std::span<const ProximitySample> aircraft) override {
    if (!methods.Any()) return ProximityRecords::Observe(time_s, aircraft);
    methods.Call<void>(kObserve, *this, [&] { ProximityRecords::Observe(time_s, aircraft); }, time_s, RowsOf(aircraft));
  }
  void Event(const Json& row) override {
    methods.Call<void>(kEvent, *this, [&] { ProximityRecords::Event(row); }, row);
  }
  void WriteCheckpoint(std::shared_ptr<const ProximityReport> report) override {
    methods.Call<void>(
        kWriteCheckpoint, *this, [&] { ProximityRecords::WriteCheckpoint(report); },
        std::const_pointer_cast<ProximityReport>(report));
  }

  // From Python.
  void ObserveDicts(Number moment, const py::iterable& states) {
    static const python::Key kAircraft("aircraft_id"), kFlight("flight_id"), kPhase("phase"), kLatitude("latitude_deg"),
        kLongitude("longitude_deg"), kAltitude("altitude_m"), kAirborne("airborne"), kHold("hold_seconds");
    std::vector<ProximitySample> aircraft;
    for (const py::handle state : states) {
      aircraft.push_back({TextIf(state, kAircraft).value_or(""), TextIf(state, kFlight), TextIf(state, kPhase),
                          Coordinate(state, kLatitude), Coordinate(state, kLongitude), Coordinate(state, kAltitude),
                          python::Truthy(python::FieldIf(state, kAirborne)), NumberIf(state, kHold)});
    }
    const py::gil_scoped_release unlocked;
    ProximityRecords::Observe(moment, aircraft);
  }
  void EventDict(const py::handle& event) {
    static const python::Key kKind("kind"), kFlight("flight_id"), kAircraft("aircraft_id"), kHoldTime("hold_s"),
        kTime("time_s");
    if (TextIf(event, kKind) != "touchdown") return;
    Touchdown(TextIf(event, kFlight), TextIf(event, kAircraft), NumberIf(event, kHoldTime), NumberIf(event, kTime));
  }
  void Write(std::shared_ptr<ProximityReport> report) { ProximityRecords::WriteCheckpoint(std::move(report)); }

  int VisitPython(visitproc visit, void* arg) const override { return methods.VisitPython(visit, arg); }
  void ReleasePython() override { methods.ReleasePython(); }

  enum Method { kObserve, kEvent, kWriteCheckpoint };
  python::Replacements methods{"observe", "event", "_write_checkpoint"};
};

[[nodiscard]] py::dict Pairs(const ProximityReport& report) {
  py::dict pairs;
  for (const auto& pair : report.pairs)
    pairs[py::make_tuple(pair.horizontal.first->aircraft_id, pair.horizontal.second->aircraft_id)] =
        python::FromJson(ToRecord(pair));
  return pairs;
}

[[nodiscard]] py::dict Waits(const ProximityReport& report) {
  py::dict waits;
  for (const auto& [flight_id, wait] : report.flight_waits) waits[py::str(flight_id)] = python::FromJson(ToRecord(wait));
  return waits;
}

// One member of the file, for a test that looks at what a checkpoint was given.
[[nodiscard]] py::object Member(const ProximityReport& report, const std::string& name) {
  if (name == "pairs") return py::list(Pairs(report).attr("values")());
  if (name == "flight_waits") return Waits(report);
  return python::FromJson(HeadOf(report).At(name));
}

}  // namespace

AERODT_PYTHON_BINDING(proximity_records) {
  py::class_<ProximityReport, std::shared_ptr<ProximityReport>>(module, "ProximityReport",
                                                                "What a checkpoint writes; read like the dict of the file.")
      .def("__getitem__", &Member);

  // C++ that records a day takes the Python object as this one.
  using Native = simulation::ProximityRecords;
  py::class_<Native, std::shared_ptr<Native>>(module, "NativeProximityRecords");
  py::class_<Records, Native, std::shared_ptr<Records>> records(module, "ProximityRecords", python::CollectsCycles<Records>());
  records
      .def(py::init([](const std::u8string& directory, std::string scenario_id, Json policy) {
             return std::make_shared<Records>(std::filesystem::path(directory), std::move(scenario_id), std::move(policy));
           }),
           py::arg("directory"), py::arg("scenario_id"), py::arg("policy"))
      .def("flush", &Records::Flush, py::call_guard<py::gil_scoped_release>())
      .def("stop", &Records::Stop, "Nothing is observed after this.")
      .def_property_readonly("stopped", &Records::Stopped)
      .def_property_readonly("scenario_id", [](const Records& self) { return self.Report().scenario_id; })
      .def_property_readonly("policy", [](const Records& self) { return *self.Report().policy; })
      .def_property_readonly("pairs", [](const Records& self) { return Pairs(self.Report()); })
      .def_property_readonly("waits", [](const Records& self) { return Waits(self.Report()); })
      .def_property_readonly("samples", [](const Records& self) { return self.Report().samples; })
      .def_property_readonly("invalid_states", [](const Records& self) { return self.Report().invalid_states; })
      .def_property_readonly("last_time", [](const Records& self) { return self.Report().last_sample_s; })
      .def_property_readonly("max_gap", [](const Records& self) { return self.Report().max_sample_gap_s; })
      .def_property("_last_flush", &Records::LastFlushS, &Records::SetLastFlushS);
  python::DefineReplaceable(records, &Records::methods, "observe", &Records::ObserveDicts, py::arg("moment"),
                            py::arg("states"));
  python::DefineReplaceable(records, &Records::methods, "event", &Records::EventDict, py::arg("event"));
  python::DefineReplaceable(records, &Records::methods, "_write_checkpoint", &Records::Write, py::arg("content"),
                            py::call_guard<py::gil_scoped_release>());
  python::AddReplaceableMethods(records, &Records::methods);
}

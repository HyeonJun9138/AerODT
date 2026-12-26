#include "aerodt/solutions/aam/aircraft_analysis/flight_worker.hpp"

#include <string>
#include <string_view>
#include <vector>

#include "../../../flight_simulation/mission/bindings/flight_binding.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::communication::python::FromJson;
using analysis::FlightRecord;
using analysis::ProfileFlight;
using Held = aerodt::solutions::aam::flight_simulation::PythonFlight<ProfileFlight>;

AERODT_PYTHON_BINDING(flight_worker, "flight_profile", "flight_record") {
  module.attr("STEP_S") = analysis::kCaseStepS;
  module.def("fly_case", [](Held& flight, FlightRecord& record, const py::object& progress) {
    const analysis::CaseEnd end = analysis::FlyCase(*flight.flight, record, [&](double time_s, std::string_view stage) {
      progress(time_s, stage);
    });
    py::dict mission;
    mission["test_phase"] = end.stage;
    mission["failure_reason"] = end.failure;
    mission["failed_stage"] = end.failed_stage;
    mission["metrics"] = FromJson(end.metrics);
    return py::make_tuple(mission, end.diverged);
  }, py::arg("flight"), py::arg("record"), py::arg("progress"),
     "Flies a planned flight to its end. Answers its verdict as `mission` shows it, and what the dynamics said if they diverged.");
  module.def("sank_at_drive_limits", [](const py::list& rows, std::size_t column) {
    std::vector<analysis::LimitSample> samples;
    for (const py::handle row : rows) {
      const aerodt::communication::python::Items values(row);
      const py::handle limited = values[column];
      samples.push_back({aerodt::communication::python::Real(values[0]),
                         limited.is_none() ? analysis::kNoValue : aerodt::communication::python::Real(limited)});
    }
    return analysis::SankAtDriveLimits(samples);
  }, py::arg("rows"), py::arg("column"));
}

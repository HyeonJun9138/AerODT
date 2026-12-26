// A day handed over for its analysis, for whoever has an engine and no session: the physical fleet, tools. `captured` is for the
// comparison: a day that is only written down.

#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/solutions/aam/mission/day_panels.hpp"
#include "aerodt/solutions/aam/mission/operations_capture.hpp"

namespace py = pybind11;
using aerodt::foundation::records::Json;
using aerodt::models::DaySchedule;
using aerodt::solutions::aam::mission::CaptureDay;
using aerodt::solutions::aam::mission::PlansOf;
using aerodt::solutions::aam::mission::RecordsOf;
using aerodt::solutions::aam::mission::RunningDay;
using aerodt::solutions::aam::mission::SharedRecord;

namespace {

SharedRecord Shared(const Json& value) { return std::make_shared<const Json>(value); }

RunningDay::Aircraft AircraftOf(const Json& row) {
  RunningDay::Aircraft aircraft{.seat_class = row.At("seat_class").AsText(),
                                .flight_id = row.At("flight_id").AsText(),
                                .hold_s = row.At("hold_s").AsNumber(),
                                .phase = row.At("phase").AsText(),
                                .failed = row.At("failed").AsBool(),
                                .battery = std::nullopt};
  if (const Json& battery = row.At("battery"); !battery.IsNull()) {
    aircraft.battery = RunningDay::Battery{.flight_id = battery.At("flight_id").AsText(),
                                           .state = Shared(battery.At("state")),
                                           .model = Shared(battery.At("model"))};
  }
  return aircraft;
}

RunningDay::Vertiport VertiportOf(const Json& row) {
  RunningDay::Vertiport vertiport{.id = row.At("id").AsText(), .name = row.At("name").AsText(), .pads = {}};
  for (const Json& pad : row.At("pads").AsList()) {
    vertiport.pads.push_back({.id = pad.At("id").AsText(), .role = pad.TextIf("role")});
  }
  return vertiport;
}

Json Captured(const Json& schedule, const Json& row) {
  RunningDay now;
  now.scenario_id = row.At("scenario_id").AsText();
  now.name = row.At("name").AsText();
  now.state = row.At("state").AsText();
  now.time_s = row.At("time_s").AsNumber();
  now.opens_s = row.At("opens_s").AsNumber();
  now.closes_s = row.At("closes_s").AsNumber();
  now.flight_models = row.At("flight_models").AsBool();
  now.schedule = std::make_shared<const DaySchedule>(DaySchedule::FromRecord(schedule));
  now.plans = PlansOf(*now.schedule);
  for (const Json& event : row.At("events").AsList()) now.events.push_back(Shared(event));
  for (const Json& aircraft : row.At("aircraft").AsList()) now.aircraft.push_back(AircraftOf(aircraft));
  for (const Json& vertiport : row.At("vertiports").AsList()) now.vertiports.push_back(VertiportOf(vertiport));
  return RecordsOf(std::move(now)).ToRecord();
}

// Nothing moves meanwhile: the caller has the day.
Json DocumentOf(aerodt::engine::simulation::ScenarioEngine& engine, const Json& schedule, std::string scenario_id, std::string name,
                std::string state) {
  RunningDay now = CaptureDay(engine);
  now.scenario_id = std::move(scenario_id);
  now.name = std::move(name);
  now.state = std::move(state);
  now.schedule = std::make_shared<const DaySchedule>(DaySchedule::FromRecord(schedule));
  now.plans = PlansOf(*now.schedule);
  return RecordsOf(std::move(now)).ToRecord();
}

}  // namespace

AERODT_PYTHON_BINDING(operations_capture, "scenario_engine") {
  module.def("document_of", &DocumentOf, "The document of the day at this moment, its `events` empty.", py::arg("engine"),
             py::arg("schedule"), py::arg("scenario_id"), py::arg("name"), py::arg("state"));
  module.def("captured", &Captured, py::arg("schedule"), py::arg("now"),
             "What `document_of` answers for an engine that knows all of this.");
}

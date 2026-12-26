#pragma once

// What the bindings of the piloted flights share: a flight as Python holds it, and the members every flight has there.

#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_aircraft.hpp"
#include "aerodt/solutions/aam/flight_simulation/piloted_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// What Python opened a flight with. It gets the same objects back. Neither the aircraft nor the log knows its flight, so there
// is no circle of references that Python's collector would have to see.
struct FlightObjects {
  py::object runtime;
  py::object site;
  py::object profile;
  py::object scenario;
  py::object logger;
  py::object course{};  // of a flight over the campus
  py::list stands = py::list();  // of a flight that begins at a gate
};

template <typename Flight>
struct PythonFlight {
  FlightObjects given;
  std::unique_ptr<Flight> flight;
};

template <typename Flight>
[[nodiscard]] std::unique_ptr<PythonFlight<Flight>> HoldFlight(FlightObjects given, std::unique_ptr<Flight> flight) {
  auto held = std::make_unique<PythonFlight<Flight>>();
  held->given = std::move(given);
  held->flight = std::move(flight);
  return held;
}

[[nodiscard]] inline FlightSite SiteFrom(const py::object& site) {
  return FlightSite::FromRecord(communication::python::ToJson(site));
}
[[nodiscard]] inline FlightProfile ProfileFrom(const py::object& profile) {
  return FlightProfile::FromRecord(communication::python::ToJson(profile));
}
[[nodiscard]] inline FlightScenario ScenarioFrom(const py::object& scenario) {
  return FlightScenario::FromRecord(communication::python::ToJson(scenario));
}

// A text of the pilot's screen. JSON may bring half of a surrogate pair, which strict UTF-8 refuses: it is then a text like any
// other that nobody knows.
[[nodiscard]] inline std::string PilotText(py::handle text) {
  const auto bytes = py::reinterpret_steal<py::bytes>(PyUnicode_AsEncodedString(text.ptr(), "utf-8", "surrogatepass"));
  if (!bytes) throw py::error_already_set();
  return bytes;
}

// What a pilot's screen sent. A whole number beyond every double is no number a flight can use, as if none had been sent.
[[nodiscard]] inline foundation::records::Json PilotValue(py::handle value) {
  if (PyDict_Check(value.ptr())) {
    foundation::records::Json::Record record;
    for (const auto& [name, member] : py::reinterpret_borrow<py::dict>(value)) {
      record.Set(PilotText(py::str(name)), PilotValue(member));
    }
    return record;
  }
  if (PyUnicode_Check(value.ptr())) return PilotText(value);
  try {
    return communication::python::ToJson(value);
  } catch (py::error_already_set& error) {
    if (!error.matches(PyExc_OverflowError)) throw;
    return {};
  }
}

[[nodiscard]] inline PhotoFrame PhotoFrameFrom(const py::object& frame) {
  using namespace communication::python;
  static const Key kTime("time_s"), kNorth("north_m"), kEast("east_m"), kAltitude("altitude_m"), kHeading("heading_deg");
  static const Key kGimbal("gimbal_deg"), kGrounded("grounded"), kObstacle("obstacle");
  return {.time_s = Real(Field(frame, kTime)),
          .north_m = Real(Field(frame, kNorth)),
          .east_m = Real(Field(frame, kEast)),
          .altitude_m = Real(Field(frame, kAltitude)),
          .heading_deg = Real(Field(frame, kHeading)),
          .gimbal_deg = Real(Field(frame, kGimbal)),
          .grounded = Truthy(FieldIf(frame, kGrounded)),
          .struck = Truthy(FieldIf(frame, kObstacle))};
}

template <typename Flight>
[[nodiscard]] py::dict SnapshotOf(const Flight& flight, const typename Flight::State& state) {
  communication::python::DictWriter record;
  flight.WriteSnapshot(state, record);
  return record.Record();
}

template <typename State>
[[nodiscard]] State StateFrom(const py::dict& report) {
  if constexpr (std::is_same_v<State, engine::contracts::StickState>) {
    return communication::python::StickStateFrom(report);
  } else {
    return communication::python::VelocityStateFrom(report);
  }
}

template <typename Flight>
[[nodiscard]] py::dict StepOf(PythonFlight<Flight>& self, double elapsed_s) {
  const typename Flight::State state = self.flight->Step(elapsed_s);
  if constexpr (requires(foundation::records::RecordWriter& record) { self.flight->WriteStep(state, record); }) {
    communication::python::DictWriter record;
    self.flight->WriteStep(state, record);
    return record.Record();
  } else {
    return SnapshotOf(*self.flight, state);
  }
}

[[nodiscard]] inline FlightPhase PhaseFrom(const std::string& name) {
  const std::optional<FlightPhase> phase = FlightPhaseOf(name);
  if (!phase) throw std::invalid_argument("Unknown phase of a flight: " + name);
  return *phase;
}

template <typename Flight>
void DefineFlight(py::class_<PythonFlight<Flight>>& type) {
  using Held = PythonFlight<Flight>;
  type.def_property_readonly("runtime", [](const Held& self) { return self.given.runtime; })
      .def_property_readonly("site", [](const Held& self) { return self.given.site; })
      .def_property_readonly("profile", [](const Held& self) { return self.given.profile; })
      .def_property_readonly("scenario", [](const Held& self) { return self.given.scenario; })
      .def_property_readonly("logger", [](const Held& self) { return self.given.logger; })
      .def_property_readonly("mode", [](const Held& self) { return NameOf(self.flight->Mode()); })
      .def_property(
          "phase", [](const Held& self) { return NameOf(self.flight->Phase()); },
          [](Held& self, const std::string& name) { self.flight->SetPhase(PhaseFrom(name)); })
      .def_property(
          "battery_pct", [](const Held& self) { return self.flight->BatteryPct(); },
          [](Held& self, double battery_pct) { self.flight->SetBatteryPct(battery_pct); })
      .def_property_readonly("playback_speed", [](const Held& self) { return self.flight->PlaybackSpeed(); })
      .def(
          "set_input", [](Held& self, const py::object& axes) { self.flight->SetInput(PilotValue(axes)); }, py::arg("axes"))
      .def("clear_input", [](Held& self) { self.flight->ClearInput(); })
      .def(
          "action",
          [](Held& self, const py::object& action, const py::object& value) {
            static_cast<void>(py::hash(action));  // a list is no name: TypeError
            // Any other name that is no text is one that nobody knows.
            const std::string name = py::isinstance<py::str>(action) ? PilotText(action) : std::string();
            self.flight->Action(name, PilotValue(value));
          },
          py::arg("action"), py::arg("value") = py::none())
      .def("can_change_wind", [](const Held& self) { return self.flight->CanChangeWind(); })
      .def(
          "change_wind", [](Held& self, const py::object& value) { self.flight->ChangeWind(PilotValue(value)); },
          py::arg("value"))
      .def(
          "capture", [](Held& self, const py::object& frame) { self.flight->Capture(PhotoFrameFrom(frame)); }, py::arg("frame"))
      .def("step", &StepOf<Flight>, py::arg("elapsed_s"))
      .def(
          "snapshot",
          [](Held& self, const py::object& state) {
            const typename Flight::State shown =
                state.is_none() ? self.flight->Observe() : StateFrom<typename Flight::State>(state.cast<py::dict>());
            if constexpr (requires { self.flight->Refresh(shown); }) self.flight->Refresh(shown);
            return SnapshotOf(*self.flight, shown);
          },
          py::arg("state") = py::none())
      .def(
          "close",
          [](Held& self, const py::object& error, const std::string& status) {
            self.flight->Close(error.is_none() ? std::nullopt : std::optional<std::string>(py::str(error)), status);
          },
          py::arg("error") = py::none(), py::kw_only(), py::arg("status") = "completed");
}

}  // namespace aerodt::solutions::aam::flight_simulation

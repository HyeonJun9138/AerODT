#include "aerodt/communication/python/stand_casters.hpp"

#include <limits>
#include <memory>
#include <string>

#include "aerodt/communication/python/cockpit_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/record_casters.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
using foundation::records::Json;
using solutions::aam::mission::ContactDeck;
using solutions::aam::mission::GroundSample;
using solutions::aam::mission::PilotInput;
using solutions::aam::mission::StandAdvice;

[[nodiscard]] double RealOrAny(py::handle record, const Key& name) {
  const py::object value = FieldIf(record, name);
  return value ? Real(value) : std::numeric_limits<double>::infinity();
}

[[nodiscard]] std::optional<std::string> TextIf(py::handle record, const Key& name) {
  const py::object value = FieldIf(record, name);
  return value ? std::optional<std::string>(Text(value)) : std::nullopt;
}

}  // namespace

std::vector<ContactDeck> ContactDecksOf(py::handle decks) {
  const Items given(decks);
  std::vector<ContactDeck> read(given.Size());
  for (std::size_t i = 0; i < read.size(); ++i) {
    const Items deck(given[i]);
    const Items outline(deck[0]);
    for (std::size_t k = 0; k < outline.Size(); ++k) {
      const Items point(outline[k]);
      read[i].outline_m.push_back({Real(point[0]), Real(point[1])});
    }
    read[i].down_m = Real(deck[1]);
  }
  return read;
}

std::optional<GroundSample> GroundSampleOf(py::handle sample) {
  static const Key kTime("time_s"), kPosition("position"), kLongitude("longitude"), kLatitude("latitude"),
      kAltitude("altitude_m"), kHeading("heading_deg"), kAirborne("airborne"), kSpeed("speed_mps"), kRotor("rotor_radps");
  if (!Truthy(sample)) return std::nullopt;
  const py::object position = Field(sample, kPosition);
  return GroundSample{
      .time_s = Real(Field(sample, kTime)),
      .position = {.latitude_deg = Real(Field(position, kLatitude)),
                   .longitude_deg = Real(Field(position, kLongitude)),
                   .altitude_m = Real(Field(position, kAltitude))},
      .heading_deg = Real(Field(sample, kHeading)),
      .airborne = FieldIf(sample, kAirborne).ptr() != Py_False,
      .speed_mps = RealOrAny(sample, kSpeed),
      .rotor_radps = RealOrAny(sample, kRotor),
  };
}

PilotInput GroundStickOf(py::handle command) {
  static const Key kThrottle("throttle");
  PilotInput pilot = PilotInputOf(command);
  if (!FieldIf(command, kThrottle)) pilot.throttle = 1.0;
  return pilot;
}

StandAdvice StandAdviceOf(py::handle advice) {
  static const Key kProcedure("procedure"), kReports("reports"), kDestination("destination"), kGate("arrival_gate"),
      kFato("arrival_fato"), kFlight("flight_id"), kNextFlight("next_flight"), kRemaining("remaining_flights"),
      kCompleted("completed");
  StandAdvice told;
  if (!Truthy(advice)) return told;
  if (const py::object procedure = FieldIf(advice, kProcedure); Truthy(procedure)) {
    const py::object reports = FieldIf(procedure, kReports);
    told.gate_reported = reports && reports.contains("report_gate");
    told.destination = TextIf(procedure, kDestination);
    told.gate = TextIf(procedure, kGate);
    told.fato = TextIf(procedure, kFato);
  }
  told.flight_id = TextIf(advice, kFlight);
  if (const py::object next = FieldIf(advice, kNextFlight)) told.next_flight = std::make_shared<const Json>(ToJson(next));
  if (const py::object count = FieldIf(advice, kRemaining)) told.remaining_flights = count.cast<std::int64_t>();
  told.flight_completed = Truthy(FieldIf(advice, kCompleted));
  return told;
}

}  // namespace aerodt::communication::python

// The order of landing by itself, for the comparison with the program it came from: `refresh_arrivals` of the traffic manager
// plans in C++. Permits, observations, the pad calendar and the tuning may be any objects that have the attributes.
#include "aerodt/engine/simulation/arrival_sequence.hpp"

#include <memory>
#include <optional>
#include <stdexcept>
#include <tuple>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "psu_casters.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using contracts::ArrivalObservation;
using python::Key;
using simulation::PadTimeline;
using simulation::Tuning;
using simulation::WaitingArrival;

namespace {

[[nodiscard]] std::optional<double> TimeOf(const py::handle& self, const Key& name) {
  const py::object value = python::Attribute(self, name);
  if (value.is_none()) return std::nullopt;
  return python::Real(value);
}

// The two times are read as `float(value)` reads them: here one that is no number is a mistake of whoever asks.
[[nodiscard]] ArrivalObservation ObservationOf(const py::handle& row) {
  static const Key kEta("eta_s"), kPadAvailable("pad_available_s");
  ArrivalObservation observed = simulation::ArrivalObservationOf(row);
  observed.eta_s = py::float_(python::Field(row, kEta));
  if (observed.pad_available_s) observed.pad_available_s = py::float_(python::Field(row, kPadAvailable));
  return observed;
}

// The policy of the forecast a permit was given last; nothing when it has none, or one no operator can choose.
[[nodiscard]] std::optional<contracts::ArrivalSequencePolicy> ForecastPolicyOf(const py::handle& permit) {
  static const Key kForecast("arrival_forecast"), kPolicy("policy");
  const py::object forecast = python::Attribute(permit, kForecast);
  if (!python::Truthy(forecast)) return std::nullopt;
  const py::object policy = python::FieldIf(forecast, kPolicy);
  if (!policy) return std::nullopt;
  try {
    return contracts::ArrivalSequencePolicyOf(python::Text(policy));
  } catch (const std::invalid_argument&) {
    return std::nullopt;
  }
}

[[nodiscard]] WaitingArrival WaitingOf(const py::handle& permit, const ArrivalObservation& observed) {
  static const Key kSequence("sequence"), kRequested("requested_s"), kWanted("wanted_s"), kCleared("cleared_s");
  static const Key kApproachStarted("approach_started_s"), kFinalAuthorized("final_authorized_s");
  return {.observed = &observed,
          .sequence = python::Attribute(permit, kSequence).cast<std::int64_t>(),
          .requested_s = TimeOf(permit, kRequested).value_or(0.0),
          .wanted_s = TimeOf(permit, kWanted).value_or(0.0),
          .cleared_s = TimeOf(permit, kCleared),
          .approach_started_s = TimeOf(permit, kApproachStarted),
          .final_authorized_s = TimeOf(permit, kFinalAuthorized),
          .forecast_policy = ForecastPolicyOf(permit)};
}

[[nodiscard]] Tuning TuningOf(const py::handle& given) {
  static const Key kLanding("landing_separation_s"), kDeparture("departure_separation_s"), kMixed("mixed_separation_s");
  static const Key kMaximumHold("maximum_hold_s"), kManualPriority("manual_arrival_priority"), kRevision("eat_revision_s");
  static const Key kPolicy("arrival_sequence_policy");
  Tuning tuning;
  tuning.landing_separation_s = python::Real(python::Attribute(given, kLanding));
  tuning.departure_separation_s = python::Real(python::Attribute(given, kDeparture));
  tuning.mixed_separation_s = python::Real(python::Attribute(given, kMixed));
  tuning.maximum_hold_s = python::Real(python::Attribute(given, kMaximumHold));
  tuning.manual_arrival_priority = python::Truthy(python::Attribute(given, kManualPriority));
  tuning.eat_revision_s = python::Real(python::Attribute(given, kRevision));
  tuning.arrival_sequence_policy = contracts::ArrivalSequencePolicyOf(python::Text(python::Attribute(given, kPolicy)));
  return tuning;
}

// Without the flights: whose slot it is does not matter here.
[[nodiscard]] PadTimeline TimelineOf(const py::handle& pad) {
  static const Key kTuning("tuning"), kObserved("observed"), kSlots("slots");
  PadTimeline timeline(std::make_shared<const Tuning>(TuningOf(python::Attribute(pad, kTuning))));
  for (const py::handle begun : python::Attribute(pad, kObserved)) {
    const auto [start, flight, kind] = begun.cast<std::tuple<double, py::handle, py::handle>>();
    timeline.observed.push_back({start, {}, simulation::PadOperationOf(python::Text(kind))});
  }
  for (const py::handle slot : python::Attribute(pad, kSlots)) {
    const auto [start, end, flight, kind] = slot.cast<std::tuple<double, double, py::handle, py::handle>>();
    timeline.slots.push_back({start, end, {}, simulation::PadOperationOf(python::Text(kind))});
  }
  return timeline;
}

}  // namespace

AERODT_PYTHON_BINDING(arrival_sequence) {
  // [(permit, slot, forecast)] in the order of landing, with the permits themselves.
  module.def(
      "plan_arrivals",
      [](const py::list& queue, const py::dict& observations, const py::object& pad, double now, double buffer_s,
         const py::object& tuning, std::optional<double> occupied_until) {
        static const Key kFlight("flight_id");
        std::vector<ArrivalObservation> observed;
        std::vector<WaitingArrival> waiting;
        observed.reserve(queue.size());
        waiting.reserve(queue.size());
        for (const py::handle permit : queue) {
          observed.push_back(ObservationOf(observations[python::Attribute(permit, kFlight)]));
          waiting.push_back(WaitingOf(permit, observed.back()));
        }
        py::list plan;
        for (const auto& [arrival, slot, forecast] :
             simulation::PlanArrivals(waiting, TimelineOf(pad), now, buffer_s, TuningOf(tuning), occupied_until)) {
          plan.append(py::make_tuple(queue[arrival], slot, forecast.ToRecord()));
        }
        return plan;
      },
      py::arg("queue"), py::arg("observations"), py::arg("pad"), py::arg("now"), py::arg("buffer_s"), py::arg("tuning"),
      py::kw_only(), py::arg("occupied_until") = py::none());
}

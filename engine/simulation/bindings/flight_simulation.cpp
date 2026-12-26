#include <cstddef>
#include <stdexcept>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/stored_plan.hpp"
#include "aerodt/engine/simulation/flight_simulation.hpp"

namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using python::StoredLegs;

namespace {

[[nodiscard]] py::object AlongLeg(py::handle leg, double fraction) {
  const auto place = simulation::LegWay(python::PointsOf(leg)).At(fraction);
  if (!place) return py::none();
  py::dict answer;
  answer["longitude"] = place->point.longitude_deg;
  answer["latitude"] = place->point.latitude_deg;
  answer["altitude_m"] = place->point.altitude_m;
  answer["datum"] = python::DatumOf(leg, place->stretch);
  answer["heading_deg"] = place->heading_deg;
  answer["index"] = place->stretch;
  return answer;
}

[[nodiscard]] py::object StateAtSecond(py::handle plan, double seconds, double last_heading) {
  StoredLegs legs(python::LegsOf(plan));
  if (legs.Count() == 0) return py::none();
  const double duration_s = python::DurationOf(plan);
  return python::RowOf(python::OnItsWay([&] { return simulation::StateAt(legs, duration_s, seconds, last_heading); }), legs);
}

[[nodiscard]] py::dict Run(py::handle plan, py::handle rate_hz) {
  StoredLegs legs(python::LegsOf(python::Truthy(plan) ? plan : py::handle()));
  if (legs.Count() == 0) throw std::invalid_argument("plan: no legs to fly");
  const double rate = python::RateFrom(rate_hz);
  const double duration_s = python::DurationOf(plan);
  const simulation::WalkedFlight flight = python::OnItsWay([&] { return simulation::Walk(legs, duration_s, rate); });

  py::list states(flight.states.size());
  std::vector<std::size_t> stage_legs;
  stage_legs.reserve(flight.states.size());
  for (const simulation::FlightState& state : flight.states) {
    states[stage_legs.size()] = python::RowOf(state, legs);
    stage_legs.push_back(state.leg);
  }
  py::dict summary;
  summary["engine"] = simulation::kPlanWalkEngine;
  summary["rate_hz"] = rate;
  summary["states"] = flight.summary.states;
  summary["duration_s"] = flight.summary.duration_s;
  summary["battery_start_pct"] = flight.summary.battery_start_pct;
  summary["battery_end_pct"] = flight.summary.battery_end_pct;
  summary["battery_min_pct"] = flight.summary.battery_min_pct;
  summary["max_altitude_m"] = flight.summary.max_altitude_m;
  summary["max_speed_mps"] = flight.summary.max_speed_mps;
  summary["distance_m"] = flight.summary.distance_m;
  summary["stage_states"] = python::StageCounts(legs, stage_legs);
  py::dict record;
  record["schema_version"] = simulation::kFlightRecordVersion;
  record["states"] = states;
  record["summary"] = summary;
  return record;
}

}  // namespace

AERODT_PYTHON_BINDING(flight_simulation) {
  module.attr("SCHEMA_VERSION") = simulation::kFlightRecordVersion;
  module.attr("DEFAULT_RATE_HZ") = simulation::kDefaultRateHz;
  module.attr("RATE_RANGE_HZ") = py::make_tuple(simulation::kLowestRateHz, simulation::kHighestRateHz);
  module.attr("ENGINE") = simulation::kPlanWalkEngine;

  module.def("along_leg", &AlongLeg, py::arg("leg"), py::arg("fraction"),
             "Where a leg is a fraction of the way through, and which way it points. None for a leg without a path.");
  module.def("state_at", &StateAtSecond, py::arg("plan"), py::arg("seconds"), py::arg("last_heading") = 0.0,
             "The vehicle at one instant of the flight.");
  module.def(
      "mode_of", [](double tilt_deg) { return aerodt::models::NameOf(simulation::ModeOfTilt(tilt_deg)); }, py::arg("tilt_deg"),
      "What the rotors are doing at this tilt.");
  module.def("run", &Run, py::arg("plan"), py::arg("rate_hz") = simulation::kDefaultRateHz,
             "Fly the plan: {schema_version, states, summary}. ValueError('field: reason') for a plan it cannot fly.");
}

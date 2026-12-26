// Walks and flies a plan of models/flight_plan.hpp the way a caller in C++ does, for tests/native_parity: the answers have to
// be those of the same plan as Python keeps it.

#include <cstddef>
#include <string>

#include "aerodt/communication/external/external_actuator_observation.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/stored_plan.hpp"
#include "aerodt/engine/simulation/flight_simulation.hpp"
#include "aerodt/engine/simulation/native_flight_engine.hpp"
#include "aerodt/models/flight_plan.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using python::Real;

namespace {

[[nodiscard]] models::FlightLeg LegOf(py::handle stored) {
  models::FlightLeg leg;
  leg.stage = python::StageOf(stored);
  for (const auto& point : python::PointsOf(stored)) {
    leg.path.push_back({.longitude_deg = point.longitude_deg,
                        .latitude_deg = point.latitude_deg,
                        .altitude_m = point.altitude_m,
                        .datum = models::HeightDatum::FromText(python::Text(python::DatumOf(stored, leg.path.size())))});
  }
  leg.distance_m = Real(stored["distance_m"]);
  leg.duration_s = Real(stored["duration_s"]);
  leg.speed_mps = Real(stored["speed_mps"]);
  leg.start_s = Real(stored["start_s"]);
  leg.end_s = Real(stored["end_s"]);
  leg.battery_start_pct = Real(stored["battery_start_pct"]);
  leg.battery_end_pct = Real(stored["battery_end_pct"]);
  if (const auto motion = python::TaxiOf(stored)) leg.taxi = models::FlightLeg::Taxi{.route = {}, .motion = motion};
  if (leg.stage == models::FlightStage::kCharge) {
    leg.charge = models::FlightLeg::Charge{};
    if (stored.contains("passenger_hold_s")) leg.charge->passenger_hold_s = Real(stored["passenger_hold_s"]);
  }
  return leg;
}

[[nodiscard]] models::FlightPlan PlanOf(const py::dict& stored) {
  models::FlightPlan plan;
  for (const py::handle leg : stored["legs"]) plan.legs.push_back(LegOf(leg));
  plan.duration_s = Real(stored["totals"]["duration_s"]);
  if (stored.contains("aircraft")) {
    const py::object aircraft = stored["aircraft"];
    const auto kw = [&](const char* stage) { return Real(aircraft["power_kw"][stage]); };
    plan.aircraft.battery_capacity_kwh = Real(aircraft["battery_capacity_kwh"]);
    plan.aircraft.charge_power_kw = Real(aircraft["charge_power_kw"]);
    plan.aircraft.power = {kw("gate_out"), kw("gate_in"), kw("takeoff"), kw("climb"),
                           kw("cruise"),   kw("descent"), kw("landing"), kw("charge")};
    plan.request.battery_start_pct = Real(stored["request"]["battery_start_pct"]);
    const py::object target = stored["request"]["charge_target_pct"];
    plan.request.charge_target_pct = target.is_none() ? 0.0 : Real(target);
  }
  return plan;
}

[[nodiscard]] py::dict RowOf(const simulation::FlightState& state, const models::FlightPlan& plan, std::size_t stage_leg) {
  using py::literals::operator""_a;
  return py::dict("t"_a = state.time_s, "leg"_a = state.leg, "f"_a = state.share,
                  "stage"_a = models::NameOf(plan.legs[stage_leg].stage), "mode"_a = models::NameOf(state.mode),
                  "latitude"_a = state.latitude_deg, "longitude"_a = state.longitude_deg, "altitude_m"_a = state.altitude_m,
                  "datum"_a = plan.legs[state.leg].path[state.stretch].datum.Text(), "heading_deg"_a = state.heading_deg,
                  "pitch_deg"_a = state.pitch_deg, "tilt_deg"_a = state.tilt_deg, "speed_mps"_a = state.speed_mps,
                  "battery_pct"_a = state.battery_pct, "distance_done_m"_a = state.distance_done_m);
}

[[nodiscard]] py::dict RowOf(const simulation::RecordedState& recorded, const models::FlightPlan& plan) {
  py::dict row = RowOf(recorded.state, plan, recorded.stage_leg);
  if (const auto& flown = recorded.flown) {
    row["physics_altitude_m"] = flown->physics_altitude_m;
    row["roll_deg"] = flown->roll_deg;
    row["fixed_wing_blend"] = flown->wing_share;
    row["grounded"] = flown->grounded;
    row["height_error_m"] = flown->height_error_m;
    row["planned_altitude_m"] = flown->planned_altitude_m;
    if (flown->rotor_radps) row["rotor_radps"] = *flown->rotor_radps;
  }
  if (recorded.motors) {
    row["rotor_visual_radps"] = recorded.motors->rotor_radps;
    row["motor_state"] = simulation::NameOf(recorded.motors->state);
  }
  return row;
}

[[nodiscard]] py::dict RowOf(const models::FlightLeg& leg) {
  py::dict row;
  row["duration_s"] = leg.duration_s;
  row["start_s"] = leg.start_s;
  row["end_s"] = leg.end_s;
  row["energy_kwh"] = leg.energy_kwh;
  row["battery_start_pct"] = leg.battery_start_pct;
  row["battery_end_pct"] = leg.battery_end_pct;
  if (leg.charge) row["charge_kwh"] = leg.charge->energy_kwh;
  if (leg.shutdown_hold_s) row["shutdown_hold_s"] = *leg.shutdown_hold_s;
  if (leg.taxi && leg.taxi->motion) row["times_s"] = leg.taxi->motion->times_s;
  return row;
}

[[nodiscard]] py::list Walk(const py::dict& stored, double rate_hz) {
  const models::FlightPlan plan = PlanOf(stored);
  py::list rows;
  const auto flight = simulation::Walk(plan, rate_hz);
  for (const auto& state : flight.states) rows.append(RowOf(state, plan, state.leg));
  return rows;
}

// (what the program is asked, how long it may fly, the states, the legs as they were flown, how long it all took, its energy)
[[nodiscard]] py::tuple Fly(const py::dict& stored, double rate_hz, const std::string& answer) {
  const models::FlightPlan plan = PlanOf(stored);
  const simulation::AirRoute route = simulation::RouteOf(plan);
  const auto request = simulation::FlightRequest::For(plan, route, rate_hz);
  const auto flown = simulation::ReadAnswer(answer, &aerodt::communication::external::CheckActuatorObservation);
  simulation::RequireFlight(flown, false);
  const auto record = simulation::RecordFlight(plan, route, flown, rate_hz);
  py::list states;
  for (const auto& recorded : record.states) states.append(RowOf(recorded, record.plan));
  py::list legs;
  for (const auto& leg : record.plan.legs) legs.append(RowOf(leg));
  return py::make_tuple(simulation::RequestText(request, route.Goals()), request.timeout_s, states, legs,
                        record.plan.duration_s, record.plan.energy_kwh);
}

}  // namespace

AERODT_PYTHON_BINDING(planned_flight_checks) {
  module.def("walk", &Walk, py::arg("plan"), py::arg("rate_hz"));
  module.def("fly", &Fly, py::arg("plan"), py::arg("rate_hz"), py::arg("answer"));
}

// A plan as Python keeps it, a dict, flown by a drawn aircraft and timed again in place.

#include "aerodt/solutions/aam/aircraft_analysis/route.hpp"

#include <cstddef>
#include <stdexcept>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"
#include "aerodt/communication/python/stored_plan.hpp"
#include "aerodt/engine/runtime/electric_lab_motion.hpp"

namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using namespace aerodt::solutions::aam::aircraft_analysis;
using aerodt::models::LegKind;
using aerodt::models::electric_lab::ElectricDesign;
using python::Field;
using python::Key;
using python::Put;
using python::Real;
using python::Says;
using python::StoredLegs;

namespace {

struct Names {
  // A plan.
  Key request{"request"}, flight_weather{"flight_weather"}, charge_target_pct{"charge_target_pct"}, totals{"totals"};
  Key wind_profile{"wind_profile"};
  Key temperature_c{"temperature_c"}, pressure_hpa{"pressure_hpa"}, wind_north_mps{"wind_north_mps"},
      wind_east_mps{"wind_east_mps"};
  Key aircraft{"aircraft"}, battery_capacity_kwh{"battery_capacity_kwh"}, charge_power_kw{"charge_power_kw"},
      power_kw{"power_kw"};
  Key flight_model{"flight_model"}, waypoints{"waypoints"};
  // A leg.
  Key kind{"kind"}, stage{"stage"}, path{"path"}, distance_m{"distance_m"}, duration_s{"duration_s"}, start_s{"start_s"},
      end_s{"end_s"};
  Key passenger_hold_s{"passenger_hold_s"}, energy_kwh{"energy_kwh"}, charge_kwh{"charge_kwh"};
  Key battery_start_pct{"battery_start_pct"}, battery_end_pct{"battery_end_pct"}, battery_landing_pct{"battery_landing_pct"};
  Key flight_duration_s{"flight_duration_s"};
  // A state.
  Key t{"t"}, leg{"leg"}, f{"f"}, mode{"mode"}, latitude{"latitude"}, longitude{"longitude"}, altitude_m{"altitude_m"};
  Key physics_altitude_m{"physics_altitude_m"}, planned_altitude_m{"planned_altitude_m"}, height_error_m{"height_error_m"};
  Key cross_track_m{"cross_track_m"}, datum{"datum"}, heading_deg{"heading_deg"}, roll_deg{"roll_deg"}, pitch_deg{"pitch_deg"};
  Key tilt_deg{"tilt_deg"}, speed_mps{"speed_mps"}, climb_mps{"climb_mps"}, battery_pct{"battery_pct"},
      rotor_radps{"rotor_radps"};
  Key rotors_rpm{"rotors_rpm"}, distance_done_m{"distance_done_m"}, engine{"engine"}, electric{"electric_6dof"},
      kinematic{"kinematic"};
};
[[nodiscard]] const Names& Name() {
  static const Names names;
  return names;
}

// ------------------------------------------------------------------------------------------------ the plan

// `record.get(name, fallback)`
[[nodiscard]] double RealElse(py::handle record, const Key& name, double fallback) {
  const py::object value = record.attr("get")(py::handle(name.ptr()), fallback);
  return Real(value);
}

[[nodiscard]] RoutePlan::Leg LegFrom(py::handle leg, py::handle powers) {
  const Names& name = Name();
  const py::object kind = Field(leg, name.kind), stage = Field(leg, name.stage);
  RoutePlan::Leg read{.kind = Says(kind, "air")        ? LegKind::kAir
                              : Says(kind, "vertical") ? LegKind::kVertical
                                                       : LegKind::kGround,
                      .distance_m = Real(Field(leg, name.distance_m)),
                      .budget = {.duration_s = Real(Field(leg, name.duration_s)),
                                 .power_kw = Real(powers.attr("get")(stage, 0.)),
                                 .charge = Says(stage, "charge")}};
  if (read.budget.charge) read.budget.passenger_hold_s = RealElse(leg, name.passenger_hold_s, 0.);
  if (read.kind != LegKind::kGround) {
    read.path = python::PointsOf(leg);
    read.speed_mps = Real(Field(leg, name.speed_mps));
  }
  return read;
}

[[nodiscard]] RoutePlan RouteFrom(py::handle plan) {
  const Names& name = Name();
  const py::object aircraft = Field(plan, name.aircraft), request = Field(plan, name.request), stored = python::LegsOf(plan);
  const python::Items legs(stored);
  if (legs.Size() == 0) throw std::out_of_range("list index out of range");
  const py::handle taxi_out = legs[0];
  RoutePlan route{.takeoff_s = Real(Field(taxi_out, name.end_s)),
                  .takeoff_battery_pct = Real(Field(taxi_out, name.battery_end_pct)),
                  .taxi_out_kwh = Real(Field(taxi_out, name.energy_kwh)),
                  .battery_capacity_kwh = Real(Field(aircraft, name.battery_capacity_kwh)),
                  .charge_power_kw = Real(Field(aircraft, name.charge_power_kw)),
                  .charge_target_pct = Real(Field(request, name.charge_target_pct))};
  if (const py::object weather = python::FilledIf(request, name.flight_weather)) {
    route.weather.temperature_c = RealElse(weather, name.temperature_c, kStandardDay.temperature_c);
    route.weather.pressure_hpa = RealElse(weather, name.pressure_hpa, kStandardDay.pressure_hpa);
    route.weather.wind_north_mps = RealElse(weather, name.wind_north_mps, 0.);
    route.weather.wind_east_mps = RealElse(weather, name.wind_east_mps, 0.);
    if (const py::object profile = python::FilledIf(request, name.wind_profile)) {
      const auto kind = aerodt::engine::runtime::GustProfileNamed(py::cast<std::string>(profile));
      if (!kind) throw std::invalid_argument("wind_profile: unknown wind profile");
      route.wind_profile = *kind;
    }
  }
  const py::object powers = Field(aircraft, name.power_kw);
  route.legs.reserve(legs.Size());
  for (std::size_t i = 0; i < legs.Size(); ++i) route.legs.push_back(LegFrom(legs[i], powers));
  return route;
}

// The clock written into the plan itself.
void TimeAgain(py::handle plan, const RoutePlan& route, const ReachedLegs& reached, const RouteClock& clock) {
  const Names& name = Name();
  const py::object stored = python::LegsOf(plan), totals = Field(plan, name.totals);
  const python::Items legs(stored);
  for (std::size_t i = 1; i < legs.Size(); ++i) {
    const py::handle leg = legs[i];
    const simulation::LegClock& timed = clock.legs[i];
    Put(leg, name.start_s, timed.start_s);
    Put(leg, name.battery_start_pct, timed.battery_start_pct);
    if (reached[i]) {
      Put(leg, name.duration_s, timed.duration_s);
      Put(leg, name.energy_kwh, timed.energy_kwh);
    } else if (route.legs[i].budget.charge) {
      Put(leg, name.charge_kwh, -timed.energy_kwh);
      Put(leg, name.energy_kwh, timed.energy_kwh);
      Put(leg, name.duration_s, timed.duration_s);
      Put(totals, name.battery_landing_pct, clock.battery_landing_pct);
      Put(totals, name.flight_duration_s, clock.flight_duration_s);
    } else {
      Put(leg, name.energy_kwh, timed.energy_kwh);
    }
    Put(leg, name.battery_end_pct, timed.battery_end_pct);
    Put(leg, name.end_s, timed.end_s);
  }
  Put(totals, name.battery_end_pct, clock.battery_end_pct);
  Put(totals, name.duration_s, clock.duration_s);
  Put(totals, name.energy_kwh, clock.energy_kwh);
}

void Estimate(const py::dict& plan, const py::dict& spec) {
  const RoutePlan route = RouteFrom(plan);
  if (const auto reached = EstimateRoute(route, python::ReadDesign(spec))) {
    TimeAgain(plan, route, *reached, TimeRoute(route, *reached, true));
  }
}

// ------------------------------------------------------------------------------------------------ the record

[[nodiscard]] py::dict RowOf(const RouteState& state, const StoredLegs& legs) {
  const Names& name = Name();
  const py::handle leg = legs.Record(state.leg);
  py::dict row;
  Put(row, name.t, state.time_s);
  Put(row, name.leg, py::int_(state.leg));
  Put(row, name.f, state.share);
  Put(row, name.stage, Field(leg, name.stage));
  Put(row, name.kind, Field(leg, name.kind));
  Put(row, name.mode, py::cast(aerodt::models::NameOf(state.mode)));
  Put(row, name.latitude, state.latitude_deg);
  Put(row, name.longitude, state.longitude_deg);
  Put(row, name.altitude_m, state.altitude_m);
  Put(row, name.physics_altitude_m, state.altitude_m);
  Put(row, name.planned_altitude_m, state.planned_altitude_m);
  Put(row, name.height_error_m, state.height_error_m);
  Put(row, name.cross_track_m, state.cross_track_m);
  Put(row, name.datum, python::DatumOf(legs.Record(state.datum_leg), state.datum_point));
  Put(row, name.heading_deg, state.heading_deg);
  Put(row, name.roll_deg, state.roll_deg);
  Put(row, name.pitch_deg, state.pitch_deg);
  Put(row, name.tilt_deg, state.tilt_deg);
  Put(row, name.speed_mps, state.speed_mps);
  Put(row, name.climb_mps, state.climb_mps);
  Put(row, name.power_kw, state.power_kw);
  Put(row, name.battery_pct, state.battery_pct);
  Put(row, name.rotor_radps, state.rotor_radps);
  Put(row, name.rotors_rpm, py::cast(state.rotors_rpm));
  Put(row, name.distance_done_m, state.distance_done_m);
  Put(row, name.engine, name.electric.ptr());
  return row;
}

// The rows of the whole plan, and the leg whose stage each of them goes by.
struct Rows {
  py::list rows;
  std::vector<std::size_t> legs;

  void AddGround(const std::vector<simulation::FlightState>& states, const StoredLegs& stored) {
    for (const simulation::FlightState& state : states) {
      py::dict row = python::RowOf(state, stored);
      Put(row, Name().engine, Name().kinematic.ptr());
      rows.append(row);
      legs.push_back(state.leg);
    }
  }
  void AddFlight(const std::vector<RouteState>& states, const StoredLegs& stored) {
    for (const RouteState& state : states) {
      rows.append(RowOf(state, stored));
      legs.push_back(state.leg);
    }
  }
};

[[nodiscard]] double RateFrom(py::handle rate_hz) {
  try {
    return python::LooseReal(rate_hz);
  } catch (const py::error_already_set& error) {
    if (!error.matches(PyExc_TypeError) && !error.matches(PyExc_ValueError)) throw;
    throw std::invalid_argument("rate_hz: number expected");
  }
}

[[nodiscard]] py::dict Fly(const py::dict& plan, const py::dict& spec, const py::object& rate_hz,
                           const std::optional<std::string>& wind_wire) {
  const double rate = RateFrom(rate_hz);
  RoutePlan route = RouteFrom(plan);
  if (wind_wire) route.wind_program = aerodt::engine::runtime::WindProgram::Decode(*wind_wire);
  const ElectricDesign design = python::ReadDesign(spec);
  const RouteFlight flight = [&] {
    const py::gil_scoped_release unlocked;
    return FlyRoute(route, design, rate);
  }();
  const RouteClock clock = TimeRoute(route, flight.reached);
  TimeAgain(plan, route, flight.reached, clock);

  StoredLegs legs(python::LegsOf(plan));
  const RouteGround ground = WalkGround(legs, clock.duration_s, route.takeoff_s, flight, rate);
  Rows states;
  states.AddGround(ground.before, legs);
  states.AddFlight(flight.states, legs);
  states.AddGround(ground.after, legs);

  const RouteSummary summed = SummaryOf(ground, flight);
  py::dict summary;
  summary["engine"] = "electric_6dof";
  summary["ground_engine"] = "kinematic";
  summary["rate_hz"] = rate;
  summary["states"] = summed.states;
  summary["dynamics"] = Field(Field(plan, Name().aircraft), Name().flight_model);
  summary["physics_step_s"] = aerodt::engine::runtime::ElectricFlight::kStepS;
  summary["physics_elapsed_s"] = flight.flown_s;
  summary["planned_flight_duration_s"] = flight.planned_s;
  summary["duration_s"] = clock.duration_s;
  summary["airborne_states"] = flight.states.size();
  summary["kinematic_states"] = ground.before.size() + ground.after.size();
  summary["waypoints"] = Field(Field(plan, Name().totals), Name().waypoints);
  summary["battery_start_pct"] = summed.battery_start_pct;
  summary["battery_end_pct"] = summed.battery_end_pct;
  summary["battery_min_pct"] = summed.battery_min_pct;
  summary["distance_m"] = summed.distance_m;
  summary["max_altitude_m"] = summed.max_altitude_m;
  summary["max_speed_mps"] = summed.max_speed_mps;
  summary["max_bank_deg"] = summed.max_bank_deg;
  summary["max_tilt_deg"] = summed.max_tilt_deg;
  summary["max_cross_track_m"] = summed.max_cross_track_m;
  summary["impact_mps"] = flight.impact_mps;
  summary["touchdown_error_m"] = flight.pad_error_m;
  summary["stage_states"] = python::StageCounts(legs, states.legs);
  summary["departure_density_kgpm3"] = flight.rho_kgpm3;
  if (route.wind_profile != aerodt::engine::runtime::GustProfile::kSteady) {
    const Names& name = Name();
    const py::object request = Field(plan, name.request);
    summary["wind_profile"] = Field(request, name.wind_profile);
    summary["flight_weather"] = Field(request, name.flight_weather);
  }
  py::dict record;
  record["schema_version"] = 1;
  record["states"] = states.rows;
  record["plan"] = plan;
  record["summary"] = summary;
  return record;
}

}  // namespace

AERODT_PYTHON_BINDING(route, "design", "flight_simulation") {
  module.def(
      "estimate", &Estimate, py::arg("plan"), py::arg("spec"),
      "The plan with the times and the energy of a quick look, for a preview while it is edited. It is changed in place.");
  module.def("fly", &Fly, py::arg("plan"), py::arg("spec"), py::arg("rate_hz") = simulation::kDefaultRateHz,
             py::kw_only(), py::arg("wind_wire") = py::none(),
             "The flight as {schema_version, states, plan, summary}. The plan is timed again in place.");
}

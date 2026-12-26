// A flight is asked for, read and recorded. Python starts the program between the first two, so a flight is an object that
// keeps what is known of it from one step to the next: its route, and the thousands of states of the answer that only the
// record needs.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/external/external_actuator_observation.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/stored_plan.hpp"
#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/engine/simulation/flight_simulation.hpp"
#include "aerodt/engine/simulation/native_flight_engine.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using aerodt::engine::contracts::FlightWeather;
using aerodt::foundation::numeric::RoundToDigits;
using python::Field;
using python::FieldIf;
using python::FilledIf;
using python::Key;
using python::Put;
using python::Real;
using python::RealOr;
using python::StoredLegs;
using simulation::AirBlock;
using simulation::AirRoute;
using simulation::FlownRoute;
using simulation::FlownState;
using simulation::PadOffset;
using simulation::RecordedState;
using simulation::RouteGoal;

namespace {

struct Names {
  // A plan.
  Key aircraft{"aircraft"}, request{"request"}, totals{"totals"}, kind{"kind"}, path{"path"}, stage{"stage"};
  Key ground_motion{"ground_motion"}, headings_deg{"headings_deg"}, heading_alignment{"heading_alignment"}, times_s{"times_s"};
  Key battery_capacity_kwh{"battery_capacity_kwh"}, charge_power_kw{"charge_power_kw"}, power_kw{"power_kw"};
  Key charge_target_pct{"charge_target_pct"}, passenger_hold_s{"passenger_hold_s"}, shutdown_hold_s{"shutdown_hold_s"};
  Key duration_s{"duration_s"}, start_s{"start_s"}, end_s{"end_s"}, energy_kwh{"energy_kwh"}, charge_kwh{"charge_kwh"};
  Key battery_start_pct{"battery_start_pct"}, battery_end_pct{"battery_end_pct"}, battery_landing_pct{"battery_landing_pct"};
  Key flight_duration_s{"flight_duration_s"}, speed_mps{"speed_mps"};
  // A goal of the route, and a state of the answer.
  Key north_m{"north_m"}, east_m{"east_m"}, down_m{"down_m"}, leg{"leg"}, leg_kind{"leg_kind"}, f{"f"}, from_f{"from_f"};
  Key fixed_wing{"fixed_wing"}, capture_m{"capture_m"}, t{"t"};
  Key yaw_deg{"yaw_deg"}, pitch_deg{"pitch_deg"}, roll_deg{"roll_deg"};
  Key tilt_deg{"tilt_deg"}, blend{"blend"}, grounded{"grounded"}, waypoint{"waypoint"}, rotor_radps{"rotor_radps"};
  Key control_surface_deg{"control_surface_deg"}, actuator_observation{"actuator_observation"};
  // A state of the record.
  Key physics_altitude_m{"physics_altitude_m"}, heading_deg{"heading_deg"}, fixed_wing_blend{"fixed_wing_blend"};
  Key battery_pct{"battery_pct"}, distance_done_m{"distance_done_m"};
  Key engine{"engine"}, native{"native"}, kinematic{"kinematic"};
  Key height_error_m{"height_error_m"}, planned_altitude_m{"planned_altitude_m"}, rotor_visual_radps{"rotor_visual_radps"};
  Key motor_state{"motor_state"}, rotor_source{"rotor_source"}, ground_visual_indication{"ground-visual-indication"};
};

[[nodiscard]] const Names& Name() {
  static const Names names;
  return names;
}

// ------------------------------------------------------------------------------------------------ the plan, as goals

[[nodiscard]] StoredLegs LegsIn(py::handle plan) {
  return StoredLegs(python::LegsOf(python::Truthy(plan) ? plan : py::handle()));
}

[[nodiscard]] std::optional<AirBlock> BlockOf(const StoredLegs& legs) {
  return AirBlock::Of(legs.Count(), [&](std::size_t leg) {
    const py::object kind = FieldIf(legs.Record(leg), Name().kind);
    return kind && (python::Says(kind, "air") || python::Says(kind, "vertical"));
  });
}

[[nodiscard]] AirRoute RouteOver(const StoredLegs& legs, const AirBlock& block) {
  AirRoute route(block, python::PointOf(python::ItemOf(Field(legs.Record(block.first_leg), Name().path), 0)));
  for (std::size_t i = block.first_leg; i <= block.last_leg; ++i) {
    const py::handle leg = legs.Record(i);
    const double speed_mps = RealOr(leg, Name().speed_mps, 10.0);
    const auto stage = python::StageOf(leg);
    const auto points = python::PointsOf(leg);
    const bool vertical = points.size() > 1 && python::Says(Field(leg, Name().kind), "vertical");
    route.AddLeg(i, points, speed_mps, stage, vertical);
  }
  return route;
}

[[nodiscard]] AirRoute RouteOf(const StoredLegs& legs) {
  AirRoute route = RouteOver(legs, simulation::RequireBlock(BlockOf(legs)));
  simulation::RequireGoals(route);
  return route;
}

[[nodiscard]] std::vector<double> DrivenHeadings(py::handle leg) {
  const py::object headings = FilledIf(FilledIf(leg, Name().ground_motion), Name().headings_deg);
  return headings ? python::Reals(headings) : std::vector<double>();
}

// The way the last of the first `count` legs points that points anywhere.
[[nodiscard]] double DepartureHeading(const StoredLegs& legs, std::size_t count) {
  for (std::size_t i = count; i-- > 0;) {
    const simulation::LegWay way(python::PointsOf(legs.Record(i)));
    if (const auto heading = simulation::HeadingAtEnd(way, DrivenHeadings(legs.Record(i)))) return *heading;
  }
  return 0.0;
}

[[nodiscard]] std::optional<double> ArrivalHeading(const StoredLegs& legs, const AirBlock& block) {
  for (std::size_t i = block.last_leg + 1; i < legs.Count(); ++i) {
    const py::handle leg = legs.Record(i);
    if (const py::object stage = FieldIf(leg, Name().stage); !stage || !python::Says(stage, "gate_in")) continue;
    return simulation::HeadingAtStart(simulation::LegWay(python::PointsOf(leg)), DrivenHeadings(leg));
  }
  return std::nullopt;
}

[[nodiscard]] py::object AirBlockIn(py::handle plan) {
  const auto block = BlockOf(LegsIn(plan));
  return block ? py::object(py::make_tuple(block->first_leg, block->last_leg)) : py::none();
}

// ([the goals, each with where in the plan it is], the pad they are measured from), or ([], None) when nothing is flown.
[[nodiscard]] py::tuple WaypointsOf(py::handle plan) {
  const StoredLegs legs = LegsIn(plan);
  const auto block = BlockOf(legs);
  if (!block) return py::make_tuple(py::list(), py::none());
  const AirRoute route = RouteOver(legs, *block);
  py::list goals;
  for (const RouteGoal& goal : route.Goals()) {
    const py::handle leg = legs.Record(goal.leg);
    py::dict row;
    Put(row, Name().speed_mps, goal.speed_mps);
    Put(row, Name().leg, py::int_(goal.leg));
    Put(row, Name().stage, Field(leg, Name().stage));
    Put(row, Name().leg_kind, Field(leg, Name().kind));
    Put(row, Name().north_m, goal.place.north_m);
    Put(row, Name().east_m, goal.place.east_m);
    Put(row, Name().down_m, goal.place.down_m);
    Put(row, Name().f, goal.share);
    Put(row, Name().from_f, goal.share_before);
    Put(row, Name().fixed_wing, py::bool_(goal.fixed_wing));
    Put(row, Name().capture_m, goal.capture_m);
    goals.append(row);
  }
  py::dict pad;
  pad["latitude"] = route.Pad().latitude_deg;
  pad["longitude"] = route.Pad().longitude_deg;
  pad["altitude_m"] = route.Pad().altitude_m;
  pad["datum"] = python::DatumOf(legs.Record(block->first_leg), 0);
  pad["cos_lat"] = route.CosLatitude();
  return py::make_tuple(goals, pad);
}

[[nodiscard]] PadOffset OffsetOf(py::handle row) {
  const double north_m = Real(Field(row, Name().north_m));
  const double east_m = Real(Field(row, Name().east_m));
  return {.north_m = north_m, .east_m = east_m, .down_m = Real(Field(row, Name().down_m))};
}

[[nodiscard]] std::optional<FlightWeather> WeatherFrom(py::handle sample) {
  return sample.is_none() ? std::nullopt : std::optional(FlightWeather::FromRecord(python::ToJson(sample)));
}

[[nodiscard]] std::string RenderInput(py::handle points, double step_s, double emit_s, double timeout_s, double initial_yaw_deg,
                                      std::optional<double> landing_yaw_deg, py::handle flight_weather) {
  std::vector<RouteGoal> goals;
  const python::Items rows(points);
  for (std::size_t i = 0; i < rows.Size(); ++i) {
    goals.push_back({.place = OffsetOf(rows[i]),
                     .speed_mps = Real(Field(rows[i], Name().speed_mps)),
                     .fixed_wing = std::trunc(Real(Field(rows[i], Name().fixed_wing))) != 0,
                     .capture_m = Real(Field(rows[i], Name().capture_m))});
  }
  return simulation::RequestText({.step_s = step_s,
                                  .emit_s = emit_s,
                                  .timeout_s = timeout_s,
                                  .initial_yaw_deg = initial_yaw_deg,
                                  .landing_yaw_deg = landing_yaw_deg,
                                  .weather = WeatherFrom(flight_weather)},
                                 goals);
}

// ------------------------------------------------------------------------------------------------ the answer

[[nodiscard]] FlownRoute AnswerIn(py::handle text) {
  if (!python::Truthy(text)) return {};
  const std::string_view words = python::Text(text);
  const py::gil_scoped_release unlocked;
  return simulation::ReadAnswer(words, &aerodt::communication::external::CheckActuatorObservation);
}

[[nodiscard]] py::object SurfacesOf(const FlownState& state) {
  return state.control_surface_deg ? py::object(py::tuple(py::cast(*state.control_surface_deg))) : py::none();
}

[[nodiscard]] py::object ActuatorsOf(const FlownState& state) {
  return state.actuators ? python::FromJson(*state.actuators) : py::none();
}

// (states, how it ended or None, what went wrong or None)
[[nodiscard]] py::tuple ParseOutput(py::handle text) {
  const FlownRoute flown = AnswerIn(text);
  py::list states;
  for (const FlownState& state : flown.states) {
    py::dict row;
    Put(row, Name().t, state.time_s);
    Put(row, Name().north_m, state.place.north_m);
    Put(row, Name().east_m, state.place.east_m);
    Put(row, Name().down_m, state.place.down_m);
    Put(row, Name().yaw_deg, state.yaw_deg);
    Put(row, Name().pitch_deg, state.pitch_deg);
    Put(row, Name().roll_deg, state.roll_deg);
    Put(row, Name().tilt_deg, state.tilt_deg);
    Put(row, Name().blend, state.wing_share);
    Put(row, Name().speed_mps, state.speed_mps);
    Put(row, Name().grounded, py::bool_(state.grounded));
    Put(row, Name().waypoint, py::int_(state.goal));
    Put(row, Name().rotor_radps, py::cast(state.rotor_radps));
    Put(row, Name().control_surface_deg, SurfacesOf(state));
    if (state.actuators) Put(row, Name().actuator_observation, ActuatorsOf(state));
    states.append(row);
  }
  py::object ending = py::none();
  if (flown.ending) {
    ending = py::dict();
    ending["reached"] = flown.ending->reached;
    ending["total"] = flown.ending->total;
    ending["elapsed_s"] = flown.ending->elapsed_s;
  }
  return py::make_tuple(states, ending, flown.problem);
}

// (the goal whose stretch a state is on, one of the very `points`, and how far along it the state is)
[[nodiscard]] py::tuple SegmentOf(const py::list& points, std::size_t index, py::handle flown) {
  std::vector<RouteGoal> goals;
  for (const py::handle point : points) goals.push_back({.place = OffsetOf(point)});
  const auto [goal, share] = simulation::StretchOf(goals, index, OffsetOf(flown));
  return py::make_tuple(points[goal], share);
}

// ------------------------------------------------------------------------------------------------ the plan, timed again

// Written into `plan` itself. The flown legs by their number, with the seconds that the physics spent on each.
void TimeAgain(py::handle plan, const std::map<std::size_t, double>& flown_durations_s, py::handle charge_target_pct) {
  const py::object legs = python::LegsOf(plan);
  const python::Items records(legs);
  const py::object aircraft = FilledIf(plan, Name().aircraft);
  const py::object powers = FilledIf(aircraft, Name().power_kw);
  simulation::BatteryBudget battery{.capacity_kwh = RealOr(aircraft, Name().battery_capacity_kwh, 0.0),
                                    .charge_power_kw = RealOr(aircraft, Name().charge_power_kw, 0.0),
                                    .start_pct = RealOr(FilledIf(plan, Name().totals), Name().battery_start_pct, 100.0)};
  if (!charge_target_pct.is_none()) {
    battery.target_pct = python::LooseReal(charge_target_pct);
  } else if (const py::object asked = FilledIf(FilledIf(plan, Name().request), Name().charge_target_pct)) {
    battery.target_pct = python::LooseReal(asked);
  } else if (records.Size() > 0) {
    battery.target_pct = RealOr(records[records.Size() - 1], Name().battery_end_pct, 100.0);
  }

  std::vector<simulation::LegBudget> budgets;
  for (std::size_t i = 0; i < records.Size(); ++i) {
    const py::object stage = Field(records[i], Name().stage);
    simulation::LegBudget& budget = budgets.emplace_back();
    if (python::Says(stage, "charge")) {
      budget.charge = true;
      budget.passenger_hold_s = RealOr(records[i], Name().passenger_hold_s, 0.0);
      continue;
    }
    if (powers) budget.power_kw = python::LooseReal(powers.attr("get")(stage, 0.0));
    const auto flown = flown_durations_s.find(i);
    budget.duration_s =
        flown != flown_durations_s.end() ? RoundToDigits(flown->second, 1) : Real(Field(records[i], Name().duration_s));
  }
  const simulation::PlanClock clock = simulation::TimeLegs(budgets, battery);

  for (std::size_t i = 0; i < records.Size(); ++i) {
    const py::handle leg = records[i];
    const simulation::LegClock& timed = clock.legs[i];
    if (budgets[i].charge || flown_durations_s.contains(i)) Put(leg, Name().duration_s, timed.duration_s);
    if (budgets[i].charge) Put(leg, Name().charge_kwh, -timed.energy_kwh);
    Put(leg, Name().start_s, timed.start_s);
    Put(leg, Name().end_s, timed.end_s);
    Put(leg, Name().energy_kwh, timed.energy_kwh);
    Put(leg, Name().battery_start_pct, timed.battery_start_pct);
    Put(leg, Name().battery_end_pct, timed.battery_end_pct);
  }
  const double planned_s = python::DurationOf(plan);
  const py::object totals = plan.attr("setdefault")("totals", py::dict());
  Put(totals, Name().duration_s, clock.duration_s);
  Put(totals, Name().flight_duration_s, clock.flight_duration_s);
  Put(totals, Name().energy_kwh, clock.energy_kwh);
  Put(totals, Name().battery_landing_pct, clock.legs.empty() ? py::none() : py::cast(clock.legs.back().battery_start_pct));
  Put(totals, Name().battery_end_pct, clock.legs.empty() ? py::none() : py::cast(clock.legs.back().battery_end_pct));
  py::dict timing;
  timing["source"] = simulation::kFlownEngine;
  timing["planned_duration_s"] = RoundToDigits(planned_s, 1);
  plan["timing"] = timing;
}

[[nodiscard]] py::object Copied(py::handle plan) { return py::module_::import("copy").attr("deepcopy")(plan); }

void AlignTaxiIn(py::handle leg, double landed_heading_deg) {
  if (!python::Says(Field(leg, Name().stage), "gate_in")) return;
  const auto driven = python::TaxiOf(leg);
  if (!driven) return;
  if (driven->times_s.empty()) throw py::index_error("list index out of range");
  aerodt::models::GroundMotionProfile motion = *driven;
  const double duration_s = simulation::AlignTaxiIn(motion, Real(Field(leg, Name().duration_s)), landed_heading_deg);
  if (!motion.headings_deg.empty()) {
    py::dict alignment;
    alignment["from_deg"] = motion.heading_alignment->from_deg;
    alignment["duration_s"] = motion.heading_alignment->duration_s;
    const py::object profile = Field(leg, Name().ground_motion);
    Put(profile, Name().heading_alignment, alignment);
    Put(profile, Name().times_s, py::cast(motion.times_s));
  }
  Put(leg, Name().duration_s, duration_s);
  Put(leg, Name().shutdown_hold_s, simulation::kShutdownS);
}

// ------------------------------------------------------------------------------------------------ the record

void PutMotors(py::handle row, const simulation::GroundMotors& motors) {
  Put(row, Name().rotor_visual_radps, motors.rotor_radps);
  Put(row, Name().motor_state, py::cast(simulation::NameOf(motors.state)));
  Put(row, Name().rotor_source, Name().ground_visual_indication.ptr());
}

[[nodiscard]] py::dict GroundRow(const RecordedState& recorded, const StoredLegs& legs) {
  py::dict row = python::RowOf(recorded.state, legs);
  Put(row, Name().engine, Name().kinematic.ptr());
  if (recorded.motors) PutMotors(row, *recorded.motors);
  return row;
}

[[nodiscard]] py::dict FlownRow(const RecordedState& recorded, const FlownState& said, const StoredLegs& legs) {
  const simulation::FlightState& state = recorded.state;
  const RecordedState::Flown& flown = *recorded.flown;
  py::dict row = python::PlaceRow(state, legs, recorded.stage_leg);
  Put(row, Name().physics_altitude_m, flown.physics_altitude_m);
  Put(row, Name().heading_deg, state.heading_deg);
  Put(row, Name().pitch_deg, state.pitch_deg);
  Put(row, Name().roll_deg, flown.roll_deg);
  Put(row, Name().tilt_deg, state.tilt_deg);
  Put(row, Name().fixed_wing_blend, flown.wing_share);
  if (flown.rotor_radps) Put(row, Name().rotor_radps, *flown.rotor_radps);
  Put(row, Name().control_surface_deg, SurfacesOf(said));
  Put(row, Name().actuator_observation, ActuatorsOf(said));
  Put(row, Name().speed_mps, state.speed_mps);
  Put(row, Name().grounded, py::bool_(flown.grounded));
  Put(row, Name().battery_pct, state.battery_pct);
  Put(row, Name().distance_done_m, state.distance_done_m);
  Put(row, Name().engine, Name().native.ptr());
  Put(row, Name().height_error_m, flown.height_error_m);
  Put(row, Name().planned_altitude_m, flown.planned_altitude_m);
  return row;
}

// `rows` stand on the ground after the flight; each one gets what its motors look like.
void GroundMotorLifecycle(py::handle rows, py::handle plan, py::handle touchdown) {
  const StoredLegs legs(python::LegsOf(plan));
  const double idle_radps = std::max(0.0, RealOr(touchdown, Name().rotor_radps, 0.0));
  for (const py::handle row : rows) {
    const py::handle leg = legs.Record(py::cast<std::size_t>(Field(row, Name().leg)));
    const double remaining_s = Real(Field(leg, Name().end_s)) - Real(Field(row, Name().t));
    const bool taxiing_in = python::Says(Field(row, Name().stage), "gate_in");
    PutMotors(row, simulation::MotorsOnGround(taxiing_in, idle_radps, remaining_s));
  }
}

class SingleFlight final : public python::HoldsPython {
 public:
  // Refuses a rate and a plan that cannot be flown.
  SingleFlight(const py::object& plan, py::handle rate_hz)
      : plan_(plan), rate_hz_(python::RateFrom(rate_hz)), route_(RouteOf(LegsIn(plan))) {}

  // (what the program reads, how many seconds it may fly)
  [[nodiscard]] std::pair<std::string, double> Request(double step_s, py::handle weather) {
    const StoredLegs legs = LegsIn(plan_);
    const auto [first, last] = route_.Block();
    const double end_s = Real(Field(legs.Record(last), Name().end_s));
    start_s_ = Real(Field(legs.Record(first), Name().start_s));
    planned_s_ = end_s - start_s_;
    const simulation::FlightRequest request{.step_s = step_s,
                                            .emit_s = 1.0 / rate_hz_,
                                            .timeout_s = simulation::TimeoutFor(route_.Goals(), planned_s_),
                                            .initial_yaw_deg = DepartureHeading(legs, first),
                                            .landing_yaw_deg = ArrivalHeading(legs, route_.Block()),
                                            .weather = WeatherFrom(weather)};
    return {simulation::RequestText(request, route_.Goals()), request.timeout_s};
  }

  // Reads the answer. The first measurement in it, which says what aircraft flew, or None.
  [[nodiscard]] py::object Read(py::handle text, bool weather_asked) {
    flown_ = AnswerIn(text);
    simulation::RequireFlight(flown_, weather_asked);
    for (const FlownState& state : flown_.states) {
      if (state.actuators) return ActuatorsOf(state);
    }
    return py::none();
  }

  [[nodiscard]] std::optional<double> DepartureDensity() const { return flown_.departure_density_kgpm3; }

  // {schema_version, states, summary, plan}: the plan timed again to the flight, because it is the one the states belong to.
  [[nodiscard]] py::dict Record(py::handle engine, py::handle physics_step_s) {
    simulation::FlownAir air = [&] {
      const py::gil_scoped_release unlocked;
      return simulation::PlaceOnPlan(route_, flown_, start_s_, rate_hz_);
    }();
    const double flown_s = air.duration_s;
    const std::size_t first_leg = route_.Block().first_leg;

    const py::object plan = Copied(plan_);
    const py::object stored = python::LegsOf(plan);
    for (const py::handle leg : stored) AlignTaxiIn(leg, air.states.back().state.heading_deg);
    std::map<std::size_t, double> flown_durations_s;
    for (std::size_t i = 0; i < air.leg_durations_s.size(); ++i) flown_durations_s[first_leg + i] = air.leg_durations_s[i];
    TimeAgain(plan, flown_durations_s, py::none());

    StoredLegs legs(stored);
    const std::vector<RecordedState> states = python::OnItsWay([&] {
      return simulation::JoinGround(legs, python::DurationOf(plan), route_.Block(), std::move(air), rate_hz_);
    });
    const simulation::FlownSummary summary = simulation::SummaryOf(states);
    // The plan a run is stored with says how long that run was, so a display that reads how much is left from the plan agrees
    // with the states.
    Put(Field(plan, Name().totals), Name().duration_s, summary.whole.duration_s);

    py::list rows(states.size());
    std::vector<std::size_t> stage_legs;
    stage_legs.reserve(states.size());
    for (const RecordedState& recorded : states) {
      rows[stage_legs.size()] =
          recorded.flown ? FlownRow(recorded, flown_.states[recorded.flown->source], legs) : GroundRow(recorded, legs);
      stage_legs.push_back(recorded.stage_leg);
    }
    py::dict figures;
    figures["engine"] = engine;
    figures["ground_engine"] = simulation::kPlanWalkEngine;
    figures["rate_hz"] = rate_hz_;
    figures["physics_step_s"] = physics_step_s;
    figures["physics_elapsed_s"] = RoundToDigits(flown_.ending->elapsed_s, 2);
    figures["waypoints"] = flown_.ending->total;
    figures["states"] = summary.whole.states;
    figures["duration_s"] = summary.whole.duration_s;
    figures["flight_duration_s"] = RoundToDigits(flown_s, 1);
    figures["planned_flight_duration_s"] = RoundToDigits(planned_s_, 1);
    figures["native_states"] = summary.flown_states;
    figures["kinematic_states"] = summary.whole.states - summary.flown_states;
    figures["battery_start_pct"] = summary.whole.battery_start_pct;
    figures["battery_end_pct"] = summary.whole.battery_end_pct;
    figures["battery_min_pct"] = summary.whole.battery_min_pct;
    figures["max_altitude_m"] = summary.whole.max_altitude_m;
    figures["max_physics_altitude_m"] = summary.max_physics_altitude_m;
    figures["max_speed_mps"] = summary.whole.max_speed_mps;
    figures["max_tilt_deg"] = summary.max_tilt_deg;
    figures["max_rotor_radps"] = summary.max_rotor_radps;
    figures["max_bank_deg"] = summary.max_bank_deg;
    figures["distance_m"] = summary.whole.distance_m;
    figures["stage_states"] = python::StageCounts(legs, stage_legs);

    py::dict record;
    record["schema_version"] = simulation::kFlightRecordVersion;
    record["states"] = rows;
    record["summary"] = figures;
    record["plan"] = plan;
    return record;
  }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(plan_.ptr());
    return 0;
  }
  void ReleasePython() override { plan_ = {}; }

 private:
  py::object plan_;
  double rate_hz_;
  AirRoute route_;
  double start_s_{};    // of the first leg that is flown
  double planned_s_{};  // how long the plan flies
  FlownRoute flown_;
};

}  // namespace

AERODT_PYTHON_BINDING(native_flight_engine) {
  module.attr("ENGINE") = simulation::kFlownEngine;
  module.attr("DEFAULT_STEP_S") = simulation::kPhysicsStepS;
  module.attr("TIMEOUT_MARGIN") = simulation::kTimeoutMargin;
  module.attr("MINIMUM_TIMEOUT_S") = simulation::kShortestTimeoutS;
  module.attr("METRES_PER_DEGREE") = aerodt::foundation::geodesy::kMetresPerDegree;

  module.def("air_block", &AirBlockIn, py::arg("plan"),
             "The first and the last leg that are flown; None for a plan that stays on the ground.");
  module.def("waypoints_of", &WaypointsOf, py::arg("plan"));
  module.def(
      "departure_heading", [](py::handle ground_legs) {
        const StoredLegs legs(ground_legs);
        return DepartureHeading(legs, legs.Count());
      },
      py::arg("ground_legs"));
  module.def(
      "arrival_heading_of", [](py::handle plan) {
        const StoredLegs legs = LegsIn(plan);
        const auto block = BlockOf(legs);
        return block ? ArrivalHeading(legs, *block) : std::nullopt;
      },
      py::arg("plan"));
  module.def("render_input", &RenderInput, py::arg("points"), py::kw_only(), py::arg("step_s") = simulation::kPhysicsStepS,
             py::arg("emit_s") = 1.0 / simulation::kDefaultRateHz, py::arg("timeout_s") = simulation::kShortestTimeoutS,
             py::arg("initial_yaw_deg") = 0.0, py::arg("landing_yaw_deg") = py::none(), py::arg("flight_weather") = py::none(),
             "The runner's stdin: its settings, then the waypoints, then `run`.");
  module.def("parse_output", &ParseOutput, py::arg("text"));
  module.def("_segment", &SegmentOf, py::arg("points"), py::arg("index"), py::arg("flown"));
  module.def(
      "retime", [](py::handle plan, const std::map<std::size_t, double>& flown_durations, py::handle charge_target_pct) {
        py::object timed = Copied(plan);
        TimeAgain(timed, flown_durations, charge_target_pct);
        return timed;
      },
      py::arg("plan"), py::arg("flown_durations"), py::arg("charge_target_pct") = py::none(),
      "The plan as the flight went: the airborne legs take the time the physics took, and time, energy and battery run on.");
  module.def("_ground_motor_lifecycle", &GroundMotorLifecycle, py::arg("states"), py::arg("plan"), py::arg("touchdown"));

  py::class_<SingleFlight>(module, "SingleFlight", python::CollectsCycles<SingleFlight>())
      .def(py::init<const py::object&, py::handle>(), py::arg("plan"), py::arg("rate_hz"))
      .def("request", &SingleFlight::Request, py::arg("step_s"), py::arg("flight_weather"))
      .def("read", &SingleFlight::Read, py::arg("text"), py::arg("weather_asked"))
      .def_property_readonly("departure_density_kgpm3", &SingleFlight::DepartureDensity)
      .def("record", &SingleFlight::Record, py::arg("engine"), py::arg("physics_step_s"));
}

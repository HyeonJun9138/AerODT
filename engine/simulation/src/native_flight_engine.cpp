#include "aerodt/engine/simulation/native_flight_engine.hpp"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <map>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::geodesy::Geodetic;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::CompensatedSum;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using models::FlightStage;

namespace {

double Share(double value) { return MinOf(1.0, MaxOf(0.0, value)); }

std::span<const double> DrivenHeadings(const WalkedLeg& leg) {
  return leg.taxi ? std::span<const double>(leg.taxi->headings_deg) : std::span<const double>();
}

}  // namespace

// ------------------------------------------------------------------------------------------------ the route

std::optional<AirBlock> AirBlock::Of(std::size_t legs, const std::function<bool(std::size_t leg)>& off_the_ground) {
  std::optional<AirBlock> block;
  for (std::size_t leg = 0; leg < legs; ++leg) {
    if (!off_the_ground(leg)) continue;
    if (!block) block = AirBlock{.first_leg = leg};
    block->last_leg = leg;
  }
  return block;
}

AirBlock RequireBlock(const std::optional<AirBlock>& block) {
  if (!block) throw std::invalid_argument("plan: no airborne legs to fly");
  return *block;
}

AirRoute::AirRoute(const AirBlock& block, const Geodetic& pad)
    : block_(block), pad_(pad), cos_latitude_(std::cos(Radians(pad.latitude_deg))) {
  if (cos_latitude_ == 0) cos_latitude_ = 1e-9;
}

void AirRoute::AddLeg(std::size_t leg, std::span<const Geodetic> points, double speed_mps, FlightStage stage, bool vertical) {
  // The pilot anticipates the descent from these goals and completes the reverse transition at the height it enters it. No
  // descending leg is flown on the wing.
  const bool winged = stage == FlightStage::kClimb || stage == FlightStage::kCruise;
  const double stretches = points.size() > 2 ? static_cast<double>(points.size() - 1) : 1.0;
  for (std::size_t i = 1; i < points.size(); ++i) {
    const Geodetic& point = points[i];
    goals_.push_back({.place = {.north_m = (point.latitude_deg - pad_.latitude_deg) * kMetresPerDegree,
                                .east_m = (point.longitude_deg - pad_.longitude_deg) * kMetresPerDegree * cos_latitude_,
                                .down_m = -(point.altitude_m - pad_.altitude_m)},
                      .speed_mps = speed_mps,
                      .fixed_wing = winged,
                      .capture_m = models::WaypointCapture(vertical, point.altitude_m - points[i - 1].altitude_m),
                      .leg = leg,
                      .share_before = static_cast<double>(i - 1) / stretches,
                      .share = static_cast<double>(i) / stretches});
  }
}

Geodetic AirRoute::PlaceOf(const PadOffset& offset) const {
  return {.latitude_deg = pad_.latitude_deg + offset.north_m / kMetresPerDegree,
          .longitude_deg = pad_.longitude_deg + offset.east_m / (kMetresPerDegree * cos_latitude_),
          .altitude_m = pad_.altitude_m - offset.down_m};
}

void RequireGoals(const AirRoute& route) {
  if (route.Goals().empty()) throw std::invalid_argument("plan: the airborne legs have no waypoints");
}

AirRoute RouteOf(const models::FlightPlan& plan) {
  const auto kind_of = [&](std::size_t leg) { return models::PlanStageOf(plan.legs[leg].stage).kind; };
  const auto points_of = [&](std::size_t leg) {
    std::vector<Geodetic> points;
    points.reserve(plan.legs[leg].path.size());
    for (const models::PlanPoint& point : plan.legs[leg].path) {
      points.push_back({point.latitude_deg, point.longitude_deg, point.altitude_m});
    }
    return points;
  };
  const AirBlock block =
      RequireBlock(AirBlock::Of(plan.legs.size(), [&](std::size_t leg) { return kind_of(leg) != models::LegKind::kGround; }));
  AirRoute route(block, points_of(block.first_leg).at(0));
  for (std::size_t leg = block.first_leg; leg <= block.last_leg; ++leg) {
    const models::FlightLeg& flown = plan.legs[leg];
    route.AddLeg(leg, points_of(leg), flown.speed_mps, flown.stage, kind_of(leg) == models::LegKind::kVertical);
  }
  RequireGoals(route);
  return route;
}

std::optional<double> HeadingAtEnd(const LegWay& way, std::span<const double> driven_headings_deg) {
  if (!driven_headings_deg.empty() && std::isfinite(driven_headings_deg.back())) {
    return FloorModulo(driven_headings_deg.back(), 360.0);
  }
  const auto end = way.At(1.0);
  return end ? end->heading_deg : std::nullopt;
}

std::optional<double> HeadingAtStart(const LegWay& way, std::span<const double> driven_headings_deg) {
  if (!driven_headings_deg.empty() && std::isfinite(driven_headings_deg.front())) {
    return FloorModulo(driven_headings_deg.front(), 360.0);
  }
  return way.FirstHeading();
}

double TimeoutFor(std::span<const RouteGoal> goals, double planned_s) {
  double guided_s = 0.0;
  PadOffset from;
  for (const RouteGoal& goal : goals) {
    const double along_m = Hypot(goal.place.north_m - from.north_m, goal.place.east_m - from.east_m);
    const double up_m = std::fabs(goal.place.down_m - from.down_m);
    guided_s += MaxOf(along_m / MaxOf(1.0, MinOf(8.0, goal.speed_mps)), up_m / 1.2) + 30.0;
    from = goal.place;
  }
  return MaxOf(MaxOf(kShortestTimeoutS, planned_s * kTimeoutMargin), guided_s * kTimeoutMargin);
}

FlightRequest FlightRequest::For(const models::FlightPlan& plan, const AirRoute& route, double rate_hz) {
  RequireRate(rate_hz);
  const auto [first, last] = route.Block();
  PlannedLegs legs(plan);
  FlightRequest request;
  request.emit_s = 1.0 / rate_hz;
  request.timeout_s = TimeoutFor(route.Goals(), plan.legs[last].end_s - plan.legs[first].start_s);
  for (std::size_t i = first; i-- > 0;) {
    if (const auto heading = HeadingAtEnd(legs.At(i).way, DrivenHeadings(legs.At(i)))) {
      request.initial_yaw_deg = *heading;
      break;
    }
  }
  for (std::size_t i = last + 1; i < plan.legs.size(); ++i) {
    if (plan.legs[i].stage != FlightStage::kGateIn) continue;
    request.landing_yaw_deg = HeadingAtStart(legs.At(i).way, DrivenHeadings(legs.At(i)));
    break;
  }
  return request;
}

// ------------------------------------------------------------------------------------------------ flown states, on the plan

namespace {

// How far a place is from one point of the route to the next, 0 to 1. Along the ground where there is ground to cover, and up
// the climb where there is not: a vertical leg covers no distance, and along a level line it would never leave its start.
double ShareOfStretch(const PadOffset& from, const PadOffset& to, const PadOffset& place) {
  const double north = to.north_m - from.north_m;
  const double east = to.east_m - from.east_m;
  const double flat = north * north + east * east;
  if (flat > 1.0) return Share(((place.north_m - from.north_m) * north + (place.east_m - from.east_m) * east) / flat);
  const double drop = to.down_m - from.down_m;
  return Share(std::fabs(drop) > 0.5 ? (place.down_m - from.down_m) / drop : 1.0);
}

PadOffset PointBefore(std::span<const RouteGoal> goals, std::size_t goal) {
  return goal > 0 ? goals[goal - 1].place : PadOffset{};
}

// Which of the states are kept. The program already reports at this rate; this holds when it was run with other settings.
std::vector<std::size_t> AtRate(const std::vector<FlownState>& states, double rate_hz) {
  const double step = 1.0 / rate_hz;
  std::vector<std::size_t> kept;
  double due = -1.0;
  for (std::size_t i = 0; i < states.size(); ++i) {
    if (!(states[i].time_s >= due)) continue;
    kept.push_back(i);
    due = states[i].time_s + step - 1e-9;
  }
  if (kept.empty()) throw std::out_of_range("list index out of range");  // not one of them has a time
  if (kept.back() != states.size() - 1) kept.push_back(states.size() - 1);
  return kept;
}

RecordedState Placed(const AirRoute& route, const FlownState& flown, std::size_t source, double start_s,
                     std::size_t earliest_leg) {
  const std::vector<RouteGoal>& goals = route.Goals();
  if (goals.empty()) throw std::out_of_range("list index out of range");
  const auto aimed_at =
      static_cast<std::size_t>(std::clamp<std::int64_t>(flown.goal, 0, static_cast<std::int64_t>(goals.size()) - 1));
  RouteStretch on = StretchOf(goals, aimed_at, flown.place);
  if (goals[on.goal].leg < earliest_leg) {
    // A hover that turns into its heading may drift back over the pad. Once the next leg has begun, a state does not go by the
    // takeoff again.
    on = {aimed_at, ShareOfStretch(PointBefore(goals, aimed_at), goals[aimed_at].place, flown.place)};
  }
  const RouteGoal& goal = goals[on.goal];
  const Geodetic place = route.PlaceOf(flown.place);
  RecordedState recorded{
      .state = {.time_s = RoundToDigits(start_s + flown.time_s, 3),
                .leg = goal.leg,
                // Each goal knows where its own leg was when the one before it was left behind, so a stretch that spans two
                // legs still meets at the point they share.
                .share = RoundToDigits(goal.share_before + (goal.share - goal.share_before) * on.share, 6),
                .mode = ModeOfTilt(flown.tilt_deg),
                .latitude_deg = RoundToDigits(place.latitude_deg, 7),
                .longitude_deg = RoundToDigits(place.longitude_deg, 7),
                .altitude_m = RoundToDigits(place.altitude_m, 2),
                .heading_deg = RoundToDigits(FloorModulo(flown.yaw_deg, 360.0), 2),
                .pitch_deg = RoundToDigits(flown.pitch_deg, 2),
                .tilt_deg = RoundToDigits(flown.tilt_deg, 2),
                .speed_mps = RoundToDigits(flown.speed_mps, 2)},
      .stage_leg = goal.leg,
      .flown = RecordedState::Flown{.source = source,
                                    .physics_altitude_m = RoundToDigits(place.altitude_m, 2),
                                    .roll_deg = RoundToDigits(flown.roll_deg, 2),
                                    .wing_share = RoundToDigits(flown.wing_share, 4),
                                    .grounded = flown.grounded}};
  if (flown.rotor_radps) recorded.flown->rotor_radps = RoundToDigits(*flown.rotor_radps, 2);
  return recorded;
}

}  // namespace

RouteStretch StretchOf(std::span<const RouteGoal> goals, std::size_t goal, const PadOffset& place) {
  if (goal >= goals.size()) throw std::out_of_range("list index out of range");
  const double share = ShareOfStretch(PointBefore(goals, goal), goals[goal].place, place);
  if (share > 0.0 || goal == 0) return {goal, share};
  return {goal - 1, ShareOfStretch(PointBefore(goals, goal - 1), goals[goal - 1].place, place)};
}

FlownAir PlaceOnPlan(const AirRoute& route, const FlownRoute& flown, double start_s, double rate_hz) {
  const FlownRoute::Ending& ending = flown.ending.value();
  if (ending.reached < ending.total) {
    throw std::invalid_argument("engine: the flight reached only " + std::to_string(ending.reached) + " of " +
                                std::to_string(ending.total) + " waypoints");
  }
  const auto [first, last] = route.Block();
  FlownAir air;
  std::size_t leg = first;
  for (const std::size_t source : AtRate(flown.states, rate_hz)) {
    air.states.push_back(Placed(route, flown.states[source], source, start_s, leg));
    leg = air.states.back().state.leg;
  }
  // The program only stops once the last goal is reached, so the flight ends on the deck it was flying to, not a capture radius
  // short of it.
  RecordedState& touchdown = air.states.back();
  if (!touchdown.flown->grounded) throw std::invalid_argument("engine: final waypoint reported without touchdown");
  touchdown.state.leg = route.Goals().back().leg;
  touchdown.state.share = 1.0;
  air.duration_s = air.states.size() > 1 ? touchdown.state.time_s - air.states.front().state.time_s : ending.elapsed_s;

  // Each leg took as long as the physics spent on it.
  std::map<std::size_t, double> left_at;
  for (const RecordedState& recorded : air.states) left_at[recorded.state.leg] = recorded.state.time_s;
  double entered_s = start_s;
  for (std::size_t i = first; i <= last; ++i) {
    const auto found = left_at.find(i);
    const double left_s = found != left_at.end() ? found->second : entered_s;
    air.leg_durations_s.push_back(MaxOf(0.1, left_s - entered_s));
    entered_s = left_s;
  }
  return air;
}

// ------------------------------------------------------------------------------------------------ the plan, timed again

PlanClock TimeLegs(std::span<const LegBudget> legs, const BatteryBudget& battery) {
  PlanClock clock;
  clock.legs.reserve(legs.size());
  CompensatedSum used_kwh;
  double charge_pct = battery.start_pct;
  double elapsed_s = 0.0;
  for (const LegBudget& leg : legs) {
    LegClock timed{.duration_s = leg.duration_s,
                   .start_s = RoundToDigits(elapsed_s, 1),
                   .battery_start_pct = RoundToDigits(charge_pct, 2)};
    if (leg.charge) {
      const double needed_kwh = MaxOf(0.0, (battery.target_pct - charge_pct) / 100.0 * battery.capacity_kwh);
      const double plugged_s = battery.charge_power_kw != 0 ? needed_kwh / battery.charge_power_kw * 3600.0 : 0.0;
      timed.duration_s = MaxOf(RoundToDigits(plugged_s, 1), leg.passenger_hold_s);
      timed.energy_kwh = -RoundToDigits(needed_kwh, 2);
      charge_pct = MaxOf(charge_pct, battery.target_pct);
      elapsed_s += timed.duration_s;
    } else {
      const double spent_kwh = leg.power_kw * leg.duration_s / 3600.0;
      timed.energy_kwh = RoundToDigits(spent_kwh, 3);
      charge_pct = MaxOf(0.0, charge_pct - (battery.capacity_kwh != 0 ? spent_kwh / battery.capacity_kwh * 100.0 : 0.0));
      elapsed_s += timed.duration_s;
      clock.flight_duration_s = RoundToDigits(elapsed_s, 1);
    }
    timed.end_s = RoundToDigits(elapsed_s, 1);
    timed.battery_end_pct = RoundToDigits(charge_pct, 2);
    if (timed.energy_kwh > 0) used_kwh.Add(timed.energy_kwh);
    clock.legs.push_back(timed);
  }
  clock.duration_s = RoundToDigits(elapsed_s, 1);
  clock.energy_kwh = RoundToDigits(used_kwh.Value(), 3);
  return clock;
}

double AlignTaxiIn(models::GroundMotionProfile& motion, double leg_duration_s, double landed_heading_deg) {
  const double duration_s = motion.AlignStart(landed_heading_deg, leg_duration_s);
  return MaxOf(duration_s, motion.times_s.back() + kShutdownS);
}

// ------------------------------------------------------------------------------------------------ the whole flight

std::string_view NameOf(MotorState state) {
  switch (state) {
    case MotorState::kIdle: return "idle";
    case MotorState::kShutdown: return "shutdown";
    case MotorState::kOff: return "off";
  }
  return {};
}

GroundMotors MotorsOnGround(bool taxiing_in, double idle_radps, double leg_remaining_s) {
  const double share = taxiing_in ? MinOf(1.0, MaxOf(0.0, leg_remaining_s) / kShutdownS) : 0.0;
  return {.rotor_radps = RoundToDigits(idle_radps * share * share * (3.0 - 2.0 * share), 2),
          .state = share <= 0 ? MotorState::kOff : share < 1 ? MotorState::kShutdown : MotorState::kIdle};
}

namespace {

// The taxi and the charge, walked. The block that hands over to the physics stops short of the instant it hands over on,
// because the physics reports that instant itself.
std::vector<RecordedState> WalkGround(WalkedLegs& legs, double duration_s, double first_s, double last_s, double rate_hz,
                                      double shift_s, bool include_last) {
  std::vector<RecordedState> states;
  if (last_s <= first_s) return states;
  const double step = 1.0 / rate_hz;
  double heading = 0.0;
  const auto walk_to = [&](double time) {
    FlightState state = StateAt(legs, duration_s, time, heading);
    heading = state.heading_deg;
    state.time_s = RoundToDigits(time + shift_s, 3);
    states.push_back({.state = state, .stage_leg = state.leg});
  };
  for (double time = first_s; time < last_s - 1e-9; time += step) walk_to(time);
  if (include_last) walk_to(last_s);
  return states;
}

// The battery, the distance covered and the designed height, read off the plan that was timed again: the same accounting for a
// state of the ground and one of the air, so that a flown and a walked run of one flight can be read side by side.
void Account(RecordedState& recorded, const WalkedLeg& leg) {
  FlightState& state = recorded.state;
  const double spent = leg.taxi ? Share((state.time_s - leg.start_s) / MaxOf(.001, leg.duration_s)) : state.share;
  state.battery_pct = RoundToDigits(leg.battery_start_pct + (leg.battery_end_pct - leg.battery_start_pct) * spent, 3);
  state.distance_done_m = RoundToDigits(leg.flown_before_m + leg.distance_m * state.share, 1);
  const LegPlace designed = leg.way.At(state.share).value();  // a state is on a leg with points
  state.stretch = designed.stretch;
  state.altitude_m = RoundToDigits(designed.point.altitude_m, 2);
  if (!recorded.flown) return;
  // The actual vertical motion is kept. The display adds only the datum of its terrain or deck.
  recorded.flown->height_error_m = RoundToDigits(recorded.flown->physics_altitude_m - designed.point.altitude_m, 3);
  recorded.flown->planned_altitude_m = state.altitude_m;
  state.altitude_m = recorded.flown->physics_altitude_m;
}

}  // namespace

std::vector<RecordedState> JoinGround(WalkedLegs& legs, double duration_s, const AirBlock& block, FlownAir air,
                                      double rate_hz) {
  std::vector<RecordedState> states = WalkGround(legs, duration_s, 0.0, legs.At(block.first_leg).start_s, rate_hz, 0.0, false);
  const RecordedState touchdown = air.states.back();
  // The flown durations are rounded to a tenth, which can leave the plan's clock a few hundredths off the last state the
  // physics reported. The ground that follows starts on that state, so the time of the run never steps backwards.
  const double landed_s = legs.EndOf(block.last_leg);
  std::vector<RecordedState> after =
      WalkGround(legs, duration_s, landed_s, duration_s, rate_hz, touchdown.state.time_s - landed_s, true);
  // The last flown state owns the touchdown; its instant is not told twice.
  std::erase_if(after, [&](const RecordedState& recorded) { return !(recorded.state.time_s > touchdown.state.time_s); });
  const double idle_radps = MaxOf(0.0, touchdown.flown->rotor_radps.value_or(0.0));
  for (RecordedState& recorded : after) {
    const std::size_t leg = recorded.state.leg;
    const double remaining_s = legs.EndOf(leg) - recorded.state.time_s;
    recorded.motors = MotorsOnGround(legs.At(leg).stage == FlightStage::kGateIn, idle_radps, remaining_s);
  }

  states.reserve(states.size() + air.states.size() + after.size());
  std::ranges::move(air.states, std::back_inserter(states));
  std::ranges::move(after, std::back_inserter(states));
  for (RecordedState& recorded : states) Account(recorded, legs.At(recorded.state.leg));
  return states;
}

FlownSummary SummaryOf(std::span<const RecordedState> states) {
  FlownSummary summary;
  for (const RecordedState& recorded : states) {
    const FlightState& state = recorded.state;
    summary.max_tilt_deg = summary.whole.states == 0 ? state.tilt_deg : MaxOf(summary.max_tilt_deg, state.tilt_deg);
    summary.whole.Add(state);
    if (!recorded.flown) continue;
    const RecordedState::Flown& flown = *recorded.flown;
    const double rotor_radps = flown.rotor_radps.value_or(0.0);
    const double bank_deg = std::fabs(flown.roll_deg);
    const bool first = summary.flown_states++ == 0;
    summary.max_physics_altitude_m =
        first ? flown.physics_altitude_m : MaxOf(summary.max_physics_altitude_m, flown.physics_altitude_m);
    summary.max_rotor_radps = first ? rotor_radps : MaxOf(summary.max_rotor_radps, rotor_radps);
    summary.max_bank_deg = first ? bank_deg : MaxOf(summary.max_bank_deg, bank_deg);
  }
  if (!states.empty()) summary.whole.duration_s = RoundToDigits(states.back().state.time_s, 1);
  return summary;
}

namespace {

void AlignLeg(models::FlightLeg& leg, double landed_heading_deg) {
  if (leg.stage != FlightStage::kGateIn || !leg.taxi || !leg.taxi->motion) return;
  auto motion = std::make_shared<models::GroundMotionProfile>(*leg.taxi->motion);
  leg.duration_s = AlignTaxiIn(*motion, leg.duration_s, landed_heading_deg);
  leg.shutdown_hold_s = kShutdownS;
  leg.taxi->motion = std::move(motion);
}

void TimeAgain(models::FlightPlan& plan, const AirBlock& block, std::span<const double> flown_durations_s) {
  std::vector<LegBudget> budgets;
  for (std::size_t i = 0; i < plan.legs.size(); ++i) {
    const models::FlightLeg& leg = plan.legs[i];
    const bool flown = i >= block.first_leg && i <= block.last_leg;
    budgets.push_back({.duration_s = flown ? RoundToDigits(flown_durations_s[i - block.first_leg], 1) : leg.duration_s,
                       .power_kw = plan.aircraft.power.Of(leg.stage),
                       .charge = leg.stage == FlightStage::kCharge,
                       .passenger_hold_s = leg.charge ? leg.charge->passenger_hold_s.value_or(0.0) : 0.0});
  }
  // A plan stores the battery it starts with to two decimals, and a target or a battery of 0 counts as none.
  const double start_pct = RoundToDigits(plan.request.battery_start_pct, 2);
  const double last_pct = plan.legs.back().battery_end_pct;
  const double target_pct = plan.request.charge_target_pct;
  const PlanClock clock = TimeLegs(budgets, {.capacity_kwh = plan.aircraft.battery_capacity_kwh,
                                             .charge_power_kw = plan.aircraft.charge_power_kw,
                                             .start_pct = start_pct != 0 ? start_pct : 100.0,
                                             .target_pct = target_pct != 0 ? target_pct : last_pct != 0 ? last_pct : 100.0});
  for (std::size_t i = 0; i < plan.legs.size(); ++i) {
    models::FlightLeg& leg = plan.legs[i];
    const LegClock& timed = clock.legs[i];
    leg.duration_s = timed.duration_s;
    leg.start_s = timed.start_s;
    leg.end_s = timed.end_s;
    leg.energy_kwh = timed.energy_kwh;
    leg.battery_start_pct = timed.battery_start_pct;
    leg.battery_end_pct = timed.battery_end_pct;
    if (leg.charge) leg.charge->energy_kwh = -timed.energy_kwh;
  }
  plan.duration_s = clock.duration_s;
  plan.energy_kwh = clock.energy_kwh;
}

}  // namespace

FlownPlan RecordFlight(const models::FlightPlan& plan, const AirRoute& route, const FlownRoute& flown, double rate_hz) {
  const AirBlock& block = route.Block();
  FlownAir air = PlaceOnPlan(route, flown, plan.legs[block.first_leg].start_s, rate_hz);
  FlownPlan record{.plan = plan};
  for (models::FlightLeg& leg : record.plan.legs) AlignLeg(leg, air.states.back().state.heading_deg);
  TimeAgain(record.plan, block, air.leg_durations_s);
  PlannedLegs legs(record.plan);
  record.states = JoinGround(legs, record.plan.duration_s, block, std::move(air), rate_hz);
  record.summary = SummaryOf(record.states);
  // The plan a run is stored with says how long that run was, so a display that reads how much is left from the plan agrees
  // with the states.
  record.plan.duration_s = record.summary.whole.duration_s;
  return record;
}

}  // namespace aerodt::engine::simulation

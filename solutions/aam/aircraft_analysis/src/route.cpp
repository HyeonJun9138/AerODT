#include "aerodt/solutions/aam/aircraft_analysis/route.hpp"

#include <algorithm>
#include <cmath>
#include <ranges>
#include <span>
#include <stdexcept>
#include <string>

#include "aerodt/engine/control/electric_design.hpp"
#include "aerodt/engine/runtime/electric_lab_motion.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "route_corridor.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

using engine::contracts::FlightWeather;
using engine::control::VelocityDemand;
using engine::runtime::ElectricFlight;
using engine::runtime::ElectricFlightFailure;
using engine::runtime::ElectricFlightState;
using engine::simulation::FlightState;
using engine::simulation::LegBudget;
using engine::simulation::LegClock;
using engine::simulation::WalkedLegs;
using foundation::numeric::CompensatedSum;
using foundation::numeric::FixedText;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::RoundToDigits;
using models::electric_lab::DesignReport;
using models::electric_lab::ElectricDesign;
using models::electric_lab::PowerLimits;

namespace {

[[nodiscard]] double DensityOf(const FlightWeather& weather) {
  return Quotient(weather.pressure_hpa * 100, 287.05 * (weather.temperature_c + 273.15));
}

[[nodiscard]] std::optional<double> StallOf(const DesignReport& report) {
  return report.wingborne ? std::optional(report.wingborne->stall_mps) : std::nullopt;
}

// From the taxi out to the charge a plan has five legs, and those through the air between them.
void RequireWholePlan(const RoutePlan& plan) {
  if (plan.legs.size() < 5) throw std::invalid_argument("route: 공중 경로가 너무 짧습니다.");
}

// ------------------------------------------------------------------------------------------------ the flight

constexpr double kLongestPlanS = 2700.;
constexpr double kHardestTouchdownMps = 1.5;
constexpr int kStepsADemand = 5;

[[nodiscard]] Corridor::Motion MotionOf(const ElectricFlightState& state) {
  return {.north_m = state.north_m,
          .east_m = state.east_m,
          .altitude_m = state.altitude_m,
          .speed_mps = state.speed_mps,
          .heading_deg = state.heading_deg};
}

// ------------------------------------------------------------------------------------------------ the estimate

// What a point with the mass and the drag of the aircraft draws.
class PreviewPower {
 public:
  PreviewPower(const ElectricDesign& design, double rho_kgpm3)
      : design_(design),
        report_(ReportOf(design, rho_kgpm3)),
        drive_(PowerLimitsOf(design, rho_kgpm3)),
        rho_kgpm3_(rho_kgpm3),
        weight_n_(design.mtow_kg * models::electric_lab::kGravityMps2) {}

  [[nodiscard]] const DesignReport& Report() const { return report_; }

  // `inertia_n`: what it takes to change the speed as it did.
  [[nodiscard]] double Kilowatts(double airspeed_mps, double inertia_n, double climb_mps) const {
    return report_.wingborne ? OnTheWing(airspeed_mps, inertia_n, climb_mps) : OnTheRotors(airspeed_mps, inertia_n, climb_mps);
  }

 private:
  [[nodiscard]] double OnTheWing(double airspeed_mps, double inertia_n, double climb_mps) const {
    const double u = Limited((airspeed_mps / report_.wingborne->stall_mps - .58) / .65, 0., 1.);
    const double carry = u * u * (3. - 2. * u);  // what the wing carries of the weight
    const double lift_area = .5 * rho_kgpm3_ * design_.area_m2 * airspeed_mps * airspeed_mps;
    const double cl = carry * weight_n_ / MaxOf(.01, lift_area);
    const double drag = lift_area * (report_.coefficients.zero_lift_drag + report_.coefficients.induced_drag * cl * cl);
    const double hover = report_.hover_kw * Power(1. - carry, 1.5);
    const double work = (drag + inertia_n) * airspeed_mps;
    return hover + (MaxOf(0., work) / 710. + .0009 * weight_n_ * climb_mps);
  }

  [[nodiscard]] double OnTheRotors(double airspeed_mps, double inertia_n, double climb_mps) const {
    const double drag = .5 * rho_kgpm3_ * report_.drag_area_m2 * airspeed_mps * airspeed_mps;
    const double forward = drag + inertia_n;
    const double thrust = Hypot(weight_n_, forward);
    const double axial = MaxOf(0., (airspeed_mps * forward + weight_n_ * climb_mps) / thrust);
    const double induced =
        std::sqrt(report_.disk_loading_npm2 * thrust / (2 * rho_kgpm3_ * weight_n_) + .25 * Power(axial, 2)) - .5 * axial;
    return thrust * (induced / drive_.figure_of_merit + axial / .82) / (1000. * drive_.efficiency);
  }

  const ElectricDesign& design_;
  DesignReport report_;
  PowerLimits drive_;
  double rho_kgpm3_{};
  double weight_n_{};
};

// ------------------------------------------------------------------------------------------------ the ground

// The states from `start_s` on, short of `end_s`. Where a leg points nowhere the aircraft keeps its heading.
[[nodiscard]] std::vector<FlightState> WalkBetween(WalkedLegs& legs, double duration_s, double start_s, double end_s,
                                                   double rate_hz, double heading_deg) {
  std::vector<FlightState> states;
  for (double time = start_s; time < end_s - .00051; time += 1. / rate_hz) {
    states.push_back(StateAt(legs, duration_s, time, heading_deg));
    heading_deg = states.back().heading_deg;
  }
  return states;
}

// How long the aircraft turns on the ground.
constexpr double kPadTurnS = 6.;

// `away_s`: from the pad, in time. The heading of the state eases over to the one measured at the pad.
void TurnToPad(FlightState& state, double away_s, double pad_heading_deg) {
  const double f = Limited(away_s / kPadTurnS, 0., 1.);
  state.heading_deg = RoundToDigits(
      FloorModulo(pad_heading_deg + Turn(state.heading_deg - pad_heading_deg) * f * f * (3. - 2. * f), 360.), 3);
}

}  // namespace

RouteFlight FlyRoute(const RoutePlan& plan, const ElectricDesign& design, double rate_hz) {
  if (!(engine::simulation::kLowestRateHz <= rate_hz && rate_hz <= engine::simulation::kHighestRateHz)) {
    throw std::invalid_argument("rate_hz: 1 ~ 50");
  }
  RequireWholePlan(plan);
  const std::span flown(plan.legs.begin() + 1, plan.legs.end() - 2);
  const double planned_s = foundation::numeric::SumOf(flown, [](const RoutePlan::Leg& leg) { return leg.budget.duration_s; });
  if (planned_s > kLongestPlanS) {
    throw std::invalid_argument("range: 항속 거리와 배터리를 확인하거나 더 가까운 도착지를 선택하세요.");
  }
  const double rho = DensityOf(plan.weather);
  Corridor corridor(plan.legs, StallOf(ReportOf(design, rho)));
  ElectricFlight aircraft(design, {.heading_deg = corridor.StartCourseDeg(),
                                   .wind_ned_mps = {plan.weather.wind_north_mps, plan.weather.wind_east_mps, 0.},
                                   .rho_kgpm3 = rho,
                                   .battery_pct = plan.takeoff_battery_pct});
  ElectricFlightState state = aircraft.Observe();
  RouteFlight flight{.reached = ReachedLegs(plan.legs.size()), .planned_s = planned_s, .rho_kgpm3 = rho};
  flight.states.push_back(corridor.Sample(state, plan.takeoff_s));

  const double cutoff_s = MinOf(3300., MaxOf(planned_s * 2. + 180., planned_s + 500.));
  double next_sample_s = 1. / rate_hz;
  VelocityDemand demand;
  for (int step = 0; aircraft.Time() < cutoff_s; ++step) {
    if (step % kStepsADemand == 0) demand = corridor.Guide(MotionOf(state));
    if (plan.wind_program) {
      const auto [north, east, down] = plan.wind_program->At(aircraft.Time());
      aircraft.SetWind({north, east, down});
    } else if (plan.wind_profile != engine::runtime::GustProfile::kSteady) {
      const auto [north, east, down] = engine::runtime::WindAt(
          {plan.weather.wind_north_mps, plan.weather.wind_east_mps, 0.}, plan.wind_profile, aircraft.Time());
      aircraft.SetWind({north, east, down});
    }
    state = aircraft.Step(demand, ElectricFlight::kStepS);
    if (state.aborted || (!corridor.IsLiftOff() && state.grounded && !corridor.IsLanding())) {
      const bool empty = state.aborted == ElectricFlightFailure::kBattery;
      throw std::invalid_argument(std::string("electric_design: ") + (empty ? "비행 중 배터리 소진" : "자세 또는 고도 유지 실패") +
                                  " (" + FixedText(state.time_s, 1) + " s)");
    }
    const double time_s = RoundToDigits(plan.takeoff_s + aircraft.Time(), 3);
    flight.reached[corridor.Leg()] = LegEnd{.time_s = time_s, .battery_pct = state.battery_pct};
    const bool touchdown = corridor.IsLanding() && state.grounded;
    if (aircraft.Time() >= next_sample_s - 1e-8 || touchdown) {
      flight.states.push_back(corridor.Sample(state, time_s));
      next_sample_s += 1. / rate_hz;
    }
    if (!touchdown) continue;
    if (state.impact_mps > kHardestTouchdownMps) {
      throw std::invalid_argument("electric_design: 접지 속도가 시험 한계를 넘었습니다.");
    }
    flight.flown_s = state.time_s;
    flight.heading_deg = state.heading_deg;
    flight.impact_mps = state.impact_mps;
    flight.pad_error_m = corridor.PadErrorM(state.north_m, state.east_m);
    return flight;
  }
  throw std::invalid_argument("route: 경유점 도달 시간 초과 (" + FixedText(corridor.StationM(), 1) + "/" +
                              FixedText(corridor.LengthM(), 1) + " m)");
}

std::optional<ReachedLegs> EstimateRoute(const RoutePlan& plan, const ElectricDesign& design) {
  constexpr double kStepS = .5;
  constexpr int kSteps = 6600;
  RequireWholePlan(plan);
  const PreviewPower power(design, DensityOf(plan.weather));
  Corridor corridor(plan.legs, StallOf(power.Report()));
  Corridor::Motion motion{.heading_deg = corridor.StartCourseDeg()};
  double north_mps = 0.;
  double east_mps = 0.;
  double elapsed_s = plan.takeoff_s;
  double energy_kwh = 0.;
  ReachedLegs reached(plan.legs.size());
  for (int step = 0; step < kSteps; ++step) {
    const VelocityDemand demand = corridor.Guide(motion);
    const double speed_before = motion.speed_mps;
    const double share =
        MinOf(.65, 3.4 * kStepS / MaxOf(.001, Hypot(demand.north_mps - north_mps, demand.east_mps - east_mps)));
    north_mps += (demand.north_mps - north_mps) * share;
    east_mps += (demand.east_mps - east_mps) * share;
    motion.north_m += north_mps * kStepS;
    motion.east_m += east_mps * kStepS;
    motion.speed_mps = Hypot(north_mps, east_mps);
    motion.heading_deg += demand.yaw_rate_deg_s * kStepS;
    motion.altitude_m += demand.climb_mps * kStepS;
    const double airspeed = Hypot(north_mps - plan.weather.wind_north_mps, east_mps - plan.weather.wind_east_mps);
    const double inertia_n = design.mtow_kg * (motion.speed_mps - speed_before) / kStepS;
    energy_kwh += MaxOf(0., power.Kilowatts(airspeed, inertia_n, demand.climb_mps)) * kStepS / 3600.;
    elapsed_s += kStepS;
    reached[corridor.Leg()] =
        LegEnd{.time_s = elapsed_s, .battery_pct = plan.takeoff_battery_pct - 100. * energy_kwh / design.battery_kwh};
    if (!(corridor.IsLanding() && motion.altitude_m <= 0)) continue;
    const auto flown = std::ranges::count_if(reached, [](const std::optional<LegEnd>& leg) { return leg.has_value(); });
    return static_cast<std::size_t>(flown) + 3 == plan.legs.size() ? std::optional(std::move(reached)) : std::nullopt;
  }
  return std::nullopt;
}

RouteClock TimeRoute(const RoutePlan& plan, const ReachedLegs& reached, bool estimate) {
  RouteClock clock{.legs = std::vector<LegClock>(plan.legs.size())};
  const double capacity = plan.battery_capacity_kwh;
  double elapsed = plan.takeoff_s;
  double battery = plan.takeoff_battery_pct;
  CompensatedSum spent_kwh;
  spent_kwh.Add(MaxOf(0., plan.taxi_out_kwh));
  for (std::size_t i = 1; i < plan.legs.size(); ++i) {
    const LegBudget& budget = plan.legs[i].budget;
    LegClock& timed = clock.legs[i];
    timed.start_s = elapsed;
    timed.battery_start_pct = battery;
    if (reached[i]) {
      const auto& [end_s, left_pct] = *reached[i];
      timed.duration_s = RoundToDigits(end_s - elapsed, 3);
      timed.energy_kwh = RoundToDigits((battery - left_pct) * capacity / 100., 6);
      battery = left_pct;
      elapsed = end_s;
    } else if (budget.charge) {
      const double wanted = MaxOf(battery, plan.charge_target_pct);
      const double energy = (wanted - battery) * capacity / 100.;
      timed.energy_kwh = -RoundToDigits(energy, 5);
      timed.duration_s = MaxOf(budget.passenger_hold_s, RoundToDigits(Quotient(3600. * energy, plan.charge_power_kw), 2));
      clock.battery_landing_pct = RoundToDigits(battery, 3);
      clock.flight_duration_s = elapsed;
      battery = wanted;
      elapsed += timed.duration_s;
    } else {
      const double energy = budget.power_kw * budget.duration_s / 3600.;
      timed.energy_kwh = RoundToDigits(energy, 6);
      timed.duration_s = budget.duration_s;
      battery -= Quotient(energy * 100., capacity);
      if (battery < 0. && !estimate) throw std::invalid_argument("battery: 지상 이동에 필요한 잔량이 부족합니다.");
      elapsed += budget.duration_s;
    }
    elapsed = RoundToDigits(elapsed, 3);
    timed.battery_end_pct = RoundToDigits(battery, 4);
    timed.end_s = elapsed;
    spent_kwh.Add(MaxOf(0., timed.energy_kwh));
  }
  clock.battery_end_pct = RoundToDigits(battery, 3);
  clock.duration_s = elapsed;
  clock.energy_kwh = RoundToDigits(spent_kwh.Value(), 5);
  return clock;
}

RouteGround WalkGround(WalkedLegs& legs, double duration_s, double takeoff_s, const RouteFlight& flight, double rate_hz) {
  const RouteState& liftoff = flight.states.front();
  const RouteState& touchdown = flight.states.back();
  RouteGround ground{
      .before = WalkBetween(legs, duration_s, 0., takeoff_s, rate_hz, 0.),
      .after = WalkBetween(legs, duration_s, touchdown.time_s + 1. / rate_hz, duration_s, rate_hz, flight.heading_deg)};
  ground.after.push_back(StateAt(legs, duration_s, duration_s, flight.heading_deg));
  for (FlightState& state : std::views::reverse(ground.before)) {
    const double away_s = liftoff.time_s - state.time_s;
    if (away_s >= kPadTurnS) break;
    TurnToPad(state, away_s, liftoff.heading_deg);
  }
  for (FlightState& state : ground.after) {
    const double away_s = state.time_s - touchdown.time_s;
    if (away_s >= kPadTurnS) break;
    TurnToPad(state, away_s, touchdown.heading_deg);
  }
  return ground;
}

RouteSummary SummaryOf(const RouteGround& ground, const RouteFlight& flight) {
  const RouteState& liftoff = flight.states.front();
  const double start_pct = ground.before.empty() ? liftoff.battery_pct : ground.before.front().battery_pct;
  RouteSummary summary{.states = ground.before.size() + flight.states.size() + ground.after.size(),
                       .battery_start_pct = start_pct,
                       .battery_end_pct = ground.after.back().battery_pct,
                       .battery_min_pct = start_pct,
                       .distance_m = ground.after.back().distance_done_m,
                       .max_altitude_m = liftoff.altitude_m,
                       .max_speed_mps = liftoff.speed_mps,
                       .max_bank_deg = std::fabs(liftoff.roll_deg),
                       .max_tilt_deg = liftoff.tilt_deg,
                       .max_cross_track_m = liftoff.cross_track_m};
  const auto account = [&](double battery_pct) { summary.battery_min_pct = MinOf(summary.battery_min_pct, battery_pct); };
  for (const FlightState& state : ground.before) account(state.battery_pct);
  for (const RouteState& state : flight.states) {
    account(state.battery_pct);
    summary.max_altitude_m = MaxOf(summary.max_altitude_m, state.altitude_m);
    summary.max_speed_mps = MaxOf(summary.max_speed_mps, state.speed_mps);
    summary.max_bank_deg = MaxOf(summary.max_bank_deg, std::fabs(state.roll_deg));
    summary.max_tilt_deg = MaxOf(summary.max_tilt_deg, state.tilt_deg);
    summary.max_cross_track_m = MaxOf(summary.max_cross_track_m, state.cross_track_m);
  }
  for (const FlightState& state : ground.after) account(state.battery_pct);
  return summary;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis

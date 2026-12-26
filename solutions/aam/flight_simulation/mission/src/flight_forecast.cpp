#include "aerodt/solutions/aam/flight_simulation/flight_forecast.hpp"

#include <cmath>
#include <cstdint>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::AircraftState;
using engine::contracts::VelocityCommand;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;

// How fast the point and the height held are gone back to, a second, and no faster than this.
constexpr double kHoldGain = .65;
constexpr double kHoldSpeedMps = 1.5;
constexpr double kHoldClimbMps = .85;

struct Pair {
  double north{};
  double east{};
};

Pair Limit(double x, double y, double length) {
  const double norm = Hypot(x, y);
  if (norm > length) return {x * length / norm, y * length / norm};
  return {x, y};
}

double Slew(double value, double target, double delta) { return value + MaxOf(-delta, MinOf(delta, target - value)); }

double Wrap(double angle) { return FloorModulo(angle + kPi, 2 * kPi) - kPi; }

// The turn from one bearing to another, the short way round.
double Turn(double from_deg, double to_deg) { return Radians(FloorModulo(to_deg - from_deg + 180, 360.0) - 180); }

double Square(double value) { return Power(value, 2.0); }

}  // namespace

void PilotLayer::Reset(double heading_rad) {
  command_north_mps = command_east_mps = command_climb_mps = command_yaw_radps = 0.0;
  target_heading_rad = heading_rad;
  hover.reset();
  hold_altitude_m.reset();
}

VelocityGoal PilotLayer::Shape(const VelocityCommand& request, const PilotMotion& motion, double dt) {
  const FlightResponse& r = response_;
  const double north = request.north_mps, east = request.east_mps, climb = request.climb_mps;
  // The command moves towards the request no faster than the airframe accelerates or brakes, and what is still to come is
  // previewed by the velocity loop's own time.
  const double change_n = north - command_north_mps, change_e = east - command_east_mps;
  const double rate = change_n * command_north_mps + change_e * command_east_mps < 0 ? r.brake_mps2 : r.acceleration_mps2;
  const Pair step = Limit(change_n, change_e, rate * dt);
  command_north_mps += step.north;
  command_east_mps += step.east;
  command_climb_mps = Slew(command_climb_mps, climb, r.vertical_mps2 * dt);
  const Pair preview = Limit(north - command_north_mps, east - command_east_mps, rate * .8 * r.response_s);
  // Let go, the sticks hold the point the airframe will stop at and the height it has settled at.
  if (north * north + east * east > 1e-8) {
    hover.reset();
  } else if (!hover && Square(command_north_mps) + Square(command_east_mps) < .01) {
    const double speed2 = Square(motion.north_mps) + Square(motion.east_mps);
    if (speed2 < .06 || (speed2 < 2.25 && Square(motion.accel_north_mps2) + Square(motion.accel_east_mps2) < .01)) {
      hover = PlanPoint{motion.north_m + motion.north_mps * r.response_s, motion.east_m + motion.east_mps * r.response_s};
    }
  }
  if (std::fabs(climb) > 1e-4) {
    hold_altitude_m.reset();
  } else if (!hold_altitude_m && std::fabs(command_climb_mps) < .06 && std::fabs(motion.climb_mps) < .16) {
    hold_altitude_m = motion.altitude_m;
  }
  VelocityGoal goal{command_north_mps + preview.north, command_east_mps + preview.east, command_climb_mps};
  if (hover) {
    const Pair correct =
        Limit((hover->north_m - motion.north_m) * kHoldGain, (hover->east_m - motion.east_m) * kHoldGain, kHoldSpeedMps);
    goal.north_mps += correct.north;
    goal.east_mps += correct.east;
  }
  if (hold_altitude_m) {
    goal.climb_mps += MaxOf(-kHoldClimbMps, MinOf(kHoldClimbMps, (*hold_altitude_m - motion.altitude_m) * kHoldGain));
  }
  // The commanded heading turns at the commanded rate, no further ahead of the nose than its lead.
  command_yaw_radps = Slew(command_yaw_radps, Radians(request.yaw_rate_deg_s), Radians(r.yaw_acceleration_deg_s2) * dt);
  const double lead = Wrap(target_heading_rad - motion.heading_rad), increment = command_yaw_radps * dt;
  target_heading_rad = Wrap(target_heading_rad + MaxOf(MinOf(0.0, -kHeadingLeadRad - lead),
                                                       MinOf(MaxOf(0.0, kHeadingLeadRad - lead), increment)));
  return goal;
}

void PilotLayer::Follow(const VelocityCommand& request, const AircraftState& previous, const AircraftState& state, int steps) {
  const double span = state.time_s - previous.time_s;
  if (span <= 0) return;
  if (previous.grounded && request.climb_mps <= 0) {
    Reset(Radians(state.heading_deg));
    return;
  }
  const double turn = Turn(previous.heading_deg, state.heading_deg);
  const double accel_n = (state.north_mps - previous.north_mps) / span, accel_e = (state.east_mps - previous.east_mps) / span;
  const double start = Radians(previous.heading_deg);
  for (int index = 0; index < steps; ++index) {
    const double f = static_cast<double>(index) / steps;
    const auto between = [&](double AircraftState::*value) {
      return previous.*value + (state.*value - previous.*value) * f;
    };
    const PilotMotion motion{.north_m = between(&AircraftState::north_m),
                             .east_m = between(&AircraftState::east_m),
                             .altitude_m = between(&AircraftState::altitude_m),
                             .north_mps = between(&AircraftState::north_mps),
                             .east_mps = between(&AircraftState::east_mps),
                             .climb_mps = between(&AircraftState::climb_mps),
                             .heading_rad = start + turn * f,
                             .accel_north_mps2 = accel_n,
                             .accel_east_mps2 = accel_e};
    Shape(request, motion, span / steps);
  }
}

FlightForecast::Model FlightForecast::Start(const State& state, const State* previous, const PilotLayer* pilot) const {
  const FlightResponse& r = response_;
  const double heading = Radians(state.heading_deg);
  Model model{.motion = {.north_m = state.north_m,
                         .east_m = state.east_m,
                         .altitude_m = state.altitude_m,
                         .north_mps = state.north_mps,
                         .east_mps = state.east_mps,
                         .climb_mps = state.climb_mps,
                         .heading_rad = heading},
              .pilot = pilot != nullptr ? *pilot : PilotLayer(r, heading)};
  if (previous != nullptr && state.time_s - previous->time_s > 1e-6) {
    const double span = state.time_s - previous->time_s;
    model.motion.accel_north_mps2 = (state.north_mps - previous->north_mps) / span;
    model.motion.accel_east_mps2 = (state.east_mps - previous->east_mps) / span;
    model.yaw_radps = Turn(previous->heading_deg, state.heading_deg) / span;
  }
  if (pilot != nullptr) return model;
  // The shaped command leads the velocity by what the velocity loop still has to close.
  const Pair lead = Limit(model.motion.accel_north_mps2 * r.velocity_s, model.motion.accel_east_mps2 * r.velocity_s,
                          MaxOf(r.acceleration_mps2, r.brake_mps2) * r.velocity_s);
  model.pilot.command_north_mps = state.north_mps + lead.north;
  model.pilot.command_east_mps = state.east_mps + lead.east;
  model.pilot.command_climb_mps = state.climb_mps;
  model.pilot.command_yaw_radps = model.yaw_radps;
  const double turn_lead = 2 * r.heading_damping / r.heading_radps * model.yaw_radps;
  model.pilot.target_heading_rad = Wrap(heading + MaxOf(-kHeadingLeadRad, MinOf(kHeadingLeadRad, turn_lead)));
  return model;
}

void FlightForecast::Advance(Model& model, const Command& request, double dt) const {
  const FlightResponse& r = response_;
  PilotMotion& m = model.motion;
  const VelocityGoal goal = model.pilot.Shape(request, m, dt);
  // The airframe under the pilot layer: it tilts towards the velocity error, no further than its tilt limit, the tilt lags, and
  // the air drags on its speed through the wind.
  const Pair wanted = Limit((goal.north_mps - m.north_mps) / r.velocity_s, (goal.east_mps - m.east_mps) / r.velocity_s,
                            kGravityMps2 * std::tan(Radians(r.max_tilt_deg)));
  const double follow = 1 - std::exp(-dt / r.attitude_s);
  m.accel_north_mps2 += (wanted.north - m.accel_north_mps2) * follow;
  m.accel_east_mps2 += (wanted.east - m.accel_east_mps2) * follow;
  const double air_n = m.north_mps - wind_north_mps_, air_e = m.east_mps - wind_east_mps_;
  const double drag = r.drag_per_s + r.drag_per_m * Hypot(air_n, air_e);
  m.north_mps += (m.accel_north_mps2 - drag * air_n) * dt;
  m.east_mps += (m.accel_east_mps2 - drag * air_e) * dt;
  m.climb_mps += (goal.climb_mps - m.climb_mps) * (1 - std::exp(-dt / r.climb_s));
  m.north_m += m.north_mps * dt;
  m.east_m += m.east_mps * dt;
  m.altitude_m = MaxOf(0.0, m.altitude_m + m.climb_mps * dt);
  const double turn = Square(r.heading_radps) * Wrap(model.pilot.target_heading_rad - m.heading_rad) -
                      2 * r.heading_damping * r.heading_radps * model.yaw_radps;
  model.yaw_radps += turn * dt;
  m.heading_rad = Wrap(m.heading_rad + model.yaw_radps * dt);
  model.time_s += dt;
}

FlightForecast::State FlightForecast::Observed(const Model& model) {
  const PilotMotion& m = model.motion;
  State state;
  state.time_s = model.time_s;
  state.grounded = m.altitude_m <= 0.0;
  state.north_m = m.north_m;
  state.east_m = m.east_m;
  state.altitude_m = m.altitude_m;
  state.heading_deg = FloorModulo(Degrees(m.heading_rad), 360.0);
  state.north_mps = m.north_mps;
  state.east_mps = m.east_mps;
  state.climb_mps = m.climb_mps;
  return state;
}

std::vector<FlightForecast::Point> FlightForecast::Path(const State& state, const std::function<Command(const State&)>& command,
                                                        const State* previous, const PilotLayer* pilot, const Span& span) const {
  Command request = command(state);
  Model model = Start(state, previous, pilot);
  const std::int64_t steps = RoundToInteger(span.horizon_s / span.step_s), every = RoundToInteger(span.interval_s / span.step_s);
  std::vector<Point> points;
  for (std::int64_t index = 1; index <= steps; ++index) {
    Advance(model, request, span.step_s);
    const PilotMotion& m = model.motion;
    const bool landed = m.altitude_m <= 0.0;
    if (landed || foundation::numeric::FloorModulo(index, every) == 0) {
      points.push_back({RoundToDigits(m.north_m, 2), RoundToDigits(m.east_m, 2), RoundToDigits(m.altitude_m, 2),
                        RoundToDigits(FloorModulo(Degrees(m.heading_rad), 360.0), 1)});
    }
    if (landed) break;
    request = command(Observed(model));
  }
  return points;
}

}  // namespace aerodt::solutions::aam::flight_simulation

#pragma once

// Where a multirotor flight goes over the next seconds: the airframe's response model flown ahead of the flight.
//
// The native airframe (platform/server/drone_native/drone_runtime.cpp) is flown by a velocity command. Its pilot layer shapes the
// command: a limit on acceleration and on braking, a preview that leads the attitude lag, the point and the height held once the
// sticks are let go, a heading that leads the nose by a bounded angle. Under it the cascade controller tilts the airframe towards
// the command, and the air drags on it as it moves through the wind.
//
// The forecast flies the same pilot layer (`PilotLayer`, written out here as the native one is, and followed alongside the flight
// so that a forecast starts from the command the airframe really has in hand) over a response model of the rest: an acceleration
// that follows the velocity error up to the tilt limit, a lag for the attitude, drag on the speed through the air (so a wind bends
// the path and slows a flight into it), a first order climb and a second order heading. The figures of the response are fitted to
// the native airframe (flight_response.json).
//
//   PilotLayer pilot(response, heading_rad);            // beside the flight, once
//   pilot.Follow(command, before, state);               // after every step
//   FlightForecast(response, wind).Path(state, [&](const auto& ahead) { return Guidance(ahead); }, &before, &pilot);
//
// The command is asked again at every step, so a stick held to the side turns with the forecast heading and a course is followed
// round its corners. It is a forecast of the command in hand: a pilot who moves the sticks, or a gust, makes another one.

#include <functional>
#include <optional>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/solutions/aam/flight_simulation/mission_scenarios.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// How far the commanded heading may lead the nose (drone_runtime.cpp, StepVelocity).
inline constexpr double kHeadingLeadRad = .55;

// One airframe's response to a velocity command. The first four are the pilot layer's own limits (the airframe package's
// pilot-response), then its tilt limit; the rest are fitted.
struct FlightResponse {
  double acceleration_mps2{};
  double brake_mps2{};
  double vertical_mps2{};
  double yaw_acceleration_deg_s2{};
  double max_tilt_deg{};
  double response_s{.6};       // the pilot layer's own figure for the velocity loop: what it previews and stops by
  double velocity_s{.6};       // how long the velocity loop takes to close an error
  double attitude_s{.15};      // the lag of the tilt behind what is asked
  double drag_per_s{.03};      // deceleration per m/s of speed through the air ...
  double drag_per_m{.002};     // ... and per (m/s) squared
  double climb_s{.25};         // the lag of the climb
  double heading_radps{6.6};   // the natural frequency of the heading ...
  double heading_damping{.42}; // ... and its damping
};

// The motion the pilot layer answers to.
struct PilotMotion {
  double north_m{};
  double east_m{};
  double altitude_m{};
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double heading_rad{};
  double accel_north_mps2{};
  double accel_east_mps2{};
};

// What the controller is handed: the heading goal is the pilot layer's `target_heading_rad`.
struct VelocityGoal {
  double north_mps{};
  double east_mps{};
  double climb_mps{};
};

// What the native pilot layer has in hand (drone_runtime.cpp ShapeVelocity, StepVelocity, ResetPilot): the shaped velocity
// command, the commanded turn and heading, and the point and height it holds. The airframe does not report these. They follow
// from the commands it was given and the motion it answered with, so a flight keeps one beside its airframe (Follow), and a
// forecast carries a copy on.
class PilotLayer {
 public:
  explicit PilotLayer(const FlightResponse& response, double heading_rad = 0.0)
      : target_heading_rad(heading_rad), response_(response) {}

  // On the ground with no climb asked: the layer lets everything go.
  void Reset(double heading_rad);
  // One step of `dt` seconds under a velocity command with the airframe in this motion.
  VelocityGoal Shape(const engine::contracts::VelocityCommand& request, const PilotMotion& motion, double dt);
  // Carries the layer over one step of the flight: `request` was held from `previous` to `state`. The airframe shapes its
  // command many times in that step, so it is followed in parts.
  void Follow(const engine::contracts::VelocityCommand& request, const engine::contracts::AircraftState& previous,
              const engine::contracts::AircraftState& state, int steps = 4);

  [[nodiscard]] const FlightResponse& Response() const { return response_; }

  double command_north_mps{};
  double command_east_mps{};
  double command_climb_mps{};
  double command_yaw_radps{};
  double target_heading_rad{};
  std::optional<PlanPoint> hover;         // the point held
  std::optional<double> hold_altitude_m;  // the height held

 private:
  FlightResponse response_;
};

// How far ahead a flight is forecast, how often it is shown and how finely it is calculated.
struct ForecastSpan {
  double horizon_s{5.0};
  double interval_s{.25};
  double step_s{.05};
};

// The response model of one airframe in one wind.
class FlightForecast {
 public:
  using State = engine::contracts::AircraftState;
  using Command = engine::contracts::VelocityCommand;

  // The forecast flight at one moment.
  struct Model {
    double time_s{};
    PilotMotion motion;
    double yaw_radps{};
    PilotLayer pilot;
  };

  // The wind is the air's own velocity, as the native airframe is given it.
  explicit FlightForecast(const FlightResponse& response, const engine::contracts::WindVelocity& wind_ned_mps = {})
      : response_(response), wind_north_mps_(wind_ned_mps[0]), wind_east_mps_(wind_ned_mps[1]) {}

  // The model at a state of the flight. `previous` is the state before it, which says the acceleration and the turn in hand;
  // `pilot` the pilot layer followed beside the flight (a copy is carried on). Without one the layer is taken as what the
  // motion in hand implies.
  [[nodiscard]] Model Start(const State& state, const State* previous = nullptr, const PilotLayer* pilot = nullptr) const;
  // One step of `dt` seconds under a velocity command.
  void Advance(Model& model, const Command& request, double dt) const;
  // The model as a state of the flight, for the command to be asked of. It has no report.
  [[nodiscard]] static State Observed(const Model& model);

  struct Point {
    double north_m{};
    double east_m{};
    double altitude_m{};
    double heading_deg{};
  };
  using Span = ForecastSpan;
  // Where the flight is at every interval over the horizon, rounded as it is shown; it ends where the flight lands. `command`
  // gives the velocity command at each forecast state, first at `state` itself.
  [[nodiscard]] std::vector<Point> Path(const State& state, const std::function<Command(const State&)>& command,
                                        const State* previous = nullptr, const PilotLayer* pilot = nullptr,
                                        const Span& span = {}) const;

  [[nodiscard]] const FlightResponse& Response() const { return response_; }
  [[nodiscard]] double WindNorthMps() const { return wind_north_mps_; }
  [[nodiscard]] double WindEastMps() const { return wind_east_mps_; }

 private:
  FlightResponse response_;
  double wind_north_mps_;
  double wind_east_mps_;
};

}  // namespace aerodt::solutions::aam::flight_simulation

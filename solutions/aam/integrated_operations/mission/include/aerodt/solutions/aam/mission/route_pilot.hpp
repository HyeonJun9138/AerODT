#pragma once

#include <optional>
#include <variant>
#include <vector>

#include "aerodt/engine/contracts/vehicle_state.hpp"
#include "aerodt/engine/simulation/control/simple_flight/simple_flight_goal.hpp"
#include "aerodt/solutions/aam/mission/wind_in_turns.hpp"

namespace aerodt::solutions::aam::mission {

struct RouteWaypoint {
  foundation::math::Vector3 position_ned_m{};
  double speed_mps{20.0};
  bool fixed_wing{};
  double capture_m{40.0};
};

// Shared guidance parameters for batch and incremental execution. These are
// mission intent, not an alternate flight-mode controller or physical state.
struct RoutePilotTuning {
  // Bounded acceleration, in both directions: what the aircraft speeds up at
  // and what it can be relied on to stop in.
  double approach_brake_mps2{0.7};
  // Closing speed is this times the range left. Small is gentle and slow.
  double approach_gain{0.35};
  // Slowdown target during reversal; separate from the following approach.
  double reverse_speed_mps{8.0};
  double reverse_transition_s{20.0};
  double reverse_margin_m{100.0};
  // Reserve wing-borne braking distance before the final reverse transition.
  bool reverse_brake_span{true};
  double climb_rate_mps{8.0};
  double descent_rate_mps{2.54};  // 500 ft/min, vertical only.
  double landing_rate_mps{1.2};
  // What counts as having arrived at a waypoint that must be stopped at.
  double hover_capture_m{0.6};
  double hover_settle_s{1.0};
  double descent_settle_s{1.0};
  double hold_speed_mps{8.0};
  // Recovery guidance thresholds; SimpleFlight owns the resulting flight mode
  // and actuator transition. These are not manufacturer-certified limits.
  double wing_stall_mps{23.0};
  double wing_recover_mps{26.0};
  double approach_horizontal_speed_mps{10.0};
  double wing_altitude_gain{0.7};
};

struct RoutePilotProfile {
  std::vector<RouteWaypoint>
      waypoints;  // Absolute local NED goals, not vehicle state.
  foundation::math::Vector3 origin_ned_m{};
  double step_seconds{0.004};
  double initial_yaw_deg{};
  bool smooth_flight{};
  std::optional<double> landing_yaw_deg;  // Arrival taxi tangent; absent keeps legacy guidance.
  bool terminal_landing{};  // Explicit destination deck may differ from departure elevation.
  RoutePilotTuning tuning{};
  double rotor_supported_turn_speed_mps{};
  // Model-specific guidance capability. Zero retains the legacy turn policy.
  double turn_lateral_acceleration_mps2{};
  double minimum_wing_turn_speed_mps{};
  // Model-specific fixed-hold velocity feedback; zero preserves old profiles.
  double hold_velocity_damping{};
  // Velocity response allowance for braking into a stop or a rotor-supported turn.
  double horizontal_braking_response_s{};
  // Keep a rotor-assisted turn through short gaps and budget the descent during braking.
  bool coordinate_turn_braking{};
  GroundVector wind_mps{};  // the steady wind it knows of
};

// A circular fly-by must fit both the waypoint's passage radius and the room
// shared with adjacent bends. Adjacent tangent lengths share each leg, so a
// small kink on a short leg does not reserve half that leg unnecessarily.
struct TurnPlan {
  double speed{}, radius{}, tangent{}, angle{};
  bool rotor_supported{};
  [[nodiscard]] bool StopsAtVertex() const { return rotor_supported && radius == 0; }
};

struct GroundThrottleGoal {
  double throttle{};
};
// monostate: waypoint accepted, no physics tick. Query again for the next goal.
using RoutePilotGoal = std::variant<
    std::monostate, GroundThrottleGoal,
    engine::simulation::control::simple_flight::PositionYawRateGoalNed,
    engine::simulation::control::simple_flight::VelocityYawAngleGoalNed>;
struct RoutePilotCommand {
  RoutePilotGoal goal;
  bool fixed_wing_requested{};
};

// One pilot instance per flight. Owns guidance intent and progress ONLY.
// Reads its aircraft's observation; never owns a Runtime, advances physics,
// grants a clearance, observes another aircraft or writes visualization state.
class RoutePilot final {
 public:
  explicit RoutePilot(RoutePilotProfile profile);
  // observed_tilt_deg is the maximum absolute ACTUAL nacelle angle, not an
  // average: opposite yaw tilts must not cancel into a false vertical-ready.
  [[nodiscard]] RoutePilotCommand Update(
      const engine::contracts::VehicleState& state, bool grounded,
      double fixed_wing_blend, double observed_tilt_deg = 0.0);
  [[nodiscard]] std::size_t WaypointIndex() const noexcept { return index; }
  void SetWind(const GroundVector& wind_mps) { options.wind_mps = wind_mps; }
  [[nodiscard]] bool IsComplete() const noexcept {
    return index >= options.waypoints.size();
  }
  // Intent update only; the final alignment/landing column is immutable.
  [[nodiscard]] bool SetLandingYaw(double degrees);
  [[nodiscard]] bool LandingYawMutable() const noexcept;
  // Replace only untouched terminal goals, with compare-and-set progress.
  // The current target, controller and runtime observation remain unchanged.
  [[nodiscard]] bool ReplaceArrival(std::size_t expected_index, std::size_t first,
                                   std::vector<RouteWaypoint> suffix, double landing_yaw);
  // An aircraft that waits beside its route goes on with a later point of it, not with the one it was flying to.
  // The landing column is never left out. False: refused, nothing changed.
  [[nodiscard]] bool ContinueFrom(std::size_t expected_index, std::size_t next);
  [[nodiscard]] const char* GuidanceReason() const noexcept {
    return IsComplete() ? "complete" : guidance_reason;
  }
  void SetHold(std::optional<foundation::math::Vector3> position);
  // Tactical intent within a checked corridor; zero smoothly returns to route.
  void SetTraffic(double right_m, double speed_factor);

 private:
  const char* guidance_reason{"route_tracking"};
  // Plans of the corners around the present leg. They follow from the route and the speed of the leg alone,
  // so each is made once, and forgotten with a waypoint reached or a changed route.
  struct KnownTurn {
    std::size_t corner;
    double leg_speed;
    TurnPlan plan;
  };
  std::vector<KnownTurn> known_turns;
  [[nodiscard]] TurnPlan PlannedTurn(std::size_t corner, double leg_speed);

  RoutePilotProfile options;
  std::size_t index{};
  foundation::math::Vector3 commanded_velocity{};
  double commanded_yaw{};
  double settled_s{};
  double touchdown_s{};
  bool departure_aligned{};
  double departure_yaw_settled_s{};
  bool landing_aligned{};
  double landing_yaw_settled_s{};
  bool reverse_for_approach{};
  bool descent_ready{};
  double descent_settled_s{};
  // One altitude goal for a moving transition hold; never a copy of runtime state.
  std::optional<double> approach_hold_down_m;
  std::optional<foundation::math::Vector3> hold_position;
  std::optional<double> hold_entry_down_m;
  bool hold_descent_ready{};
  struct HoldWay {
    foundation::math::Vector3 from, to;
  };
  std::optional<HoldWay> hold_way;  // straight down to a waiting place farther away
  bool braking_on_wing_for_hold{};
  double traffic_right_m{}, traffic_right_target_m{}, traffic_speed_factor{1.0};
  // Hold reversal until speed recovers OR actual reverse tilt completes;
  // rearming then leaves forward-transition speed gating to SimpleFlight.
  bool wing_lost{};
  // A low-speed rotor-supported turn must not simultaneously request wing flight.
  bool rotor_turn_requested{};
  // Retain recovery intent until the same ordered corner is actually captured.
  bool recovering_missed_turn{};
};

}  // namespace aerodt::solutions::aam::mission

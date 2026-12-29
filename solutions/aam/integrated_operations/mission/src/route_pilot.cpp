#include "aerodt/solutions/aam/mission/route_pilot.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <utility>

namespace aerodt::solutions::aam::mission {
namespace {
using foundation::math::Vector3;
constexpr double kLandedRadiusM = 20.0;
constexpr double kGroundIdleThrottle = 0.08;
constexpr double kVerticalLiftRateMps = 2.0;
// How much faster than its planned slope a wing sinks to be back on it while it has to lose speed as well.
constexpr double kCatchUpWhileSlowingMps = 0.5;
// Drag, and no thrust; an airframe that has less says so with `coordinate_turn_braking`.
constexpr double kBrakesOnASlopeMps2 = 1.1;
// For the sake of others in the cruise: it hardly moves, but never stands in their way for good.
constexpr double kSlowestOnRotorsMps = 2.0;
constexpr double kAboveWingRecoveryMps = 3.0;
constexpr double kFacesElsewhereRad = 0.7;
constexpr double kHasCourseMps = 3.0;
constexpr double kBendTakesWingRad = 0.14;  // a smaller one is over before anything is missed
constexpr double kGainsMps2 = 0.8;          // of speed, while its rotors tilt forward
constexpr double kRotorsUpS = 9.0;          // from the tilt of a slow wing to the tilt of a turn on the rotors
constexpr double kNoseAcrossMps = 4.0;      // above the speed of a turn on the rotors
constexpr double kNoseAcrossRad = 1.05;
constexpr double kPi = 3.14159265358979323846;
constexpr double kGravityMps2 = 9.80665;
// Preview distance and waypoint tolerance are different: speed determines
// the former, the caller's capture_m determines the latter (normally 150 m).
constexpr double kPreviewSeconds = 7.0;
constexpr double kMinimumPreviewM = 60.0;
constexpr double kMaximumPreviewM = 360.0;
constexpr double kSharpTurnExtraPreviewM = 200.0;
constexpr double kLateralDampingSeconds = 3.0;
constexpr double kYawRateRadps = 10.0 * kPi / 180.0;
// An arc is planned with all the lateral acceleration of its aircraft. So much more it may use to get back onto the arc, or to
// the right of it for somebody else: without it a fast one runs wide, and the shift of one that comes past is lost in the bend.
constexpr double kRegainsTheArc = 1.25;
constexpr double kTurnThresholdRad = 0.35;
constexpr double kLevelsOffM = 15.0;  // before a waiting place it is at the height of it
constexpr double kTurnWingMarginMps = 6.0;
// A wing that is not moving is not flying: the operating figures put the stall
// at 45 kt. Below that, sinking, the rotors have to have it back — whatever the
// route logic wants. Measured: a winged aircraft pinned at 8 m/s descends at a
// steady metre a second until it reaches the ground. The speeds themselves are
// the aircraft's, and live on the profile so an operator can see them; this is
// the one rule on the chart that is not there to be relaxed.
constexpr double kWingSinkMps = 0.5;
// Terminal capture budgets observed controller/rotor response before stopping.
// This is pilot guidance margin, not a physical acceleration override.
constexpr double kCaptureResponseS = 6.0;
constexpr double kCaptureGain = 0.10;
// Closing speed that leaves room for both velocity response and deceleration.
[[nodiscard]] double CaptureSpeed(double distance, double brake, double response_s) {
  const double lag = brake * response_s;
  return std::sqrt(lag * lag + 2.0 * brake * distance) - lag;
}
[[nodiscard]] double Length(const Vector3& value) {
  return std::sqrt(value.x * value.x + value.y * value.y + value.z * value.z);
}

[[nodiscard]] double YawDegrees(const aerodt::foundation::math::Quaternion& q) {
  const double degrees = 180.0 / 3.14159265358979323846;
  return std::atan2(2.0 * (q.w * q.z + q.x * q.y),
                    1.0 - 2.0 * (q.y * q.y + q.z * q.z)) *
         degrees;
}

[[nodiscard]] double CornerAngle(const RoutePilotProfile& profile, std::size_t index) {
  if (index == 0 || index + 1 >= profile.waypoints.size() ||
      !profile.waypoints[index].fixed_wing || !profile.waypoints[index+1].fixed_wing) return 0;
  const auto a = profile.waypoints[index].position_ned_m - profile.waypoints[index-1].position_ned_m;
  const auto b = profile.waypoints[index+1].position_ned_m - profile.waypoints[index].position_ned_m;
  const double length = std::hypot(a.x,a.y)*std::hypot(b.x,b.y);
  return length > 1 ? std::acos(std::clamp((a.x*b.x+a.y*b.y)/length,-1.,1.)) : 0;
}

[[nodiscard]] TurnPlan PlanTurn(const RoutePilotProfile& profile, std::size_t index,
                                double active_leg_speed) {
  // Plan a geometric corner from the same vertex speed on both sides of its
  // bisector. A handoff to a leg with a new speed must not move the arc.
  const double requested_speed = profile.turn_lateral_acceleration_mps2 > 0
      ? profile.waypoints[index].speed_mps : active_leg_speed;
  const double angle = CornerAngle(profile,index);
  if (angle <= (profile.turn_lateral_acceleration_mps2>0 ? .01 : kTurnThresholdRad))
    return {.speed=requested_speed};
  if (profile.turn_lateral_acceleration_mps2 <= 0) {
    const double wing = std::max(profile.tuning.wing_recover_mps+kTurnWingMarginMps,
                                 requested_speed*(1-angle/kPi));
    return {.speed=profile.rotor_supported_turn_speed_mps > 0
        ? std::min(wing,profile.rotor_supported_turn_speed_mps) : wing};
  }
  const auto incoming = profile.waypoints[index].position_ned_m-profile.waypoints[index-1].position_ned_m;
  const auto outgoing = profile.waypoints[index+1].position_ned_m-profile.waypoints[index].position_ned_m;
  const double tangent = std::tan(std::min(angle,3.13)*.5);
  const double before = std::tan(std::min(CornerAngle(profile,index-1),3.13)*.5);
  const double after = std::tan(std::min(CornerAngle(profile,index+1),3.13)*.5);
  const double passage = std::min(profile.waypoints[index].capture_m*.8, std::hypot(incoming.x,incoming.y)*.4);
  const auto available_radius = [&](double length, double neighbor, std::size_t adjacent) {
    const double budget = .9 * length;
    const double shared = budget / (tangent + neighbor);
    if (neighbor < 1e-6) return shared;
    // A sharp neighbor, a reversal for one, is itself bounded by its capture radius. Reuse only
    // the part of its tangent allocation it cannot occupy, so the two arcs
    // still fit and a gentle bend need not trigger a needless rotor transition.
    const double max_tangent = .8 * profile.waypoints[adjacent].capture_m * neighbor /
                               (std::hypot(1., neighbor) - 1.);
    return std::max(shared, (budget - max_tangent) / tangent);
  };
  const double radius = std::min({passage/(1/std::cos(angle*.5)-1),
      available_radius(std::hypot(incoming.x,incoming.y), before, index-1),
      available_radius(std::hypot(outgoing.x,outgoing.y), after, index+1)});
  const double wing_speed = std::sqrt(std::max(0.,radius*profile.turn_lateral_acceleration_mps2));
  const double slowest = profile.minimum_wing_turn_speed_mps +
      WindFromBehind(profile.wind_mps, {incoming.x, incoming.y}, {outgoing.x, outgoing.y});
  if (wing_speed < slowest || requested_speed < slowest) {
    const double speed = std::min({requested_speed, profile.rotor_supported_turn_speed_mps, wing_speed});
    // A near reversal has no usable fly-by bisector. Brake at the vertex
    // and align there. Other tight turns use the space between neighbours.
    if (2 * std::cos(angle * .5) <= .2 || radius < 1.)
      return {.rotor_supported=true};
    return {std::min(speed, radius * kYawRateRadps), radius, radius * tangent, angle, true};
  }
  const double speed = std::min(requested_speed,wing_speed);
  const double planned_radius = speed*speed/profile.turn_lateral_acceleration_mps2;
  return {speed,planned_radius,planned_radius*tangent,angle};
}

// Track the tangent of a feasible rounded corner, with gentle radial error
// correction and a velocity-response lead. Chasing a point far around the next
// leg instead asks for a sudden heading step and can miss the waypoint entirely.
[[nodiscard]] Vector3 TurnDirection(const RoutePilotProfile& profile, std::size_t index,
    const TurnPlan& turn, const Vector3& position, const Vector3& velocity, double right_offset) {
  const auto vertex = profile.waypoints[index].position_ned_m;
  auto incoming = vertex-profile.waypoints[index-1].position_ned_m;
  auto outgoing = profile.waypoints[index+1].position_ned_m-vertex;
  incoming = incoming/std::hypot(incoming.x,incoming.y);
  outgoing = outgoing/std::hypot(outgoing.x,outgoing.y);
  const double sign = incoming.x*outgoing.y-incoming.y*outgoing.x >= 0 ? 1. : -1.;
  const auto entry = vertex-incoming*turn.tangent;
  const auto exit = vertex+outgoing*turn.tangent;
  const Vector3 center{entry.x-sign*incoming.y*turn.radius,entry.y+sign*incoming.x*turn.radius,0};
  // The tangent stays continuous through both junctions. Evaluate it where
  // the measured horizontal velocity will carry the aircraft as it responds.
  const auto aim = position + velocity * kLateralDampingSeconds;
  const auto radial = aim-center;
  const double speed = std::hypot(velocity.x, velocity.y);
  const double preview = std::max(kMinimumPreviewM,speed*kPreviewSeconds);
  const double distance = std::hypot(radial.x,radial.y);
  if (distance < 1.) return vertex-position;
  Vector3 axis{-sign*radial.y/distance, sign*radial.x/distance, 0};
  Vector3 anchor = center + radial * (turn.radius / distance);
  if ((aim.x-entry.x)*incoming.x + (aim.y-entry.y)*incoming.y < 0) {
    axis = incoming;
    anchor = entry;
  } else if ((aim.x-exit.x)*outgoing.x + (aim.y-exit.y)*outgoing.y > 0) {
    axis = outgoing;
    anchor = exit;
  }
  // A displaced clearance can leave the aircraft well outside the arc.
  // Intercept at up to 45 degrees while continuing along its tangent.
  const double lateral = std::clamp(-axis.y*(anchor.x-aim.x) + axis.x*(anchor.y-aim.y) + right_offset,
                                    -preview, preview);
  return {axis.x*preview-axis.y*lateral, axis.y*preview+axis.x*lateral, 0};
}

}  // namespace

RoutePilot::RoutePilot(RoutePilotProfile profile)
    : options(std::move(profile)),
      commanded_yaw(options.initial_yaw_deg * 3.14159265358979323846 / 180.0) {
  if (options.waypoints.empty() || !std::isfinite(options.step_seconds) ||
      options.step_seconds <= 0.0)
    throw std::invalid_argument(
        "route pilot requires waypoints and a positive step");
  if (options.landing_yaw_deg && !std::isfinite(*options.landing_yaw_deg))
    throw std::invalid_argument("landing yaw must be finite degrees");
  if (!std::isfinite(options.rotor_supported_turn_speed_mps) || options.rotor_supported_turn_speed_mps<0)
    throw std::invalid_argument("invalid rotor-supported turn speed");
  if (!std::isfinite(options.hold_velocity_damping) || options.hold_velocity_damping<0)
    throw std::invalid_argument("invalid hold velocity damping");
  if (!std::isfinite(options.horizontal_braking_response_s) || options.horizontal_braking_response_s < 0)
    throw std::invalid_argument("invalid horizontal braking response time");
  if (!std::isfinite(options.turn_lateral_acceleration_mps2) || options.turn_lateral_acceleration_mps2 < 0 ||
      !std::isfinite(options.minimum_wing_turn_speed_mps) || options.minimum_wing_turn_speed_mps < 0 ||
      (options.turn_lateral_acceleration_mps2 > 0 &&
       (options.minimum_wing_turn_speed_mps <= 0 || options.rotor_supported_turn_speed_mps <= 0)))
    throw std::invalid_argument("invalid geometric turn capability");
}

TurnPlan RoutePilot::PlannedTurn(std::size_t corner, double leg_speed) {
  for (const auto& known : known_turns)
    if (known.corner == corner && foundation::math::SameBits(known.leg_speed, leg_speed)) return known.plan;
  known_turns.push_back({corner, leg_speed, PlanTurn(options, corner, leg_speed)});
  return known_turns.back().plan;
}

bool RoutePilot::LandingYawMutable() const noexcept {
  return !IsComplete() && index + 1 < options.waypoints.size();
}

bool RoutePilot::SetLandingYaw(double degrees) {
  if (!std::isfinite(degrees)) throw std::invalid_argument("landing yaw must be finite degrees");
  if (!LandingYawMutable()) return false;
  options.landing_yaw_deg = std::remainder(degrees, 360.0);
  return true;
}

bool RoutePilot::ReplaceArrival(std::size_t expected_index, std::size_t first,
                               std::vector<RouteWaypoint> suffix, double landing_yaw) {
  if (!std::isfinite(landing_yaw) || suffix.size() < 2 || first + suffix.size() > 4096)
    throw std::invalid_argument("invalid arrival suffix");
  for (const auto& point : suffix)
    if (!point.position_ned_m.IsFinite() || point.fixed_wing ||
        !std::isfinite(point.speed_mps) || point.speed_mps <= 0 ||
        !std::isfinite(point.capture_m) || point.capture_m <= 0)
      throw std::invalid_argument("invalid terminal waypoint");
  const auto column = suffix.back().position_ned_m - suffix[suffix.size()-2].position_ned_m;
  if (std::hypot(column.x, column.y) > 0.01 || column.z <= 0)
    throw std::invalid_argument("arrival must end with a vertical landing column");
  // As long as it stands in its waiting place it does not fly to its next point yet: that one may change as well.
  const bool ahead = first > index || (first == index && hold_position && !braking_on_wing_for_hold);
  if (index != expected_index || !ahead || first >= options.waypoints.size() || !LandingYawMutable()) return false;
  if (std::any_of(options.waypoints.begin()+first, options.waypoints.end(),
                  [](const auto& point) { return point.fixed_wing; })) return false;
  // Allocate/validate before mutation: allocation failure leaves the old route.
  auto replacement = std::vector<RouteWaypoint>(options.waypoints.begin(), options.waypoints.begin()+first);
  replacement.insert(replacement.end(), suffix.begin(), suffix.end());
  options.waypoints.swap(replacement);
  known_turns.clear();
  options.landing_yaw_deg = std::remainder(landing_yaw, 360.0);
  return true;
}

bool RoutePilot::ContinueFrom(std::size_t expected_index, std::size_t next) {
  if (index != expected_index || next <= index || next + 2 > options.waypoints.size() || !hold_position) return false;
  const bool still_cruises = options.waypoints[next].fixed_wing;
  if (!still_cruises &&
      (braking_on_wing_for_hold || std::any_of(options.waypoints.begin() + static_cast<std::ptrdiff_t>(next), options.waypoints.end(),
                                               [](const auto& point) { return point.fixed_wing; }))) {
    return false;
  }
  index = next;
  known_turns.clear();
  settled_s = 0.0;
  recovering_missed_turn = false;
  if (still_cruises) return true;
  reverse_for_approach = true;  // it is on its rotors already
  rotor_turn_requested = false;
  traffic_right_m = 0.0;
  return true;
}

void RoutePilot::SetTraffic(double right_m, double speed_factor) {
  traffic_right_target_m = std::clamp(right_m, 0.0, 80.0);
  traffic_speed_factor = std::clamp(speed_factor, 0.75, 1.0);
}

void RoutePilot::SetHold(std::optional<Vector3> position) {
  if (position && !position->IsFinite()) throw std::invalid_argument("hold position must be finite");
  if (position && !hold_position)
    braking_on_wing_for_hold = options.horizontal_braking_response_s > 0 &&
        !reverse_for_approach && !wing_lost && !rotor_turn_requested;
  if (hold_position && !position) {
    hold_entry_down_m.reset();
    hold_descent_ready = false;
    hold_way.reset();
    approach_hold_down_m.reset();
    descent_ready = false;
    descent_settled_s = 0.0;
  }
  hold_position = position;
}

RoutePilotCommand RoutePilot::Update(
    const engine::contracts::VehicleState& state, bool grounded,
    double blend, double observed_tilt_deg) {
  using engine::simulation::control::simple_flight::
      PositionYawRateGoalNed;
  using engine::simulation::control::simple_flight::
      VelocityYawAngleGoalNed;
  using foundation::math::Vector3;
  if (IsComplete()) return {};
  guidance_reason = "route_tracking";
  const double step_seconds = options.step_seconds;
  // The speeds of the wing are speeds through the air.
  const GroundVector flies{state.linear_velocity_ned_mps.x, state.linear_velocity_ned_mps.y};
  const double from_behind = WindFromBehind(options.wind_mps, flies, flies);
  RoutePilotTuning tune = options.tuning;
  tune.wing_stall_mps += from_behind;
  tune.wing_recover_mps += from_behind;
  const double reverse_entry_speed = std::max(tune.reverse_speed_mps, tune.wing_recover_mps + 4.0);
  const bool rotor_ready = blend < 0.001 && std::abs(observed_tilt_deg) < 1.0;
  // A clearance changes intent, not vehicle position or mission progress.
  // Slew velocity into a multirotor hold using this pilot's own observation.
  if (hold_position) {
    guidance_reason = "clearance_hold";
    const auto error = *hold_position - state.position_ned_m;
    const double distance = std::hypot(error.x, error.y);
    const double limit = options.horizontal_braking_response_s > 0
        ? std::min(tune.hold_speed_mps, CaptureSpeed(distance, tune.approach_brake_mps2,
                                                     options.horizontal_braking_response_s))
        : tune.hold_speed_mps;
    const double speed = std::min(limit, tune.approach_gain * distance);
    // A lower holding fix may lie below the current corridor. Retain entry
    // height through braking and nacelle reversal, but allow a climb at once.
    const double measured_speed = std::hypot(state.linear_velocity_ned_mps.x, state.linear_velocity_ned_mps.y);
    if (!hold_entry_down_m) hold_entry_down_m = state.position_ned_m.z;
    if (rotor_ready && measured_speed <= tune.hold_speed_mps) hold_descent_ready = true;
    double target_down = hold_descent_ready ? hold_position->z : std::min(hold_position->z, *hold_entry_down_m);
    // Down to a fix farther away it goes along the straight way there, the one whose ground has been looked at. Down first and
    // across afterwards, it could come too low over a hill.
    if (hold_descent_ready && distance > kLevelsOffM) {
      if (!hold_way || Length(hold_way->to - *hold_position) > 1.0) hold_way = {state.position_ned_m, *hold_position};
      const double whole = std::hypot(hold_way->to.x - hold_way->from.x, hold_way->to.y - hold_way->from.y);
      const double left = std::clamp((distance - kLevelsOffM) / std::max(whole - kLevelsOffM, 1.0), 0.0, 1.0);
      target_down = std::min(target_down, hold_way->to.z + (hold_way->from.z - hold_way->to.z) * left);
    }
    Vector3 wanted{distance > 1e-6 ? error.x / distance * speed : 0.0,
                         distance > 1e-6 ? error.y / distance * speed : 0.0,
                         std::clamp(tune.approach_gain * (target_down - state.position_ned_m.z), -2.0, 2.0)};
    if (options.hold_velocity_damping > 0) {
      // Position-only capture reverses its goal after passing the fix, while
      // the aircraft and acceleration-limited velocity command still move
      // toward it. Damp that measured motion before the crossing. Apply the
      // hold-speed bound after feedback so distant transfers retain their
      // normal speed. The physics state and the fixed target remain untouched.
      wanted.x=tune.approach_gain*error.x-options.hold_velocity_damping*state.linear_velocity_ned_mps.x;
      wanted.y=tune.approach_gain*error.y-options.hold_velocity_damping*state.linear_velocity_ned_mps.y;
      const double magnitude=std::hypot(wanted.x,wanted.y);
      if (magnitude > limit) {
        wanted.x *= limit / magnitude;
        wanted.y *= limit / magnitude;
      }
    }
    // Decelerate on the existing course before diverting to the bay. A new
    // bay coordinate during the same clearance cannot restart forward tilt.
    braking_on_wing_for_hold = braking_on_wing_for_hold && blend > .5 &&
        measured_speed > reverse_entry_speed &&
        std::hypot(commanded_velocity.x, commanded_velocity.y) > reverse_entry_speed;
    if (braking_on_wing_for_hold) {
      const double fraction = std::min(tune.hold_speed_mps, tune.reverse_speed_mps) / measured_speed;
      wanted.x = state.linear_velocity_ned_mps.x * fraction;
      wanted.y = state.linear_velocity_ned_mps.y * fraction;
    }
    const auto delta = wanted - commanded_velocity;
    const double flat = std::hypot(delta.x, delta.y);
    const double share = flat > 0 ? std::min(1.0, tune.approach_brake_mps2 * step_seconds / flat) : 1.0;
    commanded_velocity.x += delta.x * share;
    commanded_velocity.y += delta.y * share;
    commanded_velocity.z += std::clamp(delta.z, -0.5 * step_seconds, 0.5 * step_seconds);
    return {VelocityYawAngleGoalNed{.velocity_ned_mps = commanded_velocity,
                                   .yaw_angle_ned_rad = commanded_yaw}, braking_on_wing_for_hold};
  }
  const auto& origin_ned_m = options.origin_ned_m;
  const RouteWaypoint& target = options.waypoints[index];
  const Vector3 to_target = target.position_ned_m - state.position_ned_m;
  const double range = Length(to_target);
  // A touchdown is reached when the aircraft is on the ground, whatever
  // the remaining range says. The deck is where the wheels stop, and the
  // body sits its own clearance above that, so a waypoint on the deck is
  // always a little below a landed aircraft and could never be closed.
  const bool landed_on_it = grounded && to_target.z >= 0.0 &&
                            std::hypot(to_target.x, to_target.y) <=
                                std::max(target.capture_m, kLandedRadiusM);
  const double horizontal_range = std::hypot(to_target.x, to_target.y);
  const double horizontal_speed = std::hypot(state.linear_velocity_ned_mps.x,
                                             state.linear_velocity_ned_mps.y);
  const bool landing = index + 1 == options.waypoints.size() &&
                       (options.terminal_landing || target.position_ned_m.z >= origin_ned_m.z - 0.01);
  // A terminal hover is a capture-and-settle, never a 60 m fly-through.
  const bool hover = index == 0 || (!target.fixed_wing && !landing);
  // Single and fleet execution share fly-by guidance. A course reversal
  // with no usable arc needs a pivot before the next ordered leg.
  const bool last_winged =
      target.fixed_wing && (index + 1 >= options.waypoints.size() ||
                            !options.waypoints[index + 1].fixed_wing);
  const bool fly_through = index > 0 && target.fixed_wing && !last_winged;
  const auto current_turn = fly_through ? PlannedTurn(index,target.speed_mps) : TurnPlan{};
  const auto& previous =
      index > 0 ? options.waypoints[index - 1].position_ned_m : origin_ned_m;
  const auto leg = target.position_ned_m - previous;
  const double leg_length = std::hypot(leg.x, leg.y);
  const bool descending = !target.fixed_wing && target.position_ned_m.z > previous.z + 1.0;
  const bool approaching = index > 0 && !target.fixed_wing && !landing && leg.z >= -1.0 &&
      (descending || reverse_for_approach || descent_ready || options.waypoints[index - 1].fixed_wing);
  const bool has_next = index + 1 < options.waypoints.size();
  const auto outgoing = has_next ? options.waypoints[index + 1].position_ned_m - target.position_ned_m
                                : Vector3{};
  const double outgoing_length = std::hypot(outgoing.x, outgoing.y);
  const double actual_yaw = YawDegrees(state.orientation_body_to_ned) * kPi / 180.;
  const double next_right_m = traffic_right_m + std::clamp(traffic_right_target_m - traffic_right_m,
                                                           -2.0 * step_seconds, 2.0 * step_seconds);
  Vector3 to_fix = to_target;
  if (current_turn.StopsAtVertex() && leg_length > 1.) {
    // Turn around on the assigned side of the inbound corridor. The pivot
    // still lies inside the ordered waypoint's bounded passage radius.
    const double allowance = std::min(target.capture_m * .8, leg_length * .4);
    const double offset = std::clamp(reverse_for_approach ? traffic_right_m : next_right_m,
                                     -allowance, allowance);
    to_fix.x -= leg.y / leg_length * offset;
    to_fix.y += leg.x / leg_length * offset;
  }
  const double fix_range = current_turn.StopsAtVertex() ? std::hypot(to_fix.x,to_fix.y) : horizontal_range;
  const bool aligning_at_vertex = current_turn.StopsAtVertex() && rotor_ready &&
      fix_range <= std::min(3., target.capture_m) && horizontal_speed < .5;
  // Only an ordered, nonvertical approach leg permits a moving handoff.
  // The hover above the FATO and the final vertical touchdown remain exact.
  const bool approach_entry = last_winged && has_next && outgoing.z >= -1.0 && outgoing_length > 1.0;
  const double approach_passage_m = std::min({target.capture_m, leg_length * 0.15, 20.0});
  const bool approach_through = approaching && has_next &&
      !options.waypoints[index + 1].fixed_wing && outgoing.z >= -1.0 && outgoing_length > 1.0;
  const double along = leg_length > 1e-6
      ? ((state.position_ned_m.x - previous.x) * leg.x +
         (state.position_ned_m.y - previous.y) * leg.y) / leg_length : 0.0;
  const double cross = leg_length > 1e-6
      ? std::abs((state.position_ned_m.x - previous.x) * leg.y -
                 (state.position_ned_m.y - previous.y) * leg.x) / leg_length : horizontal_range;
  double lookahead_distance = std::clamp(horizontal_speed * kPreviewSeconds,
                                        kMinimumPreviewM, kMaximumPreviewM);
  if (fly_through && leg_length > 1.0) {
    const auto next = options.waypoints[index + 1].position_ned_m - target.position_ned_m;
    const double length = std::hypot(next.x, next.y);
    if (length > 1.0) {
      const double angle = std::acos(std::clamp(
          (leg.x * next.x + leg.y * next.y) / (leg_length * length), -1.0, 1.0));
      const double sharpness = std::clamp((angle - kPi / 2.0) / (kPi / 4.0), 0.0, 1.0);
      lookahead_distance += sharpness * kSharpTurnExtraPreviewM;
    }
  }
  const double flyby_capture_m = std::min({target.capture_m, leg_length * 0.45,
      options.rotor_supported_turn_speed_mps>0 && options.turn_lateral_acceleration_mps2<=0
          ? lookahead_distance*0.4 : target.capture_m});
  bool reached = range <= target.capture_m || landed_on_it;
  if (options.smooth_flight) {
    // The relaxed fly-by preference must not widen the final approach stop.
    const bool stable = range <= (hover ? tune.hover_capture_m : std::min(target.capture_m, 60.0)) &&
                        (!hover || (rotor_ready && Length(state.linear_velocity_ned_mps) < 0.4));
    settled_s = stable ? settled_s + step_seconds : 0.0;
    touchdown_s = landing && grounded && horizontal_range < 0.3
                      ? touchdown_s + step_seconds
                      : 0.0;
    reached = landing ? touchdown_s >= 2.0
                      : (hover ? settled_s >= tune.hover_settle_s : stable);
    // A fly-by waypoint advances the lateral route, not the physical height.
    // Keep tracking the next planned altitude instead of turning back to an
    // already passed climb vertex and stalling over it. Hover/landing still
    // require their full 3-D capture and settled observation.
    if (fly_through) {
      // Capture tolerance is not a fixed turn-start distance. Do not consume
      // short consecutive segments before the departure has even aligned.
      // It is a preferred passage envelope, not a demand to circle back.
      // Allow a bounded fly-by on the ordered corner's bisector when the
      // observed speed needs a little more room. Never select a remote WP.
      // A longer turn preview must not enlarge the existing passage envelope.
      // Retain the bounded fly-by discretion (up to 234 m on ordinary legs);
      // demanding the exact vertex here would undo the purpose of rounding it.
      // Use the existing maximum passage allowance for rounded turns. Making
      // it shrink with speed demands a tighter point just as the aircraft is
      // banking/braking, then turns it back after an otherwise valid fly-by.
      const double passage_preview = options.turn_lateral_acceleration_mps2 > 0
          ? kMaximumPreviewM : lookahead_distance;
      const double flyby_envelope = std::min(leg_length*.45,
          std::max(flyby_capture_m,passage_preview*.65));
      const bool rounded_passage = current_turn.radius>0;
      reached = !rounded_passage && (index != 1 || departure_aligned) &&
          (horizontal_range <= flyby_capture_m || (along >= leg_length && cross <= flyby_capture_m));
      // A fly-by crosses the bisector of the incoming/outgoing legs rather
      // than the vertex itself. Only the next ordered leg participates; a
      // nearby crossing or an unrelated route cannot steal progress.
      if (leg_length > 1.0 && outgoing_length > 1.0) {
        const double bx = leg.x / leg_length + outgoing.x / outgoing_length;
        const double by = leg.y / leg_length + outgoing.y / outgoing_length;
        const double passed = -to_target.x * bx - to_target.y * by;
        reached = reached || ((index != 1 || departure_aligned) &&
            std::hypot(bx, by) > 0.2 && passed >= 0.0 && horizontal_range <= flyby_envelope);
        const double next_along = (-to_target.x*outgoing.x-to_target.y*outgoing.y)/outgoing_length;
        const double next_cross = std::abs(-to_target.x * outgoing.y + to_target.y * outgoing.x) / outgoing_length;
        if (rounded_passage && !reached && passed >= 0 && horizontal_range > flyby_envelope) {
          // A clearance interruption can leave an uncaptured corner behind
          // the aircraft. It goes on where it is beside the first part of the
          // next leg, no farther from it than it may pass the corner itself.
          // Otherwise the outgoing tangent is an infinite forward line:
          // following it can never re-enter the bounded capture envelope.
          // Latch recovery of this waypoint, rather than silently skipping it.
          if (next_along > 0 && next_along < outgoing_length * .45 && next_cross <= flyby_envelope)
            reached = index != 1 || departure_aligned;
          else if (next_along > current_turn.tangent)
            recovering_missed_turn = true;
        }
      }
      if (current_turn.StopsAtVertex()) {
        const double outgoing_yaw = std::atan2(outgoing.y,outgoing.x);
        reached = aligning_at_vertex && std::abs(std::remainder(outgoing_yaw-actual_yaw, 2*kPi)) < 2*kPi/180. &&
            std::abs(state.angular_velocity_body_radps.z) < kPi/180. && (index != 1 || departure_aligned);
      }
    }
    if ((approach_entry || approach_through) && leg_length > 1.0) {
      const double envelope = std::min(leg_length * 0.45,
          std::max(target.capture_m, lookahead_distance * 0.65));
      // A short descending corner must retain enough distance to serve its
      // altitude, rather than consuming almost half the next short segment.
      const double passage = approach_through
          ? approach_passage_m : std::min(envelope, 60.0);
      const double next_along = outgoing_length > 1.0
          ? (-to_target.x * outgoing.x - to_target.y * outgoing.y) / outgoing_length : -1.0;
      const double next_cross = outgoing_length > 1.0
          ? std::abs(-to_target.x * outgoing.y + to_target.y * outgoing.x) / outgoing_length : envelope + 1.0;
      const bool on_next_leg = approach_through && next_along >= passage &&
          next_along <= outgoing_length && next_cross <= passage && along >= leg_length - passage;
      const bool near_passage = horizontal_range <= passage || on_next_leg ||
          (along >= leg_length && cross <= envelope && horizontal_range <= 2.0 * envelope);
      // Do not hand a high-speed winged aircraft directly to a descent. The
      // normal upstream braking/reversal must already have taken control.
      const bool prepared = reverse_for_approach || (approach_through && descent_ready && blend < 0.001) ||
          (blend < 0.001 && std::abs(observed_tilt_deg) < 1.0 &&
           horizontal_speed <= std::max(tune.reverse_speed_mps, tune.approach_horizontal_speed_mps));
      reached = prepared && (index != 1 || departure_aligned) && near_passage;
      // Pilot discretion applies only to an intermediate, ordered approach.
      // A released hold can leave us beyond the old F/G entry, already on G.
      // Reacquiring that vertex is not useful navigation. Accept a bounded
      // portion of the immediate successor, never a nearby unrelated WP.
      const double pilot_radius = std::min({
          std::max(passage, std::clamp(horizontal_speed * 2.0, 5.0, 20.0)),
          approach_entry ? 60.0 : 20.0, leg_length * 0.15, outgoing_length * 0.25});
      const double recovery_length = std::min(outgoing_length * 0.45,
          std::max(120.0, pilot_radius * 3.0) + horizontal_speed * kCaptureResponseS);
      const double forward_next = outgoing_length > 1.0
          ? (state.linear_velocity_ned_mps.x * outgoing.x +
             state.linear_velocity_ned_mps.y * outgoing.y) / outgoing_length : -1.0;
      const bool altitude_in_leg = state.position_ned_m.z >=
          std::min(target.position_ned_m.z, options.waypoints[index + 1].position_ned_m.z) - 10.0 &&
          state.position_ned_m.z <=
          std::max(target.position_ned_m.z, options.waypoints[index + 1].position_ned_m.z) + 10.0;
      const bool moving_ready = rotor_ready &&
          horizontal_speed <= std::max(tune.reverse_speed_mps, tune.approach_horizontal_speed_mps) &&
          std::abs(state.linear_velocity_ned_mps.z) <= tune.descent_rate_mps && forward_next >= -0.2;
      const bool nearby = horizontal_range <= pilot_radius && std::abs(to_target.z) <= 10.0;
      const bool joined_next = next_along >= pilot_radius && next_along <= recovery_length &&
          next_cross <= pilot_radius && along >= leg_length - pilot_radius && altitude_in_leg;
      reached = reached || ((index != 1 || departure_aligned) && moving_ready && (nearby || joined_next));
    }
  }
  if (reached) {
    if (current_turn.StopsAtVertex() && outgoing_length > 1.) {
      // A right offset on the inbound leg lies to the left after a U-turn.
      // Start from that same physical fix, then slew toward the new lane.
      const auto offset = to_fix - to_target;
      traffic_right_m = (-outgoing.y*offset.x + outgoing.x*offset.y) / outgoing_length;
    }
    recovering_missed_turn = false;
    settled_s = 0.0;
    if (!approach_through) {
      descent_ready = false;
      descent_settled_s = 0.0;
      approach_hold_down_m.reset();
    }
    ++index;
    known_turns.clear();
    return {};
  }
  if (options.smooth_flight) {
    const double now =
        std::chrono::duration<double>(state.time.elapsed).count();
    // Spin-up on the pad, using actual actuator dynamics, before lift.
    if (now < 6.0) {
      guidance_reason = "takeoff";
      const double u = std::clamp(now / 6.0, 0.0, 1.0);
      return {
          GroundThrottleGoal{kGroundIdleThrottle * u * u * (3.0 - 2.0 * u)}};
    }
    if (landing && grounded && horizontal_range < 0.3) {
      guidance_reason = "vertical_landing";
      return {GroundThrottleGoal{kGroundIdleThrottle}};
    }
    const bool vertical =
        std::hypot(target.position_ned_m.x - previous.x,
                   target.position_ned_m.y - previous.y) < 1.0;
    double stopping_range = horizontal_range, stopping_down_m = target.position_ned_m.z;
    if (target.fixed_wing) {
      for (std::size_t next = index + 1;
           next < options.waypoints.size() && options.waypoints[next].fixed_wing; ++next) {
        const auto fixed_wing_leg = options.waypoints[next].position_ned_m -
                                     options.waypoints[next - 1].position_ned_m;
        stopping_range += std::hypot(fixed_wing_leg.x, fixed_wing_leg.y);
        stopping_down_m = options.waypoints[next].position_ned_m.z;
      }
    }
    // Look ahead along the existing route, not a straight-line shortcut.
    // Begin reverse transition before the first descending segment. The
    // budget combines braking distance and the actuator's 12 s transition.
    const double transition_room = reverse_entry_speed * tune.reverse_transition_s + tune.reverse_margin_m;
    if (target.fixed_wing && stopping_range < transition_room &&
        horizontal_speed <= reverse_entry_speed)
      reverse_for_approach = true;
    // Look ahead on the supplied polyline. Steering at the next vertex until
    // directly overhead demands an instantaneous yaw change at every corner.
    Vector3 steering = to_fix;
    const bool follow_corridor = target.fixed_wing && leg_length > 1. && !reverse_for_approach && !recovering_missed_turn;
    if (follow_corridor) traffic_right_m = next_right_m;
    if (follow_corridor && (!current_turn.StopsAtVertex() || along + lookahead_distance < leg_length)) {
      double lookahead = lookahead_distance;
      double left = std::max(0.0, leg_length - std::clamp(along, 0.0, leg_length));
      const auto previous_turn = index>1 ? PlannedTurn(index-1,target.speed_mps) : TurnPlan{};
      const bool finish_turn = previous_turn.radius>0 && along<previous_turn.tangent;
      const bool start_turn = current_turn.radius>0 &&
          along>=leg_length-current_turn.tangent-horizontal_speed*kLateralDampingSeconds;
      const bool rounded_guidance = options.turn_lateral_acceleration_mps2>0 &&
          (finish_turn || current_turn.radius>0);
      // Aim ahead of the projection on the active leg, not at a distant
      // vertex. This promptly recaptures the right-hand lane after a turn.
      Vector3 aim = previous + leg * std::min(1.0,
          (std::clamp(along, 0.0, leg_length) + lookahead) / leg_length);
      for (std::size_t next = index + 1; !rounded_guidance && lookahead > left &&
           next < options.waypoints.size() && options.waypoints[next].fixed_wing; ++next) {
        lookahead -= left;
        const auto segment = options.waypoints[next].position_ned_m -
                             options.waypoints[next - 1].position_ned_m;
        left = std::hypot(segment.x, segment.y);
        if (left < 1e-6) continue;
        if (options.rotor_supported_turn_speed_mps > 0) {
          // A rotor-supported turn can slow below wing speed, but still must
          // enter this ordered vertex's capture region. On short acute legs,
          // the long preview otherwise aims behind that region indefinitely.
          // Keep the first successor's aim inside the same capture geometry;
          // retain the legacy wing-only preview and all passage tolerances.
          const bool tight = options.turn_lateral_acceleration_mps2 <= 0 ||
              PlannedTurn(index,target.speed_mps).speed < options.minimum_wing_turn_speed_mps;
          const double next_distance = tight ? std::min(lookahead, flyby_capture_m*.5) : lookahead;
          aim = target.position_ned_m + segment * (std::min(left, next_distance) / left);
          break;
        }
        aim = options.waypoints[next - 1].position_ned_m +
              segment * std::min(1.0, lookahead / left);
      }
      aim.x -= leg.y/leg_length*traffic_right_m;
      aim.y += leg.x/leg_length*traffic_right_m;
      steering = aim - state.position_ned_m;
      const double forward_speed = (state.linear_velocity_ned_mps.x * leg.x +
                                    state.linear_velocity_ned_mps.y * leg.y) / leg_length;
      // Lead the lateral motion as well as the position. Without this damping
      // the aircraft crosses its lane again after leaving a bend.
      steering.x -= kLateralDampingSeconds *
          (state.linear_velocity_ned_mps.x - forward_speed * leg.x / leg_length);
      steering.y -= kLateralDampingSeconds *
          (state.linear_velocity_ned_mps.y - forward_speed * leg.y / leg_length);
      if (finish_turn || start_turn) {
        steering = TurnDirection(options,finish_turn ? index-1 : index,
            finish_turn ? previous_turn : current_turn,state.position_ned_m,state.linear_velocity_ned_mps,traffic_right_m);
      }
    }
    if (approaching && descent_ready && leg_length > 1.0 && (approach_through || horizontal_range > 80.0)) {
      // Only the active segment and its ordered successor participate. The
      // preview may round a corner, but cannot select a nearby crossing route.
      const double preview = std::clamp(horizontal_speed * 6.0, 35.0, 70.0);
      const double progress = std::clamp(along, 0.0, leg_length);
      Vector3 aim = previous + leg * std::min(1.0, (progress + preview) / leg_length);
      if (approach_through && preview > leg_length - progress) {
        // The preview's equilibrium must remain inside the same passage
        // geometry that permits handoff. A 30%-of-next-leg preview can sit
        // behind an acute corner's 15% incoming capture forever, causing
        // repeated forward/reverse chasing without advancing the route.
        const double next_distance = std::min({outgoing_length * 0.3,
            approach_passage_m * 0.5, preview - (leg_length - progress)});
        aim = target.position_ned_m + outgoing * (next_distance / outgoing_length);
      }
      steering = aim - state.position_ned_m;
      const double forward = (state.linear_velocity_ned_mps.x * leg.x +
                              state.linear_velocity_ned_mps.y * leg.y) / leg_length;
      steering.x -= 1.5 * (state.linear_velocity_ned_mps.x - forward * leg.x / leg_length);
      steering.y -= 1.5 * (state.linear_velocity_ned_mps.y - forward * leg.y / leg_length);
      // A projection past the vertex is not a capture. An interrupted
      // approach can resume beyond even the far end of the next leg. Keep
      // the bounded aim and damping above until the passage check advances
      // the cursor. Following the outgoing direction alone diverges there.
    }
    const double steering_range = std::hypot(steering.x, steering.y);
    // First reach the departure hover without changing yaw. Align there, not
    // against the deck altitude: that used to command repeated descents in the
    // fleet-only branch whenever the initial heading differed from the route.
    double desired_yaw = commanded_yaw;
    if (!vertical && fix_range > 10.0) {
      desired_yaw = std::atan2(steering.y, steering.x);
    }
    if (aligning_at_vertex) desired_yaw = std::atan2(outgoing.y, outgoing.x);
    constexpr double pi = 3.14159265358979323846;
    // Back to a bend it has missed: it brakes on its course first and turns then. With the nose across a fast flow neither the
    // wing nor the rotors hold it.
    if (target.fixed_wing && !vertical && options.rotor_supported_turn_speed_mps > 0 &&
        horizontal_speed > options.rotor_supported_turn_speed_mps + kNoseAcrossMps) {
      const double track = std::atan2(state.linear_velocity_ned_mps.y, state.linear_velocity_ned_mps.x);
      if (std::abs(std::remainder(desired_yaw - track, 2.0 * pi)) > kNoseAcrossRad) desired_yaw = track;
    }
    // Only turn for taxi once settled in the arrival column, with reverse
    // transition complete. Keep the descent altitude until actual yaw settles.
    if (landing && options.landing_yaw_deg && horizontal_range < 0.6 &&
        horizontal_speed < 0.4 && blend < 0.01)
      desired_yaw = *options.landing_yaw_deg * pi / 180.0;
    const double yaw_error =
        std::remainder(desired_yaw - commanded_yaw, 2.0 * pi);
    // The tangent changes sides at consecutive bends. The hover yaw slew
    // alone can turn the wing's velocity command several times faster than
    // the arc was planned for, just as the aircraft levels off. Respect
    // a_lateral = speed * heading_rate while tracking a wing-borne fly-by.
    double yaw_rate = kYawRateRadps;
    if (follow_corridor && fly_through && options.turn_lateral_acceleration_mps2 > 0 &&
        horizontal_speed >= options.minimum_wing_turn_speed_mps) {
      yaw_rate = std::min(yaw_rate, kRegainsTheArc * options.turn_lateral_acceleration_mps2 / horizontal_speed);
    }
    commanded_yaw += std::clamp(yaw_error, -yaw_rate * step_seconds, yaw_rate * step_seconds);
    Vector3 wanted{};
    const double limit = vertical ? 1.5 :
        (approaching ? std::min(tune.approach_horizontal_speed_mps, target.speed_mps) : reverse_for_approach
             ? std::min(tune.reverse_speed_mps, target.speed_mps) : target.speed_mps);
    // The speed from which a slower place ahead is still reached in time: what the brakes take on the way there, less what the
    // way down gives back. Below the speed at which the rotors carry it an aircraft no longer gathers speed on a slope.
    const auto speed_before = [&](double then_mps, double left_m, double altitude_down_m) {
      const double able_mps2 =
          options.coordinate_turn_braking ? tune.approach_brake_mps2 : std::max(tune.approach_brake_mps2, kBrakesOnASlopeMps2);
      const double level = then_mps * then_mps + 2.0 * tune.approach_brake_mps2 * std::max(0.0, left_m);
      const double down = then_mps * then_mps + 2.0 * able_mps2 * std::max(0.0, left_m) -
                          2.0 * kGravityMps2 * std::max(0.0, altitude_down_m - state.position_ned_m.z);
      return std::sqrt(std::min(level, std::max(down, std::max(then_mps * then_mps, reverse_entry_speed * reverse_entry_speed))));
    };
    double horizontal_limit = std::min(
        limit, std::sqrt(2.0 * std::max(1e-3, tune.approach_brake_mps2) * stopping_range));
    if (reverse_for_approach && current_turn.StopsAtVertex())
      horizontal_limit = std::min(horizontal_limit,
          CaptureSpeed(fix_range, tune.approach_brake_mps2, options.horizontal_braking_response_s));
    if (target.fixed_wing && !reverse_for_approach && tune.reverse_brake_span) {
      // Decelerate on the wing before reversing. Requesting multirotor at full
      // cruise speed dumps forward thrust into lift and balloons the aircraft.
      horizontal_limit =
          std::min(horizontal_limit, speed_before(reverse_entry_speed, stopping_range - transition_room, stopping_down_m));
    }
    horizontal_limit = std::min(horizontal_limit, tune.approach_gain * stopping_range);
    const bool terminal_capture = approaching && !approach_through;
    if (terminal_capture) guidance_reason = "approach_path_capture";
    if (index == 0) guidance_reason = "takeoff";
    if (terminal_capture) {
      // v*t + v*v/(2*a) <= remaining distance: a zero-delay braking curve
      // reaches the hover point before the real aircraft finishes slowing.
      const double brake = std::max(1e-3, tune.approach_brake_mps2);
      const double capture_speed = CaptureSpeed(horizontal_range, brake, kCaptureResponseS);
      horizontal_limit = std::min({horizontal_limit, capture_speed,
          std::min(tune.approach_gain, kCaptureGain)*horizontal_range});
    }
    bool prepare_rotor_turn=false, retain_rotor_turn=false;
    double next_rotor_entry = std::numeric_limits<double>::infinity();
    double next_wing_bend = std::numeric_limits<double>::infinity();  // to where its arc begins, 0 within one
    double slowest_in_bend = options.minimum_wing_turn_speed_mps;     // on the wing in that one, over the ground
    const auto bends_on_wing = [&](double distance, const Vector3& before, const Vector3& after) {
      if (distance >= next_wing_bend) return;
      next_wing_bend = distance;
      slowest_in_bend = options.minimum_wing_turn_speed_mps + WindFromBehind(options.wind_mps, {before.x, before.y}, {after.x, after.y});
    };
    if (fly_through && !reverse_for_approach) {
      // Slow before a bend, including one just beyond a short merge segment.
      // Keep a wing-speed margin; the flight-mode controller still owns tilt.
      double distance = std::max(0.0, leg_length - along);
      const double braking_horizon = target.speed_mps * target.speed_mps /
          (2.0 * std::max(1e-3, tune.approach_brake_mps2)) +
          kMaximumPreviewM + kSharpTurnExtraPreviewM;
      for (std::size_t corner = index; corner + 1 < options.waypoints.size() &&
           options.waypoints[corner + 1].fixed_wing && distance < braking_horizon; ++corner) {
        const auto incoming = options.waypoints[corner].position_ned_m -
            (corner ? options.waypoints[corner - 1].position_ned_m : origin_ned_m);
        const auto leaving = options.waypoints[corner + 1].position_ned_m -
                             options.waypoints[corner].position_ned_m;
        const double a = std::hypot(incoming.x, incoming.y), b = std::hypot(leaving.x, leaving.y);
        if (a > 1.0 && b > 1.0) {
          const double angle = std::acos(std::clamp(
              (incoming.x * leaving.x + incoming.y * leaving.y) / (a * b), -1.0, 1.0));
          if (angle > (options.turn_lateral_acceleration_mps2>0 ? .01 : kTurnThresholdRad)) {
            const auto turn = PlannedTurn(corner,target.speed_mps);
            const double turn_speed = turn.speed;
            if (turn.rotor_supported) {
              // Budget the physical reversal before reaching the tight bend.
              // Between nearby tight bends there is no useful time to tilt
              // forward and immediately back again; keep the existing intent.
              next_rotor_entry = std::min(next_rotor_entry, distance - turn.tangent);
              prepare_rotor_turn |= distance<transition_room;
              retain_rotor_turn |= distance<2*transition_room;
            } else if (angle > kBendTakesWingRad) {
              bends_on_wing(std::max(0.0, distance - turn.tangent), incoming, leaving);
            }
            // A rotor-supported turn needs both steering preview and distance
            // to achieve its braking command before crossing the waypoint.
            if (turn.StopsAtVertex()) {
              const double remaining = corner == index ? fix_range : distance;
              horizontal_limit = std::min(horizontal_limit,
                  CaptureSpeed(remaining, tune.approach_brake_mps2, options.horizontal_braking_response_s));
            } else {
              double lead = lookahead_distance + horizontal_speed * options.horizontal_braking_response_s;
              if (turn.rotor_supported)
                lead = std::max(turn.tangent,lookahead_distance) + horizontal_speed * options.horizontal_braking_response_s;
              else if (turn.radius > 0)
                lead = turn.tangent + horizontal_speed * kLateralDampingSeconds;
              horizontal_limit = std::min(horizontal_limit,
                                          speed_before(turn_speed, distance - lead, options.waypoints[corner].position_ned_m.z));
            }
          }
        }
        distance += b;
      }
      // Passing the fly-by bisector is not the end of the physical turn.
      // Keep the corner speed while establishing the outgoing leg, rather
      // than accelerating in the middle of the turn and overshooting its lane.
      if (index > 1 && leg_length > 1.0) {
        const auto incoming = previous - options.waypoints[index - 2].position_ned_m;
        const double length = std::hypot(incoming.x, incoming.y);
        if (length > 1.0) {
          const double angle = std::acos(std::clamp(
              (incoming.x * leg.x + incoming.y * leg.y) / (length * leg_length), -1.0, 1.0));
          if (angle > (options.turn_lateral_acceleration_mps2>0 ? .01 : kTurnThresholdRad)) {
            const auto turn = PlannedTurn(index-1,target.speed_mps);
            const double turn_speed = turn.speed;
            if (!turn.rotor_supported && angle > kBendTakesWingRad && along < turn.tangent) bends_on_wing(0.0, incoming, leg);
            const double recovery_distance = turn.radius>0 ? turn.tangent+horizontal_speed*kLateralDampingSeconds
                : std::min(900.0, horizontal_speed*(7.0+5.0*std::tan(std::min(angle,2.8)*.5)));
            if (!turn.StopsAtVertex())
              horizontal_limit = std::min(horizontal_limit, std::sqrt(turn_speed * turn_speed +
                  2.0 * tune.approach_brake_mps2 * std::max(0.0, along - recovery_distance)));
          }
        }
      }
    }
    if (target.fixed_wing && !reverse_for_approach && traffic_speed_factor < 1.0)
      // A route request can exceed the vehicle's achieved speed. Scaling that
      // request alone can leave a tactical slowdown above the current speed.
      // On its rotors it may be slower still; it does not slow down from its wing to there. In between, the wing has nothing
      // left for a bend and the rotors do not carry it yet: it would fly straight on.
      horizontal_limit =
          std::min(horizontal_limit,
                   std::max(horizontal_speed < tune.wing_stall_mps
                                ? kSlowestOnRotorsMps
                                : std::max(tune.wing_recover_mps + kAboveWingRecoveryMps,
                                           options.minimum_wing_turn_speed_mps + from_behind),
                            std::min(target.speed_mps, horizontal_speed) * traffic_speed_factor));
    if (recovering_missed_turn)
      horizontal_limit = std::min(horizontal_limit, options.rotor_supported_turn_speed_mps);
    if (options.rotor_supported_turn_speed_mps > 0) {
      // Use the route's existing braking intent to request rotor support before
      // a tight turn. Keep hysteresis while accelerating out of it; SimpleFlight
      // still owns transition authority and the actual actuator angles.
      const double wing = options.minimum_wing_turn_speed_mps + from_behind;
      const double rotor = options.rotor_supported_turn_speed_mps;
      const bool coordinated = options.coordinate_turn_braking && target.fixed_wing;
      const bool braking = coordinated && horizontal_limit < wing && horizontal_limit < horizontal_speed;
      // Below its lowest speed for a turn, because it has just begun to fly, or because a slope or the end of its cruise holds it
      // back, the wing has nothing left for a bend. The rotors carry it round.
      const double at_the_bend =
          std::min(horizontal_limit, horizontal_speed + kGainsMps2 * next_wing_bend / std::max(horizontal_speed, 1.0));
      const bool too_slow_for_bend = options.turn_lateral_acceleration_mps2 > 0 && horizontal_speed < slowest_in_bend &&
                                     at_the_bend < slowest_in_bend && next_wing_bend < horizontal_speed * kRotorsUpS;
      // Nor does it take to the wing before its course points along its way, after it was held or has come back to a bend: it
      // would gather speed the way it happens to fly and be carried far off before it can turn.
      const double course = horizontal_speed > kHasCourseMps
                                ? std::atan2(state.linear_velocity_ned_mps.y, state.linear_velocity_ned_mps.x)
                                : actual_yaw;
      const bool faces_elsewhere =
          target.fixed_wing && !vertical && horizontal_speed < wing && steering_range > 1e-6 &&
          std::abs(std::remainder(std::atan2(steering.y, steering.x) - course, 2.0 * pi)) > kFacesElsewhereRad;
      if (faces_elsewhere) horizontal_limit = std::min(horizontal_limit, rotor);
      const bool need_rotors = horizontal_limit < tune.wing_stall_mps || braking || too_slow_for_bend || faces_elsewhere ||
                               (prepare_rotor_turn && horizontal_speed <= reverse_entry_speed);
      bool short_gap = false;
      if (coordinated && (rotor_turn_requested || need_rotors || horizontal_speed <= rotor)) {
        // From a rotor-supported arc, reserve both acceleration to wing speed
        // and braking back to the next arc or the terminal reversal.
        const double twice_brake = 2. * std::max(1e-3, tune.approach_brake_mps2);
        const double accelerate = std::max(0., wing * wing - rotor * rotor) / twice_brake;
        const double slow_for_final = std::max(0., wing * wing - reverse_entry_speed * reverse_entry_speed) /
                                      twice_brake;
        short_gap = next_rotor_entry < 2. * accelerate ||
                    stopping_range < accelerate + slow_for_final + transition_room;
      }
      if (short_gap) horizontal_limit = std::min(horizontal_limit, tune.wing_recover_mps);
      if (need_rotors || short_gap) {
        rotor_turn_requested = true;
      } else if (!retain_rotor_turn && horizontal_limit > tune.wing_recover_mps &&
                 (!coordinated || horizontal_limit > horizontal_speed)) {
        rotor_turn_requested = false;
      }
    }
    if (steering_range > 1e-6) {
      wanted.x = steering.x / steering_range * horizontal_limit;
      wanted.y = steering.y / steering_range * horizontal_limit;
    }
    const double altitude_rate =
        vertical ? (landing ? tune.landing_rate_mps :
                    (leg.z < 0.0 ? std::min(kVerticalLiftRateMps, target.speed_mps) : tune.descent_rate_mps))
                 : (approaching ? tune.descent_rate_mps : tune.climb_rate_mps);
    // The vertical command is acceleration-limited too. Start levelling off
    // with room to shed the climb rate; a pure position gain asked for 8 m/s
    // until only 23 m remained, despite needing at least 64 m to stop at 0.5 m/s2.
    const double altitude_limit = std::min(altitude_rate,
        std::sqrt(2.0 * 0.3 * std::abs(to_target.z)));
    const double altitude_gain = target.fixed_wing && !reverse_for_approach
        ? tune.wing_altitude_gain : tune.approach_gain;
    wanted.z = std::clamp(altitude_gain * to_target.z, -altitude_limit, altitude_limit);
    if (target.fixed_wing && !reverse_for_approach && index > 0 && leg_length > 1.0 && leg.z > 1.0 && to_target.z > 0.0) {
      // Down along the line between the two waypoints, not down to the lower one at once: a dive gathers speed where the next
      // bend wants it gone, and passes below the planned way over the ground in between.
      const double slope = leg.z / leg_length;
      const double above_line = previous.z + slope * std::clamp(along, 0.0, leg_length) - state.position_ned_m.z;
      const double back =
          std::copysign(std::min(altitude_gain * std::abs(above_line), std::sqrt(2.0 * 0.3 * std::abs(above_line))), above_line);
      const bool slowing = horizontal_limit < horizontal_speed;
      wanted.z = std::clamp(slope * horizontal_speed + (slowing ? std::min(back, kCatchUpWhileSlowingMps) : back), 0.0, wanted.z);
    }
    if (options.coordinate_turn_braking && target.fixed_wing && horizontal_speed > reverse_entry_speed &&
        horizontal_limit < options.minimum_wing_turn_speed_mps) {
      // A descending corridor is still a wing leg. Reserve pitch authority
      // for braking at high speed, easing into the normal descent as the
      // kinetic energy falls. Never restrict a climb to the next clearance.
      const double ratio = reverse_entry_speed / horizontal_speed;
      wanted.z = std::min(wanted.z, tune.descent_rate_mps * ratio * ratio);
    }
    if (descending && !vertical && horizontal_range > 1e-6) {
      const double slope_speed =
          std::abs(to_target.z) > 1.0
              ? altitude_limit * horizontal_range / std::abs(to_target.z)
              : horizontal_limit;
      const double tracking_limit = std::min(horizontal_limit, slope_speed);
      wanted.x = steering_range > 1e-6 ? steering.x / steering_range * tracking_limit : 0.0;
      wanted.y = steering_range > 1e-6 ? steering.y / steering_range * tracking_limit : 0.0;
      wanted.z = to_target.z / horizontal_range * tracking_limit;
    }
    if (approaching && descent_ready && leg_length > 1.0) {
      // Work backwards from each remaining G altitude on the supplied route.
      // This can slow a level G before a short steep successor, but must not
      // lower that level segment (or the preceding F corridor) to buy room.
      const double down_rate = std::max(0.1, tune.descent_rate_mps);
      const double response_s = (down_rate - std::clamp(
          state.linear_velocity_ned_mps.z, 0.0, down_rate)) / 0.5 + kCaptureResponseS;
      double distance = std::max(0.0, leg_length - std::clamp(along, 0.0, leg_length));
      const double speed = std::hypot(wanted.x, wanted.y);
      double feasible_speed = speed;
      for (std::size_t next = index; next + 1 < options.waypoints.size(); ++next) {
        const auto& point = options.waypoints[next];
        if (point.fixed_wing) break;
        double segment_length = leg_length;
        if (next > index) {
          const auto segment = point.position_ned_m - options.waypoints[next - 1].position_ned_m;
          segment_length = std::hypot(segment.x, segment.y);
          if (segment_length < 1.0) break;
          distance += segment_length;
        }
        const auto after = options.waypoints[next + 1].position_ned_m - point.position_ned_m;
        const double passage = std::hypot(after.x, after.y) > 1.0
            ? std::min(20.0, segment_length * 0.15) : 0.0;
        const double deficit = point.position_ned_m.z - state.position_ned_m.z;
        if (deficit > 1.0) {
          const double vertical_time = deficit / down_rate + response_s;
          feasible_speed = std::min(feasible_speed, std::max(0.0, distance - passage) / vertical_time);
        }
      }
      if (feasible_speed < speed) {
        const double factor = speed > 1e-9 ? feasible_speed / speed : 0.0;
        wanted.x *= factor;
        wanted.y *= factor;
        guidance_reason = "approach_altitude_adjustment";
        // Extra descent only serves the CURRENT permitted target altitude.
        if (to_target.z > 1.0)
          wanted.z = std::clamp(tune.approach_gain * to_target.z, -altitude_limit, altitude_limit);
      }
    }
    if (reverse_for_approach && target.fixed_wing) guidance_reason = "reverse_transition";
    if (approaching && !descent_ready) {
      if (!approach_hold_down_m) approach_hold_down_m = state.position_ned_m.z;
      // Confirm actual reversal while joining the next leg, not by returning
      // to an already passed vertex and stopping within one metre of it.
      const bool stable = blend < 0.001 && std::abs(observed_tilt_deg) < 1.0 &&
          horizontal_speed <= std::max(tune.reverse_speed_mps, tune.approach_horizontal_speed_mps) + 1.0 &&
          std::abs(state.linear_velocity_ned_mps.z) < 0.5;
      descent_settled_s = stable ? descent_settled_s + step_seconds : 0.0;
      descent_ready = stable && descent_settled_s >= tune.descent_settle_s;
      if (!descent_ready) {
        guidance_reason = "reverse_transition";
        // A zero velocity alone can drift under the real rotor controller.
        // Capture an altitude *goal*, but never return horizontally to a WP.
        wanted.z = std::clamp(tune.approach_gain * (*approach_hold_down_m - state.position_ned_m.z),
                              -tune.descent_rate_mps, tune.descent_rate_mps);
      }
    }
    if (landing) {
      guidance_reason = "final_alignment";
      if (options.landing_yaw_deg) {
        const double heading = *options.landing_yaw_deg * pi / 180.0;
        const bool ready = horizontal_range < 0.3 && horizontal_speed < 0.2 &&
            rotor_ready && std::abs(state.linear_velocity_ned_mps.z) < 0.2 &&
            std::abs(std::remainder(heading - actual_yaw, 2.0 * pi)) < 1.5 * pi / 180.0 &&
            std::abs(std::remainder(heading - commanded_yaw, 2.0 * pi)) < 0.5 * pi / 180.0 &&
            std::abs(state.angular_velocity_body_radps.z) < pi / 180.0;
        if (!landing_aligned) {
          landing_yaw_settled_s = ready ? landing_yaw_settled_s + step_seconds : 0.0;
          landing_aligned = landing_yaw_settled_s >= tune.hover_settle_s;
        }
      } else if (!landing_aligned && horizontal_range < 0.3 &&
                 horizontal_speed < 0.2 && rotor_ready) {
        landing_aligned = true;
      }
      // Stay at the arrival hover height until positioned over the FATO.
      if (!landing_aligned || !rotor_ready || horizontal_range > 1.0) {
        wanted.z = std::clamp(tune.approach_gain * (previous.z - state.position_ned_m.z),
                              -1.0, 1.0);
      } else {
        guidance_reason = "vertical_landing";
        wanted.z = std::clamp(0.25 * std::max(0.0, to_target.z), 0.18,
                              tune.landing_rate_mps);
      }
    }
    // Align actual heading before allowing horizontal acceleration.
    const double alignment =
        std::abs(std::remainder(desired_yaw - actual_yaw, 2.0 * pi));
    if (index == 1 && !departure_aligned) {
      const bool aligned = alignment < 2.0 * pi / 180.0 &&
          std::abs(yaw_error) < 0.5 * pi / 180.0 &&
          std::abs(state.angular_velocity_body_radps.z) < pi / 180.0;
      departure_yaw_settled_s = aligned ? departure_yaw_settled_s + step_seconds : 0.0;
      departure_aligned = departure_yaw_settled_s >= tune.hover_settle_s;
    }
    if (index == 1 && !departure_aligned) {
      guidance_reason = "departure_alignment";
      wanted.x = std::clamp(tune.approach_gain * (previous.x - state.position_ned_m.x), -1.0, 1.0);
      wanted.y = std::clamp(tune.approach_gain * (previous.y - state.position_ned_m.y), -1.0, 1.0);
      wanted.z = std::clamp(tune.approach_gain * (previous.z - state.position_ned_m.z), -1.0, 1.0);
    }
    const auto delta = wanted - commanded_velocity;
    const double flat_delta = std::hypot(delta.x, delta.y);
    // Complete the commanded slowdown during the 12 s actuator reversal,
    // rather than asking a now-vertical rotor to keep the old cruise velocity.
    // That incompatible forward demand couples into the body-axis throttle
    // controller and used to cause a large, unintended climb.
    const double acceleration = reverse_for_approach
        ? std::max(tune.approach_brake_mps2, (reverse_entry_speed - tune.reverse_speed_mps) / 10.0)
        : tune.approach_brake_mps2;
    const double share = flat_delta > 0.0
        ? std::min(1.0, acceleration * step_seconds / flat_delta) : 1.0;
    if (target.fixed_wing && departure_aligned && !reverse_for_approach &&
        !(current_turn.StopsAtVertex() && horizontal_speed < reverse_entry_speed)) {
      // Turning must not blend opposite velocity vectors and accidentally
      // erase airspeed. Slew speed separately and keep its heading coherent
      // with the yaw request. This changes intent, never the observed state.
      const double speed = std::hypot(commanded_velocity.x, commanded_velocity.y);
      const double wanted_speed = std::hypot(wanted.x, wanted.y);
      const double next_speed = speed + std::clamp(wanted_speed - speed,
          -acceleration * step_seconds, acceleration * step_seconds);
      commanded_velocity.x = next_speed * std::cos(commanded_yaw);
      commanded_velocity.y = next_speed * std::sin(commanded_yaw);
    } else {
      commanded_velocity.x += delta.x * share;
      commanded_velocity.y += delta.y * share;
    }
    commanded_velocity.z +=
        std::clamp(delta.z, -0.5 * step_seconds, 0.5 * step_seconds);
    VelocityYawAngleGoalNed goal{.velocity_ned_mps = commanded_velocity,
                                 .yaw_angle_ned_rad = commanded_yaw,
                                 .allow_rotor_tilt_assist = approaching && descent_ready && !vertical &&
                                     (!terminal_capture || horizontal_range > std::max(80.0,
                                         horizontal_speed * tune.reverse_transition_s * 0.5)),
                                 .rotor_supported_turn = fly_through && !current_turn.StopsAtVertex() &&
                                     rotor_turn_requested && !reverse_for_approach &&
                                     !recovering_missed_turn && !wing_lost && departure_aligned};
    // The wing is kept until the aircraft has actually slowed to the speed the
    // rotors take over at, so the reversal is flown rather than ballooned.
    // The rotors take the aircraft back when the wing has stopped flying, and
    // keep it until it is quick enough for the wing to carry it again. An
    // instantaneous test chatters them in and out while it goes on falling.
    if (blend > 0.5 &&
        horizontal_speed < tune.wing_stall_mps &&
        state.linear_velocity_ned_mps.z > kWingSinkMps)
      wing_lost = true;
    else if (horizontal_speed > tune.wing_recover_mps ||
             (blend < 0.001 && std::abs(observed_tilt_deg) < 1.0))
      // Rearm after a completed rotor recovery. Waiting for wing cruise speed
      // while prohibiting the transition could never recover on this model.
      // SimpleFlight still gates the next transition by its measured speed.
      wing_lost = false;
    return {goal, target.fixed_wing && !vertical && !descending && !wing_lost && !rotor_turn_requested &&
                      !reverse_for_approach && (index != 1 || departure_aligned)};
  }
  // A waypoint straight above or below is a hover: the position cascade
  // holds the horizontal place while it climbs, which a velocity goal
  // aimed at a vertical line cannot do steadily.
  const double horizontal = std::hypot(to_target.x, to_target.y);
  if (horizontal < std::max(2.0, target.capture_m * 0.5)) {
    return {PositionYawRateGoalNed{.position_ned_m = target.position_ned_m}};
  }
  // Otherwise aim at it: the controller is asked for the velocity that
  // closes the range, and slows inside it so the capture is not a
  // fly-through. Fixed wing is requested where the plan cruises, which
  // is what tilts the rotors forward.
  const double wanted = std::min(target.speed_mps, std::max(3.0, range * 0.5));
  const Vector3 direction{to_target.x / range, to_target.y / range,
                          to_target.z / range};
  VelocityYawAngleGoalNed goal;
  goal.velocity_ned_mps = direction * wanted;
  goal.yaw_angle_ned_rad = std::atan2(to_target.y, to_target.x);
  return {goal, target.fixed_wing};
}

}  // namespace aerodt::solutions::aam::mission

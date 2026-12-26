#include "aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"

#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

// What a KP-2 flight asks of its controller in each step: what the sticks mean on the wing, the test procedures over the field,
// and the turn into the wind of an aircraft that hovers by itself.

namespace aerodt::solutions::aam::flight_simulation {

using engine::control::FlightHandling;
using engine::runtime::FlightRegime;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;

namespace {

constexpr double kStandardGravity = 9.80665;
constexpr double kFloorOnWingM = 4.0;
constexpr double kStickAtRest = .001;

[[nodiscard]] FlightHandling HandlingOf(PilotMode mode) {
  switch (mode) {
    case PilotMode::kCinema:
      return FlightHandling::kCinema;
    case PilotMode::kSport:
      return FlightHandling::kSport;
    default:
      return FlightHandling::kNormal;
  }
}

}  // namespace

void VdtFlight::RequestHover() {
  DroneFlight::RequestHover();
  kp2_->Controller().request.manual_tilt_deg.reset();
}

VdtFlight::Command VdtFlight::PilotVelocity(const State& state) {
  Command command = SteeredVelocity(state, controls_.right);
  if (!cruise_requested_) return command;
  const Observation& seen = SeenIn(state);
  const auto& limits = kp2_->Controller().Handling(HandlingOf(mode_));
  // Scale the range-limited horizontal input into a cruise airspeed offset.
  const double offset_limit = controls_.forward >= 0 ? limits.speed_up_mps : limits.speed_down_mps;
  const double speed_scale = Quotient(offset_limit, LimitsOf(mode_).horizontal * profile_.speed_mps.Value());
  // Blend rotorcraft climb authority into a flight-path angle as the wings take over. The tilt is measured from horizontal.
  const double wing = MaxOf(0.0, MinOf(1.0, (25 - seen.front_tilt_deg) / 20));
  const double angle = controls_.climb >= 0 ? limits.climb_angle_deg : limits.descent_angle_deg;
  const double wing_climb = seen.aero.airspeed_mps * std::sin(Radians(angle) * controls_.climb);
  double climb = command.climb_mps;
  climb += wing * (wing_climb - climb);
  // Reserve braking distance as a fast climb or descent approaches the field limits, and two seconds of measured motion for the
  // pitch response before braking.
  double room = climb >= 0 ? ceiling_m_ - state.altitude_m - 2 * MaxOf(0.0, state.climb_mps)
                           : state.altitude_m - kFloorOnWingM - 2 * MaxOf(0.0, -state.climb_mps);
  room = MaxOf(0.0, room);
  const double vertical_limit = MinOf(0.4 * room, std::sqrt(3.0 * room));
  climb = MaxOf(-vertical_limit, MinOf(vertical_limit, climb));
  return {command.north_mps * speed_scale, command.east_mps * speed_scale, climb, command.yaw_rate_deg_s};
}

// ---- the test procedures ------------------------------------------------------------------------------------------------

VdtFlight::Command VdtFlight::ProcedureCommand(const State& state) {
  const Observation& seen = SeenIn(state);
  const bool pilot_landing = phase_ == FlightPhase::kLanding && CanResumeManual(state);
  const bool by_hand = !armed_test_ && (phase_ == FlightPhase::kFlying || pilot_landing);
  auto& controller = kp2_->Controller();
  auto& guidance = controller.Transition().guidance;
  guidance.handling = HandlingOf(mode_);
  guidance.pilot_vertical = by_hand && std::fabs(controls_.climb) > kStickAtRest;
  guidance.pilot_lateral = by_hand && std::fabs(controls_.right) > kStickAtRest;
  guidance.pilot_forward = by_hand ? controls_.forward : 0.0;
  guidance.route_height_m.reset();
  controller.request.wind_tilt_deg = 0.0;
  controller.request.handling.reset();
  controller.request.pilot_pedal.reset();
  if (by_hand) controller.request.handling = HandlingOf(mode_);
  if (by_hand && cruise_requested_) controller.request.pilot_pedal = LimitsOf(mode_).yaw * controls_.yaw;
  if (!armed_test_) return DroneFlight::Guidance(state);
  if (mission_.route) return RouteCommand(state);

  const double now = state.time_s;
  switch (stage_) {
    case TestStage::kClimb: {
      const Command command = DroneFlight::Guidance(state);
      if (phase_ != FlightPhase::kFlying) return command;
      Enter(TestStage::kHover, now);
      return {};
    }
    case TestStage::kHover:
      if (!Steady(std::fabs(state.climb_mps) < 0.25, now, 2.0)) break;
      if (mission_.id == "step") {
        metrics_ = {};
        metrics_.step.emplace();
        Enter(TestStage::kStep, now);
      } else {
        kp2_->SetCruise(true);
        cruise_requested_ = true;
        Enter(TestStage::kConversion, now);
      }
      break;
    case TestStage::kStep:
      if (now - stage_start_s_ < 6) return {.climb_mps = 1.0};
      Enter(TestStage::kRecover, now);
      break;
    case TestStage::kConversion:
      if (seen.regime == FlightRegime::kCruise && seen.aero.airspeed_mps >= 0.92 * CruiseMps()) Enter(TestStage::kCruise, now);
      break;
    case TestStage::kCruise: {
      const double weight_n = profile_.mass_kg.Value() * kStandardGravity;
      const bool on_wing =
          seen.front_tilt_deg < 5 && std::fabs(state.climb_mps) < 1 &&
          seen.aero.lift_n > 0.6 * profile_.mass_kg.Value() * kStandardGravity;
      if (!Steady(on_wing, now, 6.0)) break;
      metrics_.cruise = {.airspeed_mps = seen.aero.airspeed_mps,
                         .tilt_deg = seen.front_tilt_deg,
                         .load_fraction = Quotient(seen.aero.lift_n, weight_n)};
      RequestHover();
      Enter(TestStage::kRecover, now);
      break;
    }
    case TestStage::kRecover:
      if (Steady(seen.front_tilt_deg > 89.5 && Hypot(state.north_mps, state.east_mps) < 0.45 &&
                     std::fabs(state.climb_mps) < 0.25,
                 now, 2.0)) {
        phase_ = FlightPhase::kLanding;
        Enter(TestStage::kLand, now);
      }
      break;
    default:
      break;
  }
  return stage_ == TestStage::kLand ? DroneFlight::Guidance(state) : Command{};
}

// ---- into the wind ------------------------------------------------------------------------------------------------------

VdtFlight::Command VdtFlight::Guidance(const State& state) {
  if (armed_test_ && stage_ == TestStage::kLand) WatchRolloutGust(state.altitude_m, SeenIn(state).wind.ned_mps[2]);
  const Command command = ProcedureCommand(state);
  if (veering_approach_ != nullptr && armed_test_ && stage_ == TestStage::kLand) return command;
  return AlignedInWind(state, command);
}

VdtFlight::Command VdtFlight::AlignedInWind(const State& state, const Command& command) {
  const bool landing = phase_ == FlightPhase::kLanding || phase_ == FlightPhase::kReturnDescend;
  // At an idle hover stick, weathercock in high wind to preserve altitude. Any pilot yaw or translation immediately takes
  // authority again.
  const bool idle_hover = phase_ == FlightPhase::kFlying && !cruise_requested_ && !armed_test_ && controls_.forward == 0.0 &&
                          controls_.right == 0.0 && controls_.yaw == 0.0;
  const bool assisted =
      idle_hover || phase_ == FlightPhase::kTakeoff || phase_ == FlightPhase::kReturnClimb ||
      phase_ == FlightPhase::kReturnTravel ||
      (armed_test_ && (stage_ == TestStage::kClimb || stage_ == TestStage::kHover || stage_ == TestStage::kStep ||
                       stage_ == TestStage::kRecover));
  if (!(assisted || landing) || state.grounded) return command;

  const Observation& seen = SeenIn(state);
  const auto& law = kp2_->Controller().Profile();
  const auto& wind = kp2_->WindSetting();
  const double speed = Hypot(seen.wind.ned_mps[0], seen.wind.ned_mps[1]);
  const double mean_speed = Hypot(wind.base_mps[0], wind.base_mps[1]);
  const double groundspeed = Hypot(state.north_mps, state.east_mps);
  const bool to_destination = armed_test_ && mission_.route;
  const bool veering_final = to_destination && wind.profile == "veer" && mean_speed > law.hover_trim_groundspeed_mps;
  bool vertical = seen.front_tilt_deg >= 87;
  const bool gust_approach = landing && wind.profile != "steady" && vertical &&
                             (veering_final || mean_speed > 0.35 * law.values.cruise_mps.value());
  const bool aligning = speed >= handling_.alignment_cruise_fraction * profile_.speed_mps.Value() && seen.front_tilt_deg > 60 &&
                        groundspeed < 7;
  if (landing && !vertical && law.rotor_crossflow && law.rotor_crossflow->hover_yaw) {
    // A one-sided turn from the vertical stop still needs the hover heading command. The mean angle alone would interrupt the
    // turn.
    const auto [left, right] = seen.tilt_from_vertical_deg;
    const double less = MinOf(left, right), more = left < right ? right : left;
    vertical = less <= .01 && more <= law.rotor_crossflow->hover_yaw->max_tilt_deg + .01 &&
               seen.control.report.tilt.tilt_deg <= .01;
  }
  const bool landing_hover = landing && speed >= law.landing_alignment_wind_mps && vertical && groundspeed <= 1;
  if (!(aligning || landing_hover || gust_approach)) return command;

  // Unload the broadside of the wing during automatic low-speed flight. On final also align the unbraked wheels before
  // descending.
  const bool on_mean = to_destination && landing && !veering_final && mean_speed >= law.landing_alignment_wind_mps;
  const auto& felt = on_mean ? wind.base_mps : seen.wind.ned_mps;
  const double into_wind = IntoWindDeg(felt[0], felt[1]);
  const double heading_error = std::fabs(std::remainder(into_wind - state.heading_deg, 360.0));
  Command aligned = command;
  aligned.yaw_rate_deg_s =
      MaxOf(-24.0, MinOf(24.0, 1.2 * std::remainder(into_wind - seen.control.report.heading_deg, 360.0)));
  if (gust_approach) return FlareInGusts(state, aligned, heading_error);
  if (landing_hover && heading_error > 12) aligned.climb_mps = 0.0;
  return aligned;
}

VdtFlight::Command VdtFlight::FlareInGusts(const State& state, const Command& command, double heading_error_deg) {
  const Observation& seen = SeenIn(state);
  const auto& law = kp2_->Controller().Profile();
  const auto& wind = kp2_->WindSetting();
  const auto& gust = seen.wind.ned_mps;
  const double speed = Hypot(gust[0], gust[1]);
  const double mean_speed = Hypot(wind.base_mps[0], wind.base_mps[1]);
  const bool destination = armed_test_ && mission_.route;
  const bool veering = wind.profile == "veer";
  LevelVelocity velocity{command.north_mps, command.east_mps};
  double yaw = command.yaw_rate_deg_s;

  const LevelOffset to_pad = destination ? ToPad(state) : LevelOffset{-state.north_m, -state.east_m};
  const double pad_distance = to_pad.DistanceM();
  const bool over_pad = !(destination || phase_ == FlightPhase::kReturnDescend) || pad_distance <= 1;
  if (!over_pad) {
    const double correction = MinOf(0.68, 5.5 / pad_distance);
    velocity = {to_pad.north_m * correction, to_pad.east_m * correction};
  }
  const double flare_speed = mean_speed * (veering ? 1.05 : 1.12);
  bool stable = over_pad && Hypot(state.north_mps, state.east_mps) < 0.4 && heading_error_deg < 12 && speed <= flare_speed &&
                std::fabs(seen.rates_deg_s[2]) < 10;
  // Hold a fixed clearance through a gust. The lighter aircraft needs more recovery height as its wind speed approaches cruise
  // speed.
  double clearance = 2.0;
  if (veering) clearance += MaxOf(0.0, mean_speed - 0.4 * law.values.cruise_mps.value()) * 1.1;
  const double height = state.altitude_m;
  if (destination && turbulence_flare_ != nullptr) {
    // Leave room for the observed crosswind on the unbraked gear, still relative to the surveyed centre of the pad.
    if (over_pad) {
      velocity = FlareVelocity(velocity, turbulence_flare_->local_wind ? gust : wind.base_mps, height, turbulence_flare_->trim);
    }
    if (const auto& assist = turbulence_flare_->yaw_assist) {
      yaw = FlareYawRate(yaw, speed, IntoWindDeg(gust[0], gust[1]), seen.control.report.heading_deg, *assist);
    }
  }
  if (destination && veering && mean_speed > law.hover_trim_groundspeed_mps && !flare_released_) {
    // Settle above the pad, then take the start of a lull. Touching down late in a lull can expose the unbraked wheels to the
    // next broadside gust before they are parked.
    if (height <= clearance + .3) {
      if (!flare_wait_start_s_) flare_wait_start_s_ = state.time_s;
      flare_saw_gust_ = flare_saw_gust_ || speed > flare_speed;
      flare_released_ = stable && std::fabs(state.climb_mps) < .3 &&
                        (flare_saw_gust_ || state.time_s - *flare_wait_start_s_ >= 15.0);
    }
    stable = flare_released_;
  }
  const double climb = stable ? -MaxOf(0.24, MinOf(1.4, 0.65 * height))
                              : MaxOf(-1.4, MinOf(2.0, 0.65 * (clearance - height)));
  return {velocity.north_mps, velocity.east_mps, climb, yaw};
}

}  // namespace aerodt::solutions::aam::flight_simulation

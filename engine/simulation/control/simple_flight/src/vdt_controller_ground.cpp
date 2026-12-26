#include <cmath>
#include <optional>

#include "vdt_controller_step.hpp"

// The control law on the wheels: the rotors after a touchdown, and the tail that holds the aircraft in the wind.

namespace aerodt::engine::control {

using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using models::Limit;

RotorValues Kp2Controller::GroundThrusts(const Kp2Feedback& feedback, double dt_s) {
  const double weight = aircraft_->mass_kg * kGravity;
  const double friction = aircraft_->gear_friction;
  const auto& [x, y, z] = feedback.aero_force_n;
  if (memory.ground_spool) {
    memory.ground_spool->age_s += dt_s;
  } else {
    const double total = foundation::numeric::Sum(actuation.thrusts_n);
    if (total <= 0.0) return {};
    double ceiling = kGroundLoadShare * weight;
    double down = 0.0;
    if (friction > 0.0) {
      // Leave the gear enough normal load for wind drag and the remaining ground speed. The contact model supplies the
      // actual forces, including any slip, as the drives spool down.
      const double roll = feedback.attitude_rad.x, pitch = feedback.attitude_rad.y;
      down = std::cos(pitch) * (y * std::sin(roll) + z * std::cos(roll)) - x * std::sin(pitch);
      const double drag = std::sqrt(MaxOf(0.0, x * x + y * y + z * z - down * down));
      const double rolling = Hypot(feedback.north_mps, feedback.east_mps);
      const double load = (drag + aircraft_->mass_kg * rolling / kGroundLowerS) / friction;
      ceiling = MinOf(ceiling, MaxOf(kGroundIdleShare * weight, weight + down - load));
    }
    const double share = MinOf(1.0, ceiling / total);
    GroundSpool& spool = memory.ground_spool.emplace();
    spool.lift_share = -down / weight;
    for (std::size_t i = 0; i < kRotorCount; ++i) spool.start_n[i] = actuation.thrusts_n[i] * share;
    spool.idle_n = kGroundIdleShare * weight / 4;
  }

  GroundSpool& spool = *memory.ground_spool;
  if (spool.age_s >= kGroundLowerS + kGroundIdleS) return {};
  const double lowered = SmoothProgress(spool.age_s / kGroundLowerS);
  RotorValues thrusts;
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    thrusts[i] = spool.age_s < kGroundLowerS ? spool.start_n[i] + (spool.idle_n - spool.start_n[i]) * lowered : spool.idle_n;
  }
  const std::optional<double> floor = request.rollout_trim ? request.rollout_trim->idle_floor_ratio : std::nullopt;
  if (!floor || friction <= 0.0) return thrusts;

  // For a near-level rollout, reserve normal load for aerodynamic drag and slowing the aircraft. Keep the lowest idle
  // request until the next takeoff so a lull cannot spool the rotors back up.
  const double drag =
      Hypot(x, y) + aircraft_->mass_kg * Hypot(feedback.north_mps, feedback.east_mps) / kGroundLowerS;
  const double available = weight + z - drag / friction;
  const double ratio = Limit(available / (4.0 * spool.idle_n), *floor, spool.idle_ratio.value_or(1.0));
  spool.idle_ratio = ratio;
  const double scale = 1.0 - (1.0 - ratio) * lowered;
  for (double& thrust : thrusts) thrust *= scale;
  return thrusts;
}

void Kp2Controller::StayOnWheels(Step& step) {
  const Kp2Feedback& s = step.feedback;
  memory.heading_rad = s.attitude_rad.z;
  memory.altitude_goal_m.reset();
  memory.hold_position_m.reset();
  memory.tilt_deg = 0.0;
  request.cruise = false;
  request.manual_tilt_deg.reset();
  request.wind_tilt_deg = 0.0;
  actuation.front_tilts_deg = nacelles_.Plan(s.front_tilts_deg, {0.0, 0.0}, tuning_.gains.tilt_rate_deg_s, step.dt_s);
  actuation.rear_duty_limit = 1.0;
  memory.rear_restart_s.reset();
  memory.returning_to_hover = false;
  memory.post_conversion_hover = false;
  transition_->Update(step.motion, false, std::nullopt, step.speeds, step.dt_s);
  memory.turn_accel_mps2 = 0.0;
  actuation.thrusts_n = GroundThrusts(s, step.dt_s);
  actuation.surfaces = {};
  memory.shaping = {};
  if (profile_.ground_roll_rate_gain_s && s.dynamic_pressure_pa > 1.0) actuation.surfaces = SteerOnWheels(step);

  report_ = ControlReport{.preset = preset_name_,
                          .heading_deg = foundation::numeric::FloorModulo(Degrees(s.attitude_rad.z), 360.0)};
}

SurfaceValues Kp2Controller::SteerOnWheels(const Step& step) const {
  // The unbraked gear supports the weight. Dampen wheel-load transfer and use aerodynamic yaw authority to face a strong
  // changing wind.
  const Kp2Feedback& s = step.feedback;
  const models::Kp2AircraftModel& m = *aircraft_;
  constexpr auto kSide = static_cast<std::size_t>(models::AeroAxis::kSide);
  constexpr auto kRoll = static_cast<std::size_t>(models::AeroAxis::kRoll);
  constexpr auto kYaw = static_cast<std::size_t>(models::AeroAxis::kYaw);
  const auto& [aileron_slopes, left_slopes, right_slopes] = slopes_;
  const double pressure_force = s.dynamic_pressure_pa * m.wing_area_m2;
  auto [aileron, left, right] = s.surfaces;
  aileron -= Quotient(s.aero_moment_nm.x, pressure_force * m.span_m * aileron_slopes[kRoll]);
  // Bound the feedback moment as the aileron gains authority in wind.
  double roll_damping = *profile_.ground_roll_rate_gain_s;
  if (const auto& reference = profile_.ground_roll_gain_qbar_pa; reference && s.dynamic_pressure_pa > *reference) {
    roll_damping *= *reference / s.dynamic_pressure_pa;
  }
  aileron += roll_damping * s.rates_radps.x;

  double tail = (left - right) / 2;
  double pitch_trim = 0.0;
  const auto& [wind_north, wind_east, wind_down] = s.wind_mps;
  const double wind_speed = Hypot(wind_north, wind_east);
  const double align_speed = profile_.landing_alignment_wind_mps;
  const bool landed = memory.ground_spool.has_value();
  const GroundWindTrim* const trim =
      landed ? (request.rollout_trim ? &*request.rollout_trim : nullptr)
             : (profile_.ground_wind_trim ? &*profile_.ground_wind_trim : nullptr);
  const double fade = trim && landed ? trim->side_trim_fade_mps : 0.0;

  if (wind_speed >= align_speed) {
    tail -= Quotient(s.aero_moment_nm.z, pressure_force * m.span_m * (left_slopes[kYaw] - right_slopes[kYaw]));
    double wind_error = ShortestTurn(std::atan2(-wind_east, -wind_north) - s.attitude_rad.z);
    double heading_gain = profile_.ground_wind_heading_gain;
    // Before launch, lower the nose as a strong headwind unloads the mains. During spool-down use the plant's separate trim,
    // applied only in a measured updraft.
    if (trim && landed) {
      pitch_trim = trim->tail_norm * trim->wind_mps.Share(s.forward_mps);
      pitch_trim *= SmoothProgress(Quotient(-wind_down, trim->full_updraft_mps));
    } else if (trim && trim->preflight) {
      pitch_trim = trim->preflight->tail_norm * trim->preflight->airspeed_mps.Share(s.forward_mps);
    }
    if (trim && landed) {
      // Keep the departure's full steering authority. As the rotors spool down after landing, chasing each gust with full
      // tail travel rocks the wheels.
      const double share = trim->wind_mps.Share(Hypot(step.wind_north_mps, step.wind_east_mps));
      heading_gain = trim->low_gain + share * (heading_gain - trim->low_gain);
      // A wing still carrying weight at touchdown leaves less friction for a crosswind. Hold that load estimate as the gear
      // settles so each bounce cannot switch gains.
      const FadeWindow unloading{trim->unload_start, trim->unload_full};
      const double correction = (1.0 - share) * unloading.Share(memory.ground_spool->lift_share);
      heading_gain += correction * (trim->unloaded_gain - trim->low_gain);
      wind_error -= correction * trim->yaw_damping_s * s.rates_radps.z;
      // After spool-down a crosswind can still exhaust the lateral grip. Blend in steering with speed so small gusts at the
      // alignment threshold do not rock the gear.
      if (trim->realignment) {
        const double turn_in = trim->realignment->error_deg.Share(std::abs(Degrees(wind_error)));
        const double authority = FadeWindow{align_speed, trim->realignment->full_wind_mps}.Share(wind_speed);
        heading_gain = MaxOf(heading_gain, trim->unloaded_gain * turn_in * authority);
      }
      if (trim->crossload && m.gear_friction > 0.0) {
        // On a near-level rollout, drag and side force draw on the same tire grip. Wing lift reduces its normal load. Actual
        // contact forces still come from the plant.
        const GroundWindTrim::Crossload& steer = *trim->crossload;
        const double weight = m.mass_kg * kGravity;
        const auto& [fx, fy, fz] = s.aero_force_n;
        const double normal = MaxOf(0.1 * weight, weight + fz);
        // With full headwind steering, drag alone must not engage the crosswind damper as well. The normal-load budget in
        // GroundThrusts still includes all drag, even with lateral trim.
        const double force = steer.lateral_only ? std::abs(fy) : Hypot((1.0 - share) * fx, fy);
        const double assist = steer.friction_share.Share(force / (m.gear_friction * normal));
        heading_gain = MaxOf(heading_gain, steer.heading_gain * assist);
        wind_error -= steer.yaw_damping_s * assist * s.rates_radps.z;
      }
    }
    tail -= heading_gain * wind_error;
  }
  if (wind_speed < align_speed + fade) {
    // The opposing side-force and yaw corrections can each saturate. Blend their attainable commands at handover.
    const double side =
        (left - right) / 2 - Quotient(s.aero_force_n.y, pressure_force * (left_slopes[kSide] - right_slopes[kSide]));
    if (wind_speed < align_speed) {
      tail = side;
    } else {
      const double blend = SmoothProgress((wind_speed - align_speed) / fade);
      tail = (1.0 - blend) * Limit(side, -1.0, 1.0) + blend * Limit(tail, -1.0, 1.0);
    }
  }
  tail = Limit(tail, -1.0, 1.0);
  return {Limit(aileron, -1.0, 1.0), Limit(pitch_trim + tail, -1.0, 1.0), Limit(pitch_trim - tail, -1.0, 1.0)};
}

}  // namespace aerodt::engine::control

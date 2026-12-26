#include "aerodt/engine/live_twin/uam/ground_sensor_constraints.hpp"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <string_view>
#include <utility>

#include "aerodt/engine/live_twin/uam/sensor_covariance.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin::uam {
namespace {

using contracts::SensorPosterior;
using foundation::geodesy::FromEcef;
using foundation::geodesy::ToEcef;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::Sum;

[[nodiscard]] Vector Total(const Vector& a, const Vector& b) { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
[[nodiscard]] Vector Difference(const Vector& a, const Vector& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }

[[nodiscard]] bool OnGround(std::string_view phase) {
  return phase == "parked" || phase == "charge" || phase == "gate_in" || phase == "gate_out";
}

void Release(SensorPosterior& state) {
  state.stationary_since.reset();
  state.stationary_position.reset();
  state.stationary_attitude.reset();
  state.stationary_motion_count = 0;
  state.stationary_motion_time = -1.0;
}

// Whether the attitude left the one it was held at by more than its own uncertainty explains. The first angle that did
// decides, and the variance of the others is not looked at.
[[nodiscard]] bool Turned(const Vector& angles, const Vector& held, const contracts::AhrsReading::Variance& variance,
                          const models::GroundConstraints& limits) {
  for (std::size_t i = 0; i < 3; ++i) {
    const double turn = std::abs(FloorModulo(angles[i] - held[i] + 180, 360.0) - 180);
    const double sigma = std::sqrt(2 * MaxOf(0, variance[i].value()));  // of the difference of two attitudes
    if (turn > MaxOf(limits.attitude_gate_deg, limits.attitude_gate_sigma * sigma)) return true;
  }
  return false;
}

}  // namespace

GroundConstraint Constrain(SensorPosterior state, const SensorPosterior* old, const contracts::ReceivedSensors& received,
                           double target_time, bool enabled, const models::AlignmentModel& model) {
  const models::GroundConstraints& limits = model.ground_constraints;
  const auto& gnss = received.readings.gnss;
  const auto& ahrs = received.readings.ahrs;
  const auto& imu = received.readings.imu;
  const auto& vehicle = received.readings.vehicle;
  const double offset = received.clock_offset_s;
  const auto recent = [&](const auto& reading, double limit) {
    if (!reading) return false;
    const double age = target_time - reading->sample_time - offset;
    return -.05 <= age && age <= limit;
  };
  const auto all_recent = [&](double limit) {
    return recent(gnss, limit) && recent(vehicle, limit) && recent(imu, limit) && recent(ahrs, limit);
  };
  bool surface = false;
  const auto released = [&] {
    Release(state);
    return GroundConstraint{std::move(state), false, surface};
  };

  const std::string_view phase = vehicle && vehicle->flight_phase ? *vehicle->flight_phase : std::string_view();
  const bool contact = enabled && vehicle && vehicle->grounded && OnGround(phase);
  if (contact && received.deck_altitude_m && recent(vehicle, limits.hold_grace_s) && recent(gnss, limits.hold_grace_s)) {
    const auto place = FromEcef(Total(state.anchor, Expand(state.position, state.axes)));
    if (std::abs(place.altitude_m - *received.deck_altitude_m) <= limits.surface_gate_m) {
      const Vector on_deck = ToEcef(place.latitude_deg, place.longitude_deg, *received.deck_altitude_m);
      state.position = Project(Difference(on_deck, state.anchor), state.axes);
      state.velocity[2] = 0.0;
      surface = true;
    }
  }
  const bool declared_stop = phase == "parked" || phase == "charge" || received.ground_waiting;
  const bool held = old && old->stationary_position && state.time - old->time <= model.expiry_seconds;
  // Losing freshness is not evidence of movement. Once captured, preserve the last stop reference through an outage until
  // the entity's normal expiry. Cold acquisition still needs the shorter lease; neither extends sample timestamps or
  // reports a fresh stationary solution during the outage.
  const double lease = held ? model.expiry_seconds : limits.hold_grace_s;
  if (!contact || !declared_stop || !all_recent(lease)) return released();
  const Vector& rates = imu->angular_rate_radps;
  if (Hypot(rates[0], rates[1], rates[2]) >= limits.max_angular_rate_radps) return released();
  const Vector& velocity = gnss->velocity_ned_mps;
  const double speed = Hypot(velocity[0], velocity[1], velocity[2]);
  const double speed_limit = held ? limits.release_speed_mps : limits.acquire_speed_mps;
  // A credible speed releases immediately. A rejected fix needs corroboration.
  const bool rejected = state.outcome == "outlier_rejected";
  if ((speed >= speed_limit && !(held && rejected)) || (!held && rejected)) return released();

  const Vector angles{ahrs->heading_deg, ahrs->pitch_deg, ahrs->roll_deg};
  std::int64_t count = 0;
  double motion_time = -1.0;
  if (held) {
    const Vector fix = ToEcef(gnss->latitude_deg, gnss->longitude_deg, gnss->altitude_ellipsoid_m);
    const Vector z = Project(Difference(fix, state.anchor), state.axes);
    const Vector& variance = gnss->position_variance_ned_m2;
    const double radius =
        MaxOf(limits.minimum_position_gate_m, limits.position_gate_sigma * std::sqrt(Sum({variance[0], variance[1]})));
    const Vector& stop = *old->stationary_position;
    const bool moved = Hypot(z[0] - stop[0], z[1] - stop[1]) > radius;
    const bool turned =
        old->stationary_attitude && Turned(angles, *old->stationary_attitude, ahrs->attitude_variance_deg2, limits);
    if (moved || turned || rejected) {
      // Distinct sensor observations, never repeated World/HTTP ticks. Sustained disagreement overrides a stuck onboard
      // parked report.
      motion_time = (moved || rejected ? gnss->sample_time : ahrs->sample_time) + offset;
      count = old->stationary_motion_count + (motion_time > old->stationary_motion_time + 1e-6 ? 1 : 0);
      if (count >= limits.motion_confirm_samples) return released();
    }
  }
  // Freeze the first consistent candidate during confirmation as well.
  const double since = held ? old->stationary_since.value() : state.time;
  if (held) state.position = *old->stationary_position;
  if (held) state.attitude = old->stationary_attitude;
  if (!state.attitude) {
    // Cold connection with delayed AHRS: disclose the true sample age, rather than inventing north/level while awaiting a
    // fresh packet.
    state.attitude = Vector{FloorModulo(angles[0], 360.0), angles[1], angles[2]};
    state.attitude_time = state.seen_attitude = ahrs->sample_time + offset;
  }
  // Holding is not an independent measurement; never collapse uncertainty.
  for (std::size_t i = 0; i < 3; ++i) {
    const double before = old ? old->covariance[i][0] : state.covariance[i][0];
    state.covariance[i] = {MaxOf(state.covariance[i][0], before), 0.0, MaxOf(state.covariance[i][2], .001)};
  }
  state.velocity = {0.0, 0.0, 0.0};
  state.stationary_since = since;
  state.stationary_position = state.position;
  state.stationary_attitude = state.attitude;
  state.stationary_motion_count = count;
  state.stationary_motion_time = motion_time;
  const bool confirmed = state.time - since >= limits.acquire_seconds && all_recent(limits.max_sample_age_s);
  return {std::move(state), confirmed, surface};
}

}  // namespace aerodt::engine::live_twin::uam

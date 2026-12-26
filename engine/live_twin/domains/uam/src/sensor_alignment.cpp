#include "aerodt/engine/live_twin/uam/sensor_alignment.hpp"

#include <cmath>
#include <cstddef>
#include <utility>
#include <vector>

#include "aerodt/engine/live_twin/uam/ground_sensor_constraints.hpp"
#include "aerodt/engine/live_twin/uam/uam_sensor_calibration.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin::uam {
namespace {

using contracts::ReceivedSensors;
using contracts::SensorPosterior;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::Power;
using foundation::numeric::Sum;
using foundation::records::Number;
using models::AlignmentSettings;

constexpr const char* kFiltered = "filtered";
constexpr const char* kAligned = "aligned";
constexpr const char* kReacquired = "reacquired";
constexpr const char* kOutlierRejected = "outlier_rejected";
constexpr double kFastestMps = 120.0;  // no aircraft of this kind flies faster

// What the live stream shows of a time that cannot be negative: a whole 0 when nothing has passed.
[[nodiscard]] Number AtLeastZero(Number value) { return value > 0 ? value : Number(0); }

[[nodiscard]] double Separation(const Vector& a, const Vector& b) {
  return std::sqrt(Sum({Power(a[0] - b[0], 2), Power(a[1] - b[1], 2), Power(a[2] - b[2], 2)}));
}

[[nodiscard]] double Length(const Vector& vector) { return Hypot(vector[0], vector[1], vector[2]); }

[[nodiscard]] Vector FromAnchor(const SensorPosterior& state, const Vector& position) {
  const Vector offset = Expand(position, state.axes);
  return {state.anchor[0] + offset[0], state.anchor[1] + offset[1], state.anchor[2] + offset[2]};
}

// The emulator's own clock, when the fix carries a time of it.
[[nodiscard]] std::optional<double> MotionTime(const contracts::GnssReading& gnss) {
  const std::optional<double>& time = gnss.sample_monotonic_s;
  return time && std::isfinite(*time) && *time >= 0 ? time : std::nullopt;
}

// Emulated physics may run slower than wall time under host overload. Sensor velocity is per physics second; do not treat
// a scheduling pause as seconds of unobserved flight when testing a new GNSS innovation.
[[nodiscard]] double MotionDelta(std::optional<double> current, std::optional<double> previous, double utc_delta) {
  if (!current || !previous) return utc_delta;
  const double delta = *current - *previous;
  return 0 < delta && delta <= MaxOf(.05, utc_delta * 2) ? delta : utc_delta;
}

// Translates time coordinates, never counts a held sensor as another fix.
[[nodiscard]] SensorPosterior AlignClock(SensorPosterior state, double offset) {
  const double delta = offset - state.clock_offset_s;
  if (delta == 0) return state;
  state.time += delta;
  state.seen_gnss += delta;
  for (double* const time : {&state.attitude_time, &state.seen_attitude, &state.stationary_motion_time}) {
    if (*time >= 0) *time += delta;
  }
  if (state.candidate) state.candidate_time += delta;
  if (state.stationary_since) *state.stationary_since += delta;
  state.clock_offset_s = offset;
  return state;
}

// The settings and the calibration a state was made with, each in the order of the names. A state made with others is not
// continued.
using Signature = decltype(SensorPosterior::signature);
[[nodiscard]] Signature SignatureOf(const AlignmentSettings& settings, const contracts::SensorReadings& readings) {
  Signature signature;
  signature.reserve(11);
  signature.emplace_back("attitude_seconds", settings.attitude_seconds);
  signature.emplace_back("coast_seconds", settings.coast_seconds);
  signature.emplace_back("enabled", settings.enabled);
  signature.emplace_back("gate_sigma", settings.gate_sigma);
  signature.emplace_back("max_alignment_skew_s", settings.max_alignment_skew_s);
  signature.emplace_back("max_sigma_m", settings.max_sigma_m);
  const auto add = [&](const auto& reading) {
    if (reading && reading->calibration_profile) signature.emplace_back(reading->kSensorId, *reading->calibration_profile);
  };
  add(readings.ahrs);
  add(readings.barometer);
  add(readings.gnss);
  add(readings.imu);
  add(readings.vehicle);
  return signature;
}

// A GNSS fix with the barometer's height in it, when the two belong together.
struct Fix {
  double time{};
  Vector position_ecef_m{};
  Vector velocity_mps{};  // along the axes of the state
  Vector position_variance{};
  Vector velocity_variance{};
  bool barometer_used{false};
  double skew_s{};  // between the two sensors
};

[[nodiscard]] Fix FixOf(const ReceivedSensors& received, const AlignmentSettings& settings, const Axes& axes) {
  const contracts::GnssReading& gnss = *received.readings.gnss;
  Fix fix;
  fix.time = gnss.sample_time + received.clock_offset_s;
  double height = gnss.altitude_ellipsoid_m;
  Vector variance = gnss.position_variance_ned_m2;
  fix.velocity_mps = Project(Expand(gnss.velocity_ned_mps, AxesAt(gnss.latitude_deg, gnss.longitude_deg)), axes);
  for (std::size_t i = 0; i < 3; ++i) fix.velocity_variance[i] = MaxOf(.001, gnss.velocity_variance_m2ps2[i]);
  if (const auto& barometer = received.readings.barometer) {
    const double skew = barometer->sample_time - gnss.sample_time;
    if (std::abs(skew) <= settings.max_alignment_skew_s) {
      const double b = barometer->altitude_ellipsoid_m + gnss.velocity_ned_mps[2] * skew;
      const double bv = MaxOf(.01, barometer->altitude_variance_m2) + fix.velocity_variance[2] * skew * skew;
      const double gv = MaxOf(.01, variance[2]);
      if (std::abs(b - height) < MaxOf(15, settings.gate_sigma * std::sqrt(gv + bv))) {
        height = (height / gv + b / bv) / (1 / gv + 1 / bv);
        variance[2] = 1 / (1 / gv + 1 / bv);
        fix.barometer_used = true;
      }
    }
    fix.skew_s = std::abs(skew);
  }
  // A clock that may be wrong by so much puts a moving aircraft elsewhere along its way.
  const double clock = MaxOf(0, received.clock_uncertainty_s);
  for (std::size_t i = 0; i < 3; ++i) {
    const double speed = fix.velocity_mps[i];
    fix.position_variance[i] = MaxOf(.01, variance[i]) + speed * speed * clock * clock;
  }
  fix.position_ecef_m = foundation::geodesy::ToEcef(gnss.latitude_deg, gnss.longitude_deg, height);
  return fix;
}

[[nodiscard]] Covariance CovarianceOf(const Fix& fix) {
  Covariance covariance{};
  for (std::size_t i = 0; i < 3; ++i) covariance[i] = {fix.position_variance[i], 0.0, fix.velocity_variance[i]};
  return covariance;
}

void SetMotion(SensorPosterior& state, const MotionEstimate& motion) {
  state.position = motion.position;
  state.velocity = motion.velocity;
  state.covariance = motion.covariance;
}

[[nodiscard]] SensorPosterior FirstState(const ReceivedSensors& received, const AlignmentSettings& settings) {
  const contracts::GnssReading& gnss = *received.readings.gnss;
  SensorPosterior state;
  state.axes = AxesAt(gnss.latitude_deg, gnss.longitude_deg);
  const Fix fix = FixOf(received, settings, state.axes);
  state.anchor = fix.position_ecef_m;
  state.velocity = fix.velocity_mps;
  state.covariance = CovarianceOf(fix);
  state.time = state.seen_gnss = fix.time;
  state.attitude_time = state.seen_attitude = -1.0;
  state.barometer_used = fix.barometer_used;
  state.alignment_skew_s = fix.skew_s;
  state.outcome = settings.enabled ? kFiltered : kAligned;
  state.clock_offset_s = received.clock_offset_s;
  state.motion_time_s = MotionTime(gnss);
  return state;
}

}  // namespace

std::string EntityIdOf(std::string_view aircraft_id) { return std::string("physical:").append(aircraft_id); }

NavigationFilter::NavigationFilter(models::AlignmentModel model, models::KnownBias known_bias)
    : model_(std::move(model)), known_bias_(std::move(known_bias)) {}

// Corrects the state by a new fix, or remembers the fix as one that does not fit. `state` comes as a copy of `old`. True when
// the state starts over from the fix.
bool NavigationFilter::TakeFix(SensorPosterior& state, const SensorPosterior& old, const ReceivedSensors& received,
                               const AlignmentSettings& settings, double process_variance) const {
  const Fix fix = FixOf(received, settings, old.axes);
  const Vector& anchor = old.anchor;
  const Vector z = Project(
      {fix.position_ecef_m[0] - anchor[0], fix.position_ecef_m[1] - anchor[1], fix.position_ecef_m[2] - anchor[2]}, old.axes);
  const std::optional<double> motion_time = MotionTime(*received.readings.gnss);
  const double elapsed = fix.time - old.time;
  const MotionEstimate prior = Predict({old.position, old.velocity, old.covariance},
                                       MotionDelta(motion_time, old.motion_time_s, elapsed), process_variance);
  // The square of the difference in units of what prediction and measurement leave open. `part` is the place of the
  // variance in a row of the covariance.
  const auto normalized = [&](const Vector& measured, const Vector& predicted, const Vector& variance, std::size_t part) {
    Vector terms{};
    for (std::size_t i = 0; i < 3; ++i) {
      terms[i] = Power(measured[i] - predicted[i], 2) / (prior.covariance[i][part] + variance[i]);
    }
    return Sum(terms);
  };
  const double gate = 3 * Power(settings.gate_sigma, 2);
  const double speed = Length(fix.velocity_mps);
  const bool rejected = settings.enabled && (normalized(z, prior.position, fix.position_variance, 0) > gate ||
                                             normalized(fix.velocity_mps, prior.velocity, fix.velocity_variance, 2) > gate ||
                                             speed > kFastestMps);
  state.seen_gnss = fix.time;
  state.barometer_used = fix.barometer_used;
  state.alignment_skew_s = fix.skew_s;
  state.innovation_m = Separation(prior.position, z);
  const auto start_over = [&] {
    SetMotion(state, {z, fix.velocity_mps, CovarianceOf(fix)});
    state.outcome = kReacquired;
    ++state.display_epoch;
  };

  if (rejected) {
    bool consistent = false;  // with the last fix that was rejected
    if (const double since = fix.time - old.candidate_time; old.candidate && since <= 1.5) {
      const double moving = MotionDelta(motion_time, old.candidate_motion_time_s, since);
      Vector expected{};
      for (std::size_t i = 0; i < 3; ++i) expected[i] = (*old.candidate)[i] + fix.velocity_mps[i] * moving;
      consistent = Separation(z, expected) < MaxOf(5, 3 * std::sqrt(Sum(fix.position_variance)));
    }
    state.candidate_count = consistent ? old.candidate_count + 1 : 1;
    state.candidate_time = fix.time;
    state.candidate_motion_time_s = motion_time;
    ++state.gnss_outliers;
    if (elapsed > settings.coast_seconds && state.candidate_count >= model_.reacquire_samples && speed <= kFastestMps) {
      start_over();
      state.time = fix.time;
      state.motion_time_s = motion_time;
      state.candidate.reset();
      state.candidate_count = 0;
      state.correction_m = 0.0;
      return true;
    }
    state.candidate = z;
    state.outcome = kOutlierRejected;
    state.correction_m = state.innovation_m;
    return false;
  }

  // A host scheduling pause is not an unobserved flight. Preserve a consistent posterior when the native sensor clock only
  // advanced a normal sample interval; wall-clock freshness still expires in Estimate().
  const double continuity_gap = MaxOf(.6, settings.coast_seconds);
  const bool gap = elapsed > continuity_gap && MotionDelta(motion_time, old.motion_time_s, elapsed) > continuity_gap;
  if (gap) {
    // A new valid fix after a long outage is a new display continuity, not a line connecting across an unobserved movement.
    start_over();
  } else if (settings.enabled) {
    SetMotion(state, Correct(prior, z, fix.velocity_mps, fix.position_variance, fix.velocity_variance));
    state.outcome = kFiltered;
  } else {
    SetMotion(state, {z, fix.velocity_mps, CovarianceOf(fix)});
    state.outcome = kAligned;
  }
  state.time = fix.time;
  state.motion_time_s = motion_time;
  state.candidate.reset();
  state.candidate_count = 0;
  state.correction_m = Separation(state.position, z);
  return gap;
}

void NavigationFilter::TakeAttitude(SensorPosterior& state, const contracts::AhrsReading& ahrs, double clock_offset_s,
                                    double target_time, const AlignmentSettings& settings) const {
  const double at = ahrs.sample_time + clock_offset_s;
  if (!(at <= target_time + .05 && target_time - at <= 2 && at > state.seen_attitude + 1e-6)) return;
  state.seen_attitude = at;
  Vector angles{FloorModulo(ahrs.heading_deg, 360.0), ahrs.pitch_deg, ahrs.roll_deg};
  const double gap = at - state.attitude_time;
  if (settings.enabled && state.attitude && gap <= 2) {
    const Vector& before = *state.attitude;
    Vector turn{};
    for (std::size_t i = 0; i < 3; ++i) turn[i] = FloorModulo(angles[i] - before[i] + 180, 360.0) - 180;
    const double largest = MaxOf(MaxOf(std::abs(turn[0]), std::abs(turn[1])), std::abs(turn[2]));
    if (largest > MaxOf(5, model_.attitude_max_rate_dps * gap)) {
      ++state.attitude_outliers;
      return;
    }
    const double gain = 1 - std::exp(-MaxOf(0, gap) / settings.attitude_seconds);
    for (std::size_t i = 0; i < 3; ++i) angles[i] = before[i] + gain * turn[i];
    angles[0] = FloorModulo(angles[0], 360.0);
  }
  state.attitude = angles;
  state.attitude_time = at;
}

bool NavigationFilter::Calibrate(ReceivedSensors& received) const {
  if (received.calibration_applied || !DeclaresError(received.readings)) return true;
  received.calibration_applied = RemoveKnownBias(received.readings, known_bias_);
  return received.calibration_applied;
}

std::optional<NavigationState> NavigationFilter::Estimate(const ReceivedSensors& received, double target_time,
                                                          const contracts::TwinEntity* previous,
                                                          const AlignmentSettings& settings) const {
  const contracts::SensorReadings& readings = received.readings;
  if (!received.calibration_applied && DeclaresError(readings)) {
    ReceivedSensors calibrated = received;
    if (!Calibrate(calibrated)) return std::nullopt;
    return Estimate(calibrated, target_time, previous, settings);
  }
  const double offset = received.clock_offset_s;
  const std::optional<double> fix_time = readings.gnss ? std::optional(readings.gnss->sample_time + offset) : std::nullopt;
  const bool usable_fix = fix_time && *fix_time <= target_time + .05 && target_time - *fix_time <= model_.expiry_seconds;

  // Only a state of the same flight, made with the same settings, is continued.
  auto signature = SignatureOf(settings, readings);
  const bool same_flight =
      previous && previous->entity_id == EntityIdOf(received.aircraft_id) && previous->continuity_id == received.continuity;
  std::optional<SensorPosterior> old;
  bool discontinuity = previous && !same_flight;
  if (same_flight && previous->estimation_state) {
    if (previous->estimation_state->signature == signature) {
      old = AlignClock(*previous->estimation_state, offset);
    } else {
      discontinuity = true;
    }
  }
  if (!old && !usable_fix) return std::nullopt;

  const auto& vehicle = readings.vehicle;
  const double process_variance =
      model_.process_variance.Of(vehicle && vehicle->flight_phase ? *vehicle->flight_phase : received.intent_phase.value());
  SensorPosterior state;
  if (!old) {
    state = FirstState(received, settings);
    state.signature = std::move(signature);
  } else {
    state = *old;
    if (usable_fix && *fix_time > old->seen_gnss + 1e-6) {
      discontinuity |= TakeFix(state, *old, received, settings, process_variance);
    }
  }
  if (readings.ahrs) TakeAttitude(state, *readings.ahrs, offset, target_time, settings);
  auto [constrained, stationary, surface_constrained] =
      Constrain(std::move(state), old ? &*old : nullptr, received, target_time, settings.enabled, model_);
  state = std::move(constrained);

  const Number age = AtLeastZero(target_time - state.time);
  if (age > model_.expiry_seconds) return std::nullopt;
  const MotionEstimate motion{state.position, state.velocity, state.covariance};
  // Horizontal and vertical standard deviation after `dt` seconds without a fix.
  const auto sigma = [&](double dt) {
    const Covariance later = Predict(motion, dt, process_variance).covariance;
    return std::pair(std::sqrt(MaxOf(0, later[0][0] + later[1][0])), std::sqrt(MaxOf(0, later[2][0])));
  };
  const auto too_uncertain = [&](double dt) {
    const auto [horizontal, vertical] = sigma(dt);
    return MaxOf(horizontal, vertical) > settings.max_sigma_m;
  };
  // Predict no longer than the uncertainty stays within what the operator allows.
  Number limit = settings.coast_seconds;
  if (too_uncertain(limit)) {
    double low = 0.0;
    double high = limit;
    for (int step = 0; step < 12; ++step) {
      const double middle = (low + high) / 2;
      (too_uncertain(middle) ? high : low) = middle;
    }
    limit = low;
  }
  const Number prediction = limit < age ? limit : age;
  const MotionEstimate now = Predict(motion, prediction, process_variance);

  NavigationState result;
  result.position_ecef_m = FromAnchor(state, now.position);
  result.velocity_ecef_mps = Expand(now.velocity, state.axes);
  result.geodetic = foundation::geodesy::FromEcef(result.position_ecef_m);
  result.attitude_deg = state.attitude;
  result.observation_time = state.time;
  result.valid_until = state.time + limit;
  result.stale = age > limit + 1e-6 || too_uncertain(0.0);
  result.discontinuity = discontinuity;

  const double report_interval = 1 / MaxOf(1, received.report_hz.value());
  std::string mode = state.outcome;
  if (result.stale) {
    mode = "frozen";
  } else if (state.outcome != kOutlierRejected && age > MaxOf(.6, report_interval * 1.5)) {
    mode = "coasting";
  }
  const auto [horizontal_sigma, vertical_sigma] = sigma(age);
  result.diagnostics = {.mode = std::move(mode),
                        .horizontal_sigma_m = horizontal_sigma,
                        .vertical_sigma_m = vertical_sigma,
                        .correction_m = state.correction_m,
                        .innovation_m = state.innovation_m,
                        .observation_age_s = age,
                        .raw_observation_age_s = fix_time ? AtLeastZero(target_time - *fix_time) : age,
                        .prediction_seconds = prediction,
                        .gnss_outliers = state.gnss_outliers,
                        .attitude_outliers = state.attitude_outliers,
                        .barometer_used = state.barometer_used,
                        .alignment_skew_s = state.alignment_skew_s,
                        .attitude_age_s = AtLeastZero(target_time - state.attitude_time),
                        .clock_uncertainty_s = AtLeastZero(received.clock_uncertainty_s),
                        .stationary = stationary,
                        .surface_constrained = surface_constrained};
  result.posterior = std::move(state);
  return result;
}

}  // namespace aerodt::engine::live_twin::uam

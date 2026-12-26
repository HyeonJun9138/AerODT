#include "aerodt/engine/live_twin/satellite/satellite_trajectory.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin::satellite {
namespace {

using foundation::numeric::Degrees;
using foundation::numeric::kPi;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::records::Json;

[[nodiscard]] bool Finite(const std::array<double, 3>& vector) {
  return std::isfinite(vector[0]) && std::isfinite(vector[1]) && std::isfinite(vector[2]);
}

}  // namespace

OrbitMoment OrbitMoment::At(double unix_time_s) {
  const double julian = 2440587.5 + unix_time_s / 86400;
  if (std::isnan(julian)) throw std::invalid_argument("cannot convert float NaN to integer");
  if (std::isinf(julian)) throw std::overflow_error("cannot convert float infinity to integer");
  const double whole = std::floor(julian);
  const double angle = GreenwichSiderealRad(julian);
  return {whole, julian - whole, std::cos(angle), std::sin(angle)};
}

std::optional<EcefState> ToEarthFixed(const Sgp4State& state, const OrbitMoment& moment) {
  if (state.error != Sgp4Error::kNone || !Finite(state.position_km) || !Finite(state.velocity_km_s)) return std::nullopt;
  const auto& position = state.position_km;
  const auto& velocity = state.velocity_km_s;
  const double cosine = moment.sidereal_cosine;
  const double sine = moment.sidereal_sine;
  EcefState fixed;
  fixed.position_m = {(cosine * position[0] + sine * position[1]) * 1000, (-sine * position[0] + cosine * position[1]) * 1000,
                      position[2] * 1000};
  fixed.velocity_mps = {(cosine * velocity[0] + sine * velocity[1]) * 1000 + kEarthRotationRadS * fixed.position_m[1],
                        (-sine * velocity[0] + cosine * velocity[1]) * 1000 - kEarthRotationRadS * fixed.position_m[0],
                        velocity[2] * 1000};
  return fixed;
}

std::optional<EcefState> PropagateEcef(const Sgp4Orbit& orbit, const OrbitMoment& moment, ResonanceProgress* progress) {
  return ToEarthFixed(orbit.At(moment.julian_day, moment.julian_fraction, progress), moment);
}

std::optional<EcefState> PropagateEcef(const Sgp4Orbit& orbit, double unix_time_s) {
  return PropagateEcef(orbit, OrbitMoment::At(unix_time_s));
}

std::vector<TickState> SatelliteStates(std::span<const Sgp4Orbit* const> orbits, double target_s,
                                       const ElementAgeLimits& limits, const std::optional<ViewBox>& view, double margin_deg) {
  std::vector<TickState> states(orbits.size());
  std::optional<OrbitMoment> now;  // worked out for the first satellite that needs it, shared by the others
  for (std::size_t index = 0; index < orbits.size(); ++index) {
    const Sgp4Orbit& orbit = *orbits[index];
    TickState& state = states[index];
    const double epoch_s = orbit.EpochUnixS();
    if (!std::isfinite(epoch_s) || epoch_s - target_s > limits.max_future_epoch_s) continue;
    // Do not extrapolate an arbitrarily old GP forever. Freeze at validity edge.
    state.valid_until_s = epoch_s + limits.max_epoch_age_s;
    const bool frozen = state.valid_until_s < target_s;
    if (!frozen && !now) now = OrbitMoment::At(target_s);
    const auto motion = PropagateEcef(orbit, frozen ? OrbitMoment::At(state.valid_until_s) : *now);
    if (!motion) continue;
    const auto place = foundation::geodesy::FromEcef(motion->position_m);
    if (view && !OverView(*view, place.latitude_deg, place.longitude_deg, place.altitude_m, margin_deg)) {
      state.status = TickState::Status::kOutOfView;
      continue;
    }
    state.status = TickState::Status::kCarried;
    state.motion = *motion;
    state.place = place;
  }
  return states;
}

std::optional<OrbitShape> OrbitShape::FromElements(const MeanElements& elements) {
  const double mean_motion = elements.mean_motion_rad_min;
  const double eccentricity = elements.eccentricity;
  if (!std::isfinite(mean_motion) || mean_motion <= 0) return std::nullopt;
  OrbitShape shape;
  shape.period_min = 2 * kPi / mean_motion;
  const double motion_squared = Power(mean_motion / 60, 2);
  if (std::isinf(motion_squared)) throw std::overflow_error("(34, 'Result too large')");  // as Python words it
  shape.semi_major_axis_km = Power(Quotient(kEarthMuKm3S2, motion_squared), 1.0 / 3);
  shape.eccentricity = eccentricity;
  shape.apogee_km = shape.semi_major_axis_km * (1 + eccentricity) - kOrbitEarthRadiusKm;
  shape.perigee_km = shape.semi_major_axis_km * (1 - eccentricity) - kOrbitEarthRadiusKm;
  shape.inclination_deg = Degrees(elements.inclination_rad);
  return shape;
}

Json OrbitShape::ToRecord() const {
  return Json::Object({{"period_minutes", period_min},
                       {"semi_major_axis_km", semi_major_axis_km},
                       {"apogee_km", apogee_km},
                       {"perigee_km", perigee_km},
                       {"inclination_deg", inclination_deg},
                       {"eccentricity", eccentricity}});
}

std::vector<double> SampleTimes(double target_s, double start_s, double end_s, int coarse_samples) {
  std::vector<double> times;
  const auto within = [&](double moment) {
    if (start_s <= moment && moment <= end_s) times.push_back(moment);
  };
  const double coarse_step = (end_s - start_s) / std::max(1, coarse_samples - 1);
  for (int index = 0; index < coarse_samples; ++index) within(start_s + index * coarse_step);
  constexpr int kSteps = kDenseWindowS / kDenseStepS;
  for (int offset = -kSteps; offset <= kSteps; ++offset) within(target_s + offset * kDenseStepS);
  std::stable_sort(times.begin(), times.end());

  std::vector<double> ordered;
  for (const double moment : times) {
    if (ordered.size() == kMaxPathPoints) break;
    if (ordered.empty() || moment - ordered.back() > kDenseStepS / 4.0) ordered.push_back(moment);
  }
  return ordered;
}

std::optional<SatellitePath> SatelliteTrajectory(const Sgp4Orbit& orbit, double epoch_s, double target_s, double valid_until_s,
                                                 int samples) {
  ResonanceProgress progress;
  const auto state_at = [&](double unix_time_s) { return PropagateEcef(orbit, OrbitMoment::At(unix_time_s), &progress); };
  return SatelliteTrajectory(state_at, OrbitShape::FromElements(orbit.Elements()), epoch_s, target_s, valid_until_s, samples);
}

std::optional<SatellitePath> SatelliteTrajectory(const StateAt& state_at, const std::optional<OrbitShape>& shape,
                                                 double epoch_s, double target_s, double valid_until_s, int samples) {
  const double period_s = shape ? shape->period_min * 60 : 0.0;
  SatellitePath path;
  path.span_s = period_s > 60 ? MinOf(kMaxPathSpanS, period_s) : 3600.0;
  const double start_s = target_s - path.span_s * 0.25;
  const double end_s = MinOf(start_s + path.span_s, valid_until_s);
  for (const double moment : SampleTimes(target_s, start_s, end_s, std::max(2, samples))) {
    if (const auto state = state_at(moment)) path.points.push_back({moment, state->position_m});
  }
  if (path.points.empty()) return std::nullopt;
  path.valid_until_s = valid_until_s;
  path.shape = shape;
  path.orbit_epoch_s = epoch_s;
  path.epoch_age_h = (target_s - epoch_s) / 3600;
  path.truncated = path.span_s < period_s;
  return path;
}

Json SatellitePath::ToRecord() const {
  Json::List rows;
  rows.reserve(points.size());
  for (const auto& [time_s, position] : points) rows.push_back(Json::Array({time_s, position[0], position[1], position[2]}));
  Json summary = shape ? shape->ToRecord() : Json::Object();
  summary.Set("orbit_epoch", orbit_epoch_s);
  summary.Set("epoch_age_hours", epoch_age_h);
  summary.Set("truncated", truncated);
  const Json span = span_s == kMaxPathSpanS ? Json(kMaxPathSpanS) : Json(span_s);  // the limit is written without a fraction
  return Json::Object({{"schema_version", 1},
                       {"kind", "satellite"},
                       {"reference_frame", "ecef_m"},
                       {"derivation", "gp_propagated"},
                       {"span_seconds", span},
                       {"valid_until", valid_until_s},
                       {"points", std::move(rows)},
                       {"summary", std::move(summary)},
                       {"note", "SGP4 propagation of the stored orbital elements; not a measured track."}});
}

}  // namespace aerodt::engine::live_twin::satellite

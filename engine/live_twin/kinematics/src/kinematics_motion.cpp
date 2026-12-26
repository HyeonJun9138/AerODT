#include "aerodt/engine/live_twin/kinematics_motion.hpp"

#include <cmath>
#include <cstddef>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin {

using foundation::numeric::FloorModulo;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::Sum;

namespace {

// An infinite angle has no direction; sin() and cos() would quietly answer "not a number".
double Checked(double angle_rad) {
  if (std::isinf(angle_rad)) throw std::domain_error("math domain error");
  return angle_rad;
}

}  // namespace

Ecef UpAt(double latitude_deg, double longitude_deg) {
  const double latitude = Checked(Radians(latitude_deg));
  const double longitude = Checked(Radians(longitude_deg));
  return {std::cos(latitude) * std::cos(longitude), std::cos(latitude) * std::sin(longitude), std::sin(latitude)};
}

std::optional<double> TurnRateBetween(std::optional<double> previous_heading_deg, std::optional<double> heading_deg,
                                      double gap_s, double limit_dps) {
  if (!previous_heading_deg || !heading_deg) return std::nullopt;
  if (!std::isfinite(gap_s) || gap_s <= 0) return std::nullopt;
  const double delta = FloorModulo(*heading_deg - *previous_heading_deg + 180, 360.0) - 180;
  return MaxOf(-limit_dps, MinOf(limit_dps, delta / gap_s));
}

std::optional<double> BlendTurnRate(std::optional<double> previous_dps, std::optional<double> measured_dps, double gain) {
  if (!measured_dps) return previous_dps;
  if (!previous_dps) return measured_dps;
  return *previous_dps + gain * (*measured_dps - *previous_dps);
}

Motion AdvanceState(const Ecef& position_m, const Ecef& velocity_mps, const Ecef& up, std::optional<double> turn_rate_dps,
                    double dt_s) {
  if (dt_s == 0) return {position_m, velocity_mps};
  Motion next;
  const double rate = Radians(turn_rate_dps.value_or(0.0)) * kTurnSign;
  if (std::fabs(rate) < kNegligibleRateRadS) {
    for (std::size_t i = 0; i < 3; ++i) next.position_m[i] = position_m[i] + dt_s * velocity_mps[i];
    next.velocity_mps = velocity_mps;
    return next;
  }
  const double climb = Sum({up[0] * velocity_mps[0], up[1] * velocity_mps[1], up[2] * velocity_mps[2]});
  Ecef horizontal;
  for (std::size_t i = 0; i < 3; ++i) horizontal[i] = velocity_mps[i] - climb * up[i];
  // up x horizontal: the horizontal velocity turned a quarter turn to the left.
  const Ecef left{up[1] * horizontal[2] - up[2] * horizontal[1], up[2] * horizontal[0] - up[0] * horizontal[2],
                  up[0] * horizontal[1] - up[1] * horizontal[0]};
  const double angle = Checked(rate * dt_s);
  const double sine = std::sin(angle);
  const double cosine = std::cos(angle);
  for (std::size_t i = 0; i < 3; ++i) {
    const double moved = horizontal[i] * sine / rate + left[i] * (1 - cosine) / rate + up[i] * climb * dt_s;
    const double turned = horizontal[i] * cosine + left[i] * sine;
    next.position_m[i] = position_m[i] + moved;
    next.velocity_mps[i] = turned + climb * up[i];
  }
  return next;
}

std::optional<double> HeadingAfter(std::optional<double> heading_deg, std::optional<double> turn_rate_dps, double dt_s) {
  if (!heading_deg) return std::nullopt;
  return FloorModulo(*heading_deg + turn_rate_dps.value_or(0.0) * dt_s, 360.0);
}

}  // namespace aerodt::engine::live_twin

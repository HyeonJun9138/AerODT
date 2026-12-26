#include "aerodt/engine/live_twin/uam/sensor_covariance.hpp"

#include <cmath>
#include <cstddef>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin::uam {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::Sum;

Axes AxesAt(double latitude_deg, double longitude_deg) {
  const double latitude = Radians(latitude_deg);
  const double longitude = Radians(longitude_deg);
  const double s = std::sin(latitude), c = std::cos(latitude);
  const double sl = std::sin(longitude), cl = std::cos(longitude);
  return {{{-s * cl, -s * sl, c}, {-sl, cl, 0.0}, {-c * cl, -c * sl, -s}}};
}

Vector Project(const Vector& vector, const Axes& axes) {
  Vector along{};
  for (std::size_t i = 0; i < 3; ++i) along[i] = Sum({vector[0] * axes[i][0], vector[1] * axes[i][1], vector[2] * axes[i][2]});
  return along;
}

Vector Expand(const Vector& vector, const Axes& axes) {
  Vector whole{};
  for (std::size_t j = 0; j < 3; ++j) whole[j] = Sum({vector[0] * axes[0][j], vector[1] * axes[1][j], vector[2] * axes[2][j]});
  return whole;
}

MotionEstimate Predict(const MotionEstimate& motion, double dt, double process_variance) {
  dt = MaxOf(0.0, dt);
  const double q = process_variance;
  const double cube = Power(dt, 3);
  MotionEstimate later = motion;
  for (std::size_t i = 0; i < 3; ++i) {
    const auto [pp, pv, vv] = motion.covariance[i];
    later.covariance[i] = {pp + 2 * dt * pv + dt * dt * vv + q * cube / 3, pv + dt * vv + q * dt * dt / 2, vv + q * dt};
    later.position[i] = motion.position[i] + motion.velocity[i] * dt;
  }
  return later;
}

MotionEstimate Correct(const MotionEstimate& predicted, const Vector& position, const Vector& velocity,
                       const Vector& position_variance, const Vector& velocity_variance) {
  MotionEstimate corrected;
  for (std::size_t i = 0; i < 3; ++i) {
    double p = predicted.position[i];
    double v = predicted.velocity[i];
    auto [pp, pv, vv] = predicted.covariance[i];
    // The measured position first, then the measured velocity against what the position already changed.
    double innovation = position[i] - p;
    double s = pp + position_variance[i];
    p += pp / s * innovation;
    v += pv / s * innovation;
    Vector next{pp - pp * pp / s, pv - pp * pv / s, vv - pv * pv / s};
    pp = next[0], pv = next[1], vv = next[2];
    innovation = velocity[i] - v;
    s = vv + velocity_variance[i];
    p += pv / s * innovation;
    v += vv / s * innovation;
    next = {pp - pv * pv / s, pv - pv * vv / s, vv - vv * vv / s};
    pp = MaxOf(1e-9, next[0]);
    vv = MaxOf(1e-9, next[2]);
    const double bound = std::sqrt(pp * vv) * (1 - 1e-12);
    pv = MaxOf(-bound, MinOf(bound, next[1]));
    corrected.position[i] = p;
    corrected.velocity[i] = v;
    corrected.covariance[i] = {pp, pv, vv};
  }
  return corrected;
}

}  // namespace aerodt::engine::live_twin::uam

#pragma once

// Small independent N/E/D position-velocity covariance updates, with no hidden state.

#include <array>

namespace aerodt::engine::live_twin::uam {

using Vector = std::array<double, 3>;
using Axes = std::array<Vector, 3>;        // north, east and down of a place, as directions in ECEF
using Covariance = std::array<Vector, 3>;  // for each axis: position, position with velocity, velocity

// Position and velocity along three axes, and how well they are known.
struct MotionEstimate {
  Vector position{};
  Vector velocity{};
  Covariance covariance{};
};

[[nodiscard]] Axes AxesAt(double latitude_deg, double longitude_deg);

// From ECEF to the axes, and back.
[[nodiscard]] Vector Project(const Vector& vector, const Axes& axes);
[[nodiscard]] Vector Expand(const Vector& vector, const Axes& axes);

// `dt` seconds later at constant velocity. `process_variance` is the variance of the acceleration nobody reported.
[[nodiscard]] MotionEstimate Predict(const MotionEstimate& motion, double dt, double process_variance);

// The prediction corrected by a measured position and velocity with the variances of the measurement.
[[nodiscard]] MotionEstimate Correct(const MotionEstimate& predicted, const Vector& position, const Vector& velocity,
                                     const Vector& position_variance, const Vector& velocity_variance);

}  // namespace aerodt::engine::live_twin::uam

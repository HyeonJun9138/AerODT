#include "aerodt/engine/simulation/actuation/tilt_actuator.hpp"

#include <cmath>
#include <algorithm>
#include <stdexcept>

namespace aerodt::engine::simulation::actuation {

using foundation::math::SameBits;

TiltActuator::TiltActuator(TiltParameters parameters)
    : parameters_(parameters), lag_(parameters.smoothing_time_constant_s) {
  const double axis_norm = parameters_.axis.Norm();
  if (axis_norm <= 1e-12 || !parameters_.axis.IsFinite()) {
    throw std::invalid_argument("Tilt axis must be finite and non-zero.");
  }
  if (!std::isfinite(parameters_.angle_min_rad) ||
      !std::isfinite(parameters_.angle_max_rad) ||
      parameters_.angle_max_rad < parameters_.angle_min_rad ||
      (parameters_.angle_sign != 1.0 && parameters_.angle_sign != -1.0)) {
    throw std::invalid_argument("Tilt angle range is invalid.");
  }
  if (!std::isfinite(parameters_.smoothing_time_constant_s) ||
      parameters_.smoothing_time_constant_s < 0.0) {
    throw std::invalid_argument("Tilt smoothing time constant is invalid.");
  }
  parameters_.axis = parameters_.axis / axis_norm;
  if (!(parameters_.maximum_rate_radps > 0))
    throw std::invalid_argument("Tilt rate must be positive.");
  if (!(parameters_.maximum_acceleration_radps2 > 0))
    throw std::invalid_argument("Tilt acceleration must be positive.");
}

void TiltActuator::Reset(double initial_control) {
  if (!std::isfinite(initial_control)) throw std::invalid_argument("Invalid initial tilt.");
  filtered_control_ = std::clamp(initial_control, 0., 1.);
  rate_radps_ = 0.;
  at_rest_ = false;
}

TiltOutput TiltActuator::Update(double mapped_control, std::chrono::nanoseconds step) {
  const double dt = std::chrono::duration<double>(step).count();
  if (!std::isfinite(mapped_control) || dt <= 0.0) {
    throw std::invalid_argument("Tilt update input is invalid.");
  }
  // From the same state the same command leads to the same answer, and nacelles rest for most of a flight.
  if (at_rest_ && step == last_step_ && SameBits(mapped_control, last_command_)) return last_output_;
  last_command_ = mapped_control;
  last_step_ = step;
  const double previous = filtered_control_, previous_rate = rate_radps_;
  const double acceleration = parameters_.maximum_acceleration_radps2;
  if (std::isfinite(parameters_.maximum_rate_radps) || std::isfinite(acceleration))
    mapped_control = std::clamp(mapped_control, 0.0, 1.0);
  filtered_control_ = lag_.Follow(filtered_control_, mapped_control, dt);
  const double range = parameters_.angle_max_rad - parameters_.angle_min_rad;
  if (std::isfinite(acceleration) && range > 0) {
    // A discrete stop takes n ticks at rates v, v-a*dt, ..., v-(n-1)*a*dt.
    // Bound v by the available travel, then slew the previous rate towards it.
    // A reversed demand must first brake the moving nacelle.
    const double increment = acceleration * dt;
    const double distance = std::abs(mapped_control - previous) * range;
    const double ticks = std::max(1., std::ceil((std::sqrt(1. + 8. * distance / (increment * dt)) - 1.) / 2.));
    const double stop_rate = distance / (ticks * dt) + .5 * (ticks - 1.) * increment;
    const double limit = std::min(parameters_.maximum_rate_radps, stop_rate);
    const double demand = std::clamp((filtered_control_ - previous) * range / dt, -limit, limit);
    rate_radps_ = std::clamp(demand, rate_radps_ - increment, rate_radps_ + increment);
    filtered_control_ = std::clamp(previous + rate_radps_ * dt / range, 0., 1.);
  } else if (std::isfinite(parameters_.maximum_rate_radps) && range > 0) {
    const double delta = parameters_.maximum_rate_radps * dt / range;
    filtered_control_ = std::clamp(filtered_control_, previous - delta, previous + delta);
  }
  const double angle = parameters_.AngleForControl(filtered_control_);
  at_rest_ = SameBits(filtered_control_, previous) && SameBits(rate_radps_, previous_rate);
  last_output_ = {
      .mapped_control = mapped_control,
      .filtered_control = filtered_control_,
      .angle_rad = angle,
      .rotation = foundation::math::Quaternion::FromAxisAngle(parameters_.axis, angle),
      .rate_radps = (angle - parameters_.AngleForControl(previous)) / dt,
  };
  return last_output_;
}

}  // namespace aerodt::engine::simulation::actuation

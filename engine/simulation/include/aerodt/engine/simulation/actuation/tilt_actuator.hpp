#pragma once

#include <chrono>
#include <limits>

#include "aerodt/engine/simulation/actuation/first_order_lag.hpp"
#include "aerodt/foundation/math/quaternion.hpp"

namespace aerodt::engine::simulation::actuation {

struct TiltParameters {
  double angle_min_rad{};
  double angle_max_rad{3.14159265358979323846};
  double smoothing_time_constant_s{};
  foundation::math::Vector3 axis{0.0, 1.0, 0.0};
  // Infinite preserves existing packages' first-order actuator behavior.
  double maximum_rate_radps{std::numeric_limits<double>::infinity()};
  // Hinge orientation in its local frame. The axis and angle sign together
  // define the thrust direction in the body frame.
  double angle_sign{1.0};
  // Independent mechanical limit. Unspecified research packages retain their original response.
  double maximum_acceleration_radps2{std::numeric_limits<double>::infinity()};

  [[nodiscard]] double AngleForControl(double control) const noexcept {
    return angle_sign * (angle_min_rad + (angle_max_rad - angle_min_rad) * control);
  }
};

struct TiltOutput {
  double mapped_control{};
  double filtered_control{};
  double angle_rad{};
  foundation::math::Quaternion rotation{};
  double rate_radps{};  // Signed, measured from the travelled angle over this tick.
};

class TiltActuator final {
 public:
  explicit TiltActuator(TiltParameters parameters);
  void Reset(double initial_control = 0.0);
  [[nodiscard]] TiltOutput Update(double mapped_control, std::chrono::nanoseconds step);

 private:
  TiltParameters parameters_;
  FirstOrderLag lag_;
  double filtered_control_{};
  double rate_radps_{};  // Positive towards maximum travel, before the hinge sign.
  // The last tick. At rest it changed neither the control nor the rate.
  bool at_rest_{};
  double last_command_{};
  std::chrono::nanoseconds last_step_{};
  TiltOutput last_output_{};
};

}  // namespace aerodt::engine::simulation::actuation

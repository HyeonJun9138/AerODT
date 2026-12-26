#pragma once

#include <chrono>

#include "aerodt/engine/simulation/actuation/first_order_lag.hpp"

namespace aerodt::engine::simulation::actuation {

struct ControlSurfaceParameters {
  double rotation_rate_rad_per_unit{};
  double smoothing_time_constant_s{};
};

struct ControlSurfaceOutput {
  double filtered_control{};
  double angle_rad{};
};

class ControlSurfaceActuator final {
 public:
  explicit ControlSurfaceActuator(ControlSurfaceParameters parameters);

  void Reset(double initial_control = 0.0);
  [[nodiscard]] double AngleRad() const noexcept { return filtered_control_ * parameters_.rotation_rate_rad_per_unit; }
  [[nodiscard]] ControlSurfaceOutput Update(
      double control, std::chrono::nanoseconds step);

 private:
  ControlSurfaceParameters parameters_;
  FirstOrderLag lag_;
  double filtered_control_{};
};

}  // namespace aerodt::engine::simulation::actuation

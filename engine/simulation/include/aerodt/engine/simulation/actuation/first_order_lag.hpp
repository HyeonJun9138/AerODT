#pragma once

#include <cmath>

namespace aerodt::engine::simulation::actuation {

// First-order response to a command. The ticks of a flight have one length: the exponential is worked out
// once, and again only for a step of another length.
class FirstOrderLag {
 public:
  explicit FirstOrderLag(double time_constant_s) noexcept : time_constant_s_(time_constant_s) {}

  [[nodiscard]] double Follow(double previous, double command, double dt) noexcept {
    if (time_constant_s_ == 0.0) return command;
    if (dt != dt_) {
      dt_ = dt;
      kept_ = std::exp(-dt / time_constant_s_);
    }
    return previous * kept_ + command * (1.0 - kept_);
  }

 private:
  double time_constant_s_;
  double dt_{}, kept_{};  // the share of the previous value that a step of dt_ keeps
};

}  // namespace aerodt::engine::simulation::actuation

#pragma once

// Air that moves by a law of its own, such as the turbulence of a flight test. A flight model asks it in every control step
// (solutions/aam/aircraft_analysis/vehicle_twin has one; what Python flies with is made into one by python_wind.hpp).

#include "aerodt/engine/contracts/velocity_runtime.hpp"

namespace aerodt::engine::contracts {

class WindField {
 public:
  virtual ~WindField() = default;

  // `time_s` after this wind was set, high above the ground.
  [[nodiscard]] virtual WindVelocity At(double time_s) const = 0;
  // At a height above the ground: the same at every height unless a field says otherwise.
  [[nodiscard]] virtual WindVelocity AtHeight(double time_s, double /*agl_m*/) const { return At(time_s); }

 protected:
  WindField() = default;
  WindField(const WindField&) = default;
  WindField& operator=(const WindField&) = default;
};

}  // namespace aerodt::engine::contracts

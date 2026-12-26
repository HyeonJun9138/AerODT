#pragma once

// Versioned calibration parameters, with no runtime state or truth source.

#include <string>
#include <string_view>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

// One fixed error on every sensor that the receiver knows and takes off again: the calibration demonstration
// (models/packages/uam_known_bias). It says nothing about the random error of ordinary sensors.
struct KnownBias {
  std::string model_id;
  double north_m{};
  double east_m{};
  double height_m{};
  double heading_deg{};
  double pitch_deg{};
  double roll_deg{};
  double metres_per_degree{};
  double numerical_variance_floor{};  // stands for "no error left", not for the accuracy of a real sensor

  [[nodiscard]] static KnownBias FromRecord(const foundation::records::Json& model);
};

// The error the sensors of a flight have.
enum class SensorProfile { kStochastic, kKnownBias };
inline constexpr std::string_view kStochasticProfile = "stochastic";

// The profile of this name: "stochastic", or the known bias by its model_id. Throws std::invalid_argument, with the text
// the operator reads, for any other name.
[[nodiscard]] SensorProfile SensorProfileNamed(std::string_view name, const KnownBias& known_bias);

// Air pressure of the standard atmosphere at an altitude, in Pa. A barometer reports it beside its altitude. The formula
// ends at 44,330 m: NaN above.
[[nodiscard]] double PressureAt(double altitude_m);

}  // namespace aerodt::models

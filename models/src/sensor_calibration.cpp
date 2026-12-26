#include "aerodt/models/sensor_calibration.hpp"

#include <limits>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

KnownBias KnownBias::FromRecord(const foundation::records::Json& model) {
  return {.model_id = model.At("model_id").AsText(),
          .north_m = model.At("north_m").AsReal(),
          .east_m = model.At("east_m").AsReal(),
          .height_m = model.At("height_m").AsReal(),
          .heading_deg = model.At("heading_deg").AsReal(),
          .pitch_deg = model.At("pitch_deg").AsReal(),
          .roll_deg = model.At("roll_deg").AsReal(),
          .metres_per_degree = model.At("metres_per_degree").AsReal(),
          .numerical_variance_floor = model.At("numerical_variance_floor").AsReal()};
}

SensorProfile SensorProfileNamed(std::string_view name, const KnownBias& known_bias) {
  if (name == kStochasticProfile) return SensorProfile::kStochastic;
  if (name == known_bias.model_id) return SensorProfile::kKnownBias;
  throw std::invalid_argument("지원하지 않는 센서 오차 규칙입니다.");
}

double PressureAt(double altitude_m) {
  const double temperature = 1 - altitude_m / 44330;  // as a share of the one at sea level
  if (temperature < 0) return std::numeric_limits<double>::quiet_NaN();
  return 101325 * foundation::numeric::Power(temperature, 5.255);
}

}  // namespace aerodt::models

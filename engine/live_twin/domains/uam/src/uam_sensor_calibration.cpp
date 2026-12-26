#include "aerodt/engine/live_twin/uam/uam_sensor_calibration.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin::uam {
namespace {

using foundation::numeric::FloorModulo;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::Sum;

template <typename Visitor>
void ForEachReading(const contracts::SensorReadings& readings, Visitor&& visit) {
  const auto one = [&](const auto& reading) {
    if (reading) visit(*reading);
  };
  one(readings.gnss);
  one(readings.ahrs);
  one(readings.barometer);
  one(readings.imu);
  one(readings.vehicle);
}

}  // namespace

void RemoveKnownBias(contracts::GnssReading& reading, const models::KnownBias& bias) {
  // Longitude uses the recovered latitude, not the biased latitude.
  const double latitude = reading.latitude_deg - bias.north_m / bias.metres_per_degree;
  reading.longitude_deg -= bias.east_m / (bias.metres_per_degree * std::cos(Radians(latitude)));
  reading.latitude_deg = latitude;
  reading.altitude_ellipsoid_m -= bias.height_m;
  reading.position_variance_ned_m2.fill(bias.numerical_variance_floor);
  reading.velocity_variance_m2ps2.fill(bias.numerical_variance_floor);
}

void RemoveKnownBias(contracts::AhrsReading& reading, const models::KnownBias& bias) {
  reading.heading_deg = FloorModulo(reading.heading_deg - bias.heading_deg, 360.0);
  reading.pitch_deg -= bias.pitch_deg;
  reading.roll_deg -= bias.roll_deg;
  reading.attitude_variance_deg2.fill(bias.numerical_variance_floor);
}

void RemoveKnownBias(contracts::BarometerReading& reading, const models::KnownBias& bias) {
  reading.altitude_ellipsoid_m -= bias.height_m;
  reading.pressure_pa = models::PressureAt(reading.altitude_ellipsoid_m);
  reading.altitude_variance_m2 = bias.numerical_variance_floor;
}

bool DeclaresError(const contracts::SensorReadings& readings) {
  bool declared = false;
  ForEachReading(readings, [&](const contracts::SensorSample& sample) { declared |= sample.calibration_profile.has_value(); });
  return declared;
}

bool RemoveKnownBias(contracts::SensorReadings& readings, const models::KnownBias& bias) {
  bool known = true;
  ForEachReading(readings, [&](const contracts::SensorSample& sample) {
    known &= !sample.calibration_profile || *sample.calibration_profile == bias.model_id;
  });
  if (!known) return false;
  // The known error leaves the IMU and what the vehicle says about itself alone.
  if (readings.gnss && readings.gnss->calibration_profile) RemoveKnownBias(*readings.gnss, bias);
  if (readings.ahrs && readings.ahrs->calibration_profile) RemoveKnownBias(*readings.ahrs, bias);
  if (readings.barometer && readings.barometer->calibration_profile) RemoveKnownBias(*readings.barometer, bias);
  return true;
}

double PositionBias(const models::KnownBias& bias) {
  return std::sqrt(Sum({Power(bias.north_m, 2), Power(bias.east_m, 2), Power(bias.height_m, 2)}));
}

}  // namespace aerodt::engine::live_twin::uam

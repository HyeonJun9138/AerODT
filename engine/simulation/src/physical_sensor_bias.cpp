#include "aerodt/engine/simulation/physical_sensor_bias.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::FloorModulo;
using foundation::numeric::Power;
using foundation::numeric::Radians;

contracts::GnssReading BiasedGnss(const ObservedAircraft& aircraft, const models::KnownBias& bias) {
  contracts::GnssReading reading;
  reading.latitude_deg = aircraft.latitude_deg + bias.north_m / bias.metres_per_degree;
  reading.longitude_deg =
      aircraft.longitude_deg + bias.east_m / (bias.metres_per_degree * std::cos(Radians(aircraft.latitude_deg)));
  reading.altitude_ellipsoid_m = aircraft.altitude_m + bias.height_m;
  reading.velocity_ned_mps = aircraft.velocity_ned_mps;
  reading.position_variance_ned_m2 = {Power(bias.north_m, 2), Power(bias.east_m, 2), Power(bias.height_m, 2)};
  reading.velocity_variance_m2ps2.fill(bias.numerical_variance_floor);
  return reading;
}

contracts::AhrsReading BiasedAhrs(const ObservedAircraft& aircraft, const models::KnownBias& bias) {
  contracts::AhrsReading reading;
  reading.heading_deg = FloorModulo(aircraft.heading_deg + bias.heading_deg, 360.0);
  reading.pitch_deg = aircraft.pitch_deg + bias.pitch_deg;
  reading.roll_deg = aircraft.roll_deg + bias.roll_deg;
  reading.attitude_variance_deg2 = {Power(bias.heading_deg, 2), Power(bias.pitch_deg, 2), Power(bias.roll_deg, 2)};
  return reading;
}

contracts::BarometerReading BiasedBarometer(const ObservedAircraft& aircraft, const models::KnownBias& bias) {
  contracts::BarometerReading reading;
  reading.altitude_ellipsoid_m = aircraft.altitude_m + bias.height_m;
  reading.pressure_pa = models::PressureAt(reading.altitude_ellipsoid_m);
  reading.altitude_method = "known_bias_v1 demonstration";
  reading.altitude_variance_m2 = Power(bias.height_m, 2);
  return reading;
}

contracts::ImuReading ExactImu(const std::array<double, 3>& specific_force_mps2,
                               const std::array<double, 3>& angular_rate_radps, const models::KnownBias& bias) {
  contracts::ImuReading reading;
  reading.specific_force_mps2 = specific_force_mps2;
  reading.angular_rate_radps = angular_rate_radps;
  reading.accel_variance_m2ps4.fill(bias.numerical_variance_floor);
  reading.gyro_variance_rad2ps2.fill(bias.numerical_variance_floor);
  return reading;
}

}  // namespace aerodt::engine::simulation

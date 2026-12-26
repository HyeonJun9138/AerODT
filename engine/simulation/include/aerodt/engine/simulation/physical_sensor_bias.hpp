#pragma once

// Simple physical-side measurement errors over an immutable native observation: sensors with nothing but the known bias of
// the calibration demonstration. The twin takes it off again (engine/live_twin/domains/uam, uam_sensor_calibration).

#include <array>

#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/engine/simulation/observed_aircraft.hpp"
#include "aerodt/models/sensor_calibration.hpp"

namespace aerodt::engine::simulation {

// Values and variances. The number and the time of the reading are for the sampler to fill in.
[[nodiscard]] contracts::GnssReading BiasedGnss(const ObservedAircraft& aircraft, const models::KnownBias& bias);
[[nodiscard]] contracts::AhrsReading BiasedAhrs(const ObservedAircraft& aircraft, const models::KnownBias& bias);
[[nodiscard]] contracts::BarometerReading BiasedBarometer(const ObservedAircraft& aircraft, const models::KnownBias& bias);
[[nodiscard]] contracts::ImuReading ExactImu(const std::array<double, 3>& specific_force_mps2,
                                             const std::array<double, 3>& angular_rate_radps, const models::KnownBias& bias);

}  // namespace aerodt::engine::simulation

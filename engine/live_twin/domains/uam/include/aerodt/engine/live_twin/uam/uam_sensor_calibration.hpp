#pragma once

// Receiver-side inverse calibration. Never reads Physical truth or rewrites raw records: the caller hands over its copy.

#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/models/sensor_calibration.hpp"

namespace aerodt::engine::live_twin::uam {

// Take the known error off one reading and give it the variance of a reading without error.
void RemoveKnownBias(contracts::GnssReading& reading, const models::KnownBias& bias);
void RemoveKnownBias(contracts::AhrsReading& reading, const models::KnownBias& bias);
void RemoveKnownBias(contracts::BarometerReading& reading, const models::KnownBias& bias);

[[nodiscard]] bool DeclaresError(const contracts::SensorReadings& readings);

// The same for every reading that declares the known error. False, with the readings as they were, when one of them
// declares an error nobody knows.
[[nodiscard]] bool RemoveKnownBias(contracts::SensorReadings& readings, const models::KnownBias& bias);

// How far the known error moves a fix.
[[nodiscard]] double PositionBias(const models::KnownBias& bias);

}  // namespace aerodt::engine::live_twin::uam

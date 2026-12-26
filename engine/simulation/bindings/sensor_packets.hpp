#pragma once

// The dictionaries around the emulated sensors: the state of the flight model on one side, the values and variances of a
// packet on the other.

#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/dictionary.hpp"
#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/engine/simulation/observed_aircraft.hpp"

namespace aerodt::engine::simulation {

using communication::python::Member;
using communication::python::Read;

inline void ReadPlace(py::handle state, ObservedAircraft& aircraft) {
  Read(Member<"latitude_deg">(state), aircraft.latitude_deg);
  Read(Member<"longitude_deg">(state), aircraft.longitude_deg);
  Read(Member<"altitude_m">(state), aircraft.altitude_m);
}

inline void ReadAttitude(py::handle state, ObservedAircraft& aircraft) {
  Read(Member<"heading_deg">(state), aircraft.heading_deg);
  Read(Member<"pitch_deg">(state), aircraft.pitch_deg);
  Read(Member<"roll_deg">(state), aircraft.roll_deg);
}

inline void ReadVelocity(py::handle state, ObservedAircraft& aircraft) {
  Read(Member<"velocity_ned_mps">(state), aircraft.velocity_ned_mps);
}

// `values` and `uncertainty` of a packet. Three numbers become a list, as they arrive over the wire.
using Measurement = std::pair<py::dict, py::dict>;

inline Measurement MeasurementOf(const contracts::GnssReading& reading) {
  py::dict values, uncertainty;
  values["latitude_deg"] = reading.latitude_deg;
  values["longitude_deg"] = reading.longitude_deg;
  values["altitude_ellipsoid_m"] = reading.altitude_ellipsoid_m;
  values["velocity_ned_mps"] = reading.velocity_ned_mps;
  values["fix_type"] = reading.fix_type;
  values["satellites"] = reading.satellites;
  uncertainty["position_variance_ned_m2"] = reading.position_variance_ned_m2;
  uncertainty["velocity_variance_m2ps2"] = reading.velocity_variance_m2ps2;
  return {values, uncertainty};
}

inline Measurement MeasurementOf(const contracts::AhrsReading& reading) {
  py::dict values, uncertainty;
  values["heading_deg"] = reading.heading_deg;
  values["pitch_deg"] = reading.pitch_deg;
  values["roll_deg"] = reading.roll_deg;
  uncertainty["attitude_variance_deg2"] = reading.attitude_variance_deg2;
  return {values, uncertainty};
}

inline Measurement MeasurementOf(const contracts::BarometerReading& reading) {
  py::dict values, uncertainty;
  values["altitude_ellipsoid_m"] = reading.altitude_ellipsoid_m;
  values["pressure_pa"] = reading.pressure_pa;
  values["altitude_method"] = reading.altitude_method;
  uncertainty["altitude_variance_m2"] = reading.altitude_variance_m2;
  return {values, uncertainty};
}

inline Measurement MeasurementOf(const contracts::ImuReading& reading) {
  py::dict values, uncertainty;
  values["specific_force_mps2"] = reading.specific_force_mps2;
  values["angular_rate_radps"] = reading.angular_rate_radps;
  uncertainty["accel_variance_m2ps4"] = reading.accel_variance_m2ps4;
  uncertainty["gyro_variance_rad2ps2"] = reading.gyro_variance_rad2ps2;
  return {values, uncertainty};
}

}  // namespace aerodt::engine::simulation

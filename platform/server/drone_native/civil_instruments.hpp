#pragma once

#include <array>
#include <cstdint>

#include "aerodt/digital_twin/contracts/vehicle_state.hpp"

namespace aerodt::user_application::drone_native {

// Read-only identification of a live handle. Copy the two strings before the
// handle is released. Runway aircraft count powered propellers, not parked ones.
struct ModelIdentification {
  const char* model;
  const char* airframe;
  double mass_kg;
  std::int64_t step_ns;
  std::int32_t powered_rotor_count;
  std::int32_t tilt_count;
};

struct BarometerObservation {
  std::uint64_t sequence{};
  double time_s{}, pressure_pa{}, altitude_m{};
};
struct MagnetometerObservation {
  std::uint64_t sequence{};
  double time_s{}, heading_deg{};
  std::array<double, 3> field_body_ut{};
};
struct RangeObservation {
  std::uint64_t sequence{};
  double time_s{}, distance_m{};
  std::int32_t valid{};
};

// Ideal instruments attached to the center of the frame. Each samples the
// native tick at its own cadence, and holds its reading between samples.
struct CivilInstruments {
  BarometerObservation barometer;
  MagnetometerObservation magnetometer;
  RangeObservation rangefinder;

  void Sample(const digital_twin::contracts::VehicleState& state, double home_msl_m);
};

}  // namespace aerodt::user_application::drone_native

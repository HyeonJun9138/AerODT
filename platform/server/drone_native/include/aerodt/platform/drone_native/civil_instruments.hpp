#pragma once

// What the instruments of a civil aircraft read, and what its flight model says it is. The drones of this folder and the
// runway aircraft of drone_conventional carry the same ones.
//
// The C interfaces of both libraries hand these structures out as they are, so their members keep their places.

#include <array>
#include <cstdint>
#include <string>

#include "aerodt/engine/contracts/vehicle_state.hpp"

namespace aerodt::platform::drone_native {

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

// The same with its own strings, to keep.
struct AircraftIdentity {
  std::string model;
  std::string airframe;
  double mass_kg{};
  std::int64_t step_ns{};
  int powered_rotor_count{};
  int tilt_count{};

  AircraftIdentity() = default;
  explicit AircraftIdentity(const ModelIdentification& live)
      : model(live.model),
        airframe(live.airframe),
        mass_kg(live.mass_kg),
        step_ns(live.step_ns),
        powered_rotor_count(live.powered_rotor_count),
        tilt_count(live.tilt_count) {}
};

// A reading with sequence 0 has not been taken yet.
struct ImuObservation {
  std::uint64_t sequence{};
  double time_s{};
  std::array<double, 4> orientation_wxyz{};
  std::array<double, 3> angular_velocity_radps{}, specific_force_mps2{};
};
struct GpsObservation {
  std::uint64_t sequence{};
  double time_s{}, latitude_deg{}, longitude_deg{}, altitude_m{};
  std::array<double, 3> velocity_ned_mps{};
  std::int32_t has_3d_fix{};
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

  void Sample(const engine::contracts::VehicleState& state, double home_msl_m);
};

}  // namespace aerodt::platform::drone_native

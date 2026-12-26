#pragma once

// The air and the gravity around an aircraft of the VDT delivery (vendor/dynamic/physic/environment.py): the international
// standard atmosphere and the normal gravity of the WGS84 ellipsoid.
//
// Left out, because nothing in AerODT asks for it: air warmer or colder than the standard, by hand or by season and latitude,
// and a wind given by the direction it comes from.

namespace aerodt::engine::dynamics::vdt {

struct Environment {
  double altitude_m{};
  double temperature_k{};
  double pressure_pa{};
  double density_kg_m3{};
  double gravity_mps2{};
  double speed_of_sound_mps{};
  double dynamic_viscosity_pa_s{};
  double kinematic_viscosity_m2_s{};
  double density_altitude_m{};
};

// At one height. The air stays that of sea level below it and that of 20 km above it. A height or a latitude that is not
// finite counts as zero.
[[nodiscard]] Environment EnvironmentAt(double altitude_m, double latitude_deg);

// The same density and gravity without the rest, for the stages of the integration.
[[nodiscard]] double AirDensity(double altitude_m);
[[nodiscard]] double NormalGravity(double latitude_deg, double altitude_m);

}  // namespace aerodt::engine::dynamics::vdt

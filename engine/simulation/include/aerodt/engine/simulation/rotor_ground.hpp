#pragma once

// Local rotor clearance and quasi-steady, constant-power ground effect. SI units, body axes forward, right, down.

#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::simulation {

// How many times its thrust in free air a rotor gives close to a flat pad (1 or a little more).
// `up` is the part of the thrust axis that points away from the pad, `crossflow_squared` the airflow across the disk.
//
// Cheeseman & Bennett, ARC R&M 3021. Limit extrapolation close to a flat pad: keep the isolated-disk result down to one
// radius, fade the final radius smoothly to free air. Only the part of the wake aimed at the pad couples back to the
// disk. The angular weighting is an AeroDT approximation.
[[nodiscard]] double ThrustGain(double height_m, double radius_m, double up, double crossflow_squared, double thrust_n,
                                double air_density_kgpm3);

// Height of a rotor hub over the pad, from the height of the centre of gravity and the attitude.
[[nodiscard]] double DiskHeight(double centre_height_m, double roll_rad, double pitch_rad,
                                const foundation::math::Vector3& arm_m);

// One rotor of an aircraft in flight.
struct RotorDisk {
  double centre_height_m{};  // centre of gravity over the pad
  double roll_rad{};
  double pitch_rad{};
  foundation::math::Vector3 arm_m{};  // hub from the centre of gravity
  double radius_m{};
  double axis_forward{};  // the thrust axis: its part forward and its part up in the body
  double axis_up{};
  foundation::math::Vector3 air_mps{};  // body velocity through the air
  foundation::math::Vector3 rates_radps{};
  double thrust_n{};  // in free air
  double air_density_kgpm3{};
};

// ThrustGain where the hub really is, with the air it really meets.
[[nodiscard]] double DiskGain(const RotorDisk& rotor);

}  // namespace aerodt::engine::simulation

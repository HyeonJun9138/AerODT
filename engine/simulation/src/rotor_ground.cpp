#include "aerodt/engine/simulation/rotor_ground.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::math::Vector3;
namespace numeric = foundation::numeric;

double ThrustGain(double height_m, double radius_m, double up, double crossflow_squared, double thrust_n,
                  double air_density_kgpm3) {
  if (height_m >= 3. * radius_m || up <= 0. || thrust_n <= 0. || air_density_kgpm3 <= 0. || radius_m <= 0.) return 1.;
  const double ratio = numeric::MaxOf(1., height_m / radius_m);
  const double fade = numeric::MinOf(1., 3. - ratio);
  const double induced_squared = thrust_n / (2. * air_density_kgpm3 * numeric::kPi * radius_m * radius_m);
  const double image =
      numeric::Power(up / (4. * ratio), 2.) * induced_squared / (induced_squared + numeric::MaxOf(0., crossflow_squared));
  return 1. + fade * fade * (3. - 2. * fade) * image / (1. - image);
}

double DiskHeight(double centre_height_m, double roll_rad, double pitch_rad, const Vector3& arm_m) {
  return centre_height_m + arm_m.x * std::sin(pitch_rad) -
         std::cos(pitch_rad) * (arm_m.y * std::sin(roll_rad) + arm_m.z * std::cos(roll_rad));
}

double DiskGain(const RotorDisk& rotor) {
  const double height = DiskHeight(rotor.centre_height_m, rotor.roll_rad, rotor.pitch_rad, rotor.arm_m);
  if (height >= 3. * rotor.radius_m || rotor.thrust_n <= 0.) return 1.;
  const auto& [x, y, z] = rotor.arm_m;
  const auto& [p, q, r] = rotor.rates_radps;
  const Vector3& air = rotor.air_mps;
  const double in_plane = (air.x + q * z - r * y) * rotor.axis_up + (air.z + p * y - q * x) * rotor.axis_forward;
  const double lateral = air.y + r * x - p * z;
  const double vertical =
      std::sin(rotor.pitch_rad) * rotor.axis_forward + std::cos(rotor.pitch_rad) * std::cos(rotor.roll_rad) * rotor.axis_up;
  return ThrustGain(height, rotor.radius_m, vertical, numeric::Power(in_plane, 2.) + numeric::Power(lateral, 2.),
                    rotor.thrust_n, rotor.air_density_kgpm3);
}

}  // namespace aerodt::engine::simulation

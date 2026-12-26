#include "aerodt/engine/dynamics/vdt/vdt_environment.hpp"

#include <cmath>

#include "aerodt/engine/dynamics/vdt/vdt_earth_frames.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::geodesy::kWgs84SemiMajorM;
using foundation::numeric::ClampOf;
using foundation::numeric::Power;

constexpr double kStandardGravityMps2 = 9.80665;
constexpr double kGasConstantOfAir = 287.05287;  // J/(kg K)
constexpr double kHeatRatioOfAir = 1.4;

constexpr double kSeaLevelTemperatureK = 288.15;
constexpr double kSeaLevelPressurePa = 101325.0;
constexpr double kSeaLevelDensityKgM3 = 1.225;
constexpr double kLapseRateKPerM = -0.0065;
constexpr double kTropopauseM = 11000.0;
constexpr double kTropopauseTemperatureK = 216.65;
constexpr double kTopOfModelM = 20000.0;

// Sutherland's law.
constexpr double kReferenceViscosityPaS = 1.716e-5;
constexpr double kReferenceTemperatureK = 273.15;
constexpr double kSutherlandK = 110.4;

constexpr double kEquatorGravityMps2 = 9.7803253359;
constexpr double kGravityK = 0.00193185265;
constexpr double kGravityM = 0.003449786;

struct AirState {
  double temperature_k{};
  double pressure_pa{};
  double density_kg_m3{};
};

[[nodiscard]] double FiniteOrZero(double value) { return std::isfinite(value) ? value : 0.0; }

[[nodiscard]] AirState StandardAir(double altitude_m) {
  constexpr double kExponent = -kStandardGravityMps2 / (kLapseRateKPerM * kGasConstantOfAir);
  constexpr double kDecayPerM = kStandardGravityMps2 / (kGasConstantOfAir * kTropopauseTemperatureK);
  static const double tropopause_pressure =
      kSeaLevelPressurePa * Power(kTropopauseTemperatureK / kSeaLevelTemperatureK, kExponent);

  const double altitude = ClampOf(FiniteOrZero(altitude_m), 0.0, kTopOfModelM);
  AirState air;
  if (altitude <= kTropopauseM) {
    air.temperature_k = kSeaLevelTemperatureK + kLapseRateKPerM * altitude;
    air.pressure_pa = kSeaLevelPressurePa * Power(air.temperature_k / kSeaLevelTemperatureK, kExponent);
  } else {
    air.temperature_k = kTropopauseTemperatureK;
    air.pressure_pa = tropopause_pressure * std::exp(-kDecayPerM * (altitude - kTropopauseM));
  }
  air.density_kg_m3 = air.pressure_pa / (kGasConstantOfAir * air.temperature_k);
  return air;
}

// The height at which the standard troposphere has this density.
[[nodiscard]] double DensityAltitude(double density_kg_m3) {
  constexpr double kExponent = kStandardGravityMps2 / (-kLapseRateKPerM * kGasConstantOfAir) - 1.0;
  return kSeaLevelTemperatureK / -kLapseRateKPerM * (1.0 - Power(density_kg_m3 / kSeaLevelDensityKgM3, 1.0 / kExponent));
}

}  // namespace

double AirDensity(double altitude_m) { return StandardAir(altitude_m).density_kg_m3; }

double NormalGravity(double latitude_deg, double altitude_m) {
  const double altitude = FiniteOrZero(altitude_m);
  const double sine = std::sin(foundation::numeric::Radians(FiniteOrZero(latitude_deg)));
  const double sine2 = sine * sine;
  const double at_surface =
      kEquatorGravityMps2 * ((1.0 + kGravityK * sine2) / std::sqrt(1.0 - kDeliveryEccentricitySquared * sine2));
  const double height_factor =
      1.0 - 2.0 / kWgs84SemiMajorM * (1.0 + kDeliveryFlattening + kGravityM - 2.0 * kDeliveryFlattening * sine2) * altitude +
      3.0 / (kWgs84SemiMajorM * kWgs84SemiMajorM) * altitude * altitude;
  return at_surface * height_factor;
}

Environment EnvironmentAt(double altitude_m, double latitude_deg) {
  const AirState air = StandardAir(altitude_m);
  Environment result;
  result.altitude_m = FiniteOrZero(altitude_m);
  result.temperature_k = air.temperature_k;
  result.pressure_pa = air.pressure_pa;
  result.density_kg_m3 = air.density_kg_m3;
  result.gravity_mps2 = NormalGravity(latitude_deg, altitude_m);
  result.speed_of_sound_mps = std::sqrt(kHeatRatioOfAir * kGasConstantOfAir * air.temperature_k);
  result.dynamic_viscosity_pa_s = kReferenceViscosityPaS * Power(air.temperature_k / kReferenceTemperatureK, 1.5) *
                                  ((kReferenceTemperatureK + kSutherlandK) / (air.temperature_k + kSutherlandK));
  result.kinematic_viscosity_m2_s = result.dynamic_viscosity_pa_s / air.density_kg_m3;
  result.density_altitude_m = DensityAltitude(air.density_kg_m3);
  return result;
}

}  // namespace aerodt::engine::dynamics::vdt

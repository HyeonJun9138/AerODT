#include "aerodt/engine/dynamics/vdt/vdt_propeller.hpp"

#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::vdt {

using foundation::numeric::kPi;
using foundation::numeric::Power;
using foundation::numeric::Quotient;

Propeller::Propeller(const ParameterTable& parameters, LookupTable thrust_coefficient, LookupTable power_coefficient)
    : diameter_m_(parameters.Number("diameter")),
      diameter_4_(Power(diameter_m_, 4)),
      diameter_5_(Power(diameter_m_, 5)),
      thrust_coefficient_(std::move(thrust_coefficient)),
      power_coefficient_(std::move(power_coefficient)),
      from_tables_(thrust_coefficient_.Answers() && power_coefficient_.Answers()) {
  if (from_tables_) return;  // the file then names the tables where the constants would stand
  constant_thrust_coefficient_ = parameters.NumberOr("CT", 0.0);
  constant_power_coefficient_ = parameters.NumberOr("CP", 0.0);
}

PropellerReadings Propeller::Run(double speed_rpm, double inflow_mps, double pitch_deg, double air_density_kg_m3) const {
  const double density = std::isfinite(air_density_kg_m3) && air_density_kg_m3 > 0.0 ? air_density_kg_m3 : kSeaLevelAirDensity;
  const double speed_rps = speed_rpm / 60.0;
  const double speed_rad_s = speed_rps * (2 * kPi);
  const double advance_ratio = speed_rps == 0 ? 0.0 : Quotient(inflow_mps, diameter_m_ * speed_rps);

  const double thrust_coefficient =
      from_tables_ ? thrust_coefficient_.At(advance_ratio, pitch_deg) : constant_thrust_coefficient_;
  const double power_coefficient = from_tables_ ? power_coefficient_.At(advance_ratio, pitch_deg) : constant_power_coefficient_;

  PropellerReadings readings;
  readings.speed_rpm = speed_rpm;
  readings.speed_rps = speed_rps;
  readings.speed_rad_s = speed_rad_s;
  readings.pitch_deg = pitch_deg;
  readings.inflow_mps = inflow_mps;
  readings.air_density_kg_m3 = density;
  readings.thrust_n = thrust_coefficient * density * diameter_4_ * Power(speed_rps, 2);
  readings.power_w = power_coefficient * density * diameter_5_ * Power(speed_rps, 3);
  readings.torque_nm = speed_rps == 0 ? 0.0 : readings.power_w / speed_rad_s;
  return readings;
}

}  // namespace aerodt::engine::dynamics::vdt

#pragma once

// The propeller of the VDT delivery (vendor/dynamic/physic/propulsion/propeller.py): thrust and power from coefficient
// tables over the advance ratio and the blade pitch.

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_lookup_table.hpp"

namespace aerodt::engine::dynamics::vdt {

inline constexpr double kSeaLevelAirDensity = 1.225;  // kg/m3

// Every struct of readings names its members in ForEach the way the delivery's blackboard does, in its order.
struct PropellerReadings {
  double speed_rpm{};
  double speed_rps{};
  double speed_rad_s{};
  double pitch_deg{};
  double inflow_mps{};
  double air_density_kg_m3{};
  double thrust_n{};
  double torque_nm{};
  double power_w{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("rpm", speed_rpm);
    take("rps", speed_rps);
    take("omega", speed_rad_s);
    take("pitch", pitch_deg);
    take("inflow", inflow_mps);
    take("rho", air_density_kg_m3);
    take("Thrust", thrust_n);
    take("Torque", torque_nm);
    take("Power", power_w);
  }
};

class Propeller {
 public:
  // Needs `diameter`. The constants `CT` and `CP` of the file, zero where it has none, stand in for tables that cannot
  // answer: one that was not loaded or has too few nodes puts both coefficients on the constants.
  Propeller(const ParameterTable& parameters, LookupTable thrust_coefficient, LookupTable power_coefficient);

  // Without a usable air density the one at sea level is taken. A diameter of zero throws ZeroDivision.
  [[nodiscard]] PropellerReadings Run(double speed_rpm, double inflow_mps = 0.0, double pitch_deg = 0.0,
                                      double air_density_kg_m3 = kSeaLevelAirDensity) const;

 private:
  double diameter_m_;
  double diameter_4_;  // to the fourth and the fifth power
  double diameter_5_;
  LookupTable thrust_coefficient_;
  LookupTable power_coefficient_;
  bool from_tables_;
  double constant_thrust_coefficient_{};
  double constant_power_coefficient_{};
};

}  // namespace aerodt::engine::dynamics::vdt

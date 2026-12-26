#include "aerodt/engine/dynamics/multirotor/rotor.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::multirotor {

using foundation::numeric::Clip;
using foundation::numeric::kPi;
using foundation::numeric::LargerOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::SmallerOf;

RotorSet::RotorSet(const Properties& properties)
    : radius_m_(0.5 * properties.diameter_m),
      area_m2_(kPi * Power(radius_m_, 2)),
      lift_factor_(0.5 * properties.solidity * properties.lift_slope_per_rad),
      pitch_75_rad_(properties.pitch_75_rad),
      induced_factor_(properties.induced_factor),
      profile_factor_(properties.solidity * properties.profile_drag / 8.0),
      descent_limit_mps_(properties.descent_limit_mps) {}

RotorLoad RotorSet::Loads(double speed_radps, double axial_mps, double edge_mps, double density_kgm3) const {
  const double tip = speed_radps * radius_m_;
  const double axial = LargerOf(axial_mps, -descent_limit_mps_);
  const double edge_cap = kEdgewiseMuCap * tip;
  const double edge2 = SmallerOf(edge_mps * edge_mps, edge_cap * edge_cap);
  // K and b of the blade element relation T / (rho A) = K - b (V_a + v).
  const double k = lift_factor_ * pitch_75_rad_ * (tip * tip / 3.0 + 0.5 * edge2);
  const double b = 0.5 * lift_factor_ * tip;
  // 2 v^2 + (2 V_a + b) v + (b V_a - K) = 0; its discriminant is (2 V_a - b)^2 + 8 K >= 0.
  const double difference = 2.0 * axial - b;
  const double induced = LargerOf(0.0, 0.25 * (std::sqrt(difference * difference + 8.0 * k) - 2.0 * axial - b));

  const double thrust = density_kgm3 * area_m2_ * LargerOf(0.0, k - b * (axial + induced));
  const double power = (induced_factor_ * induced + axial) * thrust +
                       density_kgm3 * area_m2_ * profile_factor_ * tip * (tip * tip + 4.65 * edge2);
  return {.thrust_n = thrust, .torque_nm = power / LargerOf(speed_radps, 1.0), .power_w = power, .induced_mps = induced};
}

double RotorSet::SpeedFor(double thrust_n, double axial_mps, double edge_mps, double density_kgm3) const {
  const double axial = LargerOf(axial_mps, -descent_limit_mps_);
  const double loading = LargerOf(thrust_n, 0.0) / (density_kgm3 * area_m2_);
  const double induced = std::sqrt(0.25 * axial * axial + 0.5 * loading) - 0.5 * axial;
  // a V_t^2 - b V_t + c = 0, first with the edgewise term as it is, then (where the rotor would turn so slowly
  // that the edgewise flow passes the cap) with the capped term, which scales with V_t^2.
  const double b = 0.5 * lift_factor_ * (axial + induced);
  const double a = lift_factor_ * pitch_75_rad_ / 3.0;
  const double c = SmallerOf(0.5 * lift_factor_ * pitch_75_rad_ * edge_mps * edge_mps - loading, 0.0);
  double tip = (b + std::sqrt(b * b - 4.0 * a * c)) / (2.0 * a);
  if (edge_mps > kEdgewiseMuCap * tip) {
    const double capped = lift_factor_ * pitch_75_rad_ * (1.0 / 3.0 + 0.5 * Power(kEdgewiseMuCap, 2));
    tip = (b + std::sqrt(b * b + 4.0 * capped * loading)) / (2.0 * capped);
  }
  return tip / radius_m_;
}

double MotorSet::Available(double speed_radps, double bus_v) const {
  const double torque =
      torque_constant_nm_per_a * (modulation * bus_v - torque_constant_nm_per_a * speed_radps) / resistance_ohm;
  return Clip(torque, 0.0, peak_torque_nm);
}

double MotorSet::TopSpeed(double bus_v, double aero_coefficient) const {
  // Torque limit: c w^2 + d w = peak.
  const double c = aero_coefficient;
  const double d = drag_nm_per_radps;
  const double by_current = (std::sqrt(d * d + 4.0 * c * peak_torque_nm) - d) / (2.0 * c);
  // Voltage limit: c w^2 + d w = kt (m V - kt w) / R.
  const double g = Quotient(torque_constant_nm_per_a * torque_constant_nm_per_a, resistance_ohm);
  const double by_voltage =
      (std::sqrt(Power(d + g, 2) + 4.0 * c * torque_constant_nm_per_a * modulation * bus_v / resistance_ohm) - (d + g)) /
      (2.0 * c);
  return SmallerOf(by_current, by_voltage);
}

double MotorSet::Torque(double speed_radps, double target_radps, double aero_torque_nm, double bus_v, bool powered) const {
  if (!powered) return 0.0;
  const double demand =
      aero_torque_nm + drag_nm_per_radps * speed_radps + rotor_inertia_kgm2 * (target_radps - speed_radps) / time_constant_s;
  return SmallerOf(LargerOf(demand, 0.0), Available(speed_radps, bus_v));
}

double MotorSet::BusPower(double speed_radps, double torque_nm) const {
  const double current = torque_nm / torque_constant_nm_per_a;
  return (torque_nm * speed_radps + current * current * resistance_ohm) / controller_efficiency;
}

}  // namespace aerodt::engine::dynamics::multirotor

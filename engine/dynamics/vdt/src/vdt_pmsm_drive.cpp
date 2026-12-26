#include "aerodt/engine/dynamics/vdt/vdt_pmsm_drive.hpp"

#include <cmath>
#include <limits>
#include <string_view>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;

constexpr double kRpmPerRadS = 60 / (2 * kPi);

[[nodiscard]] double FiniteOrZero(double value) { return std::isfinite(value) ? value : 0.0; }
[[nodiscard]] double PositiveOrZero(double value) { return std::isfinite(value) && value >= 0.0 ? value : 0.0; }
[[nodiscard]] bool IsPositive(double value) { return std::isfinite(value) && value > 0.0; }

}  // namespace

ConverterParameters ConverterParameters::FromTable(const ParameterTable& table) {
  return {
      .mosfet_resistance_ohm = table.Number("resistance_mosfet"),
      .diode_voltage_drop_v = table.Number("voltage_drop_diode"),
      .diode_resistance_ohm = table.Number("resistance_diode"),
      .inductance_h = table.Number("inductance"),
  };
}

ConverterReadings Convert(const ConverterParameters& converter, double input_voltage_v, double output_voltage_v,
                          double current_a) {
  ConverterReadings readings;
  readings.input_voltage_v = input_voltage_v;
  readings.output_voltage_v = output_voltage_v;
  readings.current_a = current_a;
  if (input_voltage_v == 0) return readings;

  const bool boost = output_voltage_v > input_voltage_v;
  const double duty = boost ? input_voltage_v / output_voltage_v : output_voltage_v / input_voltage_v;
  const double output_power = current_a * output_voltage_v;
  const double mosfet_loss = duty * Power(current_a, 2) * converter.mosfet_resistance_ohm;
  const double diode_loss = converter.diode_voltage_drop_v * current_a * (1 - duty) +
                            converter.diode_resistance_ohm * duty * Power(current_a, 2);
  const double inductor_loss = converter.inductance_h * Power(current_a, 2);  // the delivery takes no resistance here

  readings.duty = duty;
  readings.loss_w = mosfet_loss + diode_loss + inductor_loss;
  readings.input_power_w = output_power + readings.loss_w;
  if (output_power != 0 && readings.input_power_w != 0) readings.efficiency = output_power / readings.input_power_w;
  return readings;
}

InverterParameters InverterParameters::FromTable(const ParameterTable& table) {
  return {
      .mosfet_voltage_drop_v = table.Number("voltage_drop_mosfet"),
      .mosfet_resistance_ohm = table.Number("resistance_mosfet"),
      .diode_voltage_drop_v = table.Number("voltage_drop_diode"),
      .diode_resistance_ohm = table.Number("resistance_diode"),
      // The switching energies are in millijoules.
      .switching_loss_w =
          table.Number("switch_freq") * (table.Number("switch_energy_on") - table.Number("switch_energy_off")) * 0.001,
      .nominal_voltage_v = table.Positive("voltage_nominal"),
      .current_max_a = table.Positive("current_max"),
  };
}

InverterReadings Invert(const InverterParameters& inverter, double throttle, double supply_voltage_v, double motor_current_a) {
  InverterReadings readings;
  readings.throttle_asked = FiniteOrZero(throttle);
  readings.throttle = MinOf(MaxOf(readings.throttle_asked, 0.0), 1.0);
  readings.throttle_clipped = readings.throttle_asked != readings.throttle;
  readings.supply_voltage_v = PositiveOrZero(supply_voltage_v);
  readings.output_voltage_v = readings.supply_voltage_v * readings.throttle;
  readings.modulation = readings.supply_voltage_v != 0 ? readings.output_voltage_v / readings.supply_voltage_v : 0.0;

  const double current = PositiveOrZero(motor_current_a);
  const double effective_current = readings.modulation > 0 ? current * std::sqrt(readings.modulation) : 0.0;
  readings.mosfet_loss_w =
      inverter.mosfet_voltage_drop_v * current + inverter.mosfet_resistance_ohm * Power(effective_current, 2);
  readings.diode_loss_w = inverter.diode_voltage_drop_v * current + inverter.diode_resistance_ohm * Power(effective_current, 2);
  readings.switching_loss_w = inverter.switching_loss_w;
  readings.loss_w = readings.mosfet_loss_w + readings.diode_loss_w + readings.switching_loss_w;
  return readings;
}

PmsmParameters PmsmParameters::FromTable(const ParameterTable& table) {
  const auto rating = [&](std::string_view name) {
    return table.Positive(name).value_or(std::numeric_limits<double>::infinity());
  };
  return {
      .back_emf_v_per_rpm = Quotient(1.0, table.Number("kv")),
      .resistance_ohm = table.Number("resistance"),
      .inductance_h = MaxOf(table.Number("inductance"), 1e-12),
      .torque_nm_per_a = table.Number("kt"),
      .friction_nm_s = table.Number("fric_coeff"),
      .inertia_kg_m2 = table.Number("inertia"),
      .current_peak_a = rating("current_peak"),
      .current_continuous_a = rating("current_cont"),
      .power_peak_w = rating("power_peak"),
      .power_continuous_w = rating("power_cont"),
      .torque_peak_nm = rating("torque_peak"),
      .torque_continuous_nm = rating("torque_cont"),
      .speed_max_rpm = rating("rpm_max"),
  };
}

void PmsmMotor::SetState(double current_a, double speed_rad_s, double angle_rad) {
  current_a_ = current_a;
  speed_rad_s_ = speed_rad_s;
  angle_rad_ = angle_rad;
}

void PmsmMotor::RunElectrical(double voltage_v, double back_emf_factor, std::optional<double> current_limit_a) {
  const PmsmParameters& motor = parameters_;
  voltage_v = PositiveOrZero(voltage_v);
  if (!IsPositive(back_emf_factor)) back_emf_factor = 1.0;
  double limit = motor.current_peak_a;
  if (current_limit_a && IsPositive(*current_limit_a)) limit = MinOf(limit, *current_limit_a);

  const double speed_rpm = speed_rad_s_ * kRpmPerRadS;
  const double back_emf = motor.back_emf_v_per_rpm * speed_rpm * back_emf_factor;

  // Second order Runge-Kutta for the current through the winding.
  const double slope = (voltage_v - motor.resistance_ohm * current_a_ - back_emf) / motor.inductance_h;
  const double middle_current = current_a_ + (slope * time_step_s_ / 2);
  const double middle_slope = (voltage_v - motor.resistance_ohm * middle_current - back_emf) / motor.inductance_h;
  const double free_current = FiniteOrZero(current_a_ + (time_step_s_ / 2) * (slope + middle_slope));

  const bool at_limit = free_current > limit;
  const bool below_zero = !at_limit && free_current < 0;
  current_a_ = at_limit ? limit : below_zero ? 0.0 : free_current;

  PmsmReadings& now = readings_;
  now.voltage_v = voltage_v;
  now.back_emf_v = back_emf;
  now.back_emf_factor = back_emf_factor;
  now.current_a = current_a_;
  now.current_before_limits_a = free_current;
  now.current_limit_a = limit;
  now.speed_rpm = speed_rpm;
  now.electric_torque_nm = motor.torque_nm_per_a * current_a_;
  now.friction_torque_nm = motor.friction_nm_s * speed_rad_s_;
  now.torque_nm = now.electric_torque_nm - now.friction_torque_nm;
  now.electric_power_w = voltage_v * current_a_;
  now.mechanical_power_w = now.torque_nm * speed_rad_s_;
  now.efficiency = now.electric_power_w != 0 ? FiniteOrZero(now.mechanical_power_w / now.electric_power_w) : 0.0;
  now.at_current_peak = at_limit && free_current > motor.current_peak_a;
  now.at_current_limit = at_limit;
  now.over_continuous_current = current_a_ > motor.current_continuous_a;
  now.current_held_at_zero = below_zero;
  now.over_peak_power = now.electric_power_w > motor.power_peak_w;
  now.over_continuous_power = now.electric_power_w > motor.power_continuous_w;
  now.over_peak_torque = std::fabs(now.torque_nm) > motor.torque_peak_nm;
  now.over_continuous_torque = std::fabs(now.torque_nm) > motor.torque_continuous_nm;
  now.over_speed = speed_rpm > motor.speed_max_rpm;
}

void PmsmMotor::RunMechanical(double load_torque_nm, double propeller_inertia_kg_m2, double gear_ratio) {
  PmsmReadings& now = readings_;
  now.load_torque_nm = FiniteOrZero(load_torque_nm);
  now.propeller_inertia_kg_m2 = PositiveOrZero(propeller_inertia_kg_m2);
  now.gear_ratio = IsPositive(gear_ratio) ? gear_ratio : 1.0;
  now.reflected_inertia_kg_m2 = Quotient(now.propeller_inertia_kg_m2, Power(now.gear_ratio, 2));
  now.inertia_kg_m2 = MaxOf(parameters_.inertia_kg_m2 + now.reflected_inertia_kg_m2, 1e-12);
  now.acceleration_rad_s2 = (now.torque_nm - now.load_torque_nm) / now.inertia_kg_m2;
  speed_rad_s_ += now.acceleration_rad_s2 * time_step_s_;
  now.speed_held_at_zero = !std::isfinite(speed_rad_s_) || speed_rad_s_ < 0.0;
  if (now.speed_held_at_zero) speed_rad_s_ = 0.0;
  angle_rad_ += speed_rad_s_ * time_step_s_;
  now.speed_rad_s = speed_rad_s_;
  now.speed_rpm = speed_rad_s_ * kRpmPerRadS;
  now.angle_rad = angle_rad_;
}

}  // namespace aerodt::engine::dynamics::vdt

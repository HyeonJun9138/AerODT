#include "aerodt/engine/dynamics/vdt/vdt_bldc_drive.hpp"

#include <cmath>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;

}  // namespace

HeatBalance HeatBalance::FromTable(const ParameterTable& table, double heat_capacity_j_per_k, double conductance_w_per_k) {
  return {
      .heat_capacity_j_per_k = MaxOf(table.FiniteOr("thermal_capacitance", heat_capacity_j_per_k), 1e-9),
      .conductance_w_per_k = MaxOf(table.FiniteOr("thermal_conductance", conductance_w_per_k), 0.0),
      .ambient_c = table.FiniteOr("ambient_temperature", 25.0),
  };
}

double HeatBalance::Advance(double temperature_c, double loss_w, double seconds) const {
  const double cooling = conductance_w_per_k * (temperature_c - ambient_c);
  return temperature_c + (MaxOf(0.0, loss_w) - cooling) * seconds / heat_capacity_j_per_k;
}

SpeedControllerParameters SpeedControllerParameters::FromTable(const ParameterTable& table) {
  return {
      .nominal_voltage_v = table.Number("voltage_nominal"),
      .pulse_min_us = table.Number("MinPWM"),
      .pulse_max_us = table.Number("MaxPWM"),
      .current_max_a = table.Number("current_max"),
      .resistance_ohm = table.Number("resistance"),
      .voltage_max_v = table.Number("voltage_max"),
      .initial_temperature_c = table.FiniteOr("temperature_initial", 25.0),
      .warning_temperature_c = table.FiniteOr("temperature_warning", 100.0),
      .heat = HeatBalance::FromTable(table, 80.0, 1.0),
  };
}

SpeedController::SpeedController(const SpeedControllerParameters& parameters) : parameters_(parameters) { Initialize(); }

void SpeedController::Initialize() {
  current_a_ = 0.0;
  temperature_c_ = parameters_.initial_temperature_c;
}

void SpeedController::Run(double throttle, std::optional<double> bus_voltage_v) {
  const SpeedControllerParameters& esc = parameters_;
  SpeedControllerReadings& now = readings_;
  now.throttle = throttle;
  now.bus_voltage_v = bus_voltage_v.value_or(esc.nominal_voltage_v);
  now.pulse_us = throttle * (esc.pulse_max_us - esc.pulse_min_us) + esc.pulse_min_us;

  now.current_a = MaxOf(0.0, current_a_);
  now.at_current_limit = now.current_a > esc.current_max_a;
  now.limited_current_a = now.at_current_limit ? esc.current_max_a : now.current_a;
  const double current = now.limited_current_a;

  now.voltage_drop_v = current * esc.resistance_ohm;
  double output = throttle * now.bus_voltage_v - now.voltage_drop_v;
  if (output > esc.voltage_max_v) output = esc.voltage_max_v;
  if (output < 0.0) output = 0.0;
  now.output_voltage_v = output;

  now.loss_w = current * current * esc.resistance_ohm;
  now.output_power_w = MaxOf(0.0, output * current);
  now.input_power_w = now.output_power_w + now.loss_w;
  now.efficiency = now.input_power_w > 1e-9 ? now.output_power_w / now.input_power_w : 0.0;

  temperature_c_ = esc.heat.Advance(temperature_c_, now.loss_w, time_step_s_);
  now.temperature_c = temperature_c_;
  now.thermal_warning = temperature_c_ >= esc.warning_temperature_c;
}

BldcParameters BldcParameters::FromTable(const ParameterTable& table) {
  return {
      .speed_rpm_per_v = table.Number("kv"),
      .inductance_h = table.Number("inductance"),
      .torque_nm_per_a = table.Number("kt"),
      .current_peak_a = table.Number("current_peak"),
      .current_idle_a = table.Number("current_idle"),
      .resistance_ohm = MaxOf(table.FiniteOr("resistance", 0.001), 1e-9),
      .resistance_growth_per_k = table.FiniteOr("resistance_temp_coeff", 0.0039),
      .resistance_reference_c = table.FiniteOr("temperature_ref", 25.0),
      .initial_temperature_c = table.FiniteOr("temperature_initial", 25.0),
      .warning_temperature_c = table.FiniteOr("temperature_warning", 120.0),
      .derate_temperature_c = table.FiniteOr("temperature_derate_warning", 140.0),
      .heat = HeatBalance::FromTable(table, 45.0, 1.2),
      .noise_reference_rpm = MaxOf(table.FiniteOr("noise_reference_rpm", 2500.0), 1.0),
      .noise_reference_dba = table.FiniteOr("noise_reference_dba", 78.0),
      .vibration_reference_rpm = MaxOf(table.FiniteOr("rpm_max", 12000.0), 1.0),
      .vibration_reference_torque_nm = MaxOf(table.FiniteOr("torque_reference", 1.0), 1.0),
  };
}

BldcMotor::BldcMotor(const BldcParameters& parameters) : parameters_(parameters) { Initialize(); }

void BldcMotor::Initialize(double current_a, double speed_rad_s) {
  current_a_ = current_a;
  speed_rad_s_ = speed_rad_s;
  temperature_c_ = parameters_.initial_temperature_c;
}

void BldcMotor::Run(double voltage_v) {
  const BldcParameters& motor = parameters_;
  double speed_rpm = speed_rad_s_ * 60.0 / (2.0 * kPi);
  if (speed_rpm < 0.0) speed_rpm = 0.0;

  const double back_emf = Quotient(speed_rpm, motor.speed_rpm_per_v);
  const double resistance = Resistance();

  // Second order Runge-Kutta for the current through the winding.
  const double slope = Quotient(voltage_v - current_a_ * resistance - back_emf, motor.inductance_h);
  const double middle_current = current_a_ + slope * time_step_s_ / 2.0;
  const double middle_slope = (voltage_v - middle_current * resistance - back_emf) / motor.inductance_h;
  current_a_ = current_a_ + (time_step_s_ / 2.0) * (slope + middle_slope);
  current_a_ = MaxOf(0.0, MinOf(current_a_, motor.current_peak_a));

  const double torque = MaxOf(0.0, motor.torque_nm_per_a * (current_a_ - motor.current_idle_a));
  const double electric_power = MaxOf(0.0, voltage_v) * current_a_;
  const double mechanical_power = torque * MaxOf(0.0, speed_rad_s_);
  const double copper_loss = current_a_ * current_a_ * resistance;
  const double efficiency = electric_power > 1e-9 ? mechanical_power / electric_power : 0.0;
  temperature_c_ = motor.heat.Advance(temperature_c_, copper_loss, time_step_s_);

  BldcReadings& now = readings_;
  now.speed_rpm = speed_rpm;
  now.speed_rad_s = speed_rad_s_;
  now.voltage_v = voltage_v;
  now.current_a = current_a_;
  now.torque_nm = torque;
  now.temperature_c = temperature_c_;
  now.resistance_ohm = resistance;
  now.electric_power_w = electric_power;
  now.mechanical_power_w = mechanical_power;
  now.copper_loss_w = copper_loss;
  now.loss_w = MaxOf(0.0, electric_power - mechanical_power);
  now.efficiency = MaxOf(0.0, MinOf(1.0, efficiency));
  now.noise_dba = Noise(speed_rpm);
  now.vibration_g = Vibration(speed_rpm, torque);
  now.thermal_warning = temperature_c_ >= motor.warning_temperature_c;
  now.derate_warning = temperature_c_ >= motor.derate_temperature_c;
}

void BldcMotor::Accelerate(double change_rad_s) {
  speed_rad_s_ += change_rad_s;
  if (speed_rad_s_ < 0.0) speed_rad_s_ = 0.0;
}

double BldcMotor::Resistance() const {
  const BldcParameters& motor = parameters_;
  const double growth = 1.0 + motor.resistance_growth_per_k * (temperature_c_ - motor.resistance_reference_c);
  return MaxOf(1e-9, motor.resistance_ohm * growth);
}

double BldcMotor::Noise(double speed_rpm) const {
  const double speed = MaxOf(MaxOf(0.0, speed_rpm), 1.0);
  const double noise = parameters_.noise_reference_dba + 20.0 * std::log10(speed / parameters_.noise_reference_rpm);
  return MaxOf(40.0, MinOf(140.0, noise));
}

double BldcMotor::Vibration(double speed_rpm, double torque_nm) const {
  const double speed_share = MaxOf(0.0, speed_rpm) / parameters_.vibration_reference_rpm;
  const double torque_share = MaxOf(0.0, torque_nm) / parameters_.vibration_reference_torque_nm;
  const double vibration = 0.05 + 0.65 * speed_share + 0.15 * MinOf(torque_share, 2.0);
  return MaxOf(0.0, MinOf(20.0, vibration));
}

}  // namespace aerodt::engine::dynamics::vdt

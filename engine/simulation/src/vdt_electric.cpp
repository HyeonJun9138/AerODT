#include "aerodt/engine/simulation/vdt_electric.hpp"

#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using models::Limit;

constexpr double kRadiansPerSecondPerRpm = 2 * kPi / 60;
constexpr double kSpeedGainPerS = 12.0;
// Below this the propeller stands still for the plant.
constexpr double kStandstillRadps = 0.01;

}  // namespace

double DischargeCurrentA(const CellBank& cells, double limit_a, double cutoff_v, double reserve_v) {
  const double headroom = cells.open_circuit_v - cutoff_v - reserve_v;
  return cells.resistance_ohm > 0.0 ? Limit(headroom * cells.parallel / cells.resistance_ohm, 0.0, limit_a) : limit_a;
}

double TerminalLimitW(const CellBank& cells, double current_a) {
  if (cells.resistance_ohm > 0.0)
    current_a = MinOf(current_a, cells.open_circuit_v * cells.parallel / (2.0 * cells.resistance_ohm));
  return cells.series * current_a * (cells.open_circuit_v - Quotient(current_a * cells.resistance_ohm, cells.parallel));
}

Battery::Battery(const PackDefinition& definition)
    : definition_(definition),
      series_(definition.cells_in_series * definition.modules_in_series * definition.packs),
      parallel_(definition.cells_in_parallel * definition.modules_in_parallel),
      capacity_ah_(definition.cell_capacity_ah * parallel_),
      current_limit_a_(definition.cell_rate_limit * capacity_ah_),
      charge_(definition.charge) {
  Advance(0.0, 0.0, 20.0);
}

void Battery::Advance(double current_a, double dt_s, double ambient_c) {
  current_a_ = charge_ > 0 ? Limit(current_a, 0.0, current_limit_a_) : 0.0;
  charge_ = MaxOf(0.0, charge_ - Quotient(current_a_ * dt_s, 3600 * capacity_ah_));
  open_circuit_v_ = definition_.open_circuit_v->At(charge_);
  const double cell_a = Quotient(current_a_, parallel_);
  cell_v_ = open_circuit_v_ - cell_a * definition_.cell_resistance_ohm;
  voltage_v_ = MaxOf(0.0, cell_v_ * series_);
  enabled_ = cell_v_ >= definition_.cell_cutoff_v && charge_ > 0.0;
  const double cell_loss_w = Power(cell_a, 2) * definition_.cell_resistance_ohm;
  loss_w_ = cell_loss_w * series_ * parallel_;
  temperature_c_ += Quotient(dt_s * (cell_loss_w - definition_.cell_heat_transfer_wpk * (temperature_c_ - ambient_c)),
                             definition_.cell_heat_capacity_jpk);
  power_w_ = voltage_v_ * current_a_;
  energy_wh_ += power_w_ * dt_s / 3600;
}

CellBank Battery::Cells() const { return {open_circuit_v_, definition_.cell_resistance_ohm, series_, parallel_}; }

double Battery::DischargeBudgetA(double reserve_v) const {
  return DischargeCurrentA(Cells(), current_limit_a_, definition_.cell_cutoff_v, reserve_v);
}

double Battery::DischargeLimitW(double reserve_v) const {
  return enabled_ ? TerminalLimitW(Cells(), DischargeBudgetA(reserve_v)) : 0.0;
}

PackTelemetry Battery::Telemetry() const {
  return {.soc_pct = 100 * charge_,
          .voltage_v = voltage_v_,
          .current_a = current_a_,
          .cell_v = cell_v_,
          .cell_ocv_v = open_circuit_v_,
          .cutoff_v = definition_.cell_cutoff_v,
          .capacity_ah = capacity_ah_,
          .energy_wh = energy_wh_,
          .power_w = power_w_,
          .loss_w = loss_w_,
          .cell_temperature_c = temperature_c_,
          .enabled = enabled_};
}

ElectricDrive::ElectricDrive(std::shared_ptr<const models::Kp2AircraftModel> aircraft, const DriveDefinition& definition)
    : aircraft_(std::move(aircraft)),
      definition_(definition),
      current_limit_a_(MinOf(definition.motor_current_limit_a, definition.inverter_current_limit_a)),
      voltage_limit_v_(MinOf(definition.inverter_voltage_limit_v,
                             definition.motor_voltage_limit_v.value_or(definition.inverter_voltage_limit_v))),
      torque_limit_nm_(definition.torque_limit_nm.value_or(current_limit_a_ * definition.torque_constant_nmpa)),
      power_limit_w_(definition.power_limit_w.value_or(definition.power_w)),
      inertia_kgm2_(aircraft_->propeller_inertia_kgm2 + definition.motor_inertia_kgm2 * Power(aircraft_->gear_ratio, 2)) {}

double ElectricDrive::AvailableRps(const RotorFlow& flow, double bus_v, double duty_limit) const {
  if (duty_limit == 0) return 0.0;
  const DriveDefinition& d = definition_;
  const double gear = aircraft_->gear_ratio, diameter = aircraft_->rotor_diameter_m;
  const double diameter_5 = Power(diameter, 5);
  const double voltage = MinOf(bus_v, voltage_limit_v_) * duty_limit;
  double low = 0.0;
  double high = Quotient(aircraft_->motor_rpm_limit, 60 * gear);
  for (int halving = 0; halving < 11; ++halving) {
    const double n = (low + high) * 0.5;
    const double motor_rpm = n * 60 * gear;
    const double current =
        Limit(Quotient(voltage - Quotient(motor_rpm, d.speed_constant_rpmpv), d.resistance_ohm + d.inverter_resistance_ohm),
              0.0, current_limit_a_);
    const double motor_torque =
        MaxOf(0.0, d.torque_constant_nmpa * (current - d.idle_current_a) - d.friction_nms * motor_rpm * 2 * kPi / 60);
    const double torque = MinOf(torque_limit_nm_, motor_torque) * d.gear_efficiency * gear;
    const double advance_ratio = Quotient(flow.axial_mps, MaxOf(0.01, n) * diameter);
    const double load =
        flow.air_density_kgpm3 * Power(n, 3) * diameter_5 * aircraft_->power_coefficient->At(advance_ratio, flow.blade_deg);
    if (load <= MinOf(power_limit_w_, torque * n * 2 * kPi)) {
      low = n;
    } else {
      high = n;
    }
  }
  return low;
}

void ElectricDrive::Demand(double thrust_n, const RotorFlow& flow) {
  target_thrust_n_ = MaxOf(0.0, thrust_n);
  if (thrust_n <= 0.0001) {
    target_rpm_ = 0.0;
    return;
  }
  const double diameter = aircraft_->rotor_diameter_m;
  const double diameter_4 = Power(diameter, 4);
  double low = 0.01;
  double high = Quotient(aircraft_->motor_rpm_limit, 60 * aircraft_->gear_ratio);
  for (int halving = 0; halving < 13; ++halving) {
    const double n = (low + high) * 0.5;
    const double advance_ratio = Quotient(flow.axial_mps, diameter * n);
    const double thrust =
        aircraft_->thrust_coefficient->At(advance_ratio, flow.blade_deg) * flow.air_density_kgpm3 * n * n * diameter_4;
    if (thrust < thrust_n) {
      low = n;
    } else {
      high = n;
    }
  }
  target_rpm_ = 30 * (low + high);
}

double ElectricDrive::Advance(double propeller_rpm, double load_w, double bus_v, double dt_s) {
  const DriveDefinition& d = definition_;
  const double gear = aircraft_->gear_ratio;
  const double shaft_speed = propeller_rpm * kRadiansPerSecondPerRpm;
  const double motor_speed = shaft_speed * gear;
  back_emf_v_ = Quotient(propeller_rpm * gear, d.speed_constant_rpmpv);
  // The speed loop requests torque from measured prop load and rotor inertia.
  const double load_torque = load_w / MaxOf(1.0, shaft_speed);
  const double acceleration_torque = (target_rpm_ - propeller_rpm) * kRadiansPerSecondPerRpm * inertia_kgm2_ * kSpeedGainPerS;
  const double motor_torque =
      Quotient(load_torque + acceleration_torque, gear * d.gear_efficiency) + d.friction_nms * motor_speed;
  const double current_goal = Limit(Quotient(motor_torque, d.torque_constant_nmpa) + d.idle_current_a, 0.0, current_limit_a_);
  const double supply_v = MinOf(voltage_limit_v_, bus_v);
  duty_ = target_rpm_ > 0 && supply_v > 0
              ? Limit((back_emf_v_ + current_goal * (d.resistance_ohm + d.inverter_resistance_ohm)) / MaxOf(1.0, supply_v), 0.0,
                      duty_limit_)
              : 0.0;
  const double decay = std::exp(Quotient(-dt_s * d.resistance_ohm, d.inductance_h));
  const double inverter_drop_v = current_a_ * d.inverter_resistance_ohm;
  const auto winding_current = [&](double duty) {
    const double terminal_v = MaxOf(0.0, duty * supply_v - inverter_drop_v);
    const double steady = Quotient(terminal_v - back_emf_v_, d.resistance_ohm);
    return Limit(steady + (current_a_ - steady) * decay, 0.0, current_limit_a_);
  };
  const auto over_budget = [&](double duty, double current) {
    return duty * supply_v * current > bus_budget_a_ * MaxOf(1.0, bus_v);
  };

  double current = winding_current(duty_);
  const bool bus_limited = over_budget(duty_, current);
  if (bus_limited) {
    // Limit the actual PWM command. Motor torque, pack sag and the cutoff still follow the electrical model at the resulting
    // operating point.
    double low = 0.0, high = duty_;
    for (int halving = 0; halving < 10; ++halving) {
      const double middle = (low + high) / 2;
      if (over_budget(middle, winding_current(middle))) {
        high = middle;
      } else {
        low = middle;
      }
    }
    duty_ = low;
    current = winding_current(low);
  }
  voltage_v_ = MaxOf(0.0, duty_ * supply_v - inverter_drop_v);
  current_a_ = current;
  electrical_w_ = voltage_v_ * current_a_;
  bus_current_a_ = duty_ * supply_v * current_a_ / MaxOf(bus_v, 1.0);
  torque_nm_ =
      Limit(d.torque_constant_nmpa * (current_a_ - d.idle_current_a) - d.friction_nms * motor_speed, 0.0, torque_limit_nm_);
  // JSBSim normally divides shaft power by omega. Its standstill branch uses 1 ft lb/s. Start with the equivalent static
  // torque and transfer to T*omega once spinning.
  const double torque_at_propeller = torque_nm_ * gear * d.gear_efficiency;
  // The native prop integrates its own inertia. Reflect motor inertia in its acceleration.
  const double inertia_ratio = Quotient(aircraft_->propeller_inertia_kgm2, inertia_kgm2_);
  const double delivered = load_torque + (torque_at_propeller - load_torque) * inertia_ratio;
  // At zero duty the reference feeds zero motor power to the propeller once current decays. Let JSBSim integrate its inertia
  // and aerodynamic load, including wind-driven rotation.
  shaft_w_ = duty_ != 0.0 || torque_nm_ != 0.0
                 ? Limit(delivered * (shaft_speed > kStandstillRadps ? shaft_speed : 1.0), 0.0, power_limit_w_)
                 : 0.0;
  pulse_us_ = d.shortest_pulse_us + duty_ * (d.longest_pulse_us - d.shortest_pulse_us);
  limited_ = bus_limited || current_a_ >= 0.999 * current_limit_a_ || duty_ >= 0.999 || shaft_w_ >= 0.999 * power_limit_w_;
  return Quotient(shaft_w_, d.power_w);
}

DriveTelemetry ElectricDrive::Telemetry() const {
  return {.target_rpm = target_rpm_,
          .target_thrust_n = target_thrust_n_,
          .duty = duty_,
          .voltage_v = voltage_v_,
          .current_a = current_a_,
          .back_emf_v = back_emf_v_,
          .torque_nm = torque_nm_,
          .electrical_w = electrical_w_,
          .shaft_w = shaft_w_,
          .bus_current_a = bus_current_a_,
          .inverter_current_a = current_a_,
          .inverter_drop_v = current_a_ * definition_.inverter_resistance_ohm,
          .pwm_us = definition_.longest_pulse_us != 0.0 ? std::optional(pulse_us_) : std::nullopt,
          .limited = limited_};
}

void PackTelemetry::WriteTo(foundation::records::RecordWriter& record) const {
  record.Set("soc_pct", soc_pct);
  record.Set("voltage_v", voltage_v);
  record.Set("current_a", current_a);
  record.Set("cell_v", cell_v);
  record.Set("cell_ocv_v", cell_ocv_v);
  record.Set("cutoff_v", cutoff_v);
  record.Set("capacity_ah", capacity_ah);
  record.Set("energy_wh", energy_wh);
  record.Set("power_w", power_w);
  record.Set("loss_w", loss_w);
  record.Set("cell_temperature_c", cell_temperature_c);
  record.Set("enabled", enabled);
}

void DriveTelemetry::WriteTo(foundation::records::RecordWriter& record) const {
  record.Set("target_rpm", target_rpm);
  record.Set("target_thrust_n", target_thrust_n);
  record.Set("duty", duty);
  record.Set("voltage_v", voltage_v);
  record.Set("current_a", current_a);
  record.Set("back_emf_v", back_emf_v);
  record.Set("torque_nm", torque_nm);
  record.Set("electrical_w", electrical_w);
  record.Set("shaft_w", shaft_w);
  record.SetOrNull("bus_current_a", bus_current_a);
  record.Set("inverter_current_a", inverter_current_a);
  record.SetOrNull("inverter_drop_v", inverter_drop_v);
  record.SetOrNull("pwm_us", pwm_us);
  record.Set("limited", limited);
}

}  // namespace aerodt::engine::simulation

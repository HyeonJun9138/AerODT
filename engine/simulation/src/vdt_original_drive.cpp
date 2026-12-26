#include "aerodt/engine/simulation/vdt_original_drive.hpp"

#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::Quotient;
using models::Limit;

constexpr double kSpeedGainPerS = 10.0;

[[nodiscard]] std::optional<double> IfFinite(double value) {
  return std::isfinite(value) ? std::optional(value) : std::nullopt;
}

// The first part of a kind has no number behind its name.
[[nodiscard]] std::string PathOf(const std::string& part, std::size_t index) {
  return "propulsion/" + part + (index ? "[" + std::to_string(index) + "]" : "") + "/";
}

}  // namespace

OriginalBattery::OriginalBattery(std::shared_ptr<const PropertySource> plant) : plant_(std::move(plant)) { Advance(0.0); }

double OriginalBattery::Read(const char* name) const { return plant_->Read(std::string("propulsion/battery/") + name); }

void OriginalBattery::Advance(double dt_s) {
  voltage_v_ = Read("voltage");
  charge_ = Read("soc");
  // A cell cutoff in this integrator can open the bus with charge remaining.
  enabled_ = charge_ > 0.0 && voltage_v_ > 0.0;
  energy_wh_ += Read("power-out") * dt_s / 3600;
}

OriginalPackTelemetry OriginalBattery::Telemetry() const {
  return {.voltage_v = IfFinite(Read("voltage")),
          .cell_v = IfFinite(Read("voltage-cell")),
          .cell_ocv_v = IfFinite(Read("voltage-oc")),
          .current_a = IfFinite(Read("current")),
          .cell_current_a = IfFinite(Read("current-cell")),
          .module_v = IfFinite(Read("voltage-module")),
          .pack_v = IfFinite(Read("voltage-pack")),
          .power_w = IfFinite(Read("power-out")),
          .loss_w = IfFinite(Read("power-loss")),
          .electrochemical_w = IfFinite(Read("power-elec")),
          .efficiency = IfFinite(Read("efficiency")),
          .soc_pct = charge_ * 100,
          .energy_wh = energy_wh_,
          .enabled = enabled_};
}

OriginalDrive::OriginalDrive(std::shared_ptr<const models::Kp2AircraftModel> aircraft, const DriveDefinition& definition,
                             const OriginalInverter& inverter, std::shared_ptr<const PropertySource> plant, std::size_t index)
    : ElectricDrive(std::move(aircraft), definition),
      inverter_(inverter),
      plant_(std::move(plant)),
      motor_path_(PathOf("motor", index)),
      inverter_path_(PathOf("inverter", index)) {}

double OriginalDrive::Advance(double propeller_rpm, double load_w, double /*bus_v*/, double /*dt_s*/) {
  if (target_rpm_ == 0.0) {
    duty_ = 0.0;
    return 0.0;
  }
  const DriveDefinition& d = definition_;
  const double gear = aircraft_->gear_ratio;
  const double shaft_speed = propeller_rpm * 2 * kPi / 60;
  const double load_torque = load_w / MaxOf(1.0, shaft_speed);
  const double torque = load_torque + (target_rpm_ - propeller_rpm) * (2 * kPi / 60) * inertia_kgm2_ * kSpeedGainPerS;
  const double current_a =
      Limit(Quotient(Quotient(torque, gear * d.gear_efficiency) + d.friction_nms * shaft_speed * gear, d.torque_constant_nmpa) +
                d.idle_current_a,
            0.0, current_limit_a_);
  const double voltage_v =
      Quotient(target_rpm_ * gear, d.speed_constant_rpmpv) + current_a * (d.resistance_ohm + d.inverter_resistance_ohm);
  duty_ = Limit(Quotient(voltage_v, inverter_.nominal_v), 0.0, duty_limit_);
  return duty_;
}

DriveTelemetry OriginalDrive::Telemetry() const {
  const auto motor = [this](const char* name) { return plant_->Read(motor_path_ + name); };
  const auto inverter = [this](const char* name) { return plant_->Read(inverter_path_ + name); };
  const double current_a = motor("current");
  return {.target_rpm = target_rpm_,
          .target_thrust_n = target_thrust_n_,
          .duty = inverter("duty"),
          .voltage_v = motor("voltage"),
          .current_a = current_a,
          .back_emf_v = motor("V_emf"),
          .torque_nm = motor("torque"),
          .electrical_w = motor("power-elec"),
          .shaft_w = motor("power-mech"),
          .bus_current_a = std::nullopt,
          .inverter_current_a = inverter("current"),
          // KFDS only writes the loss in RunESC. The AVG binding exposes uninitialized memory.
          .inverter_drop_v = inverter_.is_esc ? std::optional(inverter("voltage-loss")) : std::nullopt,
          .pwm_us = definition_.longest_pulse_us != 0.0 ? std::optional(inverter("PWM")) : std::nullopt,
          .limited = duty_ >= 0.999 || current_a >= current_limit_a_};
}

void OriginalPackTelemetry::WriteTo(foundation::records::RecordWriter& record) const {
  record.SetOrNull("voltage_v", voltage_v);
  record.SetOrNull("cell_v", cell_v);
  record.SetOrNull("cell_ocv_v", cell_ocv_v);
  record.SetOrNull("current_a", current_a);
  record.SetOrNull("cell_current_a", cell_current_a);
  record.SetOrNull("module_v", module_v);
  record.SetOrNull("pack_v", pack_v);
  record.SetOrNull("power_w", power_w);
  record.SetOrNull("loss_w", loss_w);
  record.SetOrNull("electrochemical_w", electrochemical_w);
  record.SetOrNull("efficiency", efficiency);
  record.Set("soc_pct", soc_pct);
  record.Set("energy_wh", energy_wh);
  record.Set("enabled", enabled);
}

void WriteOriginalDrive(foundation::records::RecordWriter& record, const DriveTelemetry& drive) {
  record.Set("target_rpm", drive.target_rpm);
  record.Set("target_thrust_n", drive.target_thrust_n);
  record.Set("duty", drive.duty);
  record.Set("current_a", drive.current_a);
  record.Set("voltage_v", drive.voltage_v);
  record.Set("back_emf_v", drive.back_emf_v);
  record.Set("torque_nm", drive.torque_nm);
  record.Set("electrical_w", drive.electrical_w);
  record.Set("shaft_w", drive.shaft_w);
  record.SetOrNull("inverter_drop_v", drive.inverter_drop_v);
  record.Set("inverter_current_a", drive.inverter_current_a);
  record.SetOrNull("bus_current_a", drive.bus_current_a);
  record.SetOrNull("pwm_us", drive.pwm_us);
  record.Set("limited", drive.limited);
}

}  // namespace aerodt::engine::simulation

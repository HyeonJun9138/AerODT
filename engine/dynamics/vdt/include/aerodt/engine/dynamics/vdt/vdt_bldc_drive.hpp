#pragma once

// The electric parts of a drive with a brushless direct current motor in the VDT delivery
// (vendor/dynamic/physic/propulsion/{esc,bldc}.py): the speed controller between bus and motor, and the motor with its
// winding. Both warm up under load, and a warm winding has more resistance.

#include <optional>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"

namespace aerodt::engine::dynamics::vdt {

// One mass that losses heat and the air cools.
struct HeatBalance {
  double heat_capacity_j_per_k{};
  double conductance_w_per_k{};
  double ambient_c{};

  // The defaults are for a file without `thermal_capacitance` and `thermal_conductance`.
  [[nodiscard]] static HeatBalance FromTable(const ParameterTable& table, double heat_capacity_j_per_k,
                                             double conductance_w_per_k);
  [[nodiscard]] double Advance(double temperature_c, double loss_w, double seconds) const;
};

struct SpeedControllerParameters {
  double nominal_voltage_v{};
  double pulse_min_us{};
  double pulse_max_us{};
  double current_max_a{};
  double resistance_ohm{};
  double voltage_max_v{};
  double initial_temperature_c{};
  double warning_temperature_c{};
  HeatBalance heat;

  [[nodiscard]] static SpeedControllerParameters FromTable(const ParameterTable& table);
};

struct SpeedControllerReadings {
  double output_voltage_v{};
  double voltage_drop_v{};
  double pulse_us{};
  double current_a{};
  double limited_current_a{};
  double throttle{};
  double bus_voltage_v{};
  double loss_w{};
  double output_power_w{};
  double input_power_w{};
  double efficiency{};
  double temperature_c{};
  bool at_current_limit{};
  bool thermal_warning{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("V_out", output_voltage_v);
    take("V_loss", voltage_drop_v);
    take("PWM", pulse_us);
    take("I_input", current_a);
    take("I_limited", limited_current_a);
    take("throttle", throttle);
    take("V_bus", bus_voltage_v);
    take("P_loss_total", loss_w);
    take("P_out", output_power_w);
    take("P_in", input_power_w);
    take("efficiency", efficiency);
    take("efficiency_pct", efficiency * 100.0);
    take("temperature", temperature_c);
    take("current_limit", at_current_limit);
    take("thermal_warning", thermal_warning);
  }
};

class SpeedController {
 public:
  explicit SpeedController(const SpeedControllerParameters& parameters);

  void SetTimeStep(double seconds) { time_step_s_ = seconds; }
  // Cold and without current. The readings stay those of the last step.
  void Initialize();
  void SetCurrent(double motor_current_a) { current_a_ = motor_current_a; }
  // One step with the motor current set last. The throttle is taken as it comes, and without a bus voltage the nominal
  // one is there.
  void Run(double throttle, std::optional<double> bus_voltage_v = std::nullopt);

  [[nodiscard]] const SpeedControllerParameters& Parameters() const { return parameters_; }
  [[nodiscard]] const SpeedControllerReadings& Readings() const { return readings_; }

 private:
  SpeedControllerParameters parameters_;
  double time_step_s_{0.01};
  double current_a_{};
  double temperature_c_{};
  SpeedControllerReadings readings_;
};

struct BldcParameters {
  double speed_rpm_per_v{};
  double inductance_h{};
  double torque_nm_per_a{};
  double current_peak_a{};
  double current_idle_a{};
  // The winding at its reference temperature, and the share its resistance grows with each degree.
  double resistance_ohm{};
  double resistance_growth_per_k{};
  double resistance_reference_c{};
  double initial_temperature_c{};
  double warning_temperature_c{};
  double derate_temperature_c{};
  HeatBalance heat;
  // For the estimates of sound and vibration.
  double noise_reference_rpm{};
  double noise_reference_dba{};
  double vibration_reference_rpm{};
  double vibration_reference_torque_nm{};

  [[nodiscard]] static BldcParameters FromTable(const ParameterTable& table);
};

struct BldcReadings {
  double speed_rpm{};
  double speed_rad_s{};
  double voltage_v{};
  double current_a{};
  double torque_nm{};
  double temperature_c{};
  double resistance_ohm{};
  double electric_power_w{};
  double mechanical_power_w{};
  double copper_loss_w{};
  double loss_w{};
  double efficiency{};
  double noise_dba{};
  double vibration_g{};
  bool thermal_warning{};
  bool derate_warning{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("rpm", speed_rpm);
    take("omega", speed_rad_s);
    take("V_inp", voltage_v);
    take("I_m", current_a);
    take("Torque", torque_nm);
    take("temperature", temperature_c);
    take("resistance_effective", resistance_ohm);
    take("P_elec", electric_power_w);
    take("P_mech", mechanical_power_w);
    take("P_copper_loss", copper_loss_w);
    take("P_loss_total", loss_w);
    take("efficiency", efficiency);
    take("efficiency_pct", efficiency * 100.0);
    take("noise_dba", noise_dba);
    take("vibration_g", vibration_g);
    take("thermal_warning", thermal_warning);
    take("temperature_derate_warning", derate_warning);
  }
};

class BldcMotor {
 public:
  explicit BldcMotor(const BldcParameters& parameters);

  void SetTimeStep(double seconds) { time_step_s_ = seconds; }
  // Cold, with the current and speed given. The readings stay those of the last step.
  void Initialize(double current_a = 0.0, double speed_rad_s = 0.0);
  // The winding current and the torque after one step at this voltage. The speed is the caller's: the propeller belongs
  // to its balance. A speed constant `kv` or an inductance of zero throws ZeroDivision.
  void Run(double voltage_v);
  // Adds to the speed, which never turns negative.
  void Accelerate(double change_rad_s);

  [[nodiscard]] double CurrentA() const { return current_a_; }
  [[nodiscard]] const BldcParameters& Parameters() const { return parameters_; }
  [[nodiscard]] const BldcReadings& Readings() const { return readings_; }

 private:
  [[nodiscard]] double Resistance() const;
  [[nodiscard]] double Noise(double speed_rpm) const;
  [[nodiscard]] double Vibration(double speed_rpm, double torque_nm) const;

  BldcParameters parameters_;
  double time_step_s_{0.01};
  double current_a_{};
  double speed_rad_s_{};
  double temperature_c_{};
  BldcReadings readings_;
};

}  // namespace aerodt::engine::dynamics::vdt

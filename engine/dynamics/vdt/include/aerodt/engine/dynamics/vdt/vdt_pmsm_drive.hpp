#pragma once

// The electric parts of a drive with a permanent magnet synchronous motor in the VDT delivery
// (vendor/dynamic/physic/propulsion/{converter,inverter,pmsm}.py). The motor is one equivalent direct current circuit.

#include <optional>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"

namespace aerodt::engine::dynamics::vdt {

struct ConverterParameters {
  double mosfet_resistance_ohm{};
  double diode_voltage_drop_v{};
  double diode_resistance_ohm{};
  double inductance_h{};

  [[nodiscard]] static ConverterParameters FromTable(const ParameterTable& table);
};

struct ConverterReadings {
  double duty{};
  double input_voltage_v{};
  double output_voltage_v{};
  double current_a{};
  double loss_w{};
  double input_power_w{};
  double efficiency{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("duty", duty);
    take("V_inp", input_voltage_v);
    take("V_out", output_voltage_v);
    take("current", current_a);
    take("P_loss_total", loss_w);
    take("P_total", input_power_w);
    take("efficiency", efficiency);
  }
};

// The step from the voltage of a battery to the one the motor asks for, up or down as needed. The duty is infinite where a
// battery has fallen below zero volts and the motor takes none.
[[nodiscard]] ConverterReadings Convert(const ConverterParameters& converter, double input_voltage_v, double output_voltage_v,
                                        double current_a);

struct InverterParameters {
  double mosfet_voltage_drop_v{};
  double mosfet_resistance_ohm{};
  double diode_voltage_drop_v{};
  double diode_resistance_ohm{};
  double switching_loss_w{};  // the same at every load
  std::optional<double> nominal_voltage_v;
  std::optional<double> current_max_a;

  [[nodiscard]] static InverterParameters FromTable(const ParameterTable& table);
};

struct InverterReadings {
  double output_voltage_v{};
  double supply_voltage_v{};
  double modulation{};
  double throttle{};
  double throttle_asked{};
  bool throttle_clipped{};
  double mosfet_loss_w{};
  double diode_loss_w{};
  double switching_loss_w{};
  double loss_w{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("V_out", output_voltage_v);
    take("V_dc", supply_voltage_v);
    take("modulation", modulation);
    take("throttle", throttle);
    take("throttle_raw", throttle_asked);
    take("limit_throttle_clip", throttle_clipped);
    take("P_loss_mosfet", mosfet_loss_w);
    take("P_loss_diode", diode_loss_w);
    take("P_loss_switch", switching_loss_w);
    take("P_loss_total", loss_w);
  }
};

// The voltage a throttle between 0 and 1 puts on the motor, and what the bridge loses at the motor's current. Averages
// over a switching period. What is not finite counts as zero.
[[nodiscard]] InverterReadings Invert(const InverterParameters& inverter, double throttle, double supply_voltage_v,
                                      double motor_current_a);

struct PmsmParameters {
  double back_emf_v_per_rpm{};
  double resistance_ohm{};
  double inductance_h{};
  double torque_nm_per_a{};
  double friction_nm_s{};
  double inertia_kg_m2{};
  // Ratings, infinite where the file gives none.
  double current_peak_a{};
  double current_continuous_a{};
  double power_peak_w{};
  double power_continuous_w{};
  double torque_peak_nm{};
  double torque_continuous_nm{};
  double speed_max_rpm{};

  // A speed constant `kv` of zero throws ZeroDivision.
  [[nodiscard]] static PmsmParameters FromTable(const ParameterTable& table);
};

struct PmsmReadings {
  // Written by the electrical step.
  double voltage_v{};
  double back_emf_v{};
  double back_emf_factor{};
  double current_a{};
  double current_before_limits_a{};
  double current_limit_a{};
  double speed_rpm{};  // the mechanical step writes it once more
  double electric_torque_nm{};
  double friction_torque_nm{};
  double torque_nm{};
  double electric_power_w{};
  double mechanical_power_w{};
  double efficiency{};
  bool at_current_peak{};
  bool at_current_limit{};
  bool over_continuous_current{};
  bool current_held_at_zero{};
  bool over_peak_power{};
  bool over_continuous_power{};
  bool over_peak_torque{};
  bool over_continuous_torque{};
  bool over_speed{};
  // Written by the mechanical step.
  double load_torque_nm{};
  double acceleration_rad_s2{};
  double speed_rad_s{};
  double angle_rad{};
  double propeller_inertia_kg_m2{};
  double reflected_inertia_kg_m2{};
  double inertia_kg_m2{};
  double gear_ratio{};
  bool speed_held_at_zero{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("V_inp", voltage_v);
    take("V_emf", back_emf_v);
    take("bemf_pole_factor", back_emf_factor);
    take("I_q", current_a);
    take("I_q_unclamped", current_before_limits_a);
    take("current_limit", current_limit_a);
    take("rpm", speed_rpm);
    take("Q_motor_emf", electric_torque_nm);
    take("Q_fric", friction_torque_nm);
    take("Q_motor", torque_nm);
    take("P_elec", electric_power_w);
    take("P_mech", mechanical_power_w);
    take("efficiency", efficiency);
    take("limit_current_peak", at_current_peak);
    take("limit_current_command", at_current_limit);
    take("limit_current_cont", over_continuous_current);
    take("limit_current_floor", current_held_at_zero);
    take("limit_power_peak", over_peak_power);
    take("limit_power_cont", over_continuous_power);
    take("limit_torque_peak", over_peak_torque);
    take("limit_torque_cont", over_continuous_torque);
    take("limit_rpm_max", over_speed);
    take("Q_load", load_torque_nm);
    take("dw_m", acceleration_rad_s2);
    take("omega", speed_rad_s);
    take("theta_m", angle_rad);
    take("Ixx_prop_raw", propeller_inertia_kg_m2);
    take("Ixx_prop_reflected", reflected_inertia_kg_m2);
    take("Ixx_system", inertia_kg_m2);
    take("gear_ratio_for_inertia", gear_ratio);
    take("limit_rpm_floor", speed_held_at_zero);
  }
};

class PmsmMotor {
 public:
  explicit PmsmMotor(const PmsmParameters& parameters) : parameters_(parameters) {}

  void SetTimeStep(double seconds) { time_step_s_ = seconds; }
  // The readings stay those of the last step.
  void SetState(double current_a, double speed_rad_s, double angle_rad);

  // The winding current after one step at this voltage. It stays between zero and the smaller one of the motor's peak
  // current and a limit from outside.
  void RunElectrical(double voltage_v, double back_emf_factor = 1.0, std::optional<double> current_limit_a = std::nullopt);
  // The speed after one step against a load torque at the motor's shaft, with the propeller's inertia behind the gear.
  void RunMechanical(double load_torque_nm, double propeller_inertia_kg_m2, double gear_ratio = 1.0);

  [[nodiscard]] double CurrentA() const { return current_a_; }
  [[nodiscard]] const PmsmParameters& Parameters() const { return parameters_; }
  [[nodiscard]] const PmsmReadings& Readings() const { return readings_; }

 private:
  PmsmParameters parameters_;
  double time_step_s_{0.001};
  double current_a_{};
  double speed_rad_s_{};
  double angle_rad_{};
  PmsmReadings readings_;
};

}  // namespace aerodt::engine::dynamics::vdt

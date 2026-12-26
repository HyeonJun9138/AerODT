#pragma once

// The electric drive of a KP-2 from its cells to its shafts: one battery pack, and an inverter with a motor for each rotor.
//
// The plant (JSBSim) integrates the propellers and their load. In every control period each drive is asked for a thrust and
// works out the propeller speed for it (`Demand`). In every step of the plant a drive answers the measured speed and load
// with shaft power (`Advance`), and the pack supplies what the four drives drew (`Battery::Advance`).

#include <limits>
#include <memory>
#include <optional>

#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::simulation {

// One foot pound-force per second.
inline constexpr double kWattsPerFootPoundPerSecond = 1.3558179483314;

// Signed velocity of the air at a KP-2 hub, along the actual thrust axis. Body axes forward, right, down; `forward` and `up`
// are the parts of the thrust axis.
//
// Both front nacelles rotate in the x-z plane. The hub also moves with omega cross arm. The propeller table determines how to
// handle backflow.
[[nodiscard]] constexpr double RotorAxialSpeed(const foundation::math::Vector3& air_mps,
                                               const foundation::math::Vector3& rates_radps,
                                               const foundation::math::Vector3& arm_m, double forward, double up) {
  const auto& [p, q, r] = rates_radps;
  const auto& [x, y, z] = arm_m;
  return (air_mps.x + q * z - r * y) * forward - (air_mps.z + p * y - q * x) * up;
}

// The cells of a pack at one moment, as far as they decide what it can deliver.
struct CellBank {
  double open_circuit_v{};  // of one cell
  double resistance_ohm{};  // of one cell
  double series{};
  double parallel{};
};

// Pack current that leaves the cells `reserve_v` above their cutoff voltage, at most `limit_a`.
[[nodiscard]] double DischargeCurrentA(const CellBank& cells, double limit_a, double cutoff_v, double reserve_v);
// Power at the terminals with at most `current_a`: at the present cell state it peaks at half the short-circuit current.
[[nodiscard]] double TerminalLimitW(const CellBank& cells, double current_a);

// What a pack is built of. Every cell is of one kind.
struct PackDefinition {
  double cells_in_series{};  // in a module
  double modules_in_series{};
  double packs{};  // in series
  double cells_in_parallel{};
  double modules_in_parallel{};
  std::shared_ptr<const models::CoefficientTable> open_circuit_v;  // of a cell, over its charge from 0 to 1
  double cell_capacity_ah{};
  double cell_rate_limit{};  // highest current over the capacity (C rate)
  double cell_cutoff_v{};
  double cell_resistance_ohm{};
  double cell_heat_capacity_jpk{};
  double cell_heat_transfer_wpk{};
  double charge{1.0};
};

// What is shown and recorded of a pack.
struct PackTelemetry {
  double soc_pct{};
  double voltage_v{};
  double current_a{};
  double cell_v{};
  double cell_ocv_v{};
  double cutoff_v{};
  double capacity_ah{};
  double energy_wh{};  // delivered since the start
  double power_w{};
  double loss_w{};
  double cell_temperature_c{};
  bool enabled{};

  void WriteTo(foundation::records::RecordWriter& record) const;
};

class Battery {
 public:
  // Rests one moment at 20 degrees. Throws numeric::ZeroDivision for a pack without cells or capacity.
  explicit Battery(const PackDefinition& definition);

  // Supplies a current for one step, as far as the cells allow it. Nothing flows out of an empty pack.
  void Advance(double current_a, double dt_s, double ambient_c);

  // Pack current that leaves the specified cell voltage above the hardware cutoff.
  [[nodiscard]] double DischargeBudgetA(double reserve_v) const;
  // Instantaneous electrical ceiling at the terminals, including pack sag.
  [[nodiscard]] double DischargeLimitW(double reserve_v) const;

  [[nodiscard]] double VoltageV() const { return voltage_v_; }
  [[nodiscard]] double Charge() const { return charge_; }  // 0 empty, 1 full
  // Cells above their cutoff with charge left. The bus of a pack that is not enabled is dead.
  [[nodiscard]] bool Enabled() const { return enabled_; }
  [[nodiscard]] PackTelemetry Telemetry() const;

  // Charged on a deck. The voltage follows in the next step.
  void SetCharge(double charge) { charge_ = charge; }
  void SetEnabled(bool enabled) { enabled_ = enabled; }

 private:
  [[nodiscard]] CellBank Cells() const;

  PackDefinition definition_;
  double series_{};  // cells of the whole pack
  double parallel_{};
  double capacity_ah_{};
  double current_limit_a_{};

  double charge_{};
  double current_a_{};
  double open_circuit_v_{};
  double cell_v_{};
  double voltage_v_{};
  bool enabled_{};
  double loss_w_{};
  double temperature_c_{20.0};
  double power_w_{};
  double energy_wh_{};
};

// One motor and its inverter as the files of an aircraft describe them.
struct DriveDefinition {
  double resistance_ohm{};
  double inductance_h{};
  double speed_constant_rpmpv{};  // turns per minute for each volt
  double torque_constant_nmpa{};
  double motor_current_limit_a{};
  std::optional<double> motor_voltage_limit_v;  // left out: the inverter's
  std::optional<double> torque_limit_nm;        // left out: what the highest current gives
  double gear_efficiency{1.0};
  double friction_nms{};  // torque for each radian per second of the motor
  double idle_current_a{};
  double power_w{};                     // of a full throttle in the plant's terms
  std::optional<double> power_limit_w;  // at the shaft; left out: `power_w`
  double motor_inertia_kgm2{};

  double inverter_resistance_ohm{};
  double inverter_current_limit_a{};
  double inverter_voltage_limit_v{};
  double shortest_pulse_us{};
  double longest_pulse_us{};  // 0: the inverter is not commanded with pulses
};

// The air in which a rotor turns, and how its blades stand.
struct RotorFlow {
  double axial_mps{};
  double air_density_kgpm3{};
  double blade_deg{};
};

// What is shown and recorded of a drive. A plant with its own electrics does not know all of it.
struct DriveTelemetry {
  double target_rpm{};
  double target_thrust_n{};
  double duty{};
  double voltage_v{};
  double current_a{};
  double back_emf_v{};
  double torque_nm{};
  double electrical_w{};
  double shaft_w{};
  std::optional<double> bus_current_a;
  double inverter_current_a{};
  std::optional<double> inverter_drop_v;
  std::optional<double> pwm_us;
  bool limited{};

  // The names keep their order: the columns of a recorded flight follow it.
  void WriteTo(foundation::records::RecordWriter& record) const;
};

class ElectricDrive {
 public:
  ElectricDrive(std::shared_ptr<const models::Kp2AircraftModel> aircraft, const DriveDefinition& definition);
  virtual ~ElectricDrive() = default;

  // The highest propeller speed (turns per second) the motor holds against the blades at a bus voltage. The control law asks
  // for it to know what thrust it can count on.
  [[nodiscard]] double AvailableRps(const RotorFlow& flow, double bus_v, double duty_limit = 1.0) const;

  // Aims at the propeller speed that gives a thrust in this flow.
  void Demand(double thrust_n, const RotorFlow& flow);

  // One step of the plant: from the measured speed and load of the propeller to its shaft power, answered as the share of
  // `power_w` that the plant takes as throttle.
  virtual double Advance(double propeller_rpm, double load_w, double bus_v, double dt_s);

  // Limits of the coming steps: the drive's share of what the pack can supply, and the highest duty.
  void SetBusBudgetA(double budget_a) { bus_budget_a_ = budget_a; }
  void SetDutyLimit(double limit) { duty_limit_ = limit; }
  [[nodiscard]] double BusBudgetA() const { return bus_budget_a_; }
  [[nodiscard]] double DutyLimit() const { return duty_limit_; }

  [[nodiscard]] double BusCurrentA() const { return bus_current_a_; }
  [[nodiscard]] double CurrentLimitA() const { return current_limit_a_; }  // of motor and inverter together
  [[nodiscard]] virtual DriveTelemetry Telemetry() const;

 protected:
  std::shared_ptr<const models::Kp2AircraftModel> aircraft_;
  DriveDefinition definition_;
  double current_limit_a_{};
  double voltage_limit_v_{};
  double torque_limit_nm_{};
  double power_limit_w_{};
  double inertia_kgm2_{};  // of propeller and motor, at the propeller

  double target_rpm_{};
  double target_thrust_n_{};
  double bus_budget_a_{std::numeric_limits<double>::infinity()};
  double duty_limit_{1.0};
  double duty_{};

 private:
  double voltage_v_{};
  double current_a_{};
  double back_emf_v_{};
  double torque_nm_{};
  double electrical_w_{};
  double shaft_w_{};
  double bus_current_a_{};
  double pulse_us_{};
  bool limited_{};
};

}  // namespace aerodt::engine::simulation

#pragma once

// The rotor drives between AerODT's control law and the VDT plant: a thrust asked of a rotor, the throttle that gives it.
//
// The law asks each rotor for a thrust and needs to know the most a rotor can give. The plant takes a throttle (0 to 1) for
// each motor. Each `RotorDrive` holds the steady-state relations of its own drive chain, read from the database the plant
// flies (motor kv, resistance, kt, limits; inverter or speed controller; gear; propeller CT and CP). It answers the rotor
// speed that gives a thrust, the throttle that holds a rotor speed (feedforward), the largest thrust within the voltage and
// current of the drive, and in each step of the plant the throttle: the feedforward and a small correction on the measured
// rotor speed, so a mismatch between these relations and the plant settles out. Run at the voltage a speed needs, a motor
// never sits on its current limit (the plant books its power there as limit current times applied voltage).

#include <memory>
#include <optional>
#include <vector>

#include "aerodt/engine/dynamics/vdt/vdt_motor_chain.hpp"
#include "aerodt/engine/simulation/actuation/rotor_speed.hpp"

namespace aerodt::engine::dynamics::vdt {

// What a rotor works in: the inflow of the plant along its axis, how its blades stand, and the air.
struct RotorPoint {
  double inflow_mps{};
  double blade_pitch_deg{};
  double air_density_kg_m3{};

  [[nodiscard]] bool operator==(const RotorPoint&) const = default;
};

// What the drive may take from the bus.
struct DriveSupply {
  double bus_voltage_v{};
  double throttle_limit{1.0};

  [[nodiscard]] bool operator==(const DriveSupply&) const = default;
};

class RotorDrive {
 public:
  // Throws std::invalid_argument for a motor or a propeller without the ratings that every relation divides by.
  explicit RotorDrive(std::shared_ptr<const DriveDatabase> database);

  // ---- steady relations, at a propeller speed in turns per second
  [[nodiscard]] double ThrustN(double speed_rps, const RotorPoint& point) const;
  // Of the propeller, at the motor shaft.
  [[nodiscard]] double LoadTorqueNm(double speed_rps, const RotorPoint& point) const;
  [[nodiscard]] double CurrentA(double speed_rps, const RotorPoint& point) const;
  // The voltage a full throttle puts on the motor: the bus, capped by the inverter and the motor of a PMSM.
  [[nodiscard]] double SupplyV(double bus_voltage_v) const;
  // The throttle that holds the propeller at a speed.
  [[nodiscard]] double Feedforward(double speed_rps, const RotorPoint& point, double bus_voltage_v) const;
  // The fastest speed the drive holds.
  [[nodiscard]] double MaxSpeedRps(const RotorPoint& point, const DriveSupply& supply) const;
  // The speed that gives a thrust, up to `top_rps`.
  [[nodiscard]] double SpeedForRps(double thrust_n, const RotorPoint& point, double top_rps) const;

  // ---- in flight
  // The most thrust in this condition. The next demand in the same one knows the speed behind it.
  [[nodiscard]] double CapacityN(const RotorPoint& point, const DriveSupply& supply);
  // Takes a thrust from the law: the propeller speed to hold, within what the drive can give.
  void Demand(double thrust_n, const RotorPoint& point, const DriveSupply& supply);
  // The throttle for one step of the plant.
  double Advance(double measured_rps, const RotorPoint& point, const DriveSupply& supply, double step_s);
  void Reset();

  [[nodiscard]] MotorKind Kind() const { return database_->kind; }
  [[nodiscard]] double DiameterM() const { return diameter_m_; }
  [[nodiscard]] double SpeedConstantRpmPerV() const { return speed_constant_rpm_per_v_; }
  [[nodiscard]] double TargetRps() const { return target_rps_; }
  [[nodiscard]] double TargetThrustN() const { return target_thrust_n_; }
  [[nodiscard]] double Throttle() const { return throttle_; }
  [[nodiscard]] bool Limited() const { return limited_; }

 private:
  struct Capacity {
    RotorPoint point;
    DriveSupply supply;
    double speed_rps{};
  };

  // Whether the motor can hold the propeller at a speed with this throttle.
  [[nodiscard]] bool Holds(double speed_rps, const RotorPoint& point, const DriveSupply& supply) const;

  std::shared_ptr<const DriveDatabase> database_;
  double speed_constant_rpm_per_v_{};
  double resistance_ohm_{};
  double torque_constant_nm_per_a_{};
  double gear_ratio_{};
  double gear_efficiency_{1.0};
  double friction_nm_s_{};
  double idle_current_a_{};
  double current_limit_a_{};
  double voltage_cap_v_{};
  double controller_resistance_ohm_{};
  double motor_speed_max_rpm_{};
  double diameter_m_{};
  double diameter_4_{};  // to the fourth and the fifth power
  double diameter_5_{};
  // The same relations in a form that searches a speed quickly, for a PMSM whose two propeller tables have the same nodes.
  std::optional<engine::simulation::actuation::VariablePitchRotor> search_;

  std::optional<Capacity> capacity_;
  double integral_{};
  double target_rps_{};
  double target_thrust_n_{};
  double throttle_{};
  bool limited_{};
};

// The blade pitch that gives a variable-pitch rotor the most thrust at each inflow speed, from its drive. Look it up at the
// advance speed of each shaft during conversion. A fixed-pitch rotor has one angle.
class PitchSchedule {
 public:
  // At sea level, from standstill to 90 m/s.
  PitchSchedule(RotorDrive& drive, double lowest_deg, double highest_deg, double bus_voltage_v);

  [[nodiscard]] double At(double inflow_mps) const;

 private:
  double lowest_deg_;
  std::vector<double> pitches_deg_;  // one for each metre per second
};

}  // namespace aerodt::engine::dynamics::vdt

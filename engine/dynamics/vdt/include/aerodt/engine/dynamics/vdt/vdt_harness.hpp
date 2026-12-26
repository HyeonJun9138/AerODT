#pragma once

// The cables between the battery of a VDT aircraft and its speed controllers (vendor/dynamic/physic/propulsion/harness.py),
// and the converter for the avionics that hangs on them. The voltage falls with the current, the cable warms up, and a warm
// cable has more resistance.
//
// Only an aircraft with BLDC motors draws its current through it. With PMSM motors the delivery leaves the harness as it
// started and shows the readings of that.

#include <string_view>

namespace aerodt::engine::dynamics::vdt {

struct HarnessReadings {
  double source_voltage_v{};
  double load_voltage_v{};
  double voltage_drop_v{};
  double current_a{};  // of the motors and of everything else
  double aux_current_a{};
  double cable_temperature_c{};
  double resistance_ohm{};
  double loss_w{};
  bool thermal_warning{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("source_voltage", source_voltage_v);
    take("load_voltage", load_voltage_v);
    take("voltage_drop", voltage_drop_v);
    take("current_load", current_a);
    take("aux_current", aux_current_a);
    take("cable_temp", cable_temperature_c);
    take("effective_resistance", resistance_ohm);
    take("power_loss", loss_w);
    take("thermal_warning", thermal_warning);
  }
};

// The supply of the avionics and servos, from the bus down to its own voltage. The delivery shows it as a group of its own; the
// names here are the paths of its channels.
struct AvionicsSupplyReadings {
  double temperature_c{};
  double input_voltage_v{};
  double output_voltage_v{};
  double output_current_a{};
  double efficiency_pct{};
  double input_power_w{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("converter/temp", temperature_c);
    take("converter/input_voltage", input_voltage_v);
    take("converter/output_voltage", output_voltage_v);
    take("converter/output_current", output_current_a);
    take("converter/efficiency", efficiency_pct);
    take("converter/input_power", input_power_w);
  }
};

class Harness {
 public:
  // What draws current besides the motors, all the time.
  static constexpr double kStandingCurrentA = 2.5;

  Harness() { Initialize(); }

  void SetTimeStep(double seconds) { time_step_s_ = seconds; }
  // Cold and without current.
  void Initialize();
  // One step. A current that is negative or not finite counts as none.
  void Run(double source_voltage_v, double motor_current_a, double aux_current_a = kStandingCurrentA);

  // What arrives at the speed controllers from this voltage, at the current of the last step.
  [[nodiscard]] double VoltageBehind(double source_voltage_v) const;

  [[nodiscard]] const HarnessReadings& Readings() const { return readings_; }
  [[nodiscard]] AvionicsSupplyReadings AvionicsSupply() const;

 private:
  [[nodiscard]] double Resistance() const;

  double time_step_s_{0.004};
  HarnessReadings readings_;
};

}  // namespace aerodt::engine::dynamics::vdt

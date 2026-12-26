#pragma once

// All rotors of a VDT aircraft on the battery they share: what they draw from it, and with what force and moment they move
// the aircraft (vendor/dynamic/physic/aircraft.py, everything about its rotors).
//
//   PMSM   battery -> channel of every rotor
//   BLDC   battery -> harness -> channel of every rotor
//
// Every rotor runs on the voltage the battery had at the end of the step before, and the battery then takes the sum of
// their currents. An aircraft without a battery file lets each channel run on its own supply.
//
// Left out, because nothing in AerODT uses it: rotors that fail, and rotors turned about another axis than their tilt.

#include <memory>
#include <optional>
#include <span>
#include <variant>
#include <vector>

#include "aerodt/engine/dynamics/vdt/vdt_aircraft.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_battery.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_environment.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_harness.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_mass_and_loads.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_motor_chain.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

// What is asked of a rotor in one step and the air it meets. Throttle, inflow and blade pitch count as zero when they are
// not finite.
struct RotorCommand {
  double throttle{};                      // 0 to 1
  double inflow_mps{};                    // along its axis
  std::optional<double> pitch_deg;        // of the thrust axis, else as installed: 90 is up, 0 forward
  std::optional<double> blade_pitch_deg;  // only of a PMSM channel, else the one of the propeller's file
};

// The speed controllers of all BLDC rotors as if they were one.
struct SpeedControllersReadings {
  double temperature_c{};  // of the hottest
  double input_voltage_v{};
  double output_voltage_v{};
  double output_current_a{};
  double efficiency_pct{};
  double loss_w{};

  template <typename Take>
  void ForEach(Take&& take) const {
    take("converter/temp", temperature_c);
    take("converter/input_voltage", input_voltage_v);
    take("converter/output_voltage", output_voltage_v);
    take("converter/output_current", output_current_a);
    take("converter/efficiency", efficiency_pct);
    take("converter/loss_power", loss_w);
  }
};

// The electric net between battery and rotors. Under the name of the converter the delivery shows the speed controllers
// of an aircraft that has them, and the supply of the avionics of any other.
struct PowerReadings {
  HarnessReadings harness;
  std::variant<AvionicsSupplyReadings, SpeedControllersReadings> converter;

  template <typename Take>
  void ForEach(Take&& take) const {
    harness.ForEach(take);
    std::visit([&](const auto& readings) { readings.ForEach(take); }, converter);
    take("wiring_cable_temp", harness.cable_temperature_c);
    take("wiring_current_load", harness.current_a);
    take("wiring_voltage_drop", harness.voltage_drop_v);
    take("wiring_load_voltage", harness.load_voltage_v);
  }
};

class Powertrain {
 public:
  // Starts as Initialize leaves it. Throws what a channel or a battery throws for parameters it cannot do with.
  Powertrain(std::shared_ptr<const AircraftDatabase> aircraft, double time_step_s);

  void SetTimeStep(double seconds);
  // How full the battery is, from 0 to 1, whenever Initialize is called from now on. Full at first, and for a charge that is
  // not finite.
  void SetInitialCharge(double charge);
  // Every rotor as `starts` says, which goes with the rotors of the database in their order; a rotor beyond its end stands
  // still. The harness is cold and the battery rested.
  void Initialize(std::span<const ChannelStart> starts = {});

  // One step of all rotors and of what feeds them. `commands` goes with the rotors like `starts`. What the servos draw comes
  // on top of the standing current of the harness, which only an aircraft with BLDC motors has.
  void Run(std::span<const RotorCommand> commands, const Environment& environment, double servo_current_a = 0.0);
  // Force and moment of the rotors as they have turned since the last step, with the thrust axes at the pitch of these
  // commands. A plant that takes several steps for one of its own asks after the last one.
  [[nodiscard]] BodyLoads LoadsAt(std::span<const RotorCommand> commands) const;

  [[nodiscard]] const AircraftDatabase& Aircraft() const { return *aircraft_; }
  // In the order of the rotors.
  [[nodiscard]] std::span<const MotorChannel> Channels() const { return channels_; }
  // Null for an aircraft without a battery file. A charger may set the charge.
  [[nodiscard]] Battery* SharedBattery() { return battery_ ? &*battery_ : nullptr; }
  [[nodiscard]] const Battery* SharedBattery() const { return battery_ ? &*battery_ : nullptr; }
  [[nodiscard]] PowerReadings PowerNow() const;

 private:
  // What of a rotor stays the same in flight.
  struct Mounting {
    foundation::math::Vector3 arm_body_m;
    double pitch_deg{};
    double yaw_cosine{};
    double yaw_sine{};
    double direction{};
    double blade_pitch_deg{};
    double controller_voltage_max_v{};  // infinite without a rating

    [[nodiscard]] static Mounting Of(const RotorInstallation& rotor, const foundation::math::Vector3& centre_of_gravity_m);
  };
  // What all rotors find in a step: the voltage of the battery, the one behind the harness, and the air. Both voltages are
  // missing together.
  struct Surroundings {
    std::optional<double> battery_voltage_v;
    std::optional<double> harness_voltage_v;
    double air_density_kg_m3{};
  };

  // Both advance a rotor by one step and answer what it drew from the battery.
  [[nodiscard]] static double Advance(PmsmChannel& channel, const Mounting& mounting, const RotorCommand& command,
                                      const Surroundings& around);
  [[nodiscard]] static double Advance(BldcChannel& channel, const Mounting& mounting, const RotorCommand& command,
                                      const Surroundings& around);
  [[nodiscard]] bool HasHarness() const;

  std::shared_ptr<const AircraftDatabase> aircraft_;
  std::vector<Mounting> mountings_;
  std::vector<MotorChannel> channels_;
  std::optional<Battery> battery_;
  Harness harness_;
  double initial_charge_{1.0};
};

}  // namespace aerodt::engine::dynamics::vdt

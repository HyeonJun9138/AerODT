#pragma once

// An aircraft of the VDT delivery as a whole (vendor/dynamic/physic/fdm_6dof.py, `run`): the rigid body, the rotors on their
// battery, and the way the commands of the actuators reach them.

#include <cstddef>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

#include "aerodt/engine/dynamics/vdt/vdt_aerodynamics.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_aircraft.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_mass_and_loads.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_motor_chain.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_powertrain.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_rigid_body.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_rigid_body_readings.hpp"

namespace aerodt::engine::dynamics::vdt {

// What the actuator of a rotor's blades has behind its name: "1" for rotor1, whose actuator is prop_pitch1.
[[nodiscard]] std::string ActuatorNumber(std::string_view rotor_id);
// The blade pitch a rotor is told, nothing when it is told none.
[[nodiscard]] std::optional<double> BladePitchFor(std::string_view rotor_id, const ActuatorCommands& commands);
// What the actuators do to a rotor, which the database wires to them by name. A tiltable rotor on an actuator that is none of
// the delivery's stands as it does in hover, and one on an unknown throttle does not turn.
[[nodiscard]] RotorCommand CommandFor(const RotorInstallation& rotor, const ActuatorCommands& commands, double inflow_mps);

class FlightDynamics {
 public:
  FlightDynamics(std::shared_ptr<const AircraftDatabase> aircraft, std::shared_ptr<const Aerodynamics> aerodynamics,
                 double step_s, const FlightStart& start = {});

  // Everything as a flight starts: see RigidBody and Powertrain. The rotors go at the step of the rigid body again.
  void Initialize(const FlightStart& start, std::span<const ChannelStart> rotors = {});

  // One step of the rigid body, in which the rotors take `electrical_steps` of theirs under the same commands. All of them
  // meet the air at the speed of the aircraft, whatever way they point.
  void Step(int electrical_steps = 1);
  // The same for a caller who knows better. `meet(conditions, commands)` may change the commands of the rotors before they
  // turn, the air they meet above all, and `push(conditions, commands, loads)` the force and moment they have given then.
  template <typename Meet, typename Push>
  void Step(int electrical_steps, Meet&& meet, Push&& push);

  [[nodiscard]] RigidBody& Body() { return body_; }
  [[nodiscard]] const RigidBody& Body() const { return body_; }
  [[nodiscard]] Powertrain& Propulsion() { return propulsion_; }
  [[nodiscard]] const Powertrain& Propulsion() const { return propulsion_; }

  // Every reading by its name on the delivery's blackboard: take(group, name, value). A group within a group is written
  // `prop/rotor1`, and the time stands outside of all of them, in the group "". The rotors have none before the first step.
  // Slow, for the display of single values.
  template <typename Take>
  void ForEachReading(Take&& take) const;

 private:
  RigidBody body_;
  Powertrain propulsion_;
  std::vector<RotorCommand> commands_;  // of the step that runs
};

template <typename Meet, typename Push>
void FlightDynamics::Step(int electrical_steps, Meet&& meet, Push&& push) {
  const PropulsionConditions conditions = body_.BeginStep();
  const std::vector<RotorInstallation>& rotors = propulsion_.Aircraft().rotors;
  for (std::size_t i = 0; i < rotors.size(); ++i) {
    commands_[i] = CommandFor(rotors[i], body_.Commands(), conditions.inflow_mps);
  }
  meet(conditions, std::span<RotorCommand>(commands_));
  for (int step = 0; step < electrical_steps; ++step) {
    propulsion_.Run(commands_, conditions.environment, conditions.servo_current_a);
  }
  BodyLoads loads = propulsion_.LoadsAt(commands_);
  push(conditions, std::span<const RotorCommand>(commands_), loads);
  body_.FinishStep(loads);
}

template <typename Take>
void FlightDynamics::ForEachReading(Take&& take) const {
  const auto into = [&take](std::string_view group) {
    return [&take, group](std::string_view name, const auto& value) { take(group, name, value); };
  };
  const auto show_alone = into("");
  show_alone("time", body_.Readings().time_s);
  show_alone("aborted", 0.0);  // the delivery has the name and never uses it
  const PowerReadings power = propulsion_.PowerNow();
  body_.Readings().ForEach(body_.Place(), power.harness.loss_w, take);
  const std::vector<RotorInstallation>& rotors = propulsion_.Aircraft().rotors;
  for (const RotorInstallation& rotor : rotors) {
    const std::optional<double> pitch = BladePitchFor(rotor.id, body_.Readings().commands);
    if (pitch) take(std::string_view("act"), "prop_pitch" + ActuatorNumber(rotor.id), *pitch);
  }
  if (const Battery* const battery = propulsion_.SharedBattery()) battery->Readings().ForEach(into("battery"));
  power.ForEach(into("power"));

  const bool turned = body_.Readings().servos.has_value();
  for (std::size_t i = 0; turned && i < rotors.size(); ++i) {
    const std::string group = "prop/" + rotors[i].id;
    const auto show = into(group);
    std::visit(
        [&](const auto& channel) {
          channel.ForEachReading([&](std::string_view part, std::string_view name, const auto& value) {
            show(std::string(part) + "_" + std::string(name), value);
          });
          const auto& motor = channel.MotorNow();
          show("motor_efficiency_pct", motor.efficiency <= 1.0 ? motor.efficiency * 100.0 : motor.efficiency);
          if constexpr (requires { motor.noise_dba; }) {
            show("noise_dba", motor.noise_dba);
            show("vibration_g", motor.vibration_g);
          }
        },
        propulsion_.Channels()[i]);
  }

  // No rotor fails in AerODT.
  const auto show_failure = into("failures");
  show_failure("failed_rotors", std::string_view());
  show_failure("failed_rotor_count", 0);
  show_failure("rotor_failure_active", false);
  for (const RotorInstallation& rotor : rotors) show_failure(rotor.id + "_failed", false);
}

}  // namespace aerodt::engine::dynamics::vdt

#pragma once

#include <cstddef>
#include <optional>
#include "aerodt/engine/simulation/control/simple_flight/model_based_tiltrotor_controller.hpp"
#include <string>
#include <vector>

#include "aerodt/engine/contracts/state_snapshot.hpp"
#include "aerodt/engine/runtime/uam_runtime_config.hpp"
#include "aerodt/engine/simulation/control/simple_flight/multirotor_cascade_controller.hpp"
#include "aerodt/engine/simulation/control/simple_flight/simple_flight_mixer.hpp"
#include "aerodt/engine/simulation/control/simple_flight/tiltrotor_cascade_controller.hpp"

namespace aerodt::engine::runtime {

struct NamedRotorOutput {
  std::string id;
  simulation::actuation::RotorOutput value;
};

struct NamedTiltOutput {
  std::string id;
  simulation::actuation::TiltOutput value;
};

struct NamedControlSurfaceOutput {
  std::string id;
  simulation::actuation::ControlSurfaceOutput value;
};

struct UamTickResult {
  contracts::StateSnapshot state;
  contracts::SensorFrame sensors;
  simulation::control::simple_flight::ControlAxes controller_output;
  simulation::control::simple_flight::FlightModeTransitionOutput transition;
  std::vector<double> actuator_commands;
  std::vector<NamedRotorOutput> rotors;
  std::vector<NamedTiltOutput> tilts;
  std::vector<NamedControlSurfaceOutput> control_surfaces;
  contracts::Wrench next_step_wrench;
  std::optional<simulation::control::simple_flight::ModelBasedTiltrotorOutput> model_based_diagnostics;
  std::optional<simulation::control::simple_flight::FrontTiltrotorOutput> front_tilt_diagnostics;
  std::optional<simulation::control::simple_flight::WrenchAllocation> allocation;
  double upward_wing_force_n{};
};

// Owns one native UAM state and preserves the ProjectAirSim discrete tick order:
// integrate the previous wrench first, then mix controls and update actuators for
// the next physics step.
class UamVehicleRuntime final {
 public:
  explicit UamVehicleRuntime(UamRuntimeConfig config);

  [[nodiscard]] UamTickResult AdvanceGroundAssist(double forward_mps, double right_mps,
      double yaw_rate_radps, double body_down_m, double collective = 0.0);
  void Reset();
  void Reset(const contracts::VehicleState& state);
  [[nodiscard]] UamTickResult Advance(
      const simulation::control::simple_flight::ControlAxes& controls,
      const contracts::ContactObservation& contact_observation = {});
  [[nodiscard]] UamTickResult AdvancePositionGoal(
      const simulation::control::simple_flight::PositionYawRateGoalNed& goal,
      const contracts::ContactObservation& contact_observation = {});
  [[nodiscard]] UamTickResult AdvanceAttitudeGoal(
      const simulation::control::simple_flight::AttitudeThrottleGoal& goal,
      const contracts::ContactObservation& contact_observation = {});
  [[nodiscard]] UamTickResult AdvanceVelocityGoal(
      const simulation::control::simple_flight::VelocityYawRateGoalNed& goal,
      bool fixed_wing_requested,
      const contracts::ContactObservation& contact_observation = {});
  [[nodiscard]] UamTickResult AdvanceVelocityGoal(
      const simulation::control::simple_flight::VelocityYawAngleGoalNed& goal,
      bool fixed_wing_requested,
      const contracts::ContactObservation& contact_observation = {});
  // The caller owns this sample. Reuse only after consuming it. Retain a
  // value copy for publication or recording before the next call.
  void AdvanceVelocityGoalInto(
      UamTickResult& result,
      const simulation::control::simple_flight::VelocityYawAngleGoalNed& goal,
      bool fixed_wing_requested,
      const contracts::ContactObservation& contact_observation = {});

  [[nodiscard]] const UamRuntimeConfig& Config() const noexcept;
  // Flight-room input between ticks. A station-driven flight owns its own wind.
  void SetWind(const foundation::math::Vector3& velocity_ned_mps);
  // Explicit in-flight pilot input, independent of the immutable station.
  void OverrideWind(const foundation::math::Vector3& velocity_ned_mps);
  [[nodiscard]] const simulation::aerodynamics::AerodynamicEnvironment& Environment() const noexcept {
    return physics_.Environment();
  }
  [[nodiscard]] const contracts::VehicleState& State() const noexcept;
  [[nodiscard]] const contracts::Wrench& PendingWrench() const noexcept;
  [[nodiscard]] bool IsGrounded() const noexcept;

 private:
  enum class ControllerPath { none, direct, position, velocity };

  [[nodiscard]] UamTickResult FinishTick(
      const simulation::control::simple_flight::ControlAxes& controls,
      const simulation::control::simple_flight::FlightModeTransitionOutput& transition,
      const contracts::VehicleState& state,
      contracts::SensorFrame sensors,
      simulation::control::simple_flight::MixerFeedback feedback = {});
  void FinishTickInto(
      UamTickResult& result,
      const simulation::control::simple_flight::ControlAxes& controls,
      const simulation::control::simple_flight::FlightModeTransitionOutput& transition,
      const contracts::VehicleState& state,
      contracts::SensorFrame sensors,
      simulation::control::simple_flight::MixerFeedback feedback = {});
  [[nodiscard]] bool FixedWingAllowed(bool fixed_wing_requested) const noexcept;
  void PrepareControllerPath(ControllerPath path);
  void UpdateWeather(const contracts::VehicleState& state);
  void ApplyEnvironment(const simulation::aerodynamics::AerodynamicEnvironment& atmosphere);
  void ValidateAndIndexTopology();
  [[nodiscard]] simulation::control::simple_flight::MixerFeedback ActuatorFeedback() const;

  UamRuntimeConfig config_;
  std::optional<foundation::math::Vector3> wind_override_;
  simulation::fast_physics::FastPhysicsEngine physics_;
  simulation::control::simple_flight::SimpleFlightMixer mixer_;
  simulation::control::simple_flight::MultirotorCascadeController
      multirotor_controller_;
  simulation::control::simple_flight::TiltrotorCascadeController
      tiltrotor_controller_;
  simulation::sensors::NativeSensorSuite sensors_;
  std::vector<simulation::actuation::RotorActuator> rotors_;
  std::vector<simulation::actuation::TiltActuator> tilts_;
  std::vector<simulation::actuation::ControlSurfaceActuator> control_surfaces_;
  // Resolved once at package validation. These are indices, never actuator states.
  std::vector<std::size_t> rotor_commands_, tilt_commands_, tilt_targets_, surface_commands_;
  std::optional<simulation::control::simple_flight::ModelBasedTiltrotorController> model_based_controller_;
  std::optional<simulation::control::simple_flight::FrontTiltrotorController> front_tilt_controller_;
  std::optional<simulation::control::simple_flight::FrontTiltrotorOutput> front_tilt_diagnostics_;
  std::optional<simulation::control::simple_flight::ModelBasedTiltrotorOutput> model_based_diagnostics_;
  double actual_tilt_rad_{};  // the mean of all nacelles, for the model based controller
  contracts::Wrench pending_wrench_{};
  ControllerPath controller_path_{ControllerPath::none};
};

}  // namespace aerodt::engine::runtime

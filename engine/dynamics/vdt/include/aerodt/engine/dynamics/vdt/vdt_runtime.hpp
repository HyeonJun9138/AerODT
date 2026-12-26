#pragma once

// AerODT's control law flying the plant of the VDT delivery, as the aircraft of one connection.
//
// It is a KP-2 in flight like the one on JSBSim (runtime_vdt_kp2.hpp), so every flight built on `FlownKp2` flies this plant
// unchanged. What differs is underneath: the plant is the delivery's (vdt_plant.hpp), the aircraft is read from the database
// it flies (vdt_definition.hpp), and the thrusts of the law reach it as throttles through the model of each drive and a speed
// correction (vdt_rotor_drive.hpp). Sensors and the loads on the wheels, which the plant does not give, are worked out from its
// state.
//
// A flight begins like this:
//   1. a Plant on the centre of gravity of its database, with clocks that fit its drives and its gear
//   2. StandOnWheels puts it on the ground and says how it stands
//   3. a control law for the inertia of the aircraft
//   4. VdtRuntime

#include <array>
#include <atomic>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/control/vdt_controller.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_definition.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_plant.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_rotor_drive.hpp"
#include "aerodt/engine/runtime/flown_kp2.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

struct VdtPlacement {
  foundation::geodesy::Geodetic home;  // the ground under the aircraft
  double heading_deg{};
  runtime::WindVelocity wind_mps{};
};

// The aircraft on its wheels after it has settled.
struct VdtStand {
  VdtPlacement placement;
  double datum_m{};  // of the centre of gravity above the ground
  // How far each contact is pressed in while the rotors stand still.
  std::array<double, runtime::kGearCount> gear_rest_m{};
  double resting_bus_v{};  // of the pack before it feeds anything
};

// Turns on the stages of the plant that belong to a flight under AerODT's law and lets it settle for 1.5 s. Throws
// std::invalid_argument for an aircraft whose rotors are not those of a KP-2: front right and front left tilt, rear left and
// rear right lift.
[[nodiscard]] VdtStand StandOnWheels(Plant& plant, const DeliveredAircraft& aircraft, const VdtPlacement& placement);

class VdtRuntime : public runtime::FlownKp2 {
 public:
  // `profile` is the control profile of the aircraft on this plant. It has to say how fast the surfaces move
  // (`surface_motion`). The control law looks at the aircraft once before the flight begins.
  VdtRuntime(std::string identifier, foundation::records::Json profile, const VdtStand& stand, std::shared_ptr<Plant> plant,
             std::shared_ptr<const DeliveredAircraft> aircraft, std::shared_ptr<control::Kp2Controller> controller,
             runtime::Kp2Wind wind);

  [[nodiscard]] std::shared_ptr<runtime::Kp2Observation> LookNative() override;
  [[nodiscard]] double BatteryCharge() const override;
  void ChargeOnDeck(double charge) override;
  // Every number the plant shows, by its path on the blackboard of the delivery: "prop/rotor1/motor_rpm".
  [[nodiscard]] const std::vector<std::string>& Properties() const override { return properties_; }
  // Lets go of the plant. May come from another thread while a step runs: the plant then stays until that call is over.
  void Close() override;

  // What the law gets to see of this moment, and what its rotors can give.
  [[nodiscard]] runtime::Kp2Measurement Feedback() const;
  [[nodiscard]] const control::RotorAuthority& Rotors() const { return *rotors_; }
  [[nodiscard]] const std::vector<RotorDrive>& Drives() const { return drives_; }

 protected:
  [[nodiscard]] bool IsOpen() const override { return open_; }
  // Whoever uses the plant holds it. Throws std::runtime_error after Close.
  [[nodiscard]] std::shared_ptr<void> Hold() const override;
  void SetPlantWind(const runtime::WindVelocity& ned_mps) override;
  [[nodiscard]] double HeightAboveGroundM() const override { return plant_->HeightM(); }
  void Control(const control::Kp2Command& command) override;
  void StepPlant(int substep) override;

 private:
  class Authority;

  // The angle the blades of a rotor are set to. The law passes the angle of its own schedule, which is raised here while the
  // aircraft is on its rotors.
  [[nodiscard]] double BladePitchDeg(std::size_t rotor, double inflow_mps, double scheduled_deg) const;
  // The air that moves along the axis of a rotor, with the nacelles at these angles.
  [[nodiscard]] double AdvanceSpeedMps(std::size_t rotor, const foundation::math::Vector3& air_mps,
                                       const foundation::math::Vector3& rates_radps,
                                       const models::NacelleValues& tilt_deg) const;
  [[nodiscard]] double DutyLimit(std::size_t rotor) const;
  [[nodiscard]] std::array<double, runtime::kGearCount> GearCompressionsM() const;
  [[nodiscard]] runtime::Kp2Observation::Drive DriveNow(std::size_t rotor) const;
  void ObserveSensors(runtime::Kp2Observation& seen, const runtime::Kp2Measurement& measured) const;
  void ObserveAir(runtime::Kp2Observation& seen, const runtime::Kp2Measurement& measured) const;
  void ObserveBattery(runtime::Kp2Observation& seen) const;
  void ObserveRaw(runtime::Kp2Observation& seen) const;

  void LetGo() const;

  VdtStand stand_;
  // Guards the count and the release, never a step: a step may wait for Python (a wind field), and so may who closes.
  mutable std::mutex holding_;
  mutable int holders_{0};
  std::atomic<bool> open_{true};
  mutable std::shared_ptr<Plant> plant_;
  std::shared_ptr<const DeliveredAircraft> aircraft_;
  std::vector<RotorDrive> drives_;
  std::optional<PitchSchedule> pitch_schedule_;
  std::shared_ptr<const control::RotorAuthority> rotors_;
  double surface_step_deg_{};  // of a surface in one step of the plant
  std::optional<double> cell_reserve_v_;
  std::vector<std::string> properties_;

  ActuatorCommands commands_;  // of this control period, before the surfaces and the nacelles have moved there
  // The acceleration of the plant over its last step, for the accelerometer. Its own derivatives are those of the last
  // Runge-Kutta stage, which on the wheels say little about the step.
  foundation::math::Vector3 velocity_ned_mps_;
  foundation::math::Vector3 acceleration_ned_mps2_;
  double energy_wh_{0.0};
};

}  // namespace aerodt::engine::dynamics::vdt

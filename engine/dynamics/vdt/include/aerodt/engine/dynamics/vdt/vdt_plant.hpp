#pragma once

// The six-degree-of-freedom aircraft of the VDT delivery as a plant of AerODT: one aircraft with its rigid body, aerodynamics,
// wheels, rotors, drives and battery, advanced by the Runge-Kutta step of the delivery.
//
// The clocks of the electrics and of the wheels may be finer than that step. The aircraft starts as its file says and then
// stands where `Reset` puts it.
//
// Two stages are AerODT's own and off unless asked for. `RigidBody::SetRateAxisBlend` keeps the damping of roll and yaw a
// damping at a high angle of attack, and `UseHubFlow` gives each rotor the air at its own hub and the lift of the ground.

#include <array>
#include <filesystem>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/dynamics/vdt/vdt_flight_dynamics.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

// Which centre of gravity an aircraft flies with. The delivery's own controller is written for the middle of the rotors, its
// aerodynamic tables refer to the one of the database, and with that one AerODT's controller flies.
enum class CentreOfGravity { kRotorCentre, kDatabase };

// The database of an aircraft, read. Flights share it and never change it.
struct PlantDatabase {
  std::shared_ptr<const AircraftDatabase> aircraft;
  std::shared_ptr<const Aerodynamics> aerodynamics;
  FlightStart start;

  // Throws what the readers of its files throw.
  [[nodiscard]] static PlantDatabase Read(const std::filesystem::path& folder, CentreOfGravity centre, std::string id = {});
};

struct PlantClocks {
  double step_s{0.01};
  // How many electrical steps one of the body has. Nothing: as many as bring a PMSM to 4 ms, one for a BLDC. That is the
  // longest step without numerical chatter: at 10 ms the current of the KP-2A swings between 0 A and its 400 A limit in each
  // step (thrust +-6 %), at 4 ms and below it is steady.
  std::optional<int> electrical_steps{1};
  // How many parts a step of the body has close to the ground. Nothing: as many as the gear needs. The damping of the
  // delivery makes the contact stiff, and its step stays stable while the fastest decay rate times the step is under about
  // 2.8. The gear of KP-2B (850 N s/m on 11.8 kg) rocks the aircraft on the pad by +-4 deg/s at 10 ms and not at 5 ms.
  std::optional<int> ground_steps{1};
};

// Where an aircraft stands still at time zero.
struct PlantStart {
  double altitude_m{};  // of the centre of gravity above the ground plane
  double north_m{};
  double east_m{};
  double heading_deg{};
  std::optional<double> charge;                         // of the battery, else as it was set last
  foundation::math::Vector3 wind_ned_mps;               // the velocity of the air over the ground
  std::optional<foundation::geodesy::Geodetic> home;  // of the origin, else as it was set last
};

class Plant {
 public:
  // Stands at the origin. Throws std::invalid_argument for a number of steps below one.
  Plant(PlantDatabase database, const PlantClocks& clocks);

  // Throws std::invalid_argument for a height below the ground.
  void Reset(const PlantStart& start);
  // Held until it is set again.
  void SetWind(const foundation::math::Vector3& ned_mps) { dynamics_.Body().SetWind(ned_mps); }

  // From the next step on each rotor meets the air that moves along its own axis at its own hub, and close to the ground it
  // gives more thrust than in free air. `reach_m`: the height of the aircraft from which on that is not worked out.
  void UseHubFlow(double reach_m, double rotor_diameter_m);

  // One step under these commands, which hold until the next ones. Throws std::runtime_error when the motion runs away.
  void Step(const ActuatorCommands& commands);
  [[nodiscard]] const ActuatorCommands& Commands() const { return dynamics_.Body().Commands(); }

  // Whether a wheel is within 0.3 m of the ground, or on it.
  [[nodiscard]] bool NearGround() const;
  [[nodiscard]] double HeightM() const { return 0.0 - dynamics_.Body().Readings().motion.position_ned_m.z; }

  [[nodiscard]] double StepSeconds() const { return step_s_; }
  [[nodiscard]] double TimeS() const { return dynamics_.Body().Readings().time_s; }
  [[nodiscard]] int ElectricalSteps() const { return electrical_steps_; }
  [[nodiscard]] int GroundSteps() const { return ground_steps_; }
  // Of the electrics in each part of a step close to the ground.
  [[nodiscard]] int ElectricalStepsNearGround() const { return ground_electrical_steps_; }

  [[nodiscard]] FlightDynamics& Dynamics() { return dynamics_; }
  [[nodiscard]] const FlightDynamics& Dynamics() const { return dynamics_; }
  [[nodiscard]] const PlantDatabase& Database() const { return database_; }
  [[nodiscard]] const AircraftDatabase& Aircraft() const { return *database_.aircraft; }

  // What the ground adds to the thrust of each rotor, and how many times its thrust in free air each gives.
  [[nodiscard]] const std::vector<double>& GroundForcesN() const { return ground_forces_n_; }
  [[nodiscard]] const std::vector<double>& GroundGains() const { return ground_gains_; }

 private:
  struct HubFlow {
    std::vector<foundation::math::Vector3> arms_m;  // from the centre of gravity to each hub
    double reach_m{};
    double rotor_radius_m{};
  };

  void Integrate(int electrical_steps);
  void PushOffGround(const PropulsionConditions& conditions, std::span<const RotorCommand> commands, BodyLoads& loads);

  PlantDatabase database_;
  double step_s_;
  int electrical_steps_{1};
  int ground_steps_{1};
  int ground_electrical_steps_{1};
  FlightDynamics dynamics_;
  FlightStart start_;
  std::optional<HubFlow> hub_flow_;
  std::vector<double> ground_forces_n_;
  std::vector<double> ground_gains_;
};

}  // namespace aerodt::engine::dynamics::vdt

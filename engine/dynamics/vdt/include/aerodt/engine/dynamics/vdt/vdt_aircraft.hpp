#pragma once

// What the database of a VDT aircraft says of the aircraft as a whole (vendor/dynamic/physic/aircraft.py, load_database):
// its mass, its rotors with their drives, the battery they share, and its wheels. What flies them is in vdt_powertrain.hpp and
// vdt_rigid_body.hpp; the wings and their tables are read by vdt_aerodynamics.hpp.
//
// A station is a place in structural axes, x aft, y to the right and z up, from a datum at the nose. Body axes point forward,
// to the right and down, from the centre of gravity.

#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/dynamics/vdt/vdt_battery.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_landing_gear.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_mass_and_loads.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_motor_chain.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

// How a rotor is built into the aircraft, one row of 3_propulsion_rotors.csv.
struct RotorInstallation {
  std::string id;
  std::shared_ptr<const DriveDatabase> drive;  // rotors made of the same parts share it
  // The propeller's torque turns the aircraft about the thrust axis with this sign: 1 for a clockwise one, -1 for a
  // counterclockwise one. A number in the file stands for itself.
  double direction{};
  foundation::math::Vector3 station_m;
  // The thrust axis in the body. At a pitch of 90 degrees it points up, at 0 forward.
  double pitch_deg{};
  double roll_deg{};
  double yaw_deg{};
  std::string throttle_actuator;
  bool tiltable{};
  std::string tilt_actuator;  // "none" for a fixed rotor
  // What the flight control plans with, as a multicopter (mc) and as a fixed wing (fw).
  double hover_pitch_deg{};
  double cruise_pitch_deg{};
  bool runs_in_hover{};
  bool runs_in_cruise{};
};

// Flights share it and never change it.
struct AircraftDatabase {
  std::string id;
  MassProperties mass;
  foundation::math::Vector3 centre_of_gravity_m;  // a station
  std::vector<RotorInstallation> rotors;
  std::optional<BatteryDatabase> battery;  // for all rotors together
  std::vector<LandingGear> wheels;

  // Reads `folder`, which also names an aircraft without an `id`. Throws an error of the kind kSystem for a folder that is
  // incomplete, and MissingField or std::invalid_argument for a file the model cannot do with. All rotors have the same
  // kind of motor.
  [[nodiscard]] static AircraftDatabase Read(const std::filesystem::path& folder, std::string id = {});

  // Moves the centre of gravity to the middle of the rotors, where the delivery's own flight control wants it. AerODT's flies
  // with the one of the file.
  void MoveCentreOfGravityToRotors();
};

}  // namespace aerodt::engine::dynamics::vdt

#pragma once

#include <chrono>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/runtime/gust_profile.hpp"
#include "aerodt/engine/simulation/actuation/control_surface_actuator.hpp"
#include "aerodt/engine/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/engine/simulation/actuation/tilt_actuator.hpp"
#include "aerodt/engine/simulation/contact/contact_response.hpp"
#include "aerodt/engine/simulation/control/simple_flight/airframe.hpp"
#include "aerodt/engine/simulation/control/simple_flight/controller_kind.hpp"
#include "aerodt/engine/simulation/control/simple_flight/wrench_mixer.hpp"
#include "aerodt/engine/simulation/control/simple_flight/front_tiltrotor_controller.hpp"
#include "aerodt/engine/simulation/control/simple_flight/simple_flight_parameters.hpp"
#include "aerodt/engine/simulation/control/simple_flight/tiltrotor_mixer.hpp"
#include "aerodt/engine/simulation/fast_physics/fast_physics_engine.hpp"
#include "aerodt/engine/simulation/sensors/native_sensor_suite.hpp"

namespace aerodt::engine::runtime {

struct NamedRotor {
  std::string id;
  // Model package link this actuator drives, so the visual host can turn the
  // right propeller without inventing a naming convention.
  std::string visual_link;
  simulation::actuation::RotorParameters parameters;
};

struct NamedTilt {
  std::string id;
  std::string target_rotor_id;
  std::string visual_link;
  simulation::actuation::TiltParameters parameters;
};

struct NamedLiftingSurface {
  std::string link_id;
  std::string control_actuator_id;
  simulation::actuation::ControlSurfaceParameters control_parameters;
  simulation::aerodynamics::LiftingSurface surface;
};

struct UamRuntimeConfig {
  // Optional model capability consumed by mission guidance, never state.
  // Zero keeps the existing wingborne turn-speed policy.
  double rotor_supported_turn_speed_mps{};
  double turn_lateral_acceleration_mps2{};
  double minimum_wing_turn_speed_mps{};
  double hold_velocity_damping{};
  double horizontal_braking_response_s{};
  simulation::control::simple_flight::FrontTiltControlParameters front_tilt_control;
  simulation::control::simple_flight::ControllerKind controller_kind{
      simulation::control::simple_flight::ControllerKind::simple_flight};
  std::string package_id;
  std::string package_version;
  std::string entity_id;
  std::string physics_id;
  std::string controller_id;
  bool model_based_tiltrotor_control{false};
  std::string airframe_id;
  // The same airframe as `airframe_id`, resolved at compile time so the
  // runtime picks its mixer and checks its topology without parsing a name.
  simulation::control::simple_flight::Airframe airframe{};
  std::chrono::nanoseconds step{};
  foundation::math::Vector3 initial_position_ned_m{};
  foundation::math::Quaternion initial_orientation_body_to_ned{};
  // Positive body-center distance to the lowest point of the V1 collision box.
  // Used by the flat-ground geometry (flat_ground_contact_model.hpp).
  double body_ground_clearance_m{};
  simulation::fast_physics::FastPhysicsParameters fast_physics;
  simulation::contact::ContactParameters contact;
  simulation::control::simple_flight::SimpleFlightParameters simple_flight;
  simulation::control::simple_flight::MixerParameters mixer;
  simulation::sensors::NativeSensorSuiteParameters sensors;
  std::vector<NamedRotor> rotors;
  std::vector<NamedTilt> tilts;
  std::vector<NamedLiftingSurface> lifting_surfaces;
  std::vector<std::string> actuator_order;
  std::optional<simulation::aerodynamics::FlightWeather> flight_weather;
  GustProfile wind_profile{GustProfile::kSteady};  // varies only the wind of the departure station
  std::optional<WindProgram> wind_program;
  // False where nobody reads the force and torque vectors of single rotors: they are then only good for their sum.
  bool report_rotor_vectors{true};
};

// Generated from the model packages during the build, one loader per package.
[[nodiscard]] UamRuntimeConfig LoadAeroDTAirTaxiRuntimeConfig();
[[nodiscard]] UamRuntimeConfig LoadAeroDTQuadrotorRuntimeConfig();
// Resolves IDs only. All force prediction and allocation remain in simulation.
[[nodiscard]] simulation::control::simple_flight::WrenchMixerModel
BuildWrenchMixerModel(const UamRuntimeConfig& config);

}  // namespace aerodt::engine::runtime

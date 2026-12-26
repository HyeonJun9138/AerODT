#pragma once

// The flight model of the civil drones that rise vertically: the quadrotors `compact`, `camera` and `utility`, the six-rotor
// `hex_pro`, the lift and cruise `vtol_pusher` and the tilting `kp2_mini`. Each is a compiled model package (airframe,
// controller, sensors) with a pilot's layer in front that makes the wanted velocity one the controller can follow.
//
// A flight of this program flies it as the aircraft of civil_drone.hpp.

#include <array>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string_view>

#include "aerodt/engine/contracts/contact_observation.hpp"
#include "aerodt/engine/runtime/uam_runtime_config.hpp"
#include "aerodt/engine/runtime/uam_vehicle_runtime.hpp"
#include "aerodt/engine/simulation/environment/flat_ground_contact_model.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/platform/drone_native/civil_instruments.hpp"

namespace aerodt::platform::drone_native {

// How sharply the drone follows its pilot.
struct PilotResponse {
  std::string_view id;
  double acceleration_mps2, brake_mps2, vertical_mps2, yaw_acceleration_deg_s2;
  double cruise_lateral_acceleration_mps2{};
};

// The C interface hands these out as they are: members keep their places.
struct DroneObservation {
  double time_s{}, north_m{}, east_m{}, altitude_m{}, north_mps{}, east_mps{}, climb_mps{};
  double heading_deg{}, pitch_deg{}, roll_deg{};
  std::array<double, 4> rotors_rpm{};
  std::int32_t grounded{};
  ImuObservation imu{};
  GpsObservation gps{};
  BarometerObservation barometer{};
  MagnetometerObservation magnetometer{};
  RangeObservation rangefinder{};
};

// Extends the original four-rotor C ABI without changing its buffer layout.
enum class Regime : std::int32_t { hover, transition_to_cruise, cruise, transition_to_hover };
// Left, right in the body frame. All angles increase from vertical towards cruise.
struct FrontHingeObservation {
  std::array<double, 2> actual_deg{}, target_deg{}, rate_deg_s{};
};
struct PropulsionObservation {
  std::array<double, 6> rotors_rpm{};
  double wing_lift_n{};
  std::int32_t rotor_count{};
  Regime flight_regime{};
};
// The control surfaces of a winged VTOL in its package's lifting-surface order (the `links` of model.json that
// carry lift): how far each has turned. The sign is the package's own (`control-surface-cl-per-rad`).
struct SurfaceObservation {
  std::array<double, 4> angle_deg{};
  std::int32_t count{};
};

// One of the models above at rest on level ground. `home` is latitude, longitude (degrees) and height above the sea; the
// wind is the air's velocity. Throws std::invalid_argument for a model, a place or a wind that cannot be.
[[nodiscard]] engine::runtime::UamRuntimeConfig MakeConfig(std::string_view model, double heading_deg,
                                                                 std::array<double, 3> home,
                                                                 foundation::math::Vector3 wind_ned_mps);

class DroneRuntime final {
 public:
  explicit DroneRuntime(engine::runtime::UamRuntimeConfig config);

  // Flight on the wing, or the way back to the hover. Refused on the ground and without a wing.
  void SetCruise(bool enabled);
  void SetWind(foundation::math::Vector3 wind_ned_mps);

  // Holds a velocity (metres a second, climb upwards) and a turn rate (degrees a second) for `elapsed` seconds. What does
  // not fill a tick of the model is kept for the next call.
  void Step(double north, double east, double climb, double yaw_rate, double elapsed);

  [[nodiscard]] DroneObservation Observe() const;
  [[nodiscard]] ModelIdentification Identify() const noexcept;
  [[nodiscard]] const PropulsionObservation& Propulsion() const noexcept { return propulsion_; }
  // Null for an aircraft without tilting front rotors.
  [[nodiscard]] const FrontHingeObservation* FrontHinges() const noexcept;
  [[nodiscard]] const SurfaceObservation& Surfaces() const noexcept { return surfaces_; }
  [[nodiscard]] const ImuObservation& Imu() const noexcept { return imu_; }
  [[nodiscard]] const engine::runtime::UamRuntimeConfig& Config() const noexcept { return vehicle_.Config(); }

 private:
  void ResetPilot();
  [[nodiscard]] foundation::math::Vector3 ShapeVelocity(foundation::math::Vector3 requested, double dt);
  [[nodiscard]] engine::runtime::UamTickResult StepVelocity(foundation::math::Vector3 velocity, double yaw_rate,
                                                                  const engine::contracts::ContactObservation& contact);
  [[nodiscard]] engine::runtime::UamTickResult StepCruise(foundation::math::Vector3 velocity, double yaw_rate,
                                                                double heading, double dt,
                                                                const engine::contracts::ContactObservation& contact);
  void RecordInstruments(const engine::runtime::UamTickResult& tick);

  engine::runtime::UamVehicleRuntime vehicle_;
  engine::simulation::environment::FlatGroundContactModel ground_;
  const PilotResponse response_;
  const double response_time_s_;
  std::chrono::nanoseconds remainder_{};
  PropulsionObservation propulsion_{};
  SurfaceObservation surfaces_{};
  FrontHingeObservation front_hinges_{};
  std::array<std::size_t, 2> front_indices_{2, 2};
  bool cruise_requested_{};
  // The mean tilt of the front rotors above the horizon: 90 in the hover.
  double front_tilt_deg_{90.0};
  double pilot_heading_rad_{}, commanded_yaw_rate_{};
  foundation::math::Vector3 command_velocity_{};
  std::optional<foundation::math::Vector3> hover_point_;
  std::optional<double> altitude_hold_down_m_;
  ImuObservation imu_{};
  GpsObservation gps_{};
  CivilInstruments instruments_{};
};

}  // namespace aerodt::platform::drone_native

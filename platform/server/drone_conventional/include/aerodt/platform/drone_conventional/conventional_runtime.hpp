#pragma once

// The flight model of the civil aircraft that take off along a runway: `kp2_mini` with its front rotors held level, the trainer
// `high_wing` and the motor glider `powered_glider`. A wing with three control surfaces, propellers, wheels that carry load
// and grip, and a controller that turns the stick into surface angles.
//
// A flight of this program flies it as the aircraft of runway_aircraft.hpp.

#include <array>
#include <chrono>
#include <cstdint>
#include <string_view>

#include "aerodt/engine/contracts/wrench.hpp"
#include "aerodt/engine/simulation/actuation/control_surface_actuator.hpp"
#include "aerodt/engine/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/engine/simulation/aerodynamics/fixed_wing_aerodynamics.hpp"
#include "aerodt/engine/simulation/fast_physics/fast_physics_engine.hpp"
#include "aerodt/engine/simulation/sensors/native_sensor_suite.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/platform/drone_native/civil_instruments.hpp"

namespace aerodt::platform::drone_conventional {

struct Profile {
  const char* id;
  double mass_kg, wingspan_m, length_m, body_clearance_m, wing_area_m2;
  double incidence_deg, stall_alpha_deg, lift_slope_per_rad, zero_lift_drag;
  double span_efficiency, servo_response_s;
  double roll_stability, pitch_stability, yaw_stability, roll_damping, pitch_damping, yaw_damping;
  double aileron_moment, elevator_moment, rudder_moment;
  int runway_powered_prop_count;
  double prop_diameter_m, max_rpm, thrust_coefficient, motor_response_s;
  double prop_pitch_speed_mps, rotation_speed_mps, approach_speed_mps, cruise_speed_mps;
  double battery_wh, max_power_w;
  double wheelbase_m{.5 * length_m}, nose_load_fraction{.20};
};

// Good as long as the program runs. Throws std::invalid_argument for an unknown model.
[[nodiscard]] const Profile& ProfileOf(std::string_view model);

// The C interface hands these out as they are: members keep their places.
struct Observation {
  double time_s{}, north_m{}, east_m{}, altitude_m{}, north_mps{}, east_mps{}, climb_mps{};
  double heading_deg{}, pitch_deg{}, roll_deg{}, prop_rpm{}, throttle{}, airspeed_mps{};
  double ground_speed_mps{}, along_runway_m{}, cross_runway_m{}, battery_pct{}, alpha_deg{};
  std::int32_t grounded{}, on_runway{}, stalled{}, flight_phase{}, prop_count{};
  drone_native::ImuObservation imu{};
  drone_native::GpsObservation gps{};
  drone_native::BarometerObservation barometer{};
  drone_native::MagnetometerObservation magnetometer{};
  drone_native::RangeObservation rangefinder{};
};

// The values of Observation::flight_phase.
enum class GroundPhase : std::int32_t { parked, ground_roll, airborne, landing_roll };

// Optional, size-checked supplement. Preserve the layout of the v1 observation.
struct RunwayLoads {
  double aileron_deg{}, elevator_deg{}, rudder_deg{}, thrust_n{};
  double normal_n{}, longitudinal_n{}, lateral_n{}, grip_n{};
};

struct Controls {
  double throttle, pitch, roll, yaw;
};

class ConventionalRuntime {
 public:
  // At rest at the start of a runway of this length and width that runs along the heading. `home` is latitude, longitude
  // (degrees) and height above the sea of that point; the wind is the air's velocity.
  ConventionalRuntime(const Profile& profile, double heading_deg, std::array<double, 3> home,
                      foundation::math::Vector3 wind_ned_mps, double length_m, double width_m);

  void SetWind(foundation::math::Vector3 wind_ned_mps);
  // Holds the controls for `elapsed` seconds: throttle 0 to 1, the others -1 to 1, nose up and to the right.
  void Step(Controls input, double elapsed);

  [[nodiscard]] Observation Observe() const;
  [[nodiscard]] RunwayLoads Loads() const noexcept { return loads_; }
  [[nodiscard]] drone_native::ModelIdentification Identify() const noexcept;

 private:
  using FixedWingAirflow = engine::simulation::aerodynamics::FixedWingAirflow;

  void ResolveContact();
  [[nodiscard]] double RotatePitch(const Controls& input, const FixedWingAirflow& air) const;
  [[nodiscard]] foundation::math::Vector3 SurfaceDeflections(const Controls& input, const FixedWingAirflow& air,
                                                             const foundation::math::Vector3& angles,
                                                             const foundation::math::Vector3& rates, double thrust,
                                                             double wheel_yaw_rate);
  [[nodiscard]] engine::contracts::Wrench Forces(Controls input);
  void Sample();

  const Profile& p_;
  foundation::math::Matrix3 inertia_;
  engine::simulation::aerodynamics::FixedWingAerodynamics wing_;
  engine::simulation::aerodynamics::AerodynamicEnvironment environment_;
  engine::simulation::fast_physics::FastPhysicsEngine physics_;
  engine::simulation::sensors::NativeSensorSuite instruments_;
  engine::simulation::actuation::RotorActuator prop_;
  engine::simulation::actuation::ControlSurfaceActuator aileron_, elevator_, rudder_;
  foundation::math::Vector3 runway_;
  double length_, width_, rpm_{}, throttle_{}, battery_pct_{100};
  bool grounded_{true}, landing_roll_{false};
  RunwayLoads loads_{};
  engine::contracts::Wrench previous_{};
  std::chrono::nanoseconds remainder_{};
  drone_native::ImuObservation imu_{};
  drone_native::GpsObservation gps_{};
  drone_native::CivilInstruments civil_{};
};

}  // namespace aerodt::platform::drone_conventional

#pragma once

#include <string>
#include <vector>

#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/simple_flight_mixer.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/tiltrotor_cascade_controller.hpp"

namespace aerodt::digital_twin::simulation::control::simple_flight {
struct FrontTiltControlParameters {
  // Vehicle-specific tuning is supplied by the selected model package.
  double pitch_limit_rad{};
  double maximum_tilt_rad{};
  double tilt_rate_radps{};
  double transition_start_speed_mps{};
  double full_tilt_speed_mps{};
  double minimum_rotor_headroom{};
  double maximum_surface_use{};
  double maximum_vertical_speed_error_mps{};
  double maximum_attitude_error_rad{};
  double trim_force_tolerance_n{};
  double trim_moment_tolerance_nm{};
  double wing_stall_margin_rad{};
  double attached_flow_speed_mps{};
  double reference_frequency_radps{};
  double reference_rate_radps{};
  double reference_acceleration_radps2{};
  double allocation_moment_priority{1.0};
  double allocation_vertical_priority{1.0};
  // Separate forward/reverse speed schedules; zero preserves the research baseline.
  double speed_hysteresis_mps{};
  bool reserve_aware_trim{};
  bool measured_reserve_governor{};
  // Surfaces whose actual deflection signals loss of transition authority.
  // IDs come from the airframe package, never declaration order.
  std::vector<std::string> transition_reserve_surface_ids;
  double reserve_recovery_tilt_rad{};
  double surface_recovery_use{};
  double surface_recovery_hold_s{};
  // Maximum front tilt during a rotor-supported turn; zero keeps the wing-only schedule.
  double rotor_supported_turn_tilt_rad{};
  // Reduce propulsive tilt as the rotor-assisted turn falls behind its braking demand.
  bool coordinate_turn_braking{};
  // A tail fin weathercocks the airframe. Above this horizontal airspeed, while
  // the route asks for more than 0.5 m/s of travel, the nose follows the relative
  // wind in rotor-borne flight too; zero keeps the rotor heading loop.
  double weathervane_airspeed_mps{};
};
struct FrontTiltrotorOutput {
  ControlAxes controls;
  FlightModeTransitionOutput transition;
  foundation::math::Vector3 trim_angles_rad;
  contracts::Wrench trim_residual;
  double wing_lift_n{};
  double minimum_rotor_headroom{};
  bool tilt_held{};
  double horizontal_acceleration_fraction{1.0};
  bool actuator_reserve_limited{};
};
class FrontTiltrotorController final {
 public:
  FrontTiltrotorController(double mass, foundation::math::Matrix3 inertia,
      foundation::math::Vector3 gravity, SimpleFlightParameters control,
      FrontTiltControlParameters transition);
  void Reset();
  [[nodiscard]] ControlAxes UpdateAttitude(const AttitudeThrottleGoal& goal,
      const contracts::VehicleState& state, const MixerFeedback& feedback,
      const SimpleFlightMixer& mixer) const;
  [[nodiscard]] FrontTiltrotorOutput Update(const VelocityYawAngleGoalNed& goal,
      bool transition_requested, const contracts::VehicleState& state,
      const MixerFeedback& feedback, std::chrono::nanoseconds step,
      const SimpleFlightMixer& mixer);
 private:
  struct Trim { foundation::math::Vector3 angles; WrenchAllocation allocation; double cost{1e100}; bool wing_attached{true}; };
  [[nodiscard]] Trim FindTrim(const contracts::Wrench& request, double roll, double yaw,
      const MixerFeedback& feedback, const SimpleFlightMixer& mixer, bool require_attached_flow) const;
  double mass_;
  foundation::math::Matrix3 inertia_;
  foundation::math::Vector3 gravity_;
  SimpleFlightParameters control_;
  FrontTiltControlParameters transition_;
  double tilt_command_rad_{};
  double elapsed_since_trim_s_{1.0};
  Trim trim_;
  foundation::math::Vector3 last_reference_{};
  foundation::math::Vector3 reference_rate_{};
  bool has_reference_{};
  bool tilt_permitted_{};
  bool surface_reserve_limited_{};
  double surface_recovery_s_{};
  double acceleration_fraction_{1.0};
  FlightMode mode_{FlightMode::multirotor};
};
}

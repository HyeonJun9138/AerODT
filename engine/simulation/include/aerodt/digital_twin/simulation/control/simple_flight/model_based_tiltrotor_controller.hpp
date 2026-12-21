#pragma once
#include <vector>
#include "aerodt/digital_twin/simulation/control/simple_flight/tiltrotor_cascade_controller.hpp"
#include "aerodt/digital_twin/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/digital_twin/simulation/aerodynamics/aerodynamic_model.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
namespace aerodt::digital_twin::simulation::control::simple_flight {
struct ModelBasedTiltrotorParameters {
 double mass_kg{};
 foundation::math::Vector3 gravity_ned_mps2{0,0,9.80665};
 foundation::math::Matrix3 inertia;
 aerodynamics::AerodynamicEnvironment environment;
 std::vector<aerodynamics::DragFace> drag_faces;
 std::vector<aerodynamics::LiftingSurface> surfaces;
 std::vector<actuation::RotorParameters> rotors;
 std::vector<double> surface_angle_per_unit;
 std::vector<std::size_t> surface_command_index;
 MixerParameters mixer;
 double tilt_max_rad{1.57};
};
struct ModelBasedTiltrotorOutput {
 ControlAxes controls;
 FlightModeTransitionOutput transition;
 foundation::math::Vector3 trim_angles_rad;
 foundation::math::Vector3 trim_force_error_n;
};
class ModelBasedTiltrotorController {
 public:
 ModelBasedTiltrotorController(ModelBasedTiltrotorParameters,SimpleFlightParameters);
 void Reset();
 void SetEnvironment(const aerodynamics::AerodynamicEnvironment& environment);
 ModelBasedTiltrotorOutput Update(const VelocityYawAngleGoalNed&,bool,
  const contracts::VehicleState&,double actual_tilt_rad,std::chrono::nanoseconds);
 ControlAxes UpdateAttitude(const AttitudeThrottleGoal&,const contracts::VehicleState&,
  double actual_tilt_rad) const;
 private:
 ControlAxes AllocateTorque(ControlAxes,const contracts::VehicleState&,double,
  const foundation::math::Vector3&) const;
 contracts::Wrench Wrench(const ControlAxes&,const foundation::math::Quaternion&,
  const foundation::math::Vector3&,double actual_tilt_rad) const;
 foundation::math::Vector3 Force(double roll,double pitch,double yaw,double collective,
  const foundation::math::Vector3&,double actual_tilt_rad) const;
 ModelBasedTiltrotorParameters model_;
 SimpleFlightParameters parameters_;
 TiltrotorMixer mixer_;
 FlightModeTransition transition_;
 foundation::math::Vector3 last_trim_angles_{};
 bool has_last_trim_{false};
 double assist_command_rad_{};
 double total_thrust_n_{};
 std::vector<double> sea_level_thrust_n_, sea_level_torque_nm_;
 std::vector<double> max_thrust_n_,max_torque_nm_;
};
}

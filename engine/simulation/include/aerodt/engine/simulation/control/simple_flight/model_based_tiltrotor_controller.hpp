#pragma once
#include <array>
#include <utility>
#include <vector>
#include "aerodt/engine/simulation/control/simple_flight/lanes.hpp"
#include "aerodt/engine/simulation/control/simple_flight/tiltrotor_cascade_controller.hpp"
#include "aerodt/engine/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/engine/simulation/aerodynamics/aerodynamic_model.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
namespace aerodt::engine::simulation::control::simple_flight {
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
 // What one nacelle angle fixes, and what one attitude at one velocity fixes: the search below asks
 // for many commands at the same ones.
 struct Nacelle { TiltrotorMixer::MixerMatrix matrix; lanes::Vector4 axis; };
 struct Flow {
  foundation::math::Quaternion attitude;
  foundation::math::Vector3 velocity_ned;
  lanes::Rotation4 body_to_ned;
  bool ordinary{}; // false: the rest is left open, because a load may be refused
  std::vector<aerodynamics::SurfaceFlow> surfaces;
  contracts::Wrench drag;
 };
 Nacelle NacelleAt(double actual_tilt_rad) const;
 void Meet(Flow&,const foundation::math::Quaternion& body_to_ned,const foundation::math::Vector3& velocity_ned) const;
 // Surfaces and body by the general code, which refuses what is not valid or not finite.
 std::pair<contracts::Wrench, contracts::Wrench> CheckedLoads(const TiltrotorMixer::Outputs&,const Flow&) const;
 // The wrench of rotors, surfaces and body, one half at a time: no caller reads both.
 foundation::math::Vector3 Force(const TiltrotorMixer::Outputs&,const Nacelle&,const Flow&) const;
 foundation::math::Vector3 Torque(const TiltrotorMixer::Outputs&,const Nacelle&,const Flow&) const;
 ControlAxes AllocateTorque(ControlAxes,const Nacelle&,const Flow&,const foundation::math::Vector3&) const;
 ModelBasedTiltrotorParameters model_;
 SimpleFlightParameters parameters_;
 TiltrotorMixer mixer_;
 aerodynamics::DragBody drag_body_;
 std::vector<aerodynamics::CheckedSurface> surfaces_;
 bool ordinary_{}; // no surface and no face can be refused in moderate air
 lanes::Vectors<4> rotor_positions_;
 std::array<double,4> turning_directions_{};
 Flow here_, rolled_, pitched_, now_; // scratch of Update: the storage stays between ticks
 FlightModeTransition transition_;
 foundation::math::Vector3 last_trim_angles_{};
 bool has_last_trim_{false};
 double assist_command_rad_{};
 double total_thrust_n_{};
 std::vector<double> sea_level_thrust_n_, sea_level_torque_nm_;
 std::vector<double> max_thrust_n_,max_torque_nm_;
};
}

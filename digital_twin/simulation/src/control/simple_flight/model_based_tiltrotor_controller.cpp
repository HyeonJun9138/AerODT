#include "aerodt/digital_twin/simulation/control/simple_flight/model_based_tiltrotor_controller.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/ground_truth_state_estimator.hpp"
#include <algorithm>
#include <cmath>
#include <numbers>
#include <stdexcept>
namespace aerodt::digital_twin::simulation::control::simple_flight {
using foundation::math::Vector3;using foundation::math::Matrix3;using foundation::math::Quaternion;
namespace {
double Limit(double x,double lim){return std::clamp(x,-lim,lim);}
double Wrap(double x){return std::remainder(x,2*std::numbers::pi);}
Matrix3 Columns(Vector3 a,Vector3 b,Vector3 c){return {{{a.x,b.x,c.x,a.y,b.y,c.y,a.z,b.z,c.z}}};}
}
ModelBasedTiltrotorController::ModelBasedTiltrotorController(ModelBasedTiltrotorParameters model,SimpleFlightParameters p)
 :model_(std::move(model)),parameters_(p),mixer_(model_.mixer),transition_({.stall_speed_mps=p.fixed_wing_stall_speed_mps,.speed_transition_mps=2.5,.confirmation_count=10,.transition_duration=p.transition_duration}){
 if(model_.mass_kg<=0||model_.rotors.size()!=4||model_.surfaces.size()!=model_.surface_command_index.size())throw std::invalid_argument("Invalid model-based quad tiltrotor parameters");
 for (const auto& parameters : model_.rotors) {
   const actuation::RotorActuator rotor(parameters);
   sea_level_thrust_n_.push_back(rotor.MaxThrustN());
   sea_level_torque_nm_.push_back(rotor.MaxTorqueNm());
 }
 max_thrust_n_.resize(model_.rotors.size());
 max_torque_nm_.resize(model_.rotors.size());
 SetEnvironment(model_.environment);
}

void ModelBasedTiltrotorController::SetEnvironment(
    const aerodynamics::AerodynamicEnvironment& environment) {
  environment.Validate();
  model_.environment = environment;
  const double ratio = environment.air_density_kgpm3 / 1.225;
  total_thrust_n_ = 0;
  for (std::size_t i = 0; i < model_.rotors.size(); ++i) {
    max_thrust_n_[i] = sea_level_thrust_n_[i] * ratio;
    max_torque_nm_[i] = sea_level_torque_nm_[i] * ratio;
    total_thrust_n_ += max_thrust_n_[i];
  }
}
void ModelBasedTiltrotorController::Reset(){transition_.Reset();assist_command_rad_=0;has_last_trim_=false;}
contracts::Wrench ModelBasedTiltrotorController::Wrench(const ControlAxes& c,const Quaternion&q,const Vector3&v,double tilt)const{
 auto u=mixer_.Mix(c);contracts::Wrench w;const auto rot=Quaternion::FromAxisAngle({0,-1,0},tilt);
 for(std::size_t i=0;i<4;++i){const auto n=rot.Rotate(model_.rotors[i].normal_rotor);const auto f=n*(max_thrust_n_[i]*u[i]);w.force_ned_n=w.force_ned_n+q.Rotate(f);w.torque_body_nm=w.torque_body_nm+model_.rotors[i].position_body_m.Cross(f)+n*(max_torque_nm_[i]*u[i]*static_cast<int>(model_.rotors[i].turning_direction));}
 auto surfaces=model_.surfaces;for(std::size_t i=0;i<surfaces.size();++i)surfaces[i].control_angle_rad=u[model_.surface_command_index[i]]*model_.surface_angle_per_unit[i];
 auto aero=aerodynamics::CalculateLiftDragWrench(surfaces,q,v,model_.environment);auto drag=aerodynamics::CalculateDragFaceWrench(v,model_.drag_faces,q,model_.environment);
 w.force_ned_n=w.force_ned_n+aero.force_ned_n+drag.force_ned_n;w.torque_body_nm=w.torque_body_nm+aero.torque_body_nm+drag.torque_body_nm;return w;
}
Vector3 ModelBasedTiltrotorController::Force(double roll,double pitch,double yaw,double collective,const Vector3&v,double tilt)const{
 ControlAxes c;c.throttle=collective;c.collective_tilt_only=true;c.allocation_blend=std::clamp(tilt/model_.tilt_max_rad,0.,1.);
 return Wrench(c,Quaternion::FromRollPitchYaw(roll,pitch,yaw),v,tilt).force_ned_n;
}
ModelBasedTiltrotorOutput ModelBasedTiltrotorController::Update(const VelocityYawAngleGoalNed&goal,bool requested,const contracts::VehicleState&s,double tilt,std::chrono::nanoseconds step){
 const double dt=std::chrono::duration<double>(step).count();if(dt<=0||!goal.velocity_ned_mps.IsFinite())throw std::invalid_argument("Invalid model-based goal");
 const auto angles=GroundTruthStateEstimator(s).RollPitchYawRad();const auto v=s.linear_velocity_ned_mps;
 auto tr=transition_.Update(std::hypot(v.x,v.y),requested&&parameters_.fixed_wing_capable,step);
 const double b=tr.fixed_wing_blend,actual_blend=std::clamp(tilt/model_.tilt_max_rad,0.,1.);
 double assist=0;if(goal.allow_rotor_tilt_assist&&!requested&&b<.001){double forward=goal.velocity_ned_mps.x*std::cos(angles.z)+goal.velocity_ned_mps.y*std::sin(angles.z);assist=parameters_.rotor_assist_maximum_rad*std::clamp((forward-2)/8,0.,1.);}
 assist_command_rad_+=Limit(assist-assist_command_rad_,parameters_.rotor_assist_rate_radps*dt);
 const auto& tuning=parameters_.model_based;
 Vector3 a{Limit(tuning.horizontal_velocity_gain_per_s*(goal.velocity_ned_mps.x-v.x),tuning.horizontal_acceleration_limit_mps2),Limit(tuning.horizontal_velocity_gain_per_s*(goal.velocity_ned_mps.y-v.y),tuning.horizontal_acceleration_limit_mps2),Limit(tuning.vertical_velocity_gain_per_s*(goal.velocity_ned_mps.z-v.z),tuning.vertical_acceleration_limit_mps2)};
 const Vector3 desired_force=(a-model_.gravity_ned_mps2)*model_.mass_kg;
 // Bounded force balance; only actuator commands, never physical state, are changed.
 double roll=Limit(angles.x,.5),pitch=Limit(angles.y,.35),collective=.625;
 const double yaw=goal.yaw_angle_ned_rad;
 constexpr double eps=1e-4;
 for(int i=0;i<12;++i){const auto f=Force(roll,pitch,yaw,collective,v,tilt);const auto error=desired_force-f;
  if(error.Norm()<.01)break;
  const auto J=Columns((Force(roll+eps,pitch,yaw,collective,v,tilt)-f)/eps,(Force(roll,pitch+eps,yaw,collective,v,tilt)-f)/eps,(Force(roll,pitch,yaw,collective+eps,v,tilt)-f)/eps);
  if(std::abs(J.Determinant())<1e-6)break;const auto delta=J.Inverse()*error;
  roll=Limit(roll+Limit(delta.x,.12),.5);pitch=Limit(pitch+Limit(delta.y,.12),.35);collective=std::clamp(collective+Limit(delta.z,.15),.001,.999);
 }
 ControlAxes c;c.tilt=b+(1-b)*assist_command_rad_/model_.tilt_max_rad;c.allocation_blend=actual_blend;c.collective_tilt_only=true;
 const auto q=s.orientation_body_to_ned;auto neutral=c;neutral.throttle=0;
 const auto neutral_w=Wrench(neutral,q,v,tilt);
 const auto rotor_direction=q.Rotate({std::sin(tilt),0,-std::cos(tilt)});
 c.throttle=std::clamp((desired_force-neutral_w.force_ned_n).Dot(rotor_direction)/total_thrust_n_,0.,1.);
 const double wn=tuning.hover_attitude_frequency_radps*(1-actual_blend)+tuning.wing_attitude_frequency_radps*actual_blend;
 const Vector3 omega=s.angular_velocity_body_radps;
 Vector3 reference_rate{};
 if(has_last_trim_){
  const double rd=Limit(Wrap(roll-last_trim_angles_.x)/dt,tuning.reference_rate_limit_radps);
  const double pd=Limit(Wrap(pitch-last_trim_angles_.y)/dt,tuning.reference_rate_limit_radps);
  const double yd=Limit(Wrap(yaw-last_trim_angles_.z)/dt,tuning.reference_rate_limit_radps);
  reference_rate={rd-yd*std::sin(angles.y),pd*std::cos(angles.x)+yd*std::sin(angles.x)*std::cos(angles.y),-pd*std::sin(angles.x)+yd*std::cos(angles.x)*std::cos(angles.y)};
 }
 last_trim_angles_={roll,pitch,yaw};has_last_trim_=true;
 const Vector3 alpha{wn*wn*Wrap(roll-angles.x)+2*tuning.damping_ratio*wn*(reference_rate.x-omega.x),wn*wn*Wrap(pitch-angles.y)+2*tuning.damping_ratio*wn*(reference_rate.y-omega.y),tuning.yaw_frequency_radps*tuning.yaw_frequency_radps*Wrap(yaw-angles.z)+2*tuning.damping_ratio*tuning.yaw_frequency_radps*(reference_rate.z-omega.z)};
 const Vector3 torque=model_.inertia*alpha+omega.Cross(model_.inertia*omega);
 c=AllocateTorque(c,s,tilt,torque);
 return {.controls=c,.transition=tr,.trim_angles_rad={roll,pitch,yaw},.trim_force_error_n=desired_force-Force(roll,pitch,yaw,collective,v,tilt)};
}
ControlAxes ModelBasedTiltrotorController::AllocateTorque(ControlAxes c,const contracts::VehicleState&s,double tilt,const Vector3&torque)const{
 const auto q=s.orientation_body_to_ned;const auto v=s.linear_velocity_ned_mps;
 constexpr double eps=1e-4;
 // Nm per mixer input at measured nacelle angle and dynamic pressure.
 auto mid=c;mid.throttle=.5;const auto base=Wrench(mid,q,v,tilt).torque_body_nm;
 auto cr=mid;cr.roll=eps;auto cp=mid;cp.pitch=eps;auto cy=mid;cy.yaw=eps;
 const auto A=Columns((Wrench(cr,q,v,tilt).torque_body_nm-base)/eps,(Wrench(cp,q,v,tilt).torque_body_nm-base)/eps,(Wrench(cy,q,v,tilt).torque_body_nm-base)/eps);
 if(std::abs(A.Determinant())>1e-6){const auto control=A.Inverse()*(torque-Wrench(c,q,v,tilt).torque_body_nm);c.roll=Limit(control.x,1);c.pitch=Limit(control.y,1);c.yaw=Limit(control.z,1);}
 return c;
}
ControlAxes ModelBasedTiltrotorController::UpdateAttitude(const AttitudeThrottleGoal&goal,const contracts::VehicleState&s,double tilt)const{
 for(double x:{goal.roll_rad,goal.pitch_rad,goal.yaw_rate_radps,goal.collective,goal.tilt})
  if(!std::isfinite(x))throw std::invalid_argument("Nonfinite manual attitude goal");
 const auto angles=GroundTruthStateEstimator(s).RollPitchYawRad();
 const auto& p=parameters_.model_based;
 const double b=std::clamp(tilt/model_.tilt_max_rad,0.,1.);
 const double wn=p.hover_attitude_frequency_radps*(1-b)+p.wing_attitude_frequency_radps*b;
 const auto omega=s.angular_velocity_body_radps;
 const Vector3 alpha{wn*wn*Wrap(goal.roll_rad-angles.x)-2*p.damping_ratio*wn*omega.x,
  wn*wn*Wrap(goal.pitch_rad-angles.y)-2*p.damping_ratio*wn*omega.y,
  2*p.damping_ratio*p.yaw_frequency_radps*(goal.yaw_rate_radps-omega.z)};
 ControlAxes c;c.throttle=std::clamp(goal.collective,0.,1.);c.tilt=std::clamp(goal.tilt,0.,1.);
 c.allocation_blend=b;c.collective_tilt_only=true;
 return AllocateTorque(c,s,tilt,model_.inertia*alpha+omega.Cross(model_.inertia*omega));
}
}

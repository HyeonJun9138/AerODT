#include "aerodt/engine/simulation/control/simple_flight/model_based_tiltrotor_controller.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>
#include <optional>
#include <stdexcept>

#include "aerodt/engine/simulation/control/simple_flight/ground_truth_state_estimator.hpp"
#include "aerodt/engine/simulation/control/simple_flight/velocity_tracking.hpp"
namespace aerodt::engine::simulation::control::simple_flight {
using foundation::math::Vector3;using foundation::math::Matrix3;using foundation::math::Quaternion;using foundation::math::UnitRotation;using lanes::Four;using lanes::Vector4;
namespace {
double Limit(double x,double lim){return std::clamp(x,-lim,lim);}
double Wrap(double x){return std::remainder(x,2*std::numbers::pi);}
Matrix3 Columns(Vector3 a,Vector3 b,Vector3 c){return {{{a.x,b.x,c.x,a.y,b.y,c.y,a.z,b.z,c.z}}};}
}
ModelBasedTiltrotorController::ModelBasedTiltrotorController(ModelBasedTiltrotorParameters model,SimpleFlightParameters p)
 :model_(std::move(model)),parameters_(p),mixer_(model_.mixer),drag_body_(model_.drag_faces),surfaces_(model_.surfaces.begin(),model_.surfaces.end()),transition_({.stall_speed_mps=p.fixed_wing_stall_speed_mps,.speed_transition_mps=2.5,.confirmation_count=10,.transition_duration=p.transition_duration}){
 if(model_.mass_kg<=0||model_.rotors.size()!=4||model_.surfaces.size()!=model_.surface_command_index.size())throw std::invalid_argument("Invalid model-based quad tiltrotor parameters");
 for (const auto& parameters : model_.rotors) {
   const actuation::RotorActuator rotor(parameters);
   rotor_positions_.Set(sea_level_thrust_n_.size(), parameters.position_body_m);
   turning_directions_[sea_level_thrust_n_.size()] = static_cast<int>(parameters.turning_direction);
   sea_level_thrust_n_.push_back(rotor.MaxThrustN());
   sea_level_torque_nm_.push_back(rotor.MaxTorqueNm());
 }
 max_thrust_n_.resize(model_.rotors.size());
 max_torque_nm_.resize(model_.rotors.size());
 using aerodynamics::Moderate;
 ordinary_ = drag_body_.IsValid() && std::all_of(model_.surfaces.begin(), model_.surfaces.end(), aerodynamics::IsOrdinary) &&
     std::all_of(model_.surface_angle_per_unit.begin(), model_.surface_angle_per_unit.end(), [](double angle) { return Moderate(angle); }) &&
     Moderate(model_.mixer.minimum_control_output) && Moderate(model_.mixer.maximum_control_output);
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
ModelBasedTiltrotorController::Nacelle ModelBasedTiltrotorController::NacelleAt(double tilt) const {
  const UnitRotation rotation(Quaternion::FromAxisAngle({0, -1, 0}, tilt));
  const auto axis = [&](std::size_t i) { return rotation.Of(model_.rotors[i].normal_rotor); };
  return {.matrix = mixer_.Blended(std::clamp(tilt / model_.tilt_max_rad, 0., 1.)),
          .axis = Vector4::Of(axis(0), axis(1), axis(2), axis(3))};
}
void ModelBasedTiltrotorController::Meet(Flow& flow, const Quaternion& body_to_ned, const Vector3& velocity_ned) const {
  const UnitRotation rotation(body_to_ned);
  flow.attitude = body_to_ned;
  flow.velocity_ned = velocity_ned;
  flow.body_to_ned = lanes::Rotation4(rotation);
  flow.ordinary = ordinary_ && aerodynamics::Moderate(velocity_ned) && aerodynamics::Moderate(model_.environment.air_density_kgpm3) &&
      aerodynamics::Moderate(model_.environment.wind_velocity_ned_mps);
  if (!flow.ordinary) return;
  flow.surfaces.clear();
  aerodynamics::SurfaceAir air(body_to_ned, velocity_ned, model_.environment);
  for (const auto& surface : surfaces_) flow.surfaces.push_back(air.Of(surface));
  flow.drag = drag_body_.Load(velocity_ned - model_.environment.wind_velocity_ned_mps, rotation, model_.environment);
}
std::pair<contracts::Wrench, contracts::Wrench> ModelBasedTiltrotorController::CheckedLoads(const TiltrotorMixer::Outputs& u, const Flow& flow) const {
  auto surfaces = model_.surfaces;
  for (std::size_t i = 0; i < surfaces.size(); ++i)
    surfaces[i].control_angle_rad = u[model_.surface_command_index[i]] * model_.surface_angle_per_unit[i];
  const auto wing = aerodynamics::CalculateLiftDragWrench(surfaces, flow.attitude, flow.velocity_ned, model_.environment);
  return {wing, aerodynamics::CalculateDragFaceWrench(flow.velocity_ned, drag_body_, flow.attitude, model_.environment)};
}
Vector3 ModelBasedTiltrotorController::Force(const TiltrotorMixer::Outputs& u, const Nacelle& nacelle, const Flow& flow) const {
  lanes::Vectors<4> each;
  each.Put(0, flow.body_to_ned.Of(nacelle.axis * (Four::Load(max_thrust_n_.data()) * Four::Load(u.data()))));
  Vector3 rotors{}, surfaces{};
  for (std::size_t i = 0; i < 4; ++i) rotors = rotors + each[i];
  if (!flow.ordinary) {
    const auto [wing, drag] = CheckedLoads(u, flow);
    return rotors + wing.force_ned_n + drag.force_ned_n;
  }
  for (std::size_t i = 0; i < flow.surfaces.size(); ++i)
    surfaces = surfaces + flow.surfaces[i].ForceNed(u[model_.surface_command_index[i]] * model_.surface_angle_per_unit[i]);
  return rotors + surfaces + flow.drag.force_ned_n;
}
Vector3 ModelBasedTiltrotorController::Torque(const TiltrotorMixer::Outputs& u, const Nacelle& nacelle, const Flow& flow) const {
  const Four command = Four::Load(u.data());
  lanes::Vectors<4> arms, twists;
  arms.Put(0, rotor_positions_.At(0).Cross(nacelle.axis * (Four::Load(max_thrust_n_.data()) * command)));
  twists.Put(0, nacelle.axis * (Four::Load(max_torque_nm_.data()) * command * Four::Load(turning_directions_.data())));
  Vector3 rotors{};
  contracts::Wrench surfaces{};
  for (std::size_t i = 0; i < 4; ++i) rotors = rotors + arms[i] + twists[i];
  if (!flow.ordinary) {
    const auto [wing, drag] = CheckedLoads(u, flow);
    return rotors + wing.torque_body_nm + drag.torque_body_nm;
  }
  for (std::size_t i = 0; i < flow.surfaces.size(); ++i)
    flow.surfaces[i].At(u[model_.surface_command_index[i]] * model_.surface_angle_per_unit[i]).AddTo(surfaces);
  return rotors + surfaces.torque_body_nm + flow.drag.torque_body_nm;
}
ModelBasedTiltrotorOutput ModelBasedTiltrotorController::Update(const VelocityYawAngleGoalNed&goal,bool requested,const contracts::VehicleState&s,double tilt,std::chrono::nanoseconds step){
 const double dt=std::chrono::duration<double>(step).count();if(dt<=0||!goal.velocity_ned_mps.IsFinite())throw std::invalid_argument("Invalid model-based goal");
 const auto angles=GroundTruthStateEstimator(s).RollPitchYawRad();const auto v=s.linear_velocity_ned_mps;
 const Vector3 air=parameters_.model_based.transition_by_air_speed?model_.environment.wind_velocity_ned_mps:Vector3{};
 auto tr=transition_.Update(std::hypot(v.x-air.x,v.y-air.y),requested&&parameters_.fixed_wing_capable,step);
 const double b=tr.fixed_wing_blend,actual_blend=std::clamp(tilt/model_.tilt_max_rad,0.,1.);
 double assist=0;if(goal.allow_rotor_tilt_assist&&!requested&&b<.001){double forward=goal.velocity_ned_mps.x*std::cos(angles.z)+goal.velocity_ned_mps.y*std::sin(angles.z);assist=parameters_.rotor_assist_maximum_rad*std::clamp((forward-2)/8,0.,1.);}
 assist_command_rad_+=Limit(assist-assist_command_rad_,parameters_.rotor_assist_rate_radps*dt);
 const auto& tuning=parameters_.model_based;
 const Vector3 a = TrackVelocity(tuning, goal.velocity_ned_mps, v);
 const Vector3 desired_force=(a-model_.gravity_ned_mps2)*model_.mass_kg;
 // Bounded force balance; only actuator commands, never physical state, are changed.
 double roll=Limit(angles.x,.5),pitch=Limit(angles.y,.35),collective=.625;
 const double yaw=goal.yaw_angle_ned_rad;
 constexpr double eps=1e-4;
 const Nacelle nacelle=NacelleAt(tilt);
 const auto lift_at=[&](double throttle){ControlAxes c;c.throttle=throttle;c.collective_tilt_only=true;return mixer_.MixBlended(nacelle.matrix,c);};
 // Everywhere below the commands are mixed before the air is met, so that of two faults the same one is named.
 std::optional<Vector3> force_error; // at the final angles, if the balance has seen them
 for(int i=0;i<12;++i){const auto u=lift_at(collective);Meet(here_,Quaternion::FromRollPitchYaw(roll,pitch,yaw),v);const auto f=Force(u,nacelle,here_);const auto error=desired_force-f;
  force_error=error;
  if(error.Norm()<.01)break;
  Meet(rolled_,Quaternion::FromRollPitchYaw(roll+eps,pitch,yaw),v);Meet(pitched_,Quaternion::FromRollPitchYaw(roll,pitch+eps,yaw),v);
  const auto J=Columns((Force(u,nacelle,rolled_)-f)/eps,(Force(u,nacelle,pitched_)-f)/eps,(Force(lift_at(collective+eps),nacelle,here_)-f)/eps);
  if(std::abs(J.Determinant())<1e-6)break;const auto delta=J.Inverse()*error;
  roll=Limit(roll+Limit(delta.x,.12),.5);pitch=Limit(pitch+Limit(delta.y,.12),.35);collective=std::clamp(collective+Limit(delta.z,.15),.001,.999);
  force_error.reset();
 }
 ControlAxes c;c.tilt=b+(1-b)*assist_command_rad_/model_.tilt_max_rad;c.allocation_blend=actual_blend;c.collective_tilt_only=true;
 const auto q=s.orientation_body_to_ned;auto neutral=c;neutral.throttle=0;
 const auto idle=mixer_.MixBlended(nacelle.matrix,neutral);Meet(now_,q,v);const auto neutral_force=Force(idle,nacelle,now_);
 const auto rotor_direction=q.Rotate({std::sin(tilt),0,-std::cos(tilt)});
 c.throttle=std::clamp((desired_force-neutral_force).Dot(rotor_direction)/total_thrust_n_,0.,1.);
 const Vector3 omega=s.angular_velocity_body_radps;
 Vector3 reference_rate{};
 if(has_last_trim_){
  const double rd=Limit(Wrap(roll-last_trim_angles_.x)/dt,tuning.reference_rate_limit_radps);
  const double pd=Limit(Wrap(pitch-last_trim_angles_.y)/dt,tuning.reference_rate_limit_radps);
  const double yd=Limit(Wrap(yaw-last_trim_angles_.z)/dt,tuning.reference_rate_limit_radps);
  reference_rate={rd-yd*std::sin(angles.y),pd*std::cos(angles.x)+yd*std::sin(angles.x)*std::cos(angles.y),-pd*std::sin(angles.x)+yd*std::cos(angles.x)*std::cos(angles.y)};
 }
 last_trim_angles_={roll,pitch,yaw};has_last_trim_=true;
 // Only the wing part of the response changes for a manual goal. Use
 // measured conversion so a mode switch does not step the gains.
 const auto frequency = [&](double response) {
   return tuning.hover_attitude_frequency_radps * (1 - actual_blend) +
          tuning.wing_attitude_frequency_radps * response * actual_blend;
 };
 const auto& pilot = parameters_.manual_control;
 const double roll_wn = frequency(goal.manual_wing == ManualWingControl::turn ? pilot.wing_roll_response : 1.);
 const double pitch_wn = frequency(goal.manual_wing != ManualWingControl::none ? pilot.wing_pitch_response : 1.);
 const Vector3 alpha{
     roll_wn*roll_wn*Wrap(roll-angles.x)+2*tuning.damping_ratio*roll_wn*(reference_rate.x-omega.x),
     pitch_wn*pitch_wn*Wrap(pitch-angles.y)+2*tuning.damping_ratio*pitch_wn*(reference_rate.y-omega.y),
     tuning.yaw_frequency_radps*tuning.yaw_frequency_radps*Wrap(yaw-angles.z)+2*tuning.damping_ratio*tuning.yaw_frequency_radps*(reference_rate.z-omega.z)};
 const Vector3 torque=model_.inertia*alpha+omega.Cross(model_.inertia*omega);
 c=AllocateTorque(c,nacelle,now_,torque);
 if(!force_error){const auto u=lift_at(collective);Meet(here_,Quaternion::FromRollPitchYaw(roll,pitch,yaw),v);force_error=desired_force-Force(u,nacelle,here_);}
 return {.controls=c,.transition=tr,.trim_angles_rad={roll,pitch,yaw},.trim_force_error_n=*force_error};
}
ControlAxes ModelBasedTiltrotorController::AllocateTorque(ControlAxes c,const Nacelle& nacelle,const Flow& flow,const Vector3&torque)const{
 constexpr double eps=1e-4;
 // Nm per mixer input at measured nacelle angle and dynamic pressure.
 const auto torque_of=[&](const ControlAxes&axes){return Torque(mixer_.MixBlended(nacelle.matrix,axes),nacelle,flow);};
 auto mid=c;mid.throttle=.5;const auto base=torque_of(mid);
 auto cr=mid;cr.roll=eps;auto cp=mid;cp.pitch=eps;auto cy=mid;cy.yaw=eps;
 const auto A=Columns((torque_of(cr)-base)/eps,(torque_of(cp)-base)/eps,(torque_of(cy)-base)/eps);
 if(std::abs(A.Determinant())>1e-6){const auto control=A.Inverse()*(torque-torque_of(c));c.roll=Limit(control.x,1);c.pitch=Limit(control.y,1);c.yaw=Limit(control.z,1);}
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
 const Nacelle nacelle=NacelleAt(tilt);
 Flow flow;Meet(flow,s.orientation_body_to_ned,s.linear_velocity_ned_mps);
 return AllocateTorque(c,nacelle,flow,model_.inertia*alpha+omega.Cross(model_.inertia*omega));
}
}

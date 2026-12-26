#include "../../../models/packages/vehicles/air/tiltrotor_uam/representative1600_v77/representative_config_v77.hpp"
#include "aerodt/engine/simulation/control/simple_flight/model_based_tiltrotor_controller.hpp"
#include <algorithm>
#include <cmath>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
using namespace aerodt::engine::runtime;
using namespace aerodt::engine::simulation::control::simple_flight;
using aerodt::foundation::math::Quaternion;
void Require(bool v,const char* s){if(!v)throw std::runtime_error(s);}
ModelBasedTiltrotorParameters Model(const UamRuntimeConfig&c){
 ModelBasedTiltrotorParameters m;m.mass_kg=c.fast_physics.mass_kg;m.inertia=c.fast_physics.inertia_body_kg_m2;m.gravity_ned_mps2=c.fast_physics.gravity_ned_mps2;m.environment=c.fast_physics.aerodynamic_environment;m.drag_faces=c.fast_physics.drag_faces;m.surfaces=c.fast_physics.lifting_surfaces;m.mixer=c.mixer;
 for(std::size_t i=0;i<4;++i)for(const auto&r:c.rotors)if(r.id==c.actuator_order[i])m.rotors.push_back(r.parameters);
 for(const auto&s:c.lifting_surfaces){m.surface_angle_per_unit.push_back(s.control_parameters.rotation_rate_rad_per_unit);m.surface_command_index.push_back(std::find(c.actuator_order.begin(),c.actuator_order.end(),s.control_actuator_id)-c.actuator_order.begin());}return m;
}
int main(int argc,char**argv){try{
 auto cfg=LoadAeroDTAirTaxiRuntimeConfig();Require(!cfg.model_based_tiltrotor_control,"legacy default preserved");ApplyRepresentativeConfig(cfg);
 aerodt::engine::contracts::VehicleState s;s.position_ned_m={0,0,-150};s.linear_velocity_ned_mps={55,0,0};
 VelocityYawAngleGoalNed g{.velocity_ned_mps={55,0,0},.yaw_angle_ned_rad=0};
 if(argc>1){TiltrotorCascadeController legacy(cfg.simple_flight);auto out=legacy.Update(g,true,s,std::chrono::milliseconds(4));Require(out.fixed_wing.desired_pitch_rad>.05,"RED: legacy has no weight-dependent fixed-wing trim");return 0;}
 ModelBasedTiltrotorController c(Model(cfg),cfg.simple_flight);auto out=c.Update(g,true,s,1.57,std::chrono::milliseconds(4));
 Require(out.trim_angles_rad.y>.05&&out.trim_angles_rad.y<.08,"full wing positive weight trim");Require(out.trim_force_error_n.Norm()<.1,"full wing force balance residual");
 c.Reset();s.linear_velocity_ned_mps={};g.velocity_ned_mps={};out=c.Update(g,false,s,0,std::chrono::milliseconds(4));Require(std::abs(out.controls.throttle-.625)<1e-9,"1600kg hover feedforward");Require(out.trim_force_error_n.Norm()<.1,"hover force balance residual");
 auto m=Model(cfg);m.mass_kg=400;ModelBasedTiltrotorController lighter(m,cfg.simple_flight);out=lighter.Update(g,false,s,0,std::chrono::milliseconds(4));Require(std::abs(out.controls.throttle-.15625)<1e-9,"controller derives thrust from mass, not hardcoded1600");
 s.orientation_body_to_ned=Quaternion::FromRollPitchYaw(0,0,1.5707963267948966);g.velocity_ned_mps={0,5,0};g.yaw_angle_ned_rad=1.5707963267948966;c.Reset();out=c.Update(g,false,s,0,std::chrono::milliseconds(4));Require(out.trim_angles_rad.y<-.1&&std::abs(out.trim_angles_rad.x)<1e-5,"NED rotated goal maps to forward pitch");
 g.velocity_ned_mps={1000,-1000,-1000};out=c.Update(g,false,s,.8,std::chrono::milliseconds(4));auto commands=TiltrotorMixer(cfg.mixer).Mix(out.controls);for(std::size_t i=0;i<commands.size();++i)Require(std::isfinite(commands[i])&&commands[i]<=1&&commands[i]>=(i<4?0:-1),"real mixer saturation bounded");
 // A balance that is lost leaves neither a collective nor an attitude. The collective is named: the mixer checks it before the air is met.
 auto gains=cfg.simple_flight;gains.model_based.horizontal_velocity_gain_per_s=std::numeric_limits<double>::infinity();s={};std::string said;
 try{ModelBasedTiltrotorController lost(Model(cfg),gains);(void)lost.Update({},false,s,0,std::chrono::milliseconds(4));}catch(const std::invalid_argument&e){said=e.what();}
 Require(said=="SimpleFlight mixer controls must be finite.","the first of two faults is named");
 // Every command sets its own deflection, whatever the package left in a surface. A moment that is not finite is refused
 // although a force balance does not read it.
 s.linear_velocity_ned_mps={30,0,0};auto odd=Model(cfg);
 const auto update=[&]{ModelBasedTiltrotorController flying(odd,cfg.simple_flight);return flying.Update({.velocity_ned_mps={30,0,0}},true,s,0,std::chrono::milliseconds(4));};
 const auto usual=update();odd.surfaces.back().control_angle_rad=std::numeric_limits<double>::infinity();
 const auto same=update();Require(usual.controls.throttle==same.controls.throttle&&usual.controls.pitch==same.controls.pitch&&(usual.trim_force_error_n-same.trim_force_error_n).Norm()==0,"a deflection of the package is not read");
 odd=Model(cfg);odd.surfaces.back().parameters.moment_slope_per_rad=std::numeric_limits<double>::max();said.clear();
 try{(void)update();}catch(const std::runtime_error&e){said=e.what();}
 Require(said=="Aerodynamic model produced a non-finite wrench.","a moment nobody reads is checked as well");
 std::cout<<"PASS model-based trim, mass scaling, NED frame, mixer bounds, legacy opt-in\n";return 0;
 }catch(const std::exception&e){std::cerr<<e.what()<<'\n';return 1;}}

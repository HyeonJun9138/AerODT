#include "surface_telemetry.hpp"
#include "actuator_telemetry.hpp"
#include "selected_vehicle_config.hpp"
#include "aerodt/engine/simulation/control/simple_flight/manual_vertical_controller.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>
#include "aerodt/engine/runtime/uam_vehicle_runtime.hpp"
#include "aerodt/engine/simulation/environment/flat_ground_contact_model.hpp"
#ifdef _WIN32
#define API extern "C" __declspec(dllexport)
#else
#define API extern "C" __attribute__((visibility("default")))
#endif
using namespace aerodt::engine;
namespace {
using simulation::control::simple_flight::ManualWingControl;
constexpr double pi=3.141592653589793,dt=.004;
thread_local std::string failure;
struct Manual {
 struct Deck { double down; std::vector<std::pair<double,double>> points;
  bool contains(double n,double e) const {bool inside=false;for(size_t i=0,j=points.size()-1;i<points.size();j=i++){
   const auto [x,y]=points[i];const auto [a,b]=points[j];
   if((y>e)!=(b>e)&&n<(a-x)*(e-y)/(b-y)+x)inside=!inside;}return inside;}
 };
 std::vector<Deck> decks;double terrain_down{};
 std::unique_ptr<runtime::UamVehicleRuntime> vehicle;
 using Wind = std::array<double, 3>;
 std::optional<Wind> last_wind, next_wind;
 SurfaceTelemetry surfaces;
 ActuatorTelemetry actuators;
 static constexpr double goal_lead=5;       // m/s, a little more than the goal is ahead while the aircraft brakes as asked (4.3)
 static constexpr double hand_back_speed=7; // m/s, with which some travel is still asked for; in 12 m/s of wind the stick can fly it
 bool wing_assist{},allocates{},turning{};
 double wing_heading{},wing_speed{},nose_heading{},rollout_s{};
 double minimum_tilt_deg{};
 std::optional<double> lift_restart_s;
 simulation::control::simple_flight::ManualVerticalController vertical_controller;
 // Manual cruise convenience: capture altitude only with a centred pitch
 // stick. The controller commands elevator/attitude, never edits motion.
 double hold_down{}, cruise_trim{};bool altitude_hold{};
 bool guided{};double guidance_heading{},guidance_down{},guidance_speed{},speed_integral{};
 double operating_speed{}, commanded_speed{};
 // The lever of a hand is the thrust itself: 0 is no motor, 1 all they give. No height is held for it and no climb limited.
 bool direct_power{};
 double cruise_pitch(double raw_pitch,double down,double down_speed,double speed,bool wing){
  const bool eligible=wing&&actual_tilt>85&&speed>25;
  // Cubic outer-stick authority: retain centre sensitivity, reach 20 degrees
  // in multirotor flight, and fade the addition with actual rotor tilt.
  if(!eligible){altitude_hold=false;cruise_trim*=std::exp(-dt);return stick_pitch*.10+(!wing ? .25*std::pow(stick_pitch,3)*(1-actual_tilt/90.) : 0.)+cruise_trim;}
  const bool neutral=guided||(std::abs(raw_pitch)<.025&&std::abs(stick_pitch)<.035);
  if(!neutral){altitude_hold=false;return std::clamp(cruise_trim+stick_pitch*.10,-.14,.14);}
  if(!altitude_hold){hold_down=down;altitude_hold=true;}
  if(guided)hold_down=guidance_down;
  const double desired_down_speed=std::clamp((hold_down-down)*.35,-2.,2.);
  const double error=down_speed-desired_down_speed;
  const double candidate=cruise_trim+error*.004*dt;
  const double pitch_goal=candidate+error*.018;
  // Conditional integration avoids accumulating trim beyond pitch authority.
  if((pitch_goal<.12||error<0)&&(pitch_goal>-.12||error>0))
   cruise_trim=std::clamp(candidate,-.09,.09);
  return std::clamp(cruise_trim+error*.018,-.12,.12);
 }
 double origin{},tilt{},actual_tilt{},rotor{},collective{},stick_roll{},stick_pitch{},stick_yaw{},hover_collective{};bool failed{};
 Manual(double yaw, std::optional<simulation::aerodynamics::FlightWeather> weather = {}) {
  auto c=runtime::LoadAeroDTAirTaxiRuntimeConfig();
  c.flight_weather = weather;
  ApplySelectedVehicleConfig(c);
  const auto& pilot = c.simple_flight.manual_control;
  for (double gain : {pilot.wing_roll_response, pilot.wing_pitch_response,
                      c.simple_flight.model_based.horizontal_velocity_gain_per_s})
   if (!std::isfinite(gain) || gain <= 0.) throw std::invalid_argument("Invalid manual wing response");
  if (const auto& lift = pilot.lift_pair; lift &&
      (!(lift->forward_ramp_start_deg >= 0. && lift->forward_ramp_start_deg < 90.) ||
       !(lift->reverse_throttle_start_s >= 0.) || !std::isfinite(lift->reverse_throttle_start_s) ||
       !(lift->reverse_throttle_ramp_s > 0.) || !std::isfinite(lift->reverse_throttle_ramp_s)))
   throw std::invalid_argument("Invalid lift pair schedule");
  c.sensors.sampled=false;c.front_tilt_control.report_wing_lift=false;c.report_rotor_vectors=false; // no output of this library holds them
  operating_speed=c.simple_flight.manual_control.cruise_reference_speed_mps;
  c.simple_flight.model_based.transition_by_air_speed=true; // a hand leaves for the wing when the air carries it
  c.step=std::chrono::milliseconds(4);c.initial_position_ned_m.z=-c.body_ground_clearance_m;c.initial_orientation_body_to_ned={.w=std::cos(yaw*pi/360),.x=0,.y=0,.z=std::sin(yaw*pi/360)};
  // Read the compiled model, not a second copy of aircraft thrust or mass.
  double vertical_thrust=0;
  for(const auto&r:c.rotors)vertical_thrust+=simulation::actuation::RotorActuator(r.parameters).MaxThrustN()*std::max(0.,-r.parameters.normal_rotor.z);
  if (weather) vertical_thrust *= weather->AtHeight(0).air_density_kgpm3 / 1.225;
  if(vertical_thrust>0)hover_collective=c.fast_physics.mass_kg*c.fast_physics.gravity_ned_mps2.Norm()/vertical_thrust;
  vehicle=std::make_unique<runtime::UamVehicleRuntime>(std::move(c));origin=vehicle->State().position_ned_m.z;}
 // A turn on the wing requests lateral acceleration. Integrating the pedal
 // rate into an absolute heading accumulated turns the aircraft could not
 // fly, eventually asking the transition controller to brake and tilt back.
 // TrackVelocity sees gain * (wanted - current) in the direction across
 // the track. Give it just that much lead, relative to the track flown now.
 double manual_cross_speed(double yaw, double north, double east, double roll) {
  const auto& cfg = vehicle->Config();
  const auto& tuning = cfg.simple_flight.model_based;
  const double speed = std::hypot(north, east);
  const double bank = std::tan(stick_roll * .12) * cfg.fast_physics.gravity_ned_mps2.Norm();
  const double limit = cfg.turn_lateral_acceleration_mps2 > 0 ? cfg.turn_lateral_acceleration_mps2 :
      tuning.horizontal_acceleration_limit_mps2;
  const double lateral = std::clamp(bank + stick_yaw * limit, -limit, limit);
  const bool active = std::abs(lateral) > .01 * limit;
  if (!active && !turning) return 0.;
  // A pilot can take over in the middle of an automatic turn. Capture
  // the course on rollout, otherwise the hold banks back towards the
  // course flown at the instant the pilot took over.
  if (!turning) nose_heading = yaw;
  // A steady wind can require nonzero bank even on a straight track.
  // Do not keep recapturing the drift while waiting for perfect wings level.
  rollout_s = active ? 0. : rollout_s + dt;
  turning = active || (speed >= 15. && rollout_s < 2. && std::abs(roll) > .01);
  // At very low speed a track is undefined. Steer the nose until forward
  // motion establishes a course, including on the way back to the hover.
  const double share = std::clamp((speed - 6.) / 9., 0., 1.);
  const double course = std::atan2(east, north);
  if (share == 1.) {
   wing_heading = course;
   nose_heading = yaw;
  } else {
   const double rate = stick_yaw * .21 + bank / 15.;
   const double error = std::remainder(nose_heading - yaw, 2*pi);
   nose_heading = std::remainder(yaw + std::clamp(error + rate * dt, -.15, .15), 2*pi);
   wing_heading = nose_heading + share * std::remainder(course - nose_heading, 2*pi);
  }
  // Add a perpendicular component. Rotating the entire speed vector
  // would also command braking in every turn.
  return active ? share * lateral / tuning.horizontal_velocity_gain_per_s : 0.;
 }
 // The measured slower hinge governs conversion. Only a fully stopped
 // lift pair has to wait for its restart on the way back to the hover.
 double lift_available(bool requested) {
  const auto& schedule = vehicle->Config().simple_flight.manual_control.lift_pair;
  if (!schedule) return 1.;
  if (requested) {
   if (minimum_tilt_deg >= 90. - 1e-6) {
    lift_restart_s = 0.;
    return 0.;
   }
   lift_restart_s.reset();
   return std::clamp((90. - minimum_tilt_deg) / (90. - schedule->forward_ramp_start_deg), 0., 1.);
  }
  if (!lift_restart_s) return 1.;
  const double fraction = (*lift_restart_s - schedule->reverse_throttle_start_s) / schedule->reverse_throttle_ramp_s;
  if (fraction >= 1.) lift_restart_s.reset();
  else *lift_restart_s += dt;
  return std::clamp(fraction, 0., 1.);
 }
 void advance(const double* input,int steps){
  if(failed)throw std::runtime_error("reset required");
  for(int n=0;n<steps;n++){
   // One input packet can cover up to 25 physics ticks. Carry its wind
   // continuously to the last tick without changing the control sample rate.
   if(next_wind){
    auto wind=*next_wind;
    if(last_wind&&n+1<steps){
     const double part=double(n+1)/steps;
     for(size_t i=0;i<wind.size();++i)wind[i]=(*last_wind)[i]+(wind[i]-(*last_wind)[i])*part;
    }
    vehicle->OverrideWind({wind[0],wind[1],wind[2]});
    if(n+1==steps){last_wind=wind;next_wind.reset();}
   }
   const auto&s=vehicle->State();const auto&q=s.orientation_body_to_ned;
   const double roll=std::atan2(2*(q.w*q.x+q.y*q.z),1-2*(q.x*q.x+q.y*q.y));
   const double pitch=std::asin(std::clamp(2*(q.w*q.y-q.z*q.x),-1.,1.));
   const auto&v=s.linear_velocity_ned_mps;const auto&w=s.angular_velocity_body_radps;
   // Attitude-assisted manual input, not a second physics model.
   const bool requested=input[3]>0.5&&!vehicle->IsGrounded()&&origin-s.position_ned_m.z>15;
   const double target=requested?(std::hypot(v.x,v.y)>15?1.:.6):0.;
   tilt+=std::clamp(target-tilt,-dt/5,dt/12);
   simulation::control::simple_flight::ControlAxes controls;
   // Input shaping is controller state, not duplicated vehicle state.
   double thrust=input[0];
   if(guided){
    const double error=guidance_speed-std::hypot(v.x,v.y);
    const double candidate=speed_integral+error*.004*dt;
    const double unconstrained=std::pow(guidance_speed/80.,2)+error*.018+candidate;
    if((unconstrained<1||error<0)&&(unconstrained>0||error>0))speed_integral=std::clamp(candidate,-.5,.5);
    thrust=std::clamp(std::pow(guidance_speed/80.,2)+error*.018+speed_integral,0.,1.);
   }
   const auto& cfg=vehicle->Config();
   const auto& manual=cfg.simple_flight.manual_control;
   const auto& vertical=cfg.simple_flight.manual_vertical;
   const bool direct=direct_power&&!guided;
   constexpr double deck_limit=.102;  // Neutral plus the lever's noise band.
   const bool deck_power=!direct&&(vehicle->IsGrounded()||s.time.elapsed.count()==0)&&input[0]<=deck_limit;
   const bool spool=deck_power&&input[0]>0&&manual.physical_attitude&&!guided&&vertical.velocity_p>0;
   if(manual.physical_attitude&&!guided&&!direct){
    // Keep the lever's fine vertical-speed band. Coarse power scales around
    // this aircraft's hover collective, not the former 10 kg thrust budget.
    thrust=input[0]<=.1 ? hover_collective*input[0]/.1 :
      hover_collective+(1-hover_collective)*(input[0]-.1)/.9;
    // Run up the actual shafts as the lever moves. At the upper edge keep
    // a little weight on the gear before the vertical controller takes over.
    if(deck_power)thrust=spool ? .98*std::min(hover_collective,1.)*(input[0]/deck_limit) : input[0];
   }
   auto smooth=[](double t){t=std::clamp(t,0.,1.);return t*t*(3-2*t);};
   // Lever policy: 10% neutral (+/-0.2% noise band); 7..13% fine speed.
   // Outside that band fade back to direct collective, preserving cutoff and
   // high power. On the ground neutral/below stays idle, never auto-launches.
   const double authority=guided||direct||vertical.velocity_p<=0||deck_power ? 0. :
       smooth((input[0]-.04)/.03)*(1-smooth((input[0]-.13)/.07))*
       (1-smooth(actual_tilt/30.));
   if(authority>0){
    const double offset=input[0]-.10;
    const bool neutral=std::abs(offset)<=.002+1e-12;
    const double demand=std::clamp((std::abs(offset)-.002)/.028,0.,1.);
    const double desired_down=neutral?0.:(offset>0?-vertical.climb_speed:vertical.descent_speed)*demand;
    const double assisted=vertical_controller.Update(desired_down,neutral,
        s.position_ned_m.z,v.z,std::cos(roll)*std::cos(pitch)*std::cos(actual_tilt*pi/180),
        hover_collective,cfg.fast_physics.gravity_ned_mps2.Norm(),dt,vertical);
    thrust=thrust*(1-authority)+assisted*authority;
   }else vertical_controller.Reset();
   // The motors have their own lag. A lever that is the thrust gets no other one.
   if(direct)collective=thrust;
   else collective+=std::clamp(thrust-collective,-dt*manual.collective_slew_per_s,dt*manual.collective_slew_per_s);
   // A key is all or nothing: the stick follows it softly, but not so slowly that the aircraft seems to drag. With .45 s it was
   // level two seconds after a key had been let go, for the brake below waits until the stick is back (2026-12-30).
   const double alpha=1-std::exp(-dt/.18);
   stick_roll+=(input[1]-stick_roll)*alpha;stick_pitch+=(input[2]-stick_pitch)*alpha;
   // On the deck the pedal drives GroundAssist directly. Keep it out of the
   // rotor mixer and its filter until liftoff so yaw cannot consume lift.
   if(direct&&(vehicle->IsGrounded()||s.time.elapsed.count()==0))stick_yaw=0.;
   else stick_yaw+=(input[4]-stick_yaw)*alpha;
   controls.throttle=collective;controls.roll=std::clamp((stick_roll*.12-roll)*.7-w.x*.2,-.25,.25);
   const double pitch_goal=cruise_pitch(input[2],s.position_ned_m.z,v.z,std::hypot(v.x,v.y),requested);
   controls.pitch=std::clamp((pitch_goal-pitch)*.7-w.y*.2,-.35,.35);
   controls.yaw=std::clamp((stick_yaw*.21-w.z)*.2,-.12,.12);controls.tilt=tilt;controls.allocation_blend=std::max(0.,(tilt-.6)/.4);
   if(guided){
    const double yaw=std::atan2(2*(q.w*q.z+q.x*q.y),1-2*(q.y*q.y+q.z*q.z));
    const double desired_rate=std::clamp(std::remainder(guidance_heading-yaw,2*pi)*.7,-.21,.21);
    controls.yaw=std::clamp((desired_rate-w.z)*.2,-.12,.12);
   }
   double plane=terrain_down;
   const double feet=s.position_ned_m.z-origin;
   for(const auto& deck:decks){
    // Top-surface contact only: do not teleport an aircraft flying underneath.
    if(deck.contains(s.position_ned_m.x,s.position_ned_m.y)&&
       feet<=deck.down+std::max(.2,std::max(0.,v.z)*dt+.02))plane=std::min(plane,deck.down);
   }
   simulation::environment::FlatGroundContactModel ground({.ground_plane_down_m=plane,.body_ground_clearance_m=vehicle->Config().body_ground_clearance_m});
   const bool taxi=authority==0&&std::abs(feet-plane)<.15&&v.z>=-.2&&
       (collective<=.10||((spool||direct)&&collective<hover_collective));
   if(taxi){tilt=0;stick_roll=0;stick_pitch=0;}
   // Ground movement is an explicit slow training assist, never a free-flight teleport.
   auto tick=[&]()->runtime::UamTickResult {
    if(taxi)return vehicle->AdvanceGroundAssist(-input[2]*3.0,input[1]*3.0,input[4]*.21,origin+plane,collective);
    if(!manual.physical_attitude)return vehicle->Advance(controls,ground.Observe(s));
    const double yaw=std::atan2(2*(q.w*q.z+q.x*q.y),1-2*(q.y*q.y+q.z*q.z));
    if(requested&&!wing_assist){wing_assist=true;turning=false;hold_down=s.position_ned_m.z;wing_heading=yaw;wing_speed=std::hypot(v.x,v.y);}
    if(input[0]==0&&!guided)wing_assist=false; // Zero remains explicit motor cutoff.
    if(wing_assist){
     // Reuse H2's force-balanced transition/cruise controller. The pilot
     // commands speed, climb and turn; only the runtime moves the aircraft.
     const double speed_target=requested?(guided?guidance_speed:operating_speed*std::sqrt(input[0])):0.;
     commanded_speed=speed_target;
     wing_speed+=std::clamp(speed_target-wing_speed,-1.5*dt,1.5*dt);
     // Called back, the goal waits for the aircraft. Such a controller turns the nose to the heading of the hover as soon as no travel
     // is asked for: with 10 m/s of way left and wind from the side an AMVLab could not hold that heading, refused every attitude
     // that would brake and flew on. In 31 of 264 ways back it had not stopped after two minutes.
     if(!requested&&allocates)wing_speed=std::max(wing_speed,std::hypot(v.x,v.y)-goal_lead);
     if(guided){wing_heading=guidance_heading;hold_down=guidance_down;turning=true;nose_heading=yaw;rollout_s=0.;}
     const double across = guided ? 0. : manual_cross_speed(yaw, v.x, v.y, roll);
     const double north = std::cos(wing_heading), east = std::sin(wing_heading);
     double down_speed=std::clamp((hold_down-s.position_ned_m.z)*.35,-2.,2.);
     if(!guided&&std::abs(stick_pitch)>.035){down_speed=-stick_pitch*4;hold_down=s.position_ned_m.z;}
     simulation::control::simple_flight::VelocityYawAngleGoalNed goal{
      .velocity_ned_mps={wing_speed*north - across*east, wing_speed*east + across*north, down_speed},
      .yaw_angle_ned_rad=wing_heading,
      .manual_wing=!requested || guided ? ManualWingControl::none :
          (turning ? ManualWingControl::turn : ManualWingControl::hold_course),
      .fixed_lift_limit=lift_available(requested)};
     auto result=vehicle->AdvanceVelocityGoal(goal,requested,ground.Observe(s));
     collective=result.controller_output.throttle;tilt=result.controller_output.tilt;
     allocates=bool(result.allocation);
     // With its rotors upright and its speed all but gone the stick has the aircraft again. Of a controller that allocates a wrench
     // no standstill is awaited: against 10 m/s of wind the last 3.6 m/s took minutes for the same reason. The stick just brakes.
     const bool slow=allocates?std::hypot(v.x,v.y)<hand_back_speed:std::hypot(v.x,v.y)<.05&&wing_speed<.1;
     if(!requested&&actual_tilt<1&&slow){
      wing_assist=false;altitude_hold=false;
      // A controller that allocates a wrench reports no throttle. The lever goes on from the thrust it hovers with, not from none:
      // from none the aircraft fell until the lever had caught up (Joby S4 32 m, AMVLab 24 m, KP-2A 4 m).
      if(result.allocation)collective=hover_collective;
     }
     return result;
    }
    // Neutral attitude assistance brakes residual drift through real bank/pitch.
    // Keep direct stick authority; this is not a position lock or state edit.
    const auto body_velocity=q.Conjugate().Rotate(v);
    const double gravity=cfg.fast_physics.gravity_ned_mps2.Norm();
    auto brake=[&](double speed){return std::clamp(std::atan2(manual.neutral_brake_gain_per_s*speed,gravity),
        -manual.maximum_brake_angle_rad,manual.maximum_brake_angle_rad);};
    const double roll_brake=std::abs(input[1])<.025&&std::abs(stick_roll)<.035?brake(body_velocity.y):0.;
    const double pitch_brake=std::abs(input[2])<.025&&std::abs(stick_pitch)<.035?brake(body_velocity.x):0.;
    simulation::control::simple_flight::AttitudeThrottleGoal goal{
     .roll_rad=stick_roll*.12-roll_brake,.pitch_rad=pitch_goal+pitch_brake,.yaw_rate_radps=stick_yaw*.21,
     .collective=collective,.tilt=tilt};
    return vehicle->AdvanceAttitudeGoal(goal,ground.Observe(s));
   }();rotor=0;
   surfaces.Capture(tick);
   actuators.Capture(tick,vehicle->Config(),operating_speed,commanded_speed);
   for(const auto&r:tick.rotors)rotor+=r.value.rotating_speed_radps;
   if(!tick.rotors.empty())rotor/=tick.rotors.size();
   actual_tilt=MeanTiltMagnitudeRad(tick)*180/pi;
   if (manual.lift_pair) {
    minimum_tilt_deg=actual_tilt;
    for (const auto& hinge : tick.tilts)
     minimum_tilt_deg=std::min(minimum_tilt_deg, std::abs(hinge.value.angle_rad)*180/pi);
   }
   const auto&next=vehicle->State();if(!next.position_ned_m.IsFinite()||!next.linear_velocity_ned_mps.IsFinite()||next.linear_velocity_ned_mps.Norm()>150){failed=true;throw std::runtime_error("manual flight outside simulation envelope");}
  }
 }
 void snapshot(double*out){const auto&s=vehicle->State();const auto&p=s.position_ned_m;const auto&v=s.linear_velocity_ned_mps;const auto&q=s.orientation_body_to_ned;
 const double values[]={std::chrono::duration<double>(s.time.elapsed).count(),p.x,p.y,p.z-origin,v.x,v.y,v.z,std::atan2(2*(q.w*q.z+q.x*q.y),1-2*(q.y*q.y+q.z*q.z))*180/pi,std::asin(std::clamp(2*(q.w*q.y-q.z*q.x),-1.,1.))*180/pi,std::atan2(2*(q.w*q.x+q.y*q.z),1-2*(q.x*q.x+q.y*q.y))*180/pi,actual_tilt,rotor,vehicle->IsGrounded()?1.:0.};std::copy(std::begin(values),std::end(values),out);}
};
}
API const char* aerodt_manual_error(){return failure.c_str();}
API void* aerodt_manual_create_weather_v1(double yaw, const double* weather, int count) {
  try {
    failure.clear();
    if (!std::isfinite(yaw)) throw std::invalid_argument("yaw");
    return new Manual(yaw, ReadFlightWeatherV1(weather, count));
  } catch (const std::exception& e) { failure = e.what(); return nullptr; }
  catch (...) { failure = "unknown native error"; return nullptr; }
}
API void* aerodt_manual_create(double yaw){try{if(!std::isfinite(yaw))throw std::invalid_argument("yaw");return new Manual(yaw);}catch(const std::exception&e){failure=e.what();return nullptr;}}
API int aerodt_manual_step_v2(void*h,const double*in,int steps,double*out){try{if(!h||!in||!out||steps<0||steps>25)throw std::invalid_argument("invalid step");for(int i=0;i<5;i++)if(!std::isfinite(in[i]))throw std::invalid_argument("nonfinite input");if(in[0]<0||in[0]>1||std::abs(in[1])>1||std::abs(in[2])>1||(in[3]!=0&&in[3]!=1)||std::abs(in[4])>1)throw std::invalid_argument("input range");auto&m=*static_cast<Manual*>(h);m.advance(in,steps);m.snapshot(out);return 1;}catch(const std::exception&e){failure=e.what();return 0;}}
API int aerodt_manual_override_wind_v1(void* handle, double north, double east, double down) {
  try {
    if (!handle || !std::isfinite(north) || !std::isfinite(east) || !std::isfinite(down))
      throw std::invalid_argument("invalid manual wind");
    static_cast<Manual*>(handle)->next_wind = Manual::Wind{north, east, down};
    return 1;
  } catch (const std::exception& e) {
    failure = e.what();
    return 0;
  }
}
API int aerodt_manual_set_wind_v1(void* handle, double north, double east, double down) {
  try {
    if (!handle || !std::isfinite(north) || !std::isfinite(east) || !std::isfinite(down))
      throw std::invalid_argument("invalid manual wind");
    auto& manual = *static_cast<Manual*>(handle);
    manual.vehicle->SetWind({north, east, down});
    manual.last_wind = Manual::Wind{north, east, down};
    manual.next_wind.reset();
    return 1;
  } catch (const std::exception& e) {
    failure = e.what();
    return 0;
  }
}
API int aerodt_manual_surface(void*h,double down){try{
 if(!h||!std::isfinite(down)||std::abs(down)>20000)throw std::invalid_argument("surface");
 static_cast<Manual*>(h)->terrain_down=down;return 1;
 }catch(const std::exception&e){failure=e.what();return 0;}}
API int aerodt_manual_deck(void*h,const double*xy,int count,double down){try{
 if(!h||!xy||count<3||count>256||!std::isfinite(down)||std::abs(down)>20000)throw std::invalid_argument("deck");
 auto&m=*static_cast<Manual*>(h);if(m.decks.size()>=128)throw std::invalid_argument("deck limit");
 Manual::Deck d{down,{}};for(int i=0;i<count;i++){
  if(!std::isfinite(xy[2*i])||!std::isfinite(xy[2*i+1])||std::abs(xy[2*i])>1e6||std::abs(xy[2*i+1])>1e6)throw std::invalid_argument("deck position");
  d.points.emplace_back(xy[2*i],xy[2*i+1]);}m.decks.push_back(std::move(d));return 1;
 }catch(const std::exception&e){failure=e.what();return 0;}}
API int aerodt_manual_control_surfaces(void*h,double*out,int count){if(!h||!out||count<4)return 0;const auto&s=static_cast<Manual*>(h)->surfaces;if(!s.valid)return 0;std::copy(s.degrees.begin(),s.degrees.end(),out);return 1;}
API void aerodt_manual_destroy(void*h){delete static_cast<Manual*>(h);}

// Additive intent API: retain the same runtime and physical state on AP changes.
API int aerodt_manual_guidance(void*h,int enabled,double heading_deg,double down,double speed){try{
 if(!h||(enabled!=0&&enabled!=1)||!std::isfinite(heading_deg)||!std::isfinite(down)||std::abs(down)>20000||!std::isfinite(speed)||(enabled&&speed<=0))
  throw std::invalid_argument("invalid manual guidance");
 auto&m=*static_cast<Manual*>(h);if(m.guided!=(enabled!=0)){m.altitude_hold=false;m.speed_integral=0;}
 m.guided=enabled!=0;m.guidance_heading=heading_deg*pi/180;m.guidance_down=m.origin+down;m.guidance_speed=speed;return 1;
 }catch(const std::exception&e){failure=e.what();return 0;}}

// Whether the lever is the thrust (a stick, the lever of the cabin) or asks for a height and a climb (keys, touch, a hold).
API int aerodt_manual_direct_power(void*h,int enabled){try{
 if(!h||(enabled!=0&&enabled!=1))throw std::invalid_argument("invalid direct power");
 static_cast<Manual*>(h)->direct_power=enabled!=0;return 1;
 }catch(const std::exception&e){failure=e.what();return 0;}}

API double aerodt_manual_collective(void*h){return h?static_cast<Manual*>(h)->collective:0;}

API int aerodt_manual_operating_speed(void*h,double speed){try{
 if(!h||!std::isfinite(speed)||speed<=0)throw std::invalid_argument("invalid operating speed");
 static_cast<Manual*>(h)->operating_speed=speed;return 1;
 }catch(const std::exception&e){failure=e.what();return 0;}}

API const char* aerodt_manual_actuator_observation_v1(void*h){return h?static_cast<Manual*>(h)->actuators.json.c_str():nullptr;}

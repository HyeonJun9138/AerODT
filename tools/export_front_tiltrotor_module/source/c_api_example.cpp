// Buildable external consumer of the supplied ABI header and import libraries.
#include "../include/kp2a_c_api.h"
#include <cmath>
#include <iostream>
#include <string_view>
int main() {
  const double points[] = {0,0,-30,2,0,2, 200,0,-30,8,0,8, 200,0,0,2,0,2};
  void* flight=aerodt_pilot_create(points,3,0,0);
  if(!flight) { std::cerr<<aerodt_pilot_error();return 1; }
  double state[17]{};
  const int step=aerodt_pilot_step(flight,.1,nullptr,state);
  const char* observation=aerodt_pilot_actuator_observation_v1(flight);
  const bool ok=step==0 && aerodt_pilot_abi()==7 && std::isfinite(state[3]) &&
    observation && std::string_view(observation).find("\"mass_kg\":1600")!=std::string_view::npos;
  aerodt_pilot_destroy(flight);
  if(!ok)return 2;
  void* manual=aerodt_manual_create(0);
  if(!manual){std::cerr<<aerodt_manual_error();return 3;}
  const double input[5]{.1,0,0,0,0}; double manual_state[13]{};
  const bool valid=aerodt_manual_operating_speed(manual,66.87772)==1 &&
    aerodt_manual_step_v2(manual,input,25,manual_state)==1;
  aerodt_manual_destroy(manual);
  if(!valid)return 4;
  std::cout<<"PASS: external C ABI header, pilot/manual linkage, selected 1600 kg model\n";
}

#pragma once
#include <algorithm>
#include <array>
#include "aerodt/digital_twin/runtime/uam_vehicle_runtime.hpp"

// Read-only display telemetry. The first three channels are measured actuator
// angles. Channel four is the measured rudder angle where the aircraft has a
// rudder actuator (the AMVLab's V tail, 2026-12-17); otherwise (AirTaxi and the
// rest) a visibly disclosed yaw-command indication for substitute V-tail/rudder
// rigs, not a physical angle.
struct SurfaceTelemetry {
  std::array<double, 4> degrees{};
  bool valid{};
  void Capture(const aerodt::digital_twin::runtime::UamTickResult& tick) {
    int found=0;
    bool rudder=false;
    for (const auto& surface : tick.control_surfaces) {
      if(surface.id=="Rudder_actuator"){degrees[3]=surface.value.angle_rad*180.0/3.141592653589793; rudder=true; continue;}
      int channel=surface.id=="Wing_L_Aileron_actuator" ? 0 :
                  surface.id=="Wing_R_Aileron_actuator" ? 1 :
                  surface.id=="Elevator_actuator" ? 2 : -1;
      if(channel>=0){degrees[channel]=surface.value.angle_rad*180.0/3.141592653589793; ++found;}
    }
    const auto& c=tick.controller_output;
    if(!rudder)degrees[3]=20.0*std::clamp(c.yaw,-1.0,1.0)*std::clamp(c.allocation_blend.value_or(c.tilt),0.0,1.0);
    valid=found==3;
  }
};

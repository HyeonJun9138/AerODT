import {aircraftBasis,relativeAir} from './airflow.js';
import {diskPose} from './section_geometry.js';

// North/up/east in the room. The worker integrates ribbons in body
// coordinates and the renderer rotates the complete result exactly once.
export function flightField(stats,f,wingArea=0){
  const air=relativeAir(f);
  const basis=aircraftBasis(f.pitch_deg,f.roll_deg,f.heading_deg);
  const [x,y,z]=basis.map(axis=>air[0]*axis[0]+air[1]*axis[1]+air[2]*axis[2]);
  const speed=Math.hypot(x,y,z);
  const inlet={azimuth:Math.atan2(-z,-x)*180/Math.PI,elevation:Math.atan2(-y,Math.hypot(x,z))*180/Math.PI};
  const pressure=.5*stats.rho*speed**2;
  // The flight load model evaluates the wing in its chord plane.
  const qS=.5*stats.rho*wingArea*(x*x+y*y);
  const cl=qS>.01?(f.wing_lift_n||0)/qS:0;
  const tunnel={speed,alpha:0,inlet,cl,dynamic_pa:pressure};
  const flight={thrust:f.rotor_thrust_n,induced:f.rotor_induced_mps,kw:f.power_kw};
  return {stats:{...stats,tunnel},tilt:f.tilt_deg,drive:{flight,ground:false,interact:false}};
}

export function flightForces(geometry,f){
  let up=0,forward=0;
  for(const [i,m] of geometry.motors.entries()){
    const {s,c}=diskPose(m,f.tilt_deg);
    forward+=s*f.rotor_thrust_n[i];up+=c*f.rotor_thrust_n[i];
  }
  return {up,forward,total:Math.hypot(up,forward)};
}

// What the propulsion displays know of each aircraft: where its rotors stand (metres, x to starboard and y aft of the
// centre its flight model counts from), how fast they turn at full power, which of them tilt, and the airspeeds between
// which the controller tilts them (transition_start_speed_mps and full_tilt_speed_mps of the vehicle package; the line
// between is straight, front_tiltrotor_controller.cpp). The numbers are the vehicle packages' own: cockpit_airframes.test.mjs
// reads those files and compares. An aircraft that is not here gets the plain list of what it reported.
import {OUTLINES} from './cockpit_airframe_outlines.js';

const rotor=(id,label,x,y,tilts=true)=>Object.freeze({id,label,x,y,tilts});
const craft=(outline,diameter,maxRpm,rotors,schedule=null)=>Object.freeze({outline:OUTLINES[outline],diameter,maxRpm,
  rotors:Object.freeze(rotors),tilting:Object.freeze(rotors.filter(item=>item.tilts)),schedule});
const quad=(front,rear,tilts)=>['FL','FR','RL','RR'].map((name,i)=>{
  const [x,y]=i<2?front:rear;
  return rotor(`Prop_${name}_actuator`,name,i%2?x:-x,y,i<2||tilts);
});
const numbered=stations=>stations.map(([forward,right],i)=>rotor(`Prop_${i+1}_actuator`,String(i+1),right,-forward));
const ring=(count,first,step,radius,from)=>Array.from({length:count},(_,i)=>{
  const angle=(first+step*i)*Math.PI/180,id=`R${String(from+i).padStart(2,'0')}`;
  return rotor(id,id,radius*Math.sin(angle),-radius*Math.cos(angle),false);
});

const kp2a=craft('kp2a',2.288,1112.54,quad([2.25,-2.49],[2.25,2.49],false),{start:15.31,full:53.18});
export const AIRFRAMES=Object.freeze({
  kp2a,kp2a_skid:kp2a,
  joby_s4:craft('joby_s4',3,1450,numbered([[2.016,-2.276],[2.016,2.276],[.363,-5.318],[.363,5.318],[-2.379,-2.27],[-2.379,2.27]]),{start:13,full:45}),
  amvlab_evtol:craft('amvlab_evtol',3.115,1450,numbered([[-2.89,-2.59],[-2.89,-6.34],[2.89,-6.34],[2.89,-2.59],[-2.89,2.59],[-2.89,6.34],[2.89,6.34],[2.89,2.59]]),{start:13,full:37}),
  // Drawn at the ducts of the exterior model: the flight model's stations are those of a smaller aircraft. No schedule by
  // airspeed is published for it, so none is drawn.
  projectairsim_airtaxi:craft('projectairsim_airtaxi',2.576,1600,quad([3.66,-2.95],[3.7,2.22],true)),
  volocity:craft('volocity',2.3,1126,[...ring(12,15,30,4.5,1),...ring(6,30,60,2.33,13)]),
});
// A recording names the kind of airframe even when the display does not know which model is drawn.
const KINDS={'vtol-front-tiltrotor':'kp2a','vtol-joby-tiltrotor':'joby_s4','vtol-octo-tiltrotor':'amvlab_evtol','vtol-quad-tiltrotor':'projectairsim_airtaxi'};

export function airframeFor(assetId,packet=null){
  return AIRFRAMES[assetId]??AIRFRAMES[KINDS[packet?.airframe]]??null;
}

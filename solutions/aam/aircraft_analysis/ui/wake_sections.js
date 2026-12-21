import {wakeAt} from './powered_wake.js';
import {rotateSection} from './tunnel_specimens.js';

// Keep only the sampled outlines. In particular, never send the panel
// operators or a second copy of the aircraft to the wake worker.
export function wakeSections(planes,sides,state){
  const cuts={},scores={};
  function consider(key,station,surface,score,horizontal=false){
    if(!surface?.loop||score>=(scores[key]??Infinity))return;
    scores[key]=score;
    cuts[key]={z:station.z,loop:surface.loop,wing:!!surface.isWing,role:surface.role,horizontal};
  }
  for(const p of planes)for(const s of p.surfaces){
    if(p.support||s.role==='boom')consider('boom',p,s,-s.volume);
    else if(s.isWing)consider('wing',p,s,Math.abs(p.z+.33*state.span));
    else if(s.role==='tail')consider('tail',p,s,Math.abs(p.z+.29*state.span));
    else consider('body',p,s,Math.abs(p.z)-.001*s.volume);
  }
  if(state.inlet?.w)for(const p of sides.cabin??[]){
    const s=p.surfaces[0];
    consider('cross',p,s,-s.volume,true);
  }
  return cuts;
}

// A planar experiment can resolve only the velocity *in* the sampled
// section. Use the longitudinal or horizontal cut with the stronger inflow.
// Coordinates used by the solver are aft, up, starboard. Room X is forward.
export function wakePlane(result,rake,speed){
  if(!result?.wakeCuts||!(speed>.04)||rake==='rotor'||rake==='front')return null;
  const {wakeCuts:cuts,alpha,inlet,propulsion}=result;
  const a=Math.cos(alpha),b=Math.sin(alpha);
  const u=(inlet?.u??a)*speed,v=(inlet?.v??b)*speed,w=(inlet?.w??0)*speed;
  const cross=cuts.cross&&Math.abs(w)>Math.max(Math.abs(v),.45*speed);
  const cut=rake==='overview'||rake==='all'?(cross?cuts.cross:result.wakeCut):
    rake==='body'&&cross?cuts.cross:cuts[rake];
  if(!cut)return null;
  const {loop,z,horizontal}=cut;
  const induced=[0,0,0,0];
  if(propulsion?.peak){
    // Mean induced flow at quarter and mid chord, both skins. Do not
    // feed the illustrative low-Re section back into pressure or loads.
    const tmp=[0,0,0,0];
    for(const fraction of [.25,1/3,2/3,.75]){
      const [x,y]=loop[Math.floor((loop.length-1)*fraction)];
      wakeAt(propulsion,x,horizontal?z:y,horizontal?y:z,tmp);
      for(let j=0;j<3;j++)induced[j]+=tmp[j]/4;
    }
  }
  const axial=u+induced[0],normal=horizontal?w+induced[2]:v+induced[1];
  const magnitude=Math.hypot(axial,normal);
  if(!(magnitude>.04))return null;
  const theta=Math.atan2(normal,axial),c=axial/magnitude,s=normal/magnitude;
  const along=horizontal?[-a*c,-b*c,s]:[-a*c-b*s,a*s-b*c,0];
  const up=horizontal?[a*s,b*s,c]:[a*s-b*c,a*c+b*s,0];
  return {...cut,loop:rotateSection(loop,theta),theta,along,up,
    origin:horizontal?[-b*z,a*z,0]:[0,0,z],speed:magnitude,
    floor:propulsion?.setup.ground?-propulsion.setup.floor:null};
}

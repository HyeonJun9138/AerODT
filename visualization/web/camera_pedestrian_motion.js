import {roadProfile} from './camera_road_kinematics.js';

const clamp=(value,lower,upper)=>Math.max(lower,Math.min(upper,value));
const gain=(dt,timeConstant)=>-Math.expm1(-dt/timeConstant);
const maximumSpeed=roadProfile(1).maxSpeed;

// Fit a local constant-velocity path at the current exposure. Time weights
// keep bursts of near-identical frames from dominating the two end points.
function fitFootsteps(samples,time,range){
  const span=time-samples[0].time;
  if(samples.length<4||span<.30)return null;
  let fit=null;
  const tolerance=.18+.009*range;
  for(let pass=0;pass<2;pass++){
    let mass=0,totalT=0,totalTT=0,x=0,z=0,xt=0,zt=0;
    for(let i=0;i<samples.length;i++){
      const sample=samples[i],t=sample.time-time;
      const exposure=clamp(((samples[i+1]?.time??time)-(samples[i-1]?.time??sample.time))/2,.022,.14);
      let weight=exposure*sample.weight*Math.exp(t/.78);
      if(fit){
        const error=Math.hypot(sample.x-fit.x-t*fit.vx,sample.z-fit.z-t*fit.vz);
        weight*=Math.min(1,tolerance/Math.max(.001,error));
      }
      mass+=weight;totalT+=weight*t;totalTT+=weight*t*t;
      x+=weight*sample.x;z+=weight*sample.z;
      xt+=weight*t*sample.x;zt+=weight*t*sample.z;
    }
    const meanT=totalT/mass,variance=totalTT-meanT*totalT;
    if(variance<.001*mass)return null;
    const vx=(xt-meanT*x)/variance,vz=(zt-meanT*z)/variance;
    fit={x:x/mass-meanT*vx,z:z/mass-meanT*vz,vx,vz,centreX:x/mass,centreZ:z/mass,span};
  }
  return fit;
}

function departureEvidence(samples,anchor,range){
  const last=samples.at(-1),dx=last.x-anchor[0],dz=last.z-anchor[2],distance=Math.hypot(dx,dz);
  const threshold=.17+.006*Math.min(range,32);
  if(!last.strong||distance<threshold)return false;
  // Independent exposures on the same side of the planted feet can show
  // a departure before the longer velocity fit has completed its turn.
  for(let i=samples.length-2;i>=0;i--){
    const sample=samples[i],span=last.time-sample.time;
    if(span>.37)break;
    const x=sample.x-anchor[0],z=sample.z-anchor[2],prior=Math.hypot(x,z);
    if(!sample.strong||prior<threshold||x*dx+z*dz<.84*prior*distance)return false;
    if(span>=.13&&(samples.length-i>=3&&distance-prior>.075||Math.min(prior,distance)>.54))return true;
  }
  return false;
}

function brakingCentre(samples,time,range){
  const recent=samples.filter(row=>row.strong&&time-row.time<=.49);
  if(recent.length<4||time-recent[0].time<.29)return null;
  const halves=[{x:0,z:0,t:0,count:0},{x:0,z:0,t:0,count:0}];
  for(let i=0;i<recent.length;i++){
    const row=recent[i],half=halves[Number(i>=recent.length/2)];
    half.x+=row.x;half.z+=row.z;half.t+=row.time;half.count++;
  }
  const [a,b]=halves;
  const x=(a.x+b.x)/recent.length,z=(a.z+b.z)/recent.length;
  const elapsed=b.t/b.count-a.t/a.count;
  const vx=(b.x/b.count-a.x/a.count)/elapsed,vz=(b.z/b.count-a.z/a.count)/elapsed;
  if(Math.hypot(vx,vz)>.68)return null;
  const variance=recent.reduce((sum,row)=>sum+(row.x-x)**2+(row.z-z)**2,0)/recent.length;
  return variance<(.13+.002*Math.min(range,32))**2?{x,z,vx,vz}:null;
}

// Association retains its optical covariance. The displayed person has a
// bounded walking velocity; a correction of monocular depth is not a step.
export function pedestrianMotion(previous,forecast,observation,known){
  const {time}=forecast,dt=previous?time-previous.time:0;
  if(previous&&dt===0)return previous;
  const state=previous??{samples:[],world:[...forecast.world],velocity:[...forecast.velocity],anchor:null};
  const samples=state.samples;
  let fit=null;
  if(observation){
    const last=samples.at(-1);
    if(!last||time-last.time>=.035){
      const [x,,z]=observation.measured;
      const confidence=clamp((observation.obj.q-.32)/.5,.12,1);
      const weight=(observation.clear?1:.42)*(observation.strong?1:.18)*confidence**2;
      samples.push({time,x,z,weight,clear:observation.clear&&observation.strong,strong:observation.strong});
    }
    while(samples.length>1&&time-samples[0].time>1.12)samples.shift();
    fit=fitFootsteps(samples,time,observation.range);
  }
  let anchor=state.anchor,leaving=state.leaving??null;
  if(anchor&&observation&&departureEvidence(samples,anchor,observation.range)){
    anchor=null;
  }else if(fit){
    const speed=Math.hypot(fit.vx,fit.vz);
    if(anchor){
      const dx=fit.x-anchor[0],dz=fit.z-anchor[2],distance=Math.hypot(dx,dz);
      // A short wobble around the planted feet has neither sustained travel
      // nor an outward slope. Slow departures accumulate real displacement.
      const outward=dx*fit.vx+dz*fit.vz;
      const support=distance>.25&&outward>.40*distance||distance>.50&&outward>.14*distance;
      if(support&&(observation.strong||distance>.58)){
        leaving??=time;
        if(time-leaving>=.13)anchor=null;
      }else leaving=null;
    }else if(fit.span>=.76&&speed<.24&&Math.hypot(...forecast.velocity)<.48){
      const supported=samples.filter(sample=>sample.strong&&(sample.clear||observation.range<17&&
        Math.hypot(sample.x-fit.centreX,sample.z-fit.centreZ)<.24)).length;
      if(supported>=4){
        anchor=[fit.centreX,forecast.world[1],fit.centreZ];
        leaving=null;
      }
    }
  }else if(anchor&&observation&&samples.length&&time-(state.lastSeen??time)>.8&&
      Math.hypot(observation.measured[0]-anchor[0],observation.measured[2]-anchor[2])>.9){
    anchor=null;
  }
  const lastSeen=observation?time:state.lastSeen;
  if(anchor)return {time,lastSeen,samples,world:anchor,anchor,leaving,velocity:[0,0,0],known:true};
  const forecastSpeed=Math.hypot(...forecast.velocity);
  const moving=Boolean(known&&(forecastSpeed>.46||state.moving&&forecastSpeed>.17));
  if(!previous||known&&!previous.known)return {time,lastSeen,samples,world:[...forecast.world],velocity:[...forecast.velocity],anchor,known,moving};
  let [vx,,vz]=state.velocity;
  const [x,y,z]=state.world;
  let nextX=x,nextZ=z,trust=state.trust??1;
  let targetX=forecast.world[0],targetZ=forecast.world[2];
  if(state.anchor){
    // Time elapsed while independent photos confirmed departure. The optical
    // velocity already represents that motion at this exposure.
    vx=forecast.velocity[0];vz=forecast.velocity[2];
  }
  if(observation){
    const braking=fit&&state.moving&&forecastSpeed<Math.max(.48,.90*Math.hypot(vx,vz))?
      brakingCentre(samples,time,observation.range):null;
    const weight=fit?clamp((fit.span-.25)/.50,0,.65):0;
    const targetVx=braking?.vx??forecast.velocity[0]+weight*((fit?.vx??0)-forecast.velocity[0]);
    const targetVz=braking?.vz??forecast.velocity[2]+weight*((fit?.vz??0)-forecast.velocity[2]);
    const speedFactor=Math.min(1,maximumSpeed/Math.max(.001,Math.hypot(targetVx,targetVz)));
    const dvx=speedFactor*targetVx-vx,dvz=speedFactor*targetVz-vz;
    const change=Math.min(gain(dt,.18),4.2*dt/Math.max(.001,Math.hypot(dvx,dvz)));
    nextX+=(vx+.5*change*dvx)*dt;nextZ+=(vz+.5*change*dvz)*dt;
    vx+=change*dvx;vz+=change*dvz;
    const residual=Math.hypot(observation.measured[0]-nextX,observation.measured[2]-nextZ);
    trust=clamp((observation.obj.q-.30)/.42,.18,1)*clamp((.22+.012*observation.range)/Math.max(.01,residual),.18,1);
    if(braking){
      targetX=braking.x;targetZ=braking.z;trust=1;
    }else if(fit){
      const w=weight*(1-.85*trust);
      targetX+=w*(fit.x-targetX);targetZ+=w*(fit.z-targetZ);
    }
  }else{
    const damping=Math.exp(-Math.max(0,time-Math.max(previous.time,lastSeen+1.45))/.85);
    nextX+=.5*(1+damping)*vx*dt;nextZ+=.5*(1+damping)*vz*dt;
    vx*=damping;vz*=damping;
  }
  // The most recent photograph has already located the person. Finish its
  // registration correction even if some intervening exposures miss them.
  const dx=targetX-nextX,dz=targetZ-nextZ,distance=Math.hypot(dx,dz);
  const correct=Math.min(gain(dt,.078+(1-trust)*.16),(.42+2.5*trust+1.3*distance)*dt/Math.max(.001,distance));
  return {time,lastSeen,samples,anchor,world:[nextX+correct*dx,y,nextZ+correct*dz],
    velocity:[vx,0,vz],known,moving,trust};
}

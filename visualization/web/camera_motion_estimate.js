import {opticalTrackWeights} from './camera_track_weights.js';

const road=new Set([1,2,11,12]);
const measuredCentres=new Set(['perspective_foot','perspective_wheels','fitted_outline','street_centre']);
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const point=t=>t.bodyWorld??t.world;

// Probability of the optical centre agreeing with an independently scored road user of the same class.
export function opticalConfidence(t,range){
  if(!road.has(t.label))return t.positionKind==='map_optical_landmark'||t.positionKind==='optical_lamp_pair'?1:Number.isFinite(t.q)?clamp(t.q,0,1):.7;
  const w=opticalTrackWeights;
  const logit=w[0]+w[1]*(t.label===1)+w[2]*(t.label===11)+w[3]*(t.label===12)+w[4]*Math.min(range/25,2.4)
    +w[5]*Math.log1p(clamp(t.hits??1,1,18))+w[6]*((t.cameras?.length??0)>=2)+w[7]*(t.positionKind==='center')
    +w[8]*Boolean(t.instance)+w[9]*measuredCentres.has(t.positionKind)+w[10]*(Number.isFinite(t.q)?t.q:.65);
  return 1/(1+Math.exp(-logit));
}

// Continuous white acceleration, with position/velocity covariance on each launch-frame axis.
function advance(axis,dt,noise){
  const {p,v,pp,pv,vv}=axis,dt2=dt*dt;
  return {p:p+v*dt,v,pp:pp+2*dt*pv+dt2*vv+noise*dt2*dt/3,
    pv:pv+dt*vv+noise*dt2/2,vv:vv+noise*dt};
}

export function forecastMotion(filter,time){
  const dt=clamp(time-filter.time,0,3.25);
  const axes=filter.axes.map((a,i)=>advance(a,dt,i===1?filter.verticalNoise:filter.noise));
  return {world:axes.map(a=>a.p),sigma:Math.sqrt(Math.max(axes[0].pp,axes[2].pp))};
}

export function correctMotion(previous,t,pose,range,confidence){
  const raw=point(t),still=t.motion==='stationary'||[4,5,8].includes(t.label);
  const airborne=t.label===3||t.label===13;
  const noise=still?.12:t.label===1||t.label===14?1.4:t.label===12?2.5:4;
  const verticalNoise=airborne?1.6:.015,dt=previous?pose.time_s-previous.time:0;
  const interval=t.interval_m,spread=interval?.length===2?(interval[1]-interval[0])/3.92:0;
  const base=(road.has(t.label)&&t.label!==1?.37:.23)+.012*Math.min(range,70);
  const sigma=clamp(Math.max(base,Number.isFinite(spread)?spread:0)*(1.65-confidence),.22,3.5);
  const limit=t.label===1||t.label===14?5:t.label===12?28:38;
  const axes=raw.map((observed,i)=>{
    const r=(i===1?Math.max(.18,sigma*.65):sigma)**2;
    const v=t.motion==='moving'&&Number.isFinite(t.velocity?.[i])?clamp(t.velocity[i],-limit,limit):0;
    if(!previous||!(dt>0&&dt<=3.25))return {p:observed,v:still?0:v,pp:r,pv:0,vv:still?.15:2.5};
    const a=advance(previous.axes[i],dt,i===1?verticalNoise:noise);
    const residual=observed-a.p;
    // A partly hidden silhouette can jump along the range ray. Limit its influence without discarding its ID.
    const variance=Math.max(r,residual*residual/12-a.pp);
    const innovation=a.pp+variance,kp=a.pp/innovation,kv=a.pv/innovation;
    const corrected={p:a.p+kp*residual,v:still?0:clamp(a.v+kv*residual,-limit,limit),
      pp:a.pp*variance/innovation,pv:a.pv*variance/innovation,vv:still?.15:Math.max(.002,a.vv-kv*a.pv)};
    if(t.motion==='moving'&&t.hits>=3&&Number.isFinite(t.velocity?.[i])&&(i!==1||airborne)){
      // The optical velocity fit and the position share photos. Bound its information per second.
      const speedVariance=(t.label===1?.65:1.35)**2/Math.max(.15,confidence)*Math.max(1,.55/dt);
      const total=corrected.vv+speedVariance,change=v-corrected.v;
      const cross=corrected.pv;
      corrected.p+=cross/total*change;corrected.v+=corrected.vv/total*change;
      corrected.pp-=cross*cross/total;corrected.pv=cross*speedVariance/total;corrected.vv*=speedVariance/total;
    }
    return corrected;
  });
  const distance=Math.hypot(axes[0].p-pose.east_m,axes[2].p+pose.north_m);
  const rate=previous&&dt>0?previous.rate+(1-Math.exp(-dt/.38))*
    (clamp((distance-previous.distance)/dt,-38,38)-previous.rate):0;
  return {time:pose.time_s,axes,noise,verticalNoise,distance,rate};
}

// Observer and target use launch east/up/south. Only a finite wall strictly between them can hide the target.
export function wallHides(origin,target,start,end,height){
  const dx=target[0]-origin[0],dz=target[2]-origin[2],sx=end[0]-start[0],sz=end[2]-start[2];
  const det=dx*sz-dz*sx;
  if(Math.abs(det)<1e-6)return false;
  const x=start[0]-origin[0],z=start[2]-origin[2];
  const t=(x*sz-z*sx)/det,u=(x*dz-z*dx)/det;
  if(t<=0||t>=1||u<0||u>1||Math.min(t,1-t)*Math.hypot(dx,dz)<.25)return false;
  const y=origin[1]+t*(target[1]-origin[1]),bottom=start[1]+u*(end[1]-start[1]);
  return y>bottom-.08&&y<bottom+height+.08;
}

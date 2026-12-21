// Motion priors for optical tracks in launch-local east/up/south metres.
// Person: planar acceleration. Motor vehicles: longitudinal acceleration and
// a bicycle-model yaw-rate limit based on wheelbase, steering and lateral grip.
const profiles=new Map([
  [1,{accel:3.2,brake:4.2,maxSpeed:5}],
  [9,{wheelbase:1.08,steer:.58,lateral:2.6,accel:2.1,brake:4,maxSpeed:13}],
  [10,{wheelbase:.91,steer:.59,lateral:2.3,accel:1.8,brake:3.6,maxSpeed:10}],
  [2,{wheelbase:2.8,steer:.60,lateral:4.2,accel:3.8,brake:7,maxSpeed:38}],
  [11,{wheelbase:3.3,steer:.60,lateral:3.4,accel:3,brake:5.5,maxSpeed:32}],
  [12,{wheelbase:6.1,steer:.60,lateral:2.1,accel:1.7,brake:3.5,maxSpeed:28}],
]);
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const mix=(a,b,w)=>a+w*(b-a);
const norm=v=>Math.hypot(v[0],v[2]);
const course=v=>Math.atan2(v[0],-v[2]);
const angle=(a,b)=>Math.atan2(Math.sin(b-a),Math.cos(b-a));
const vector=(v,h)=>[v*Math.sin(h),0,-v*Math.cos(h)];

export const roadProfile=label=>profiles.get(label);

// Exact critically damped response of the optical position correction. The
// correction has its own velocity, independent of the vehicle's wheel speed.
export function observeRangeStep(previous,innovation,dt,time,brake,bus,steady){
  const large=Math.abs(innovation)>.30+.5*brake*dt*dt;
  if(!large)return previous;
  // A bus can sustain a sizeable registration error while gaining or losing
  // speed. Alternating large errors at steady wheel speed indicate range noise.
  const alternating=previous&&innovation*previous.value<0&&time-previous.time<.34;
  return {value:innovation,time,until:!bus||steady&&alternating?time+.28:previous?.until};
}

export function longitudinalRegistration(error,rate,dt,limit){
  const frequency=4.5;
  const u=frequency*dt,decay=Math.exp(-u);
  const travel=(1-(1+u)*decay)*error+decay*dt*rate;
  const next=decay*((1-u)*rate+frequency*u*error);
  return {travel:clamp(travel,-limit*dt,limit*dt),rate:clamp(next,-limit,limit)};
}

export function roadMotion(label, old, velocity, dt, stationary=false){
  const cfg=profiles.get(label);
  if(!cfg||!velocity&&!stationary)return null;
  const target=stationary?[0,0,0]:velocity;
  const speed=Math.min(cfg.maxSpeed,norm(target));
  const bearing=speed>.04?course(target):old?.bearing??0;
  if(!old||!(dt>0&&dt<=1.15)||stationary){
    return {label,velocity:vector(speed,bearing),speed,bearing,accel:0,yaw:0,planar:[0,0,0]};
  }
  if(!cfg.wheelbase){
    const delta=[target[0]-old.velocity[0],0,target[2]-old.velocity[2]];
    const gain=Math.min(1,(speed<old.speed?cfg.brake:cfg.accel)*dt/Math.max(.001,norm(delta)));
    let v=old.velocity.map((x,i)=>x+gain*delta[i]);
    if(norm(v)>cfg.maxSpeed)v=vector(cfg.maxSpeed,course(v));
    const planar=v.map((x,i)=>mix(old.planar[i],(x-old.velocity[i])/dt,1-Math.exp(-dt/.30)));
    return {label,velocity:v,speed:norm(v),bearing:norm(v)>.04?course(v):bearing,accel:0,yaw:0,planar};
  }
  const turn=angle(old.bearing,bearing);
  // An opposing travel vector decelerates to zero before changing drive direction.
  const reversing=Math.abs(turn)>2.35&&old.speed>.12;
  const change=clamp((reversing?0:speed)-old.speed,-cfg.brake*dt,cfg.accel*dt);
  const nextSpeed=Math.max(0,old.speed+change);
  const v=Math.max(.15,(old.speed+nextSpeed)/2);
  const maxYaw=Math.min(v*Math.tan(cfg.steer)/cfg.wheelbase,cfg.lateral/v);
  const settled=old.speed<.15;
  const yaw=settled||reversing?0:clamp(turn/dt,-maxYaw,maxYaw);
  const h=settled?bearing:old.bearing+yaw*dt;
  return {label,velocity:vector(nextSpeed,h),speed:nextSpeed,bearing:h,
    accel:mix(old.accel,change/dt,1-Math.exp(-dt/.34)),yaw,planar:[0,0,0]};
}

// Each travel hypothesis is directed. The same unsigned body axis also
// allows reversing, but a lens handoff or one contradictory range cannot
// change the sign of a moving vehicle's velocity.
export function observeVehicleTravelDirection(previous,{label,velocity,time,fresh,known,stationary,wheels}){
  const profile=roadProfile(label),measured=norm(velocity);
  const observed=fresh&&known;
  const measuredCourse=measured>.20?course(velocity):null;
  if(previous?.time===time)return previous;
  const dt=Math.min(.35,Math.max(0,time-(previous?.time??time)));
  const last=observed?time:previous?.last??-Infinity;
  const lastCourse=previous?.trusted?{course:previous.course,time:previous.last}:previous?.lastCourse;
  if(stationary||observed&&measured<.38){
    const prior=previous?.halt;
    const incoming=prior?.course??(lastCourse&&time-lastCourse.time<1.15?lastCourse.course:null);
    const first=prior&&(prior.confirmed||!fresh||time-prior.last<=.34)?prior.first:time;
    const halt=incoming==null?null:{course:incoming,first,last:fresh?time:prior?.last??-Infinity,
      confirmed:Boolean(prior?.confirmed||fresh&&time-first>=.22)};
    return {time,last,course:previous?.course??measuredCourse,speed:0,yaw:0,accel:0,
      since:time,trusted:false,lastCourse,halt};
  }
  const departure=previous?.halt&&observed&&measured>.64;
  const courseBeforeReverse=departure?
    (previous.halt.confirmed&&Math.abs(angle(previous.halt.course,measuredCourse))>2.55?previous.halt.course:null):
    previous?.courseBeforeReverse;
  const history={time,last,lastCourse,halt:departure?null:previous?.halt,courseBeforeReverse};
  if(previous?.course==null||!previous.trusted&&observed&&previous.speed<.50){
    return {...history,course:measuredCourse,speed:measured,yaw:0,accel:0,since:time,trusted:false};
  }
  if(!observed){
    const age=time-last;
    const yaw=previous.yaw*Math.exp(-dt/.48);
    const turn=measuredCourse==null?Infinity:angle(previous.course,measuredCourse);
    const revised=label===12&&!previous.pending&&Math.abs(turn)<.60?measuredCourse:
      previous.course+.5*(previous.yaw+yaw)*dt;
    const speed=Math.min(previous.speed,measured)*Math.exp(-Math.max(0,dt-Math.max(0,.62-age+dt))/.46);
    return {...previous,...history,course:revised,speed,yaw,accel:0,trusted:previous.trusted&&age<=.9};
  }
  const proposed=measuredCourse??previous.course,change=angle(previous.course,proposed);
  const opposing=previous.trusted&&Math.abs(change)>2.06;
  let pending=null;
  if(opposing){
    const fit=wheels&&time-wheels.time<=.28&&wheels.weight>.28&&Math.hypot(wheels.vx,wheels.vz)>.63?
      Math.atan2(wheels.vx,-wheels.vz):null;
    const agreement=fit!==null&&Math.abs(angle(fit,proposed))<.50;
    const old=previous.pending;
    const same=old&&Math.abs(angle(old.course,proposed))<.46&&time-old.last<.35;
    pending={course:proposed,first:same?old.first:time,last:time,
      support:agreement?(same?old.support:0)+dt:0,entrySpeed:same?old.entrySpeed:previous.speed};
    const elapsed=time-pending.first;
    const supported=pending.support>=.13&&elapsed>=Math.max(.14,pending.entrySpeed/profile.brake);
    const repeated=elapsed>=Math.max(.55,pending.entrySpeed/profile.brake)&&measured>.90;
    if(!supported&&!repeated){
      const speed=agreement?Math.max(0,previous.speed-profile.brake*dt):Math.min(previous.speed,measured);
      return {...previous,...history,speed,pending,yaw:0,accel:0};
    }
  }
  if(opposing||previous.speed<.43)return {...history,course:proposed,speed:measured,yaw:0,accel:0,
    courseBeforeReverse:opposing&&!departure?null:courseBeforeReverse,since:time,trusted:opposing};
  const reference=Math.max(.6,.5*(previous.speed+measured));
  const maxYaw=Math.min(reference*Math.tan(profile.steer)/profile.wheelbase,profile.lateral/reference);
  const delta=clamp(change,-maxYaw*dt,maxYaw*dt);
  const w=-Math.expm1(-dt/.27);
  const yaw=mix(previous.yaw,delta/Math.max(dt,.012),w);
  const accel=mix(previous.accel,clamp((measured-previous.speed)/Math.max(.02,dt),-profile.brake,profile.accel),w);
  const since=Math.abs(change)<.76&&time-previous.last<.37?previous.since:time;
  // Bus wheel motion has already passed the wheelbase and registration guards.
  // Keep its measured bearing on bends while bounding the forecast's yaw rate.
  return {...history,course:label===12?proposed:previous.course+delta,speed:measured,yaw,accel,since,
    trusted:measured>.65&&(previous.trusted||time-since>=.23)};
}

export function vehicleTravelForecast(estimate,label){
  if(!estimate?.trusted||estimate.pending||estimate.speed<.45)return null;
  return {label,bearing:estimate.course,speed:estimate.speed,accel:estimate.accel,yaw:estimate.yaw,horizon:.36};
}

// Signed integration also lets the next optical observation constrain the
// preceding interval. Never integrate through a stop or beyond a brief occlusion.
export function roadDisplacement(m,seconds){
  const dt=clamp(seconds,-1.15,1.15);
  if(m.label===1){
    const v=m.velocity,a=m.planar,ending=[v[0]+dt*a[0],0,v[2]+dt*a[2]];
    const dot=v[0]*ending[0]+v[2]*ending[2];
    const time=dot<0?dt*m.speed*m.speed/(m.speed*m.speed-dot):dt;
    const shift=v.map((x,i)=>time*(x+.5*time*a[i]));
    const scale=Math.min(1,profiles.get(1).maxSpeed*Math.abs(time)/Math.max(.00001,norm(shift)));
    return shift.map(x=>x*scale);
  }
  const time=m.speed+m.accel*dt<0?-m.speed/m.accel:dt;
  const half=.5*m.yaw*time;
  const arc=time*(m.speed+.5*m.accel*time)*(Math.abs(half)<.0001?1:Math.sin(half)/half);
  return vector(arc,m.bearing+half);
}

// Translate recent observations to the current instant using the class motion.
// Fit the remaining drift as well as the offset, so a sustained turn or braking
// manoeuvre can correct a lagging velocity estimate instead of trailing it.
export function fitRoadPosition(history,time,model){
  const span=model.label===1?.85:model.label===12?1.15:1.;
  const samples=[];
  let mass=0,meanT=0;
  for(const row of history){
    const t=row.time-time;
    if(t < -span)continue;
    const w=Math.exp(t/(.65*span)),disp=roadDisplacement(model,t);
    samples.push({t,w,x:row.p[0]-disp[0],z:row.p[2]-disp[2]});
    mass+=w;meanT+=w*t;
  }
  if(samples.length<3||samples[0].t>-.22)return null;
  meanT/=mass;
  let x=0,z=0,xx=0,xz=0,variance=0;
  for(const s of samples){
    x+=s.w*s.x;z+=s.w*s.z;
    const wt=s.w*(s.t-meanT);
    variance+=wt*(s.t-meanT);xx+=wt*s.x;xz+=wt*s.z;
  }
  // Shrink noisy slopes toward the optical motion prior on short histories.
  const drift=-meanT/(variance+.024*mass);
  return [x/mass+drift*xx,history.at(-1).p[1],z/mass+drift*xz];
}

export function roadBridge(left,right,dt,f){
  if(!left.kinematics||!right.kinematics||left.id!==right.id||left.label!==right.label||
     left.age||right.age||!(dt>0&&dt<=1.15))return null;
  const p=left.bodyWorld??left.world,q=right.bodyWorld??right.world;
  if(Math.hypot(q[0]-p[0],q[2]-p[2])<.02)return p.map((v,i)=>mix(v,q[i],f));
  const a=roadDisplacement(left.kinematics,dt*f),b=roadDisplacement(right.kinematics,-dt*(1-f));
  // Bound disagreement of opposing predictions in metres; an uncertain fit
  // may not push the rendered model far outside the measured interval.
  const cfg=profiles.get(left.label);
  const allowance=.08+.5*(cfg.lateral??cfg.accel)*dt*dt;
  const w=f*f*(3-2*f),chord=[mix(p[0],q[0],f),0,mix(p[2],q[2],f)];
  const dx=mix(p[0]+a[0],q[0]+b[0],w)-chord[0],dz=mix(p[2]+a[2],q[2]+b[2],w)-chord[2];
  const gain=Math.min(1,allowance/Math.max(.001,Math.hypot(dx,dz)));
  return [chord[0]+gain*dx,mix(p[1],q[1],f),chord[2]+gain*dz];
}

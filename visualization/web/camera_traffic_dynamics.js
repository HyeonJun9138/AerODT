import {longitudinalRegistration,observeRangeStep,roadProfile} from './camera_road_kinematics.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const airborne = label => label === 3 || label === 13;
const processNoise = new Map([[1,1.75],[2,3],[3,12],[4,.008],[9,2.4],[10,2.4],[11,2.6],[12,2.3],[13,5.4],[15,1.95]]);
const speedLimit = new Map([[1,4.2],[2,38],[3,23],[4,0],[9,13],[10,10],[11,32],[12,28],[13,23],[15,4.5]]);

export function angleDifference(from, to, period = 2 * Math.PI) {
  return ((to - from + period / 2) % period + period) % period - period / 2;
}

export function vehicleTurnLimit(label, speed) {
  const profile = roadProfile(label);
  if (!profile?.wheelbase) return 0;
  const v = Math.max(.45, Math.abs(speed));
  return Math.min(v * Math.tan(profile.steer) / profile.wheelbase, profile.lateral / v);
}

// Each match provides a local bearing and a much noisier monocular range.
// Keep the covariance aligned with that ray when checking and applying observations.
export function trafficMeasurement(position, direction, range, confidence, label, multiple) {
  const bearingScale = Math.hypot(direction[0], direction[2]);
  const x = bearingScale > .1 ? direction[0] / bearingScale : 1;
  const z = bearingScale > .1 ? direction[2] / bearingScale : 0;
  // A few silhouette pixels locate a bird's bearing more reliably than its
  // range. Its apparent size can change sharply over a single wingbeat.
  const depth = (.40 + .040 * range * bearingScale) * (1.21 - .38 * confidence) * (label === 3 ? 4 : 1);
  const cross = (.20 + .013 * range) * (1.30 - .47 * confidence);
  const sharp = multiple ? .69 : 1;
  const radialVariance = (depth * sharp) ** 2;
  const tangentVariance = (cross * sharp) ** 2;
  const extra = radialVariance - tangentVariance;
  return {
    position, radial: [x, z], depth, cross,
    r: [tangentVariance + extra * x * x, extra * x * z, tangentVariance + extra * z * z],
    yVariance: airborne(label) ? (.26 + .028 * range) ** 2 + (label === 3 ? (depth * direction[1]) ** 2 : 0) : .05,
  };
}

export function startTrafficMotion(measurement, time) {
  const [x, y, z] = measurement.position;
  const [xx, xz, zz] = measurement.r;
  return {
    time, state: [x, z, 0, 0],
    covariance: Float64Array.of(xx, xz, 0, 0, xz, zz, 0, 0, 0, 0, 20, 0, 0, 0, 0, 20),
    vertical: {y, vy: 0, yy: measurement.yVariance, yv: 0, vv: 5},
    accel: 0, turn: 0, velocityKnown: false,innovationBias:[0,0],
  };
}

function coastInterval(dt) {
  const full = Math.min(dt, 1.7);
  return full - 1.25 * Math.expm1(-(dt - full) / 1.25);
}

export function forecastTrafficMotion(filter, label, time) {
  const dt = clamp(time - filter.time, 0, 5);
  const h = coastInterval(dt);
  const [x, z, vx, vz] = filter.state;
  const speed = Math.hypot(vx, vz);
  // Predict an arc with measured curvature. Fade unobserved manoeuvres toward
  // constant velocity, then dissipate velocity over the long re-ID window.
  const manoeuvreTime = -.95 * Math.expm1(-h / .95);
  const halfTurn = .5 * filter.turn * manoeuvreTime;
  const cosine = Math.cos(halfTurn), sine = Math.sin(halfTurn);
  const speedChange = clamp(filter.accel * manoeuvreTime, -speed, speedLimit.get(label) - speed);
  const arc = speed > .015 ? h * (1 + .5 * speedChange / speed) : h;
  const arcFactor = Math.abs(halfTurn) > 1e-5 ? sine / halfTurn : 1;
  const velocityScale = (speed > .015 ? 1 + speedChange / speed : 1) * Math.exp(-Math.max(0, dt - 1.7) / 1.25);
  const state = [
    x + arc*arcFactor*(cosine*vx - sine*vz),
    z + arc*arcFactor*(sine*vx + cosine*vz),
    velocityScale*(Math.cos(2*halfTurn)*vx - Math.sin(2*halfTurn)*vz),
    velocityScale*(Math.sin(2*halfTurn)*vx + Math.cos(2*halfTurn)*vz),
  ];
  const noise = processNoise.get(label);
  const cov = filter.covariance;
  const covariance = new Float64Array(16);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      let value = cov[row*4+col];
      if (row < 2) value += dt*cov[(row+2)*4+col];
      if (col < 2) value += dt*cov[row*4+col+2];
      if (row < 2 && col < 2) value += dt*dt*cov[(row+2)*4+col+2];
      if (row === col) value += noise*(row < 2 ? dt**3/3 : dt);
      if (Math.abs(row-col) === 2) value += noise*dt*dt/2;
      covariance[row*4+col] = value;
    }
  }
  const {y, vy, yy, yv, vv} = filter.vertical;
  const verticalNoise = airborne(label) ? .6 * noise : .02;
  const vertical = airborne(label) ? {
    y:y+h*vy, vy:vy*velocityScale, yy:yy+2*dt*yv+dt*dt*vv+verticalNoise*dt**3/3,
    yv:yv+dt*vv+verticalNoise*dt*dt/2, vv:vv+verticalNoise*dt,
  } : filter.vertical;
  return {
    state,covariance,vertical,time,dt,
    world:[state[0],vertical.y,state[1]],velocity:[state[2],vertical.vy,state[3]],
    sigma:Math.sqrt(Math.max(covariance[0],covariance[5])),
  };
}

function innovation(prediction, measurement, inflation = 1) {
  const covariance = prediction.covariance;
  const [px,,pz] = measurement.position;
  const [x,z] = prediction.state;
  const [xx,xz,zz] = measurement.r;
  const a = covariance[0] + inflation*xx, b = covariance[1] + inflation*xz;
  const c = covariance[5] + inflation*zz, det = a*c - b*b;
  return {dx:px-x, dz:pz-z, a:c/det, b:-b/det, c:a/det};
}

export function trafficInnovation(prediction, measurement, label) {
  const {dx, dz, a, b, c} = innovation(prediction, measurement);
  const height = measurement.position[1] - prediction.vertical.y;
  const vertical = airborne(label) ? height**2/(prediction.vertical.yy + measurement.yVariance) : 0;
  return Math.max(0, dx*(a*dx+b*dz)+dz*(b*dx+c*dz)+vertical);
}

function boundedVector(vx, vz, maximum) {
  const gain = Math.min(1, maximum / Math.max(.001, Math.hypot(vx, vz)));
  return [gain*vx, gain*vz];
}

// The visible box and the network's projected 3D centre can move differently
// as one end becomes occluded. Fit box travel independently, using a single
// lens so a viewpoint-dependent offset cannot appear as velocity at a handoff.
function silhouetteVelocity(samples,lens,time){
  let count=0,first=time,last=time;
  let meanTime=0,meanX=0,meanZ=0,timeVariance=0,covX=0,covZ=0,positionVariance=0;
  for(const sample of samples){
    if(!sample.box||sample.lens!==lens||time-sample.time>=.95)continue;
    if(!count)first=sample.time;
    last=sample.time;
    const t=sample.time-time,x=sample.box[0],z=sample.box[2];
    const dt=t-meanTime,dx=x-meanX,dz=z-meanZ;
    count++;
    meanTime+=dt/count;meanX+=dx/count;meanZ+=dz/count;
    timeVariance+=dt*(t-meanTime);
    covX+=dt*(x-meanX);covZ+=dt*(z-meanZ);
    positionVariance+=dx*(x-meanX)+dz*(z-meanZ);
  }
  if(count<5||last-first<.48)return null;
  const vx=covX/timeVariance,vz=covZ/timeVariance;
  const residual=Math.max(0,positionVariance-vx*covX-vz*covZ);
  return {vx,vz,weight:.70/(1+residual/timeVariance)};
}

// Fit a common ground velocity with a separate position intercept for each
// lens. A persistent range difference at a handoff can move the centre but
// cannot accelerate a vehicle unless its position changes within a lens.
function observeWheelSpeed(samples,measurement,time,profile){
  while(samples.length&&time-samples[0].time>1.3)samples.shift();
  if(!Number.isInteger(measurement.lens))return null;
  if(!samples.length||time-samples.at(-1).time>=.065){
    samples.push({time,lens:measurement.lens,p:measurement.opticalPosition??measurement.position,box:measurement.boxCentre});
  }
  if(samples.length<5||time-samples[0].time<.44)return null;
  const means=new Map();
  for(const {lens,time:t,p} of samples){
    let mean=means.get(lens);
    if(!mean){mean={count:0,t:0,q:0,x:0,z:0};means.set(lens,mean);}
    mean.count++;
    mean.t+=(t-mean.t)/mean.count;
    mean.q+=(.5*(t-time)**2-mean.q)/mean.count;
    mean.x+=(p[0]-mean.x)/mean.count;
    mean.z+=(p[2]-mean.z)/mean.count;
  }
  let variance=0,sx=0,sz=0,tq=0,qq=0,qx=0,qz=0;
  for(const {lens,time:t,p} of samples){
    const mean=means.get(lens),dt=t-mean.t,dq=.5*(t-time)**2-mean.q;
    variance+=dt*dt;sx+=dt*(p[0]-mean.x);sz+=dt*(p[2]-mean.z);
    tq+=dt*dq;qq+=dq*dq;qx+=dq*(p[0]-mean.x);qz+=dq*(p[2]-mean.z);
  }
  if(variance<.055)return null;
  const vx=sx/variance,vz=sz/variance;
  let scatter=0;
  for(const {lens,time:t,p} of samples){
    const mean=means.get(lens),dt=t-mean.t;
    scatter+=(p[0]-mean.x-dt*vx)**2+(p[2]-mean.z-dt*vz)**2;
  }
  // The linear slope is the velocity near the middle of the exposures.
  // Estimate the acceleration observed over that interval to report the
  // velocity at its end. Noisy or short curves shrink toward constant speed.
  const noise=scatter/Math.max(1,samples.length-means.size-1);
  const curveMoment=Math.max(0,qq-tq*tq/variance);
  const cu=qx-tq*vx,cv=qz-tq*vz;
  const curveSeen=curveMoment>.009&&cu*cu+cv*cv>.75*scatter*curveMoment;
  const curvature=curveMoment+.003+noise/2.25;
  const [ax,az]=curveSeen?boundedVector(cu/curvature,cv/curvature,profile.lateral):[0,0];
  const age=-tq/variance;
  let nowVx=vx+age*ax,nowVz=vz+age*az;
  const box=silhouetteVelocity(samples,measurement.lens,time);
  if(box&&box.weight>.22&&Math.hypot(nowVx-box.vx,nowVz-box.vz)>1){
    nowVx+=box.weight*(box.vx-nowVx);nowVz+=box.weight*(box.vz-nowVz);
  }
  const span=time-samples[0].time;
  return {vx:nowVx,vz:nowVz,span,beginSpeed:Math.hypot(nowVx-span*ax,nowVz-span*az),weight:.85/(1+noise/variance)};
}

export function correctTrafficMotion(filter, forecast, measurement, label, quality, bodyAxis, known, broad, reacquired=false, laneNormal=null) {
  const dt = forecast.time - filter.time;
  const covariance = forecast.covariance;
  const squared = trafficInnovation(forecast, measurement, label);
  // Common polyline/pixel errors are correlated across adjacent frames. Cap the
  // information rate as well as the innovation from a partially visible vehicle.
  const clearBus=label===12&&quality==='strong';
  const inflation = Math.max(1,(clearBus?.060:.082)/Math.max(.012,dt)) * (quality === 'weak' ? 3.8 : 1)
    * (broad ? 1.6 : 1) * Math.max(1, squared/(clearBus?9:5.8));
  // Use additional measurement uncertainty normal to a supported lane. This
  // keeps the Kalman update and its covariance consistent with each other.
  let optical=measurement;
  if(laneNormal){
    const [nx,nz]=laneNormal,[xx,xz,zz]=measurement.r;
    const extra=2.4*(xx*nx*nx+2*xz*nx*nz+zz*nz*nz);
    optical={...measurement,r:[xx+extra*nx*nx,xz+extra*nx*nz,zz+extra*nz*nz]};
  }
  const {dx,dz,a,b,c} = innovation(forecast, optical, inflation);
  const gx = new Float64Array(4), gz = new Float64Array(4);
  for (let i=0; i<4; i++) {
    gx[i] = covariance[4*i]*a + covariance[4*i+1]*b;
    gz[i] = covariance[4*i]*b + covariance[4*i+1]*c;
  }
  const delta=forecast.state.map((_,i)=>gx[i]*dx+gz[i]*dz);
  const profile=roadProfile(label);
  const vehicle=Boolean(profile?.wheelbase);
  const gain=quality==='strong'?Math.min(.34,-Math.expm1(-dt/.36)):.025;
  const bias=filter.innovationBias.map((prior,i)=>prior+gain*(clamp(i===0?dx:dz,-2.25,2.25)-prior));
  if(vehicle&&known&&Number.isFinite(bodyAxis)&&Math.hypot(...forecast.state.slice(2))>1){
    const lateralX=Math.cos(bodyAxis),lateralZ=Math.sin(bodyAxis);
    const across=delta[0]*lateralX+delta[1]*lateralZ;
    // A legible heading and sustained motion constrain the body's sideways
    // correction. Along-road innovation still corrects braking and distance.
    delta[0]-=.58*lateralX*across;delta[1]-=.58*lateralZ*across;
  }
  const consistent=label===12&&quality==='strong'&&!broad?Math.min(1,Math.hypot(...bias)/1.3):0;
  const limit=vehicle&&known?.09+1.10*Math.min(dt,.38)+.13*Math.min(1,Math.hypot(...bias))+.24*consistent :
    known?.26+1.7*Math.min(dt,.38):1.4;
  const [correctionX,correctionZ]=boundedVector(delta[0],delta[1],reacquired?Math.max(limit,1.0):limit);
  // The first range after a gap can locate the bus, but speed still needs
  // measurements separated in time.
  const speedWeight=label===12&&reacquired?.18:1;
  let vx=forecast.state[2]+speedWeight*delta[2],vz=forecast.state[3]+speedWeight*delta[3];
  if(measurement.weakRadial&&known){
    // A clipped return in a different lens measures transverse motion, but
    // its new depth cannot establish acceleration or reversal along the ray.
    const [rx,rz]=measurement.radial;
    const before=forecast.state[2]*rx+forecast.state[3]*rz;
    const observed=vx*rx+vz*rz;
    const change=clamp(observed,Math.min(0,before),Math.max(0,before))-observed;
    vx+=change*rx;vz+=change*rz;
  }
  const wheelSamples=vehicle?(filter.wheelSamples??[]):null;
  let firstWheel=filter.firstWheel,wheelFit=filter.wheelFit;
  if(vehicle&&known&&quality==='strong'&&!broad){
    const fit=observeWheelSpeed(wheelSamples,measurement,forecast.time,profile);
    if(fit){
      wheelFit={time:forecast.time,vx:fit.vx,vz:fit.vz,weight:fit.weight};
      const fx=Math.sin(bodyAxis),fz=-Math.cos(bodyAxis);
      const along=fit.vx*fx+fit.vz*fz,cross=fit.vz*fx-fit.vx*fz;
      const busAxis=label===12&&Number.isFinite(bodyAxis);
      if(busAxis&&!firstWheel&&fit.span>=.53&&fit.beginSpeed>1.35&&fit.weight>.64&&
         Math.abs(cross)<.30+.32*Math.hypot(fit.vx,fit.vz)){
        firstWheel={time:forecast.time,vx:fit.vx,vz:fit.vz};
      }
      if(busAxis&&Math.abs(cross)<.24+.35*Math.abs(along)){
        // A bus moving in line with its long silhouette measures wheel travel
        // along that axis. Preserve the independent estimate of sideways drift.
        const change=fit.weight*(along-vx*fx-vz*fz);
        vx+=change*fx;vz+=change*fz;
      }else{
        vx+=fit.weight*(fit.vx-vx);vz+=fit.weight*(fit.vz-vz);
      }
    }
  }
  if (vehicle && known && Number.isFinite(bodyAxis)) {
    // A vehicle may travel either way along its body. Limit lateral tyre slip
    // without changing the observed nose when the driver reverses.
    const lx=Math.cos(bodyAxis), lz=Math.sin(bodyAxis), cross=vx*lx+vz*lz;
    const speed=Math.hypot(vx,vz), limit=.11+.17*speed;
    if(Math.abs(cross)<.77*speed){
      const excess=.54*(cross-clamp(cross,-limit,limit));
      vx-=excess*lx;vz-=excess*lz;
    }
  }
  if (known) {
    const limit = (vehicle ? Math.max(profile.brake,profile.lateral) : label===1||label===15 ? 6 : 19) * dt + .055;
    const [ax,az] = boundedVector(vx-forecast.state[2],vz-forecast.state[3],limit);
    vx=forecast.state[2]+ax;vz=forecast.state[3]+az;
  }
  [vx,vz]=boundedVector(vx,vz,speedLimit.get(label));
  const state = [forecast.state[0]+correctionX,forecast.state[1]+correctionZ,vx,vz];
  const next = new Float64Array(16);
  for(let row=0;row<4;row++) for(let col=row;col<4;col++){
    const forward=covariance[row*4+col]-gx[row]*covariance[col]-gz[row]*covariance[4+col];
    const reverse=covariance[col*4+row]-gx[col]*covariance[row]-gz[col]*covariance[4+row];
    next[col*4+row]=next[row*4+col]=row===col?Math.max(.005,(forward+reverse)/2):(forward+reverse)/2;
  }
  let vertical=forecast.vertical;
  if(airborne(label)){
    const residual=measurement.position[1]-vertical.y;
    const r=Math.max(measurement.yVariance*inflation,residual*residual/6-vertical.yy);
    const divisor=vertical.yy+r;
    vertical={
      y:vertical.y+vertical.yy/divisor*residual,
      vy:clamp(vertical.vy+vertical.yv/divisor*residual,-8,8),
      yy:vertical.yy*r/divisor, yv:vertical.yv*r/divisor, vv:Math.max(.02,vertical.vv-vertical.yv**2/divisor),
    };
  }
  const speed=Math.hypot(vx,vz),oldSpeed=Math.hypot(filter.state[2],filter.state[3]);
  let turn=filter.turn, accel=filter.accel;
  if(vehicle&&quality==='strong'&&known&&dt<=.55){
    const maxTurn=vehicleTurnLimit(label, speed);
    const bearing=Math.atan2(vx,-vz),prior=Math.atan2(filter.state[2],-filter.state[3]);
    const change=speed>.6&&oldSpeed>.6?angleDifference(prior,bearing):0;
    const w=-Math.expm1(-dt/.46);
    turn=clamp(turn+w*(clamp(change/dt,-maxTurn,maxTurn)-turn),-maxTurn,maxTurn);
    accel+=w*(clamp((speed-oldSpeed)/dt,-profile.brake,profile.accel)-accel);
  }else{
    turn*=Math.exp(-dt/.85);accel*=Math.exp(-dt/.65);
  }
  if(laneNormal)turn*=Math.exp(-dt/.18);
  return {time:forecast.time,state,covariance:next,vertical,accel,turn,velocityKnown:known,innovationBias:bias,wheelSamples,firstWheel,wheelFit};
}

// Carry the measured vehicle dynamics between exposures. Registration error
// has its own bounded convergence rate and must not become wheel speed.
export function advanceVehicleBody(previous,forecast,label,axis,keeping,maneuver,sinceReturn,recentObservation=true) {
  const {time,world}=forecast;
  const target=forecast.velocity;
  const dt=previous?time-previous.time:0;
  if(previous&&dt===0)return previous;
  if(!previous||dt<0||dt>4.5)return {time,world:[...world],velocity:target};
  const profile=roadProfile(label);
  const heading=Number.isFinite(axis)?axis:Math.atan2(target[0],-target[2]);
  const fx=Math.sin(heading),fz=-Math.cos(heading),nx=-fz,nz=fx;
  const [vx,,vz]=previous.velocity;
  const forward=vx*fx+vz*fz,sideways=vx*nx+vz*nz;
  const measuredForward=target[0]*fx+target[2]*fz;
  const unseenBus=label===12&&!recentObservation;
  const desiredForward=unseenBus?clamp(measuredForward,-Math.abs(forward),Math.abs(forward)):measuredForward;
  const reversing=forward*desiredForward<0;
  const change=(reversing?0:desiredForward)-forward;
  const accel=reversing||Math.abs(desiredForward)<Math.abs(forward)?profile.brake:profile.accel;
  const dv=clamp(change,-accel*dt,accel*dt);
  const lateral=clamp(target[0]*nx+target[2]*nz-sideways,-profile.lateral*dt,profile.lateral*dt);
  const catching=clamp(sinceReturn/.80,0,1);
  const blend=catching*catching*(3-2*catching);
  // A turning bus still obeys its longitudinal acceleration limit. If a
  // new range shifts its centre, registration below corrects that position.
  const forwardVelocity=forward+dv+(label===12?0:blend*(change-dv));
  const sideTarget=target[0]*nx+target[2]*nz;
  // With an unresolved lane, a car's lateral velocity uses a bounded update.
  // A confirmed manoeuvre can use its observed lateral movement directly.
  const uncertainCar=label===2&&!keeping&&!maneuver;
  const lateralGain=1-.47*Math.exp(-dt/.19);
  const sideVelocity=uncertainCar?sideways+lateralGain*lateral:
    sideways+lateral+(keeping&&!maneuver?0:blend*(sideTarget-sideways-lateral));
  const velocity=[forwardVelocity*fx+sideVelocity*nx,0,forwardVelocity*fz+sideVelocity*nz];
  const x=previous.world[0]+.5*dt*(velocity[0]+vx);
  const z=previous.world[2]+.5*dt*(velocity[2]+vz);
  const dx=world[0]-x,dz=world[2]-z;
  const alongError=dx*fx+dz*fz;
  const recovering=label===12&&sinceReturn<.60;
  const alongRate=unseenBus?.65:recovering?1.8:1.20+Math.min(1.9,sinceReturn)*profile.brake;
  const previousRegistration=previous.registration??[0,0];
  const lastAlong=previousRegistration[0]*fx+previousRegistration[1]*fz;
  // The visible end of a long bus can shift the measured range in one
  // exposure. Spread that registration correction across nearby exposures.
  const priorTarget=previous.target??previous.world;
  const transport=.5*dt*(forward+velocity[0]*fx+velocity[2]*fz);
  const measuredStep=(world[0]-priorTarget[0])*fx+(world[2]-priorTarget[2])*fz;
  const rangeStep=observeRangeStep(previous.rangeStep,measuredStep-transport,dt,time,profile.brake,label===12,Math.abs(measuredForward-forward)<.18);
  const unstable=time<rangeStep?.until&&!maneuver;
  const registration=unstable?longitudinalRegistration(alongError,lastAlong,dt,alongRate):null;
  const response=recovering?.18:label===12?.075:.045;
  const desiredAlong=clamp(alongError*-Math.expm1(-dt/response)/dt,-alongRate,alongRate);
  const alongChange=5.5*dt;
  const nextAlong=!recovering&&registration?registration.rate:lastAlong+clamp(desiredAlong-lastAlong,-alongChange,alongChange);
  let along=recovering?.5*(lastAlong+nextAlong)*dt:registration?.travel??desiredAlong*dt;
  if(along*alongError>0&&Math.abs(along)>Math.abs(alongError))along=alongError;
  if(Math.abs(forward)>.90&&forward*transport>0&&transport*(transport+along)<0)along=-transport;
  const crossError=dx*nx+dz*nz;
  const lateralNoise=keeping&&!maneuver?.14:0;
  const crossCorrection=Math.sign(crossError)*Math.max(0,Math.abs(crossError)-lateralNoise);
  const sideRate=maneuver?profile.lateral:keeping?.52:1.35;
  const lastSide=previousRegistration[0]*nx+previousRegistration[1]*nz;
  const desiredSide=clamp(crossCorrection*-Math.expm1(-dt/(maneuver?.16:.38))/dt,-sideRate,sideRate);
  const sideChange=(maneuver?profile.lateral:1.8)*dt;
  const nextSide=lastSide+clamp(desiredSide-lastSide,-sideChange,sideChange);
  const side=((keeping&&!maneuver||uncertainCar)?.5*(lastSide+nextSide):desiredSide)*dt;
  return {time,world:[x+along*fx+side*nx,world[1],z+along*fz+side*nz],
    velocity,target:world,rangeStep,registration:[nextAlong*fx+nextSide*nx,nextAlong*fz+nextSide*nz]};
}

// The stationary vehicle centre minimizes perpendicular distance to the
// observations. A soft height prior keeps nearly parallel rays well conditioned.
function solveCameraRays(samples,height){
  const system=[[0,0,0,0],[0,.3,0,.3*height],[0,0,0,0]];
  for(const {origin,direction,weight} of samples){
    const dot=direction[0]*origin[0]+direction[1]*origin[1]+direction[2]*origin[2];
    for(let row=0;row<3;row++){
      for(let col=0;col<3;col++){
        system[row][col]+=weight*(Number(row===col)-direction[row]*direction[col]);
      }
      system[row][3]+=weight*(origin[row]-dot*direction[row]);
    }
  }
  for(let row=0;row<3;row++){
    let pivot=row;
    for(let other=row+1;other<3;other++){
      if(Math.abs(system[other][row])>Math.abs(system[pivot][row]))pivot=other;
    }
    const divisor=system[pivot][row];
    if(Math.abs(divisor)<1e-5)return null;
    [system[row],system[pivot]]=[system[pivot],system[row]];
    for(let col=row;col<4;col++)system[row][col]/=divisor;
    for(let other=0;other<3;other++){
      if(other===row)continue;
      const scale=system[other][row];
      for(let col=row;col<4;col++)system[other][col]-=scale*system[row][col];
    }
  }
  return system.map(row=>row[3]);
}

export function triangulateStoppedVehicle(samples,prior){
  const available=samples.map(sample=>sample.ray).filter(Boolean);
  if(available.length<6)return null;
  const first=available[0],last=available.at(-1);
  const offset=last.origin.map((value,i)=>value-first.origin[i]);
  const toward=offset.reduce((value,x,i)=>value+x*first.direction[i],0);
  if(Math.hypot(...offset.map((value,i)=>value-toward*first.direction[i]))<1.3)return null;
  const fit=solveCameraRays(available,prior[1]);
  if(!fit)return null;
  const residual=(point,ray)=>{
    const delta=point.map((value,i)=>value-ray.origin[i]);
    const along=delta.reduce((value,x,i)=>value+x*ray.direction[i],0);
    if(along<=0)return Infinity;
    return Math.hypot(...delta.map((value,i)=>value-along*ray.direction[i]));
  };
  const ranked=available.map(ray=>({ray,error:residual(fit,ray)})).sort((a,b)=>a.error-b.error);
  const median=ranked[Math.floor(ranked.length/2)].error;
  if(median>.36)return null;
  const inliers=ranked.filter(row=>row.error<=Math.max(.15,2.5*median));
  if(inliers.length<Math.max(5,Math.ceil(.7*available.length)))return null;
  const point=solveCameraRays(inliers.map(row=>row.ray),prior[1]);
  if(!point||Math.hypot(point[0]-prior[0],point[2]-prior[2])>1.75||Math.abs(point[1]-prior[1])>1.0)return null;
  const error=position=>inliers.reduce((sum,{ray})=>sum+ray.weight*residual(position,ray)**2,0);
  return error(point)<.85*error(prior)?point:null;
}

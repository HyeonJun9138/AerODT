import {fitRoadPosition, longitudinalRegistration, observeRangeStep, roadBridge, roadDisplacement, roadMotion, roadProfile} from './camera_road_kinematics.js';
import {vehicleTurnLimit} from './camera_traffic_dynamics.js';
import {uniqueVehicleBodies} from './camera_vehicle_duplicates.js';
import {CameraTrackVisibility} from './camera_track_visibility.js';
// Positions passed here are camera estimates in launch-local east/up/south metres.
const dynamic = new Set([1, 2, 3, 9, 11, 12, 13, 14]);
const vehicles = new Set([2, 11, 12]);
const finite = Number.isFinite;
const gains = (dt, tau) => -Math.expm1(-dt / tau);
const mix = (a, b, w) => a + (b - a) * w;
const limitMagnitude = (value,limit) => Math.max(-limit,Math.min(limit,value));
export const defaultPedestrianHeight = 1.7;

function pedestrianStature(previous, track, time, centreY) {
  const measured = track.dimensions?.height;
  const isContact = track.groundContact && finite(measured) && measured > 0 &&
    ['ground_silhouette', 'perspective_foot'].includes(track.positionKind);
  const samples = (previous?.samples ?? []).filter(s => time - s.time <= 5);
  // A partial semantic silhouette can locate a person without measuring their full height.
  const fullHeight = isContact && track.positionKind === 'perspective_foot' && track.instance &&
    track.q >= .50 && measured >= .85 && measured <= 2.4;
  if (fullHeight) {
    samples.push({time, height:measured});
    if (samples.length > 5) samples.shift();
  }
  let height = previous?.height ?? defaultPedestrianHeight;
  const dt = previous ? Math.min(.35, time - previous.time) : 0;
  if (fullHeight && samples.length >= 3 && time - samples[0].time >= .14) {
    const values = samples.map(s => s.height).sort((a,b) => a-b);
    const mid = Math.floor(values.length/2);
    const median = values.length%2 ? values[mid] : (values[mid-1]+values[mid])/2;
    if (Math.abs(measured-median)<=.16 && values.filter(v => Math.abs(v-median) <= .16).length >= 3) {
      const step = (median-height)*gains(dt,1.1);
      height += Math.max(-.14*dt, Math.min(.14*dt,step));
    }
  }
  const foot = Math.max(.1, centreY - (isContact ? measured : height)/2);
  let footY = previous?.footY ?? foot;
  if (previous && isContact) footY += Math.max(-.8*dt, Math.min(.8*dt, (foot-footY)*gains(dt,.3)));
  return {height,footY,samples,time};
}
export function turnBetween(from, to, period = 360) {
  return ((to - from + period / 2) % period + period) % period - period / 2;
}
export function mixBearing(from, to, fraction, period = 360) {
  if (!finite(from)) return to;
  if (!finite(to)) return from;
  return (from + fraction * turnBetween(from, to, period) + 360) % 360;
}

export function vehiclePresentationHeading(track, presentation, heading) {
  if(track.motion!=='moving'||!finite(heading)||!finite(presentation?.laneBearing))return heading;
  // Compare unsigned axes so a vehicle reversing along its lane keeps its nose.
  const correction=turnBetween(heading,presentation.laneBearing,180);
  return Math.abs(correction)<24?heading+.75*correction:heading;
}

// Monotone cubic interpolation of one measured coordinate. Tangents come from
// independent velocity estimates in m/s. Never pass an observed stop or reverse beyond an endpoint.
export function vehicleCoordinate(start,end,fromSpeed,toSpeed,dt,f){
  const span=end-start;
  if(!span||!finite(fromSpeed)||!finite(toSpeed)||dt<=0||dt>1.5)return mix(start,end,f);
  const a=Math.max(0,fromSpeed*dt/span),b=Math.max(0,toSpeed*dt/span);
  const scale=Math.max(1,Math.hypot(a,b)/3),rest=1-f;
  return start+span*(f*f*(3-2*f)+rest*f*(rest*a-f*b)/scale);
}

export function vehicleGroundInterpolation(left,right,dt,f){
  const p=left.bodyWorld??left.world,q=right.bodyWorld??right.world;
  const dx=q[0]-p[0],dz=q[2]-p[2],distance=Math.hypot(dx,dz);
  if(distance<.002)return [mix(p[0],q[0],f),mix(p[1],q[1],f),mix(p[2],q[2],f)];
  const along=velocity=>velocity?(velocity[0]*dx+velocity[2]*dz)/distance:undefined;
  // A single progress value prevents the X and Z splines from drawing an
  // artificial sideways curve between two points on a straight lane.
  const progress=vehicleCoordinate(0,distance,along(left.velocity),along(right.velocity),dt,f)/distance;
  return [p[0]+progress*dx,mix(p[1],q[1],f),p[2]+progress*dz];
}

// Compare distinct camera exposures in world coordinates. Repainting the same
// exposure provides no new evidence of an accumulating along-road lag.
function observeBusLag(previous,track,error,fx,fz,measuredForward,x,z){
  if(!finite(track.seen)||track.age!==0||track.seen<=(previous?.last??-Infinity))return previous;
  if(Math.abs(error)<=.44||Math.abs(measuredForward)<=.75)return null;
  const sign=Math.sign(error),sx=sign*fx,sz=sign*fz;
  const follows=previous&&track.seen-previous.last<.34&&sx*previous.x+sz*previous.z>.90;
  const centre=track.bodyWorld??[x,0,z];
  const startX=follows?previous.startX:centre[0],startZ=follows?previous.startZ:centre[2];
  const first=follows?previous.first:track.seen,span=track.seen-first;
  const advance=span>0?((centre[0]-startX)*sx+(centre[2]-startZ)*sz)/span:0;
  return {x:sx,z:sz,first,last:track.seen,startX,startZ,advance};
}

function busLagCorrection(sighting,time,error,forward,sigma,normalRate){
  if(!sighting||time-sighting.last>=.19)return 0;
  const span=sighting.last-sighting.first;
  const consistent=Math.max(0,Math.min(1,(span-.17)/.30));
  const deficit=sighting.advance-Math.sign(error)*forward;
  const extra=Math.max(0,deficit+Math.min(.8,.38*Math.abs(error))-normalRate);
  const outside=Math.abs(error)-Math.max(.70,1.6*(sigma??.6));
  const repeat=Math.max(0,Math.min(1,(span-.32)/.35));
  const catchup=repeat*Math.max(0,Math.min(1.7,.92*outside));
  return consistent*Math.min(2.4,Math.min(1.3,extra)+catchup);
}

function observeBusProgress(previous,observation,fx,fz,wheelSpeed){
  if(observation.age!==0||!finite(observation.seen)||!observation.bodyWorld||
      observation.seen<=(previous?.seen??-Infinity))return previous;
  const seen=observation.seen,[x,,z]=observation.bodyWorld;
  const dt=seen-(previous?.seen??-Infinity);
  const direction=Math.sign(wheelSpeed);
  const speed=dt>0&&dt<.42?direction*((x-previous.x)*fx+(z-previous.z)*fz)/dt:0;
  const advancing=speed>Math.abs(wheelSpeed)+.40&&speed<14;
  const sameDirection=advancing&&previous.direction===direction;
  return {seen,x,z,direction,
    span:advancing?(sameDirection?previous.span:0)+Math.min(dt,.18):0,
    speed:sameDirection?mix(previous.speed,speed,gains(dt,.22)):Math.abs(speed)};
}

// Presentation can resume with a newly bracketed camera pose after a short
// extrapolation. Bound the seam without changing the optical track or its ID.
export function vehicleForecastAdvance(gap,forecast,track=null){
  if(!forecast)return 0;
  const span=Math.min(.28,forecast.horizon,Math.max(0,gap));
  const tapered=-.12*Math.expm1(-span/.12);
  const recent=track?.hits>=5&&track.motion==='moving'&&finite(track.age)?
    Math.max(0,1-track.age/.48):0;
  return mix(tapered,span,recent);
}

function observedBusBodyAxis(previous,track,bearing){
  if(track.age!==0)return previous;
  if(!finite(track.seen)||!finite(bearing))return null;
  if(track.seen<=(previous?.last??-Infinity))return previous;
  const gap=track.seen-(previous?.last??-Infinity);
  if(gap>.32||Math.abs(turnBetween(previous.bearing,bearing,180))>7){
    return {bearing,first:track.seen,last:track.seen};
  }
  return {...previous,last:track.seen};
}

export function presentVehiclePosition(previous,track,next,f,time,x,z,exposureTime=null){
  const vx=mix(track.velocity[0],next?.velocity[0]??track.velocity[0],f);
  const vz=mix(track.velocity[2],next?.velocity[2]??track.velocity[2],f);
  const bus=track.label===12;
  const elapsed=time-(previous?.time??-Infinity);
  if(elapsed===0&&previous.label===track.label)return previous;
  const targetTime=finite(exposureTime)?
    exposureTime+vehicleForecastAdvance(time-exposureTime,track.travelForecast,track):time;
  const road=track.roadMotion;
  const following=road&&next?.roadMotion?.road===road.road?next.roadMotion:road;
  const bearing=road?mixBearing(road.bearing,following.bearing,f,180):
    mixBearing(track.laneBearingDeg,next?.laneBearingDeg,f,180);
  const measuredLane=finite(bearing);
  const bodyAxis=track.viewAxisDeg??track.viewHeadingDeg;
  const busAxis=bus?observedBusBodyAxis(previous?.busAxis,track,bodyAxis):null;
  if(elapsed<0||elapsed>(bus?2.6:.85)||previous?.label!==track.label){
    return {time,motionTime:targetTime,label:track.label,x,z,vx,vz,seen:track.seen,age:track.age,axis:measuredLane?bearing:bodyAxis,
      laneAt:measuredLane?time:undefined,laneBearing:bearing,roadMotion:road,
      busAxis:bus?observedBusBodyAxis(null,track,bodyAxis):null};
  }
  // The next exposure can arrive while the display is still ahead of it.
  // Advance from the last accepted model time and recover any remaining
  // delay over successive paints. Register the target at that same instant.
  const priorTime=previous.motionTime??previous.time;
  const dt=Math.max(0,Math.min(targetTime-priorTime,1.55*elapsed));
  const motionTime=priorTime+dt;
  if(dt<1e-8)return {...previous,time,motionTime,busAxis};
  const lag=Math.max(0,targetTime-motionTime);
  x-=lag*vx;z-=lag*vz;
  const stopped=track.motion==='stationary'&&(track.label===2||Math.hypot(track.velocity[0],track.velocity[2])<.015);
  if(stopped&&(next?.motion!=='moving'||f<.40)){
    // A confirmed stop cancels wheel motion. Register later refinements to
    // the camera's body centre separately from the car's movement.
    const dx=x-previous.x,dz=z-previous.z;
    const distance=Math.hypot(dx,dz);
    const uncertainty=finite(track.positionSigma)?Math.min(.38,.5*track.positionSigma):0;
    const correction=Math.max(0,distance-uncertainty);
    const gain=Math.min(correction*gains(dt,.26),1.2*dt)/Math.max(.001,distance);
    return {...previous,time,motionTime,busAxis:null,busProgress:null,gapAxis:null,
      seen:track.seen,age:track.age,x:previous.x+gain*dx,z:previous.z+gain*dz,
      vx:0,vz:0,targetX:x,targetZ:z,rangeStep:null,sighting:null,registrationX:0,registrationZ:0,longitudinalRate:0,roadMotion:null};
  }
  const profile=roadProfile(track.label);
  // A returning image can correct wheel speed only near the time it was taken.
  const continuous=bus&&track.age===0&&(previous.age??0)===0&&finite(track.seen)&&
    finite(previous.seen)&&track.seen>=previous.seen&&track.seen-previous.seen<.43&&dt<.43;
  const observedStep=bus&&!continuous?Math.min(dt,.18):dt;
  const unseenStep=dt-observedStep;
  const intent=f>=.5&&next?next:track;
  // A recent crossing is also reported after the car has settled on a new
  // lane. Use the recovered tangent as soon as it supports lane keeping.
  const maneuver=!road&&(intent.laneIntent==='maneuver'||intent.laneIntent==='crossed'&&!finite(intent.laneBearingDeg));
  const leftRoad=road?null:previous.roadMotion?time:previous.leftRoad;
  const leavingRoad=leftRoad!=null&&time-leftRoad<.42;
  const enteringManeuver=maneuver&&!previous.maneuver&&!leavingRoad;
  // Short lane lookup gaps occur at lens handoffs. Retain a compatible
  // tangent longer when a car's measured motion still follows the lane.
  const priorLane=previous.laneBearing;
  const course=Math.atan2(vx,-vz)*180/Math.PI;
  const courseDeviation=Math.abs(turnBetween(priorLane,course,180));
  const rememberingCar=track.label===2&&courseDeviation<19&&Math.hypot(vx,vz)>1;
  const opticalKeepsLane=rememberingCar&&courseDeviation<12&&finite(bodyAxis)&&
    Math.abs(turnBetween(priorLane,bodyAxis,180))<17;
  const laneMemory=opticalKeepsLane?1.55:rememberingCar?.85:.48;
  const remembered=finite(priorLane)&&time-previous.laneAt<laneMemory&&
    (!finite(bodyAxis)||Math.abs(turnBetween(priorLane,bodyAxis,180))<(rememberingCar?30:24));
  const keeping=!maneuver&&(measuredLane||remembered||track.laneIntent==='keeping');
  const opticalAxis=bus?bodyAxis:mixBearing(bodyAxis,next?.viewAxisDeg??next?.viewHeadingDeg,f,180);
  let heading=keeping&&measuredLane?bearing:keeping&&remembered?previous.laneBearing:opticalAxis;
  if((!bus||leavingRoad)&&!keeping&&!enteringManeuver&&finite(previous.axis)){
    const speed=Math.hypot(previous.vx,previous.vz);
    const maxTurn=vehicleTurnLimit(track.label,speed)*dt*180/Math.PI;
    heading=finite(heading)?previous.axis+limitMagnitude(turnBetween(previous.axis,heading,180),maxTurn):previous.axis;
  }
  const radians=finite(heading)?heading*Math.PI/180:Math.atan2(vx,-vz);
  const fx=Math.sin(radians),fz=-Math.cos(radians),nx=-fz,nz=fx;
  const oldForward=previous.vx*fx+previous.vz*fz,oldSide=previous.vx*nx+previous.vz*nz;
  const turnSpeedScale=bus&&maneuver?Math.min(1,(Math.hypot(previous.vx,previous.vz)+profile.accel*observedStep)/
    Math.max(.001,Math.hypot(vx,vz))):1;
  const busCoasting=bus&&track.age>.28&&(next?.age??track.age)>0;
  const recoveringBus=bus&&(previous.age>.24||time<previous.recoveryUntil);
  const measuredForward=(vx*fx+vz*fz)*turnSpeedScale;
  // A coasting bus has no new range fix to justify accelerating the mesh.
  const desiredForward=busCoasting?limitMagnitude(measuredForward,Math.abs(oldForward)):measuredForward;
  const opposing=oldForward*desiredForward<0;
  const decelerating=opposing||Math.abs(desiredForward)<Math.abs(oldForward);
  const change=(decelerating?profile.brake:profile.accel)*observedStep;
  // Camera depth can jump as the same vehicle crosses a lens seam. Limit
  // wheel speed separately from the correction to its position.
  const constrained=!maneuver&&track.label!==11;
  // An observed turn changes the target course. Acceleration and braking
  // still limit the velocity the car or bus can reach on that course.
  const forwardConstrained=constrained||track.label===2||bus;
  const forward=forwardConstrained?
    oldForward+limitMagnitude((opposing&&Math.abs(oldForward)>change?0:desiredForward)-oldForward,change):desiredForward;
  const unconfirmedTurn=!bus&&!keeping&&!maneuver;
  const cameraCross=vx*nx+vz*nz;
  const lateralAcceleration=profile.lateral*(unconfirmedTurn?.44:1);
  // Limit the target before blending so alternating camera fixes cannot keep
  // the lateral acceleration limiter on one side of zero for a whole cycle.
  const uncertainSide=limitMagnitude(cameraCross,lateralAcceleration*.19);
  const sideSpeed=keeping&&finite(heading)?0:(unconfirmedTurn?uncertainSide:cameraCross)*turnSpeedScale;
  const lateralChange=sideSpeed-oldSide;
  const side=constrained||keeping||bus||leavingRoad||unconfirmedTurn?oldSide+limitMagnitude(
    unconfirmedTurn?lateralChange*gains(dt,.24):lateralChange,lateralAcceleration*observedStep):sideSpeed;
  const transport=oldForward*unseenStep+.5*(oldForward+forward)*observedStep;
  const transverse=oldSide*unseenStep+.5*(oldSide+side)*observedStep;
  const px=previous.x+transport*fx+transverse*nx,pz=previous.z+transport*fz+transverse*nz;
  const dx=x-px,dz=z-pz;
  const longitudinal=dx*fx+dz*fz,lateral=dx*nx+dz*nz;
  // During a gap the wheels could still have moved, but the new measurement
  // is available only at its return. Apply its position correction gradually.
  const registrationTime=observedStep;
  // A turning bus shows different faces to successive lenses. Budget the
  // resulting longitudinal range correction separately from wheel travel.
  const sighting=bus?observeBusLag(previous.sighting,intent,longitudinal,fx,fz,measuredForward,x,z):null;
  const busProgress=bus?observeBusProgress(previous.busProgress,intent,fx,fz,measuredForward):null;
  const targetAhead=longitudinal*forward>0;
  // A sequence of physically plausible camera-centre displacements can move
  // faster than the filtered wheels. Spend that evidence on position only.
  const confidence=busProgress&&targetAhead&&time-busProgress.seen<.20?
    Math.max(0,Math.min(1,(busProgress.span-.13)/.24)):0;
  const opticalRate=confidence?
    confidence*Math.max(0,Math.min(5.6,busProgress.speed-Math.abs(forward)+.95*Math.abs(longitudinal))):0;
  const normalRate=maneuver?1.45:2.4;
  const busRegistrationRate=busCoasting?.42:recoveringBus?1.30:
    normalRate+(targetAhead?busLagCorrection(sighting,time,longitudinal,forward,track.positionSigma,normalRate):0);
  // Even after optical and wheel speeds agree, a previously accumulated
  // offset remains. Ease it out while fresh centres keep advancing together.
  const supportedGap=sighting&&targetAhead&&time-sighting.last<.20&&sighting.advance>1?
    Math.max(0,Math.min(1,(sighting.last-sighting.first-.20)/.30))*Math.min(5,Math.max(0,Math.abs(longitudinal)-.75)):0;
  const alongRateLimit=bus?Math.max(busRegistrationRate+supportedGap,opticalRate):3.7;
  const returning=bus&&track.age===0&&previous.age>.24;
  const recoveryUntil=bus&&(dt>.18&&!continuous||returning)?time+.38:previous.recoveryUntil;
  const knownAxes=finite(previous.axis)&&finite(heading);
  const alignment=knownAxes?Math.cos(turnBetween(previous.axis,heading)*Math.PI/180):1;
  const previousRate=(previous.longitudinalRate??0)*alignment*Math.exp(-Math.max(0,dt-.18)/.22);
  const measuredStep=(x-(previous.targetX??previous.x))*fx+(z-(previous.targetZ??previous.z))*fz;
  const rangeStep=observeRangeStep(previous.rangeStep,measuredStep-transport,dt,time,profile.brake,bus,Math.abs(measuredForward-oldForward)<.18);
  // While a bus follows a curve, coherent successive body axes still give
  // alternating depth corrections a common longitudinal direction.
  const stableAxis=!maneuver||(bus&&knownAxes&&Math.abs(alignment)>.98);
  const registration=time<rangeStep?.until&&stableAxis?longitudinalRegistration(longitudinal,previousRate,registrationTime,alongRateLimit):null;
  const alongGain=bus&&maneuver?1:forwardConstrained?gains(registrationTime,bus?.29:.105):1;
  let along=registration?.travel??limitMagnitude(longitudinal*alongGain,alongRateLimit*registrationTime);
  let alongRate=registration?.rate??along/registrationTime;
  if(bus&&(busCoasting||recoveringBus||time<recoveryUntil)){
    alongRate=limitMagnitude(longitudinal*(maneuver?1:gains(registrationTime,.29))/registrationTime,alongRateLimit);
    alongRate=previousRate+limitMagnitude(alongRate-previousRate,5.2*registrationTime);
    if(alongRate*longitudinal<=0)alongRate=0;
    along=limitMagnitude(alongRate*registrationTime,Math.min(Math.abs(longitudinal),alongRateLimit*registrationTime));
  }
  if(track.motion==='moving'&&oldForward*measuredForward>0){
    // At a crawl a normal range correction can exceed the entire wheel
    // speed. Fade in a wheel-relative registration budget as the car slows.
    const speed=Math.max(Math.abs(oldForward),Math.abs(measuredForward));
    const creeping=Math.max(0,Math.min(1,(2.2-speed)/.8));
    if(creeping>0){
      const budget=.75*Math.abs(transport)/dt+opticalRate;
      const targetRate=limitMagnitude(along/registrationTime,budget);
      const rate=previousRate+limitMagnitude(targetRate-previousRate,profile.accel*registrationTime);
      alongRate=mix(along/registrationTime,limitMagnitude(rate,budget),creeping);
      along=alongRate*registrationTime;
    }
  }
  // Register a returning range fix by slowing the wheels' displayed travel.
  // This also applies below walking speed and to vans turning at a junction.
  // If the wheels reverse after a stop, transport itself changes sign.
  const stableBusAxis=busAxis&&busAxis.last-busAxis.first>.64;
  if(bus&&(maneuver||stableBusAxis)&&track.motion==='moving'&&track.age<.28&&
      oldForward*measuredForward>0&&Math.abs(measuredForward)>1.05&&along*transport<0){
    // Wheel velocity already incorporates this photo. Braking the drawn bus
    // again for depth error inside its confidence interval can almost stop it.
    const backwardError=Math.max(0,-Math.sign(transport)*longitudinal);
    const sigma=finite(track.positionSigma)?track.positionSigma:.5;
    const reliableError=Math.max(0,backwardError-Math.min(1.25,.25+1.35*sigma));
    const opposition=Math.min(.64*Math.abs(transport),reliableError*gains(registrationTime,.34));
    along=limitMagnitude(along,opposition);
    alongRate=along/registrationTime;
  }
  if(transport*(transport+along)<0){
    along=-transport;
    alongRate=along/registrationTime;
  }
  const noise=enteringManeuver?0:maneuver?.035:keeping?.25:unconfirmedTurn?.15:.085;
  const sideError=Math.sign(lateral)*Math.max(0,Math.abs(lateral)-noise);
  const sideSettling=maneuver?.12:keeping?.60:unconfirmedTurn?.52:.21;
  const sideRate=keeping?.42:bus?1.55:unconfirmedTurn?1.20:2.5;
  const desiredCross=limitMagnitude(sideError*(enteringManeuver?1:gains(dt,sideSettling))/dt,sideRate);
  // Keep the correction separate from motion. A change in the estimated
  // centre at a lens seam must first slow the correction already in progress.
  const priorCross=(previous.registrationX??0)*nx+(previous.registrationZ??0)*nz;
  let crossRate=enteringManeuver?desiredCross:mix(priorCross,desiredCross,gains(dt,maneuver?.09:unconfirmedTurn?.41:.18));
  let cross=crossRate*registrationTime,roadFrame=null;
  if(road){
    roadFrame={road:road.road,x:mix(road.x,following.x,f),z:mix(road.z,following.z,f),bearing};
    const before=previous.roadMotion?.road===road.road?previous.roadMotion:roadFrame;
    const theta=before.bearing*Math.PI/180;
    const orientation=Math.sign(Math.cos(theta-radians));
    const offset=orientation*((previous.x-before.x)*Math.cos(theta)+(previous.z-before.z)*Math.sin(theta));
    const againstNoise=Math.sign(offset)*Math.max(0,Math.abs(offset)-.23);
    // Large, sustained placement errors should settle while small lateral
    // differences stay inside the initial lane's optical uncertainty.
    const registrationSpeed=.24+.38*Math.max(0,Math.min(1,(Math.abs(offset)-.62)/.72));
    const desiredOffset=offset-limitMagnitude(againstNoise*gains(dt,.8),registrationSpeed*dt);
    const projectedOffset=(px-roadFrame.x)*nx+(pz-roadFrame.z)*nz;
    // Transport the existing lateral coordinate around the curve. A new
    // estimate of the strip's centre makes a gradual registration correction.
    cross=limitMagnitude(desiredOffset-projectedOffset,Math.max(.58,registrationSpeed)*dt);
    crossRate=cross/dt;
  }
  const steadyPhoto=maneuver&&busAxis&&busAxis.last-busAxis.first>.25&&
    track.age<.22&&time-busAxis.last<.22;
  // An isolated returning photo cannot verify a new straight course. Compare
  // it to the pre-gap axis until distinct exposures agree for 120 ms.
  const obscured=bus&&(busCoasting||recoveringBus||time<recoveryUntil);
  const firstReturningPhoto=busAxis&&track.age===0&&busAxis.last-busAxis.first<=.12&&recoveringBus;
  const observedAxis=firstReturningPhoto?previous.gapAxis??previous.busAxis:busAxis;
  const gapAxis=obscured?observedAxis:null;
  const supportedCoast=gapAxis&&track.hits>=5&&time-gapAxis.last<1.35&&finite(bodyAxis)&&
    Math.abs(turnBetween(gapAxis.bearing,bodyAxis,180))<12&&
    (!measuredLane||Math.abs(turnBetween(bodyAxis,bearing,180))<15);
  if((steadyPhoto||supportedCoast)&&track.motion==='moving'&&dt<.2&&Math.abs(forward)>1.2){
    // The wheels and centre correction share the slip budget. Fresh
    // observations can correct lateral placement faster than a forecast.
    const slipRate=supportedCoast?.14+.035*Math.abs(forward):.26+.055*Math.abs(forward);
    const sideBudget=slipRate*dt;
    cross=limitMagnitude(transverse+cross,sideBudget)-transverse;
    crossRate=cross/registrationTime;
  }
  const observedStart=bus&&finite(track.wheelAcquiredAt)&&time>=track.wheelAcquiredAt&&
    time-track.wheelAcquiredAt<.36&&previous.wheelAcquiredAt!==track.wheelAcquiredAt;
  return {time,motionTime,label:track.label,age:track.age,x:px+along*fx+cross*nx,z:pz+along*fz+cross*nz,
    busAxis,busProgress,gapAxis,wheelAcquiredAt:observedStart?track.wheelAcquiredAt:previous.wheelAcquiredAt,
    vx:observedStart?vx:forward*fx+(road?0:side)*nx,vz:observedStart?vz:forward*fz+(road?0:side)*nz,
    seen:track.seen,sighting,targetX:x,targetZ:z,rangeStep,registrationX:crossRate*nx,registrationZ:crossRate*nz,longitudinalRate:alongRate,recoveryUntil,axis:heading,maneuver,
    laneAt:maneuver?undefined:measuredLane?time:previous.laneAt,
    laneBearing:maneuver?undefined:measuredLane?bearing:previous.laneBearing,roadMotion:roadFrame,leftRoad};
}

// One clock for both views. Keep enough observed time for interpolation and borrow
// from that reserve on a late arrival, up to the newest completed observation.
// `live`: the clock follows the flight's own time instead, so both views show the present moment. What the
// cameras last saw is then carried on to it by each object's own motion (DroneStreetScene.placeFused), up to
// the limit below past the newest exposure. For tracks that can be carried on: the fused ones.
export class ExposureClock {
  constructor({live=false}={}){this.live=live;}
  receive(stamp, now) {
    const delta=stamp-this.latest;
    if(delta>0&&delta<2&&now-this.arrival<2000){
      const arrivalGap=(now-this.arrival)/1000;
      this.period=this.period==null?delta:mix(this.period,delta,.2);
      this.jitter=mix(this.jitter??0,Math.abs(arrivalGap-this.period),.22);
    }
    this.latest=stamp;this.arrival=now;
  }
  advance(now,heldTime=null,liveTime=null,rejoinTime=null) {
    const elapsed=Math.max(0,(now-(this.wall??now))/1000);
    this.wall=now;
    if(this.latest==null)return null;
    if(finite(heldTime))return this.time=heldTime;
    if(this.time==null)return this.time=this.latest;
    const period=this.period??.45;
    const reserve=Math.min(1.65,Math.max(.14,1.85*period+1.4*(this.jitter??0)));
    const since=Math.min(period,Math.max(0,(now-this.arrival)/1000));
    const buffered=this.live&&finite(liveTime)?Math.min(liveTime,this.latest+.28):this.latest-reserve+since;
    const recovering=finite(rejoinTime)&&rejoinTime>this.time;
    const target=recovering?Math.max(buffered,Math.min(rejoinTime,this.latest)):buffered;
    // Spend the lag over successive wall-clock paints; copying the live
    // timestamp into this clock moves every object at once after a late result.
    const catchUp=recovering||target-this.time>1;
    const rate=1+Math.max(-.18,Math.min(catchUp ? .65 : .18,(target-this.time)*(catchUp ? 1.5 : .55)));
    const limit=finite(liveTime)?Math.max(this.latest,Math.min(liveTime,this.latest+.28)):this.latest;
    // A single blocked paint should not become a step in every visible
    // trajectory. A sustained lower display rate still gets its normal step.
    const cadence=this.paintCadence??.08;
    const budget=Math.max(this.period==null ? .25 : .16,1.65*cadence);
    const advance=Math.min(elapsed*rate,budget);
    if(elapsed>0)this.paintCadence=mix(cadence,Math.min(elapsed,Math.max(.25,2.5*cadence)),.20);
    this.time=Math.max(this.time,Math.min(limit,this.time+advance));
    return this.time;
  }
}

// A missing list entry may be a range overlap. Only continue an established
// camera ID into unoccupied space, using the velocity the tracker already fit.
function occupiesPrediction(track,world,other){
  const isVehicle=vehicles.has(track.label);
  const person=track.label===1||track.label===15;
  if(track.label!==other.label&&!(isVehicle&&vehicles.has(other.label))&&
     !(person&&(other.label===1||other.label===15)))return false;
  const point=other.bodyWorld??other.world;
  if(!point||Math.abs(point[1]-world[1])>1.3)return false;
  const dx=world[0]-point[0],dz=world[2]-point[2];
  if(!isVehicle)return Math.hypot(dx,dz)<(person?.55:track.label===13?1.1:.8);
  const bearing=track.viewAxisDeg??other.viewAxisDeg;
  if(!finite(bearing))return Math.hypot(dx,dz)<2.4;
  const yaw=bearing*Math.PI/180,c=Math.cos(yaw),s=Math.sin(yaw);
  const length=((track.dimensions?.length??4.8)+(other.dimensions?.length??4.8))/2;
  const width=((track.dimensions?.width??2)+(other.dimensions?.width??2))/2;
  return Math.abs(dx*c+dz*s)<.79*width&&Math.abs(dx*s-dz*c)<.77*length;
}

export class StreetTrackFilter {
  constructor() { this.states = new Map(); this.visibility = new CameraTrackVisibility(); }
  clear() { this.states.clear(); this.visibility.clear(); this.time = null; }
  observe(tracks, pose, behindWall) {
    const time = pose.time_s;
    if (this.time != null && (time < this.time || time - this.time > 3.25)) this.clear();
    this.time = time;
    // The wide-angle track already carries its covariance, body axis and
    // predicted position. A second visual filter would charge the same image
    // twice and would turn a noisy class change back into a fresh display ID.
    const filtered=[];
    for(const t of tracks){
      if(!t.kinematic)continue;
      const old=this.states.get(t.id);
      const previous=old?.kinematic&&old.label===t.label?old:null;
      const prior=previous&&time-previous.headingTime<=2.6?previous.viewAxis:null;
      // A roof gives an axis modulo 180 degrees. Keep the same end of the mesh
      // until a photograph actually resolves its front.
      const measured=t.bodyHeadingDeg??t.axisDeg;
      const vehicle=vehicles.has(t.label);
      const axis=!vehicle?null:finite(t.bodyHeadingDeg)?t.bodyHeadingDeg:finite(t.axisDeg)?
        (finite(prior)?prior+turnBetween(prior,t.axisDeg,180):t.axisDeg):prior;
      let heading=vehicle?axis:t.courseDeg;
      if((t.label===1||t.label===15)&&finite(previous?.track.viewHeadingDeg)){
        const last=previous.track.viewHeadingDeg;
        heading=t.motion==='moving'&&finite(t.courseDeg)?mixBearing(last,t.courseDeg,gains(time-previous.time,.20)):last;
      }
      const track={...t,viewHeadingDeg:heading,viewAxisDeg:axis};
      this.states.set(t.id,{kinematic:true,label:t.label,time,viewAxis:axis,track,
        since:previous&&!previous.blocked&&time-previous.time<.55?previous.since:time,
        headingTime:finite(measured)?time:previous?.headingTime??-Infinity});
      filtered.push(track);
    }
    for(const state of this.states.values()){
      if(!state.kinematic||state.blocked||state.time===time)continue;
      const t=state.track,dt=time-state.time,age=(t.age??0)+dt;
      if(state.time-state.since<.20||!(t.hits>=4)||!t.velocity||t.mapKey||t.label===4||
         (t.displayAlpha??1)<.6)continue;
      const hold=vehicles.has(t.label)?.48:t.label===3?.20:.34,fade=vehicles.has(t.label)?.65:.45;
      if(age>=hold+fade)continue;
      const step=t.motion==='moving'?dt:0;
      const shift=p=>p.map((v,i)=>v+step*t.velocity[i]);
      const world=shift(t.world),bodyWorld=t.bodyWorld?shift(t.bodyWorld):null;
      if(filtered.some(other=>occupiesPrediction(t,bodyWorld??world,other))){
        state.blocked=true;continue;
      }
      const f=Math.max(0,(age-hold)/fade);
      filtered.push({...t,world,bodyWorld,age,coasting:true,imageRegion:null,
        displayAlpha:(t.displayAlpha??1)*(1-f*f*(3-2*f))});
    }
    const result = [];
    for (const t of this.visibility.observe(tracks.filter(t=>!t.kinematic),time,pose,behindWall)) {
      if (!dynamic.has(t.label)) {
        if (!t.age || t.remembered) result.push(t);
        continue;
      }
      const raw = t.bodyWorld ?? t.world;
      if (!raw?.every(finite)) continue;
      const vehicle = vehicles.has(t.label);
      let old = this.states.get(t.id);
      if (old && (old.kinematic || old.label !== t.label || time - old.time > 3.25)) old = null;
      if (t.age > 0) {
        if (t.label === 13) result.push({...t, viewHeadingDeg:old?.heading ?? null});
        else if (old) {
          const dt = Math.min(t.age, .45);
          const shift = old.track.motion === 'moving' && old.kinematics ? roadDisplacement(old.kinematics, dt) : null;
          const position = t.filteredWorld ?? (shift ? old.position.map((v,i) => v + shift[i]) : old.position);
          result.push({...t, world:position, bodyWorld:t.bodyWorld ? position : null, viewHeadingDeg:old.heading,viewAxisDeg:old.viewAxis,
            ...(old.stature?{viewHeight:old.stature.height,viewFootY:old.stature.footY}:{}),
            ...(vehicle?{bodyHeadingDeg:old.track.bodyHeadingDeg,bodyObservedAt:old.track.bodyObservedAt,frontDisputed:old.track.frontDisputed}:{})});
        }
        continue;
      }
      if (old && old.time === time) { result.push(old.track); continue; }
      const dt = old ? time - old.time : 0;
      const velocity = t.motion === 'moving' && t.velocity?.length === 3 && t.velocity.every(finite) ? t.velocity : null;
      const walking = t.label === 1;
      let measured=velocity;
      if(vehicle&&velocity&&finite(t.courseDeg)){
        const angle=t.courseDeg*Math.PI/180,speed=Math.hypot(velocity[0],velocity[2]);
        measured=[speed*Math.sin(angle),0,-speed*Math.cos(angle)];
      }
      const history=(old?.history??[]).filter(row=>time-row.time<=1.15);
      history.push({time,p:raw});
      let latent=measured;
      if(!latent&&history.length>=3&&time-history[0].time>=.3){
        const first=history[0],span=time-first.time;
        latent=[(raw[0]-first.p[0])/span,0,(raw[2]-first.p[2])/span];
      }
      const kinematics=roadMotion(t.label,old?.kinematics,latent,dt,t.motion==='stationary');
      const fitted=kinematics&&fitRoadPosition(history,time,kinematics);
      const advance=old?.kinematics&&kinematics&&dt<=1.15?roadDisplacement(old.kinematics,dt):null;
      // A person entering or emerging from a group often has a position before they have a reliable velocity.
      const weight = walking && !velocity ? 1 : gains(dt, walking ? .2 : t.label === 13 ? .48 : t.label===12 ? .40 : .32);
      const position = t.filteredWorld ?? raw.map((x, i) => {
        if (!old) return x;
        const speed = t.motion === 'stationary' ? 0 : (velocity?.[i] ?? old.velocity?.[i] ?? 0);
        const shift=advance&&i!==1?mix(dt*(measured?.[i]??kinematics.velocity[i]),advance[i],.32):dt*speed;
        if(fitted&&i!==1){
          const prior=old.position[i]+shift;
          return mix(prior,fitted[i],gains(dt,walking ? .27 : t.label===12 ? .37 : .32));
        }
        return mix(old.position[i]+shift, x, weight);
      });
      let directed = vehicle ? t.bodyHeadingDeg : t.courseDeg;
      const axis = finite(t.bodyAxisYaw) ? 180 - (t.bodyAxisYaw * 180 / Math.PI - pose.heading_deg) : t.axisDeg;
      let bearing = finite(directed) ? directed : vehicle ? axis : null;
      if (vehicle && !finite(bearing) && velocity && finite(t.courseDeg)) bearing=t.courseDeg%180;
      let disputed = null;
      if (vehicle && finite(bearing)) {
        // Translation constrains the longitudinal axis in either drive or reverse. It never establishes the nose.
        if (t.motion === 'moving' && t.speed > 1 && finite(t.courseDeg)) {
          const courseWeight=t.hits>=3 ? Math.min(.9,.55+.055*t.speed) : .45;
          bearing = mixBearing(bearing, t.courseDeg, courseWeight, 180);
        }
        if (finite(directed) && finite(old?.front) && Math.abs(turnBetween(old.front, bearing)) > 115) {
          const stamp=t.bodyObservedAt??time,prior=old.disputed;
          disputed=prior&&Math.abs(turnBetween(prior.deg,bearing))<32?
            {...prior,last:stamp,count:prior.count+Number(stamp>prior.last)}:{deg:bearing,since:stamp,last:stamp,count:1};
          if(disputed.count<2||stamp-disputed.since<.28)directed=null;
        }
      }
      // A silhouette axis has two equivalent ends. A confirmed nose and travel direction remain distinct.
      const period = finite(directed) ? 360 : 180;
      let heading = null;
      if (finite(bearing)) {
        const firstFront = vehicle && finite(directed) && (!finite(old?.front)||Boolean(disputed));
        // Once the nose is resolved, choose the observed end of the previous unsigned axis immediately.
        const previous = firstFront && finite(old?.heading) ? mixBearing(bearing, old.heading, 1, 180) : old?.heading;
        heading = finite(previous) ? mixBearing(previous, bearing, gains(dt, walking ? .2 : .4), period) : bearing;
      } else if (old && (walking || time - old.headingTime <= (vehicle?1.2:.6))) heading = old.heading;
      // Carry a continuous, unsigned body axis independently of the end that
      // the camera identified as the nose. A change of sign is never a U-turn.
      let viewAxis=heading;
      if(vehicle && finite(old?.viewAxis) && finite(bearing)){
        const turn=turnBetween(old.viewAxis,bearing,180);
        const limit=(t.label===12?30:55)*dt;
        const delta=Math.max(-limit,Math.min(limit,turn*gains(dt,.24)));
        viewAxis=(old.viewAxis+delta+360)%360;
      }else if(vehicle && old && !finite(bearing))viewAxis=heading==null?null:old.viewAxis;
      if(vehicle&&finite(viewAxis)&&finite(directed))heading=mixBearing(heading,viewAxis,1,180);
      const track = {...t, world:position, bodyWorld:t.bodyWorld ? position : null, viewHeadingDeg:heading};
      const stature = walking ? pedestrianStature(old?.stature, t, time, raw[1]) : null;
      if(stature){track.viewHeight=stature.height;track.viewFootY=stature.footY;}
      if(vehicle){track.viewAxisDeg=viewAxis;track.frontDisputed=Boolean(disputed&&!finite(directed));}
      if(kinematics){
        track.kinematics=kinematics;
        if(velocity||t.motion==='stationary'){track.velocity=kinematics.velocity;track.speed=kinematics.speed;}
        if(vehicle&&finite(t.courseDeg)&&kinematics.speed>.12)track.courseDeg=(kinematics.bearing*180/Math.PI+360)%360;
      }
      if(walking||vehicle)track.cameraPosition=raw;
      if (vehicle) track.bodyHeadingDeg = finite(directed) ? heading : null;
      if (finite(t.courseDeg) && !vehicle) track.courseDeg = heading;
      this.states.set(t.id, {label:t.label, time, position, velocity:kinematics?.velocity??velocity, kinematics, history, heading, viewAxis, track, disputed, stature,
        front:vehicle && finite(directed) ? heading : old?.front,
        headingTime:finite(bearing) ? time : old?.headingTime ?? -Infinity});
      result.push(track);
    }
    for (const [id,state] of this.states) if(time-state.time>3.25)this.states.delete(id);
    return [...filtered,...uniqueVehicleBodies(result)];
  }
}

// A single offset centre often lies off a plausible path even though the
// adjoining photos agree on both position change and wheel motion. Bound the
// middle sample around its time-weighted chord. A curve with acceleration A
// can naturally depart from the chord by up to A * a * b / 2.
function bracketVehicleCentre(left,track,right,a,b,presentedLeft){
  if(!left?.kinematic||!right?.kinematic||left.label!==track.label||right.label!==track.label||
     [left,track,right].some(t=>t.age||t.motion!=='moving'||!t.bodyWorld||!t.velocity)||
     !(left.seen<track.seen&&track.seen<right.seen)||Math.max(a,b)>.40)return track;
  const p=presentedLeft?.bodyWorld??left.bodyWorld,q=track.bodyWorld,r=right.bodyWorld;
  const dx=r[0]-p[0],dz=r[2]-p[2],length=Math.hypot(dx,dz),span=a+b;
  if(length<.62*span)return track;
  const fx=dx/length,fz=dz/length,profile=roadProfile(track.label);
  for(const end of [left,right]){
    const [vx,,vz]=end.velocity,along=vx*fx+vz*fz;
    if(along<.70*Math.hypot(vx,vz)||Math.abs(along-length/span)>.70+profile.brake*span)return track;
  }
  const f=a/span,cx=p[0]+f*dx,cz=p[2]+f*dz;
  const ex=q[0]-cx,ez=q[2]-cz,along=ex*fx+ez*fz,side=-ex*fz+ez*fx;
  const boundedAlong=limitMagnitude(along,.025+.5*profile.brake*a*b);
  const boundedSide=limitMagnitude(side,.025+.5*profile.lateral*a*b);
  if(along===boundedAlong&&side===boundedSide)return track;
  return {...track,bodyWorld:[cx+boundedAlong*fx-boundedSide*fz,q[1],cz+boundedAlong*fz+boundedSide*fx]};
}

// Refine the middle exposure at its own timestamp while the two views wait for the next camera frame.
// A constant-velocity target lies on the time-weighted chord even with irregular capture intervals.
export function refineStreetFrame(before, middle, after) {
  if (!before || !middle || !after) return;
  const a=middle.time_s-before.time_s, b=after.time_s-middle.time_s;
  if (!(a>0 && b>0) || Math.max(a,b)>.90) return;
  const f=a/(a+b);
  // The paired view already buffers these exposures. Bridge a missing ID only
  // when both real endpoints agree, and never add it to the camera census.
  if(a+b<=.40){
    const present=new Set(middle.tracks.map(t=>t.mapKey??t.id));
    for(const [id,left] of before.observed){
      const right=after.observed.get(id);
      if(left.fused)continue;
      if(present.has(id)||!right||Boolean(left.kinematic)!==Boolean(right.kinematic)||right.age||left.label!==right.label||
         ![1,2,3,9,10,11,12,13,15].includes(left.label))continue;
      if(left.kinematic?(left.hits<3||right.hits<3||left.age>.30):left.age)continue;
      const p=left.bodyWorld??left.world,q=right.bodyWorld??right.world;
      if(Math.hypot(p[0]-q[0],p[2]-q[2])>.5+(a+b)*(left.label===1?3:16))continue;
      const world=roadBridge(left,right,a+b,f)??p.map((v,i)=>mix(v,q[i],f));
      const occupied=middle.tracks.some(t=>{
        const equivalent=t.label===left.label||left.kinematic&&vehicles.has(t.label)&&vehicles.has(left.label);
        if(!equivalent||t.age&&!left.kinematic)return false;
        const other=t.bodyWorld??t.world;
        const distance=Math.hypot(world[0]-other[0],world[2]-other[2]);
        if(distance>(left.label===1?.85:1.5))return false;
        if(left.kinematic&&distance<(vehicles.has(left.label)?.95:.25))return true;
        // A neighbour present in both endpoint photos has independent support.
        const l=before.observed.get(t.id),r=after.observed.get(t.id);
        return !l||l.age||!r||r.age;
      });
      if(occupied)continue;
      middle.tracks.push({...left,world,bodyWorld:left.bodyWorld?world:null,age:(left.age??0)+a,coasting:true,imageRegion:null,
        viewHeadingDeg:mixBearing(left.viewHeadingDeg,right.viewHeadingDeg,f,vehicles.has(left.label)?180:360)});
    }
  }
  middle.tracks=middle.tracks.map(current=>{
    const t=middle.observed.get(current.mapKey??current.id)??current;
    // A fused track is one estimate already: nothing here corrects it again.
    if(t.fused)return t;
    if(t.kinematic&&vehicles.has(t.label)&&!t.age){
      return bracketVehicleCentre(before.observed.get(t.id),t,after.observed.get(t.id),a,b,before.byKey?.get(t.id));
    }
    if (t.kinematic || t.age || ![1,2,9,11,12].includes(t.label)) return t;
    const left=before.observed.get(t.id), right=after.observed.get(t.id);
    if (!left || !right || left.age || right.age || left.label!==t.label || right.label!==t.label) return t;
    const p=left.bodyWorld??left.world, q=t.bodyWorld??t.world, r=right.bodyWorld??right.world;
    const model=t.kinematics;
    let dx,dz;
    if(t.cameraPosition&&left.cameraPosition&&right.cameraPosition){
      const l=left.cameraPosition,c=t.cameraPosition,n=right.cameraPosition;
      // Bidirectional correction at the middle exposure, in world coordinates.
      // Remove the measured model's displacement on each side before averaging.
      const prev=model?roadDisplacement(model,-a):[0,0,0],next=model?roadDisplacement(model,b):[0,0,0];
      const centre=k=>.28*c[k]+.72*mix(l[k]-prev[k],n[k]-next[k],f);
      dx=centre(0)-q[0];dz=centre(2)-q[2];
    }else{
      const bridge=roadBridge(left,right,a+b,f);
      dx=(bridge?.[0]??mix(p[0],r[0],f))-q[0];dz=(bridge?.[2]??mix(p[2],r[2],f))-q[2];
    }
    const distance=Math.hypot(q[0]-middle.pose.east_m,q[2]+middle.pose.north_m);
    const allowance=t.label===1?.20+.017*distance:.42+.032*distance;
    // Bound the correction when the target brakes, turns or changes its visible side.
    const weight=(t.cameraPosition ? .94 : .68)*Math.min(1,allowance/Math.max(1e-5,Math.hypot(dx,dz)));
    const position=[q[0]+weight*dx,q[1],q[2]+weight*dz];
    let heading=t.viewHeadingDeg;
    if ([left.viewHeadingDeg,heading,right.viewHeadingDeg].every(finite)) {
      const axis=vehicles.has(t.label)&&![left,t,right].every(o=>finite(o.bodyHeadingDeg));
      const period=axis?180:360;
      const chord=mixBearing(left.viewHeadingDeg,right.viewHeadingDeg,f,period);
      if(Math.abs(turnBetween(heading,chord,period))<40)heading=mixBearing(heading,chord,.55,period);
    }
    const out={...t,world:position,bodyWorld:t.bodyWorld?position:null,viewHeadingDeg:heading};
    if(finite(t.bodyHeadingDeg))out.bodyHeadingDeg=heading;
    if(!vehicles.has(t.label)&&finite(t.courseDeg))out.courseDeg=heading;
    return out;
  });
  middle.tracks=[...middle.tracks.filter(t=>t.kinematic),...uniqueVehicleBodies(middle.tracks.filter(t=>!t.kinematic))];
  middle.byKey=new Map(middle.tracks.map(t=>[t.mapKey??t.id,t]));
}

// Both panels call this with the same presentation time. A late or missing observation is held at its endpoint.
export function bracket(frames, time) {
  let i = 0;
  while (i + 1 < frames.length && frames[i + 1].time_s <= time) i++;
  const a = frames[i], b = frames[i + 1] ?? a;
  if (!a) return null;
  const f = a === b ? 0 : Math.max(0, Math.min(1, (time - a.time_s) / (b.time_s - a.time_s)));
  return {a, b, f};
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {CameraCanineHistory} from '../../../../digital_twin/visualization/web/camera_canine_observation.js';
import {uniqueVehicleBodies} from '../../../../digital_twin/visualization/web/camera_vehicle_duplicates.js';
import {roadMotion,roadDisplacement,roadBridge} from '../../../../digital_twin/visualization/web/camera_road_kinematics.js';
import {advanceVehicleBody,correctTrafficMotion,forecastTrafficMotion,startTrafficMotion,trafficMeasurement} from '../../../../digital_twin/visualization/web/camera_traffic_dynamics.js';
import {correctMotion,forecastMotion,wallHides} from '../../../../digital_twin/visualization/web/camera_motion_estimate.js';
import {ExposureClock,StreetTrackFilter,bracket,mixBearing,presentVehiclePosition,turnBetween,refineStreetFrame,vehicleCoordinate,
  vehicleGroundInterpolation,vehiclePresentationHeading} from '../../../../digital_twin/visualization/web/drone_street_motion.js';

const pose = time => ({time_s:time, heading_deg:90});

test('bus tyres follow a supported axis through a camera gap and release it on the first photographed turn',()=>{
  const dt=.05,bus={label:12,motion:'moving',hits:18,viewAxisDeg:0,laneBearingDeg:0,
    laneIntent:'keeping',velocity:[0,0,-5],age:0};
  let view=presentVehiclePosition(null,{...bus,seen:0},null,0,0,0,0);
  for(let i=1;i<=10;i++){
    const t=i*dt;
    view=presentVehiclePosition(view,{...bus,seen:t},null,0,t,0,-5*t);
  }
  for(let i=1;i<=13;i++){
    const t=.5+i*dt,prior=view;
    view=presentVehiclePosition(prior,{...bus,seen:.5,age:i*dt,velocity:[2.1,0,-5]},null,0,t,2.6,-5*t);
    if(i>=7)assert.ok(Math.abs(view.x-prior.x)<.016,'a forecast dragged the bus across its photographed lane');
  }
  const radians=Math.PI/5,vx=5*Math.sin(radians),vz=-5*Math.cos(radians);
  const turning={...bus,seen:1.2,laneBearingDeg:null,laneIntent:'maneuver',viewAxisDeg:36,velocity:[vx,0,vz]};
  const after=presentVehiclePosition(view,turning,null,0,1.2,view.x-1,view.z-.40);
  const crossSpeed=((after.x-view.x)*Math.cos(radians)+(after.z-view.z)*Math.sin(radians))/dt;
  assert.ok(Math.abs(crossSpeed)>.60,'a new photographed turn inherited the old gap slip restriction');
});

test('progressing bus photographs close sustained position lag; repainting one range fix cannot',()=>{
  const bus={label:12,viewAxisDeg:0,motion:'moving',age:0,positionSigma:.45,
    laneIntent:'maneuver',velocity:[0,0,-2.4]};
  function run(fresh){
    let shown=presentVehiclePosition(null,{...bus,seen:0,bodyWorld:[0,0,-2]},null,0,0,0,0);
    for(let i=1;i<=20;i++){
      const t=.05*i,z=-2-4.5*t,observation={...bus,seen:fresh?t:0,bodyWorld:[0,0,fresh?z:-2]};
      const next=presentVehiclePosition(shown,observation,null,0,t,0,z);
      const speed=(shown.z-next.z)/.05;
      assert.ok(speed>=0&&speed<7.5);
      assert.equal(next.vz,bus.velocity[2]);
      if(!fresh)assert.ok(speed<=3.851,'repainting a single bus centre authorized acceleration');
      shown=next;
    }
    return shown.z;
  }
  assert.ok(Math.abs(run(true)+6.5)<1,'camera-confirmed centre remained behind its photographs');
  assert.ok(run(false)>-4);
});

test('a moving bus keeps rolling within uncertain depth, then follows optical braking, stop and reverse',()=>{
  const bus={label:12,viewAxisDeg:0,laneIntent:'maneuver',age:0,positionSigma:.45};
  let shown,z=0,speed=1.8;
  for(let i=0;i<=70;i++){
    const time=i*.05,priorSpeed=speed;
    speed=time<1.1?1.8:time<1.7?Math.max(0,1.8-3*(time-1.1)):time<2.2?0:-Math.min(1.6,(time-2.2)*1.6);
    z-=.025*(priorSpeed+speed);
    const target=z+(time<1.1?1.25:0);
    const observed={...bus,motion:speed===0?'stationary':'moving',seen:time,velocity:[0,0,-speed],bodyWorld:[0,0,target]};
    const next=presentVehiclePosition(shown,observed,null,0,time,0,i?target:0);
    if(i===10)assert.ok(next.z<-.47,'the same uncertain range fix removed most wheel movement twice');
    if(time>=1.75&&time<=2.15)assert.ok(Math.abs(next.z-shown.z)<.012,'a stopped bus continued rolling');
    if(time>=2.50)assert.ok(next.z>shown.z,'observed reversing wheels remained pinned');
    shown=next;
  }
});

test('a repeated older bracket and a confirmed stop cannot seed bus optical progress',()=>{
  const bus={label:12,viewAxisDeg:0,velocity:[0,0,-2],motion:'moving',age:0,laneIntent:'maneuver'};
  let view=presentVehiclePosition(null,{...bus,seen:0},null,0,0,0,0);
  for(let i=1;i<=10;i++){
    const t=.05*i,bodyWorld=[0,0,-4*t];
    view=presentVehiclePosition(view,{...bus,bodyWorld,seen:t},null,0,t,0,bodyWorld[2]);
  }
  assert.ok(view.busProgress.span>.25);
  const late=presentVehiclePosition(view,{...bus,seen:.35,bodyWorld:[0,0,3]},null,0,.54,0,-2.1);
  assert.equal(late.busProgress,view.busProgress);
  const stopped=presentVehiclePosition(late,{...bus,seen:.58,bodyWorld:[0,0,-2.1],motion:'stationary',velocity:[0,0,0]},
    null,0,.58,0,-2.1);
  assert.equal(stopped.busProgress,null);
  const resumed=presentVehiclePosition(stopped,{...bus,seen:.64,bodyWorld:[0,0,-2.2]},null,0,.64,0,-2.2);
  assert.equal(resumed.busProgress.span,0);
});

test('successive photos of a straight bus constrain side drift and a photographed turn releases it',()=>{
  const bus={label:12,viewAxisDeg:0,laneIntent:'maneuver',motion:'moving',velocity:[0,0,-5],age:0};
  const dt=.04;
  let shown=presentVehiclePosition(null,{...bus,seen:0},null,0,0,0,0);
  for(let i=1;i<=19;i++){
    const time=i*dt,prior=shown;
    shown=presentVehiclePosition(prior,{...bus,seen:time},null,0,time,i>=9?1.25:0,-5*time);
    if(i>=11)assert.ok(Math.abs(shown.x-prior.x)<=.54*dt,'range correction steered the bus sideways');
  }
  const before=shown,angle=Math.PI/6;
  const velocity=[5*Math.sin(angle),0,-5*Math.cos(angle)];
  for(let i=1;i<=5;i++){
    const time=(19+i)*dt;
    shown=presentVehiclePosition(shown,{...bus,seen:time,velocity,viewAxisDeg:30},null,0,time,
      before.x+1+i*dt*velocity[0],before.z+i*dt*velocity[2]);
  }
  assert.ok(shown.x-before.x>.19,'the new optical body direction must release the old straight constraint');
});

test('repainting one photograph cannot establish a straight bus body',()=>{
  const bus={label:12,viewAxisDeg:0,laneIntent:'maneuver',motion:'moving',velocity:[0,0,-5],age:0,seen:0};
  let shown=presentVehiclePosition(null,bus,null,0,0,0,0),before;
  for(let i=1;i<=25;i++){
    const time=i*.04;
    if(i===11)before=shown;
    shown=presentVehiclePosition(shown,bus,null,0,time,i>=11?1.25:0,-5*time);
  }
  assert.ok(shown.x-before.x>.52,'paint time alone manufactured optical direction support');
});

test('registering a depth step cannot push a creeping car, van or bus against its observed wheels',()=>{
  for(const label of [2,11,12])for(const direction of [-1,1]){
    const speed=direction*.72;
    const track={label,viewAxisDeg:0,laneBearingDeg:0,laneIntent:'keeping',
      motion:'moving',velocity:[0,0,speed],age:0};
    let shown=presentVehiclePosition(null,track,null,0,0,1.6,0),oldSpeed=.72;
    for(let i=1;i<=36;i++){
      const time=i*.08;
      const rangeBias=i>=5&&i<21?-2.1*direction:0;
      const next=presentVehiclePosition(shown,{...track,seen:time},null,0,time,1.6,time*speed+rangeBias);
      const displayedSpeed=direction*(next.z-shown.z)/.08;
      assert.ok(displayedSpeed>.14&&displayedSpeed<1.30,'range correction displaced label '+label+' at '+displayedSpeed);
      assert.ok(Math.abs(displayedSpeed-oldSpeed)<.33,'abrupt display speed change for label '+label);
      oldSpeed=displayedSpeed;
      shown=next;
    }
    assert.ok(Math.abs(shown.z-36*.08*speed)<.35);
  }
});

test('unbracketed paints spend only the validated forecast and keep their place on the next observation',()=>{
  for(const reliable of [false,true]){
    const velocity=[0,0,-6],origin=-11;
    const forecast=reliable?{horizon:.36}:null;
    const track={label:2,viewAxisDeg:0,laneIntent:'keeping',laneBearingDeg:0,
      motion:'moving',velocity,age:0,seen:2,travelForecast:forecast};
    let shown=presentVehiclePosition(null,track,null,0,2,0,origin);
    for(const gap of [.03,.08,.14,.22,.28]){
      const advance=reliable?-.12*Math.expm1(-gap/.12):0;
      shown=presentVehiclePosition(shown,track,null,0,2+gap,0,origin+advance*velocity[2],2);
      assert.ok(Math.abs(shown.z-origin-advance*velocity[2])<1e-7);
    }
    const next=presentVehiclePosition(shown,{...track,seen:2.3},null,0,2.3,0,origin-1.8);
    assert.ok(next.z<=shown.z&&shown.z-next.z<.22);
  }
});

test('new late photographs advance both forward and backing wheels while a continuing gap cannot move a held model',()=>{
  const dt=.04;
  for(const label of [2,12])for(const vz of [-4,2]){
    const track={label,viewAxisDeg:0,laneIntent:'keeping',laneBearingDeg:0,hits:12,
      motion:'moving',velocity:[0,0,vz],travelForecast:null,age:0};
    let shown=presentVehiclePosition(null,track,null,0,2,0,0);
    for(let i=1;i<=45;i++){
      const time=2+i*dt;
      const exposure=i<=35?Math.max(2,time-.12):time;
      const previous=shown;
      shown=presentVehiclePosition(shown,{...track,seen:exposure},null,0,time,0,vz*(exposure-2),
        i<=35?exposure:null);
      const advance=(shown.z-previous.z)/vz;
      assert.ok(advance>=-1e-8&&advance<1.56*dt,'unbounded frame rejoin '+advance);
      if(i<=35||i===45)assert.ok(Math.abs(shown.z-vz*(exposure-2))<1e-6);
    }
  }
});

test('a road-constrained track does not steer across a lane when clipped centres oscillate',()=>{
  let shown,drift=0;
  for(let step=0;step<=55;step++){
    const time=step*.08,noisy=step>=8;
    const side=noisy?(Math.floor((step-8)/7)%2 ? -1 : 1):0;
    const track={label:2,motion:'moving',age:0,seen:time,viewAxisDeg:side*23,
      velocity:[side*1.65,0,-4],laneIntent:side?'maneuver':'keeping',laneBearingDeg:side?undefined:0,
      roadMotion:{road:1,x:-1.6,z:-4*time,bearing:0}};
    shown=presentVehiclePosition(shown,track,null,0,time,-1.6+1.7*side,-4*time);
    drift=Math.max(drift,Math.abs(shown.x+1.6));
  }
  assert.ok(drift<.15,'shifted '+drift+' m within one lane');
  assert.ok(Math.abs(shown.z+55*.08*4)<.12);
  for(let step=56;step<=80;step++){
    const time=step*.08;
    const moving={label:2,motion:'moving',age:0,seen:time,viewAxisDeg:32,
      velocity:[1.8,0,-3.2],laneIntent:'maneuver'};
    shown=presentVehiclePosition(shown,moving,null,0,time,-1.6+(step-55)*.144,-17.6-(step-55)*.256);
  }
  assert.ok(shown.x>1.25,'failed to follow a photographed lane change');
});

test('a confirmed road path gradually corrects a large initial lateral offset',()=>{
  let shown,previousX=-3.2;
  for(let i=0;i<=45;i++){
    const time=i*.08;
    const track={label:2,motion:'moving',age:0,seen:time,viewAxisDeg:0,velocity:[0,0,-4],
      roadMotion:{road:1,x:-1.6,z:-4*time,bearing:0}};
    shown=presentVehiclePosition(shown,track,null,0,time,-3.2,-4*time);
    assert.ok(shown.x>=previousX-1e-8&&shown.x-previousX<.060);
    previousX=shown.x;
  }
  assert.ok(shown.x>-2.15,'a confirmed lane had a lingering error of '+Math.abs(shown.x+1.6)+' m');
});
test('a clipped single-lens return preserves observed transverse motion and braking',()=>{
  const range=z=>trafficMeasurement([0,1,z],[0,0,1],14,.65,2,false);
  const filter=startTrafficMotion(range(0),0);
  filter.state=[0,0,1,1];filter.velocityKnown=true;
  const forecast=forecastTrafficMotion(filter,2,.48);
  const update=(dz,weakRadial)=>{
    const measurement=range(forecast.world[2]+dz);
    measurement.position[0]=forecast.world[0]+.4;
    measurement.weakRadial=weakRadial;
    return correctTrafficMotion(filter,forecast,measurement,2,'weak',undefined,true,false).state;
  };
  const strongRange=update(.55,false),clipped=update(.55,true);
  assert.ok(strongRange[3]>forecast.state[3]+.1);
  assert.ok(Math.abs(clipped[3]-forecast.state[3])<1e-9);
  assert.ok(clipped[2]>forecast.state[2]+.1&&Math.abs(clipped[2]-strongRange[2])<1e-9);
  const braking=update(-.36,true);
  assert.ok(braking[3]<forecast.state[3]&&braking[3]>0);
  assert.equal(braking[3],update(-.36,false)[3]);
});

test('a constant speed car and bus keep their optical speed through changes of lens range bias',()=>{
  for(const label of [2,12]){
    let filter=null,time=0,peakSpeedError=0;
    for(let i=0;i<110;i++){
      time+=[.04,.08,.12][i%3];
      const lens=time>3&&time<5?2:4;
      const rangeError=lens===2?1.8:0;
      const measurement=trafficMeasurement([0,1,-4*time+rangeError],[0,-.28,-.96],20,.72,label,false);
      measurement.lens=lens;
      if(filter){
        const forecast=forecastTrafficMotion(filter,label,time);
        filter=correctTrafficMotion(filter,forecast,measurement,label,'strong',0,true,false);
      }else filter=startTrafficMotion(measurement,time);
      if(time>2.5)peakSpeedError=Math.max(peakSpeedError,Math.abs(filter.state[3]+4));
    }
    assert.ok(peakSpeedError<.85,`label ${label} misread the lens change as ${peakSpeedError} m/s of speed change`);
    assert.ok(Math.abs(filter.state[1]+4*time)<.25);
  }
});

test('wheel speed follows sustained acceleration and curving travel at the current exposure time',()=>{
  for(const label of [2,12]){
    const acceleration=label===2?2.2:1.45;
    let filter=null,time=0,x=0,z=0,lastVx=0,lastVz=-4;
    let speedError=0,positionError=0;
    for(let i=0;i<78;i++){
      const dt=[.04,.08,.13][i%3];
      time+=dt;
      const elapsed=Math.max(0,time-2),heading=.12*elapsed;
      const speed=4+acceleration*elapsed,vx=speed*Math.sin(heading),vz=-speed*Math.cos(heading);
      x+=.5*dt*(vx+lastVx);z+=.5*dt*(vz+lastVz);
      lastVx=vx;lastVz=vz;
      const measurement=trafficMeasurement([x,1,z],[0,-.30,-.95],17,.72,label,false);
      measurement.lens=2;
      filter=filter?correctTrafficMotion(filter,forecastTrafficMotion(filter,label,time),measurement,label,'strong',heading,true,false):
        startTrafficMotion(measurement,time);
      if(time>3.7){
        speedError=Math.max(speedError,Math.hypot(filter.state[2]-vx,filter.state[3]-vz));
        positionError=Math.max(positionError,Math.hypot(filter.state[0]-x,filter.state[1]-z));
      }
    }
    assert.ok(speedError<.65,`label ${label} trailed the accelerating turn by ${speedError} m/s`);
    assert.ok(positionError<.25,`label ${label} trailed the accelerating turn by ${positionError} m`);
  }
});

test('alternating optical depth does not add metres of wheel travel at irregular exposure times',()=>{
  for(const label of [2,11,12]){
    const velocity=[0,0,-4];
    const track={label,viewAxisDeg:0,laneBearingDeg:0,laneIntent:'keeping',motion:'moving',age:0,velocity};
    let body={time:0,world:[0,1,0],velocity};
    let shown=presentVehiclePosition(null,track,null,0,0,0,0);
    let bodyError=0,shownError=0,time=0;
    for(let i=0;i<60;i++){
      const dt=[.04,.08,.12][i%3];
      time+=dt;
      const depth=-4*time+(Math.floor(i/2)%2?.60:-.60);
      const forecast={time,world:[0,1,depth],velocity};
      const nextBody=advanceVehicleBody(body,forecast,label,0,true,false,2,true);
      const nextShown=presentVehiclePosition(shown,track,null,0,time,0,depth);
      bodyError+=Math.abs(nextBody.world[2]-body.world[2]+4*dt);
      shownError+=Math.abs(nextShown.z-shown.z+4*dt);
      body=nextBody;shown=nextShown;
    }
    assert.ok(bodyError<5,`label ${label} had ${bodyError} m excess longitudinal corrections`);
    assert.ok(shownError<5,`label ${label} had ${shownError} m excess longitudinal corrections on screen`);
    assert.ok(Math.abs(body.world[2]+4*time)<.20&&Math.abs(shown.z+4*time)<.20);
  }
});

test('a returning bus corrects its displayed pose without a camera-frame jump, then follows a real turn',()=>{
  const bus={label:12,viewAxisDeg:0,velocity:[0,0,-4],laneIntent:'keeping'};
  let view=presentVehiclePosition(null,bus,null,0,0,1.5,0);
  for(let i=1;i<=24;i++){
    const t=i*.05;
    const current=presentVehiclePosition(view,bus,null,0,t,1.5+(i%2?.9:-.9),2-4*t);
    assert.ok(Math.abs(current.x-view.x)<=.0330001);
    assert.ok(Math.abs(current.z-view.z+.2)<=.1200001);
    view=current;
  }
  assert.ok(Math.abs(view.z-(2-4*1.2))<.09);
  assert.equal(presentVehiclePosition(view,bus,null,0,view.time,8,8),view);
  const turn={...bus,velocity:[2,0,-3],viewAxisDeg:34,laneIntent:'maneuver'};
  const end=presentVehiclePosition(view,turn,turn,.5,view.time+.1,view.x+.21,view.z-.32);
  assert.ok(end.x>view.x+.15&&end.z<view.z-.30,JSON.stringify(end));
  assert.ok(end.vx>0&&end.vx<turn.velocity[0],JSON.stringify(end));
});

test('repeated bus sightings close a persistent along-track lag without reversing on a range step',()=>{
  const bus={label:12,motion:'moving',viewAxisDeg:0,age:0,velocity:[0,0,-2.7],laneIntent:'maneuver'};
  let shown=presentVehiclePosition(null,{...bus,seen:0},null,0,0,0,0);
  let time=0;
  for(let i=0;i<52;i++){
    time+=[.05,.13,.07][i%3];
    const target=-4.5*time+(i===27?1.4:0);
    const next=presentVehiclePosition(shown,{...bus,seen:time},null,0,time,0,target);
    assert.ok(next.z<=shown.z);
    shown=next;
  }
  assert.ok(Math.abs(shown.z+4.5*time)<.85,'along-track lag '+(shown.z+4.5*time));
});

test('a bus braking behind an obstruction has bounded registration after a stalled display',()=>{
  const bus={label:12,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-4],laneIntent:'keeping'};
  const before=presentVehiclePosition(null,bus,null,0,0,1.6,0);
  const stopped={...bus,velocity:[0,0,0]};
  const first=presentVehiclePosition(before,stopped,null,0,.64,1.6,-4.75);
  assert.ok(first.z > -4.1, JSON.stringify(first));
  assert.ok(first.z < -1.55 && first.vz < -1.6, JSON.stringify(first));
  let current=first;
  for(let i=1;i<=55;i++){
    current=presentVehiclePosition(current,stopped,null,0,.64+i*.033,1.6,-4.75);
  }
  assert.ok(Math.abs(current.z+4.75)<.10 && current.vz===0, JSON.stringify(current));
  const late=presentVehiclePosition(before,stopped,null,0,1.02,1.6,-5.3);
  assert.ok(late.z>-4.8&&late.z<-2.1&&late.vz<0,JSON.stringify(late));
});

test('a turning bus separates an optical range step from longitudinal acceleration',()=>{
  const axis=.36,dx=Math.sin(axis),dz=-Math.cos(axis),velocity=speed=>[speed*dx,0,speed*dz];
  const previous={time:2,world:[0,1.55,0],velocity:velocity(4)};
  const next=advanceVehicleBody(previous,{time:2.1,world:[4*dx,1.55,4*dz],velocity:velocity(11)},
    12,axis,false,true,1.4);
  assert.ok(Math.abs(Math.hypot(next.velocity[0],next.velocity[2])-4.17)<1e-9);
  assert.ok(next.world[0]*dx+next.world[2]*dz>.42);
});

test('an unresolved car lane limits alternating range fixes while a verified lane change still moves laterally',()=>{
  const start={time:0,world:[1.6,.72,0],velocity:[0,0,-4]};
  let keeping=start;
  const dt=.08;
  let totalSideways=0;
  for(let i=1;i<=12;i++){
    const direction=i%2?1:-1;
    const last=keeping;
    keeping=advanceVehicleBody(last,{time:i*dt,world:[1.6+.36*direction,.72,-4*i*dt],
      velocity:[2*direction,0,-4]},2,0,false,false,2);
    totalSideways+=Math.abs(keeping.world[0]-last.world[0]);
  }
  assert.ok(totalSideways<.24,totalSideways);
  assert.ok(Math.abs(keeping.world[2]+4*12*dt)<.001);
  const changed=advanceVehicleBody(start,{time:dt,world:[1.9,.72,-4*dt],
    velocity:[1.4,0,-4]},2,0,false,true,2);
  assert.ok(changed.velocity[0]>1.3&&changed.world[0]>1.72,JSON.stringify(changed));
});

test('a bus with no recent photo cannot accelerate into a forward range correction',()=>{
  const previous={time:2,world:[1.6,1.55,0],velocity:[0,0,-4]};
  const forecast={time:2.1,world:[1.6,1.55,-2.5],velocity:[0,0,-7]};
  const coasting=advanceVehicleBody(previous,forecast,12,0,true,false,1.4,false);
  assert.equal(coasting.velocity[2],-4);
  assert.ok(coasting.world[2]>=-.4650001);
  const observed=advanceVehicleBody(coasting,{...forecast,time:2.2},12,0,true,false,0,true);
  assert.ok(Math.abs(observed.velocity[2]+4.17)<1e-9);
});

test('a bus returning after a long occlusion corrects its range over later draws',()=>{
  const bus={label:12,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-3],laneIntent:'keeping'};
  const hidden=presentVehiclePosition(null,bus,null,0,0,1.7,0);
  const returning=presentVehiclePosition(hidden,bus,null,0,1.8,1.7,-8);
  assert.ok(Math.abs(returning.z+5.4)<=.432001,JSON.stringify(returning));
  assert.equal(returning.vz,-3);
  const next=presentVehiclePosition(returning,bus,null,0,1.84,1.7,-8.12);
  assert.ok(next.z<returning.z&&returning.z-next.z<=.216001);
});

test('a coasting bus does not accelerate into an unobserved position correction',()=>{
  const bus={label:12,viewAxisDeg:0,velocity:[0,0,-4],age:0};
  const visible=presentVehiclePosition(null,bus,null,0,0,1.7,0);
  const predicted={...bus,velocity:[0,0,-7],age:.55};
  const next=presentVehiclePosition(visible,predicted,null,0,.10,1.7,-1);
  assert.equal(next.vz,-4);
  assert.ok(next.z>=-.459&&next.z<-.4,JSON.stringify(next));
});

test('a missed bus exposure and its return bound distance registration independently of wheel speed',()=>{
  const bus={label:12,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-4],age:0};
  const before=presentVehiclePosition(null,bus,null,0,0,1.7,0);
  const unseen=presentVehiclePosition(before,{...bus,age:.31,velocity:[0,0,-10]},null,0,.1,1.7,-2);
  assert.equal(unseen.vz,-4);
  assert.ok(unseen.z>=-.442001,JSON.stringify(unseen));
  const returned=presentVehiclePosition(unseen,bus,null,0,.2,1.7,-3);
  assert.equal(returned.vz,-4);
  assert.ok(Math.abs(returned.z-unseen.z+.4)<=.130001,JSON.stringify(returned));
});

test('a faster bus estimate at reacquisition only changes wheel speed near the new exposure',()=>{
  const bus={label:12,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-4],laneIntent:'keeping'};
  const before=presentVehiclePosition(null,bus,null,0,0,1.7,0);
  const faster={...bus,age:0,velocity:[0,0,-11]};
  const after=presentVehiclePosition(before,faster,null,0,.75,1.7,-7);
  assert.ok(-after.vz<=4+1.7*.18+1e-9,JSON.stringify(after));
  assert.ok(after.z< -3&&after.z> -3.5,JSON.stringify(after));
});

test('a moving car keeps its lane and respects its acceleration limit after a depth step',()=>{
  const car={label:2,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-3],laneIntent:'keeping'};
  const before=presentVehiclePosition(null,car,null,0,0,1.7,0);
  const noisy={...car,velocity:[1.5,0,-10]};
  const after=presentVehiclePosition(before,noisy,null,0,.07,1.8,-.80);
  assert.ok(-after.vz<=3+3.8*.07+1e-9);
  assert.equal(after.vx,0);
  assert.equal(after.x,1.7);
});

test('a stopped vehicle holds its centre through changes smaller than the reported camera uncertainty',()=>{
  for(const label of [2,11,12]){
    const parked={label,motion:'stationary',viewAxisDeg:0,positionSigma:.74,velocity:[0,0,0],age:0};
    let shown=presentVehiclePosition(null,parked,null,0,0,3,7);
    for(let i=1;i<=18;i++){
      const heading=i*.78,offset=i%4===0?.31:.19;
      shown=presentVehiclePosition(shown,parked,null,0,i*.095,3+offset*Math.cos(heading),7+offset*Math.sin(heading));
      assert.ok(Math.hypot(shown.x-3,shown.z-7)<.001,'stationary label '+label+' drifted');
    }
  }
});

test('a confirmed parked car drops wheel motion and gently accepts a revised centre',()=>{
  const moving={label:2,motion:'moving',viewAxisDeg:0,age:0,velocity:[0,0,-3]};
  const before=presentVehiclePosition(null,moving,null,0,1,1.7,0);
  const stopped={...moving,motion:'stationary',velocity:[0,0,0]};
  const fixed=presentVehiclePosition(before,stopped,null,0,1.10,1.7,1.3);
  assert.equal(fixed.vz,0);
  assert.ok(fixed.z>0&&fixed.z<=.120001,JSON.stringify(fixed));
  let shown=fixed;
  for(let i=1;i<=24;i++)shown=presentVehiclePosition(shown,stopped,null,0,1.10+i*.1,1.7,1.3);
  assert.ok(Math.abs(shown.z-1.3)<.01);
  const departed=presentVehiclePosition(shown,moving,null,0,3.60,1.7,1.22);
  assert.ok(departed.z<shown.z&&departed.vz<0&&departed.vz>=-.380001,JSON.stringify(departed));
});

test('an intermittent map lookup keeps the observed lane tangent while a real turn releases it',()=>{
  const car={label:2,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-4],laneIntent:'keeping'};
  let view=presentVehiclePosition(null,car,null,0,0,1.5,0);
  for(let i=1;i<=9;i++){
    const uncertain={...car,laneBearingDeg:null,laneIntent:'unknown',viewAxisDeg:18,velocity:[1.2,0,-4]};
    view=presentVehiclePosition(view,uncertain,null,0,i*.04,1.50,-.16*i);
    assert.ok(Math.abs(view.x-1.5)<.037,JSON.stringify(view));
  }
  const turn={...car,laneBearingDeg:null,laneIntent:'maneuver',viewAxisDeg:29,velocity:[2,0,-3.6]};
  const after=presentVehiclePosition(view,turn,null,0,.46,view.x+.2,view.z-.36);
  assert.ok(after.x>view.x+.17&&after.laneBearing===undefined,JSON.stringify(after));
});

test('a straight-moving car retains its lane through a brief unambiguous lapse in the map match',()=>{
  const car={label:2,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-4],laneIntent:'keeping'};
  let shown=presentVehiclePosition(null,car,null,0,0,1.5,0);
  for(let i=1;i<=16;i++){
    const time=i*.04;
    const partial={...car,laneBearingDeg:null,laneIntent:'unknown',viewAxisDeg:27,velocity:[.8,0,-4]};
    shown=presentVehiclePosition(shown,partial,null,0,time,1.8,-4*time);
  }
  assert.equal(shown.axis,0);
  assert.ok(Math.abs(shown.x-1.5)<.07);
  const maneuver={...car,laneBearingDeg:null,laneIntent:'maneuver',viewAxisDeg:25,velocity:[2,0,-4]};
  const next=presentVehiclePosition(shown,maneuver,null,0,.74,shown.x+.20,shown.z-.39);
  assert.equal(next.laneBearing,undefined);
  assert.ok(next.x>shown.x+.15);
});

test('an aligned camera course keeps a car on its last lane through a one-second map gap',()=>{
  const car={label:2,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-4],laneIntent:'keeping'};
  let view=presentVehiclePosition(null,car,null,0,0,1.5,0);
  for(let i=1;i<=10;i++){
    const t=i*.11;
    const withoutMap={...car,laneBearingDeg:null,laneIntent:'unknown',
      viewAxisDeg:i%2?13:-13,velocity:[i%2?.7:-.7,0,-4]};
    view=presentVehiclePosition(view,withoutMap,null,0,t,1.5+(i%2?.35:-.35),-4*t);
  }
  assert.equal(view.axis,0);
  assert.ok(Math.abs(view.x-1.5)<.02,JSON.stringify(view));
  const turn={...car,laneBearingDeg:null,laneIntent:'maneuver',viewAxisDeg:32,velocity:[2,0,-3.4]};
  view=presentVehiclePosition(view,turn,null,0,1.21,1.72,-4.80);
  assert.equal(view.laneBearing,undefined);
  assert.ok(view.x>1.65,JSON.stringify(view));
});

test('the rendered lane axis damps moving car yaw while preserving a reverse-facing nose and a turn',()=>{
  const lane={laneBearing:0};
  const moving={motion:'moving'};
  assert.equal(vehiclePresentationHeading(moving,lane,12),3);
  assert.equal(vehiclePresentationHeading(moving,lane,192),183);
  assert.equal(vehiclePresentationHeading(moving,lane,34),34);
  assert.equal(vehiclePresentationHeading(moving,{},34),34);
  assert.equal(vehiclePresentationHeading({motion:'stationary'},lane,12),12);
});

test('alternating camera positions and velocities do not steer a car when the lane is unresolved',()=>{
  const car={label:2,viewAxisDeg:0,velocity:[0,0,-4],laneIntent:'unknown'};
  let state=presentVehiclePosition(null,car,null,0,0,0,0);
  for(let i=1;i<=36;i++){
    const sign=i%2?1:-1;
    const next={...car,velocity:[1.4*sign,0,-4]};
    state=presentVehiclePosition(state,next,null,0,i*.04,.14*sign,-.16*i);
    assert.ok(Math.abs(state.x)<.025);
    assert.ok(Math.abs(state.z+.16*i)<.01);
  }
});

test('a short burst of biased camera fixes does not steer a car back and forth',()=>{
  const car={label:2,viewAxisDeg:0,velocity:[0,0,-4],laneIntent:'unknown'};
  let state=presentVehiclePosition(null,car,null,0,0,0,0);
  const lateral=[];
  for(let i=1;i<=72;i++){
    const sign=Math.floor((i-1)/3)%2?-1:1;
    const time=i/30;
    const observation={...car,velocity:[sign*.95,0,-4]};
    state=presentVehiclePosition(state,observation,null,0,time,.26*sign,-4*time);
    lateral.push(state.x);
  }
  assert.ok(Math.max(...lateral)-Math.min(...lateral)<.055);
  assert.ok(Math.abs(state.z+9.6)<.01);
});

test('a van resists alternating lateral fixes until the observations support a turn',()=>{
  const van={label:11,motion:'moving',viewAxisDeg:0,velocity:[0,0,-4],laneIntent:'unknown',positionSigma:1.3};
  let shown=presentVehiclePosition(null,van,null,0,0,0,0);
  const lateral=[];
  for(let i=1;i<=72;i++){
    const sign=Math.floor((i-1)/4)%2?-1:1;
    const time=i/30;
    const observation={...van,velocity:[sign*1.15,0,-4]};
    shown=presentVehiclePosition(shown,observation,null,0,time,.34*sign,-4*time);
    lateral.push(shown.x);
  }
  assert.ok(Math.max(...lateral)-Math.min(...lateral)<.065);
  assert.ok(Math.abs(shown.z+9.6)<.02);
  const turning={...van,viewAxisDeg:30,laneIntent:'maneuver',velocity:[2,0,-3.46]};
  const next=presentVehiclePosition(shown,turning,null,0,2.5,shown.x+.20,shown.z-.35);
  assert.ok(next.x>shown.x+.14);
});

test('a confirmed lane change follows the measured travel while rejecting alternating side offsets',()=>{
  const heading=24,radians=heading*Math.PI/180;
  const fx=Math.sin(radians),fz=-Math.cos(radians),nx=-fz,nz=fx;
  const car={label:2,viewAxisDeg:heading,velocity:[4*fx,0,4*fz],laneIntent:'maneuver'};
  let pose=presentVehiclePosition(null,car,null,0,0,0,0),prior=0;
  for(let i=1;i<=36;i++){
    const t=i/30,noise=(i%2?1:-1)*.24;
    pose=presentVehiclePosition(pose,car,null,0,t,4*t*fx+noise*nx,4*t*fz+noise*nz);
    const lateral=pose.x*nx+pose.z*nz;
    if(i>12)assert.ok(Math.abs(lateral-prior)<.022);
    assert.ok(Math.abs(pose.x*fx+pose.z*fz-4*t)<.025);
    prior=lateral;
  }
});

test('a car changing lanes preserves longitudinal traction limits while following lateral motion',()=>{
  const car={label:2,viewAxisDeg:0,velocity:[0,0,-4],laneIntent:'keeping'};
  const before=presentVehiclePosition(null,car,null,0,0,1.7,0);
  const crossing={...car,velocity:[2,0,-14],laneIntent:'maneuver'};
  const after=presentVehiclePosition(before,crossing,null,0,.1,1.9,-1.2);
  assert.ok(Math.abs(after.vz+4.38)<1e-9,JSON.stringify(after));
  assert.ok(after.x>1.86,JSON.stringify(after));
  assert.ok(after.z>-.80,JSON.stringify(after));
});

test('a reported crossing with a settled tangent uses the new lane to suppress sideways registration',()=>{
  const car={label:2,viewAxisDeg:0,laneBearingDeg:0,velocity:[0,0,-4],laneIntent:'keeping'};
  let state=presentVehiclePosition(null,car,null,0,0,1.7,0);
  for(let i=1;i<=20;i++){
    const t=i/30;
    state=presentVehiclePosition(state,{...car,laneIntent:'crossed'},null,0,t,1.7+(i%2?.42:-.42),-4*t);
    assert.ok(Math.abs(state.x-1.7)<.04,JSON.stringify(state));
    assert.equal(state.laneBearing,0);
  }
});

test('a bus cannot acquire a new wheel speed from an optical correction during a turn',()=>{
  const previous={time:1,label:12,x:0,z:0,vx:0,vz:-4,axis:0,maneuver:true};
  const bus={label:12,viewAxisDeg:0,velocity:[0,0,-15],laneIntent:'maneuver'};
  const after=presentVehiclePosition(previous,bus,null,0,1.06,0,-1.5);
  assert.ok(-after.vz<=4.103,JSON.stringify(after));
  assert.ok(-after.z<.40,JSON.stringify(after));
});

test('a turning bus applies a depth jump as bounded registration without changing wheel speed',()=>{
  const previous={time:1,label:12,x:0,z:0,vx:0,vz:-4,axis:0,maneuver:true,age:0};
  const bus={label:12,viewAxisDeg:0,velocity:[0,0,-4],laneIntent:'maneuver',age:0};
  const dt=.1;
  const next=presentVehiclePosition(previous,bus,null,0,previous.time+dt,0,-2);
  assert.equal(next.vz,previous.vz);
  assert.ok(next.z<previous.vz*dt);
  assert.ok(next.z>=previous.vz*dt-1.45*dt-1e-9,JSON.stringify(next));
});

test('alternating end-on depth fixes do not change the displayed speed of a steadily turning bus',()=>{
  let body,previousSpeed=4,peakChange=0;
  const dt=.08,speed=4,turn=.08;
  for(let i=0;i<65;i++){
    const time=i*dt,angle=turn*time;
    const fx=Math.sin(angle),fz=-Math.cos(angle);
    const x=speed/turn*(1-Math.cos(angle)),z=-speed/turn*Math.sin(angle);
    const depthBias=i>5&&i<55 ? (i%2 ? .65 : -.65) : 0;
    const track={label:12,velocity:[speed*fx,0,speed*fz],motion:'moving',laneIntent:'maneuver',
      age:0,seen:time,positionSigma:.65,viewAxisDeg:angle*180/Math.PI};
    const next=presentVehiclePosition(body,track,null,0,time,x+fx*depthBias,z+fz*depthBias);
    if(body){
      const displayedSpeed=((next.x-body.x)*fx+(next.z-body.z)*fz)/dt;
      if(i>=15&&i<=50)peakChange=Math.max(peakChange,Math.abs(displayedSpeed-previousSpeed));
      previousSpeed=displayedSpeed;
    }
    body=next;
  }
  assert.ok(peakChange<.40,'successive images changed displayed speed by '+peakChange+' m/s');
});

test('a turning bus brakes and develops lateral speed over time when a camera fix changes direction',()=>{
  const previous={time:1,label:12,x:0,z:0,vx:0,vz:-4,axis:0,maneuver:true,age:0};
  const bus={label:12,viewAxisDeg:0,velocity:[5,0,0],laneIntent:'maneuver',age:0};
  const after=presentVehiclePosition(previous,bus,null,0,1.1,1.5,-1.5);
  assert.ok(after.vx>0&&after.vx<=.210001,JSON.stringify(after));
  assert.ok(after.vz>=-4&&after.vz<=-3.649999,JSON.stringify(after));
  assert.ok(after.x<.18&&after.z>-.54,JSON.stringify(after));
});

test('a bus follows a wider turn than a car, and the pedestrian can accelerate sideways',()=>{
  const step=label=>roadMotion(label,roadMotion(label,null,[0,0,-5],0),[5,0,0],.25);
  const car=step(2),bus=step(12),person=step(1);
  assert.ok(bus.yaw>0&&bus.yaw<car.yaw);
  assert.ok(bus.velocity[0]<car.velocity[0]&&car.velocity[2]<-4);
  assert.ok(person.planar[0]>0&&person.velocity[0]>0);
  assert.ok(roadDisplacement(roadMotion(12,bus,null,.25,true),.5).every(v=>v===0));
});

test('braking to a reversal holds vehicle course until the stop and does not invent a nose',()=>{
  let m=roadMotion(12,null,[0,0,-3],0),stopped=false;
  for(let i=0;i<18;i++){
    const last=m;
    m=roadMotion(12,m,[0,0,3],.15);
    assert.ok(Math.abs(m.speed-last.speed)<=3.5*.15+1e-8);
    if(m.speed<.12)stopped=true;
    if(m.velocity[2]>.1)assert.ok(stopped);
  }
  assert.ok(stopped&&m.velocity[2]>1.);
  const brake={...m,bearing:0,speed:1.,accel:-3.,yaw:0};
  assert.ok(Math.abs(roadDisplacement(brake,1.)[2]+1/6)<1e-9);
});

test('the same ID joins two corrected model poses on a turn and holds coincident observations',()=>{
  const left={id:7,label:2,world:[0,1,0],kinematics:roadMotion(2,null,[3,0,0],0)};
  const right={...left,world:[1.2,1,-.2],kinematics:roadMotion(2,left.kinematics,[2,0,-1],.5)};
  for(const f of [0,1])assert.deepEqual(roadBridge(left,right,.5,f),f===0?left.world:right.world);
  assert.deepEqual(roadBridge(left,left,.5,.4),left.world);
  assert.equal(roadBridge(left,{...right,id:8},.5,.5),null);
  assert.equal(roadBridge(left,{...right,age:.2},.5,.5),null);
  assert.equal(roadBridge(left,right,2,.5),null);
  assert.ok(roadBridge(left,right,.5,.5).every(Number.isFinite));
});
const person = (id, x, v) => ({id, label:1, world:[x,.9,0], velocity:[v,0,0], motion:'moving', hits:4,
  age:0, courseDeg:v>0?90:270});

test('a partial silhouette cannot resize a person; independent full-body sightings adjust each ID gradually',()=>{
  const filter=new StreetTrackFilter();
  const subject=(id,h,kind,q=.95)=>({...person(id,id*4,0),world:[id*4,.2+h/2,0],dimensions:{height:h},
    positionKind:kind,instance:true,groundContact:true,cameras:[0,2],q});
  for(let i=0;i<10;i++){
    const h=i%2?1.22:2.12,[p]=filter.observe([subject(1,h,'ground_silhouette')],pose(i/10));
    assert.equal(p.dimensions.height,h);assert.equal(p.viewHeight,1.7);assert.ok(Math.abs(p.viewFootY-.2)<1e-9);
  }
  const tall=subject(1,1.98,'perspective_foot'),short=subject(2,1.32,'perspective_foot');
  let prev=[1.7,1.7];
  for(let i=10;i<=70;i++){
    const shown=filter.observe([tall,short],pose(i/10)).sort((a,b)=>a.id-b.id);
    for(let j=0;j<2;j++)assert.ok(Math.abs(shown[j].viewHeight-prev[j])<=.01400001);
    prev=shown.map(p=>p.viewHeight);
  }
  assert.ok(prev[0]>1.96&&prev[1]<1.35);
  assert.equal(filter.observe([subject(1,1.1,'perspective_foot')],pose(7))[0].viewHeight,prev[0]);
  assert.equal(filter.observe([subject(1,1.1,'perspective_foot')],pose(7.1))[0].viewHeight,prev[0]);
  assert.equal(filter.observe([{...tall,age:.1}],pose(7.2))[0].viewHeight,prev[0]);
  assert.equal(filter.observe([subject(1,1.1,'perspective_foot',.2)],pose(7.3))[0].viewHeight,prev[0]);
  assert.equal(filter.observe([short],pose(0))[0].viewHeight,1.7);
});

test('a repeated far camera frame cannot confirm an approaching object; independent optical evidence can',()=>{
  const tracks=new StreetTrackFilter(),pose=t=>({time_s:t,east_m:-30+t*4,north_m:0,height_m:5,heading_deg:0});
  const weak={...person(7,0,0),hits:1,q:.30,cameras:[0],instance:false,positionKind:'center'};
  for(let i=0;i<9;i++)assert.deepEqual(tracks.observe([weak],pose(0)),[]);
  assert.deepEqual(tracks.observe([],pose(.1)),[]);
  const strong={...weak,hits:3,q:.96,cameras:[2,3],instance:true,positionKind:'perspective_foot'};
  const [seen]=tracks.observe([strong],pose(.2));
  assert.equal(seen.id,7);assert.ok(seen.trackConfidence>.75);
  assert.ok(tracks.observe([{...strong,hits:4}],pose(.5))[0].rangeRate<0);
});

test('a departing stationary object keeps its world position, fades through missing rows, then expires',()=>{
  const tracks=new StreetTrackFilter(),pose=t=>({time_s:t,east_m:-4-4*t,north_m:0,height_m:5.5,heading_deg:0});
  const target={...person(9,4,0),q:.95,hits:8,cameras:[2,3],instance:true,motion:'stationary'};
  for(let n=0;n<14;n++)tracks.observe([target],pose(n*.1));
  const values=[];
  for(const age of [.15,.45,.85,1.2,1.55]){
    const [t]=tracks.observe([],pose(1.3+age));
    assert.equal(t.id,9);assert.equal(t.coasting,true);assert.ok(t.rangeRate>.7);
    assert.deepEqual(t.world,target.world);assert.ok(Math.abs(t.age-age)<1e-6);values.push(t.displayAlpha);
  }
  assert.equal(values[0],1);assert.ok(values[2]>values[3]&&values[3]>values[4]&&values[4]<.4);
  assert.deepEqual(tracks.observe([],pose(3.4)),[]);
  assert.deepEqual(tracks.observe([],pose(.2)),[]);
});

test('a building masks a finite line of sight and a coasting track follows only the motion observed before occlusion',()=>{
  const f=new StreetTrackFilter(),pose=t=>({time_s:t,east_m:0,north_m:0,height_m:5.5,heading_deg:0});
  const wall=p=>wallHides([0,5.5,0],p,[-3,0,-6],[3,0,-6],6);
  assert.ok(wall([1,.9,-12]));assert.ok(!wall([1,.9,-3]));assert.ok(!wall([15,.9,-12]));
  assert.ok(!wallHides([0,12,0],[1,10,-12],[-3,0,-6],[3,0,-6],6));
  const target=t=>({...person(12,2*t,2),world:[2*t,.9,-12],cameras:[2,3],instance:true,q:.95,positionKind:'perspective_foot'});
  for(let i=0;i<=12;i++)f.observe([target(i*.1)],pose(i*.1));
  const [hidden]=f.observe([],pose(2.4),wall);
  assert.equal(hidden.occludedByBuilding,true);assert.ok(hidden.age>=1.19);assert.equal(hidden.imageRegion,null);
  assert.ok(Math.abs(hidden.world[0]-4.8)<.12);
  const [later]=f.observe([],pose(3.2),wall);assert.ok(later.positionSigma>hidden.positionSigma);
  assert.ok(later.displayAlpha>0&&later.displayAlpha<hidden.displayAlpha);
  const [seen]=f.observe([target(3.28)],pose(3.28),wall);
  assert.equal(seen.id,12);assert.equal(seen.age,0);assert.ok(!seen.occludedByBuilding);
  assert.ok(seen.displayAlpha<1);assert.ok(f.observe([target(3.52)],pose(3.52))[0].displayAlpha>.99);
});

test('Kalman covariance increases on an interrupted flight and contracts on a new camera measurement',()=>{
  const pose={time_s:0,east_m:0,north_m:0},t=person(4,0,1);
  let s=correctMotion(null,t,pose,10,.88);
  for(let i=1;i<=5;i++)s=correctMotion(s,person(4,i*.12,1),{...pose,time_s:i*.12},10,.88);
  const predicted=forecastMotion(s,1.9);
  assert.ok(predicted.sigma>forecastMotion(s,.6).sigma);assert.ok(Math.abs(predicted.world[0]-1.9)<.05);
  const corrected=correctMotion(s,person(4,2,1),{...pose,time_s:1.9},10,.88);
  assert.ok(forecastMotion(corrected,1.9).sigma<predicted.sigma);
  assert.ok(corrected.axes[0].p>1.9&&corrected.axes[0].p<=2);
});

test('a uniquely compatible new detector ID after a wall inherits the displayed ID; two plausible returns remain distinct',()=>{
  const pose=t=>({time_s:t,east_m:0,north_m:0,height_m:5.5,heading_deg:0});
  const walk=(id,t,side=0)=>({...person(id,t,1),world:[t+side,.9,-10],instance:true,cameras:[2,3],q:.95});
  const hide=()=>{
    const f=new StreetTrackFilter();
    for(let i=0;i<=8;i++)f.observe([walk(11,.1*i)],pose(.1*i));
    f.observe([],pose(1.2),()=>true);
    return f;
  };
  const one=hide();
  assert.deepEqual(one.observe([walk(90,1.6)],pose(1.6)).map(t=>t.id),[11]);
  assert.equal(one.visibility.displayId(90),11);
  assert.deepEqual(one.observe([walk(11,1.7),walk(90,1.7,1.5)],pose(1.7)).map(t=>t.id).sort((a,b)=>a-b),[11,90]);
  const crowd=hide();
  const rows=crowd.observe([walk(91,1.6,-.18),walk(92,1.6,.18)],pose(1.6));
  assert.deepEqual(rows.filter(t=>!t.age).map(t=>t.id),[91,92]);
});
test('crossing IDs retain opposite velocities while alternating range noise is reduced', () => {
  const filter = new StreetTrackFilter();
  let rawError=0, filteredError=0, count=0;
  for(let i=0;i<45;i++){
    const t=i*.14, x=t-2.4, noise=i%2?.38:-.38;
    const rows=[person(1,x+noise,1),person(2,-x-noise,-1)];
    const out=filter.observe(i%2?rows.reverse():rows,pose(t));
    for(const v of out){
      const truth=v.id===1?x:-x;
      assert.equal(v.courseDeg,v.id===1?90:270);
      if(i>5){filteredError+=Math.abs(v.world[0]-truth);rawError+=Math.abs(noise);count++;}
    }
  }
  assert.ok(count>60 && filteredError<rawError*.35);
});
test('an established wide-angle body keeps its unsigned axis across wrap, a missing angle and a camera return',()=>{
  const filter=new StreetTrackFilter();
  const track={id:42,label:12,kinematic:true,world:[1,1,-9],axisDeg:179,bodyHeadingDeg:null,motion:'stationary'};
  const [a]=filter.observe([track],pose(0));
  const [b]=filter.observe([{...track,axisDeg:1}],pose(.12));
  assert.ok(Math.abs(turnBetween(a.viewAxisDeg,b.viewAxisDeg))<3);
  const [c]=filter.observe([{...track,axisDeg:null,coasting:true,age:.8}],pose(.92));
  assert.equal(c.viewAxisDeg,b.viewAxisDeg);
  assert.equal(c.bodyHeadingDeg,null);
  const [d]=filter.observe([{...track,axisDeg:2,bodyHeadingDeg:4}],pose(1.03));
  assert.equal(d.bodyHeadingDeg,4);assert.equal(d.viewAxisDeg,4);
  filter.clear();
  assert.equal(filter.observe([{...track,axisDeg:null}],pose(0))[0].viewAxisDeg,null);
});

test('an unsigned silhouette keeps the nearest axis and the vehicle nose stays independent of reversing',()=>{
  const filter=new StreetTrackFilter(), car={...person(3,0,-1),label:2,courseDeg:270,axisDeg:179};
  const [a]=filter.observe([car],pose(0)),[b]=filter.observe([{...car,axisDeg:1}],pose(.2));
  assert.ok(Math.abs(turnBetween(a.viewHeadingDeg,b.viewHeadingDeg))<2);
  const [reverse]=filter.observe([{...car,bodyHeadingDeg:178,courseDeg:270}],pose(.4));
  assert.equal(reverse.courseDeg,270);
  assert.ok(Math.abs(turnBetween(reverse.bodyHeadingDeg,178))<3);
  assert.equal(mixBearing(359,1,.5),0);
});
test('a camera-tracked walker keeps their facing at a stop and turns toward a new measured departure',()=>{
  for(const label of [1,15]){
    const filter=new StreetTrackFilter();
    const subject={...person(8,0,1),label,kinematic:true};
    filter.observe([subject],pose(0));
    const stopped={...subject,velocity:[0,0,0],motion:'stationary',courseDeg:null};
    const rest=filter.observe([stopped],pose(.14))[0];
    assert.equal(rest.viewHeadingDeg,90);
    const turning={...subject,velocity:[0,0,-1],courseDeg:0};
    const start=filter.observe([turning],pose(.22))[0];
    assert.ok(start.viewHeadingDeg>0&&start.viewHeadingDeg<90);
    for(const time of [.31,.47,.58,.74,.86,1.02])filter.observe([turning],pose(time));
    assert.ok(Math.abs(turnBetween(filter.observe([turning],pose(1.11))[0].viewHeadingDeg,0))<3);
  }
});

test('a pedestrian emerging from a group uses the observed position until the camera resolves their movement',()=>{
  const filter=new StreetTrackFilter(), walking=person(6,0,1);
  filter.observe([walking],pose(0));
  const fresh={...walking,world:[1.1,.9,.3],velocity:[0,0,0],motion:'uncertain',courseDeg:null};
  const [seen]=filter.observe([fresh],pose(.45));
  assert.deepEqual(seen.world,fresh.world);
  assert.equal(seen.courseDeg,null);
});
test('short occlusions are labelled and expire; a nearby new observation suppresses a duplicate',()=>{
  const filter=new StreetTrackFilter(), t=person(4,1,1);
  filter.observe([t],pose(1));
  const missing={...t,age:.4,busOnPredictedSightline:true};
  assert.equal(filter.observe([missing],pose(1.4))[0].coasting,true);
  assert.deepEqual(filter.observe([missing,person(5,1.2,-1)],pose(1.5)).map(o=>o.id),[5]);
  assert.deepEqual(filter.observe([{...missing,age:.8}],pose(1.8)),[]);
  assert.deepEqual(filter.observe([{...t,world:[90,1,0]}],pose(.2))[0].world,[90,1,0]);
});

test('one-lens road candidates need distinct exposures and a held stationary ID never becomes a fresh observation',()=>{
  const filter=new StreetTrackFilter();
  const p={...person(21,1,0),hits:1,instance:true,cameras:[2],motion:'stationary',positionKind:'ground_silhouette'};
  assert.deepEqual(filter.observe([p],pose(0)),[]);
  assert.deepEqual(filter.observe([p],pose(0)),[]);
  assert.deepEqual(filter.observe([{...p,age:.04}],pose(.04)),[]);
  const confirmed={...p,hits:2};
  assert.equal(filter.observe([confirmed],pose(.08))[0].id,21);
  const [held]=filter.observe([{...confirmed,age:.12}],pose(.2));
  assert.equal(held.coasting,true);assert.ok(held.age>0);assert.deepEqual(held.world,p.world);
  assert.deepEqual(filter.observe([{...confirmed,age:.9}],pose(.98)),[]);
});

test('two independently observed nearby people survive an unresolved velocity and alternate lens misses',()=>{
  const filter=new StreetTrackFilter();
  const a={...person(31,0,0),motion:'uncertain',instance:true,cameras:[0,1]};
  const b={...a,id:32,world:[.8,.9,0]};
  filter.observe([a,b],pose(0));
  for(let i=1;i<9;i++){
    const missing=i%2===1?31:32;
    const out=filter.observe([a,b].map(t=>t.id===missing?{...t,age:.08}:t),pose(i*.08));
    assert.deepEqual(out.map(t=>t.id).sort(),[31,32]);
    assert.equal(out.find(t=>t.id===missing).coasting,true);
    assert.equal(out.filter(t=>!t.age).length,1);
  }
});

test('a facade and a coded aircraft remain visible between detailed camera measurements and expire on time',()=>{
  const filter=new StreetTrackFilter();
  const wall={id:7,label:5,building:'library',mapKey:'building/library',world:[3,5,9],hits:1,age:0};
  const air={id:'air-2',label:13,world:[1,8,3],velocity:[1,0,0],motion:'moving',cameras:[0,2],positionKind:'optical_lamp_pair',age:0};
  assert.equal(filter.observe([wall,air],pose(0)).length,2);
  const held=filter.observe([{id:7,label:5,world:[9,5,9],age:.9},{...air,world:[1.9,8,3],age:.9,coasting:true}],pose(.9));
  const facade=held.find(t=>t.label===5),drone=held.find(t=>t.label===13);
  assert.equal(facade.mapKey,wall.mapKey);assert.deepEqual(facade.world,wall.world);assert.equal(facade.remembered,true);
  assert.equal(drone.coasting,true);assert.deepEqual(drone.world,[1.9,8,3]);
  assert.deepEqual(filter.observe([{...wall,age:1.7},{...air,age:1.7}],pose(1.7)),[]);
  assert.deepEqual(filter.observe([{...air,age:.2}],pose(.2)),[]);
});
test('a single conflicting nose observation leaves the body axis in place until the new front is confirmed',()=>{
  const filter=new StreetTrackFilter(), car={...person(8,0,-2),label:2,speed:2,courseDeg:180,bodyHeadingDeg:0};
  const sample=(time,front)=>filter.observe([{...car,bodyHeadingDeg:front}],pose(time))[0];
  sample(0,0);
  const disputed=sample(.2,179);
  assert.equal(disputed.bodyHeadingDeg,null);
  assert.ok(Math.abs(turnBetween(0,disputed.viewHeadingDeg))<3);
  assert.ok(Math.abs(turnBetween(0,sample(.4,1).bodyHeadingDeg))<3);
  assert.equal(sample(.6,180).bodyHeadingDeg,null);
  assert.ok(Math.abs(turnBetween(180,sample(.91,180).bodyHeadingDeg))<3);
});
test('the scene clock interpolates between observed times and holds at a missing endpoint',()=>{
  const a={time_s:2},b={time_s:2.4},c={time_s:3.1};
  assert.ok(Math.abs(bracket([a,b,c],2.2).f-.5)<1e-9);
  assert.deepEqual(bracket([a,b,c],2.4),{a:b,b:c,f:0});
  assert.deepEqual(bracket([a,b,c],8),{a:c,b:c,f:0});
});

test('a missing live camera frame permits a bounded forecast and respects an explicit pause',()=>{
  const clock=new ExposureClock();
  clock.receive(1.,1000);
  clock.advance(1000);
  assert.equal(clock.advance(1055,null,1.04),1.04);
  assert.equal(clock.advance(1400,null,1.4),1.28);
  assert.equal(clock.advance(1450,null,null),1.28,'losing the live head does not rewind a displayed forecast');
  assert.equal(clock.advance(1550,1.),1.);
  clock.receive(1.5,1600);
  assert.equal(clock.advance(1620,1.),1.);
});

test('one slow GPU paint does not spend the whole missed interval on the next live pose',()=>{
  const clock=new ExposureClock();let time;
  for(const wall of [0,55,115,165,220]){
    clock.receive(1+wall/1000,wall);time=clock.advance(wall,null,1+wall/1000);
  }
  const previous=time;
  clock.receive(1.96,960);
  time=clock.advance(960,null,1.96,1.9);
  assert.ok(time-previous<=.25,'one paint advanced '+(time-previous)+' s');
  for(let wall=1010;wall<=4510;wall+=50){
    const stamp=1+wall/1000;clock.receive(stamp,wall);
    const next=clock.advance(wall,null,stamp,stamp-.12);
    assert.ok(next>=time&&next-time<.09);time=next;
  }
  assert.ok(time>5.2,'the display failed to pay down the delay');
});

test('a missed paint during takeoff or flight uses the recent display cadence to rejoin',()=>{
  for(const flight of [false,true]){
    const clock=new ExposureClock();
    const draw=wall=>{
      const stamp=1+wall/1000;
      clock.receive(stamp,wall);
      return clock.advance(wall,null,flight?stamp:null);
    };
    let time;
    for(let wall=0;wall<=1000;wall+=50)time=draw(wall);
    const after=draw(1750);
    assert.ok(after>time&&after-time<=.17,'one recovered paint advanced '+(after-time)+' s');
    for(let wall=1800;wall<=5500;wall+=50)time=draw(wall);
    assert.ok(6.5-time<.35,'regular frames did not recover after one blocked paint');
    for(let wall=5850;wall<=12850;wall+=350)time=draw(wall);
    assert.ok(13.85-time<1.1,'a sustained change in display rate accumulated delay');
  }
});

test('the shared clock crosses a late penultimate exposure without freezing or showing unobserved future time',()=>{
  const clock=new ExposureClock();let latest=0,previous=0;
  const arrivals=new Map([[0,0],[500,.5],[1000,1],[1500,1.5],[2180,2],[2500,2.5],[3000,3]]);
  for(let wall=0;wall<=3800;wall+=10){
    if(arrivals.has(wall)){latest=arrivals.get(wall);clock.receive(latest,wall);}
    const time=clock.advance(wall);
    assert.ok(time>=previous&&time<=latest);
    if(wall===2170)assert.ok(time>1&&time<=1.5);
    previous=time;
  }
  assert.equal(clock.advance(6000),3);
  clock.receive(3.5,6400);assert.equal(clock.advance(6400,3.5),3.5);
  clock.receive(4,6650);assert.equal(clock.advance(6800,3.5),3.5);
  assert.ok(clock.advance(7010)>3.5);
});

test('vehicle interpolation preserves straight speed and lands at a stop without overshooting a noisy or reversed tangent',()=>{
  for(let i=0;i<=50;i++){
    const f=i/50;
    assert.ok(Math.abs(vehicleCoordinate(3,1,-4,-4,.5,f)-(3-2*f))<1e-8);
    const x=vehicleCoordinate(8,8.05,-14,6,.5,f);
    assert.ok(x>=8&&x<=8.05);
  }
  assert.equal(vehicleCoordinate(1,2,4,0,.5,1),2);
  assert.ok(2-vehicleCoordinate(1,2,4,0,.5,.99)<.001);
  assert.equal(vehicleCoordinate(4,4,8,-8,.5,.3),4);
});

test('diagonal vehicle interpolation uses one progress despite opposed camera velocity noise',()=>{
  const left={bodyWorld:[0,1,0],velocity:[8,0,0]},right={bodyWorld:[1,1,1],velocity:[0,0,8]};
  let previous=-1;
  for(let i=0;i<=20;i++){
    const [x,y,z]=vehicleGroundInterpolation(left,right,.25,i/20);
    assert.equal(x,z);
    assert.equal(y,1);
    assert.ok(x>=previous&&x<=1);
    previous=x;
  }
  assert.equal(previous,1);
});

test('losing the front cue for one long camera interval preserves the rendered axis sign and the ID',()=>{
  const filter=new StreetTrackFilter();
  const van={...person(11,2,-3),label:11,bodyHeadingDeg:230,speed:3,courseDeg:50};
  const initial=filter.observe([van],pose(0))[0];
  const [side]=filter.observe([{...van,world:[-1,.9,0],bodyHeadingDeg:null,axisDeg:51}],pose(1.3));
  assert.equal(side.bodyHeadingDeg,null);assert.equal(side.courseDeg,50);
  assert.ok(Math.abs(turnBetween(initial.viewHeadingDeg,side.viewHeadingDeg))<3);
});

test('three camera times preserve a crossing trajectory and damp a jittering centre without joining identities',()=>{
  const frame=(time,noise=0)=>{
    const tracks=[person(3,2*time+noise,2),person(7,2-2*time,-2)];
    return {time_s:time,pose:{east_m:4,north_m:-10},tracks,observed:new Map(tracks.map(t=>[t.id,t]))};
  };
  const a=frame(0),b=frame(.35),c=frame(.86);
  refineStreetFrame(a,b,c);
  assert.ok(Math.abs(b.byKey.get(3).world[0]-.70)<1e-9);
  assert.ok(Math.abs(b.byKey.get(7).world[0]-1.30)<1e-9);
  const noisy=frame(.35,.24);
  refineStreetFrame(a,noisy,c);
  assert.ok(Math.abs(noisy.byKey.get(3).world[0]-.70)<.10);
  const first=noisy.byKey.get(3).world[0];
  refineStreetFrame(a,noisy,c);assert.equal(noisy.byKey.get(3).world[0],first);
  c.observed.delete(3);
  const missing=frame(.35,.24);
  refineStreetFrame(a,missing,c);
  assert.equal(missing.byKey.get(3).world[0],.94);
});

test('a brief depth and lateral excursion is bounded between consistent photographed vehicle centres',()=>{
  for(const label of [2,11,12]){
    const frame=(time,x,z)=>{
      const track={id:19,label,age:0,seen:time,hits:8,kinematic:true,motion:'moving',
        world:[x,1,z],bodyWorld:[x,1,z],velocity:[0,0,-3]};
      const observed=new Map([[track.id,track]]);
      return {time_s:time,tracks:[track],observed,byKey:observed};
    };
    const a=frame(0,1,0),middle=frame(.08,1.36,.29),c=frame(.20,1,-.60);
    refineStreetFrame(a,middle,c);
    const centre=middle.byKey.get(19).bodyWorld;
    assert.ok(Math.abs(centre[0]-1)<.06&&Math.abs(centre[2]+.24)<.075);
    assert.deepEqual(middle.observed.get(19).bodyWorld,[1.36,1,.29]);
    const curve=frame(.08,1.009,-.24);
    refineStreetFrame(a,curve,c);
    assert.deepEqual(curve.byKey.get(19).bodyWorld,[1.009,1,-.24]);
    const stop=frame(.08,1.36,.29);
    c.tracks[0].motion='stationary';
    refineStreetFrame(a,stop,c);
    assert.deepEqual(stop.byKey.get(19),stop.observed.get(19));
  }
});

test('a buffered one-frame hole is bridged between two actual sightings without creating a detection or covering a replacement ID',()=>{
  const frame=(time,tracks)=>({time_s:time,pose:{east_m:0,north_m:0},tracks,observed:new Map(tracks.map(t=>[t.id,t]))});
  const a=frame(1,[person(4,0,1)]),b=frame(1.1,[]),c=frame(1.2,[person(4,.2,1)]);
  refineStreetFrame(a,b,c);refineStreetFrame(a,b,c);
  assert.equal(b.tracks.length,1);assert.equal(b.tracks[0].coasting,true);
  assert.ok(Math.abs(b.tracks[0].world[0]-.1)<1e-6);assert.equal(b.observed.size,0);
  const collision=frame(1.1,[person(5,.12,-1)]);
  refineStreetFrame(a,collision,c);assert.deepEqual(collision.tracks.map(t=>t.id),[5]);
  const empty=frame(1.1,[]);refineStreetFrame(a,empty,frame(1.2,[]));assert.deepEqual(empty.tracks,[]);
});

test('a missing wide-angle track can be interpolated from two optical sightings without covering a live alternative',()=>{
  const frame=(time,tracks)=>({time_s:time,pose:{east_m:0,north_m:0},tracks,observed:new Map(tracks.map(t=>[t.id,t]))});
  for(const label of [1,2,3,9,10,12,13,15]){
    const row={...person(7,0,1),kinematic:true,label,hits:12,world:[0,1,-8],velocity:[1,0,0],age:0};
    const a=frame(2,[row]),c=frame(2.2,[{...row,world:[.2,1,-8]}]),b=frame(2.1,[]);
    refineStreetFrame(a,b,c);
    assert.equal(b.tracks.length,1,String(label));
    assert.equal(b.tracks[0].id,7);assert.ok(b.tracks[0].coasting);assert.equal(b.observed.size,0);
    assert.ok(Math.abs(b.tracks[0].world[0]-.1)<1e-6);
    const replacement=frame(2.1,[{...row,id:8,label:label===12?11:label,age:.08,coasting:true}]);
    refineStreetFrame(a,replacement,c);assert.deepEqual(replacement.tracks.map(t=>t.id),[8]);
  }
});

test('established camera bodies coast through two missing lists, yield to a replacement and expire',()=>{
  for(const [label,speed] of [[12,3],[1,1.1],[2,0],[3,1.5],[15,.7]]){
    const filter=new StreetTrackFilter();
    const body=t=>({id:72,kinematic:true,label,hits:12,age:0,seen:t,axisDeg:90,bodyHeadingDeg:null,
      world:[speed*t,1,-10],velocity:[speed,0,0],motion:speed?'moving':'stationary',displayAlpha:1});
    for(let i=0;i<=5;i++)filter.observe([body(i*.1)],pose(i*.1));
    for(const time of [.60,.74]){
      const [held]=filter.observe([],pose(time));
      assert.equal(held?.id,72);assert.equal(held.coasting,true);assert.equal(held.imageRegion,null);
      assert.ok(held.age>0&&held.displayAlpha>0&&held.displayAlpha<=1);
      assert.ok(Math.abs(held.world[0]-speed*time)<.08);
    }
    const next={...body(.80),id:94,label:label===12?11:label};
    assert.deepEqual(filter.observe([next],pose(.80)).map(t=>t.id),[94]);
    assert.ok(!filter.observe([],pose(.91)).some(t=>t.id===72));
    assert.deepEqual(filter.observe([body(1)],pose(1)).map(t=>t.id),[72]);
    assert.deepEqual(filter.observe([],pose(3.1)),[]);
    filter.clear();
    filter.observe([{...body(0),hits:2}],pose(0));
    assert.deepEqual(filter.observe([],pose(.10)),[]);
  }
});

test('longitudinal fragments share one car while independent image outlines and adjacent lanes stay separate',()=>{
  const body={id:1,label:2,instance:true,bodyWorld:[0,.85,0],axisDeg:0,hits:9,
    imageRegion:{cam:0,box:[.2,.2,.45,.55]}};
  const fragment={id:2,label:2,world:[.2,1,2.15],axisDeg:179,hits:3};
  const adjacent={...body,id:3,bodyWorld:[2.85,.85,.1]};
  const distinct={...body,id:4,bodyWorld:[0,.85,2.15],imageRegion:{cam:0,box:[.49,.3,.67,.55]}};
  assert.deepEqual(uniqueVehicleBodies([fragment,adjacent,body]).map(o=>o.id),[3,1]);
  assert.deepEqual(uniqueVehicleBodies([distinct,body]).map(o=>o.id),[4,1]);
  assert.deepEqual(uniqueVehicleBodies([{...fragment,id:5,label:1},body]).map(o=>o.id),[5,1]);
});

test('an old nose report cannot reverse a model, while a confirmed new end preserves its continuous axis',()=>{
  const filter=new StreetTrackFilter();
  const car={...person(8,0,-2),label:2,speed:2,courseDeg:180,axisDeg:0};
  const sample=(time,front,stamp)=>filter.observe([{...car,bodyHeadingDeg:front,bodyObservedAt:stamp}],pose(time))[0];
  const first=sample(0,0,0);
  for(const time of [.12,.3,.6]){
    const stale=sample(time,179,.12);
    assert.equal(stale.bodyHeadingDeg,null);
    assert.ok(Math.abs(turnBetween(first.viewAxisDeg,stale.viewAxisDeg))<2);
  }
  const resolved=sample(.75,180,.75);
  assert.ok(Math.abs(turnBetween(resolved.bodyHeadingDeg,180))<2);
  assert.ok(Math.abs(turnBetween(first.viewAxisDeg,resolved.viewAxisDeg))<2);
});

test('dog image tracking requires a classified seed and a new matching RGB patch, and expires with the classification',()=>{
  const size=96,cam=0,camera={size,lensGeometry:()=>({
    pixel:p=>[48+10*p[0]-.5,48+10*p[2]-.5],origin:[0,0,0],
    directionAt:(x,y)=>[(x-48)/10,-4.68,(y-48)/10]
  })};
  const photo=(x,paint=true)=>{
    const data=new Uint8Array(16*size*size).fill(78);
    if(paint)for(let y=41;y<=55;y++)for(let u=x-8;u<x+8;u++){
      const i=4*(y*2*size+u),v=(u-x+9)*6+(y-41)*2;
      data.set([64+v,48+v/2,20+v/4],i);
    }
    return data;
  };
  const p=[0,-4.68,0],initial={cam,label:14,reliable:true,groundContact:true,cameras:new Set([cam]),
    p,measurement:{center:p},detectorCrops:[{cam,detector:'canine_zoom',box:[40,41,56,55],q:.72}]};
  const pose=t=>({time_s:t,height_m:5,east_m:0,north_m:0,heading_deg:0});
  const history=new CameraCanineHistory(),empty=[];
  history.observe(camera,pose(0),photo(48),empty);assert.equal(empty.length,0);
  history.observe(camera,pose(.1),photo(48),[initial]);
  const next=[];
  history.observe(camera,pose(.2),photo(50),next);
  assert.equal(next.length,1);assert.equal(next[0].positionKind,'canine_patch');assert.equal(next[0].instance,false);
  assert.ok(next[0].p[0]>.05);
  const absent=[];
  history.observe(camera,pose(.3),photo(50,false),absent);assert.equal(absent.length,0);
  history.observe(camera,pose(1.6),photo(50),absent);assert.equal(absent.length,0);assert.equal(history.seeds.length,0);
});

test('coasting after a suppressed vehicle ID keeps the last confirmed nose relative to its axis',()=>{
  const filter=new StreetTrackFilter();
  const car={...person(8,0,-2),label:2,speed:2,courseDeg:60,bodyHeadingDeg:null,axisDeg:60};
  filter.observe([car],pose(0));
  const front=filter.observe([{...car,bodyHeadingDeg:241,bodyObservedAt:.18}],pose(.18))[0];
  const [held]=filter.observe([{...car,bodyHeadingDeg:233,bodyObservedAt:.18,age:.05}],pose(.23));
  assert.ok(Math.abs(turnBetween(held.viewAxisDeg,front.viewAxisDeg))<.01);
  assert.equal(held.bodyHeadingDeg,front.bodyHeadingDeg);
  assert.ok(Math.abs(turnBetween(held.bodyHeadingDeg,held.viewAxisDeg))>170);
});

test('a live clock shows the present moment of the flight and runs on a bounded way past the newest exposure',()=>{
  const behind=new ExposureClock(),live=new ExposureClock({live:true});
  let now,shown;
  for(let wall=0;wall<=4000;wall+=40){
    now=1+wall/1000;
    // An exposure every 80 ms, ready a tenth of a second after it was taken.
    if(wall%80===0&&wall>=120)for(const clock of [behind,live])clock.receive(now-.1,wall);
    shown={behind:behind.advance(wall,null,now),live:live.advance(wall,null,now)};
  }
  assert.ok(now-shown.live<.03,'the live clock shows a moment '+(now-shown.live).toFixed(3)+' s old');
  assert.ok(now-shown.behind>.15,'the reserve clock is only '+(now-shown.behind).toFixed(3)+' s behind');
  // The exposures stop arriving: what is drawn is carried on for 0.28 s and no farther.
  const newest=live.latest;
  for(let wall=4040;wall<=5200;wall+=40)shown.live=live.advance(wall,null,1+wall/1000);
  assert.ok(Math.abs(shown.live-(newest+.28))<1e-9,'the live clock stands '+(shown.live-newest).toFixed(3)+' s past the newest exposure');
});

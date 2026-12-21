import {projectWidePoint} from './camera_wide_traffic.js';
import {pedestrianMotion} from './camera_pedestrian_motion.js';
import {fitParkedLowerEdge,fitWideBusCentre,vehicleShapes} from './camera_vehicle_fit.js';
import {fitRoadPosition,observeVehicleTravelDirection,vehicleTravelForecast} from './camera_road_kinematics.js';
import {observeRoadTrajectory, roadTrajectoryRow} from './camera_road_trajectory.js';
import {observeVehicleFacing,vehicleObservedFace} from './camera_vehicle_view.js';
import {crownBehindWall,StaticLandmarkEstimate} from './camera_static_landmarks.js';
import {advanceVehicleBody, angleDifference, correctTrafficMotion, forecastTrafficMotion, startTrafficMotion,
  trafficInnovation, trafficMeasurement, triangulateStoppedVehicle, vehicleTurnLimit} from './camera_traffic_dynamics.js';
import {laneCorrectionNormal,laneGuidedForecast,observeTrafficLane,streetTangent,trafficLaneTangent,vehicleRoadCoordinates,walkingTangent} from './camera_traffic_streets.js';

const rad=Math.PI/180;
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const degrees=yaw=>Number.isFinite(yaw)?((yaw/rad)%360+360)%360:null;
const vehicle=label=>vehicleShapes.has(label);
const family=label=>vehicle(label)?2:label===15?1:label===10?9:label;
const separation=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);
const maxGap=new Map([[1,3.4],[2,5.0],[3,2.0],[4,17],[9,4],[10,4],[13,4.4]]);
const holdTime=new Map([[1,.48],[2,.95],[3,.20],[4,5.8],[9,.80],[10,.73],[13,.66]]);
const fadeTime=new Map([[1,.9],[2,1.25],[3,.53],[4,3.4],[9,1.2],[10,1.2],[13,1.20]]);
const parkingEvidenceGap=1.10;

// A foreground vehicle is new optical evidence that a known parking spot is
// still hidden. Measure this extension from the last image of the foreground,
// and keep a hard limit when the parked car itself has not been seen.
function verifiedParkingCover(track){
  if(track.label!==2||!track.stationary||track.clear<5||track.lastStrong-track.first<.72)return 0;
  return clamp(track.covered-track.lastStrong,0,7);
}

function parkingGap(track){
  const recent=track.stopSamples?.slice(-2);
  if(recent?.length===2&&recent.every(sample=>sample.opticalParking)&&
     separation(recent[0].position,recent[1].position)<.72)return 2.45;
  return parkingEvidenceGap;
}

function cameraFrame(pose){
  const heading=pose.heading_deg*rad,c=Math.cos(heading),s=Math.sin(heading);
  const eye=[pose.east_m,pose.height_m,-pose.north_m];
  return {
    heading,eye,
    direction:([x,y,z])=>[c*x-s*z,y,s*x+c*z],
    world:([x,y,z])=>[eye[0]+c*x-s*z,eye[1]+y,eye[2]+s*x+c*z],
    local:([x,y,z])=>[c*(x-eye[0])+s*(z-eye[2]),y-eye[1],-s*(x-eye[0])+c*(z-eye[2])],
  };
}

function overlapRatio(a,b){
  const width=Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]));
  const height=Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1]));
  return width*height/Math.max(.01,Math.min((a[2]-a[0])*(a[3]-a[1]),(b[2]-b[0])*(b[3]-b[1])));
}

function independentBoxes(a,b){
  for(const x of a)for(const y of b){
    if(x.cam!==y.cam || x.clipped || y.clipped || overlapRatio(x.box,y.box)>.42)continue;
    const width=Math.min(x.box[2]-x.box[0],y.box[2]-y.box[0])/640;
    const height=Math.min(x.box[3]-x.box[1],y.box[3]-y.box[1])/640;
    if(Math.abs(x.uv[0]-y.uv[0])>Math.max(.014,.54*width)||
       Math.abs(x.uv[1]-y.uv[1])>Math.max(.014,.54*height))return true;
  }
  return false;
}

function separatelyPhotographed(a,b,time){
  const left=a.clearViews,right=b.clearViews;
  if(!left||!right)return false;
  let i=left.length-1,j=right.length-1;
  while(i>=0&&j>=0){
    const x=left[i],y=right[j];
    if(time-Math.min(x.time,y.time)>.95)return false;
    if(x.time===y.time){
      if(independentBoxes(x.crops,y.crops))return true;
      i--;j--;
    }else if(x.time>y.time)i--;
    else j--;
  }
  return false;
}

function directionEvidence(crops,heading){
  // Use the doubled angle for the unsigned axis. This preserves a common
  // axis when two lenses disagree about which end is the nose.
  let sx=0,cz=0,weight=0;
  const noses=[];
  for(const crop of crops){
    const w=crop.q*(crop.clipped?.42:1)*(crop.weak?.40:1);
    const {axisYaw,noseYaw}=crop;
    if(Number.isFinite(axisYaw)){
      const angle=Math.PI-axisYaw+heading,support=crop.axisStrength*w;
      sx+=Math.sin(2*angle)*support;cz+=Math.cos(2*angle)*support;weight+=support;
    }
    if(Number.isFinite(noseYaw))noses.push({
      angle:Math.PI-noseYaw+heading,
      weight:w*clamp((crop.noseStrength-.43)/.54,0,1)*clamp(20*Math.sqrt(crop.area),.35,1),
    });
  }
  const strength=Math.hypot(sx,cz);
  return {axis:weight>0&&strength>=.52*weight?.5*Math.atan2(sx,cz):null,strength,noses};
}

function locateTree(crops,position,range,frame,trees,hidden){
  let best=null,score=Infinity,runnerUp=Infinity;
  for(const tree of trees){
    const distance=separation(position,tree.world),gate=Math.min(14,1.6+.145*range);
    if(distance>=gate||crownBehindWall(tree.world,tree.height,frame.eye,hidden))continue;
    const local=frame.local(tree.world),agreement=imageAgreement(crops,local);
    const support=crops.some(crop=>{
      // A leaf cluster or the top of a trunk may be the only part of this
      // tree above a bus. Compare the projected crown span as well as its centre.
      const samples=[-.32,-.02,.26].map(f=>projectWidePoint(crop.camera,[local[0],local[1]+f*tree.height,local[2]]));
      const [l,t,r,b]=crop.box.map(x=>x/640);
      return samples.some(uv=>uv&&uv[0]>l-.018&&uv[0]<r+.018&&uv[1]>t-.018&&uv[1]<b+.018);
    });
    if(!support&&agreement.closest>1.12)continue;
    const cost=.64*distance/gate+.22*Math.min(1.6,agreement.closest)+(support?0:.27);
    if(cost<score){runnerUp=score;best=tree;score=cost;}
    else runnerUp=Math.min(runnerUp,cost);
  }
  return {site:score<.98&&runnerUp-score>.15?best:null,ambiguous:score<.98&&runnerUp-score<=.15};
}

function observations(objects,frame,trees,streets,hidden){
  return objects.map(obj=>{
    const primary=obj.detectorCrop,crops=obj.detectorCrops,measured=frame.world(obj.p);
    if(obj.label===4&&crownBehindWall(measured,obj.measurement.dimensions.height,frame.eye,hidden))return null;
    const crown=obj.label===4?locateTree(crops,measured,obj.range,frame,trees,hidden):null,tree=crown?.site;
    const bearing=directionEvidence(crops,frame.heading);
    const street=vehicle(obj.label)?streetTangent(streets,measured[0],measured[2],true):null;
    let position=tree?.world??measured;
    // A coarse single-image lane prior gates competing bus IDs. The body
    // trajectory estimates its occupied strip from raw, unsnapped RGB centres.
    if(obj.label===12&&street&&!street.junction&&street.over===0&&street.half<=4.5&&Math.abs(street.across)>.46&&
        Number.isFinite(bearing.axis)&&Math.abs(angleDifference(street.bearing,bearing.axis,Math.PI))<.39){
      const expected=Math.sign(street.across)*street.half*.5;
      const shift=.57*clamp(expected-street.across,-1.3,1.3);
      position=[measured[0]+shift*street.normal[0],measured[1],measured[2]+shift*street.normal[1]];
    }
    const camera=frame.world(primary.origin);
    const ray=position.map((value,i)=>(value-camera[i])/Math.max(.5,obj.range));
    const measurement=trafficMeasurement(position,ray,obj.range,obj.q,obj.label,crops.length>1);
    const clear=crops.some(c=>!c.clipped&&(c.parking||c.q>=(obj.label===13?.53:obj.label===12?.325:.48)));
    const disputed=!clear&&street&&Number.isFinite(bearing.axis)&&Math.abs(angleDifference(street.bearing,bearing.axis,Math.PI))>.52;
    if(vehicle(obj.label)&&!disputed&&!primary.parking&&!primary.clipped&&!primary.weak){
      measurement.lens=primary.cam;
      // The wheel fit groups successive centres by lens. A fused centre can
      // move when another aperture contributes, even if this image is steady.
      measurement.opticalPosition=primary.vehicleCentre?frame.world(primary.vehicleCentre):measured;
      measurement.boxCentre=silhouetteGroundCentre(primary,frame,measured[1])?.point;
    }
    return {obj,crops,frame,measurement,position,measured,tree,ambiguousTree:crown?.ambiguous,street,range:obj.range,strong:!obj.weak,
      parking:crops.every(c=>c.parking),
      opticalParking:crops.every(c=>c.opticalParking),
      clear,
      bearing};
  }).filter(v=>v?.position.every(Number.isFinite));
}

function observeTree(track,obs,time,frame){
  if(!track.tree){
    const crop=obs.obj.detectorCrop,origin=frame.world(crop.origin);
    const estimate=track.landmark??=new StaticLandmarkEstimate();
    estimate.observe(obs.measured,obs.obj.measurement.dimensions.height,origin,time,track.confirmed,obs.strong&&!crop.clipped&&!obs.ambiguousTree);
    if(obs.tree&&obs.strong){
      const old=track.treeCandidate;
      if(old?.site.key===obs.tree.key&&time>old.time&&time-old.last<=1.5){
        const dx=obs.tree.world[0]-old.origin[0],dz=obs.tree.world[2]-old.origin[2];
        const baseline=Math.abs((origin[0]-old.origin[0])*dz-(origin[2]-old.origin[2])*dx)/Math.max(1,Math.hypot(dx,dz));
        if(!track.confirmed||separation(estimate.position,obs.tree.world)<.65||baseline>Math.max(1.35,.035*obs.range))track.tree=obs.tree;
        old.last=time;
      }else track.treeCandidate={site:obs.tree,origin,time,last:time};
    }
  }
  const [x,y,z]=track.tree?.world??track.landmark.position;
  track.filter.state=[x,z,0,0];track.filter.vertical.y=y;track.filter.vertical.vy=0;
}

function imageAgreement(crops,point){
  let closest=Infinity,inside=false;
  for(const crop of crops){
    const uv=projectWidePoint(crop.camera,point);
    if(!uv)continue;
    const [l,t,r,b]=crop.box.map(v=>v/640);
    const w=r-l,h=b-t;
    const x=Math.abs(uv[0]-crop.uv[0]),y=Math.abs(uv[1]-crop.uv[1]);
    closest=Math.min(closest,Math.hypot(x/(.018+.34*w),y/(.018+.34*h)));
    const edgeX=.010+.17*w,edgeY=.010+.17*h;
    inside||=uv[0]>=l-edgeX&&uv[0]<=r+edgeX&&uv[1]>=t-edgeY&&uv[1]<=b+edgeY;
  }
  return {closest,inside};
}

function carLaneIntent(lane,street,obs,frame,visualAxis){
  const intent={steering:Number.isFinite(visualAxis),outsideLane:true};
  if(!lane||!street||street.ambiguous||lane.road!==street.road||lane.mode==='acquiring'||!obs.strong||!obs.clear)return intent;
  const shift=lane.offset-street.across;
  if(Math.abs(shift)<=.50)return intent;
  // A depth error can shift the estimated centre sideways while the old
  // lane still explains the same pixels. Check the lane at this road station.
  const [x,y,z]=obs.measured,[nx,nz]=street.normal;
  const onLane=[x+shift*nx,y,z+shift*nz];
  intent.outsideLane=imageAgreement(obs.crops,frame.local(onLane)).closest>.68||
    obs.crops.filter(crop=>!crop.weak&&!crop.clipped).length>1;
  return intent;
}

function observeVehicleRoad(track,obs,frame,streets,time){
  if(track.stationary||track.parkingOnly){track.roadCourse=null;return;}
  // A partially clipped car can still locate its strip over several
  // exposures. Leave those centres to the trajectory's robust fit when the
  // projected centre is visible and only one mapped road explains it.
  const partialCar=track.label===2&&obs.street&&!obs.street.ambiguous&&
    obs.crops.some(c=>!c.weak&&c.q>=.34&&c.uv.every(v=>v>=0&&v<=1));
  if(obs.obj.label!==track.label||obs.parking||!obs.strong||(!obs.clear&&!partialCar))return;
  const [x,y,z]=obs.measured,prior=track.roadCourse;
  const nearest=obs.street;
  const road=Number.isFinite(prior?.offset)?vehicleRoadCoordinates(streets,prior.road,x,z):null;
  const measured=road??(nearest&&!nearest.ambiguous?vehicleRoadCoordinates(streets,nearest.road,x,z):null);
  if(!measured||measured.over>.65)return;
  const [xx,xz,zz]=obs.measurement.r,{nx,nz}=measured;
  const sigma=Math.sqrt(Math.max(0,xx*nx*nx+2*xz*nx*nz+zz*nz*nz));
  let outside=false;
  if(road&&Math.abs(road.lateral-prior.offset)>.45){
    const point=[road.x+road.nx*prior.offset,y,road.z+road.nz*prior.offset];
    outside=imageAgreement(obs.crops,frame.local(point)).closest>.75;
  }
  const axis=obs.bearing.strength>.36?obs.bearing.axis:null;
  track.roadCourse=observeRoadTrajectory(prior,measured,{time,sigma,outside,axis});
}

// An unsigned body axis also fits an oncoming vehicle. Only an established
// RGB nose and a coherent new RGB vote distinguish that case from reversing.
function oppositeNose(track,obs,time){
  if(!track.nose||track.strong<5||!Number.isFinite(track.axis)||time-track.noseSeen>2.8)return false;
  let sum=0,mass=0;
  for(const nose of obs.bearing.noses){
    sum+=nose.weight*Math.cos(nose.angle-track.axis)*track.nose;
    mass+=nose.weight;
  }
  return mass>.23&&sum<-.77*mass;
}

function laneMatchCost(track,obs,prediction){
  const lane=track.lane,street=obs.street;
  if(lane?.mode!=='keeping'||!street||street.ambiguous||street.road!==lane.road||
     prediction.time-lane.last>2.6||Math.abs(angleDifference(street.bearing,lane.bearing))>.45)return 0;
  const [nx,nz]=street.normal,[xx,xz,zz]=obs.measurement.r;
  const sigma=Math.sqrt(xx*nx*nx+2*xz*nx*nz+zz*nz*nz);
  const lateral=Math.abs(street.across-lane.offset);
  const allowance=.55+sigma+.55*Math.min(prediction.dt,1.4);
  return .26*clamp((lateral-allowance)/Math.max(.45,sigma),0,1);
}

function differentParkedBody(track,obs){
  return Boolean(track.stationary&&track.label!==obs.obj.label&&
    (track.label===12||obs.obj.label===12));
}

function candidateCost(track,prediction,obs,frame){
  const label=track.label,distance=separation(prediction.world,obs.position);
  // A range-free photograph can verify that a stationary car is still at
  // its anchor. Use that time for association gates and retain the age of
  // the last range measurement in the filter covariance.
  const age=track.stationary?prediction.time-track.lastStrong:prediction.dt;
  const shape=vehicleShapes.get(label),isVehicle=Boolean(shape),isAir=label===13||label===3;
  if(differentParkedBody(track,obs))return null;
  if(obs.opticalParking){
    if(track.stationary&&label===2){
      const image=imageAgreement(obs.crops,frame.local(track.stationary.position));
      if(!image.inside||image.closest>.72||distance>1.15+.020*obs.range)return null;
      return {score:.16+.26*image.closest+.12*distance,broad:false,inside:true,coherent:true,parkingPresence:true};
    }
    if(!track.parkingOnly||track.confirmed)return null;
  }
  if(track.parkingOnly&&!track.confirmed&&label!==obs.obj.label)return null;
  if(obs.parking&&track.filter.velocityKnown&&!track.stationary&&!track.parkingOnly&&Math.hypot(...prediction.velocity)>1.3)return null;
  // A parking hypothesis can wait through a blind interval. Match the last
  // well-localized body, since a range change in two boxes can imply spurious speed.
  if(track.parkingOnly&&!track.confirmed&&age>.40){
    const anchor=track.stopSamples?.at(-1)?.position??track.observation.measured;
    const anchorImage=imageAgreement(obs.crops,frame.local(anchor));
    const offset=separation(anchor,obs.measured);
    if(!obs.strong||!obs.clear||!anchorImage.inside||anchorImage.closest>.90||offset>1.05+.024*obs.range)return null;
    return {score:.31+.18*offset+.30*anchorImage.closest,inside:true,coherent:true,broad:false};
  }
  const tree=track.tree??(!track.confirmed&&track.treeCandidate?.site);
  if(tree&&obs.tree)return tree.key===obs.tree.key?{score:.02,broad:false,inside:true,coherent:true}:null;
  if(label===4&&track.confirmed){
    const image=imageAgreement(obs.crops,frame.local(prediction.world));
    const limit=Math.min(11,1.4+.16*obs.range);
    if(!image.inside||image.closest>1.18||distance>limit)return null;
    return {score:.12+.38*image.closest+.33*distance/limit,inside:true,coherent:true,broad:false};
  }
  const minGate=isVehicle?3.3:isAir?1.9:1.25;
  const allowance=isVehicle?4.7:isAir?3.4:2.15;
  const gate=minGate+.04*obs.range+Math.min(allowance,.64*age**2);
  if(distance>gate||isAir&&Math.abs(prediction.world[1]-obs.position[1])>2.1+.035*obs.range+age)return null;
  const image=imageAgreement(obs.crops,frame.local(prediction.world));
  // A small, distant box can fall inside the expanded range gate of
  // either lane after an occlusion. Require the projected centre to agree.
  if(label===2&&track.confirmed&&!track.stationary&&obs.obj.label===label&&
     prediction.time-track.lastStrong>.70&&obs.crops.length===1&&obs.obj.q<.50&&
     obs.range>4*shape.length&&distance>shape.width&&
     (!image.inside||image.closest>.92))return null;
  if(label===2&&track.stationary&&age>=maxGap.get(2)&&
     (obs.obj.label!==2||!obs.strong||!image.inside||image.closest>.82||distance>1.05+.024*obs.range))return null;
  const squared=trafficInnovation(prediction,obs.measurement,label);
  const recent=age<1.05;
  const coherent=image.closest<(isVehicle?1.22:1.02);
  const supportedDepth=coherent&&image.inside&&age<1.55;
  if(squared>19&&(!supportedDepth||squared>42))return null;
  if(!obs.strong&&(!track.confirmed||!coherent||age>1.4||squared>(label===12?13:15)))return null;
  if(age>2.0&&(!coherent||distance>minGate+.024*obs.range||squared>11))return null;
  // A weak raw range can drift along its camera ray without moving its projected
  // centre. Absolute gates still bound the resulting 3D innovation.
  let score=.61*Math.min(1.45,Math.sqrt(squared/14))+.25*Math.min(1.5,image.closest);
  if(supportedDepth)score-=.11;
  if(!recent)score+=.06*Math.min(3,age);
  if(!track.confirmed)score+=.075;
  if(label===12&&label===obs.obj.label&&supportedDepth&&track.strong>=10&&
     prediction.time-(track.displayedAt??-Infinity)<.22)score-=.065;
  if(track.label!==obs.obj.label){
    if(!image.inside || image.closest>1.22 || squared>9.5 || age>1.35)return null;
    score+=.16;
  }
  if(isVehicle&&Number.isFinite(track.axis)){
    const laneCost=laneMatchCost(track,obs,prediction);
    score+=laneCost;
    if(oppositeNose(track,obs,prediction.time)){
      if(laneCost>.18&&age>.28)return null;
      score+=.21;
    }
    const [dx,,dz]=obs.position.map((v,i)=>v-prediction.world[i]);
    const lateral=Math.abs(dx*Math.cos(track.axis)+dz*Math.sin(track.axis));
    if(track.filter.velocityKnown&&lateral>(label===12?1.4:1.65)+.018*obs.range+.65*age&&
       (!coherent||squared>10))return null;
    if(Number.isFinite(obs.bearing.axis)&&obs.bearing.strength>.62){
      score+=.12*Math.min(1,Math.abs(angleDifference(track.axis,obs.bearing.axis,Math.PI))/.85);
    }
  }
  return {score,inside:image.inside,coherent,broad:squared>8 || !image.inside};
}

function busHandoffOwner(a,b,obs,frame,time){
  if(obs.obj.label!==12||!obs.strong||a.track.label!==12||b.track.label!==12)return null;
  for(const [candidate,alternate] of [[a,b],[b,a]]){
    const established=candidate.track,other=alternate.track;
    const lane=established.lane,age=time-established.lastStrong;
    if(established.stationary||other.stationary||lane?.mode!=='keeping'||lane.support<4||time-lane.last>.9||
       established.strong<8||time-(established.displayedAt??-Infinity)>.18||age<.16||age>.82||
       other.lane?.mode==='keeping'&&!other.displaySuppressed||!established.body||!other.body||
       !Number.isFinite(established.axis)||!Number.isFinite(other.axis)||
       Math.abs(angleDifference(established.axis,other.axis,Math.PI))>.26||
       independentBoxes(established.observation.crops,other.observation.crops)||oppositeNose(established,obs,time))continue;
    const [x,,z]=established.forecast.world,[otherX,,otherZ]=other.forecast.world;
    const dx=otherX-x,dz=otherZ-z;
    const c=Math.cos(established.axis),s=Math.sin(established.axis);
    if(Math.abs(dx*c+dz*s)>1.22||Math.abs(dx*s-dz*c)>4.25)continue;
    const image=imageAgreement(obs.crops,frame.local(established.forecast.world));
    if(image.inside&&image.closest<=.86)return candidate;
  }
  return null;
}

function recentBusSilhouette(track,obs,frame,time){
  const {forecast,axis}=track,age=time-track.lastStrong;
  if(track.label!==12||obs.obj.label!==12||!obs.strong||!obs.clear||!track.filter.velocityKnown||
     track.strong<14||age>.20||!Number.isFinite(axis)||!Number.isFinite(obs.bearing.axis)||
     obs.bearing.strength<.25||oppositeNose(track,obs,time)||
     Math.abs(angleDifference(axis,obs.bearing.axis,Math.PI))>.21)return null;
  const image=imageAgreement(obs.crops,frame.local(forecast.world));
  if(!image.inside||image.closest>.63||!track.observation.crops.some(last=>
    obs.crops.some(next=>next.cam===last.cam&&overlapRatio(last.box,next.box)>.48)))return null;
  // A clear, continuous silhouette may move in range as a new face appears.
  // Preserve its ID and let the bounded body filter work off the discrepancy.
  const distance=separation(forecast.world,obs.position);
  const limit=2.8+.027*obs.range;
  const innovation=trafficInnovation(forecast,obs.measurement,12);
  if(distance>limit||innovation>17)return null;
  return {score:.42+.22*image.closest/.63+.18*distance/limit+.10*innovation/17,
    broad:true,reacquired:true};
}

function coastClippedBus(track,forecast){
  const last=track.clippedBusMotion;
  if(track.label!==12||!last||track.stationary)return forecast;
  const dt=forecast.time-last.time;
  if(dt<.04||dt>3.1)return forecast;
  const [vx,,vz]=last.velocity;
  const speed=Math.hypot(vx,vz);
  if(speed<.75)return forecast;
  // A partial silhouette can turn range error into wheel speed. Coast from
  // the last lane-aligned body while waiting for a new centre measurement.
  const slowdown=.8;
  const elapsed=Math.min(dt,speed/slowdown);
  const travel=elapsed-.5*slowdown*elapsed*elapsed/speed;
  const remaining=Math.max(0,1-slowdown*dt/speed);
  const [x,y,z]=last.world;
  const world=[x+vx*travel,y,z+vz*travel];
  const velocity=[vx*remaining,0,vz*remaining];
  return {...forecast,world,velocity,state:[world[0],world[2],velocity[0],velocity[2]]};
}

function busReturnCost(track,obs,frame,streets,time){
  const {forecast,axis}=track,age=time-track.lastStrong;
  if(track.label!==12||obs.obj.label!==12||!obs.strong||!track.filter.velocityKnown||
     track.strong<5||age<.62||age>4.1||!Number.isFinite(axis))return null;
  const hidden=Math.max(track.covered,track.walled)>track.lastStrong;
  const lane=streetTangent(streets,forecast.world[0],forecast.world[2]);
  const observedLane=streetTangent(streets,obs.position[0],obs.position[2]);
  const onStraight=lane&&observedLane&&lane.road===observedLane.road&&Math.abs(angleDifference(lane.bearing,axis,Math.PI))<.30&&
    Math.abs(angleDifference(lane.bearing,observedLane.bearing,Math.PI))<.18;
  const heading=Number.isFinite(obs.bearing.axis)?Math.abs(angleDifference(axis,obs.bearing.axis,Math.PI)):null;
  const image=imageAgreement(obs.crops,frame.local(forecast.world));
  if(!hidden||!obs.clear){
    // A missed frame can be a lens handoff with no wall or merged box. Let a
    // repeated lane and a compatible image admit range error along that lane.
    const lastLane=track.lane;
    if(lastLane?.mode!=='keeping'||!observedLane||observedLane.ambiguous||lastLane.road!==observedLane.road||
       time-lastLane.last>3.8||Math.abs(angleDifference(lastLane.bearing,observedLane.bearing))>.20||
       Math.abs(observedLane.across-lastLane.offset)>1.30||heading==null||heading>.33||
       obs.bearing.strength<.12||oppositeNose(track,obs,time)||image.closest>(obs.clear?2.55:1.85))return null;
    const [nx,nz]=observedLane.normal;
    const dx=obs.position[0]-forecast.world[0],dz=obs.position[2]-forecast.world[2];
    const cross=Math.abs(dx*nx+dz*nz),along=Math.abs(dx*nz-dz*nx);
    const limit=Math.min(9.0,3.4+1.35*age+.032*obs.range);
    const innovation=trafficInnovation(forecast,obs.measurement,12);
    if(cross>2.3||along>limit||innovation>(obs.clear?20:12))return null;
    return {score:.32+.23*along/limit+.18*cross/2.3+.18*image.closest/2.55+.07*heading/.33,
      broad:!image.inside,reacquired:true,laneReturn:true};
  }
  if(onStraight&&oppositeNose(track,obs,time)&&laneMatchCost(track,obs,forecast)>.12)return null;
  const bearing=onStraight?lane.bearing:axis;
  const [dx,,dz]=obs.position.map((value,i)=>value-forecast.world[i]);
  const across=Math.abs(dx*Math.cos(bearing)+dz*Math.sin(bearing));
  const along=Math.abs(dx*Math.sin(bearing)-dz*Math.cos(bearing));
  const lateral=1.03+Math.min(.78,obs.range*.018);
  const longitudinal=3.1+Math.min(4.2,age*1.35)+(onStraight?1.15:0);
  if(across>lateral||along>longitudinal)return null;
  if(heading!=null&&heading>.46)return null;
  const imageLimit=onStraight&&heading!=null?3.5:2.10;
  if(image.closest>imageLimit||heading==null&&(!image.inside||image.closest>1.15))return null;
  if(trafficInnovation(forecast,obs.measurement,12)>35)return null;
  return {score:.42*across/lateral+.24*along/longitudinal+.26*Math.min(1,image.closest/imageLimit)+.04*age,
    broad:!image.inside,reacquired:true};
}

function updateFacing(track,obs,prediction,streets,time){
  const evidence=obs.bearing;
  const [vx,,vz]=prediction.velocity,speed=Math.hypot(vx,vz);
  const moving=track.filter.velocityKnown&&speed>.82;
  const course=moving?Math.atan2(vx,-vz):null;
  const projected=streetTangent(streets,prediction.world[0],prediction.world[2]);
  const street=track.stationary||obs.parking||!moving&&projected?.over>0?null:projected;
  const dt=time-track.seen;
  const hasAxis=Number.isFinite(track.axis);
  const input=Number.isFinite(evidence.axis)?evidence.axis:course;
  if(!hasAxis){
    if(street&&(!Number.isFinite(input)||Math.abs(angleDifference(street.bearing,input,Math.PI))<1.08)){
      track.axis=Number.isFinite(input)?input+.82*angleDifference(input,street.bearing,Math.PI):street.bearing;
    }else if(Number.isFinite(input))track.axis=input;
  }else if(dt>0){
    const drift=prediction.dt>0&&moving?track.filter.turn*-.95*Math.expm1(-prediction.dt/.95):0;
    const prior=track.axis+drift;
    let numerator=0,weight=0;
    const add=(angle,support)=>{
      if(!Number.isFinite(angle))return;
      const turn=angleDifference(prior,angle,Math.PI);
      numerator+=clamp(turn,-.62,.62)*support;weight+=support;
    };
    const weak=!obs.strong;
    const motionStreet=street&&(!moving||Math.abs(angleDifference(street.bearing,course,Math.PI))<.42);
    const useStreet=motionStreet&&Math.abs(angleDifference(prior,street.bearing,Math.PI))<.66;
    add(course,moving?(useStreet?.79:1.5):0);
    if(useStreet)add(street.bearing,track.label===12?2.1:1.25);
    add(evidence.axis,weak?.12:.45+Math.min(.85,evidence.strength));
    // A stationary car may refine its axis over several frames. A moving
    // vehicle turns at its wheelbase/grip limit even under a noisy 90° cue.
    const turningRate=moving?Math.max(.11,vehicleTurnLimit(track.label,speed)):.40;
    const limit=(track.stationary&&!track.stationary.departure?.11:turningRate)*Math.min(.35,dt);
    const settle=track.stationary?1.35:moving?.26:.31;
    const correction=(weight?numerator/weight:0)*-Math.expm1(-dt/settle);
    track.axis=prior+clamp(correction,-limit,limit);
  }
  if(!Number.isFinite(track.axis)||!obs.strong)return;
  let vote=0,mass=0;
  for(const nose of evidence.noses){
    const agreement=Math.cos(nose.angle-track.axis);
    if(Math.abs(agreement)<.64)continue;
    vote+=nose.weight*agreement;mass+=nose.weight;
  }
  if(mass<=.02||Math.abs(vote)<.53*mass)return;
  const sign=Math.sign(vote);
  if(track.noseVotes?.sign!==sign||time-track.noseVotes.last>.55){
    track.noseVotes={sign,first:time,last:time,weight:0,count:0};
  }
  const votes=track.noseVotes;
  votes.last=time;votes.count++;
  votes.weight+=Math.min(.84,Math.abs(vote))*Math.min(1.5,Math.max(.50,dt/.074||1));
  if(sign===track.nose){
    track.noseSeen=time;
  }else if(!track.nose&&((votes.count>=2&&votes.weight>.52)||(obs.crops.length>=2&&Math.abs(vote)>.93)) ||
           track.nose&&votes.count>=5&&time-votes.first>.58&&votes.weight>2.25){
    track.nose=sign;track.noseSeen=time;
  }
}

function footprintClash(left,right){
  if(left.label!==right.label&&family(left.label)!==family(right.label))return false;
  const a=left.forecast.world,b=right.forecast.world;
  if(Math.abs(a[1]-b[1])>(left.label===13?.86:1.35))return false;
  const distance=separation(a,b);
  if(!vehicle(left.label)){
    const gate=left.label===13?1.05:left.label===4?1.65:family(left.label)===1?.34:.57;
    return distance<gate;
  }
  const aShape=vehicleShapes.get(left.label),bShape=vehicleShapes.get(right.label);
  const shortest=Math.min(aShape.length,bShape.length),narrowest=Math.min(aShape.width,bShape.width);
  if(distance>=.78*shortest)return false;
  const axes=[left.axis,right.axis].filter(Number.isFinite);
  if(!axes.length)return distance<.75*narrowest;
  const dx=a[0]-b[0],dz=a[2]-b[2];
  const radius=(shape,reference,axis)=>{
    const delta=axis-reference;
    return .5*(shape.width*Math.abs(Math.cos(delta))+shape.length*Math.abs(Math.sin(delta)));
  };
  // A separating axis at a bus flank distinguishes adjacent lanes.
  // Contract each body slightly so close but distinct traffic can coexist.
  return distance<.62*narrowest||axes.every(axis=>[axis,axis+Math.PI/2].every(direction=>
    Math.abs(dx*Math.cos(direction)+dz*Math.sin(direction))<
      .77*(radius(aShape,left.axis??axis,direction)+radius(bShape,right.axis??axis,direction))));
}

function trackBody(track,prediction){
  return {label:track.label,axis:track.axis,forecast:prediction};
}

function foregroundTraffic(items,time,frame){
  const lenses=new Map();
  for(const t of items){
    if(!t.confirmed||!vehicle(t.label)||t.lastStrong!==time||!t.observation.clear)continue;
    const p=frame.local(t.forecast.world);
    for(const crop of t.observation.crops){
      if(crop.weak)continue;
      const {cam,camera,box}=crop;
      if(!lenses.has(cam))lenses.set(cam,{camera,bodies:[]});
      const [x,y,z]=camera.axis;
      lenses.get(cam).bodies.push({box,depth:x*p[0]+y*p[1]+z*p[2]+(t.label===12?2.2:1.5)});
    }
  }
  return lenses;
}

function hiddenByTraffic(lenses,point){
  for(const {camera,bodies} of lenses.values()){
    const uv=projectWidePoint(camera,point);
    if(!uv)continue;
    const u=uv[0]*640,v=uv[1]*640;
    const [x,y,z]=camera.axis,depth=x*point[0]+y*point[1]+z*point[2];
    if(bodies.some(({box:[l,t,r,b],depth:front})=>depth>front&&u>=l+1&&u<=r-1&&v>=t+1&&v<=b-1))return true;
  }
  return false;
}

function overlapImage(observer,other,p){
  const since=clamp(other.body.time-observer.seen,0,.35);
  const projected=p.map((value,i)=>value-since*other.body.velocity[i]);
  const {crops,frame}=observer.observation;
  return imageAgreement(crops,frame.local(projected));
}

function duplicateCoastingVehicle(candidate,fresh){
  const {label,track,row}=candidate;
  if(label!==fresh.label||!vehicle(label)||row.age<=.28||fresh.row.age>.10||
     track.stationary||!fresh.track.observation.clear)return false;
  const point=row.bodyWorld,other=fresh.row.bodyWorld;
  const distance=separation(point,other);
  if(label===2){
    if(distance>=3.4)return false;
  }else{
    const shape=vehicleShapes.get(label),axis=candidate.axis;
    if(distance>=.64*shape.length||!Number.isFinite(axis)||!Number.isFinite(fresh.axis)||
       Math.abs(angleDifference(axis,fresh.axis,Math.PI))>.26)return false;
    const cross=Math.abs((point[0]-other[0])*Math.cos(axis)+(point[2]-other[2])*Math.sin(axis));
    if(cross>=.54*shape.width)return false;
  }
  return overlapImage(fresh.track,track,point).closest<1.12;
}

function displayCoastPriority({track,row,label},time){
  // A photographed parking position can briefly overlap a noisier moving
  // hypothesis during a lens handoff. Prefer the confirmed position.
  if(label===2&&track.stationary?.opticallyConfirmed&&(row.age<=.48||row.occludedByTraffic&&row.age<=1.24))return -.5;
  let freshFor=label===12?.28:.22;
  if(time-(track.displayedAt??-Infinity)<=.35){
    if(track.stationary)freshFor=.64;
    // An overlapping box can briefly create another bus track at a
    // different depth. Keep the visible bus while its prediction is legible.
    else if(label===12&&track.strong>=12)freshFor=row.displayAlpha>=.45?1.16:.74;
    else if(label===2&&track.strong>=20)freshFor=.60;
  }
  // Recent pixels may revive a long-hidden candidate at a different depth.
  // Give the bus already on screen precedence only when their bodies overlap.
  const detached=label===12&&time-(track.returnAt??-Infinity)<.45&&time-(track.displayedAt??-Infinity)>.32;
  return Number(row.age>freshFor||detached);
}

function busFragmentOf(candidate,established,time){
  if(candidate.label!==12||established.label!==12||candidate.row.age>.32||established.row.age>1.55||
     established.track.strong<9||time-(established.track.displayedAt??-Infinity)>.22||
     time-(candidate.track.displayedSince??time)>.48||
     candidate.track.observation.clear&&candidate.track.clear>=4)return false;
  const first=established.track.displayedSince??-Infinity,second=candidate.track.displayedSince??Infinity;
  if(first>second||first===second&&established.row.id>candidate.row.id)return false;
  const {axis}=established;
  if(!Number.isFinite(axis)||!Number.isFinite(candidate.axis)||
     Math.abs(angleDifference(axis,candidate.axis,Math.PI))>.30)return false;
  if(candidate.track.observation.clear&&established.row.age<=.18&&
     independentBoxes(candidate.track.observation.crops,established.track.observation.crops))return false;
  const p=candidate.row.bodyWorld,q=established.row.bodyWorld;
  const dx=p[0]-q[0],dz=p[2]-q[2];
  return Math.abs(dx*Math.cos(axis)+dz*Math.sin(axis))<1.8&&
    Math.abs(dx*Math.sin(axis)-dz*Math.cos(axis))<4.3&&
    overlapImage(candidate.track,established.track,q).closest<1.5;
}

function clippedBusHandoff(candidate,established,time){
  const {track:fragment,row:young}=candidate,{track:prior,row:known,axis}=established;
  if(candidate.label!==12||established.label!==12||fragment.clear>=2||fragment.strong>7||
     prior.clear<4||prior.strong<10||time-(prior.displayedAt??-Infinity)>.24||known.age>.42||
     young.age>.32||Math.abs(fragment.seen-prior.seen)>.22||
     independentBoxes(fragment.observation.crops,prior.observation.crops)||
     !Number.isFinite(axis)||!Number.isFinite(candidate.axis)||
     Math.abs(angleDifference(axis,candidate.axis,Math.PI))>.45)return false;
  const point=young.bodyWorld,centre=known.bodyWorld;
  const dx=point[0]-centre[0],dz=point[2]-centre[2];
  const fx=Math.sin(axis),fz=-Math.cos(axis);
  const along=dx*fx+dz*fz,cross=dx*fz-dz*fx;
  if(Math.abs(cross)>2.3||Math.abs(along)>5.5)return false;
  // A clipped box may contain just one end of the bus. Compare the visible
  // section of the established body before opening a second display track.
  const section=clamp(along,-3.9,3.9);
  return overlapImage(fragment,prior,[centre[0]+fx*section,centre[1],centre[2]+fz*section]).closest<1.35;
}

function overlappingBusFragment(candidate,established,time){
  const {track:a,row:left}=candidate,{track:b,row:right,axis}=established;
  if(candidate.label!==12||established.label!==12||b.strong<a.strong+6||
     b.displayedAt==null||left.age>.40||right.age>1.75||
     Math.abs(a.seen-b.seen)<.24&&independentBoxes(a.observation.crops,b.observation.crops)||
     !Number.isFinite(axis)||!Number.isFinite(candidate.axis)||
     Math.abs(angleDifference(axis,candidate.axis,Math.PI))>.30)return false;
  const dx=left.bodyWorld[0]-right.bodyWorld[0],dz=left.bodyWorld[2]-right.bodyWorld[2];
  const {width,length}=vehicleShapes.get(12);
  if(Math.abs(dx*Math.cos(axis)+dz*Math.sin(axis))>.73*width||
     Math.abs(dx*Math.sin(axis)-dz*Math.cos(axis))>.55*length)return false;
  const prior=a.fragment;
  const recent=prior?.id===right.id&&time-prior.time<.46;
  if(a.observation.obj.detectorCrop.cam===b.observation.obj.detectorCrop.cam)return recent;
  if(a.nose&&b.nose&&a.nose*b.nose*Math.cos(candidate.axis-axis)<-.30)return false;
  // Opposing velocity estimates alone cannot declare two buses identical.
  // Both camera views must also be able to contain the other track's centre.
  const [vx,,vz]=left.velocity,[wx,,wz]=right.velocity;
  if(vx*wx+vz*wz>=-1.5)return recent;
  const candidateImage=overlapImage(a,b,b.forecast.world);
  const establishedImage=overlapImage(b,a,a.forecast.world);
  if(!candidateImage.inside||!establishedImage.inside||candidateImage.closest>=1.12||establishedImage.closest>=1.12)return recent;
  a.fragment={id:right.id,time};
  return true;
}

// Repeated calibrated centres can establish a car's occupied strip even
// when its visible face gives an unreliable body axis.
function observeCarStrip(track,obs,time){
  if(track.label!==2||track.stationary||track.parkingOnly||!obs.strong||obs.parking||obs.obj.label!==2)return;
  const street=obs.street;
  if(!street||street.ambiguous||street.over>.25||!obs.crops.some(crop=>!crop.clipped&&crop.q>=.30))return;
  const samples=track.stripSamples??=[];
  const previous=samples.at(-1);
  if(previous&&(time-previous.time>.38||street.road!==previous.road||
     Math.abs(angleDifference(previous.bearing,street.bearing))>.36))samples.length=0;
  if(samples.length&&time-previous.time<.050)return;
  samples.push({time,road:street.road,bearing:street.bearing,offset:street.across,point:obs.measured});
  while(samples.length&&time-samples[0].time>.65)samples.shift();
  track.strip=null;
  if(samples.length<4||time-samples[0].time<.26)return;
  const along=[],across=[];
  const fx=Math.sin(street.bearing),fz=-Math.cos(street.bearing);
  for(let i=0;i<samples.length;i++)for(let j=i+1;j<samples.length;j++){
    const a=samples[i],b=samples[j],dt=b.time-a.time;
    if(dt<.17)continue;
    along.push(((b.point[0]-a.point[0])*fx+(b.point[2]-a.point[2])*fz)/dt);
    across.push((b.offset-a.offset)/dt);
  }
  if(along.length<3)return;
  const median=values=>values.sort((a,b)=>a-b)[values.length>>1];
  const speed=median(along),side=median(across);
  if(Math.abs(speed)<1.2||Math.abs(side)>Math.min(.85,.32*Math.abs(speed))||
     along.filter(value=>value*speed>0).length<.80*along.length)return;
  const offsets=samples.map(sample=>sample.offset);
  const offset=median(offsets);
  const spread=offsets[Math.floor(.8*offsets.length)]-offsets[Math.floor(.2*offsets.length)];
  if(spread>.78||Math.abs(street.across-offset)>.82)return;
  track.strip={road:street.road,bearing:street.bearing,last:time,mode:'keeping',angle:0,offset,speed};
}

function carStripGuide(track,street,time){
  const {strip,lane}=track;
  const steering=lane?.mode==='maneuver'&&lane.steeringConfirmed;
  if(!strip||!street||street.ambiguous||street.over>.25||strip.road!==street.road||
     Math.abs(angleDifference(strip.bearing,street.bearing))>.34||time-strip.last>.37||
     steering||lane?.travel?.elapsed>.17||track.stationary||track.parkingOnly)return null;
  const [vx,,vz]=track.forecast.velocity,[nx,nz]=street.normal;
  const speed=vx*Math.sin(street.bearing)-vz*Math.cos(street.bearing);
  if(speed*strip.speed<.60||Math.abs(vx*nx+vz*nz)>.85*Math.abs(speed)+.24||
     Math.abs(street.across-strip.offset)>2)return null;
  return strip;
}

function observeVehicleTravel(track,obs,time){
  const f=track.forecast;
  if(!obs.strong||!obs.clear||!track.filter.velocityKnown||!Number.isFinite(track.axis))return;
  const history=track.travelSamples??=[];
  if(history.length&&time-history.at(-1).time>.50)history.length=0;
  if(history.length&&time-history.at(-1).time<.055)return;
  history.push({time,p:obs.measured});
  while(history.length>1&&time-history[0].time>1.15)history.shift();
  const [vx,,vz]=f.velocity;
  const lane=track.lane?.mode==='keeping'?track.lane:null;
  const alignedBus=track.label===12&&track.lane?.mode!=='maneuver'&&Math.hypot(vx,vz)>1&&
    Math.abs(angleDifference(track.axis,Math.atan2(vx,-vz),Math.PI))<.27;
  if(lane||alignedBus){
    const bearing=lane?.bearing??track.axis;
    const fx=Math.sin(bearing),fz=-Math.cos(bearing);
    const speed=vx*fx+vz*fz;
    // A median of camera centres spaced in time is less sensitive to a
    // silhouette shifting at one lens handoff than consecutive differences.
    const samples=[];
    for(let i=0;i<history.length;i++){
      for(let j=i+1;j<history.length;j++){
        const a=history[i],b=history[j],dt=b.time-a.time;
        if(dt<.42)continue;
        samples.push(((b.p[0]-a.p[0])*fx+(b.p[2]-a.p[2])*fz)/dt);
      }
    }
    if(samples.length>=4){
      samples.sort((a,b)=>a-b);
      const estimate=samples[Math.floor(samples.length/2)];
      const spread=samples[Math.floor(.8*samples.length)]-samples[Math.floor(.2*samples.length)];
      const weight=clamp(1-spread/4.2,0,lane ? .76 : .65);
      if(estimate*speed>=0||Math.abs(speed)<.65)track.laneSpeed={time,bearing,estimate,weight};
    }
  }else track.laneSpeed=null;
  const model={label:track.label,speed:Math.hypot(vx,vz),bearing:Math.atan2(vx,-vz),
    accel:track.filter.accel,yaw:track.filter.turn};
  const fit=fitRoadPosition(history,time,model);
  if(!fit){track.travelFit=null;return;}
  const fx=Math.sin(track.axis),fz=-Math.cos(track.axis);
  const shift=clamp((fit[0]-f.world[0])*fx+(fit[2]-f.world[2])*fz,-1.6,1.6);
  const supported=history.filter(({time:stamp,p})=>Math.sign((p[0]+(time-stamp)*vx-f.world[0])*fx+
    (p[2]+(time-stamp)*vz-f.world[2])*fz)===Math.sign(shift));
  if(supported.length<history.length*.70){track.travelFit=null;return;}
  track.travelFit={x:shift*fx,z:shift*fz,time};
}

function fitStationaryCentre(samples){
  let a=0,b=0,c=0,u=0,v=0;
  for(const {position,r} of samples){
    const [xx,xz,zz]=r,det=xx*zz-xz*xz;
    const [x,,z]=position;
    a+=zz/det;b-=xz/det;c+=xx/det;
    u+=(zz*x-xz*z)/det;v+=(xx*z-xz*x)/det;
  }
  const det=a*c-b*b;
  return [(c*u-b*v)/det,samples.at(-1).position[1],(a*v-b*u)/det];
}

function stationaryAnchor(position,fit,time){
  return {position:fit?[fit[0],position[1],fit[2]]:[...position],motionPosition:position,
    triangulated:Boolean(fit),rayTime:time,departure:null};
}

function measuredStop(history,parking,time,velocity){
  const required=parking?4:6,span=parking?.62:.83;
  if(history.length<required||time-history[0].time<span||velocity>(parking?1.12:.90))return null;
  const recent=history.filter(sample=>time-sample.time<=(parking?2.25:1.46));
  if(recent.length<required||time-recent[0].time<span)return null;
  const n=Math.max(2,Math.floor(recent.length/3));
  const early=fitStationaryCentre(recent.slice(0,n)),late=fitStationaryCentre(recent.slice(-n));
  if(separation(early,late)>(parking?.56:.42))return null;
  const position=fitStationaryCentre(recent);
  const agrees=recent.filter(row=>separation(row.position,position)<.78).length;
  if(agrees<recent.length*.75)return null;
  const fit=triangulateStoppedVehicle(recent,position);
  if(parking&&agrees<5&&!fit&&recent.some(row=>separation(row.position,position)>.44))return null;
  return stationaryAnchor(position,fit,time);
}

// Detector depth can drift as the aircraft passes a car. Check an independent
// multi-view ray fix before treating that drift as motion of the body.
function opticalParkingStop(history,time,track,obs,frame,velocity,tracks){
  if(track.label!==2||velocity>1.82)return null;
  const recent=history.filter(row=>time-row.time<1.72);
  if(recent.length<5||time-recent[0].time<.64||recent.filter(row=>row.parking).length<2)return null;
  const centre=fitStationaryCentre(recent);
  const inliers=recent.filter(({position,r})=>{
    const dx=position[0]-centre[0],dz=position[2]-centre[2];
    const [xx,xz,zz]=r;
    return (zz*dx*dx-2*xz*dx*dz+xx*dz*dz)<=5.7*(xx*zz-xz*xz);
  });
  if(inliers.length<Math.ceil(recent.length*.67))return null;
  const seconds=inliers.at(-1).time-inliers[0].time;
  if(seconds<.64*.85)return null;
  const n=Math.max(2,Math.floor(inliers.length/3));
  const early=fitStationaryCentre(inliers.slice(0,n)),late=fitStationaryCentre(inliers.slice(-n));
  if(separation(early,late)>.65+.18*seconds)return null;
  const position=fitStationaryCentre(inliers);
  const fit=triangulateStoppedVehicle(inliers,position);
  if(!fit||separation(fit,track.forecast.world)>.72)return null;
  const anchor=stationaryAnchor(position,fit,time);
  const photo=imageAgreement(obs.crops,frame.local(anchor.position));
  if(!photo.inside||photo.closest>1.05)return null;
  let aligned=0,rayCount=0;
  for(const {ray} of inliers){
    if(!ray)continue;
    const delta=anchor.position.map((value,i)=>value-ray.origin[i]);
    const along=delta.reduce((sum,value,i)=>sum+value*ray.direction[i],0);
    if(along<=0)continue;
    rayCount++;
    const residual=Math.hypot(...delta.map((value,i)=>value-along*ray.direction[i]));
    aligned+=Number(residual<=.26+.010*along);
  }
  if(rayCount<5||aligned<Math.ceil(rayCount*.67))return null;
  // Keep an existing parked ID when the new fix would put both bodies in the
  // same space. A different car must establish its own centre photographically.
  if(tracks?.some(other=>other!==track&&other.label===2&&other.confirmed&&other.stationary&&
      separation(other.stationary.position,anchor.position)<1.65))return null;
  return {...anchor,opticallyConfirmed:true};
}

function vehicleImageScale(track,obs,position,frame,label=2){
  const axis=obs.bearing.axis??track.axis;
  if(!Number.isFinite(axis))return label===2&&obs.crops.some(crop=>!crop.clipped&&crop.q>.46);
  const {width,height,length}=vehicleShapes.get(label);
  const forward=[Math.sin(axis),-Math.cos(axis)],normal=[Math.cos(axis),Math.sin(axis)];
  const corners=[];
  for(const along of [-.5,.5])for(const across of [-.5,.5])for(const vertical of [-.5,.5]){
    const x=position[0]+along*length*forward[0]+across*width*normal[0];
    const z=position[2]+along*length*forward[1]+across*width*normal[1];
    corners.push(frame.local([x,position[1]+vertical*height,z]));
  }
  return obs.crops.some(crop=>{
    if(crop.clipped||crop.weak)return false;
    const projected=corners.map(point=>projectWidePoint(crop.camera,point));
    if(projected.some(point=>!point))return false;
    const xs=projected.map(p=>p[0]),ys=projected.map(p=>p[1]),[left,top,right,bottom]=crop.box;
    const expectedWidth=640*(Math.max(...xs)-Math.min(...xs));
    const expectedHeight=640*(Math.max(...ys)-Math.min(...ys));
    const width=right-left,height=bottom-top;
    return width>=.47*expectedWidth&&width<=1.39*expectedWidth&&
      height>=.48*expectedHeight&&height<=1.46*expectedHeight;
  });
}

// Intersect the calibrated centre rays with the car's estimated centroid
// height. This supplies a stop check independent of the detector's range.
function groundRayStop(history,time,track,obs,frame,tracks){
  if(track.label!==2)return null;
  const sparse=track.parkingOnly&&!track.confirmed&&history.some(sample=>sample.opticalParking);
  const recent=history.filter(sample=>time-sample.time<(sparse?3.5:2.08));
  const minimum=sparse?3:5,span=sparse?.72:.58;
  if(recent.length<minimum)return null;
  if(recent.filter(sample=>sample.parking).length<2){
    const travel=track.silhouetteTravel;
    if(obs.street||!travel||travel.time!==time||travel.span<.65||travel.distance>.32)return null;
  }
  const height=obs.measured[1],usable=[];
  for(const sample of recent){
    const {ray}=sample;
    // A lens looking almost along the road cannot measure the ground
    // intersection reliably. Keep the steeper views in the same window.
    if(!ray||ray.direction[1]>-.10)continue;
    const distance=(height-ray.origin[1])/ray.direction[1];
    if(distance<.5||distance>46)continue;
    const point=[ray.origin[0]+ray.direction[0]*distance,height,ray.origin[2]+ray.direction[2]*distance];
    usable.push({sample,point});
  }
  if(usable.length<minimum||usable.length<recent.length*.68||
     usable.at(-1).sample.time-usable[0].sample.time<span)return null;
  const points=usable.map(value=>value.point);
  const median=samples=>{
    const axis=i=>samples.map(p=>p[i]).sort((a,b)=>a-b)[Math.floor(samples.length/2)];
    return [axis(0),height,axis(2)];
  };
  const centre=median(points),count=Math.max(2,Math.floor(points.length/3));
  const drift=separation(median(points.slice(0,count)),median(points.slice(-count)));
  if(drift>.45||drift>.34&&Math.hypot(...track.forecast.velocity)>1.45)return null;
  if(sparse){
    const {ray:first}=usable[0].sample,{ray:last}=usable.at(-1).sample;
    if(separation(first.origin,last.origin)<1.25||points.some(p=>separation(p,centre)>.59)||
       usable.filter(({sample})=>sample.ray.weight>=.46).length<2)return null;
  }
  if(points.filter(p=>separation(p,centre)<=.72).length<Math.ceil(.74*points.length)||
     separation(centre,track.forecast.world)>1.75)return null;
  const photo=imageAgreement(obs.crops,frame.local(centre));
  if(!photo.inside||photo.closest>.78||
     !(sparse&&obs.crops.some(c=>c.opticalParking&&c.q>=.40)||vehicleImageScale(track,obs,centre,frame)))return null;
  if(tracks?.some(other=>other!==track&&other.label===2&&other.confirmed&&other.stationary&&
      separation(other.stationary.position,centre)<1.65))return null;
  return {...stationaryAnchor([...obs.measured],centre,time),opticallyConfirmed:true};
}

function silhouetteGroundCentre(crop,frame,height){
  const {box,camera,cam}=crop,[l,t,r,b]=box;
  const x=((l+r)/640-1)*camera.tangent,y=(1-(t+b)/640)*camera.tangent;
  const direction=frame.direction(camera.axis.map((axis,i)=>axis+x*camera.right[i]+y*camera.up[i]));
  const origin=frame.world(camera.origin),length=Math.hypot(...direction);
  if(direction[1]>-.09*length)return null;
  const fraction=(height-origin[1])/direction[1];
  const steep=crop.overhead>=.90&&direction[1]<-.42*length;
  if(fraction<=0||!steep&&fraction*length>46)return null;
  return {cam,point:origin.map((value,i)=>value+fraction*direction[i])};
}

// The image rectangle and the predicted 3D centre can disagree. Sustained
// translation of the rectangle in the same lens independently vetoes a stop.
function parkingBoxMoves(samples){
  const vx=[],vz=[];
  for(let i=0;i<samples.length;i++){
    for(let j=i+1;j<samples.length;j++){
      const a=samples[i],b=samples[j],dt=b.time-a.time;
      if(dt<.34||!a.boxGround||a.boxGround.cam!==b.boxGround?.cam)continue;
      vx.push((b.boxGround.point[0]-a.boxGround.point[0])/dt);
      vz.push((b.boxGround.point[2]-a.boxGround.point[2])/dt);
    }
  }
  if(vx.length<4)return false;
  const median=values=>values.sort((a,b)=>a-b)[values.length>>1];
  return Math.hypot(median(vx),median(vz))>1.53;
}

function silhouetteTravel(samples,time){
  const last=samples.at(-1)?.boxGround;
  if(!last)return null;
  const photos=samples.filter(s=>time-s.time<=1.20&&s.boxGround?.cam===last.cam);
  if(photos.length<4)return null;
  const a=photos[0],b=photos[1],c=photos.at(-2),d=photos.at(-1);
  const span=(c.time+d.time-a.time-b.time)*.5;
  if(span<.23)return null;
  const delta=(key,i)=>key(c)[i]+key(d)[i]-key(a)[i]-key(b)[i];
  const image=s=>s.boxGround.point,range=s=>s.position;
  const dx=delta(image,0)*.5,dz=delta(image,2)*.5;
  const distance=Math.hypot(dx,dz);
  const along=(delta(range,0)*dx+delta(range,2)*dz)*.5/Math.max(.001,distance);
  return {time,span,distance,along};
}

// Compare the ground projections of the visible silhouette in one lens.
// A new range or a different lens can shift every point at once without
// the car travelling from its parking position.
function parkingDepartureInImage(samples,since,dx,dz){
  const last=samples.at(-1)?.boxGround;
  if(!last)return null;
  const photos=samples.filter(s=>s.time>=since-.12&&s.boxGround?.cam===last.cam);
  if(photos.length<3||photos.at(-1).time-photos[0].time<.24)return false;
  const start=photos[0].boxGround.point,end=last.point;
  const distance=Math.hypot(dx,dz);
  return ((end[0]-start[0])*dx+(end[2]-start[2])*dz)/distance>.46;
}

// Fit a stationary position to repeated ground sightings. A shallow ray
// admits more error along the view than across it.
function recoverParkedCentre(track,obs,frame,time,tracks){
  if(track.label!==2||!track.parkingOnly||track.confirmed||!obs.parking)return null;
  const latest=track.stopSamples.filter(row=>row.parking&&row.ray&&time-row.time<2.4);
  if(latest.length<5||time-latest[0].time<.73||parkingBoxMoves(latest))return null;
  const y=obs.measured[1],points=[];
  for(const {ray,time} of latest){
    if(ray.direction[1]>-.085)continue;
    const travel=(y-ray.origin[1])/ray.direction[1];
    if(travel<.5||travel>45)continue;
    points.push({point:ray.origin.map((x,i)=>x+travel*ray.direction[i]),time,ray,travel});
  }
  if(points.length<5||points.at(-1).time-points[0].time<.68)return null;
  const median=(samples,axis)=>samples.map(s=>s.point[axis]).sort((a,b)=>a-b)[samples.length>>1];
  const centre=[median(points,0),y,median(points,2)];
  const inliers=points.filter(({point,ray,travel})=>{
    const dx=point[0]-centre[0],dz=point[2]-centre[2];
    const [vx,,vz]=ray.direction,planar=Math.hypot(vx,vz);
    const cross=planar>.10?(dx*vz-dz*vx)/planar:dx;
    const along=planar>.10?(dx*vx+dz*vz)/planar:dz;
    return Math.abs(cross)<.20+.013*travel&&Math.abs(along)<.38+.041*travel;
  });
  if(inliers.length<Math.max(5,Math.ceil(points.length*.65)))return null;
  const first=inliers[0],last=inliers.at(-1);
  if(last.time-first.time<.65||separation(last.ray.origin,first.ray.origin)<1.25)return null;
  const third=Math.max(2,Math.floor(inliers.length/3));
  const early=inliers.slice(0,third),late=inliers.slice(-third);
  if(Math.hypot(median(late,0)-median(early,0),median(late,2)-median(early,2))>.56)return null;
  const medianPoint=[median(inliers,0),y,median(inliers,2)];
  const fitted=triangulateStoppedVehicle(inliers,medianPoint);
  const stable=fitted&&separation(fitted,medianPoint)<1.05?[fitted[0],y,fitted[2]]:medianPoint;
  if(separation(stable,track.forecast.world)>1.95)return null;
  const photo=imageAgreement(obs.crops,frame.local(stable));
  if(!photo.inside||photo.closest>.65||!vehicleImageScale(track,obs,stable,frame))return null;
  if(tracks.some(other=>other!==track&&other.label===2&&other.confirmed&&other.stationary&&
      separation(other.stationary.position,stable)<1.65))return null;
  return {...stationaryAnchor(obs.measured,stable,time),opticallyConfirmed:true};
}

// Range estimates can agree on the wrong centre. Give a repeatable lower-edge
// fit priority only when the aircraft has moved enough to provide a new view.
function stopFromParkedEdges(history,track,obs,frame,time,tracks){
  if(track.label!==2||!track.parkingOnly||!obs.parking)return null;
  const photos=history.filter(row=>row.edge&&row.ray&&time-row.time<1.54);
  const span=.57;
  if(photos.length<4||time-photos[0].time<span||photos.filter(row=>row.parking).length<3)return null;
  const height=obs.measured[1];
  const median=values=>values.sort((a,b)=>a-b)[values.length>>1];
  const position=rows=>[median(rows.map(row=>row.edge[0])),height,median(rows.map(row=>row.edge[2]))];
  const centre=position(photos);
  const agree=photos.filter(({edge,ray})=>{
    const [vx,,vz]=ray.direction,length=Math.max(.10,Math.hypot(vx,vz));
    const dx=edge[0]-centre[0],dz=edge[2]-centre[2];
    return Math.abs(dx*vz-dz*vx)<1.05*length&&Math.abs(dx*vx+dz*vz)<1.83*length;
  });
  if(agree.length<Math.max(3,Math.ceil(photos.length*.63)))return null;
  const first=agree[0],last=agree.at(-1);
  if(last.time-first.time<span*.90||separation(first.ray.origin,last.ray.origin)<1.1)return null;
  const speeds=[];
  for(let i=0;i<agree.length;i++)for(let j=i+1;j<agree.length;j++){
    const earlier=agree[i],later=agree[j],dt=later.time-earlier.time;
    if(dt<.31)continue;
    speeds.push([(later.edge[0]-earlier.edge[0])/dt,(later.edge[2]-earlier.edge[2])/dt]);
  }
  if(!speeds.length)return null;
  const dx=median(speeds.map(speed=>speed[0])),dz=median(speeds.map(speed=>speed[1]));
  const [vx,,vz]=last.ray.direction,length=Math.max(.10,Math.hypot(vx,vz));
  if(Math.abs(dx*vz-dz*vx)>.68*length||Math.abs(dx*vx+dz*vz)>1.24*length)return null;
  const stable=position(agree);
  if(separation(stable,obs.measured)>5.4||separation(stable,track.forecast.world)>5.4||
     median(agree.map(row=>separation(row.edge,row.position)))<1.67)return null;
  const image=imageAgreement(obs.crops,frame.local(stable));
  if(!image.inside||image.closest>1.14)return null;
  if(tracks?.some(other=>other!==track&&other.label===2&&other.stationary&&
     separation(other.stationary.position,stable)<1.65))return null;
  return {...stationaryAnchor([...obs.measured],stable,time),opticallyConfirmed:true,settledEdge:true};
}

function observeStationaryVehicle(track,obs,match,time,frame,tracks){
  if(!obs.strong||obs.obj.label!==track.label)return;
  const crop=obs.crops.find(c=>!c.clipped&&!c.weak&&c.ray&&(obs.clear||
    track.label===2&&c.q>=.33&&Math.min(c.box[2]-c.box[0],c.box[3]-c.box[1])>=12));
  if(!obs.clear&&!crop)return;
  const history=track.stopSamples??=[];
  const previous=history.at(-1);
  const parking=track.parkingOnly&&!track.confirmed;
  const parkingEvidence=obs.crops.some(c=>c.parking);
  // Two parking observations of the same centre can straddle a short lens
  // miss. Retain the samples so the position, parallax and motion tests can
  // use both sides of the gap.
  const sameParkingBody=track.label===2&&parkingEvidence&&previous?.parking&&
    separation(previous.position,obs.measured)<.88;
  const maximumGap=parking?parkingGap(track):sameParkingBody?.78:.40;
  if(previous&&time-previous.time>maximumGap)history.length=0;
  if(history.length&&time-previous.time<.075)return;
  const ray=crop?{origin:frame.world(crop.origin),direction:frame.direction(crop.ray),weight:crop.q}:null;
  const boxGround=crop&&track.label===2?silhouetteGroundCentre(crop,frame,obs.measured[1]):null;
  const edgeDelta=crop&&track.label===2&&!track.stationary&&parkingEvidence?
    fitParkedLowerEdge(crop,frame.local(obs.measured),Math.PI+frame.heading-(obs.bearing.axis??track.axis)):null;
  const edge=edgeDelta?frame.direction(edgeDelta).map((value,i)=>obs.measured[i]+value):null;
  history.push({time,position:obs.measured,r:obs.measurement.r,ray,boxGround,edge,parking:parkingEvidence,
    opticalParking:Boolean(crop?.opticalParking)});
  const window=parking&&history.some(row=>row.opticalParking)?3.5:parking?2.6:1.8;
  while(history.length>1&&time-history[0].time>window)history.shift();
  if(track.label===2&&(parkingEvidence||!obs.street)){
    track.silhouetteTravel=silhouetteTravel(history,time);
    const travel=track.silhouetteTravel;
    if(travel&&travel.distance>Math.max(.43,.7*travel.span)&&travel.along>.27){
      track.imageTravelAt=time;
    }
  }

  const anchor=track.stationary;
  if(anchor){
    const [dx,,dz]=obs.measured.map((value,i)=>value-anchor.motionPosition[i]);
    const distance=Math.hypot(dx,dz);
    // Check displacement in world coordinates. A range error along a single
    // camera ray must supply more evidence than motion across that ray.
    const x=dx/Math.max(.001,distance),z=dz/Math.max(.001,distance);
    const [xx,xz,zz]=obs.measurement.r;
    const radius=Math.max(.62,.75*Math.sqrt(x*x*xx+2*x*z*xz+z*z*zz));
    if(distance>radius){
      const prior=anchor.departure;
      const projected=imageAgreement(obs.crops,frame.local(anchor.position));
      // A moderate depth-only drift cannot override a body that still lines
      // up with its verified multi-view centre in the current photograph.
      if(anchor.opticallyConfirmed&&projected.inside&&projected.closest<.63&&
         distance<Math.max(1.70,1.8*radius)){
        anchor.departure=null;
        return;
      }
      // Keep the stop when the same parking photo still covers the anchor
      // and the new centre differs primarily in camera depth. Real departure
      // can also change the ground projection of successive image boxes.
      if(track.label===2&&track.parkingOnly&&obs.parking&&crop&&projected.inside&&projected.closest<.67){
        const [rx,,rz]=frame.direction(crop.ray);
        const cross=Math.abs(dx*rz-dz*rx)/Math.max(.1,Math.hypot(rx,rz));
        if(cross<.70+.018*obs.range&&distance<2.85*radius&&!parkingBoxMoves(history)){
          anchor.departure=null;
          return;
        }
      }
      const away=Number(!projected.inside&&projected.closest>.84);
      anchor.departure=prior&&time-prior.last<.36&&x*prior.x+z*prior.z>.82?
        {...prior,last:time,count:prior.count+1,away:away?prior.away+1:0}:
        {x,z,first:time,last:time,count:1,initialDistance:distance,away};
      const run=anchor.departure;
      // A several-view depth bias can persist after a lens handoff. A vehicle
      // leaving its old spot moves progressively farther or leaves its projection.
      const departed=distance-run.initialDistance>=.36||run.away>=3;
      const movingImage=departed&&track.label===2?parkingDepartureInImage(history,run.first,dx,dz):null;
      // In a shallow parking view the ground intersection can disappear
      // altogether. Require a translating silhouette or repeated photographs
      // that exclude the old spot before converting a depth change to motion.
      const parkingView=track.label===2&&(track.parkingOnly||obs.parking);
      const imageSupportsDeparture=!parkingView||run.away>=3||
        movingImage===true&&time-(track.imageTravelAt??-Infinity)<.40;
      if(departed&&movingImage!==false&&imageSupportsDeparture&&run.count>=3&&
         time-run.first>=.20&&distance>Math.max(.95,1.3*radius)){
        track.stationary=null;track.lane=null;
        track.travelSamples=[];track.travelFit=null;
        history.splice(0,Math.max(0,history.findIndex(point=>point.time>=run.first)));
      }
    }else{
      anchor.departure=null;
      if(!match.broad){
        const gain=Math.min(.05,-Math.expm1(-(time-(previous?.time??time))/3));
        anchor.motionPosition[0]+=gain*dx;anchor.motionPosition[2]+=gain*dz;
        // The centre rays used by this fit can share the initial range error.
        if(!anchor.settledEdge&&time-anchor.rayTime>=.3){
          anchor.rayTime=time;
          const fit=triangulateStoppedVehicle(history,anchor.motionPosition);
          if(fit){
            anchor.triangulated=true;
            const gain=Math.min(.25,.22/Math.max(.01,separation(fit,anchor.position)));
            anchor.position[0]+=gain*(fit[0]-anchor.position[0]);
            anchor.position[2]+=gain*(fit[2]-anchor.position[2]);
          }
        }
        if(!anchor.triangulated){
          anchor.position[0]+=gain*dx;anchor.position[2]+=gain*dz;
        }
      }
    }
    return;
  }
  track.stationary=stopFromParkedEdges(history,track,obs,frame,time,tracks);
  if(!track.stationary&&!match.broad){
    const velocity=Math.hypot(...track.forecast.velocity);
    track.stationary=measuredStop(history,parking,time,velocity)??
      opticalParkingStop(history,time,track,obs,frame,velocity,tracks)??groundRayStop(history,time,track,obs,frame,tracks);
  }
  track.stationary??=recoverParkedCentre(track,obs,frame,time,tracks);
  if(!track.stationary)return;
  track.travelFit=null;track.travelSamples=[];
  track.strip=null;track.stripSamples=[];
}

function stopFilterAtAnchor(track){
  const {position}=track.stationary;
  if(track.label===12)track.seenStopped=true;
  const [x,,z]=position;
  const state=[x,z,0,0];
  // Keep position uncertainty available to the association gate. The display
  // velocity is zero while repeated photos support the same stationary body.
  track.filter={...track.filter,state,velocityKnown:true,turn:0,accel:0,innovationBias:[0,0],wheelSamples:[]};
}

function observationBody(obs){
  return {label:obs.obj.label,axis:obs.bearing.axis,forecast:{world:obs.position}};
}

function maturity(track,obs,time){
  if(track.parkingOnly)return Boolean(track.stationary);
  const span=time-track.first;
  const multi=obs.crops.filter(crop=>!crop.weak).length>=2;
  if(track.label===12&&track.lane?.support>=2&&track.clear>=2&&span>=.075&&obs.clear&&
     obs.street?.divided&&Math.abs(obs.street.across-track.lane.offset)<.57&&
     Number.isFinite(obs.bearing.axis)&&Math.abs(angleDifference(obs.bearing.axis,obs.street.bearing,Math.PI))<.25)return true;
  const need=track.label===3?2:track.clear>=2?3:5;
  return (track.strong>=need&&span>=(need>=5?.20:.085))||(multi&&track.strong>=2&&span>=.055);
}

function observeVehicleOutline(track,obs,frame,time){
  const car=track.label===2;
  if((!car&&track.label!==12)||track.label!==obs.obj.label||!obs.strong||!obs.clear||track.stationary||obs.parking)return;
  if(car&&(!track.filter.velocityKnown||Math.hypot(...track.forecast.velocity)<.85))return;
  const samples=track.outlineSamples??=[];
  while(samples.length&&time-samples[0].time>.85)samples.shift();
  if(samples.length&&time-samples.at(-1).time<.060)return;
  const crop=obs.obj.detectorCrop;
  const centre=frame.local(obs.measured);
  let fitted;
  if(car){
    if(!vehicleImageScale(track,obs,obs.measured,frame))return;
    const correction=fitParkedLowerEdge(crop,centre,Number.isFinite(track.axis)?Math.PI+frame.heading-track.axis:null);
    if(correction)fitted=centre.map((v,i)=>v+correction[i]);
  }else fitted=fitWideBusCentre(crop,centre);
  if(!fitted)return;
  const [x,,z]=frame.world(fitted);
  samples.push({time,x,z,dx:x-obs.measured[0],dz:z-obs.measured[2]});
  if(samples.length<3||time-samples[0].time<.18)return;
  const median=values=>values.sort((a,b)=>a-b)[values.length>>1];
  if(!car){
    const dx=median(samples.map(s=>s.dx)),dz=median(samples.map(s=>s.dz));
    if(samples.filter(s=>Math.hypot(s.dx-dx,s.dz-dz)<.90).length>=Math.ceil(samples.length*.6)){
      const prior=track.outlineBias,gain=prior?-Math.expm1(-(time-prior.time)/.40):.44;
      track.outlineBias={time,x:(prior?.x??0)*(1-gain)+gain*dx,z:(prior?.z??0)*(1-gain)+gain*dz};
    }
  }
  // Different exposures see the moving body from different stations. Compare
  // their fitted centres at one time before correcting its displayed pose.
  const [vx,,vz]=track.body?.velocity??track.forecast.velocity;
  const projected=samples.map(s=>[s.x+(time-s.time)*vx,s.z+(time-s.time)*vz]);
  let targetX=median(projected.map(p=>p[0])),targetZ=median(projected.map(p=>p[1]));
  if(projected.filter(p=>Math.hypot(p[0]-targetX,p[1]-targetZ)<(car?.68:.95)).length<Math.ceil(samples.length*.65))return;
  if(crop.contactCentre){
    const contact=frame.world(crop.contactCentre);
    if(Math.hypot(contact[0]-targetX,contact[2]-targetZ)<1){
      targetX+=.15*(contact[0]-targetX);targetZ+=.15*(contact[2]-targetZ);
    }
  }
  track.outlineCentre={time,x:targetX,z:targetZ};
}

function displayVehicleOutline(track,row,time){
  const fit=track.outlineCentre,body=row.bodyWorld;
  if(!body||track.stationary||track.observation.parking)return row;
  const car=row.label===2;
  let x=body[0],z=body[2];
  const bias=track.outlineBias;
  if(!car&&bias&&time-bias.time<2.2){
    let dx=bias.x,dz=bias.z;
    if(track.guided&&Number.isFinite(track.guideBearing)){
      const nx=Math.cos(track.guideBearing),nz=Math.sin(track.guideBearing),cross=.80*(dx*nx+dz*nz);
      dx-=cross*nx;dz-=cross*nz;
    }
    const freshness=clamp((2.2-time+bias.time)/1.5,0,1);
    x+=freshness*dx;z+=freshness*dz;
  }
  let offset=track.outlineOffset;
  if(fit?.time===time&&offset?.time!==time){
    let dx=fit.x-x,dz=fit.z-z;
    const bearing=track.guided?track.guideBearing:!car?track.groundPath?.bearing??track.axis:null;
    if(Number.isFinite(bearing)){
      const nx=Math.cos(bearing),nz=Math.sin(bearing);
      const cross=(car?.85:1)*(dx*nx+dz*nz);
      dx-=cross*nx;dz-=cross*nz;
    }else if(!car){dx=0;dz=0;}
    const weight=Math.min(.80,(car?1.9:3.0)/Math.max(.01,Math.hypot(dx,dz)));
    const gain=offset?-Math.expm1(-(time-offset.time)/.19):.52;
    offset=track.outlineOffset={time,x:(offset?.x??0)*(1-gain)+gain*weight*dx,
      z:(offset?.z??0)*(1-gain)+gain*weight*dz};
  }
  if(offset){
    const hold=car?.18:.45,fade=car?.75:1.45;
    const freshness=clamp(1-(time-offset.time-hold)/fade,0,1);
    x+=freshness*offset.x;z+=freshness*offset.z;
  }
  return x===body[0]&&z===body[2]?row:{...row,bodyWorld:[x,body[1],z]};
}

// Learn the signed offset of this body from its own camera centres. A road
// or footway supplies only a tangent while the silhouette is obscured.
function observeGroundPath(track,obs,streets,time){
  const walking=track.label===1||track.label===15;
  if((!walking&&!vehicle(track.label))||track.label!==obs.obj.label||!obs.strong||!obs.clear)return;
  const [x,,z]=obs.measured;
  const way=walking?walkingTangent(streets,x,z):obs.street;
  const samples=track.pathSamples??=[];
  if(!way||way.ambiguous||way.over>.15||obs.parking||track.stationary){samples.length=0;track.groundPath=null;return;}
  const last=samples.at(-1);
  if(last&&(time-last.time>.45||way.road!==last.road||Math.abs(angleDifference(last.bearing,way.bearing))>.30))samples.length=0;
  if(last&&samples.length&&time-last.time<.045)return;
  track.groundPath=null;
  samples.push({time,x,z,offset:way.across,road:way.road,bearing:way.bearing});
  while(time-samples[0].time>1.45)samples.shift();
  const first=samples[0],span=time-first.time;
  if(samples.length<5||span<.55)return;
  const along=((x-first.x)*Math.sin(way.bearing)-(z-first.z)*Math.cos(way.bearing))/span;
  const sideways=(way.across-first.offset)/span;
  if(Math.abs(along)<(walking?.38:.95)||Math.abs(sideways)>Math.min(walking?.50:.75,.38*Math.abs(along)))return;
  const offsets=samples.map(sample=>sample.offset).sort((a,b)=>a-b);
  const offset=offsets[offsets.length>>1];
  const spread=offsets[Math.floor(.8*offsets.length)]-offsets[Math.floor(.2*offsets.length)];
  if(Math.abs(offset-way.across)>(walking?.48:.72)||spread>(walking?.60:.85))return;
  track.groundPath={time,road:way.road,bearing:way.bearing,offset,along,span,spread,walking};
}

function groundPathPosition(track,row,time,frame,streets){
  const path=track.groundPath;
  if(!path||track.pedestrian?.anchor||(!row.coasting&&(path.walking||!track.guided))||time-path.time>1.65||track.lastStrong-path.time>.35||
     track.stationary||track.lane?.steeringConfirmed)return row;
  const p=row.bodyWorld??row.world,[vx,,vz]=row.velocity;
  const way=path.walking?walkingTangent(streets,p[0],p[2]):streetTangent(streets,p[0],p[2],false,true);
  if(!way||way.ambiguous||way.road!==path.road||way.over>.15||Math.abs(angleDifference(path.bearing,way.bearing))>.36)return row;
  const [nx,nz]=way.normal,side=vx*nx+vz*nz,along=vz*nx-vx*nz;
  const difference=path.offset-way.across;
  if(along*path.along<=0||Math.abs(side)>.80*Math.abs(along)+.22||Math.abs(difference)>(path.walking?1.6:2.3))return row;
  let gain=-.90*Math.expm1(-row.age/.26);
  if(!row.coasting){
    // A tightly observed strip nearer the divider can differ from the nominal
    // midpoint even on a marked two-way street. Both centres stay on its side.
    if(!way.divided||path.offset*way.across<=0||Math.abs(path.offset)>=way.half*.5||path.span<.70)return row;
    gain=clamp((way.half*.5-Math.abs(path.offset)-.35)/.42,0,1)*
      clamp((.38-path.spread)/.28,0,1)*clamp((path.span-.65)/.40,0,1);
  }
  const point=[p[0]+gain*difference*nx,p[1],p[2]+gain*difference*nz];
  const velocity=[vx-gain*side*nx,row.velocity[1],vz-gain*side*nz];
  return row.bodyWorld?{...row,bodyWorld:point,velocity}:{...row,world:point,p:frame.local(point),velocity};
}

function observeOffRoadExtent(track,obs,frame,time){
  if(!vehicle(track.label)||obs.obj.label!==track.label||obs.street||!obs.clear||!obs.strong||obs.parking||
     obs.range<16||!Number.isFinite(obs.bearing.axis??track.axis)||!vehicleImageScale(track,obs,obs.measured,frame,track.label))return;
  const prior=track.extentSight;
  if(!prior||time-prior.last>.55||separation(prior.point,obs.measured)>1.5+12*(time-prior.last)){
    track.extentSight={first:time,last:time,eye:frame.eye,point:obs.measured};return;
  }
  prior.last=time;prior.point=obs.measured;
  if(time-prior.first>=.20&&(separation(frame.eye,prior.eye)>.16||obs.crops.length>1||time-prior.first>.5))track.extentVerified=time;
}

function groundPositionAlpha(track,row,time,frame,streets){
  if(!row.bodyWorld||!streets.length||track.stationary||track.observation.parking)return row;
  const [x,,z]=row.bodyWorld,range=separation(frame.eye,row.bodyWorld);
  // A large nearby vehicle can fill the edge of one lens for seconds without
  // revealing its centre. Its distance alone cannot establish a footprint.
  const crops=track.observation.crops;
  const edgeOnly=!track.clear&&crops.length===1&&crops[0].clipped;
  const distanceWeight=edgeOnly?1:clamp((range-17)/9,0,1);
  if(!distanceWeight||streetTangent(streets,x,z,true))return row;
  const unresolved=clamp((time-(track.extentVerified??-Infinity)-.35)/.65,0,1);
  const confidence=1-distanceWeight*unresolved*(.54+.39*clamp(row.age/.72,0,1));
  if(confidence>=row.displayAlpha)return row;
  track.fadeAlpha=confidence;
  return {...row,displayAlpha:confidence};
}

// Outline fitting and road contact refine the same wheel-driven body. Their
// offsets change when a lens clips the silhouette or the track starts coasting.
// Maintain a single continuous offset so switching cues cannot rewind the body.
function registerVehicleCentre(track,row,located,time){
  if(!vehicle(row.label)||!row.bodyWorld||!located.bodyWorld)return located;
  if(track.stationary){
    track.contactRegistration=null;
    return located;
  }
  const base=row.bodyWorld,target=located.bodyWorld;
  const previous=track.contactRegistration;
  let dx=target[0]-base[0],dz=target[2]-base[2];
  const dt=time-(previous?.time??time);
  if(previous&&dt>=0&&dt<1.55){
    const [vx,,vz]=row.velocity,speed=Math.hypot(vx,vz);
    const bearing=speed>.55?Math.atan2(vx,-vz):track.axis;
    if(Number.isFinite(bearing)){
      const fx=Math.sin(bearing),fz=-Math.cos(bearing),nx=-fz,nz=fx;
      const gain=-Math.expm1(-dt/.16);
      const x=(dx-previous.dx)*gain,z=(dz-previous.dz)*gain;
      const advance=(base[0]-previous.x)*fx+(base[2]-previous.z)*fz;
      // A lagging camera correction can reduce forward progress; it cannot
      // pull a rolling vehicle backwards at a camera or lane handoff.
      const limit=(row.label===12?3.0:2.4)*dt;
      const back=speed>.80?Math.min(limit,.75*Math.max(0,advance)):limit;
      const along=clamp(x*fx+z*fz,-back,limit);
      const lateral=(track.lane?.steeringConfirmed?2.2:.95)*dt;
      const side=clamp(x*nx+z*nz,-lateral,lateral);
      dx=previous.dx+along*fx+side*nx;
      dz=previous.dz+along*fz+side*nz;
    }
  }
  track.contactRegistration={time,x:base[0],z:base[2],dx,dz};
  return {...located,bodyWorld:[base[0]+dx,target[1],base[2]+dz]};
}

function toVisible(track,time,frame,forecast){
  const age=time-track.lastStrong,group=family(track.label);
  const behind=time-Math.max(track.covered,track.walled)<.30;
  const rangeRate=track.rangeRate??0;
  const mature=track.strong>=(track.label===12?5:7)&&track.lastStrong-track.first>.36;
  const roadHold=track.label===12&&mature&&track.lane?.mode==='keeping'&&
    track.lastStrong-track.lane.last<.5&&Math.max(track.filter.covariance[0],track.filter.covariance[5])<4?.55:0;
  const weakHold=mature?clamp((track.weakLaneSupport??-Infinity)-track.lastStrong,0,.8):0;
  const stopHold=track.stationary?(behind?1.65:.70):0;
  const ordinaryHold=(mature||group===4?holdTime.get(group):.34)+(behind?.48:rangeRate>1.3?.12:0)+roadHold+weakHold+stopHold;
  const cover=verifiedParkingCover(track);
  const hold=cover>0?Math.max(ordinaryHold,cover+.38):ordinaryHold;
  const fade=mature||group===4?fadeTime.get(group):.60;
  const phased=clamp((age-hold)/fade,0,1);
  const approach=track.appeared==null?1:.52+.48*clamp((time-track.appeared)/.18,0,1);
  const envelope=approach*(1-phased*phased*(3-2*phased));
  // A predicted obstruction may prolong a visible track, but only a new
  // photograph can brighten a track that has already started to disappear.
  const alpha=age>0&&track.fadeSeen===track.lastStrong?Math.min(envelope,track.fadeAlpha):envelope;
  track.fadeSeen=track.lastStrong;track.fadeAlpha=alpha;
  if(age>=hold+fade||alpha<.018)return null;
  const direction=track.travelEstimate;
  const guardedVelocity=direction?.pending?[Math.sin(direction.course)*direction.speed,0,-Math.cos(direction.course)*direction.speed]:null;
  const velocity=track.pedestrian?.velocity??(track.stationary?forecast.velocity:guardedVelocity??track.body?.velocity??forecast.velocity);
  const [vx,,vz]=velocity,speed=Math.hypot(...velocity);
  const needsImageTravel=track.label===2&&!track.stationary&&
    (track.observation.parking||!track.observation.street);
  const motionKnown=(track.pedestrian?.known??track.filter.velocityKnown)&&(!needsImageTravel||time-(track.imageTravelAt??-Infinity)<1.05);
  const moving=motionKnown&&(track.pedestrian?.moving||speed>(group===1?.25:.38));
  const isVehicle=vehicle(track.label);
  const opticalAxis=track.axis+(isVehicle&&moving?track.filter.turn*-.95*Math.expm1(-age/.95):0);
  const axis=Number.isFinite(track.body?.axis)?opticalAxis+angleDifference(opticalAxis,track.body.axis,Math.PI):opticalAxis;
  const facing=track.bodyFacing,nose=facing?.sign;
  const heading=isVehicle&&nose&&Number.isFinite(axis)?degrees(axis+(nose<0?Math.PI:0)):null;
  const reliableCourse=direction?.trusted&&direction.speed>.48?direction.course:null;
  const travel=moving&&Math.hypot(vx,vz)>.18?degrees(isVehicle?reliableCourse:Math.atan2(vx,-vz)):null;
  const wheelFit=track.filter.wheelFit;
  // Opposing optical and travel estimates can also indicate a mistaken nose.
  // Label reversing only after watching the same vehicle stop and head back.
  const reverseCourse=isVehicle&&travel!=null&&heading!=null&&facing?.basis==='rgb'&&!direction?.pending&&
    time-direction.since>.27&&Math.cos((travel-heading)*rad)<-.78&&
    Number.isFinite(direction.courseBeforeReverse)&&
    Math.cos(direction.courseBeforeReverse-heading*rad)>.78;
  const reverseWheels=reverseCourse&&wheelFit&&time-wheelFit.time<=.38&&wheelFit.weight>.25&&
    wheelFit.vx*Math.sin(reliableCourse)-wheelFit.vz*Math.cos(reliableCourse)>.58;
  const travelDirection=reverseWheels?'reverse':null;
  const view=isVehicle&&age===0?vehicleObservedFace(track.observation,axis,facing?.basis==='rgb'?nose:null):null;
  const forecastMotion=isVehicle&&moving?vehicleTravelForecast(direction,track.label):null;
  const obj=track.observation.obj;
  const crop=obj.detectorCrop, world=track.pedestrian?.world??forecast.world;
  const coast=age>0;
  return {
    id:track.id,label:track.label,world,p:frame.local(world),
    ...(track.tree?{mapKey:track.tree.key,siteNE:track.tree.siteNE,displayId:Number(track.tree.key.slice(5))+1}:{}),
    bodyWorld:isVehicle?(track.stationary?world:track.body?.world??world):null,age,seen:track.lastStrong,hits:track.hits,q:track.confidence,
    cameras:[...obj.cameras],instance:true,groundContact:obj.groundContact,
    positionKind:'wide_rgb',interval_m:obj.interval_m,
    imageRegion:age===0?{cam:crop.cam,box:crop.box,detector:crop.detector}:null,
    dimensions:track.label===4?{...obj.measurement.dimensions,height:track.tree?.height??track.landmark.height}:vehicleShapes.get(track.label)??obj.measurement.dimensions,
    shapeKind:isVehicle?'vehicle':'wide_rgb',
    axisDeg:isVehicle&&Number.isFinite(axis)?degrees(axis)%180:null,
    bodyHeadingDeg:heading,bodyObservedAt:heading==null?null:facing.stamp,
    bodySource:heading==null?null:facing.basis==='motion'?'rgb_road_motion':facing.basis==='rgb'?'rgb':'rgb_tentative',
    axisSource:isVehicle?'kinematics':null,
    courseDeg:travel, speed:motionKnown?speed:null,
    motion:track.label===4?'stationary':motionKnown?moving?'moving':'stationary':'unknown',
    velocity,positionSigma:forecast.sigma,
    ...(isVehicle?{...view,travelDirection,travelForecast:forecastMotion,
      wheelAcquiredAt:track.wheelAcquiredAt,laneBearingDeg:track.guided?degrees(track.guideBearing):null,
      laneIntent:time-(track.lane?.crossed??-Infinity)<1?'crossed':
      track.guided&&track.guideMode!=='acquiring'?'keeping':
      time-(track.lane?.last??-Infinity)<.65&&track.lane.mode==='maneuver'&&track.lane.steeringConfirmed?
        'maneuver':'unknown'}:{}),
    kinematic:true,displayAlpha:alpha,coasting:coast&&track.label!==4,remembered:coast&&track.label===4,
    trackConfidence:track.confidence,rangeRate,occludedByTraffic:coast&&time-track.covered<.30,
    occludedByBuilding:coast&&time-track.walled<.30,
  };
}

export class WideTrafficTracks {
  constructor(assign,nextId){
    this.assign=assign;
    this.nextId=nextId;
    this.items=[];
  }

  update(objects,pose,streets=[],hidden=null,trees=[]){
    const time=pose.time_s,frame=cameraFrame(pose);
    if(this.time!=null&&time<this.time)this.items=[];
    const duplicate=time===this.time;
    this.time=time;
    this.items=this.items.filter(track=>time-track.lastStrong<
      (track.confirmed?Math.max(maxGap.get(family(track.label)),verifiedParkingCover(track)+1.65):
        track.parkingOnly?parkingGap(track):.45));
    for(const track of this.items){
      track.forecast=coastClippedBus(track,forecastTrafficMotion(track.filter,track.label,time));
    }
    if(!duplicate){
      for(const group of new Set(objects.map(o=>family(o.label)))){
        const obs=observations(objects.filter(o=>family(o.label)===group),frame,trees,streets,hidden);
        const available=this.items.filter(t=>family(t.label)===group&&
          (group!==4||!crownBehindWall(t.forecast.world,t.tree?.height??t.landmark.height,frame.eye,hidden)));
        this.associate(obs,available,frame,streets,time);
      }
    }
    if(hidden)for(const track of this.items){
      if(track.seen!==time&&track.confirmed&&hidden(track.forecast.world))track.walled=time;
    }
    if(!duplicate){
      // Check the actual lens and depth once per foreground silhouette. A
      // confirmed actor can pass behind it without a new target detection.
      const blockers=foregroundTraffic(this.items,time,frame);
      for(const track of this.items){
        const age=time-track.lastStrong;
        if(!blockers.size||!track.confirmed||age<=0||track.label===4)continue;
        const parked=track.stationary&&track.label===2;
        const ongoingCover=parked&&age<7.1&&time-track.covered<.42&&verifiedParkingCover(track)>0;
        if((age>=(parked?3.6:1.8)&&!ongoingCover)||(!parked&&(track.clear<3||track.forecast.sigma>3.5)))continue;
        const centre=track.stationary?.position??track.forecast.world;
        if(hiddenByTraffic(blockers,frame.local(centre)))track.covered=time;
      }
    }
    for(const track of this.items){
      if(family(track.label)===1){
        track.pedestrian=pedestrianMotion(track.pedestrian,track.forecast,track.seen===time?track.observation:null,track.filter.velocityKnown);
      }
      if(track.confirmed&&vehicle(track.label)){
        const f=track.forecast;
        const isCar=track.label===2;
        const streetHere=(track.lane||track.strip)?streetTangent(streets,f.world[0],f.world[2],false,isCar):null;
        let lane=track.lane;
        let street=lane?trafficLaneTangent(lane,streetHere,f,track.axis,isCar):null;
        let path=track.stationary?f:laneGuidedForecast(lane,street,f);
        if(isCar&&(path===f||lane.mode==='acquiring')){
          const strip=carStripGuide(track,streetHere,time);
          if(strip){
            lane=strip;
            // The measured strip already supplies the offset. Do not shift
            // it again toward the nominal midpoint of a map lane.
            street={...streetHere,divided:false};
            path=laneGuidedForecast(lane,street,f);
          }
        }
        track.guided=path!==f;
        track.guideMode=lane?.mode;
        track.guideBearing=track.guided?(isCar?street.bearing:lane.bearing):null;
        const measuredSpeed=track.laneSpeed;
        const speedBearing=track.guided&&lane.mode!=='acquiring'?street.bearing:
          track.label===12&&track.lane?.mode!=='maneuver'?track.axis:null;
        if(Number.isFinite(speedBearing)&&measuredSpeed&&
           time-measuredSpeed.time<.65&&Math.abs(angleDifference(measuredSpeed.bearing,speedBearing,Math.PI))<.20){
          const [vx,vy,vz]=path.velocity;
          const fx=Math.sin(measuredSpeed.bearing),fz=-Math.cos(measuredSpeed.bearing);
          const delta=measuredSpeed.estimate-vx*fx-vz*fz;
          const weight=measuredSpeed.weight*Math.exp(-(time-measuredSpeed.time)/.65);
          path={...path,velocity:[vx+weight*delta*fx,vy,vz+weight*delta*fz]};
        }
        if(track.travelFit){
          const w=.48*Math.exp(-(time-track.travelFit.time)/.40);
          const [x,y,z]=path.world;
          let {x:fitX,z:fitZ}=track.travelFit;
          if(track.guided&&lane.mode!=='acquiring'){
            const [nx,nz]=street.normal;
            const across=fitX*nx+fitZ*nz;
            fitX-=across*nx;fitZ-=across*nz;
          }
          path={...path,world:[x+w*fitX,y,z+w*fitZ]};
        }
        const prior=track.body;
        const steering=track.lane?.mode==='maneuver'&&track.lane.steeringConfirmed;
        const recentlyObserved=time-track.lastStrong<.28;
        track.body=advanceVehicleBody(prior,path,track.label,track.guided?street.bearing:track.axis,
          track.guided||Boolean(track.stationary),steering,time-(track.returnAt??-Infinity),recentlyObserved);
        // A bus can enter view at road speed. Initialize its wheels once from
        // a measured slope. An observed stop must still accelerate normally.
        const firstWheel=track.filter.firstWheel;
        if(track.label===12&&firstWheel?.time===time&&!track.seenStopped&&time-track.first<2.4){
          track.body.velocity=[firstWheel.vx,0,firstWheel.vz];track.wheelAcquiredAt=time;
        }
        if(Number.isFinite(track.axis)){
          const axis=track.guided?track.axis+.80*angleDifference(track.axis,street.bearing,Math.PI):
            track.axis+track.filter.turn*-.95*Math.expm1(-f.dt/.95);
          const speed=Math.hypot(track.body.velocity[0],track.body.velocity[2]);
          const maxTurn=Math.max(.13,vehicleTurnLimit(track.label,speed))*(time-(prior?.time??time));
          track.body.axis=Number.isFinite(prior?.axis)?prior.axis+clamp(angleDifference(prior.axis,axis,Math.PI),-maxTurn,maxTurn):axis;
        }
        track.travelEstimate=observeVehicleTravelDirection(track.travelEstimate,{
          label:track.label,velocity:track.body.velocity,time,fresh:track.lastStrong===time,
          known:track.filter.velocityKnown,stationary:track.stationary,wheels:track.filter.wheelFit});
        if(track.label===12&&track.lastStrong===time){
          const clipped=track.observation.crops.every(crop=>crop.clipped||crop.weak);
          const [vx,,vz]=track.body.velocity;
          const lane=track.lane;
          const steady=lane?.mode==='keeping'&&lane.support>=4&&time-lane.last<.55&&
            Math.abs(angleDifference(lane.bearing,Math.atan2(vx,-vz),Math.PI))<.25;
          track.clippedBusMotion=clipped&&steady&&!track.stationary?track.body:null;
        }
      }
      if(vehicle(track.label)&&track.lastStrong===time&&track.observation.strong){
        track.bodyFacing=observeVehicleFacing(track.bodyFacing,track.observation,{
          axis:track.axis,label:track.label,time,stationary:track.stationary,travel:track.travelEstimate,
          followingRoad:track.guided&&track.guideMode==='keeping'||track.roadCourse?.offset!=null});
      }
    }
    return this.visible(time,frame,streets);
  }

  associate(observed,tracks,frame,streets,time){
    const costs=observed.map(obs=>tracks.map(track=>candidateCost(track,track.forecast,obs,frame)));
    const matched=new Set(),used=new Set(),merged=new Set();
    const established=tracks.filter(t=>t.confirmed);
    // When one visible rectangle plausibly covers two independently established
    // vehicles, keep both predictions. Only a resolved rectangle may correct either.
    for(let i=0;i<observed.length;i++){
      const obs=observed[i];
      // A crown shared by two projected stems cannot resolve either identity.
      // Preserve both positions and wait for a separately observed outline.
      if(obs.obj.label===4&&!obs.tree){
        const supported=costs[i].flatMap((m,j)=>m?.inside&&tracks[j].confirmed?[{j,score:m.score}]:[]).sort((a,b)=>a.score-b.score);
        if(supported.length>=2&&(obs.ambiguousTree||supported[1].score-supported[0].score<.16)){
          const separate=observed.some((other,k)=>i!==k&&other.strong&&independentBoxes(obs.crops,other.crops)&&
            supported.some(({j})=>costs[k][j]?.inside));
          if(!separate){merged.add(i);continue;}
        }
      }
      if(!(vehicle(obs.obj.label)||obs.obj.label===13||obs.obj.label===1))continue;
      const options=tracks.map((track,j)=>({track,j,match:costs[i][j]})).filter(({track,match})=>
        track.confirmed&&time-track.seen<=.78&&match?.inside&&match.score<.87);
      if(options.length<2)continue;
      options.sort((a,b)=>a.match.score-b.match.score);
      const [a,b]=options;
      if(b.match.score-a.match.score>.23)continue;
      const separate=observed.some((other,k)=>i!==k&&other.strong&&independentBoxes(obs.crops,other.crops)&&
        (costs[k][a.j]?.score<.86||costs[k][b.j]?.score<.86));
      if(separate)continue;
      const owner=options.length===2?busHandoffOwner(a,b,obs,frame,time):null;
      if(owner){
        // The incoming rectangle fits the already displayed bus on its
        // lane. Leave the other hypothesis available for independent boxes.
        const alternate=owner===a?b:a;
        costs[i][alternate.j]=null;
        continue;
      }
      merged.add(i);
      for(const {track} of options)track.covered=time;
    }
    const match=(indices,candidates)=>{
      if(!indices.length||!candidates.length)return;
      const matrix=indices.map(i=>candidates.map(j=>costs[i][j]?.score??2));
      const assignment=this.assign(matrix);
      assignment.forEach((column,row)=>{
        if(column<0)return;
        const i=indices[row], j=candidates[column];
        this.correct(tracks[j],observed[i],costs[i][j],streets,time,frame);
        used.add(i);matched.add(j);
      });
    };
    const eligible=(predicate)=>observed.flatMap((obs,i)=>!merged.has(i)&&!used.has(i)&&predicate(obs)?[i]:[]);
    const candidates=(confirmed)=>tracks.flatMap((track,j)=>!matched.has(j)&&track.confirmed===confirmed?[j]:[]);
    match(eligible(o=>o.strong&&!o.opticalParking),candidates(true));
    this.recoverBuses(observed,tracks,eligible(o=>o.obj.label===12&&o.strong),candidates(true),used,matched,frame,streets,time);
    match(eligible(o=>!o.strong),candidates(true));
    match(eligible(o=>o.opticalParking),candidates(true));
    match(eligible(o=>o.strong&&!o.opticalParking),candidates(false));
    match(eligible(o=>o.opticalParking),candidates(false));

    for(const i of eligible(o=>o.strong)){
      const obs=observed[i];
      const echo=established.some(track=>{
        if(track.tree&&obs.tree&&track.tree.key!==obs.tree.key)return false;
        if(time-track.lastStrong>1.65)return false;
        if(differentParkedBody(track,obs)&&separation(track.forecast.world,obs.position)>1.1)return false;
        const clash=footprintClash(trackBody(track,track.forecast),observationBody(obs));
        if(!clash)return false;
        if(time-track.seen<.18&&independentBoxes(track.observation.crops,obs.crops)){
          const near=separation(track.forecast.world,obs.position);
          return near<(vehicle(track.label)?.88:track.label===13?.52:.19);
        }
        return true;
      });
      if(echo)continue;
      const item={
        label:obs.obj.label,first:time,seen:time,lastStrong:time,hits:1,strong:1,clear:Number(obs.clear),observation:obs,
        confidence:obs.obj.q,covered:-Infinity,walled:-Infinity,confirmed:false,parkingOnly:obs.parking,
        filter:startTrafficMotion(obs.measurement,time),votes:new Map([[obs.obj.label,1]]),
      };
      if(item.label===4)observeTree(item,obs,time,frame);
      item.forecast=forecastTrafficMotion(item.filter,item.label,time);
      if(vehicle(item.label)){
        if(item.label===2)item.lastStrongCrops=obs.crops;
        updateFacing(item,obs,item.forecast,streets,time);
        item.lane=observeTrafficLane(null,obs.street,obs.bearing.axis,time,obs.strong&&obs.clear);
        if(obs.parking)observeStationaryVehicle(item,obs,{broad:false},time,frame);
      }
      this.items.push(item);
    }
  }

  recoverBuses(observed,tracks,indices,available,used,matched,frame,streets,time){
    const options=[];
    for(const i of indices)for(const j of available){
      const track=tracks[j],obs=observed[i];
      const cost=recentBusSilhouette(track,obs,frame,time)??busReturnCost(track,obs,frame,streets,time);
      if(cost)options.push({i,j,cost});
    }
    // A returning silhouette must identify one established bus, and that bus
    // must identify one silhouette. Leave a close tie for the next photograph.
    for(const option of options){
      const {i,j,cost}=option;
      if(options.some(other=>other!==option&&(other.i===i||other.j===j)&&other.cost.score<cost.score+.16))continue;
      if(cost.laneReturn&&cost.score>.80){
        const track=tracks[j],obs=observed[i],previous=track.returnCandidate;
        track.returnCandidate={time,world:obs.position};
        const elapsed=time-(previous?.time??-Infinity);
        if(elapsed>.30){used.add(i);continue;}
        // Require a second compatible sighting before assigning the old ID
        // solely from the lane and the optics. A convoy can share those cues.
        if(separation(obs.position,previous.world)>1.15+12*elapsed)continue;
      }
      this.correct(tracks[j],observed[i],cost,streets,time,frame);
      used.add(i);matched.add(j);
    }
  }

  correct(track,obs,match,streets,time,frame){
    if(track.label===2&&obs.strong)track.lastStrongCrops=obs.crops;
    if(match.parkingPresence){
      // A range-free outline can refresh visibility. Leave the confirmed
      // centre, heading and motion history to calibrated depth observations.
      track.lastStrong=time;
      track.seen=time;
      track.observation=obs;
      track.covered=track.walled=-Infinity;
      return;
    }
    if(obs.strong)track.returnCandidate=null;
    if(obs.strong&&obs.clear){
      const views=track.clearViews??=[];
      while(views.length&&(time-views[0].time>.95||views.length>=24))views.shift();
      views.push({time,crops:obs.crops});
    }
    observeVehicleOutline(track,obs,frame,time);
    const known=track.filter.velocityKnown||track.hits>=2&&time-track.first>=.20;
    let laneNormal=null;
    if(vehicle(track.label)){
      updateFacing(track,obs,track.forecast,streets,time);
      let street=obs.street;
      if(!street&&track.lane){
        const [x,,z]=track.forecast.world;
        const prior=streetTangent(streets,x,z);
        if(prior&&prior.road===track.lane.road){
          const across=prior.across+(obs.measured[0]-x)*prior.normal[0]+(obs.measured[2]-z)*prior.normal[1];
          if(Math.abs(across)<=prior.half+2)street={...prior,across};
        }
      }
      const visualAxis=obs.bearing.strength>.57?obs.bearing.axis:null;
      const intent=track.label===2?carLaneIntent(track.lane,street,obs,frame,visualAxis):null;
      track.lane=observeTrafficLane(track.lane,street,visualAxis??track.axis,time,obs.strong&&obs.clear,
        track.forecast.velocity,intent);
      if(!track.stationary&&!track.parkingOnly){
        const [x,,z]=track.forecast.world;
        const projectedStreet=street&&!street.ambiguous?streetTangent(streets,x,z):null;
        laneNormal=laneCorrectionNormal(track.lane,projectedStreet,track.forecast);
      }
    }
    let measurement=obs.measurement;
    const crop=obs.crops[0];
    if(track.label===2&&!obs.strong&&obs.crops.length===1&&crop.weak&&crop.clipped&&
       time-track.lastStrong>.28&&track.lastStrongCrops?.every(previous=>previous.cam!==crop.cam)){
      measurement={...measurement,weakRadial:true};
    }
    if(track.label===12&&track.lane&&obs.street?.road===track.lane.road){
      const disputedSide=Math.abs(obs.street.across)<.92&&obs.street.across*track.lane.offset<0;
      if(track.lane.mode==='maneuver'||disputedSide)measurement={...measurement,position:obs.measured};
      if(!obs.strong&&track.lane.mode==='keeping'&&match.inside&&match.coherent&&!match.broad&&
         track.label===obs.obj.label&&time-track.lastStrong<2){
        if(time-(track.weakLaneAt??-Infinity)<.35)track.weakLaneSupport=time;
        track.weakLaneAt=time;
      }else track.weakLaneAt=-Infinity;
    }
    if(vehicle(track.label))observeStationaryVehicle(track,obs,match,time,frame,this.items);
    if(vehicle(track.label))observeVehicleRoad(track,obs,frame,streets,time);
    observeGroundPath(track,obs,streets,time);
    observeOffRoadExtent(track,obs,frame,time);
    const returningBus=track.label===12&&track.confirmed&&obs.strong&&time-track.lastStrong>=.32;
    const uncertainFoot=family(track.label)===1&&track.confirmed&&(!obs.clear||obs.obj.q<.59)&&
      separation(track.forecast.world,obs.measured)>.25+.013*obs.range;
    track.filter=correctTrafficMotion(track.filter,track.forecast,measurement,track.label,
      obs.strong&&!uncertainFoot?'strong':'weak',track.axis,known,match.broad,match.reacquired||returningBus,laneNormal);
    if(track.stationary)stopFilterAtAnchor(track);
    if(track.label===4)observeTree(track,obs,time,frame);
    track.forecast=forecastTrafficMotion(track.filter,track.label,time);
    if(vehicle(track.label)&&!track.stationary)observeVehicleTravel(track,obs,time);
    observeCarStrip(track,obs,time);
    const range=separation(track.forecast.world,frame.eye);
    if(track.range!=null)track.rangeRate=(track.rangeRate??0)+(-Math.expm1(-(time-track.seen)/.42))*
      (clamp((range-track.range)/(time-track.seen),-22,22)-(track.rangeRate??0));
    track.range=range;
    if(obs.strong){
      if(!obs.parking)track.parkingOnly=false;
      if(track.confirmed&&vehicle(track.label)&&time-track.lastStrong>=.28)track.returnAt=time;
      for(const [label,value] of track.votes)track.votes.set(label,value*Math.exp(-(time-track.seen)/1.05));
      const label=obs.obj.label;
      const votes=(track.votes.get(label)??0)+obs.obj.q;
      track.votes.set(label,votes);
      if(label!==track.label&&votes>Math.max(2.8,1.85*(track.votes.get(track.label)??0))){
        track.label=label;
        delete track.bodyFacing;
        delete track.travelEstimate;
        delete track.clippedBusMotion;
        delete track.outlineSamples;
        delete track.outlineOffset;
        delete track.outlineCentre;
        delete track.outlineBias;
        delete track.contactRegistration;
        delete track.extentSight;
        delete track.extentVerified;
        delete track.groundPath;
        delete track.pathSamples;
        delete track.roadCourse;
        delete track.stripSamples;
        delete track.strip;
      }
      track.strong++;track.clear+=Number(obs.clear);track.lastStrong=time;
    }
    track.hits++;
    track.confidence+=.18*(obs.obj.q-track.confidence);
    track.observation=obs;track.seen=time;
    if(obs.strong||track.label!==12){track.covered=-Infinity;track.walled=-Infinity;}
    if(!track.confirmed&&maturity(track,obs,time)){
      track.id=this.nextId();track.confirmed=true;track.appeared=time;
    }
  }

  visible(time,frame,streets=[]){
    const visible=this.items.filter(track=>track.confirmed).map(track=>({
      track,row:toVisible(track,time,frame,track.forecast),...trackBody(track,track.forecast),
    })).filter(t=>t.row&&!(t.label===12&&t.row.age>.20&&
      (t.track.displayedAt==null||t.track.displaySuppressed)));
    // Clipped views can seed a second bus at a different depth. Keep the
    // established pose while fresh pixels are still compatible with it.
    const fragments=new Set(visible.filter(candidate=>candidate.label===12&&
      visible.some(other=>other!==candidate&&(busFragmentOf(candidate,other,time)||
        overlappingBusFragment(candidate,other,time)||clippedBusHandoff(candidate,other,time)))));
    // Resolve an overlap in favour of a recently displayed, well-observed
    // ID during short gaps. Independent rectangles can still draw both.
    visible.sort((a,b)=>displayCoastPriority(a,time)-displayCoastPriority(b,time)||
      Math.min(12,b.track.strong)-Math.min(12,a.track.strong)||a.row.id-b.row.id);
    const kept=[];
    for(const candidate of visible){
      const suppressed=fragments.has(candidate)||kept.some(other=>{
        if(candidate.track.tree&&other.track.tree&&candidate.track.tree.key!==other.track.tree.key)return false;
        if(duplicateCoastingVehicle(candidate,other))return true;
        const alignedBodies=vehicle(candidate.label)&&vehicle(other.label)&&Number.isFinite(candidate.axis)&&
          Number.isFinite(other.axis)&&Math.abs(angleDifference(candidate.axis,other.axis,Math.PI))<.38;
        if(alignedBodies){
          const p=candidate.row.bodyWorld,q=other.row.bodyWorld,dx=p[0]-q[0],dz=p[2]-q[2];
          const [a,b]=[vehicleShapes.get(candidate.label),vehicleShapes.get(other.label)];
          const n=Math.cos(candidate.axis),s=Math.sin(candidate.axis);
          // Two rendered bodies on top of each other can survive the optical
          // test while a large range correction is still being worked off.
          if(Math.abs(dx*n+dz*s)<.62*Math.min(a.width,b.width)&&
             Math.abs(dx*s-dz*n)<.54*Math.min(a.length,b.length))return true;
        }
        const busPassingVan=candidate.label===12&&other.label===11||candidate.label===11&&other.label===12;
        if(alignedBodies&&busPassingVan&&Math.min(candidate.track.strong,other.track.strong)>=8&&
           Math.max(candidate.row.age,other.row.age)<1.15){
          const [vx,,vz]=candidate.row.velocity,[wx,,wz]=other.row.velocity;
          const speedProduct=Math.hypot(vx,vz)*Math.hypot(wx,wz);
          // Opposing bodies can pass. A long bus's leading filter prediction
          // must not hide a separate body on the rendered road.
          if(speedProduct>1.2&&vx*wx+vz*wz<-.65*speedProduct)return false;
        }
        if(!footprintClash(candidate,other))return false;
        const [a,b]=[candidate.track,other.track];
        // Range filters can overlap while two camera-confirmed bodies are
        // still in separate lanes or crossing on foot. Use their recent
        // simultaneous silhouettes, including just before an occlusion.
        if(Math.max(candidate.row.age,other.row.age)<1&&separatelyPhotographed(a,b,time)){
          const p=candidate.row.bodyWorld??candidate.row.world,q=other.row.bodyWorld??other.row.world;
          const spacing=separation(p,q);
          if(vehicle(candidate.label)){
            if(!footprintClash({...candidate,forecast:{world:p}},{...other,forecast:{world:q}}))return false;
          }else if(spacing>(candidate.label===13?.55:.19))return false;
        }
        if(Math.abs(a.seen-b.seen)<.25&&independentBoxes(a.observation.crops,b.observation.crops)){
          const near=separation(candidate.forecast.world,other.forecast.world);
          return near<(vehicle(candidate.label)?.95:candidate.label===13?.55:.19);
        }
        return true;
      });
      // When a conflicting estimate disappears, its old coast is still
      // eligible for association. It needs recent camera support to reappear.
      if(candidate.label===12)candidate.track.displaySuppressed=suppressed;
      if(!suppressed)kept.push(candidate);
    }
    for(const {track} of kept){
      if(time-(track.displayedAt??-Infinity)>.26)track.displayedSince=time;
      track.displayedAt=time;
    }
    return kept.map(({track,row})=>{
      const contact=groundPathPosition(track,displayVehicleOutline(track,row,time),time,frame,streets);
      const located=registerVehicleCentre(track,row,contact,time);
      const world=located.bodyWorld;
      const roadMotion=world&&located.motion!=='stationary'?roadTrajectoryRow(track.roadCourse,streets,world,time):null;
      return groundPositionAlpha(track,roadMotion?{...located,roadMotion}:located,time,frame,streets);
    });
  }
}


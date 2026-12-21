import {angleDifference} from './camera_traffic_dynamics.js';

const streetKinds = new Set(['road', 'avenue', 'service']);
const walkKinds = new Set(['walk','trail','steps','plaza','crosswalk']);
const streetCells=new WeakMap();
const cellSize=32;

export function trafficTreeSites(trees,anchor){
  if(!anchor)return [];
  return trees.map(([north,east,height,base=0],i)=>({
    key:'tree-'+i,height,siteNE:[north,east],world:[east-anchor[1],base+.5*height,anchor[0]-north],
  }));
}

export function trafficBuildingFaces(buildings,anchor){
  if(!anchor)return [];
  const faces=[];
  for(const building of buildings){
    const outline=building.footprint;
    if(!outline?.length||!(building.height_m>0))continue;
    for(let i=0;i<outline.length;i++){
      const [n,e]=outline[i],[nextN,nextE]=outline[(i+1)%outline.length];
      faces.push({start:[e-anchor[1],0,anchor[0]-n],end:[nextE-anchor[1],0,anchor[0]-nextN],height:building.height_m});
    }
  }
  return faces;
}

export function trafficStreetSegments(paths, anchor) {
  if (!anchor) return [];
  const segments = [], walkways=[];
  for (const [index,path] of paths.entries()) {
    const walkway=walkKinds.has(path.kind);
    if ((!streetKinds.has(path.kind)&&!walkway) || !(path.width_m>0)) continue;
    let previous=null, station=0;
    for (let i=1; i<path.points.length; i++) {
      const [north,east]=path.points[i-1], [nextN,nextE]=path.points[i];
      const dx=nextE-east, dz=north-nextN, length=Math.hypot(dx,dz);
      if (length < 1) continue;
      const segment={
        x:east-anchor[1], z:anchor[0]-north, ux:dx/length, uz:dz/length,
        road:path.osm??index, station, divided:path.kind==='road'&&path.width_m>5&&path.width_m<=8&&
          !['yes','-1',true,1].includes(path.oneway)&&(path.lanes==null||Number(path.lanes)===2),
        length, half:path.width_m/2, bearing:Math.atan2(dx,-dz),walkway,
      };
      if(previous&&Math.hypot(previous.x+previous.ux*previous.length-segment.x,
          previous.z+previous.uz*previous.length-segment.z)<.75){
        const change=angleDifference(previous.bearing,segment.bearing);
        if(Math.abs(change)<.42){
          const middle=previous.bearing+.5*change;
          const join={x:segment.x,z:segment.z,station,ux:Math.sin(middle),uz:-Math.cos(middle),
            start:previous.bearing,change,radius:Math.min(5,previous.length*.46,length*.46)};
          segment.entry=join;
          previous.exit=join;
        }
      }
      (walkway?walkways:segments).push(segment);
      previous=segment;
      station+=length;
    }
  }
  const cells=new Map();
  for(const segment of [...segments,...walkways]){
    const x=segment.x+segment.ux*segment.length,z=segment.z+segment.uz*segment.length;
    const pad=segment.half+4;
    for(let i=Math.floor((Math.min(x,segment.x)-pad)/cellSize);i<=Math.floor((Math.max(x,segment.x)+pad)/cellSize);i++){
      for(let j=Math.floor((Math.min(z,segment.z)-pad)/cellSize);j<=Math.floor((Math.max(z,segment.z)+pad)/cellSize);j++){
        const key=i+','+j;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(segment);
      }
    }
  }
  streetCells.set(segments,cells);
  return segments;
}

// Project onto a rounded corner of a surveyed way. The endpoints and tangents
// coincide with the adjoining straight sections.
function roundedRoadFrame(joint,east,south){
  const {x,z,start,change,radius,ux,uz,station}=joint;
  const beforeX=Math.sin(start),beforeZ=-Math.cos(start);
  const afterX=Math.sin(start+change),afterZ=-Math.cos(start+change);
  const a=[x-radius*beforeX,z-radius*beforeZ],b=[x+radius*afterX,z+radius*afterZ];
  if((east-a[0])*beforeX+(south-a[1])*beforeZ<=0||
     (east-b[0])*afterX+(south-b[1])*afterZ>=0)return null;
  const along=(east-x)*ux+(south-z)*uz;
  const span=radius*Math.cos(change/2);
  const ax=x-a[0],az=z-a[1],bx=b[0]-x-ax,bz=b[1]-z-az;
  let t=Math.max(0,Math.min(1,(1+along/span)*.5)),cx,cz,dx,dz;
  for(let n=0;n<=2;n++){
    cx=a[0]+t*(2*ax+t*bx);cz=a[1]+t*(2*az+t*bz);
    dx=2*(ax+t*bx);dz=2*(az+t*bz);
    if(n===2)break;
    const rx=cx-east,rz=cz-south;
    const gradient=rx*dx+rz*dz;
    const slope=dx*dx+dz*dz+2*(rx*bx+rz*bz);
    if(slope<=0)break;
    t=Math.max(0,Math.min(1,t-gradient/slope));
  }
  const length=Math.hypot(dx,dz);
  return {x:cx,z:cz,nx:dz/length,nz:-dx/length,bearing:Math.atan2(dx,-dz),station:station+(2*t-1)*radius};
}

// Keeping the observed road identity through a junction avoids a new nearest
// way on every exposure. Bounds still let a vehicle leave the surveyed road.
export function vehicleRoadCoordinates(segments,road,east,south){
  const cells=streetCells.get(segments);
  const nearby=cells?cells.get(Math.floor(east/cellSize)+','+Math.floor(south/cellSize)):segments;
  let best=null,distance=Infinity;
  for(const segment of nearby??[]){
    if(segment.walkway||segment.road!==road)continue;
    const dx=east-segment.x,dz=south-segment.z;
    const along=dx*segment.ux+dz*segment.uz;
    if(along<-1.9||along>segment.length+1.9)continue;
    const corner=(segment.entry&&roundedRoadFrame(segment.entry,east,south))||
      (segment.exit&&roundedRoadFrame(segment.exit,east,south));
    const straight=Math.max(segment.entry?.radius??0,Math.min(segment.length-(segment.exit?.radius??0),along));
    const over=corner?0:Math.abs(along-straight);
    const frame=corner||{x:segment.x+straight*segment.ux,z:segment.z+straight*segment.uz,
      nx:segment.uz,nz:-segment.ux,bearing:segment.bearing,station:segment.station+straight};
    const lateral=(east-frame.x)*frame.nx+(south-frame.z)*frame.nz;
    const cost=Math.hypot(lateral,2.2*over);
    if(cost>segment.half+2||cost>=distance)continue;
    best={...frame,road,over,lateral,half:segment.half};
    distance=cost;
  }
  return best;
}

// Both segments use the same coordinate through a gentle bend. Crossing the
// vertex or briefly selecting its neighbour does not change the guide abruptly.
function continuousStreetBearing(segment,east,south){
  for(const joint of [segment.entry,segment.exit]){
    if(!joint)continue;
    const along=(east-joint.x)*joint.ux+(south-joint.z)*joint.uz;
    const f=(1+along/joint.radius)*.5;
    if(f>0&&f<1)return joint.start+joint.change*f*f*(3-2*f);
  }
  return segment.bearing;
}

// Positions are signed against the digitized way in east/south metres. A
// junction can supply several incompatible tangents, even on the same way.
export function streetTangent(segments, east, south, includeJunction=false, continuous=false) {
  return mappedTangent(segments,east,south,includeJunction,continuous,false);
}

// Road edges are candidate directions for a walker alongside a street. Their
// measured distance from the kerb is retained even without a surveyed footway.
export function walkingTangent(segments,east,south){
  return mappedTangent(segments,east,south,false,true,true);
}

function mappedTangent(segments,east,south,includeJunction,continuous,walking){
  let nearest=null, best=Infinity, alternative=Infinity;
  const candidates=[];
  const cells=streetCells.get(segments);
  const nearby=cells?cells.get(Math.floor(east/cellSize)+','+Math.floor(south/cellSize)):segments;
  if(!nearby)return null;
  for (const segment of nearby) {
    if(segment.walkway&&!walking)continue;
    const x=east-segment.x,z=south-segment.z;
    const along=x*segment.ux+z*segment.uz;
    if(along < -1.5 || along > segment.length+1.5) continue;
    const across=x*segment.uz-z*segment.ux;
    const over=Math.max(0,-along,along-segment.length);
    let distance=Math.hypot(across,2.2*over);
    if(walking&&!segment.walkway){
      if(Math.abs(across)<segment.half-.2||distance>segment.half+4)continue;
      distance=Math.abs(distance-segment.half)+.65;
    }else if(distance>segment.half+.75)continue;
    const bearing=continuous?continuousStreetBearing(segment,east,south):segment.bearing;
    const centre=[segment.x+along*segment.ux,segment.z+along*segment.uz];
    const normal=bearing===segment.bearing?[segment.uz,-segment.ux]:[-Math.cos(bearing),-Math.sin(bearing)];
    const lateral=bearing===segment.bearing?across:(east-centre[0])*normal[0]+(south-centre[1])*normal[1];
    candidates.push({road:segment.road,divided:segment.divided,bearing,distance,half:segment.half,
      across:lateral,over,normal,centre});
    if(distance<best){best=distance;nearest=candidates.at(-1);}
  }
  if(!nearest)return null;
  for(const other of candidates){
    if(Math.abs(angleDifference(nearest.bearing,other.bearing,Math.PI))>.32)alternative=Math.min(alternative,other.distance);
  }
  nearest.junction=alternative < best+2.1;
  if(nearest.junction&&!includeJunction)return null;
  nearest.ambiguous=nearest.junction||candidates.some(other=>other.road!==nearest.road&&other.distance<best+1.15);
  return nearest;
}

// Campus ways describe a centreline and width. Each vehicle's occupied strip
// is learned from repeated RGB body centres in that way's lateral coordinate.
export function observeTrafficLane(prior,street,axis,time,clear,velocity,opticalIntent=null){
  const steeringObserved=opticalIntent?.steering??true;
  const outsideLane=opticalIntent?.outsideLane??true;
  if(!street||street.ambiguous||street.over>.25||!Number.isFinite(axis)){
    const memory=prior?.mode==='keeping'?(opticalIntent?1.25:.85):.45;
    return time-(prior?.last??-Infinity)<memory?prior:null;
  }
  const angle=Math.abs(angleDifference(axis,street.bearing,Math.PI));
  if(angle>(prior?.road===street.road?1.05:.64))return null;
  // The image gives an unsigned body axis. Its tilt implies opposite lateral
  // motion for vehicles driving in opposite directions on the same road.
  const along=velocity?velocity[2]*street.normal[0]-velocity[0]*street.normal[1]:null;
  const travelSign=along===null?1:Math.abs(along)>1?Math.sign(along):0;
  const lateralSteering=-travelSign*Math.sin(angleDifference(street.bearing,axis,Math.PI));
  const offset=street.across;
  const same=prior&&prior.road===street.road&&time-prior.last<(prior.mode==='acquiring'?.45:4)&&
    Math.abs(angleDifference(prior.bearing,street.bearing))<.55;
  if(!same){
    if(!clear)return null;
    return {road:street.road,bearing:street.bearing,tangent:street,offset,mean:offset,first:time,last:time,
      support:1,mode:'acquiring',travel:null,settled:0,centreSeen:-Infinity,crossed:-Infinity,
      steeringSeen:-Infinity,angle,opposite:0,lateralRate:0};
  }
  if(!clear)return prior;
  const dt=Math.min(.20,time-prior.last);
  if(dt<=0)return prior;
  const observedTime=time-prior.last>.42?0:dt;
  const lane={...prior,bearing:street.bearing,tangent:street,last:time,support:prior.support+1,angle};
  const gain=-Math.expm1(-dt/.20);
  lane.mean+=gain*Math.max(-1.8,Math.min(1.8,offset-lane.mean));
  const observedRate=(lane.mean-prior.mean)/dt;
  lane.lateralRate=observedTime?prior.lateralRate+(-Math.expm1(-dt/.38))*
    (Math.max(-2.8,Math.min(2.8,observedRate))-prior.lateralRate):0;
  // Count elapsed *observed* time. A long occlusion or one clipped box
  // cannot vote a vehicle into a different lane.
  if(!observedTime){lane.travel=null;lane.settled=0;lane.centreSeen=lane.steeringSeen=-Infinity;lane.opposite=0;}
  if(steeringObserved&&angle>.11)lane.steeringSeen=time;
  if(street.divided&&Math.abs(offset)<.48)lane.centreSeen=time;
  if(lane.mode==='acquiring'){
    lane.offset=lane.mean;
    if(prior.support>=3&&time-lane.first>=.24)lane.mode='keeping';
    return lane;
  }
  if(lane.mode==='maneuver'){
    const direction=Math.sign(lane.mean-lane.offset);
    const steering=direction*lateralSteering;
    lane.steeringConfirmed=lane.steeringConfirmed||outsideLane&&(
      steeringObserved&&steering>.10&&direction*lane.lateralRate>.18||
      Math.abs(lane.mean-lane.offset)>1.20&&direction*lane.lateralRate>.32);
    const side=Math.sign(lane.offset);
    if((!opticalIntent||lane.steeringConfirmed)&&street.divided&&Math.abs(lane.offset)>.60&&
       time-lane.centreSeen<1.8&&time-lane.steeringSeen<1.4&&
       side*lane.mean<-.48&&side*offset<-.48){
      lane.opposite+=observedTime;
      if(lane.opposite>=.24&&lane.crossed<lane.centreSeen)lane.crossed=time;
    }else lane.opposite=0;
    if(opticalIntent){
      // End the manoeuvre once the car follows the road again and net lateral
      // travel has stopped. Consecutive ranging jitter can outlast that turn.
      const parallel=angle<.19||Math.abs(lane.mean-lane.offset)<.45;
      lane.settled=parallel&&Math.abs(lane.lateralRate)<.45?
        lane.settled+observedTime:Math.max(0,lane.settled-2*observedTime);
    }else{
      const lateralRate=Math.abs(lane.mean-prior.mean)/dt;
      lane.settled=lateralRate<.60&&Math.abs(offset-lane.mean)<.65?lane.settled+observedTime:0;
    }
    if(lane.settled>=.55){
      if(!opticalIntent||lane.steeringConfirmed||Math.abs(lane.mean-lane.offset)<.55)lane.offset=lane.mean;
      else lane.mean=lane.offset;
      lane.mode='keeping';lane.travel=null;lane.settled=0;lane.opposite=0;
    }
    return lane;
  }
  const delta=offset-lane.offset,sign=Math.sign(delta);
  if(Math.abs(delta)>.53&&Math.abs(lane.mean-lane.offset)>.30&&sign===Math.sign(lane.mean-lane.offset)){
    if(lane.travel?.sign!==sign)lane.travel={sign,elapsed:0,count:0};
    lane.travel={sign,elapsed:lane.travel.elapsed+observedTime,count:lane.travel.count+1};
    const displacement=Math.abs(lane.mean-lane.offset);
    const towardsDivider=street.divided&&lane.offset*sign<0;
    const secondsToDivider=towardsDivider&&sign*lane.lateralRate>.32?
      Math.abs(lane.mean)/Math.abs(lane.lateralRate):Infinity;
    const steeringAcross=steeringObserved&&sign*lateralSteering>.10;
    const alignedTurn=angle>.12&&sign*lane.lateralRate>-.08;
    const projectedCrossing=steeringAcross&&secondsToDivider<1.15&&sign*lane.lateralRate>.42;
    if(lane.travel.count>=4&&lane.travel.elapsed>=(projectedCrossing?.28:alignedTurn?.32:.48)&&
       displacement>(projectedCrossing?.72:alignedTurn?.78:1.20)){
      lane.mode='maneuver';lane.settled=0;
      // Association must tolerate partial views, but the renderer relaxes its
      // lateral correction only when position corroborates the turn direction.
      lane.steeringConfirmed=outsideLane&&(steeringAcross||displacement>1.20);
    }
  }else{
    lane.travel=null;
    lane.offset+=-Math.expm1(-dt/2.2)*Math.max(-.35,Math.min(.35,lane.mean-lane.offset));
  }
  return lane;
}

export function trafficLaneTangent(lane,street,forecast,axis,holdObservedLane=false){
  if(!lane)return null;
  if(street&&!street.ambiguous&&street.road===lane.road&&street.over<=.25&&
     Math.abs(angleDifference(lane.bearing,street.bearing))<=.55)return street;
  // Continue the last measured tangent across a short gap in the map.
  // Once the image or motion shows a turn, an intersecting way can take over.
  const tangent=lane.tangent;
  const established=holdObservedLane&&lane.support>=7;
  if(lane.mode!=='keeping'||!tangent?.centre||(!established&&lane.travel)||
     forecast.time-lane.last>(established?1.05:.80)||
     !Number.isFinite(axis)||Math.abs(angleDifference(lane.bearing,axis,Math.PI))>.29)return null;
  const [nx,nz]=tangent.normal,[cx,cz]=tangent.centre;
  const [x,,z]=forecast.world,[vx,,vz]=forecast.velocity;
  const along=vz*nx-vx*nz,across=(x-cx)*nx+(z-cz)*nz;
  if(Math.abs(along)<.80||Math.abs(vx*nx+vz*nz)>.40*Math.abs(along)||
     Math.abs(across-lane.offset)>1.25||Math.hypot(x-cx,z-cz)>10)return null;
  return {...tangent,across,remembered:true};
}

export function laneCorrectionNormal(lane,street,forecast){
  if(lane?.mode!=='keeping'||lane.travel||!street||street.ambiguous||street.road!==lane.road||
     Math.abs(angleDifference(lane.bearing,street.bearing))>.30||street.over>.25||
     forecast.time-lane.last>.35||lane.angle>.27)return null;
  const [nx,nz]=street.normal,[vx,,vz]=forecast.velocity;
  const longitudinal=Math.abs(vz*nx-vx*nz);
  return longitudinal>1&&Math.abs(vx*nx+vz*nz)<.44*longitudinal?street.normal:null;
}

export function laneGuidedForecast(lane,street,forecast){
  if(!lane||(lane.mode==='maneuver'&&lane.steeringConfirmed)||!street||street.road!==lane.road||
     street.ambiguous||street.over>.25||Math.abs(angleDifference(lane.bearing,street.bearing))>.55)return forecast;
  // An unconfirmed shift can change association gates, but one-sided range
  // drift must not release a visually established lane in the rendered path.
  const keeping=lane.mode!=='acquiring';
  if(lane.angle>(keeping?.60:.48)||forecast.time-lane.last>1.75)return forecast;
  const [nx,nz]=street.normal;
  const [x,y,z]=forecast.world,[vx,vy,vz]=forecast.velocity;
  const along=vz*nx-vx*nz;
  if(!keeping&&(!street.divided||Math.abs(along)<1||Math.abs(lane.offset)<.40))return forecast;
  // On a marked Korean two-way road, right-hand travel supplies a weak
  // hypothesis near the divider. A resolved opposite-side observation wins.
  let offset=lane.offset;
  if(street.divided&&Math.abs(along)>.70){
    const observedSide=Math.abs(offset)>.48?Math.sign(offset):0;
    const expectedSide=Math.abs(along)>1?-Math.sign(along):0;
    const side=observedSide||expectedSide;
    if(side)offset+=.77*(side*street.half*.5-offset);
  }
  const error=Math.max(-2.4,Math.min(2.4,offset-street.across));
  const sideways=vx*nx+vz*nz;
  const gain=keeping?.96:.91;
  return {...forecast,world:[x+gain*error*nx,y,z+gain*error*nz],
    velocity:[vx-gain*sideways*nx,vy,vz-gain*sideways*nz]};
}


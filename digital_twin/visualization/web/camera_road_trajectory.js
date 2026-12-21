import {angleDifference} from './camera_traffic_dynamics.js';
import {vehicleRoadCoordinates} from './camera_traffic_streets.js';

const median=values=>{
  const ordered=values.sort((a,b)=>a-b),middle=ordered.length>>1;
  return (ordered[middle]+ordered[(ordered.length-1)>>1])*.5;
};

// Infer the occupied strip from the vehicle's images. The map supplies
// orientation and curvature, and does not supply the vehicle's lane number.
export function observeRoadTrajectory(prior,road,observation){
  const {time,axis,sigma,outside}=observation;
  const previous=prior?.road===road.road&&time-prior.last<=1.55?prior:null;
  if(previous&&time-previous.last<.052)return previous;
  const samples=(previous?.samples??[]).filter(s=>time-s.time<=1.28);
  samples.push({time,station:road.station,lateral:road.lateral,
    angle:Number.isFinite(axis)?angleDifference(road.bearing,axis,Math.PI):null,sigma,outside});
  const result={road:road.road,last:time,samples,offset:previous?.offset,direction:previous?.direction};
  if(samples.length<4)return result;
  const first=samples[0],last=samples.at(-1),span=last.time-first.time;
  if(result.offset===undefined){
    const advance=last.station-first.station;
    if(span<.34||Math.abs(advance)<Math.max(.82,1.1*span))return result;
    const offset=median(samples.map(s=>s.lateral));
    const deviation=median(samples.map(s=>Math.abs(s.lateral-offset)));
    if(deviation>.43||Math.abs(offset)>road.half-.35||Math.abs(last.lateral-offset)>.72)return result;
    result.offset=offset;result.direction=Math.sign(advance);
    return result;
  }
  const side=Math.sign(last.lateral-result.offset);
  const tail=[];
  for(let i=samples.length-1;i>=0;i--){
    const s=samples[i],threshold=Math.min(.90,.47+.22*s.sigma);
    if(last.time-s.time>.86||side*(s.lateral-result.offset)<threshold||tail.length&&tail.at(-1).time-s.time>.36)break;
    tail.push(s);
  }
  if(tail.length>=3){
    const start=tail.at(-1),duration=time-start.time;
    const movement=side*(last.lateral-start.lateral);
    const steering=tail.filter(s=>s.angle!=null&&-side*result.direction*Math.sin(s.angle)>.14);
    const separatePixels=tail.filter(s=>s.outside).length>=Math.ceil(tail.length*.63);
    // A new pose must move across the old strip and visibly depart it.
    // A clipped return or a persistent range offset can hold the same pixels.
    if(separatePixels&&(duration>.24&&steering.length>=2&&movement>.18||
        duration>.38&&movement>.54&&side*(last.lateral-result.offset)>.94)){
      return {road:road.road,last:time,samples:[last]};
    }
  }
  if(Math.abs(last.lateral-result.offset)<.50){
    const closer=samples.filter(s=>Math.abs(s.lateral-result.offset)<.52);
    const elapsed=Math.min(.20,time-previous.last);
    const error=median(closer.map(s=>s.lateral))-result.offset;
    result.offset+=.15*elapsed*Math.max(-.5,Math.min(.5,error));
  }
  return result;
}

export function roadTrajectoryRow(prior,streets,world,time){
  if(!Number.isFinite(prior?.offset)||time-prior.last>1.38)return null;
  const road=vehicleRoadCoordinates(streets,prior.road,world[0],world[2]);
  if(!road||road.over>.65||Math.abs(road.lateral-prior.offset)>2.25)return null;
  const {x,z,nx,nz,bearing}=road;
  return {road:prior.road,x:x+nx*prior.offset,z:z+nz*prior.offset,bearing:bearing*180/Math.PI};
}

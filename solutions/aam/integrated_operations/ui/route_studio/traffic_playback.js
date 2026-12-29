// Project the server's stand-to-stand timetable onto the map. Taxi paths use
// local deck metres; airborne legs use the network waypoints and entry times,
// and turn along the curves the map draws.
import {bearingDeg,endpointPositions,pointOnDeck} from './network_model.js';
const {flownTrack}=await import(import.meta.url.startsWith('file:')
  ?'../../../../../visualization/web/route_geometry.js':'/visualization/route_geometry.js');

const lookup=new WeakMap();
function groundLeg(port,path){
  if(!port)return null;
  const segments=[];
  let distance=0;
  for(let i=1;i<(path?.length??0);i++){
    const [x,y]=path[i-1],[ex,ey]=path[i],dx=ex-x,dy=ey-y,length=Math.hypot(dx,dy);
    if(!length)continue;
    segments.push({x,y,dx,dy,length,from:distance,to:distance+length,heading:(Math.atan2(dx,dy)*180/Math.PI+360)%360});
    distance+=length;
  }
  return {port,segments,start:path?.[0],end:path?.at(-1),distance};
}
function groundPose(leg,metres,state,info){
  if(!leg)return null;
  const {port,segments,start,distance}=leg;
  // Some older or representative surfaces have a taxi resource but no survey
  // points. Only the port is located; its footprint has no aircraft position.
  const ground={...info,state,surface_port:port.id,altitude_m:0,altitude_reference:'agl',altitude_layer:null};
  if(!start)return {...ground,ground_location:'port',latitude:port.latitude,longitude:port.longitude,local_x_m:null,local_y_m:null,heading:null};
  const travelled=Math.max(0,Math.min(distance,metres)),segment=segments.find(s=>travelled<s.to)??segments.at(-1);
  const f=segment?(travelled-segment.from)/segment.length:0;
  const x=segment?segment.x+segment.dx*f:start[0],y=segment?segment.y+segment.dy*f:start[1];
  return {...ground,...pointOnDeck(port,x,y),ground_location:'path',local_x_m:x,local_y_m:y,heading:segment?.heading??null};
}
function indexOf(result){
  if(lookup.has(result))return lookup.get(result);
  const points=endpointPositions(result.network),minutes=new Map(),legs=new Map();
  const ports=new Map(result.network.vertiports.map(p=>[p.id,p]));
  for(const flight of result.replay?.flights??[]){
    const dep=groundLeg(ports.get(flight.origin),flight.taxi_out_points_m),arr=groundLeg(ports.get(flight.destination),flight.taxi_in_points_m);
    legs.set(flight,{dep,arr});
    // A generated deck can locate its pads even when the original route
    // network only held a port centre. Join the terminal leg to that pad.
    if(dep?.end)points.set(flight.nodes[0],pointOnDeck(dep.port,...dep.end));
    if(arr?.start)points.set(flight.nodes.at(-1),pointOnDeck(arr.port,...arr.start));
    const last=Math.ceil((flight.at_stand_s??flight.touchdown_s)/60);
    for(let m=Math.floor((flight.taxi_out_s??flight.lift_off_s)/60);m<last;m++){
      if(!minutes.has(m))minutes.set(m,[]);
      minutes.get(m).push(flight);
    }
  }
  const index={points,minutes,legs,tracks:new Map()};lookup.set(result,index);return index;
}
// The places the flights of a result go over, each way once: the map draws their curves where routes cross.
const ways=new WeakMap();
export function waysOf(result){
  if(!ways.has(result))ways.set(result,[...new Map(result.replay.flights.map(({nodes})=>[nodes?.join('\n'),nodes])).values()].filter(Boolean));
  return ways.get(result);
}
// A flight's way through the air, worked out when it is first seen.
function trackOf({points,tracks},flight){
  if(!tracks.has(flight)){
    const places=flight.nodes.map(id=>points.get(id));
    tracks.set(flight,places.every(Boolean)?flownTrack(places,flight.hold_s>0?[places.length-2]:[]):null);
  }
  return tracks.get(flight);
}
export function positionsAt(result,t){
  const known=indexOf(result),{points,minutes,legs}=known,out=[],speed=result.traffic?.taxi_speed_mps??1.5;
  for(const flight of minutes.get(Math.floor(t/60))??[]){
    if(t<(flight.taxi_out_s??flight.lift_off_s)||t>=(flight.at_stand_s??flight.touchdown_s))continue;
    const {nodes,times}=flight,last=nodes.length-1;
    if(last<1)continue;
    const layer=flight.altitude_layer??0;
    const info={id:flight.id,aircraft_id:flight.aircraft_id??flight.id,type_id:flight.type_id,passengers:flight.passengers,altitude_layer:layer};
    const {dep,arr}=legs.get(flight);
    if(t<flight.lift_off_s){
      const at=groundPose(dep,(t-flight.taxi_out_s)*speed,'taxi_out',info);
      if(at)out.push(at);continue;
    }
    if(t>=flight.touchdown_s){
      const elapsed=t-(flight.taxi_in_s??flight.touchdown_s);
      const at=groundPose(arr,elapsed*speed,elapsed<0?'pad':'taxi_in',info);
      if(at)out.push(at);continue;
    }
    const altitude=i=>flight.altitudes_m?.[i]??((points.get(nodes[i])?.altitude_m??0)+(nodes[i].startsWith('fato:')?0:layer*(result.traffic?.layer_spacing_m??0)));
    // The hold is spent at the last waypoint, before the final link.
    const holdFrom=times[last-1],holdTo=holdFrom+(flight.hold_s??0);
    let index=0;
    while(index<last-1&&t>=times[index+1])index++;
    if(index===last-1&&t<holdTo&&flight.hold_s>0){
      const at=points.get(nodes[last-1]),to=points.get(nodes[last]);
      if(at&&to)out.push({...info,latitude:at.latitude,longitude:at.longitude,altitude_m:altitude(last-1),
        altitude_reference:at.altitude_reference??'agl',heading:bearingDeg(at,to),state:'hold'});continue;
    }
    const a=points.get(nodes[index]),b=points.get(nodes[index+1]);if(!a||!b)continue;
    const start=index===last-1?holdTo:times[index],end=times[index+1],f=end>start?Math.max(0,Math.min(1,(t-start)/(end-start))):1;
    const ar=a.altitude_reference??'agl',br=b.altitude_reference??'agl';
    const at=trackOf(known,flight)?.(index,f);if(!at)continue;
    out.push({...info,...at,altitude_m:ar===br?altitude(index)+(altitude(index+1)-altitude(index))*f:null,altitude_reference:ar===br?ar:null,state:'flying'});
  }
  return out;
}
export function clockOfDay(seconds,precise=false){
  const s=Math.max(0,Math.floor(seconds)),h=Math.floor(s/3600)%24,m=Math.floor(s%3600/60);
  const day=Math.floor(s/86400);
  return (day?`+${day}일 `:'')+`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`
    +(precise?':'+String(s%60).padStart(2,'0'):'');
}

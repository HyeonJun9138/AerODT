// Project the recorded day into the same scene, aircraft detail and vertiport
// contracts as multi-flight operations. Never infer unrecorded clearances.
import {clockText} from './watch_day.js';

export function watchSurfaces(day,flight){
  const refs={};
  const a=day.ports?.[flight.origin],b=day.ports?.[flight.destination];
  // The track draws both endpoint offsets. Keep them disjoint even on the
  // shortest route, so its height agrees with the aircraft's nearest deck.
  const separation=a&&b?111320*Math.hypot(a.lat-b.lat,(a.lon-b.lon)*Math.cos((a.lat+b.lat)*Math.PI/360)):0;
  for(const end of ['origin','destination']){
    const id=flight[end],height=day.ports?.[id]?.deck_m;
    if(!Number.isFinite(height))continue;
    refs[end]={vertiport_id:id,altitude_m:height};
    if(separation>0)refs[end].replay_radius_m=Math.min(4000,separation*.45);
  }
  return refs;
}

function nearestDeck(day,row){
  const {origin,destination}=watchSurfaces(day,row.flight);
  if(!origin||!destination)return origin??destination;
  const distance=ref=>{
    const p=day.ports[ref.vertiport_id];
    return (row.lat-p.lat)**2+((row.lon-p.lon)*Math.cos(p.lat*Math.PI/180))**2;
  };
  return distance(origin)<distance(destination)?origin:destination;
}

// For recordings that predate actuator samples use the planned stage
// progression (flight_mode.tilt_for). Never feed an estimate to a gauge.
function stageTilt(row,time){
  if(row.phase==='cruise')return 90;
  if(row.phase!=='climb'&&row.phase!=='descent')return 0;
  const {start,end}=row.interval??{};
  const share=Number.isFinite(start)?Math.max(0,Math.min(1,(time-start)/Math.max(1,(end??start+40)-start))):0;
  return 90*(row.phase==='climb'?share:1-share);
}

const eased=x=>{const u=Math.max(0,Math.min(1,x));return u*u*(3-2*u);};
function transferVisual(row,time){
  const {flight,phase,interval}=row;
  if(!interval||!Number.isFinite(interval.first))return;
  const assignment=flight.transfers?.[phase];
  const begin=phase==='gate_out'?flight.departure??interval.first:interval.first;
  const finish=interval.last+1;
  const start=Math.max(assignment?.start??-Infinity,begin-15);
  const end=Math.min(assignment?.end??Infinity,finish+15);
  if(time<start||time>=end)return;
  // The old record has the vehicle track only. Show the last straight
  // approach and withdrawal relative to the skids, without inventing a bay.
  const before=begin-time,after=time-finish;
  const stage=before>5?'approach':before>3?'engage':before>0?'lift':
    after<=0?'loaded':after<3?'lower':after<5?'release':'clear';
  const reach=12*eased((Math.max(before,after)-5)/10),bearing=row.hdg*Math.PI/180;
  const reverse=interval.reverse??(phase==='gate_in');
  return {phase:stage,equipment:assignment?.equipment,reverse,
    heading_deg:(row.hdg+(reverse?180:0))%360,
    north_m:reach*Math.cos(bearing)*(reverse?-1:1),east_m:reach*Math.sin(bearing)*(reverse?-1:1),
    grip:eased((5-Math.max(before,after))/2),lift_m:.18*eased(1-Math.max(0,before,after)/3),
    travel_m:Math.max(0,time-begin)*row.speed};
}

export function aircraftState(day,row){
  const f=row.flight,parked=row.phase==='parked',inbound=row.phase==='gate_in'||parked,outbound=row.phase==='gate_out';
  return {id:f.aircraft,aircraft_id:f.aircraft,flight_id:parked?null:f.id,phase:row.phase,airborne:!row.ground,
    ...row.pose,surface_reference:nearestDeck(day,row),
    origin:f.origin,destination:f.destination,seats:f.seats,asset_id:f.asset??day.models[f.seats],
    latitude:row.lat,longitude:row.lon,altitude_m:row.alt,heading_deg:row.hdg,
    ...(row.chargeState?{charge_state:row.chargeState,energy:{charge_state:row.chargeState,soc_pct:row.battery}}:{}),
    speed_mps:row.speed,battery_pct:row.battery,vertiport:inbound?f.destination:outbound?f.origin:null,
    fato:outbound?f.departure_fato:inbound&&!parked?f.arrival_fato:null,stand:inbound?f.stand:outbound?f.departure_stand:null};
}

function displayEntity(C,day,row,time,scratch){
  const craft=aircraftState(day,row);
  const {latitude,longitude,altitude_m:altitude=0}=craft;
  const position=scratch.position=C.Cartesian3.fromDegrees(longitude,latitude,altitude,undefined,scratch.position);
  const heading=craft.heading_deg??craft.heading??0;
  const yaw=C.Math.toRadians(heading);
  const speed=craft.speed_mps??0;
  const [north,east,down]=craft.velocity_ned_mps??[speed*Math.cos(yaw),speed*Math.sin(yaw),-(craft.climb_mps??0)];
  scratch.frame=C.Transforms.eastNorthUpToFixedFrame(position,undefined,scratch.frame);
  const local=scratch.local;
  local.x=east;local.y=north;local.z=-down;
  const velocity=C.Matrix4.multiplyByPointAsVector(scratch.frame,local,scratch.velocity);
  return {
    ...craft,
    entity_id:'scenario:'+craft.id,
    name:craft.flight_id?craft.id+', '+craft.flight_id:craft.id,
    kind:'uam',source:'scenario',provenance:'simulation',
    state_time:time,observation_time:time,
    position_ecef_m:[position.x,position.y,position.z],
    velocity_ecef_mps:[velocity.x,velocity.y,velocity.z],
    latitude_deg:latitude,longitude_deg:longitude,altitude_m:altitude,
    heading_deg:heading,orientation_source:craft.airborne&&Number.isFinite(craft.pitch_deg)&&Number.isFinite(craft.roll_deg)
      ?'attitude':'ground_track',
    flight_phase:craft.phase,visual_asset_id:craft.asset_id,
    variant_id:flownAs(row.flight),continuity_id:row.flight.id,monitor_replay:true,
    received_time:time,visual_match:'representative',
    motion_estimated:craft.airborne?!(Number.isFinite(craft.rotor_radps)&&Number.isFinite(craft.tilt_deg)):
      row.phase!=='parked'&&!row.pose,
    tilt_visual_deg:craft.tilt_deg??stageTilt(row,time),
    carrier_visual:row.ground&&!row.pose?transferVisual(row,time):undefined,
    charging_connection:chargingAt(craft),
    derivation:'simulated',quality:'nominal',model_id:'asset_states'
  };
}

// The published day puts USN- before the names of Ulsan (tools/build_aam_watch.py). They flew without it.
const flownAs=flight=>'scenario:'+(flight.region==='ulsan'?flight.aircraft.replace(/^USN-/,''):flight.aircraft);

// The day keeps how full the battery is at a stand, not its cable: the station of that stand feeds it (charging_cables.js).
function chargingAt({phase,stand,vertiport,charge_state:state}){
  return phase==='parked'&&stand&&(state==='charging'||state==='complete')?{vertiport_id:vertiport,gate:stand,state}:undefined;
}

export function watchSnapshot(C,day,traffic,time,speed,epoch,sequence){
  // Only the temporary Cesium coordinates are reused. Each published entity,
  // its ECEF arrays and the input flight records stay independent.
  const scratch=traffic.length?{local:new C.Cartesian3(),velocity:new C.Cartesian3()}:null;
  const entities=traffic.map(row=>displayEntity(C,day,row,time,scratch));
  return {epoch,sequence,state_time:time,clock_rate:speed,entities};
}

export function watchSchedule(day,id,time){
  const movements=[];
  const known=value=>Number.isFinite(value)&&value<=time?value:null;
  for(const f of day?.flights??[]){
    const out=f.origin===id;
    if(!out&&f.destination!==id)continue;
    const actual=known(f.departure),arrived=known(f.in_block),landed=known(f.arrival);
    const status=out&&actual!=null?'departed':arrived!=null?'arrived':landed!=null?'landed':actual!=null?'enroute':'scheduled';
    movements.push({flight_id:f.id,aircraft_id:f.aircraft,direction:out?'departure':'arrival',
      time_s:out?f.scheduled:f.planned_landing,counterpart:out?f.destination:f.origin,
      seats:f.seats,passengers:f.passengers??null,counterpart_name:day.ports?.[out?f.destination:f.origin]?.name,
      atd_s:actual,ata_s:arrived,actual_takeoff_s:known(f.takeoff),actual_touchdown_s:landed,
      gate:out?f.departure_stand:landed!=null?f.stand:null,fato:out?f.departure_fato:f.arrival_fato,status,
      status_text:{departed:'출발',arrived:'도착',landed:'착륙',enroute:'운항 중',scheduled:'예정'}[status]});
  }
  const departures=movements.filter(m=>m.direction==='departure'&&Number.isFinite(m.time_s));
  const first=departures.length&&departures.every(m=>m.time_s<time)?Math.min(...departures.map(m=>m.time_s)):null;
  return {source:'scenario',vertiport_id:id,time_s:time,clock:clockText(time),movements,
    repeated_day:true,next_first_s:first};
}

export function watchDeck(day,id,time,traffic){
  const deck={source:'scenario',vertiport_id:id,time_s:time,clock:clockText(time),
    standing:[],inbound:[],outbound:[],holding:[],pads:{},movements:[]};
  // A stand stays occupied from in-block until that aircraft clears it, and at the start of the day by the aircraft
  // whose first flight begins there. Without that record no location is inferred.
  const last=new Map();
  for(const f of day?.flights??[]){
    if(f.first_pose&&!last.has(f.aircraft))last.set(f.aircraft,{stamp:-1,stand:f.departure_stand,port:f.origin});
    for(const [stamp,stand] of [[f.stand_cleared,null],[f.in_block,f.stand],[f.released_at,null]]){
      if(stamp==null||stamp>time||stamp<=(last.get(f.aircraft)?.stamp??-1))continue;
      last.set(f.aircraft,{stamp,stand,port:f.destination});
    }
  }
  for(const [aircraft_id,event] of last){
    if(event.port===id&&event.stand)deck.standing.push({aircraft_id,phase:'parked',stand:event.stand});
  }
  for(const row of traffic){
    const f=row.flight,craft=aircraftState(day,row);
    const departing=row.phase==='gate_out'||row.phase==='takeoff';
    if((departing?f.origin:f.destination)===id&&(row.ground||row.phase==='takeoff'||row.phase==='landing')){
      const gate=departing?f.departure_stand:f.stand,fato=departing?f.departure_fato:f.arrival_fato;
      deck.movements.push({...craft,on_ground:row.ground,from:departing?gate:fato,to:departing?fato:gate,fato});
    }
    if(f.origin===id&&['gate_out','takeoff','climb'].includes(row.phase))deck.outbound.push(craft);
    if(f.destination!==id)continue;
    if(row.phase==='hold')deck.holding.push(craft);
    else if(['descent','landing'].includes(row.phase))deck.inbound.push(craft);
  }
  return deck;
}

// The source gives the kind and the strength of what falls as a WMO code, not a rate: these are the amounts those words
// stand for, in mm/h of water, as steps of the weather's own slider. A code that is not here keeps the weather's amount.
const FALLING={51:.5,53:1,55:2,56:.5,57:2,61:2,63:6,65:20,66:2,67:12,80:3,81:10,82:40,95:20,96:25,99:40,
  71:.5,73:1.8,75:5,77:.2,85:1,86:5};
// Which of the five lights of the map (scene_look.js) stands over Korea at a second of the day. The sun of the date says when it is dark:
// at the end of December until half past seven and from a quarter to six, in June until five and from a quarter past eight.
const SOLAR_NOON=12.5,LATITUDE=37*Math.PI/180;
export function hourLight(time,date=Date.now()){
  const hour=time%86400/3600,day=(date/86400000+9/24)%365.25;
  const tilt=-.4091*Math.cos(2*Math.PI*(day+10)/365.25),half=Math.acos(-Math.tan(LATITUDE)*Math.tan(tilt))*12/Math.PI;
  if(hour<SOLAR_NOON-half-.25||hour>=SOLAR_NOON+half+.5)return 'night';
  if(hour>=SOLAR_NOON+half-1)return 'sunset';
  return hour<10?'morning':hour<14?'noon':'afternoon';
}
// The monitor owns these weather choices. Its station and wind are transient,
// while graphics and season follow the rest of the application.
export const WATCH_WEATHER_KEYS=Object.freeze(['time','weather','amount','coverage','ceiling','thunder','mist']);
export function watchStart({station,observedWind,...drawn}){
  for(const key of WATCH_WEATHER_KEYS)delete drawn[key];
  return drawn;
}
export function watchSky(look,point,kind,time,presets,date){
  const weather={sun:'clear',partly:'fair',broken:'broken',cloud:'cloudy',rain:'rain',storm:'rain',fog:'fog',haze:'haze',snow:'snow'}[kind];
  const result={...watchStart(look),style:look.style??'realistic',time:hourLight(time,date),weather:weather??look.weather};
  // A shower can be heavier than a thunderstorm. Only the reported kind
  // indicates lightning, even when the station's other fields are missing.
  if(kind==='storm')result.thunder=true;
  const cover=point?.cloud_cover_percent;
  if(Number.isFinite(cover)&&cover>=0&&cover<=100)result.coverage=Math.round(cover);
  const falls=presets?.[weather]?.falls,amount=falls&&FALLING[point?.weather_code];
  if(amount)result.amount=amount;
  if(point&&Number.isFinite(point.wind_speed_ms)&&point.wind_speed_ms>=0&&
      (point.wind_speed_ms===0||Number.isFinite(point.wind_direction_deg))){
    const bearing=(point.wind_direction_deg??0)*Math.PI/180;
    const east=-point.wind_speed_ms*Math.sin(bearing),north=-point.wind_speed_ms*Math.cos(bearing);
    // The display can follow the observed wind independently of the
    // departure station's limits and any missing pressure or temperature.
    result.observedWind=[east,north];
    if(point.wind_speed_ms>12)return result;
    const preset=presets?.[weather]?.station;
    result.station={version:1,temperature_c:point.temperature_c,pressure_hpa:point.pressure_hpa,
      wind_north_mps:north,wind_east_mps:east,
      rain_mm_h:preset?.rain_mm_h??0,snow_water_mm_h:preset?.snow_water_mm_h??0,
      ...(amount?{[falls.field]:amount}:{})};
  }
  return result;
}

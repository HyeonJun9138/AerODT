// What the monitoring page's instruments show, worked out from what the link test's
// receiver reports (GET /api/twinning-test). Nothing here asks for or changes anything.
// A figure that was not received is null, and an instrument draws null as "no reading",
// never as zero.

const finite=value=>Number.isFinite(value)?value:null;
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
export const RPM_FULL_SCALE=3000;
export const SURFACE_FULL_SCALE_DEG=20;
export const CLIMB_FULL_SCALE_MPS=6;
const TRANSPORTS={jsonl_tcp:'JSON (TCP)',mavlink_udp:'MAVLink (UDP)'};

// Where the link stands: one short status (the bar's chip) in the words the settings page uses for the same
// receiver (link_test_parts.js receiverStatus), and where it listens for the tooltip.
export function monitorLink(state){
  if(!state)return {level:'unknown',label:'확인 중',detail:''};
  const transport=TRANSPORTS[state.transport]??'',where=[transport,Number.isFinite(state.port)?`포트 ${state.port}`:null].filter(Boolean).join(', ');
  if(!state.enabled)return {level:'off',label:'수신 꺼짐',detail:'동기화 설정에서 수신 시작'};
  if(!state.connected)return {level:'waiting',label:'연결 대기',detail:where};
  const statuses=[...Object.values(state.sensors??{}),...Object.values(state.vehicle?.groups??{})].map(item=>item.status);
  if(statuses.includes('receiving'))
    // A rate that rounds to nothing (one message in the last two seconds) is not said as 0 Hz beside 수신 중.
    return {level:'receiving',label:state.receive_hz>=.5?`수신 중 ${state.receive_hz.toFixed(0)} Hz`:'수신 중',detail:where};
  // Heard before and gone quiet, or connected and not heard yet.
  return statuses.includes('stale')?{level:'stale',label:'수신 중단',detail:where}:{level:'waiting',label:'센서 대기',detail:where};
}

// Every figure an instrument needs, in the instrument's own terms.
export function instruments(state){
  const vehicle=state?.vehicle??{},air=vehicle.air??{},power=vehicle.power??{},navigation=vehicle.navigation??{};
  const live=name=>state?.sensors?.[name]?.status==='receiving';
  const attitude=live('attitude')?state.attitude:null,gps=state?.gps??null;
  const yaw=finite(attitude?.yaw_deg);
  const rotor=id=>{
    const found=vehicle.rotors?.find(item=>item.id===id),rpm=finite(found?.rpm);
    return {id,rpm,share:rpm===null?null:clamp(Math.abs(rpm)/RPM_FULL_SCALE,0,1),command:finite(found?.command_pct)};
  };
  const surface=id=>{
    const deg=finite(vehicle.surfaces?.find(item=>item.id===id)?.deg);
    return {id,deg,share:deg===null?null:clamp(deg/SURFACE_FULL_SCALE_DEG,-1,1)};
  };
  const tilt=id=>finite(vehicle.tilt?.find(item=>item.id===id)?.deg);
  const climb=finite(air.climb_mps);
  return {
    roll:finite(attitude?.roll_deg),pitch:finite(attitude?.pitch_deg),heading:yaw===null?null:((yaw%360)+360)%360,
    airspeed:finite(air.airspeed_mps),groundspeed:finite(air.groundspeed_mps),
    // The height a pilot would read: what the vehicle calls its altitude, or the fix's.
    altitude:finite(air.altitude_m)??finite(gps?.altitude_m),
    height:finite(navigation.relative_altitude_m)??finite(state?.gps_height_above_start_m),
    climb,climbShare:climb===null?null:clamp(climb/CLIMB_FULL_SCALE_MPS,-1,1),
    rotors:['FL','FR','RL','RR'].map(rotor),tilt:{L:tilt('L'),R:tilt('R')},
    surfaces:['aileron_l','aileron_r','ruddervator_l','ruddervator_r'].map(surface),
    battery:{volts:finite(power.battery_v),amps:finite(power.battery_a),percent:finite(power.battery_pct)},
    gps:gps?{latitude:gps.latitude_deg,longitude:gps.longitude_deg,satellites:finite(navigation.gps_satellites),fresh:live('gps')}:null,
  };
}

// The streams being heard, busiest first, each with how full its bar is drawn (50 Hz fills it).
export function streamBars(state,limit=6){
  const groups=state?.vehicle?.groups;
  const rows=groups?Object.entries(groups).map(([name,group])=>({name,hz:group.hz,status:group.status}))
    :Object.entries(state?.sensors??{}).map(([name,sensor])=>({name:{attitude:'자세',acceleration:'가속도',gps:'GPS'}[name]??name,
      hz:null,status:sensor.status}));
  return rows.sort((a,b)=>(b.hz??0)-(a.hz??0)||a.name.localeCompare(b.name)).slice(0,limit)
    .map(row=>({...row,share:row.status!=='receiving'?0:row.hz===null?1:clamp(row.hz/50,.06,1)}));
}

// How many messages arrived between two readings, kept as the last `size` counts: the
// little trace beside the link that moves only when something is actually arriving.
export function arrivals(history,previous,state,size=32){
  const before=previous?.count,now=state?.count;
  const same=previous&&state&&previous.session_id===state.session_id;
  const arrived=same&&Number.isFinite(before)&&Number.isFinite(now)&&now>=before?now-before:0;
  return [...history,arrived].slice(-size);
}

// Which model to draw: the one the receiver was started with, else the KP-2A.
export function monitoredAsset(assets,state){
  const usable=(assets??[]).filter(asset=>asset.kind==='aircraft'&&asset.uri?.startsWith('/visual-assets/'));
  return usable.find(asset=>asset.asset_id===state?.asset_id)??usable.find(asset=>asset.asset_id==='kp2a')??usable[0]??null;
}

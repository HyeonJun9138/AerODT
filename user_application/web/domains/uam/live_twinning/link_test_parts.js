// The parts of an airframe the link test puts a reading beside, and what each reading says.
//
// `anchor` is where a part is in the flight model's own axes (x forward, y up, z right,
// metres as authored). The KP-2A's were read off flight_kp2a_batched_model.glb on
// 2026-11-19: the tilt hinge of each front rotor, the hub of each rear rotor and the
// middle of each control surface are the origins and bounding boxes of its named nodes.
// What belongs to the airframe as a whole (attitude, GPS, air data, power) has no place
// on it to point at, so it is listed under the aircraft without a line.

const number=(value,digits=0)=>Number.isFinite(value)?value.toLocaleString('ko-KR',{minimumFractionDigits:digits,maximumFractionDigits:digits}):'—';
const signed=(value,digits=1)=>Number.isFinite(value)?`${value>0?'+':''}${value.toFixed(digits)}`:'—';
const known=(...values)=>values.some(value=>value!==null&&value!==undefined);

export const GROUP_TITLES={propulsion:'추진',surfaces:'조종면',airframe:'기체'};
const WHOLE=[
  {id:'imu',label:'자세 롤 / 피치 / 요',body:'imu',group:'airframe'},
  {id:'gps',label:'GPS',body:'gps',group:'airframe'},
  {id:'air',label:'대기 자료',body:'air',group:'airframe'},
  {id:'power',label:'전원',body:'power',group:'airframe'},
];
const KP2A=[
  {id:'rotor_fl',label:'전방 좌 로터',rotor:'FL',tilt:'L',group:'propulsion',side:'left',anchor:[2.147,1.86,-1.624]},
  {id:'rotor_rl',label:'후방 좌 로터',rotor:'RL',group:'propulsion',side:'left',anchor:[-1.263,1.9,-1.624]},
  {id:'aileron_l',label:'좌 에일러론',surface:'aileron_l',group:'surfaces',side:'left',anchor:[.256,1.605,-2.798]},
  {id:'ruddervator_l',label:'좌 러더베이터',surface:'ruddervator_l',group:'surfaces',side:'left',anchor:[-2.268,2.249,-.549]},
  {id:'rotor_fr',label:'전방 우 로터',rotor:'FR',tilt:'R',group:'propulsion',side:'right',anchor:[2.147,1.86,1.627]},
  {id:'rotor_rr',label:'후방 우 로터',rotor:'RR',group:'propulsion',side:'right',anchor:[-1.263,1.9,1.627]},
  {id:'aileron_r',label:'우 에일러론',surface:'aileron_r',group:'surfaces',side:'right',anchor:[.256,1.605,2.801]},
  {id:'ruddervator_r',label:'우 러더베이터',surface:'ruddervator_r',group:'surfaces',side:'right',anchor:[-2.268,2.249,.551]},
  ...WHOLE,
];
// Which node of the model each reported surface moves.
export const SURFACE_NODES={
  kp2a:{aileron_l:'KP2_control_surface_0',aileron_r:'KP2_control_surface_3',ruddervator_l:'KP2_control_surface_2',ruddervator_r:'KP2_control_surface_1'},
};
// The JSON sender reports the airframe as a whole; MAVLink also reports its parts.
const REPORTED={jsonl_tcp:new Set(['imu','gps']),mavlink_udp:null};

export function partsOf(assetId,transport='jsonl_tcp'){
  const all=assetId==='kp2a'?KP2A:WHOLE,reported=REPORTED[transport]??null;
  return reported?all.filter(part=>reported.has(part.id)):all;
}

// How the readings are set out: the parts of each side of the airframe in a column on
// that side, grouped under a heading, and what belongs to the whole airframe in a row.
export function layoutOf(parts){
  const column=side=>Object.keys(GROUP_TITLES).map(group=>({id:group,title:GROUP_TITLES[group],
    parts:parts.filter(part=>part.side===side&&part.group===group)})).filter(group=>group.parts.length);
  return {left:column('left'),right:column('right'),whole:parts.filter(part=>!part.side)};
}

// Which way the airframe is seen: from behind its left is on the left of the stage, from
// ahead it is on the right, and the columns change sides with it. `before` is kept until
// the two sides have clearly passed each other, so the columns do not flicker when the
// airframe is seen end on.
export function facingOf(points,parts,before='behind',margin=24){
  const side=new Map(parts.map(part=>[part.id,part.side])),sums={left:[0,0],right:[0,0]};
  for(const point of points){const held=sums[side.get(point.id)];if(held){held[0]+=point.x;held[1]++;}}
  if(!sums.left[1]||!sums.right[1])return before;
  const apart=sums.right[0]/sums.right[1]-sums.left[0]/sums.left[1];
  return apart>margin?'behind':apart<-margin?'ahead':before;
}

// What stands beside a part: its figure and unit, a second line, and whether it is arriving.
export function partReading(part,state){
  const vehicle=state?.vehicle,sensors=state?.sensors??{};
  if(part.rotor){
    const rotor=vehicle?.rotors?.find(item=>item.id===part.rotor),tilt=part.tilt?vehicle?.tilt?.find(item=>item.id===part.tilt):null;
    const has=known(rotor?.rpm,rotor?.command_pct,tilt?.deg);
    const second=[part.tilt?`틸트 ${number(tilt?.deg,0)}°`:null,`출력 ${number(rotor?.command_pct,0)} %`,
      Number.isFinite(rotor?.current_a)&&rotor.current_a>0?`${number(rotor.current_a,1)} A`:null].filter(Boolean).join(', ');
    return {figure:number(rotor?.rpm),unit:'rpm',note:second,state:has?'receiving':'idle'};
  }
  if(part.surface){
    const surface=vehicle?.surfaces?.find(item=>item.id===part.surface);
    return {figure:signed(surface?.deg),unit:'°',note:Number.isFinite(surface?.output_us)?`${surface.output_us} µs`:'출력 없음',state:known(surface?.deg)?'receiving':'idle'};
  }
  if(part.body==='imu'){
    const a=state?.attitude,g=state?.acceleration,status=sensors.attitude?.status==='receiving'||sensors.acceleration?.status==='receiving';
    return {figure:a?`${signed(a.roll_deg,0)}° ${signed(a.pitch_deg,0)}° ${signed(a.yaw_deg,0)}°`:'—',unit:'',
      note:g?`가속 ${signed(g.x_mps2)} ${signed(g.y_mps2)} ${signed(g.z_mps2)} m/s²`:'가속도 없음',
      state:status?'receiving':a||g?'stale':'idle'};
  }
  if(part.body==='gps'){
    const gps=state?.gps,navigation=vehicle?.navigation??{};
    return {figure:gps?`${gps.latitude_deg.toFixed(4)}, ${gps.longitude_deg.toFixed(4)}`:'—',unit:'',
      note:[`고도 ${number(gps?.altitude_m,1)} m`,Number.isFinite(navigation.gps_satellites)?`위성 ${navigation.gps_satellites}`:null].filter(Boolean).join(', '),
      state:sensors.gps?.status==='receiving'?'receiving':gps?'stale':'idle'};
  }
  if(part.body==='air'){
    const air=vehicle?.air??{};
    return {figure:number(air.airspeed_mps,1),unit:'m/s',note:`상승 ${signed(air.climb_mps)} m/s, 고도 ${number(air.altitude_m,0)} m`,
      state:known(air.airspeed_mps,air.climb_mps)?'receiving':'idle'};
  }
  const power=vehicle?.power??{};
  return {figure:number(power.battery_v,1),unit:'V',note:`${number(power.battery_a,1)} A, ${number(power.battery_pct,0)} %`,
    state:known(power.battery_v,power.battery_a,power.battery_pct)?'receiving':'idle'};
}

// Where the receiver stands, as the one short word of the page's status chip and its tone.
// The receiver's own wording (statusLabel) says the same in longer words for its dialog.
export function receiverStatus(state){
  if(!state)return {text:'확인 중',tone:'idle'};
  if(!state.enabled)return {text:'수신 꺼짐',tone:'idle'};
  if(!state.connected)return {text:'연결 대기',tone:'caution'};
  const statuses=state.sensors?Object.values(state.sensors).map(sensor=>sensor.status):[state.status];
  if(statuses.includes('receiving'))
    // A rate that rounds to nothing (one message in the last two seconds) is not said as 0 Hz beside 수신 중.
    return {text:state.receive_hz>=.5?`수신 중 ${state.receive_hz.toFixed(0)} Hz`:'수신 중',tone:'ok'};
  if(statuses.includes('stale'))return {text:'수신 중단',tone:'caution'};
  return {text:'센서 대기',tone:'caution'};
}

// The scale of a sixty-second chart: the largest magnitude of what was received, never under
// one; null while nothing has been. The receiver draws its charts to the same scale.
export function chartExtent(history,name){
  const rows=(history?.rows??[]).filter(row=>Array.isArray(row[name])&&row[name].every(Number.isFinite));
  return rows.length?Math.max(1,...rows.flatMap(row=>row[name].map(Math.abs))):null;
}

// Every stream the receiver is hearing, for the list beside the aircraft.
const SENSOR_NAMES={attitude:'자세',acceleration:'가속도',gps:'GPS'};
export function streamRows(state){
  const groups=state?.vehicle?.groups;
  if(groups)return Object.entries(groups).sort(([a],[b])=>a.localeCompare(b)).map(([name,group])=>({name,status:group.status,
    rate:`${group.hz.toFixed(group.hz<10?1:0)} Hz`,age:`${group.age_seconds.toFixed(1)} s`,count:group.count}));
  return Object.entries(SENSOR_NAMES).map(([id,name])=>{
    const sensor=state?.sensors?.[id];
    return {name,status:sensor?.status??'waiting',rate:'',age:Number.isFinite(sensor?.age_seconds)?`${sensor.age_seconds.toFixed(1)} s`:'—',count:null};
  });
}
// What the vehicle says of itself as a whole, when it says it.
const VTOL_STATES={1:'고정익으로 천이 중',2:'회전익으로 천이 중',3:'회전익',4:'고정익'};
const LANDED_STATES={1:'지상',2:'비행 중',3:'이륙 중',4:'착륙 중'};
export function systemFacts(state){
  const system=state?.vehicle?.system;
  if(!system)return [];
  return [['시동',system.armed===true?'걸림':system.armed===false?'꺼짐':null],['비행 형태',VTOL_STATES[system.vtol_state]??null],
    ['착지 상태',LANDED_STATES[system.landed_state]??null],['처리 부하',Number.isFinite(system.load_pct)?`${system.load_pct.toFixed(0)} %`:null]]
    .filter(([,value])=>value!==null);
}

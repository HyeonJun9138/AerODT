// Read-only presentation. Attitude/RPM do not reconstruct a pilot's command.
const finite=Number.isFinite;
const bounded=(x,max=1)=>Math.max(-max,Math.min(max,finite(x)?x:0));
// The ground page of a planned flight, off its plan: nobody reports to it, and nothing in it is missing for that.
// `cabin` is the boarding or the alighting under way as the map draws it ({phase, active, open, seats}).
export function plannedGround(plan,sample={},cabin=null){
 const stage=sample.stage,end=['gate_in','charge'].includes(stage)?plan?.arrival:plan?.departure;
 const phase=sample.kind==='air'?'airborne':cabin?.active?cabin.phase:['gate_in','gate_out'].includes(stage)?'taxi':stage==='charge'?'charging':'parked';
 const place=[end?.gate&&`주기장 ${end.gate}`,end?.fato&&`FATO ${end.fato}`].filter(Boolean).join(' / ');
 return {phase,readOnly:true,available:false,step:{boarding:1,alighting:1,charging:3}[phase],
  door_state:cabin?.open>0?cabin.open<1?'MOVING':'OPEN':'CLOSED',charger_state:phase==='charging'?'CONNECTED':'STANDBY',
  passengers_remaining:cabin?.seats??plan?.vehicle?.passengers,reason:place||'계획 비행',airborne_reason:'비행 중, 착륙 뒤 지상 절차'};
}
// The ground speed and the climb of a flight that is played back, off its own track: its recorded speed is along the path,
// and says nothing of the ground covered in a climb. `last` is what this returned before; a jump along the flight starts afresh.
export function trackSpeed(last,sample={}){
 const {latitude,longitude,altitude_m}=sample.position??{},time_s=sample.time_s;
 if(![latitude,longitude,time_s].every(finite))return null;
 const dt=last?time_s-last.time_s:0;
 if(last&&dt>=0&&dt<.2)return last;
 const on=last&&dt>0&&dt<5,climb=on&&finite(altitude_m)&&finite(last.altitude_m)?(altitude_m-last.altitude_m)/dt:undefined;
 const speed=on?Math.hypot(latitude-last.latitude,(longitude-last.longitude)*Math.cos(latitude*Math.PI/180))*111320/dt:undefined;
 return {time_s,latitude,longitude,altitude_m,speed,climb};
}
const id=x=>String(x??'').replace(/^(scenario|physical):/,'');
export function observedCockpit(entity={},sample={},detail=null,fullRpm=null){
 const state=id(detail?.state?.aircraft_id)===id(entity.entity_id)&&entity.entity_id?detail.state:{};
 const value=k=>finite(sample[k])?sample[k]:finite(entity[k])?entity[k]:null;
 const rotor=value('rotor_radps'),flow=state.passenger_flow,energy=state.energy??{};
 const flight=entity.flight_phase??state.phase;
 const airborne=['gate_out','gate_in','parked','charge'].includes(flight)?false:state.airborne===true||['takeoff','climb','cruise','holding','hold','hold_exit','hold_return','descent','approach','landing'].includes(flight);
 const charge=entity.charge_state??energy.charge_state;
 const phase=airborne?'airborne':flow?.phase==='boarding'?'boarding':flow?.phase==='alighting'?'alighting':
  ['connecting','charging','complete'].includes(charge)?charge:['gate_in','gate_out'].includes(flight)?'taxi':flight==='parked'?'parked':'unknown';
 const passengers=finite(flow?.on_board)?flow.on_board:finite(state.on_board)?state.on_board:null;
 return {
  // Fixed display ranges only: 30 degrees of bank/pitch, and the rotor speed of this
  // aircraft at full power (cockpit_airframes.js), 600 rad/s for one that is not listed.
  // They are not calibrated control travel, engine limits or control commands.
  controls:{enabled:false,source:'observation',throttle:rotor===null?null:Math.max(0,bounded(rotor/(fullRpm>0?fullRpm*Math.PI/30:600))),roll:bounded(value('roll_deg')/30),pitch:bounded(value('pitch_deg')/30),yaw:0},
  telemetry:{battery_pct:finite(entity.battery_pct)?entity.battery_pct:state.battery_pct,passengers},
  ground:{phase,readOnly:true,available:false,passengers_remaining:passengers,
   door_state:state.door_state??'미수신',charger_state:airborne?'NOT IN USE':({connecting:'CONNECTING',charging:'CONNECTED',complete:'COMPLETE',idle:'STANDBY',disconnected:'DISCONNECTED'})[charge]??'미수신',
   reason:'자동 운항, 조작부는 자세/로터 연동 표시, 실제 조종 입력 아님'},
 };
}

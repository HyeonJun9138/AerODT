// Map and hover labels stay short; detailed selection retains the full name.
export function mapEntityName(entity) {
  const id=entity.entity_id || '';
  if(entity.source==='scenario' && id.startsWith('scenario:'))return id.slice('scenario:'.length);
  return entity.name || id;
}

// Use the published mission phase, never infer flight intent from speed/tilt.
const UAM_PHASES={parked:'주기',gate_out:'지상 이동 (출발)',takeoff:'이륙',climb:'상승',
  cruise:'순항',descent:'접근',hold_exit:'체공 진입',hold:'체공',hold_return:'접근 재개',
  landing:'착륙',gate_in:'지상 이동 (도착)',charge:'충전'};
// Every word the status line can be, for whatever draws it apart from the name (entity_nameplates.js).
const CARRIER_PHASES={approach:'KADA 장비 접근',engage:'스키드 결합',lift:'기체 인양',loaded:'KADA 지상 이송',
  secured:'스키드 체결 · 승객 탑승',lower:'기체 내림',release:'스키드 분리',clear:'KADA 장비 복귀'};
export const UAM_STATUS_WORDS=new Set([...Object.values(UAM_PHASES),...Object.values(CARRIER_PHASES),'항로 비행','충전 완료','충전 중','지상 대기','지상 이동 감속']);
export function uamPhaseName(phase,state={}) {
  if(phase==='cruise'&&state.source==='scenario')return '항로 비행';
  if(phase==='parked'&&state.charging_connection)return state.charging_connection.state==='complete'?'충전 완료':'충전 중';
  if(['parked','gate_out','gate_in','charge'].includes(phase)){
    if(state.ground_waiting===true)return '지상 대기';
    const handling=CARRIER_PHASES[state.skid_carrier?.phase];
    if(handling)return handling;
    if(state.ground_action==='ground_wait')return '지상 이동 감속';
  }
  return UAM_PHASES[phase]??'';
}
export function composeAircraftLabel(name,status,{labels=true,status:showStatus=true}={}) {
  return [labels?name:'',showStatus?status:''].filter(Boolean).join('\n');
}
export function mapEntityLabel(entity,options={}) {
  const name=mapEntityName(entity);
  if(entity.kind!=='uam')return options.labels===false?'':name;
  return composeAircraftLabel(name,uamPhaseName(entity.flight_phase,entity),options);
}

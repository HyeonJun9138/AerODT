// The manual VehicleTwin connection owns the procedure. Never run a second clock in the controls.
import {updateReadout as write, updateField as field} from '../../../../platform/web/dom_builder.js';

const STAGES = {
  carrier:['지상 이동장비','Skid carrier'],
  gate:['게이트 대기','At gate'], boarding:['탑승 중','Boarding'], boarded:['탑승 완료','Boarded'],
  taxi_out:['출발 지상 이동','Taxi out'], departure:['이륙 준비','Ready for takeoff'],
  settling:['착륙 후 정지','Stopping'], arrival:['착륙 완료','Landed'], away:['FATO 외부','Off pad'],
  taxi_in:['도착 지상 이동','Taxi in'], unload:['하차 대기','At gate'], alighting:['하차 중','Disembarking'],
  service:['지상 지원','Ground service'], charging:['충전 중','Charging'], charged:['충전 완료','Charged'],
  requested:['충전 요청 접수','Request received'],
};
const HANDLING = {
  secured:['스키드 체결 완료','Skids secured'],
  approach:['장비 접근 중','Approaching'], engage:['스키드 결합 중','Engaging skids'], lift:['기체 인양 중','Lifting'],
  loaded:['이송 준비 완료','Ready to move'], lower:['기체 내림','Lowering'], release:['스키드 분리 중','Releasing'],
  clear:['장비 이격 중','Clearing aircraft'],
};

export function gateTakeoff(state) {
  const g = state.ground_service, stage = g?.stage;
  if (!stage || stage === 'departure' || stage === 'away') return true;
  // Servers without a published stop radius still require an explicit dock.
  return stage === 'taxi_out' && !g.carrier && g.drive?.dock_radius_m > 0 &&
    g.drive.can_dock === true && state.grounded && state.phase === 'ready' && !state.paused;
}

export function gateSetup(studio, gate) {
  const t = (...pair) => studio.text(...pair);
  const row = studio.el('label','drs-row drs-gate-setup');
  row.append(studio.el('strong',null,t('출발 게이트 ', 'Gate ') + gate.gate));
  if (['kp2a_v04','kp2a'].includes(studio.modelId) && gate.seats) {
    const select = studio.panel.passengers = studio.el('select','adt-select adt-select--s');
    select.setAttribute('aria-label', t('탑승 인원','Passengers'));
    for (let i=0; i<=gate.seats; i++) {
      const option = studio.el('option',null,i ? t('승객 '+i+'명',i+(i===1?' passenger':' passengers')) : t('승객 없음','No passengers'));
      option.value = String(i);
      select.append(option);
    }
    select.value = String(Math.min(2,gate.seats));
    row.append(select);
  } else row.append(studio.el('span',null,t('무인 비행','Uncrewed')));
  return row;
}

export function gatePanel(studio) {
  const el = (...args) => studio.el(...args);
  const root = el('section','drs-gate'), head = el('div','drs-row');
  const route = el('strong'), load = el('span'), detail = el('small','drs-pilot-hint');
  const progress = el('progress');
  progress.max = 1;
  progress.setAttribute('aria-label', studio.text('지상 절차 진행률','Ground operation progress'));
  head.append(route,load);
  head.setAttribute('aria-live','polite');
  const command = primary => {
    const button = studio.button('', () => {
      if (studio.running && !button.disabled && !button.hidden && button.dataset.stage === studio.state.ground_service?.stage) {
        studio.action('ground', button.dataset.operation);
      }
    },'adt-btn' + (primary?' adt-btn--primary':''));
    button.hidden = true;
    return button;
  };
  const main = command(true), second = command(false);
  second.dataset.sound = 'ui.tick';
  root.append(head,detail,progress,main,second);
  root.hidden = true;
  return {root,route,load,detail,progress,main,second};
}

export function paintGate(studio,state) {
  const p = studio.panel, ui = p.gate;
  if (!ui) return;
  const g = state.ground_service;
  const active = state.phase === 'ready' && Boolean(STAGES[g?.stage]);
  const t = (...pair) => studio.text(...pair);
  const held = active && !gateTakeoff(state);
  field(ui.root,'hidden',!active);
  field(p.pilotPad,'hidden',active && !g?.drive);
  field(p.vtolControls,'hidden',active || !studio.model.cruise_supported);
  field(p.takeoff,'hidden',held);
  field(p.return,'hidden',active);
  field(p.mainActions,'hidden',held);
  if (!active) return;
  const {stage,gate,fato,passengers,on_board,charger} = g;
  const carrier = g.carrier;
  const handling = stage === 'carrier' && HANDLING[carrier?.phase];
  if (!state.paused) write(p.phase,t(...(handling || STAGES[stage])));
  const charging = ['charging','charged','requested','service'].includes(stage);
  const moving = stage === 'taxi_out' || stage === 'taxi_in';
  const reverse = stage === 'taxi_in' || stage === 'arrival';
  const target = t('게이트 ','Gate ') + gate, pad = 'FATO '+(fato??'');
  write(ui.route,handling ? t('KADA 지상 이동장비','KADA skid carrier') : charging && charger ? target+' · '+charger : stage==='away' ? t('재이륙 가능','Takeoff available') :
    reverse ? pad+' → '+gate : ['gate','boarded','taxi_out'].includes(stage) ? target+' → '+fato :
    ['departure','settling'].includes(stage) ? pad : target);
  write(ui.load, handling ? Math.round(carrier.lift_m*1000)+' mm' : charging ? state.battery_pct.toFixed(2)+'%' : passengers ?
    t('탑승 '+on_board+' / '+passengers+'명',on_board+' / '+passengers+' aboard') : t('승객 없음','No passengers'));
  const remaining = Math.ceil(Math.max(0,g.duration_s - (state.time_s - g.start_s)));
  const timed = g.duration_s > 0;
  field(ui.progress,'hidden',!timed && !charging);
  if (!ui.progress.hidden) field(ui.progress,'value',charging ? state.battery_pct / 100 :
    Math.min(1,Math.max(0,(state.time_s - g.start_s)/g.duration_s)));
  let note = '', primary, secondary;
  const call = ['call_carrier','지상 이동장비 호출','Call carrier'];
  const toGate = ['taxi_in','게이트로 직접 조종','Drive to gate'];
  const toPad = ['taxi_out','FATO로 직접 조종','Drive to FATO'];
  switch(stage) {
    case 'carrier':
      if (carrier.phase==='secured') {
        primary = ['board','승객 탑승','Board passengers'];
        note = t('지면에서 체결했습니다. 탑승이 끝나면 기체를 인양합니다.','Secured on the ground. Lifting starts after boarding.');
      } else if (carrier.phase==='loaded') {
        primary = carrier.inbound ? toGate : toPad;
        note = t('인양 완료. 직접 조종을 선택한 뒤 방향키나 스틱을 움직이세요.','Lift complete. Select Drive and use arrows or sticks.');
      } else {
        const moving=carrier.phase==='approach' || carrier.phase==='clear';
        const range=moving ? Math.hypot(carrier.north_m,carrier.east_m).toFixed(1)+' m · ' : '';
        note = carrier.equipment + ' · ' + range + t(remaining+'초 남음',remaining+' s left');
      }
      break;
    case 'gate':
      if (carrier) {
        primary = call;
        note = passengers ? t('탑승 전 장비를 호출해 스키드를 체결하세요.','Call the carrier to secure the skids before boarding.') :
          t('장비가 접근해 기체를 인양합니다.','The carrier will approach and lift the aircraft.');
        break;
      }
      if (passengers) {
        primary = ['board','승객 탑승','Board passengers'];
        note = t('탑승이 끝나면 FATO로 이동할 수 있습니다.','Board passengers before taxiing to the FATO.');
        break;
      }
      // An empty aircraft needs no boarding command.
    case 'boarded':
      primary = carrier ? call : toPad;
      note = carrier ? t('KADA 지상 이동장비가 스키드를 들어 올립니다.','The KADA carrier will lift the skids.') :
        t('직접 운전해 이륙 위치와 방향을 정하세요.','Drive to your chosen takeoff position and heading.');
      break;
    case 'taxi_out': case 'taxi_in': {
      const d = g.drive;
      if (!d) break;
      const turn = (d.bearing_deg - state.heading_deg + 540) % 360 - 180;
      const direction = Math.abs(turn)<6 ? '↑' : Math.abs(turn)>165 ? '↓' : turn<0 ? '↶' : '↷';
      const goal = reverse ? gate : fato;
      const distance = d.remaining_m.toFixed(1)+' m';
      const heading=t('기수 ','HDG ')+(Math.round(state.heading_deg)%360)+'°';
      const radius = d.dock_radius_m ?? 2;
      if (d.can_dock) {
        const direct = gateTakeoff(state);
        const ready = direct ? t('이륙 가능','Ready for takeoff') :
          carrier ? t('장비 분리 가능','Release carrier') : t('주차 가능','Ready to park');
        note = goal+' · '+heading+' · '+ready;
        if (direct) secondary = ['dock','주차 완료','Finish parking'];
        else primary = carrier ? ['dock','장비 분리','Release carrier'] : ['dock','주차 완료','Finish parking'];
      } else if (d.remaining_m <= radius) {
        note = goal+' · '+distance+' · '+t('조종을 놓고 정지하세요','Release controls to stop');
      } else {
        note = d.blocked ? t('유도로 경계 · 반대로 이동하세요','Taxiway edge · reverse') :
          goal+' · '+distance+' · '+direction+' '+Math.round(d.bearing_deg)+'° · '+d.speed_mps.toFixed(1)+' m/s';
      }
      break;
    }
    case 'departure':
      note = t('이륙 버튼 또는 스페이스 키로 이륙하세요.','Select Take off or press Space.');
      secondary = carrier ? ['call_carrier','게이트 복귀 장비 호출','Call for gate return'] : ['taxi_in','게이트 복귀','Back to gate'];
      break;
    case 'arrival':
      primary = carrier ? call : toGate;
      if (carrier) note = t('게이트 이동을 위해 KADA 장비를 호출하세요.','Call the KADA carrier to return to the gate.');
      break;
    case 'unload': primary = ['alight','승객 하차','Disembark']; break;
    case 'service':
      primary = ['next','다음 비행 준비','Prepare next flight'];
      if (charger) {secondary = primary; primary = ['charge','충전 요청','Request charging'];}
      break;
    case 'requested':
      note = t('KFDS는 요청만 접수하며 배터리 잔량은 변경하지 않습니다.','KFDS accepts the request only. Charge level is unchanged.');
      secondary = ['disconnect','요청 종료','Close request'];
      break;
    case 'charging': case 'charged':
      primary = ['disconnect',stage==='charged'?'충전기 분리':'충전 중지 및 분리','Disconnect charger'];
      break;
    case 'settling': note = t('기체가 정지하면 착륙 위치를 확인합니다.','Checking the landing area once stopped.'); break;
    case 'away': note = t('게이트 이용은 운용 중인 버티포트의 FATO에 착륙하세요.','Land on an active vertiport FATO for gate service.'); break;
    default:
      note = (moving ? Math.hypot(state.north_mps,state.east_mps).toFixed(1)+' m/s · ' : '') +
        t(remaining+'초 남음',remaining+' s left');
  }
  if (carrier?.phase==='clear' && !handling) {
    // The rig is still moving home. Only another dispatch has to wait.
    if (primary?.[0]==='call_carrier') primary=null;
    if (secondary?.[0]==='call_carrier') secondary=null;
    if (stage==='departure') note=t('이륙 가능 · 장비 자동 복귀 중','Ready for takeoff · Carrier returning');
    else if (stage==='gate' || stage==='arrival') note=t('장비 자동 복귀 후 다시 호출할 수 있습니다.','Call again when the carrier is back.');
  }
  // Never present a timed tow on an older connection as a manual command.
  if (studio.legacyTow && [primary,secondary].some(op=>op?.[0]==='taxi_out' || op?.[0]==='taxi_in')) {
    primary=secondary=null;
    note=t('직접 운전은 서버 갱신 후 다시 접속하면 사용할 수 있습니다.',
      'Reconnect after the server update to drive manually.');
  }
  field(ui.detail,'hidden',!note);
  write(ui.detail,note);
  for (const [button,op] of [[ui.main,primary],[ui.second,secondary]]) {
    field(button,'hidden',!op);
    if (!op) continue;
    field(button.dataset,'operation',op[0]);
    field(button.dataset,'stage',stage);
    write(button,t(op[1],op[2]));
    field(button,'disabled',state.paused);
  }
}

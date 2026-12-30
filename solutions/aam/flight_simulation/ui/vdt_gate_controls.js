// The ground procedure of an air taxi between its stand and the FATO, as the strip of the flight room says it: the word over
// the strip, the one next step and at most one more. The connection owns the procedure; never run a second clock here.

// Also the words of the lower glass in the cockpit (seat_reports.js).
export const STAGES = {
  carrier:['지상 이동장비','Skid carrier'],
  gate:['주기장 대기','On stand'], boarding:['탑승 중','Boarding'], boarded:['탑승 완료','Boarded'],
  taxi_out:['유도로 이동 중','Taxiing out'], departure:['이륙 준비','Ready for takeoff'],
  settling:['착륙 후 정지','Stopping'], arrival:['착륙 완료','Landed'], away:['FATO 외부','Off pad'],
  taxi_in:['유도로 이동 중','Taxiing in'], unload:['하차 대기','On stand'], alighting:['하차 중','Disembarking'],
  service:['지상 지원','Ground service'], charging:['충전 중','Charging'], charged:['충전 완료','Charged'],
  requested:['충전 요청 접수','Request received'],
};
const HANDLING = {
  secured:['스키드 체결 완료','Skids secured'],
  approach:['장비 접근 중','Carrier approaching'], engage:['스키드 결합 중','Engaging skids'], lift:['기체 인양 중','Lifting'],
  loaded:['이송 준비 완료','Ready to move'], lower:['기체 내림','Lowering'], release:['스키드 분리 중','Releasing'],
  clear:['장비 이격 중','Carrier clearing'],
};
// What the buttons say: [the operation the connection knows, its icon, Korean, English].
const OPERATIONS = {
  board:['board','people','승객 탑승','Board passengers'], alight:['alight','people','승객 하차','Disembark'],
  call:['call_carrier','pad','이동장비 호출','Call carrier'], out:['taxi_out','taxiway','FATO로 이동','Taxi to FATO'],
  in:['taxi_in','taxiway','주기장으로 이동','Taxi to stand'], hold:['dock','pad','위치 확정','Hold here'],
  park:['dock','stand','주기 완료','Finish parking'], release:['dock','pad','장비 분리','Release carrier'],
  charge:['charge','battery','충전 요청','Request charging'], next:['next','forward','다음 비행 준비','Prepare next flight'],
  stop:['disconnect','battery','충전 중지','Stop charging'], unplug:['disconnect','battery','충전기 분리','Disconnect charger'],
  close:['disconnect','battery','요청 종료','Close request'],
  // Shown while the procedure runs up to it, never sent: the aircraft itself takes off (drone_studio.js takeoffOrLand).
  takeoff:['takeoff','arrow','이륙','Take off'],
};

export function gateTakeoff(state) {
  const g = state.ground_service, stage = g?.stage;
  if (!stage || stage === 'departure' || stage === 'away') return true;
  // Servers without a published stop radius still require an explicit dock.
  return stage === 'taxi_out' && !g.carrier && g.drive?.dock_radius_m > 0 &&
    g.drive.can_dock === true && state.grounded && state.phase === 'ready' && !state.paused;
}

// Null while the aircraft is not in the procedure. Else {stage, word: [ko, en], tone, share, next, more}: a step is
// {operation, icon, ko, en, waits} and `waits` says that it is not to be pressed yet.
export function gateSteps(state, {legacyTow = false} = {}) {
  const g = state.ground_service, stage = g?.stage;
  if (state.phase !== 'ready' || !STAGES[stage]) return null;
  const {gate, fato, passengers = 0, on_board = 0, charger, carrier, drive} = g;
  const step = (id, waits = false) => ({operation: OPERATIONS[id][0], icon: OPERATIONS[id][1], ko: OPERATIONS[id][2], en: OPERATIONS[id][3], waits});
  const handling = stage === 'carrier' && HANDLING[carrier?.phase];
  const [ko, en] = handling || STAGES[stage], pad = 'FATO ' + (fato ?? '');
  const clearing = carrier?.phase === 'clear' && !handling;
  const left = Math.ceil(Math.max(0, g.duration_s - (state.time_s - g.start_s)));
  let word = [ko, en], tone = 'info', next = null, more = null;
  let share = g.duration_s > 0 ? Math.min(1, Math.max(0, (state.time_s - g.start_s) / g.duration_s)) : null;
  const say = (korean, english) => {word = [ko + ', ' + korean, en + ', ' + english];};
  const timed = () => {if (g.duration_s > 0) say(left + '초 남음', left + ' s left');};
  const stand = () => say('주기장 ' + gate, 'stand ' + gate);
  switch (stage) {
    case 'carrier':
      if (carrier.phase === 'secured') next = step('board');
      else if (carrier.phase === 'loaded') next = step(carrier.inbound ? 'in' : 'out');
      else {next = step('call', true); timed();}
      break;
    case 'gate':
      word = ['주기장 ' + gate + ' 대기', 'On stand ' + gate];
      next = step(carrier ? 'call' : passengers ? 'board' : 'out');
      break;
    case 'boarding':
      next = step('board', true);
      say(on_board + ' / ' + passengers + '명', on_board + ' / ' + passengers + ' aboard');
      break;
    case 'boarded': next = step(carrier ? 'call' : 'out'); break;
    case 'taxi_out': case 'taxi_in': {
      const reverse = stage === 'taxi_in', goal = reverse ? '주기장 ' + gate : pad, goalEn = reverse ? 'stand ' + gate : pad;
      next = step(reverse ? 'park' : carrier ? 'release' : 'takeoff', true);
      if (!drive) {timed(); break;}
      const turn = (drive.bearing_deg - state.heading_deg + 540) % 360 - 180;
      const toward = Math.abs(turn) < 6 ? '↑' : Math.abs(turn) > 165 ? '↓' : turn < 0 ? '↶' : '↷';
      if (drive.can_dock) {
        if (gateTakeoff(state)) {next = step('takeoff'); more = step('hold');}
        else next = step(carrier ? 'release' : reverse ? 'park' : 'hold');
        word = [goal + ' 도착', 'At ' + goalEn];
      } else if (drive.remaining_m <= (drive.dock_radius_m ?? 2)) word = [goal + ', 조종 놓고 정지', goalEn + ', release controls to stop'];
      else if (drive.blocked) {word = ['유도로 경계, 반대로 이동', 'Taxiway edge, reverse']; tone = 'caution';}
      else {
        const far = drive.remaining_m.toFixed(0) + ' m', way = toward + ' ' + Math.round(drive.bearing_deg) + '°';
        word = [goal + '까지 ' + far + ', ' + way, goalEn + ' in ' + far + ', ' + way];
      }
      break;
    }
    case 'departure':
      next = step('takeoff');
      more = clearing ? null : step(carrier ? 'call' : 'in');
      word = [pad + ', 이륙 준비', pad + ', ready for takeoff'];
      break;
    case 'settling': next = step(carrier ? 'call' : 'in', true); break;
    case 'arrival': next = step(carrier ? 'call' : 'in'); word = [pad + ' 착륙 완료', 'Landed on ' + pad]; break;
    case 'away': next = step('takeoff'); break;
    case 'unload': stand(); next = step('alight'); break;
    case 'alighting': next = step('alight', true); timed(); break;
    case 'service':
      stand();
      next = step(charger ? 'charge' : 'next');
      if (charger) more = step('next');
      break;
    case 'requested': next = step('close'); break;
    case 'charging': case 'charged':
      next = step(stage === 'charged' ? 'unplug' : 'stop');
      say(state.battery_pct.toFixed(1) + ' %', state.battery_pct.toFixed(1) + ' %'); share = state.battery_pct / 100;
      break;
    default: timed();
  }
  if (clearing) {
    // The carrier is still on its way home: only another call has to wait for it.
    if (next?.operation === 'call_carrier') {next.waits = true; word = ['이동장비 복귀 중', 'Carrier returning'];}
  }
  // A timed tow of an older connection is no command to drive by hand.
  if (legacyTow && [next, more].some(op => op?.operation === 'taxi_out' || op?.operation === 'taxi_in')) {
    next.waits = true; more = null; tone = 'caution';
    word = ['비행 서버 갱신 후 지상 이동 가능', 'Taxiing needs an updated flight server'];
  }
  return {stage, word, tone, share, next, more};
}

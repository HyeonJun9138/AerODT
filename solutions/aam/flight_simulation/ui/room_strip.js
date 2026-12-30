// What the strip of a flight room says at this moment: the word over it, the one blue next step, at most two more, and
// what is read. Only the flight's own report and the room's few states decide it; nothing here changes the flight.
// drone_studio.js hands the answer to shell/flight_strip.js with every repaint.
import {flightReadings, speedWord} from '../../../../platform/web/flight_readouts.js';
import {flownClock} from '../../../../platform/web/shell/flight_strip.js';
import {canResumeVdtLanding} from './drone_controls.js';
import {gateSteps} from './vdt_gate_controls.js';

export const PHASES = {
  ready: ['이륙 대기', 'Ready'], takeoff: ['이륙 중', 'Taking off'], flying: ['비행 중', 'Flying'],
  takeoff_roll: ['지상 이동 중', 'Ground roll'], landing_roll: ['착륙 활주 중', 'Landing roll'],
  landing: ['착륙 중', 'Landing'], return_climb: ['복귀 고도로 상승 중', 'Climbing to return'],
  return_travel: ['출발점 복귀 중', 'Returning'], return_descend: ['출발점 착륙 중', 'Landing at home'],
  collision: ['충돌', 'Collision'],
};
export const RETURN_PHASES = new Set(['landing', 'return_climb', 'return_travel', 'return_descend']);
// Why the runway aircraft may not begin its roll here (drone_flight.cpp departure_assist_block).
const ROLL_BLOCKS = {
  battery: ['배터리 부족', 'Battery too low'], short_runway: ['남은 활주로 부족', 'Too little runway left'],
  heading: ['활주로 방향 이탈', 'Not lined up with the runway'], off_runway: ['활주로 밖', 'Off the runway'],
};
const SPACE = {key: '스페이스', code: 'Space'};

// The flown time, the way over the ground and what the battery has left.
export function resultReadings(result, say) {
  const km = result.distance_m >= 1000;
  return {list: [{id: 'time', label: say('비행 시간', 'Flight time'), unit: ''}, {id: 'distance', label: say('비행 거리', 'Distance'), unit: km ? 'km' : 'm'},
    {id: 'left', label: say('남은 배터리', 'Battery left'), unit: '%'}],
  values: {time: {text: flownClock(result.time_s)}, distance: {text: km ? (result.distance_m / 1000).toFixed(1) : String(Math.round(result.distance_m))},
    left: {text: String(Math.round(result.battery_pct))}}};
}

export function liveReadings(room, state, say) {
  const [height, speed, battery] = flightReadings(state ? room.readout(state) : {}, say);
  return {list: [{id: 'height', label: height.level ? height.label : say('고도', 'Height'), unit: height.unit}, {id: 'speed', label: speed.label, unit: speed.unit},
    {id: 'heading', label: say('방향', 'Heading'), unit: '°'}, {id: 'battery', label: battery.label, unit: battery.unit}],
  values: {height: {text: height.value, level: height.level}, speed: {text: speed.value, level: speed.level},
    heading: {text: state ? String(Math.round(state.heading_deg + 360) % 360).padStart(3, '0') : '—'}, battery: {text: battery.value, level: battery.level}}};
}

// The change between the rotors and the wing: the word of the key T now, or why it cannot be pressed.
export function conversionStep(room, state, say) {
  if (!room.model.cruise_supported) return null;
  const landing = room.family === 'vdt' && state.phase === 'landing', wing = room.pendingCruise ?? state.cruise_requested;
  const step = {id: 'cruise', key: 'T', code: 'KeyT', sound: 'none', press: () => room.toggleCruise(), icon: 'swap',
    label: landing && canResumeVdtLanding(state) ? say('착륙 취소', 'Cancel landing') : wing ? say('착륙 전환', 'To landing') : say('순항 전환', 'To cruise')};
  if (room.queuedCruise !== undefined) step.pressed = true;
  if (room.canConvert) return step;
  const reason = room.cruiseRefused || (state.paused ? say('일시정지', 'Paused') : room.automaticTest ? say('수동 전환 뒤 가능', 'Resume manual first')
    : landing ? say('착륙 중', 'Landing') : state.grounded || state.phase === 'takeoff' ? say('이륙 뒤 가능', 'After takeoff')
      : room.tooLowToCruise(state) ? say(`고도 ${room.cruiseHeight} m부터`, `From ${room.cruiseHeight} m`) : say('복귀 중', 'Returning'));
  return {...step, disabled: true, reason};
}
export function returnStep(room, state, say) {
  const manual = room.automaticTest || RETURN_PHASES.has(state.phase), held = room.family === 'vdt' && state.phase === 'landing' && !canResumeVdtLanding(state);
  return {id: 'return', label: manual ? say('수동 전환', 'Resume manual') : say('복귀', 'Return'), icon: manual ? 'yoke' : 'home', sound: 'ui.tab', press: () => room.returnOrManual(),
    disabled: Boolean(state.grounded || state.paused || held), reason: state.paused ? say('일시정지', 'Paused') : state.grounded ? say('이륙 뒤 가능', 'After takeoff') : say('착륙 중', 'Landing')};
}

function ways(room, state, say) {
  if (room.conventional) {
    const assist = Boolean(state.departure_assist), block = ROLL_BLOCKS[state.departure_assist_block] ?? (state.on_runway === false ? ROLL_BLOCKS.off_runway : null);
    if (!state.grounded && !assist) return {next: null, steps: []};
    return {next: {id: 'takeoff', ...SPACE, sound: 'none', press: () => room.takeoffOrLand(), icon: assist ? 'yoke' : 'forward', label: assist ? say('직접 조종', 'Take over') : say('활주', 'Takeoff roll'),
      disabled: Boolean(state.paused || (!assist && !room.canStartRunwayAssist)), reason: state.paused ? say('일시정지', 'Paused') : block ? say(...block) : say('지상 이동 중', 'Rolling')}, steps: []};
  }
  const ready = room.family === 'vdt' ? state.phase === 'ready' : state.grounded, landing = state.phase === 'landing', rising = state.phase === 'takeoff';
  const turn = conversionStep(room, state, say), wing = Boolean(room.pendingCruise ?? state.cruise_requested);
  const lift = {id: 'takeoff', ...SPACE, sound: 'none', press: () => room.takeoffOrLand(), icon: ready || rising ? 'arrow' : 'pad', label: ready || rising ? say('이륙', 'Take off') : say('착륙', 'Land'),
    disabled: Boolean(state.paused || rising || landing), reason: state.paused ? say('일시정지', 'Paused') : rising ? say('이륙 중', 'Taking off') : say('착륙 중', 'Landing')};
  // Blue goes the way of a flight: 이륙, 순항 전환, 착륙 전환, 착륙. Before the first change to the wing it waits for the height.
  const first = turn && !room.automaticTest && state.phase === 'flying' && (wing || (!room.trip?.wing && !turn.disabled));
  return {next: first ? {...turn, ...SPACE, key: say('T, 스페이스', 'T, Space')} : lift, steps: [first ? lift : turn, returnStep(room, state, say)].map(step => step === lift ? {...lift, key: null, code: null} : step).filter(Boolean)};
}

// The word while nothing else has to be said: where the flight is, only as long as it is on its way somewhere.
function phaseWord(room, state, say) {
  if (state.phase === 'collision') return {text: say('충돌', 'Collision') + (state.obstacle ? ', ' + room.obstacleName(state.obstacle) : ''), tone: 'danger'};
  if (state.paused) return {text: say('일시정지', 'Paused')};
  if (state.stalled && !state.grounded) return {text: say('실속', 'Stall'), tone: 'danger'};
  if (state.departure_assist) {
    const left = room.runwayLeft(state);
    return {text: state.grounded ? say('이륙 활주 중', 'Takeoff roll') + (left === null ? '' : say(', 활주로 ' + left + ' m', ', ' + left + ' m of runway')) : say('상승 중', 'Climbing out')};
  }
  if (room.automaticTest) return room.missionWord(state);
  const cruise = room.model.cruise_supported && !state.grounded && room.conversionWord(state);
  if (cruise) return cruise;
  const mission = room.missionWord(state);
  if (['takeoff', 'landing', 'return_climb', 'return_travel', 'return_descend', 'takeoff_roll', 'landing_roll'].includes(state.phase)
    && !(state.phase === 'takeoff_roll' && Math.hypot(state.north_mps, state.east_mps) < .5)) return {text: say(...PHASES[state.phase])};
  return mission;
}

// {word, next, steps, play, speed, end, reads: {list, values}, result}
export function roomStrip(room, state) {
  const say = (ko, en) => room.text(ko, en), {notice} = room;
  const told = notice && {text: notice.text, tone: notice.error ? 'danger' : 'info', action: notice.action};
  const plan = {id: 'plan', label: say('임무 생성', 'New flight'), press: () => room.leave()};
  if (room.result) {
    return {word: told ?? room.result.word, reads: resultReadings(room.result, say), play: null, speed: null, end: null, result: true,
      next: room.test ? null : {id: 'again', ...SPACE, icon: 'redo', label: say('다시 비행', 'Fly again'), press: () => room.restart()},
      steps: room.test ? [] : [room.running && state?.phase === 'ready' ? {id: 'takeoff', icon: 'arrow', label: say('이어서 이륙', 'Take off here'), sound: 'none', press: () => room.takeoffOrLand()} : null,
        {id: 'records', label: say('비행 기록', 'Flight records'), press: () => room.records()}].filter(Boolean)};
  }
  const reads = liveReadings(room, state, say);
  if (!state) {
    const waiting = Boolean(room.socket) || !room.padReady;
    if (room.failure && !room.socket) return {word: {text: room.failure, tone: 'danger'}, reads, play: null, speed: null, end: null, steps: [plan],
      next: {id: 'again', ...SPACE, icon: 'redo', label: say('다시 연결', 'Reconnect'), press: () => room.restart()}};
    return {word: told ?? (waiting ? {text: say('비행 준비 중', 'Getting ready')} : null), reads, play: null, speed: null, end: null, steps: [],
      next: {id: 'start', ...SPACE, icon: 'start', label: say('비행 시작', 'Start flight'), press: () => room.begin(), disabled: waiting, reason: say('비행 준비 중', 'Getting ready')}};
  }
  const play = {paused: Boolean(state.paused), press: () => room.togglePause()};
  const speed = state.playback_requested ? {value: state.playback_requested, onChange: value => room.action('playback_speed', value),
    actual: state.playback_requested > 1 && !state.paused && room.timeline.measuredRate != null ? room.timeline.measuredRate.toFixed(1) : null} : null;
  if (room.test) {
    const count = say('시험 ', 'Test ') + ((room.caseIndex ?? 0) + 1) + ' / ' + room.test.cases.length, own = phaseWord(room, state, say);
    return {word: told ?? {...own, text: [count, own?.text ?? room.caseLabel].filter(Boolean).join(', ')}, reads, play, speed, next: null,
      steps: [{id: 'compute', label: say('남은 시험 계산', 'Compute the rest'), press: () => room.test.compute()}, returnStep(room, state, say)],
      end: {label: say('시험 종료', 'End test'), press: () => room.test.finished()}};
  }
  const end = {press: () => room.finish()}, gate = room.manualGate ? gateSteps(state, {legacyTow: room.legacyTow}) : null;
  if (gate && gate.stage !== 'away') {
    const made = step => step && {id: step.operation, icon: step.icon, label: say(step.ko, step.en), sound: step.operation === 'takeoff' ? 'none' : 'ui.tick',
      press: () => step.operation === 'takeoff' ? room.takeoffOrLand() : room.action('ground', step.operation),
      disabled: Boolean(step.waits || state.paused), reason: state.paused ? say('일시정지', 'Paused') : say(...gate.word)};
    return {word: told ?? (state.paused ? {text: say('일시정지', 'Paused')} : {text: say(...gate.word), tone: gate.tone, share: gate.share}),
      reads, play, speed, end, next: {...made(gate.next), ...SPACE}, steps: [made(gate.more)].filter(Boolean)};
  }
  return {word: told ?? phaseWord(room, state, say), reads, play, speed, end, ...ways(room, state, say)};
}
export {speedWord};

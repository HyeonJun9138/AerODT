import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {updateReadout} from '../../../platform/web/dom_builder.js';
import {formatKstClock} from '../../../platform/web/hud.js';
import {miniDocument} from './shell_dom.mjs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {RunningStrip} from '../../../solutions/aam/integrated_operations/ui/operations/running_strip.js';
import {ScenarioControl, SPEEDS, dayState, MAX_CLOCK_DRIFT_S, clockText, duration, elapsedText} from '../../../solutions/aam/integrated_operations/ui/operations/scenario_control.js';

const web = new URL('../../../platform/web/', import.meta.url);
const app = readFileSync(new URL('app.js', web), 'utf8');
const globe = readFileSync(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');
const viewCapture = readFileSync(new URL('../../../visualization/web/view_capture.js', import.meta.url), 'utf8');

const STATUS = {
  schema_version: 1, state: 'ready', loaded: true, control_open: true, scenario_id: 'x-1',
  name: 'FPL_all.csv', date: '2026-10-10', speeds: SPEEDS, speed: 1,
  clock: '06:30:00', time_s: 23400, opens_s: 23400, closes_s: 69036, progress: 0,
  aircraft: 84, airborne: 0, parked: 84, active: 0, holding: 0, finished: 0,
  flights: 947, flights_started: 0, flights_completed: 0, flights_remaining: 947,
  passengers_carried: 0, cancelled: 0, direct_flights: 0,
  psu: {requests: 0, held: 0, held_arrivals: 0, refused: 0, hold_seconds_total: 0,
    hold_seconds_mean: 0, hold_seconds_median: 0, hold_seconds_max: 0},
  problems: 0, recording: {rows: 0, events: 0, scenario_id: 'x-1'},
};

function harness(overrides = {}, options = {}) {
  const sent = [], messages = [];
  let status = {...STATUS};
  const api = {
    status: async () => status,
    unload: async () => {sent.push({action: 'unload'}); status = {loaded: false, state: 'idle'}; return status;},
    control: async body => {
      sent.push(body);
      if (body.action === 'play') status = {...status, state: 'playing'};
      if (body.action === 'pause') status = {...status, state: 'paused'};
      if (body.action === 'stop') status = {...status, state: 'finished'};
      if (body.action === 'reset') status = {...status, state: 'ready', speed: 1};
      if (body.speed) status = {...status, speed: body.speed};
      return status;
    },
    ...overrides,
  };
  const page = options.document ?? miniDocument(), mount = page.createElement('div'), offered = [], ended = []; page.head ??= page.createElement('head');
  const control = new ScenarioControl({api, document: page, mount,
    monotonicNow: options.monotonicNow, onRecovery: what => offered.push(what),
    strip: (control, host) => new RunningStrip({document: page, host, control, onEnd: () => ended.push(true)}),
    notify: (state, message) => messages.push([state, message]),
    onCapture: () => {messages.push(['capture', 'png']); return true;},
    onRecord: (action) => {messages.push(['record', action]); return true;}});
  const settle = async () => {for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));};
  return {control, mount, sent, messages, settle, offered, ended, current: () => status};
}

test('the day is handed over before anything of it is seen, and its strip goes with it', async () => {
  const {control, mount, sent, settle} = harness();
  assert.equal(control.isOpen, false);
  await control.open(); await settle();
  assert.deepEqual(sent[0], {action: 'open_control'});
  assert.equal(control.isOpen, true); assert.equal(mount.children.length, 1);
  assert.match(mount.textContent, /시각.*비행 중.*도착.*운항 종료/);
  await control.close();
  assert.equal(control.isOpen, false); assert.equal(mount.children.length, 0);
});

test('play, pause and the speed are asked of the server, and the strip says what it answered', async () => {
  const {control, sent, settle} = harness();
  await control.open(); await settle();
  assert.equal(control.view.toggle.getAttribute('aria-label'), '재생');
  assert.equal(control.togglePlay(), true); await settle();
  assert.deepEqual(sent.at(-1), {action: 'play'}); assert.equal(control.view.toggle.getAttribute('aria-label'), '일시정지');
  await control.setSpeed(10); assert.deepEqual(sent.at(-1), {speed: 10}); assert.match(control.view.speed.textContent, /×10/);
  let defaultPrevented = false;
  control.view.speed.oncontextmenu({preventDefault: () => {defaultPrevented = true;}}); await settle();
  assert.equal(defaultPrevented, true); assert.deepEqual(sent.at(-1), {speed: 1}, 'the right button is the way back to real time');
  control.togglePlay(); await settle(); assert.deepEqual(sent.at(-1), {action: 'pause'});
  control.status = {...control.status, state: 'finished'}; assert.equal(control.togglePlay(), false);
  control.destroy();
});

test('speeds faster than this computer keeps up are not offered', async () => {
  let incoming = {...STATUS};
  const {control, sent} = harness({status: async () => incoming}, {monotonicNow: () => 0}); await control.open();
  assert.deepEqual(control.playableSpeeds(), SPEEDS, 'a server that has not measured yet offers every speed');
  incoming = {...STATUS, state: 'playing', speed: 4, requested_speed: 8, max_speed: 4, speed_limited: true};
  await control.refresh();
  const rows = control.view.speedRows();
  for (const row of rows) assert.equal(row.disabled, Number(row.label.slice(1)) > 4, row.label);
  assert.equal(rows.find(row => row.checked).label, '×8', 'the one asked for');
  assert.match(control.view.speed.textContent, /×4/, 'the one it plays at'); assert.match(control.view.speed.title, /요청 ×8/);
  await control.stepSpeed(); assert.equal(sent.at(-1).speed, 1);
  control.destroy();
});

test('a flight by hand holds the day at real time while play and pause remain', async () => {
  const {control, sent} = harness(); await control.open();
  control.status = {...control.status, manual_aircraft: 'UAM0001'}; control.paint();
  assert.ok(control.view.speedRows().every(row => row.disabled && /직접 조종/.test(row.reason)));
  const before = sent.length; await control.setSpeed(4); assert.equal(sent.length, before);
  await control.play(); assert.equal(sent.at(-1).action, 'play');
  await control.pause(); assert.equal(sent.at(-1).action, 'pause'); control.destroy();
});

test('how the day stands is one short word, the faults before the rest', () => {
  const word = patch => dayState({...STATUS, state: 'playing', ...patch}).text;
  assert.equal(dayState(STATUS).text, '준비 완료'); assert.equal(word({}), '운항 중'); assert.equal(word({state: 'paused'}), '일시정지');
  assert.equal(word({flights: 8, flights_completed: 8, active: 0, charging_aircraft: 1}), '충전 중 1대');
  assert.equal(word({flights: 8, flights_completed: 6, cancelled: 2, active: 0, charging_aircraft: 0}), '운항 마무리', 'the last cancelled flights do not keep a day running');
  assert.equal(word({next_day_planning: true}), '다음 날 계획 중'); assert.equal(word({next_day_error: '계획 오류'}), '다음 날 계획 실패');
  assert.equal(word({pilot_failures: 2}), '비행 오류 2대'); assert.equal(word({recording: {write_errors: 3}}), '기록 저장 실패');
  assert.equal(dayState({...STATUS, state: 'playing'}, true).text, '연결 지연');
});

test('rows the disk refuses are said once', async () => {
  const {control, messages, settle} = harness();
  await control.open(); await settle();
  const poll = change => {control.status = {...control.status, ...change}; control.announce(control.status); control.paint();};
  poll({state: 'playing', recording: {rows: 40, events: 2, write_errors: 0}});
  const before = messages.length;
  poll({recording: {rows: 40, events: 2, write_errors: 3}}); poll({recording: {rows: 40, events: 2, write_errors: 1200}});
  assert.deepEqual(messages.slice(before), [['warning', '비행 기록 저장 실패, 저장 공간 확인']]);
  control.destroy();
});

test('the clock is that of the map, and one of another day is not taken', async () => {
  const {control} = harness(); await control.open();
  const midnight = 1789000000, read = () => control.view.time.root.querySelector('b').textContent;
  control.status = {...STATUS, epoch_time: midnight + 23400, time_s: 23400};
  control.displayClock = () => (midnight + 23400 + 1.6) * 1000; control.paintClock(); const near = read();
  assert.match(near, /^06:30/);
  for (const day of [29, -29]) {control.displayClock = () => (midnight + 23400 + day * 86400) * 1000; control.paintClock(); assert.match(read(), /^06:30/); assert.equal(control.clockMillis(), (midnight + 23400) * 1000);}
  control.displayClock = () => NaN; assert.equal(control.clockMillis(), (midnight + 23400) * 1000);
  assert.ok(MAX_CLOCK_DRIFT_S > 10 && MAX_CLOCK_DRIFT_S < 3600);
  control.destroy(); assert.equal(control.clockMillis(), null);
});

test('switching tasks sets an owned day aside without stopping, releasing or changing its clock', async () => {
  const {control, sent, settle} = harness();
  await control.open(); await settle();
  const clock = control.clockMillis(), before = sent.length;
  assert.equal(control.setAside(true), true); assert.equal(control.isOpen, true); assert.equal(control.root.hidden, true); assert.equal(control.clockMillis(), null);
  assert.equal(control.setAside(true), false); assert.equal(control.setAside(false), true);
  assert.equal(control.root.hidden, false); assert.equal(control.clockMillis(), clock); assert.equal(sent.length, before);
  control.destroy(); assert.equal(control.setAside(true), false);
});

test('a day that could not be put away is offered once more, and only that one', async () => {
  const calls = [];
  const {control, offered, messages} = harness({
    control: async body => {calls.push(body.action); return {...STATUS, control_open: body.action === 'open_control'};},
    status: async () => ({...STATUS, control_open: false}),
    unload: async () => {calls.push('unload'); if (calls.length === 3) throw Error('offline'); return {loaded: false};}});
  await control.open(); await control.close();
  assert.equal(control.isOpen, false); assert.ok(messages.some(([state, message]) => state === 'warning' && /정리 실패/.test(message)));
  assert.equal(offered.at(-1).id, 'unload'); assert.equal(control.recovery.id, 'unload');
  await control.recovery.press();
  assert.deepEqual(calls, ['open_control', 'close_control', 'unload', 'unload']); assert.equal(control.recovery, null); assert.equal(offered.at(-1), null);
  control.destroy();
});

test('a day that runs without its controls is offered by its date and its flights', async () => {
  const current = {...STATUS, name: '생성된 비행계획, 2212편', flights: 2212}, {control, offered} = harness({status: async () => current, control: async () => current});
  await control.offerResume();
  assert.equal(offered.at(-1).id, 'resume'); assert.equal(offered.at(-1).name, '2026-10-10, 2,212편');
  await control.open(); assert.equal(control.recovery, null); control.destroy();
});

test('the departure sample goes once with the first play, never on resume', async () => {
  const {control, sent} = harness(), states = [];
  control.onStatus = status => states.push(status.state); control.departure = () => ({flight_weather: {temperature_c: 6}});
  await control.open(); await control.play(); await control.pause(); await control.play();
  assert.deepEqual(sent.filter(x => x.action === 'play'), [{action: 'play', flight_weather: {temperature_c: 6}}, {action: 'play'}]);
  assert.deepEqual(states, ['ready', 'playing', 'paused', 'playing']); control.destroy();
});

test('a hidden document asks nothing', async () => {
  let calls = 0, hidden = false;
  const document = miniDocument(); Object.defineProperty(document, 'hidden', {get: () => hidden});
  const {control} = harness({status: async () => {calls++; return {...STATUS, state: 'playing'};}}, {document});
  await control.open(); await control.refresh(); const before = calls;
  hidden = true; await control.refresh(); assert.equal(calls, before); control.destroy();
});

test('the picture and the recording are of the screen, and closing saves what is being recorded', async () => {
  const {control, messages, settle} = harness();
  await control.open(); await settle();
  control.capture(); assert.ok(messages.some(([kind]) => kind === 'capture'));
  control.toggleRecording(); assert.equal(control.recording, true);
  control.recordingFrom = Date.now() - 65000; assert.equal(control.filmed, '01:05');
  assert.match(control.fileStem(), /^aerodt_/); control.fileName = () => 'aerodt_flight_20261226_101500';
  assert.equal(control.fileStem(), 'aerodt_flight_20261226_101500'); control.fileName = () => '';
  await control.close();
  assert.equal(control.recording, false); assert.equal(control.filmed, '');
  assert.deepEqual(messages.filter(([kind]) => kind === 'record').map(([, action]) => action), ['start', 'stop']);
});

test('an older poll cannot revert a speed command and overlapping polls are skipped',async()=>{
  let release,calls=0;
  const {control}=harness({status:()=>{calls++;return new Promise(resolve=>release=resolve);}});
  await control.open();
  const poll=control.refresh();await control.refresh();assert.equal(calls,1);
  await control.setSpeed(10);
  release({...STATUS,speed:1});await poll;
  assert.equal(control.status.speed,10);
  control.destroy();
});

test('closing waits for in-flight control and prevents queued play resurrecting simulation',async()=>{
  let release;const commands=[];
  const {control,settle}=harness({control:async body=>{
    commands.push(body);if(body.speed)await new Promise(resolve=>release=resolve);
    return {...STATUS,...body};
  }});
  await control.open();const speed=control.setSpeed(10);await settle();
  const play=control.play();const close=control.close();release();
  await Promise.all([speed,play,close]);
  assert.equal(commands.at(-1).action,'close_control');
  assert.ok(!commands.some(x=>x.action==='play'));assert.equal(control.isOpen,false);
});

test('two quick presses both reach the server, in the order they were given', async () => {
  // A speed and then play is one gesture to an operator. Dropping the second
  // because the first is still in flight reads as a button that did nothing.
  const order = [];
  let release;
  const held = new Promise(resolve => {release = resolve;});
  const {control, settle} = harness({
    control: async body => {
      if (body.speed) await held;
      order.push(body.speed ? `speed:${body.speed}` : body.action);
      return {...STATUS, state: body.action === 'play' ? 'playing' : STATUS.state,
        speed: body.speed ?? STATUS.speed};
    }});
  await control.open();
  await settle();
  const first = control.setSpeed(10);
  const second = control.play();
  release();
  await Promise.all([first, second]);
  await settle();
  assert.deepEqual(order.slice(-2), ['speed:10', 'play'], 'both, and the speed before the play');
  control.stop();
});

test('closing gives the twin back to the live clock and throws the day away', async () => {
  const {control, mount, sent, settle} = harness();
  await control.open();
  await settle();
  await control.close();
  assert.equal(control.isOpen, false);
  assert.equal(mount.querySelectorAll('#scenario-console').length, 0);
  // The twin comes back first, then the day is thrown away: closing is done
  // with it, not a pause. Pausing is what keeps a day.
  assert.deepEqual(sent.slice(-2), [{action: 'close_control'}, {action: 'unload'}]);
  assert.equal(control.status.loaded, false);
});

test('a failure to open says so and leaves the map alone', async () => {
  const {control, mount, messages} = harness({control: async () => {throw new Error('서버가 응답하지 않습니다');}});
  const answer = await control.open();
  assert.equal(answer, null);
  assert.equal(mount.querySelectorAll('#scenario-console').length, 0);
  assert.ok(messages.some(([state, message]) => state === 'error' && /서버가/.test(message)));
});

test('the console says which instant the twin is actually at', async () => {
  // A page clock reading now while the map shows a day in October is the one
  // thing on screen that would be lying about what is being looked at.
  const epoch = 1791581400;
  const {control, settle} = harness({
    control: async () => ({...STATUS, epoch_time: epoch}),
    status: async () => ({...STATUS, epoch_time: epoch})});
  assert.equal(control.clockMillis(), null, 'nothing is being replayed yet');
  await control.open();
  await settle();
  assert.equal(control.clockMillis(), epoch * 1000);
  await control.close();
  assert.equal(control.clockMillis(), null, 'and the page goes back to now');
  // The page asks the console for it and marks the clock when it answers.
  assert.match(app, /let twinClockMillis=\(\)=>null;/);
  assert.match(app, /twinClockMillis=\(\)=>scenarioControl\.clockMillis\(\);/);
  assert.match(app, /source=single\?'flight':replayed!=null\?'scenario':'live'/);
  assert.match(app, /element\.dataset\.source=source;/);
});

test('the HUD accepts epoch zero and redraws for changed seconds and modes only',()=>{
  let writes=0,time=0,flight=null;
  const watch=target=>new Proxy(target,{set(o,k,v){writes++;o[k]=v;return true;}});
  const nodes={'state-time':watch({dataset:watch({})}),clock:{dataset:watch({})},'clock-mode':watch({}),'role-badge':{dataset:{}}};
  const body=app.slice(app.indexOf('const CLOCK_MODES='),app.indexOf('paintClock();'));
  const paint=new Function('updateReadout','$','twinClockMillis','formatUtcClock','formatKstClock','document',body+'\nreturn paintClock;')(
    updateReadout,id=>nodes[id],()=>time,t=>String(Math.floor(t/1000)),formatKstClock,{getElementById:id=>id==='flight-console'?flight:null});
  paint();assert.equal(nodes['state-time'].textContent,'1970-01-01 09:00:00 KST');assert.equal(nodes['state-time'].dataset.source,'scenario');
  assert.equal(nodes['clock-mode'].textContent,'다중 운용');
  const count=writes;time=499;paint();assert.equal(writes,count);
  time=900;paint();assert.equal(nodes['state-time'].textContent,'1970-01-01 09:00:01 KST');
  assert.equal(writes-count,2,'only the timestamp and its machine-readable value');
  time=Date.parse('2026-12-12T21:33:37.801Z');paint();
  assert.equal(nodes['state-time'].textContent,'2026-12-13 06:33:38 KST');
  assert.equal(nodes['state-time'].dateTime,'2026-12-12T21:33:37.801Z');
  time=null;flight={};paint();
  assert.equal(nodes['state-time'].dataset.source,'live');assert.equal(nodes.clock.dataset.mode,'flight');
  // A single replay has no wall-clock epoch. Use its own elapsed time even
  // when an unrelated scheduled day is still running in the background.
  flight={dataset:{elapsed:'78',elapsedLabel:'1:18'}};time=57000;paint();
  assert.equal(nodes['state-time'].dataset.source,'flight');
  assert.equal(nodes['state-time'].dateTime,'PT78S');
  assert.equal(nodes['state-time'].textContent,'1:18');
  assert.equal(nodes['clock-mode'].textContent,'비행 재생');
  const unchanged=writes;
  time+=1000;paint();assert.equal(writes,unchanged);
  flight.dataset.elapsed='0';flight.dataset.elapsedLabel='0:00';paint();
  assert.equal(nodes['state-time'].textContent,'0:00');
  time=null;
  nodes['role-badge'].dataset.role='psu';paint();assert.equal(nodes['clock-mode'].textContent,'PSU');
  flight=null;nodes['role-badge'].dataset.role='';paint();assert.equal(nodes['clock-mode'].hidden,true);
});

test('clocks and durations read as an operator says them', () => {
  assert.equal(clockText(23400), '06:30:00');
  assert.equal(clockText(69036), '19:10:36');
  assert.equal(clockText(NaN), '--:--:--');
  assert.equal(duration(0), '0초');
  assert.equal(duration(.4), '0.4초');
  assert.equal(duration(15), '15초');
  assert.equal(duration(59.99), '1분');
  assert.equal(duration(120), '2분');
  assert.equal(duration(150), '2분 30초');
  assert.equal(duration(4000), '1시간 7분');
});

test('how long a recording has run reads as a clock', () => {
  assert.equal(elapsedText(0), '00:00');
  assert.equal(elapsedText(9_400), '00:09');
  assert.equal(elapsedText(72_000), '01:12');
  assert.equal(elapsedText(3_723_000), '1:02:03');
  assert.equal(elapsedText(NaN), '00:00');
});

test('the clock says which mode this screen is in, in a word and not only in colour', () => {
  const html = readFileSync(new URL('index.html', web), 'utf8');
  const styles = readFileSync(new URL('styles.css', web), 'utf8');
  assert.match(html, /id="clock-mode"[^>]*hidden/, 'the tag starts hidden');
  // A replayed day, and the two stakeholder seats. Plain live needs no tag.
  // The words are Korean like the rest of the screen (DESIGN.md 글); PSU is an aviation acronym.
  assert.match(app, /CLOCK_MODES=\{scenario:'시뮬레이션',psu:'PSU',vertiport:'버티포트'\}/);
  assert.match(app, /tag\.hidden=mode==='live'/);
  // A seat wins the ring over a replayed day: both change what the screen is,
  // but a seat changes what it answers as. The operations time still uses KST.
  // One flight says its state in its console and wears no ring.
  assert.match(app, /const mode=CLOCK_MODES\[role\] \? role : flight \? 'flight' : replayed!=null \? 'scenario' : 'live'/);
  // A single flight being scrubbed is a simulation on screen just as a day is,
  // and its console exists only while it is showing.
  assert.match(app, /const flight=document\.getElementById\('flight-console'\)/);
  // The live clock stays in UTC. A scheduled day follows the local plan.
  assert.match(app, /replayed!=null\?[^\n]+:formatUtcClock\(time\)/);
  assert.match(app, /const role=\$\('role-badge'\)\?\.dataset\.role \|\| ''/);
  // The word before the time says it; nothing turns round the clock.
  assert.match(styles, /#clock-mode\{[^}]*color:var\(--adt-color-accent\);background:var\(--adt-color-accent-soft\)/);
  assert.doesNotMatch(styles, /clock-orbit|--clock-ring/);
});

test('repeated close sends one command and pauses polling until it finishes', async()=>{
  const releases=[];let calls=0,polls=0;
  const {control,settle}=harness({status:async()=>{polls++;return STATUS;},control:async body=>{
    if(body.action==='close_control'){calls++;await new Promise(resolve=>releases.push(resolve));}
    return STATUS;
  }});
  await control.open();
  const first=control.close(),second=control.close();await settle();
  await control.refresh();
  const count=calls,readCount=polls;
  releases.forEach(resolve=>resolve());await Promise.all([first,second]);
  assert.equal(count,1);assert.equal(readCount,0);
});

test('opening is shared and a close waits for the in-flight open',async()=>{
  const calls=[];let release;
  const {control,settle}=harness({control:async body=>{
    calls.push(body.action);
    if(body.action==='open_control')await new Promise(resolve=>release=resolve);
    return STATUS;
  }});
  const first=control.open(),second=control.open();await settle();
  assert.deepEqual(calls,['open_control']);
  const closed=control.close();await settle();
  assert.deepEqual(calls,['open_control']);
  release();await Promise.all([first,second,closed]);
  assert.deepEqual(calls,['open_control','close_control']);
  assert.equal(control.isOpen,false);
});

test('lost close response reads back state and never closes a replacement plan',async()=>{
  const calls=[];
  const {control}=harness({
    control:async body=>{calls.push(body.action);if(body.action==='open_control')return {...STATUS};throw Error('offline');},
    status:async()=>{calls.push('status');return {...STATUS,scenario_id:'another'};},
    unload:async()=>calls.push('unsafe')
  });
  await control.open(); await control.close();
  assert.deepEqual(calls,['open_control','close_control','status']);
  control.destroy();
});

test('opening a particular schedule cannot adopt a different held or pending day', async()=>{
  const {control,sent}=harness();
  try {
    const first=control.open('x-1'), second=control.open('unrelated');
    assert.equal((await first).scenario_id,'x-1');
    assert.equal(await second,null);
    assert.equal(await control.open('unrelated'),null);
    assert.equal(sent.length,1);
  } finally {control.destroy();}
});

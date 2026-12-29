import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {updateReadout} from '../../../platform/web/dom_builder.js';
import {formatKstClock} from '../../../platform/web/hud.js';
import {darkCss} from './css_text.mjs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {ScenarioControl, SPEEDS, FIGURES, MAX_CLOCK_DRIFT_S, clockText, duration, elapsedText} from '../../../solutions/aam/integrated_operations/ui/operations/scenario_control.js';
import {DemandPanel} from '../../../solutions/aam/integrated_operations/ui/planning/demand_panel.js';

const web = new URL('../../../platform/web/', import.meta.url);
const app = readFileSync(new URL('app.js', web), 'utf8');
const css = darkCss(readFileSync(new URL('scenario_control.css', web), 'utf8'));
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
  const mount = new FakeElement('body');
  const control = new ScenarioControl({api, document: options.document ?? fakeDocument, mount,
    monotonicNow: options.monotonicNow,
    notify: (state, message) => messages.push([state, message]),
    onCapture: () => {messages.push(['capture', 'png']); return true;},
    onRecord: (action) => {messages.push(['record', action]); return true;}});
  const settle = async () => {for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));};
  return {control, mount, sent, messages, settle, current: () => status};
}

test('the fleet clock leaves unchanged controls alone and keeps the same text node as seconds change',async()=>{
  const {control}=harness();
  try {
    await control.open();
    const mutations=[];
    for(const el of [control.recordButton,control.miniRecord,control.recordBadge,control.miniRecordBadge,
      control.speedMenu,control.miniSpeed,control.playButton,control.pauseButton,control.root,...control.speedButtons.values()]){
      const setter=el.setAttribute.bind(el);
      el.setAttribute=(key,value)=>{mutations.push(key);setter(key,value);};
      for(const key of ['hidden','title','disabled','textContent']){
        let value=el[key];
        Object.defineProperty(el,key,{configurable:true,get:()=>value,set:next=>{mutations.push(key);value=next;}});
      }
    }
    const digit=control.clock.firstChild={nodeType:3,data:control.clock.textContent};
    control.paintClock();control.paint();
    assert.deepEqual(mutations,[]);
    control.status={...control.status,time_s:23401};
    control.paintClock();
    assert.equal(digit.data,'06:30:01');
    control.recording=true;control.recordingFrom=Date.now();control.paintClock();
    assert.equal(control.recordButton.getAttribute('aria-pressed'),'true');
    assert.equal(control.miniRecordBadge.hidden,false);
    control.recording=false;control.paintClock();
    assert.equal(control.miniRecordBadge.hidden,true);
  } finally {control.destroy();}
});

test('the speed display separates the request from a measured rate and never invents zero', async () => {
  let now = 0;
  let incoming = {...STATUS, state: 'playing', speed: 4};
  const {control, mount} = harness({status: async () => incoming}, {monotonicNow: () => now});
  await control.open();
  assert.equal(mount.querySelector('#scenario-speed-requested').textContent, '×1');
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  await control.play();
  await control.setSpeed(4);
  now = 1000; incoming = {...incoming, time_s: 23401}; await control.refresh();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  now = 7000; incoming = {...incoming, time_s: 23413}; await control.refresh();
  assert.equal(mount.querySelector('#scenario-speed-requested').textContent, '×4');
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '×2.0');
  assert.match(mount.querySelector('#scenario-speed-load').textContent, /목표 미달/);
  assert.doesNotMatch(mount.querySelector('#scenario-speed-load').textContent, /과부하/);
  assert.match(mount.querySelector('#scenario-speed-freshness').textContent, /0\.0초 전/);
  control.destroy();
});

test('the speed display expires stale data and reports a failed update separately', async () => {
  let now = 0, disconnected = false;
  let incoming = {...STATUS, state: 'playing'};
  const {control, mount} = harness({status: async () => {
    if (disconnected) throw new Error('offline');
    return incoming;
  }}, {monotonicNow: () => now});
  await control.open(); await control.play();
  now = 1000; incoming = {...incoming, time_s: 23401}; await control.refresh();
  now = 7000; incoming = {...incoming, time_s: 23407}; await control.refresh();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '×1.0');
  now = 11000; control.paintClock();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  assert.match(mount.querySelector('#scenario-speed-freshness').textContent, /상태 확인 지연/);
  assert.equal(mount.querySelector('#scenario-speed-load').textContent,'상태 확인 지연');
  assert.equal(mount.querySelector('#scenario-speed-load').getAttribute('data-status'),'stale');
  disconnected = true; await control.refresh();
  assert.match(mount.querySelector('#scenario-speed-freshness').textContent, /상태 확인 실패/);
  assert.equal(mount.querySelector('#scenario-speed-load').textContent,'서버 연결 확인 필요');
  control.destroy();
});

test('pause, reset, speed and scenario changes or backwards samples discard the old speed window', async () => {
  let now = 0, incoming = {...STATUS, state: 'playing'};
  const {control, mount} = harness({status: async () => incoming}, {monotonicNow: () => now});
  await control.open(); await control.play();
  const sample = async (at, patch) => {now = at; incoming = {...incoming, ...patch}; await control.refresh();};
  await sample(1000, {time_s: 23401}); await sample(7000, {time_s: 23407});
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '×1.0');
  await control.pause();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  await control.play(); await sample(8000, {time_s: 23408});
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  await sample(14000, {time_s: 23414});
  await control.setSpeed(2);
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  await sample(15000, {speed: 2, time_s: 23415}); await sample(21000, {time_s: 23427});
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '×2.0');
  await sample(22000, {scenario_id: 'x-2', time_s: 23428});
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  await sample(28000, {time_s: 23434});
  await sample(29000, {time_s: 23433});
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  await control.reset();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  control.destroy();
});

test('successful but motionless status checks show zero progress rather than a healthy requested speed', async () => {
  let now = 0;
  const incoming = {...STATUS, state: 'playing', speed: 4, time_s: 23400};
  const {control, mount} = harness({status: async () => incoming}, {monotonicNow: () => now});
  await control.open(); await control.play(); await control.setSpeed(4);
  now = 1000; await control.refresh();
  now = 7000; await control.refresh();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '×0.0');
  assert.match(mount.querySelector('#scenario-speed-load').textContent, /진행 정체/);
  assert.match(mount.querySelector('#scenario-speed-freshness').textContent, /0\.0초 전/);
  control.destroy();
});

test('a hidden document discards measured speed and makes no status request', async () => {
  let now = 0, calls = 0, hidden = false;
  const document = {...fakeDocument};
  Object.defineProperty(document, 'hidden', {get: () => hidden});
  let incoming = {...STATUS, state: 'playing'};
  const {control, mount} = harness({status: async () => {calls++; return incoming;}},
    {document, monotonicNow: () => now});
  await control.open(); await control.play();
  now = 1000; incoming = {...incoming, time_s: 23401}; await control.refresh();
  now = 7000; incoming = {...incoming, time_s: 23407}; await control.refresh();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '×1.0');
  hidden = true; now = 8000; control.paintClock(); await control.refresh();
  assert.equal(calls, 2);
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  assert.match(mount.querySelector('#scenario-speed-freshness').textContent, /화면 숨김/);
  hidden = false; now = 9000; await control.refresh();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  control.destroy();
});

test('a status request begun before hiding cannot seed a new visible speed window', async () => {
  let now = 0, hidden = false, release;
  const listeners = new Map();
  const document = {...fakeDocument,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: name => listeners.delete(name)};
  Object.defineProperty(document, 'hidden', {get: () => hidden});
  const incoming = {...STATUS, state: 'playing'};
  const {control, mount} = harness({status: () => new Promise(resolve => {release = resolve;})},
    {document, monotonicNow: () => now});
  await control.open(); await control.play();
  const oldPoll = control.refresh();
  now = 1000; hidden = true; listeners.get('visibilitychange')();
  now = 20000; hidden = false; listeners.get('visibilitychange')();
  release({...incoming, time_s: 23400}); await oldPoll;
  now = 26000;
  const freshPoll = control.refresh();
  release({...incoming, time_s: 23426}); await freshPoll;
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  assert.equal(control.status.time_s, 23426);
  control.destroy();
});

test('unchanged speed readings are not written repeatedly, including while hidden', async () => {
  let now = 0, hidden = false;
  const document = {...fakeDocument};
  Object.defineProperty(document, 'hidden', {get: () => hidden});
  const {control} = harness({}, {document, monotonicNow: () => now});
  await control.open();
  const element = control.speedActual;
  let value = element.textContent, writes = 0;
  Object.defineProperty(element, 'textContent', {
    get: () => value,
    set: next => {value = next; writes++;},
  });
  control.paintClock(); control.paintClock();
  assert.equal(writes, 0);
  hidden = true; control.paintClock();
  const afterHide = writes;
  control.paintClock(); control.paintClock();
  assert.equal(writes, afterHide);
  control.destroy();
});

test('a rejected pre-command status check cannot report a new disconnection', async () => {
  let reject;
  const {control, mount} = harness({status: () => new Promise((_, no) => {reject = no;})});
  await control.open();
  const pending = control.refresh();
  await control.setSpeed(4);
  reject(new Error('old request failed'));
  await pending;
  assert.match(mount.querySelector('#scenario-speed-freshness').textContent, /상태 확인 전/);
  control.destroy();
});

test('an empty status reply removes the old measurement instead of leaving a believable speed', async () => {
  let now = 0, incoming = {...STATUS, state: 'playing'};
  const {control, mount} = harness({status: async () => incoming}, {monotonicNow: () => now});
  await control.open(); await control.play();
  now = 1000; incoming = {...incoming, time_s: 23401}; await control.refresh();
  now = 7000; incoming = {...incoming, time_s: 23407}; await control.refresh();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '×1.0');
  now = 8000; incoming = null; await control.refresh();
  assert.equal(mount.querySelector('#scenario-speed-actual').textContent, '—');
  assert.match(mount.querySelector('#scenario-speed-freshness').textContent, /상태 없음/);
  control.destroy();
});
test('manual assignment fixes both simulation speed controls while play and pause remain available',async()=>{
 const {control,sent}=harness();await control.open();
 control.status={...control.status,manual_aircraft:'UAM0001'};control.paint();
 assert.equal(control.miniSpeed.disabled,true);
 assert.ok([...control.speedButtons.values()].every(button=>button.disabled));
 const before=sent.length;await control.setSpeed(4);assert.equal(sent.length,before);
 await control.play();assert.equal(sent.at(-1).action,'play');
 await control.pause();assert.equal(sent.at(-1).action,'pause');control.stop();
});

test('speeds faster than this computer keeps up are not offered, and the console says how fast it can go',async()=>{
 let incoming={...STATUS};
 const {control,mount,sent}=harness({status:async()=>incoming},{monotonicNow:()=>0});await control.open();
 // An older server, or one that has not measured yet, offers every speed.
 assert.ok([...control.speedButtons.values()].every(button=>!button.disabled));
 assert.equal(mount.querySelector('#scenario-speed-max').textContent,'—');
 incoming={...STATUS,state:'playing',speed:4,requested_speed:8,max_speed:4,capacity_x:5.2,speed_limited:true};
 await control.refresh();
 for(const [speed,button] of control.speedButtons){
  assert.equal(button.disabled,speed>4,`×${speed}`);
  assert.equal(button.title,speed>4?'이 PC 현재 최대 ×5.2':'');
 }
 assert.equal(control.speedButtons.get(4).getAttribute('aria-pressed'),'true','the speed the day plays at');
 assert.equal(control.speedButtons.get(8).getAttribute('data-requested'),'true','the one asked for, waiting for room');
 assert.equal(control.speedButtons.get(4).getAttribute('data-requested'),'false');
 assert.equal(mount.querySelector('#scenario-speed-requested').textContent,'×8');
 assert.equal(mount.querySelector('#scenario-speed-max').textContent,'×5.2');
 assert.match(mount.querySelector('#scenario-speed-load').textContent,/처리 한계, ×4로 재생/);
 assert.equal(mount.querySelector('#scenario-speed-load').getAttribute('data-status'),'limited');
 // The one-button stepper goes round the speeds that are offered.
 await control.stepSpeed();assert.equal(sent.at(-1).speed,1);
 control.status={...control.status,speed:2,requested_speed:2,speed_limited:false};
 await control.stepSpeed();assert.equal(sent.at(-1).speed,4);
 // A light day keeps up the fastest step.
 control.status={...control.status,max_speed:10,capacity_x:37.5};control.paint();control.paintSpeedObservation();
 assert.ok([...control.speedButtons.values()].every(button=>!button.disabled));
 assert.equal(mount.querySelector('#scenario-speed-max').textContent,'×10+');
 control.stop();
});

test('opening the console hands the twin over before it draws anything', async () => {
  const {control, mount, sent, messages, settle} = harness();
  assert.equal(control.isOpen, false);
  await control.open();
  await settle();
  // The map is switched first, so the controls appear over the day rather than
  // over the live traffic.
  assert.deepEqual(sent[0], {action: 'open_control'});
  assert.ok(mount.querySelector('#scenario-console'), 'the console is on the page');
  assert.equal(control.isOpen, true);
  assert.match(messages[0][1], /비행계획 전환 중/);
  control.stop();
});

test('the dashboard reads out what the day is doing', async () => {
  const {control, mount, settle} = harness();
  await control.open();
  await settle();
  const figures = mount.querySelectorAll('.sc-figure').map(node => node.getAttribute('data-id'));
  assert.deepEqual(figures, FIGURES.map(item => item.id));
  assert.equal(mount.querySelector('#scenario-clock').textContent, '06:30:00');
  assert.match(mount.querySelector('#scenario-console').textContent, /2026-10-10/);
  // Everything on the stand and nothing flying, which is what the file says.
  const held = mount.querySelectorAll('.sc-figure').find(node => node.getAttribute('data-id') === 'parked');
  assert.match(held.textContent, /84/);
  const flights = mount.querySelectorAll('.sc-figure').find(node => node.getAttribute('data-id') === 'completed');
  assert.match(flights.textContent, /947/, 'and how many there are altogether');
  control.stop();
});

test('the last cancelled flights do not keep a day running or appear as arrivals',async()=>{
  const {control,mount,settle}=harness();
  await control.open();await settle();
  try{
    const send=patch=>{control.status={...control.status,...patch};control.paint();};
    const summary=()=>mount.querySelector('#scenario-overview').textContent;
    const phase=()=>mount.querySelector('#scenario-state').textContent;
    const figures=()=>Object.fromEntries(mount.querySelectorAll('.sc-figure').map(e=>[e.getAttribute('data-id'),e.textContent]));
    send({state:'playing',flights:5,flights_completed:2,cancelled:2,active:1,airborne:1,passengers_carried:3});
    assert.match(figures().passengers,/비행 중인 기체/);
    assert.match(figures().completed,/2편 취소/);
    assert.match(summary(),/지상 0대, 비행 1대/);
    send({active:0,airborne:0,flights_completed:3,charging_aircraft:4});
    assert.equal(phase(),'충전 중');
    assert.equal(summary(),'3편 도착, 2편 취소, 충전 4대');
    send({charging_aircraft:0});
    assert.equal(phase(),'운항 마무리');assert.equal(summary(),'3편 도착, 2편 취소');
    send({flights_completed:0,cancelled:5});
    assert.equal(summary(),'5편 모두 취소');assert.equal(phase(),'운항 마무리');
    send({state:'finished'});
    assert.equal(phase(),'종료');assert.equal(summary(),'5편 모두 취소');
    send({state:'playing',cancelled:4,flights_completed:0});
    assert.equal(phase(),'진행 중');
    send({state:'playing',cancelled:5,pilot_failures:1});
    assert.match(mount.querySelector('.sc-engine-note').textContent,/비행 오류/);
  }finally{control.stop();}
});

test('day figures show hold time and playback speed before advanced rendering information',async()=>{
  const {control,mount,settle,sent}=harness();
  await control.open();await settle();
  try{
    control.status={...control.status,state:'playing',name:'생성된 비행계획, 2212편',flights:2212,
      active:32,airborne:28,passengers_carried:81,flight_engine:'native-fastphysics-simpleflight',
      psu:{held:9,hold_seconds_mean:12.7,hold_seconds_max:130}};
    control.paint();mount.querySelector('#scenario-details').click();
    const info=mount.querySelector('#scenario-playback-info');
    assert.equal(info.tagName,'DETAILS');
    assert.ok(!info.open);
    assert.match(info.querySelector('summary').textContent,/선택 배속.*실제 배속.*재생 정보/);
    assert.ok(info.querySelector('#scenario-speed-max'));
    assert.match(info.textContent,/FastPhysics/);
    assert.equal(mount.querySelector('.sc-engine-note').hidden,true);
    assert.equal(mount.querySelector('.sc-day').textContent,'2026-10-10, 2,212편');
    assert.match(mount.querySelector('#scenario-figures').textContent,/12.7초.*9건.*2분 10초/);
    control.status={...control.status,active:0,flights_completed:2212,charging_aircraft:2};
    control.paint();
    assert.equal(mount.querySelector('.sc-engine-note').hidden,false);
    assert.match(mount.querySelector('.sc-engine-note').textContent,/충전/);
    info.open=true;
    mount.querySelector('#scenario-choose-speed').click();
    assert.equal(info.open,false);
    assert.equal(sent.length,1);
  }finally{control.stop();}
});

test('a day between final arrival and rollover explains the wait without masking pause or errors',async()=>{
  const {control,mount,settle}=harness();
  await control.open();await settle();
  const label=()=>mount.querySelector('#scenario-state').textContent;
  const line=()=>mount.querySelector('#scenario-overview').textContent;
  const note=()=>mount.querySelector('.sc-engine-note').textContent;
  const send=patch=>{control.status={...control.status,...patch};control.paint();};
  send({state:'playing',aircraft:16,finished:16,active:0,flights:8,flights_completed:8,
    time_s:27000,closes_s:26602,daily_repeat:true,charging_aircraft:1});
  assert.equal(label(),'충전 중');
  assert.equal(line(),'8편 도착, 충전 1대');
  assert.match(note(),/다음 날/);
  send({state:'paused'});
  assert.equal(label(),'일시정지 중');assert.match(line(),/8편 도착/);
  send({state:'playing',time_s:26000,charging_aircraft:0,daily_repeat:false});
  assert.equal(label(),'운항 마무리');
  assert.match(line(),/8편 도착/);assert.match(note(),/07:23:22/);
  send({time_s:27000,charging_aircraft:undefined});
  assert.equal(label(),'운항 마무리');assert.doesNotMatch(line(),/충전/);
  send({next_day_planning:true});
  assert.equal(label(),'다음 날 계획 중');assert.match(note(),/실제 종료 위치/);
  send({next_day_planning:false,state:'finished',next_day_error:'계획 오류'});
  assert.match(note(),/계획 오류/);
  send({next_day_error:'',state:'playing',flights_completed:7,charging_aircraft:4,active:1});
  assert.equal(label(),'진행 중');assert.match(line(),/지상 1대, 비행 0대/);
  send({flights:0,flights_completed:0,active:0});
  assert.equal(label(),'진행 중');assert.doesNotMatch(line(),/도착/);
  control.stop();
});

test('the console shows next-day planning and a stopped planning error', async () => {
  const {control, mount, settle} = harness();
  await control.open(); await settle();
  control.status = {...control.status, state: 'playing', next_day_planning: true};
  control.paint();
  assert.equal(mount.querySelector('#scenario-state').textContent, '다음 날 계획 중');
  assert.match(mount.querySelector('.sc-engine-note').textContent, /실제 종료 위치/);
  control.status = {...control.status, state: 'finished', next_day_planning: false,
    next_day_error: '배정 가능한 편이 없습니다'};
  control.paint();
  assert.match(mount.querySelector('.sc-engine-note').textContent, /다음 날 계획 실패/);
  control.stop();
});

test('rows the disk refuses are said once and stay readable on the console', async () => {
  const {control, mount, messages, settle} = harness();
  await control.open(); await settle();
  const alert = mount.querySelector('#scenario-alert'), line = mount.querySelector('#scenario-record-error');
  const poll = change => {control.status = {...control.status, ...change}; control.announce(control.status); control.paint();};
  poll({state: 'playing', recording: {rows: 40, events: 2, write_errors: 0}});
  assert.equal(alert.hidden, true); assert.equal(line.textContent, '');
  const before = messages.length;
  poll({recording: {rows: 40, events: 2, write_errors: 3}});
  poll({recording: {rows: 40, events: 2, write_errors: 1200}});
  assert.deepEqual(messages.slice(before), [['warning', '비행 기록 저장 실패, 저장 공간 확인']]);
  assert.equal(alert.hidden, false); assert.equal(line.textContent, '비행 기록 저장 실패 1,200회, 저장 공간 확인');
  poll({next_day_error: '계획 오류'});
  assert.match(alert.textContent, /다음 날 계획 실패: 계획 오류/); assert.match(alert.textContent, /저장 실패 1,200회/);
  poll({next_day_error: '', recording: {rows: 0, events: 0, write_errors: 0}});
  assert.equal(alert.hidden, true, 'the next day begins with files of its own');
  control.stop();
});

test('play, pause, stop, reset and the speeds are asked of the server', async () => {
  const {control, mount, sent, settle} = harness();
  await control.open();
  await settle();
  await mount.querySelector('#scenario-play').click();
  await settle();
  assert.deepEqual(sent[1], {action: 'play'});
  assert.equal(mount.querySelector('#scenario-play').disabled, true, 'it is already playing');
  assert.equal(mount.querySelector('#scenario-pause').disabled, false);
  await mount.querySelector('#scenario-speed-10').click();
  await settle();
  assert.deepEqual(sent[2], {speed: 10});
  assert.equal(mount.querySelector('#scenario-speed-10').getAttribute('aria-pressed'), 'true');
  assert.equal(mount.querySelector('#scenario-speed-1').getAttribute('aria-pressed'), 'false');
  await mount.querySelector('#scenario-pause').click();
  await settle();
  assert.deepEqual(sent[3], {action: 'pause'});
  await mount.querySelector('#scenario-stop').click();
  await settle();
  assert.deepEqual(sent[4], {action: 'stop'});
  await mount.querySelector('#scenario-reset').click();
  await settle();
  assert.deepEqual(sent[5], {action: 'reset'});
  // Every speed the server offers has a button, and no others.
  const offered = mount.querySelectorAll('.sc-speed').map(node => node.textContent);
  assert.deepEqual(offered, SPEEDS.map(speed => `×${speed}`));
  control.stop();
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

test('console clock uses the map interpolation clock and stops when closed',async()=>{
  const {control}=harness();await control.open();
  control.status={...STATUS,epoch_time:1000,time_s:23400};control.displayClock=()=>1000250;
  assert.equal(control.clockMillis(),1000250);
  control.paintClock();assert.equal(control.clock.textContent,'06:30:00');
  control.displayClock=()=>1001750;control.paintClock();assert.equal(control.clock.textContent,'06:30:02');
  control.destroy();assert.equal(control.clockMillis(),null);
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

test('the picture and the recording are of the screen, and the map takes them', async () => {
  const {control, mount, messages, settle} = harness();
  await control.open();
  await settle();
  mount.querySelector('#scenario-capture').click();
  assert.ok(messages.some(([kind]) => kind === 'capture'));
  const record = mount.querySelector('#scenario-record');
  record.click();
  assert.equal(control.recording, true);
  assert.equal(record.getAttribute('aria-pressed'), 'true');
  assert.match(record.textContent, /녹화 중/);
  record.click();
  assert.equal(control.recording, false);
  assert.deepEqual(messages.filter(([kind]) => kind === 'record').map(([, action]) => action),
    ['start', 'stop']);
  // The key C has one name everywhere, and P does what the button in sight does.
  assert.equal(mount.querySelector('#scenario-capture').textContent, '사진');
  assert.equal(control.filmed, '');
  control.recording = true; control.recordingFrom = Date.now() - 65000;
  assert.equal(control.filmed, '01:05');
  control.recording = false;
  const pressed = [];
  control.play = async () => {pressed.push('play');}; control.pause = async () => {pressed.push('pause');};
  control.playButton.hidden = false; control.playButton.disabled = false; control.pauseButton.hidden = true;
  assert.equal(control.togglePlay(), true);
  control.playButton.hidden = true; control.pauseButton.hidden = false; control.pauseButton.disabled = false;
  control.togglePlay();
  control.pauseButton.disabled = true; assert.equal(control.togglePlay(), false);
  assert.deepEqual(pressed, ['play', 'pause']);
  // A single flight has no day to name its files by.
  assert.match(control.fileStem(), /^aerodt_/); control.fileName = () => 'aerodt_flight_20261226_101500';
  assert.equal(control.fileStem(), 'aerodt_flight_20261226_101500'); control.fileName = () => '';
  // Closing a console that is recording saves what it has rather than losing it.
  const second = harness();
  await second.control.open();
  await second.settle();
  second.mount.querySelector('#scenario-record').click();
  await second.control.close();
  assert.equal(second.control.recording, false);
  assert.ok(second.messages.some(([kind, action]) => kind === 'record' && action === 'stop'));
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

test('a day that cannot be thrown away says so rather than holding the console open', async () => {
  const {control, mount, sent, messages, settle} = harness({
    unload: async () => {throw new Error('서버가 응답하지 않습니다');}});
  await control.open();
  await settle();
  await control.close();
  // The console has already gone and the twin is already back on the live
  // clock, so a failure here is reported, not raised at the operator.
  assert.equal(control.isOpen, false);
  assert.equal(mount.querySelectorAll('#scenario-console').length, 0);
  assert.deepEqual(sent.at(-1), {action: 'close_control'});
  assert.ok(messages.some(([state, message]) => state === 'warning' && /비행계획 내리기 실패/.test(message)));
});

test('the page forgets the plan and shuts the summary when the console closes', () => {
  // Nothing on screen may go on offering a replay that is over.
  assert.match(app, /onClose:\(\)=>\{[^}]*demandPanel\.forgetPlan\(\);demandSummary\.close\(\)/);
  assert.match(app, /unload:async id=>\{const response=await fetch\('\/api\/simulation\/scenario',\{method:'DELETE',[\s\S]*?'X-AeroDT-Scenario':id/);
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
  assert.equal(nodes['clock-mode'].textContent,'다수 비행');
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

// ---- the loader in the multi-flight card ----------------------------------
const DESCRIPTION = {
  schema_version: 1, state: 'ready', loaded: true, scenario_id: 'x-1', name: 'FPL_all.csv',
  speeds: SPEEDS, speed: 1,
  schedule: {flights: 947, aircraft: 84, vertiports: 16, passengers: 1511, unresolved: 26,
    window: {start: '06:30:00', end: '19:10:36'},
    by_seat_class: [{seats: 2, label: '2인승', asset_id: 'joby_s4', span_m: 8, flights: 386},
      {seats: 8, label: '8인승', asset_id: 'amvlab_evtol', span_m: 15, flights: 61}],
    model_spans: {joby_s4: 8, amvlab_evtol: 15}},
  initial_state: {placements: new Array(84).fill({}), reassigned: []},
  problems: [],
};

function panelHarness(load, describe) {
  const loaded = [], opened = [];
  const panel = new DemandPanel({
    api: {list: async () => ({vertiports: []})},
    document: fakeDocument,
    plans: {example: load ?? (async () => DESCRIPTION),
      describe: describe ?? (async () => ({schema_version: 1, state: 'idle', loaded: false, speeds: SPEEDS}))},
    onPlanLoaded: answer => {loaded.push(answer);},
    onControlPanel: answer => {opened.push(answer); return Promise.resolve(true);},
  });
  const body = new FakeElement('div');
  const settle = async () => {for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));};
  return {panel, body, loaded, opened, settle};
}

const file = (name = 'FPL_all.csv', text = 'a,b\n1,2\n') => ({name, text: async () => text});

test('a flight plan is loaded from a file and the card says what is in it', async () => {
  const {panel, body, loaded, settle} = panelHarness();
  panel.render(body);
  await panel.ready;
  await settle();
  const button = body.querySelector('#demand-plan-load');
  assert.ok(button, 'the card offers to load one');
  assert.match(button.textContent, /예시 비행계획 적용/);
  assert.equal(button.getAttribute('disabled'), null, 'false must not become an HTML disabled attribute');
  assert.equal(body.querySelector('#demand-plan-file'), null, 'only the configured example can be applied');
  await panel.loadPlan(file());
  await settle();
  // What the day contains, before anything is flown.
  const summary = body.querySelector('#demand-plan-summary');
  assert.match(summary.textContent, /947편/);
  assert.match(summary.textContent, /84대/);
  assert.match(summary.textContent, /06:30:00~19:10:36/);
  // One badge per cabin size, naming the model each is drawn with.
  const models = body.querySelector('#demand-plan-models');
  assert.match(models.textContent, /joby_s4/);
  assert.match(models.textContent, /amvlab_evtol/);
  // The 26 the file could not resolve are said before they are flown.
  assert.match(body.querySelector('#demand-plan').textContent, /26편/);
  // And the map was told how big to draw each cabin.
  assert.deepEqual(loaded, [DESCRIPTION]);
});

test('the plan names resource exclusions before opening the controls', async () => {
  const {panel,body,settle}=panelHarness(async()=>({...DESCRIPTION, schedule:{
    ...DESCRIPTION.schedule,requested_flights:948,flights:947,unresolved:0,
    planning_exclusions:[{flight_id:'FPL001953',origin:'VP015',destination:'VP013',
      required:10,capacity:8,code:'final_stand_capacity'}]}}));
  panel.render(body);
  await panel.ready;
  await panel.loadPlan(file());
  await settle();
  const text=body.querySelector('#demand-plan').textContent;
  assert.match(text,/요청 948편, 확정 947편, 제외 1편/);
  assert.match(text,/FPL001953.*VP015 → VP013.*최종 주기 10대.*주기장 8곳/);
  assert.doesNotMatch(text,/도착 미정 비행/);
});

test('loading says it is preparing, and a failure says what went wrong', async () => {
  let release;
  const waiting = new Promise(resolve => {release = resolve;});
  const {panel, body, settle} = panelHarness(async () => {await waiting; return DESCRIPTION;});
  panel.render(body);
  await panel.ready;
  await settle();
  const loading = panel.loadPlan(file());
  await settle();
  const pending=body.querySelector('#demand-plan-busy');
  assert.match(pending.textContent, /비행 준비 중/);
  assert.equal(pending.querySelector('.adt-loader__bar').getAttribute('aria-hidden'),'true');
  release();
  await loading;
  await settle();
  assert.equal(body.querySelectorAll('#demand-plan-busy').length, 0, 'and it stops saying so');

  const broken = panelHarness(async () => {throw new Error('필요한 열이 없습니다: off_block_time');});
  broken.panel.render(broken.body);
  await broken.panel.ready;
  await broken.settle();
  await broken.panel.loadPlan(file());
  await broken.settle();
  assert.match(broken.body.querySelector('#demand-plan-error').textContent, /필요한 열이 없습니다/);
  assert.equal(broken.body.querySelectorAll('#demand-plan-open').length, 0, 'nothing to open');
});

test('a day loaded before this page was opened is already on the card', async () => {
  // The server holds the day, not the page. Reloading the browser must not make
  // the operator load the same file again.
  const {panel, body, loaded, settle} = panelHarness(null, async () => DESCRIPTION);
  panel.render(body);
  await panel.ready;
  await settle();
  assert.match(body.querySelector('#demand-plan-summary').textContent, /947편/);
  assert.ok(body.querySelector('#demand-plan-open'), 'and it can be opened straight away');
  assert.deepEqual(loaded, [DESCRIPTION], 'the map is told the drawing sizes too');
  // A server with no day loaded leaves the card offering to load one.
  const empty = panelHarness();
  empty.panel.render(empty.body);
  await empty.panel.ready;
  await empty.settle();
  assert.equal(empty.body.querySelectorAll('#demand-plan-summary').length, 0);
  assert.match(empty.body.querySelector('#demand-plan-load').textContent, /예시 비행계획 적용/);
});

test('the console is opened from the card once a day is loaded', async () => {
  const {panel, body, opened, settle} = panelHarness();
  panel.render(body);
  await panel.ready;
  await settle();
  assert.equal(body.querySelectorAll('#demand-plan-open').length, 0, 'not before a plan is loaded');
  await panel.loadPlan(file());
  await settle();
  const open = body.querySelector('#demand-plan-open');
  assert.match(open.textContent, /운항 모드로 전환/);
  await panel.openControlPanel();
  await settle();
  assert.deepEqual(opened, [DESCRIPTION]);
});

test('the page wires the console to the map, and the styles exist', () => {
  assert.match(app, /new ScenarioControl\(\{api:scenarioApi/);
  assert.match(app, /onCapture:name=>liveGlobe\?\.captureImage\(name\)/);
  assert.match(app, /onRecord:\(action,name\)=>action==='start'/);
  assert.match(app, /plans:scenarioApi/);
  // Opening the console also carries the plan's answer about whether one of
  // its aircraft is to be flown by hand.
  // Opening the console carries the plan's answer about flying one of its
  // aircraft by hand, and refuses while a single flight already has the globe.
  assert.match(app, /onControlPanel:async\(plan,manual\)=>\{/);
  assert.match(app, /manualAssignment\.setRequest\(manual\);\s*const status=await scenarioControl\.open\(plan\.scenario_id\);/);
  assert.match(app, /mainWorkspace\.active\?\.kind==='work-simulation'\)mainWorkspace\.minimize\(\);/);
  assert.match(app, /if\(planPanel\.displayedPlan\)\{[\s\S]{0,240}?현재 비행 종료 후 다수 비행/);
  assert.match(app, /setModelSpans\(answer\?\.schedule\?\.model_spans\)/);
  // The map takes the picture off its own canvas in the frame it draws.
  assert.match(globe, /captureImage\(name='aerodt\.png'\)/);
  assert.match(globe, /this\.capture\.still\(scene\.canvas,\(\)=>\{scene\.initializeFrame\(\);scene\.render\(\);\}\)/);
  // Both leave with the mark on them, so a picture that goes anywhere says
  // where it came from, and a recording is worth the pixels it is made of.
  assert.match(viewCapture, /drawBranded\(this\.context, source/);
  assert.match(viewCapture, /videoBitsPerSecond: recordingBitrate\(source\.width, source\.height, FILM_FPS\)/);
  assert.match(globe, /enabled:!this\.transitioning&&!this\.recorder/,
    'and a recording is drawn at full resolution rather than the moving-camera budget');
  // A recording is taken straight off the scene's canvas and carries no mark.
  // Stamping one means copying every frame into a canvas of our own, and this
  // canvas does not preserve its drawing buffer, so any copy later than the
  // render that filled it gets a cleared one: the map comes out black under the
  // mark. A still is drawn and read in one block, so that one keeps its mark.
  assert.match(globe, /this\.capture\.startFilm\(this\.viewer\.scene\.canvas/);
  assert.match(viewCapture, /source\.captureStream\?\.\(FILM_FPS\)/);
  assert.doesNotMatch(viewCapture, /postRender/);
  assert.match(css, /\.scenario-console\{/);
  assert.match(css, /\.sc-figure\[data-id=holding\]>strong\{/);
});

test('minimised, the console is one row under the clock and nothing else', async () => {
  // The map is what the operator came to watch. The readings are a click away.
  const {control, mount, settle} = harness();
  await control.open();
  await settle();
  const console_ = mount.querySelector('#scenario-console');
  assert.equal(console_.getAttribute('data-minimised'), 'false');
  mount.querySelector('#scenario-close').click();
  assert.equal(console_.getAttribute('data-minimised'), 'true');
  for (const id of ['#scenario-mini-play', '#scenario-mini-pause', '#scenario-mini-speed',
    '#scenario-mini-capture', '#scenario-mini-record', '#scenario-mini-close'])
    assert.ok(mount.querySelector(id), `${id} is on the small bar`);
  // The day's clock stays: it is the one reading that says where the day is.
  assert.equal(mount.querySelector('#scenario-mini-clock').textContent, '06:30:00');
  mount.querySelector('#scenario-restore').click();
  assert.equal(console_.getAttribute('data-minimised'), 'false');
  assert.ok(mount.querySelector('#scenario-figures'), 'the dashboard is back');
  control.stop();
});

test('the small bar drives the same day as the full one', async () => {
  const {control, mount, sent, settle} = harness();
  await control.open();
  await settle();
  control.setMinimised(true);
  mount.querySelector('#scenario-mini-play').click();
  await settle();
  assert.deepEqual(sent.at(-1), {action: 'play'});
  mount.querySelector('#scenario-mini-pause').click();
  await settle();
  assert.deepEqual(sent.at(-1), {action: 'pause'});
  control.stop();
});

test('one speed button steps up, wraps round, and the right button is the way back to real time', async () => {
  const {control, mount, sent, settle} = harness();
  await control.open();
  await settle();
  control.setMinimised(true);
  const button = mount.querySelector('#scenario-mini-speed');
  assert.equal(button.textContent, '×1');
  button.click();
  await settle();
  assert.deepEqual(sent.at(-1), {speed: SPEEDS[1]});
  assert.equal(button.textContent, `×${SPEEDS[1]}`);
  // From the fastest it comes round to the slowest rather than stopping dead.
  await control.setSpeed(SPEEDS.at(-1));
  await settle();
  button.click();
  await settle();
  assert.deepEqual(sent.at(-1), {speed: SPEEDS[0]});
  // The right button goes straight back, and does not leave a menu over the map.
  await control.setSpeed(SPEEDS[2]);
  await settle();
  let defaultPrevented = false;
  button.oncontextmenu({preventDefault: () => {defaultPrevented = true;}});
  await settle();
  assert.equal(defaultPrevented, true);
  assert.deepEqual(sent.at(-1), {speed: SPEEDS[0]});
  control.stop();
});

test('a recording says that it is running and for how long', async () => {
  const {control, mount, settle} = harness();
  await control.open();
  await settle();
  const badge = mount.querySelector('#scenario-recording');
  assert.equal(badge.hidden, true, 'nothing is claimed before anything is recorded');
  control.toggleRecording();
  control.recordingFrom = Date.now() - 72_000;
  control.paintRecording();
  assert.equal(badge.hidden, false);
  assert.match(badge.textContent, /녹화 중 01:12/);
  assert.match(mount.querySelector('#scenario-mini-recording').textContent, /01:12/,
    'the small bar says it too, so neither view has to be the trusted one');
  control.stopRecording();
  assert.equal(badge.hidden, true);
  assert.equal(mount.querySelector('#scenario-recording').textContent, '');
  control.stop();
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
  const styles = darkCss(readFileSync(new URL('styles.css', web), 'utf8'));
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
  // A light travelling round the edge, and a colour, so the difference is
  // visible from across the room without reading anything.
  assert.match(styles, /#clock\[data-mode\]:not\(\[data-mode=live\],\[data-mode=flight\]\)::before\{[^}]*conic-gradient/);
  // Written out rather than the zero-stop shorthand: that masked nothing, and
  // the ring came out as a teal panel over the clock instead of a line round it.
  assert.match(styles, /mask:linear-gradient\(#000,#000\) content-box/);
  assert.doesNotMatch(styles, /#clock\[data-mode[^{]*\]::after/, 'no glow, just the line');
  assert.match(styles, /@keyframes clock-orbit/);
  // The angle of the gradient is what moves. Rotating the element instead spun
  // the whole rounded rectangle like a pinwheel.
  assert.match(styles, /@property --clock-orbit\{syntax:'<angle>'/);
  assert.match(styles, /@keyframes clock-orbit\{to\{--clock-orbit:360deg\}\}/);
  assert.doesNotMatch(styles, /@keyframes clock-orbit\{to\{transform/);
  assert.match(styles, /conic-gradient\(from var\(--clock-orbit\)/);
  // Turning is how the ring says it, so it still turns for somebody who asked
  // for less motion - at less than half the speed.
  assert.match(styles, /prefers-reduced-motion:reduce\)\{#clock\[data-mode\]:not\(\[data-mode=live\],\[data-mode=flight\]\)::before\{animation-duration:4s\}/);
});

test('each mode rings the clock in the colour it is already known by', () => {
  const styles = darkCss(readFileSync(new URL('styles.css', web), 'utf8'));
  // The same colours the role badge uses, so the ring and the badge under it
  // are plainly the same statement rather than two.
  assert.match(styles, /#clock\[data-mode=scenario\]\{--clock-ring:#7be7ff/);
  assert.match(styles, /#clock\[data-mode=psu\]\{--clock-ring:#7fe9f5/);
  assert.match(styles, /#clock\[data-mode=vertiport\]\{--clock-ring:#7fe0a3/);
  assert.match(styles, /#role-badge\{[^}]*background:#7fe9f5/, 'PSU, the badge\'s own cyan');
  assert.match(styles, /#role-badge\[data-role=vertiport\]\{background:#7fe0a3/, 'and the vertiport green');
  // One ring, drawn from whichever colour the mode set.
  assert.match(styles, /conic-gradient\(from var\(--clock-orbit\),var\(--clock-ring-dim\)/);
  assert.match(styles, /#clock-mode\{[^}]*background:var\(--clock-ring,#7be7ff\)/, 'and the tag matches it');
});

test('the minimised bar and the recording mark are styled', () => {
  assert.match(css, /\.scenario-console\[data-minimised=true\] \.sc-figures/);
  assert.match(css, /\.scenario-console\[data-minimised=true\] \.sc-mini\{display:flex\}/);
  assert.match(css, /\.sc-rec\{[^}]*animation:sc-rec-pulse/);
});

test('a display clock anchored to another day cannot make the console read 702 hours', async () => {
  // A generated plan carries no date, so it is anchored to today; a day loaded
  // before it was anchored to its own. Ticking the console by the difference
  // between the two showed the clock a month into the future.
  const {control} = harness();
  await control.open();
  const midnight = 1789000000;
  control.status = {...STATUS, epoch_time: midnight + 23400, time_s: 23400};

  // The two agree: the clock ticks smoothly between polls, as it should.
  control.displayClock = () => (midnight + 23400 + 1.6) * 1000;
  control.paintClock();
  assert.equal(control.clock.textContent, '06:30:02', 'a second and a half past the poll');

  // Twenty-nine days apart, which is what the operator saw.
  control.displayClock = () => (midnight + 23400 + 29 * 86400) * 1000;
  control.paintClock();
  assert.equal(control.clock.textContent, '06:30:00', 'the status second, not 702:30:00');
  assert.equal(control.clockMillis(), (midnight + 23400)*1000, 'the top bar follows the same day');

  // And a day behind is no better than a day ahead.
  control.displayClock = () => (midnight + 23400 - 29 * 86400) * 1000;
  control.paintClock();
  assert.equal(control.clock.textContent, '06:30:00');

  assert.equal(control.clockMillis(), (midnight + 23400)*1000);
  control.displayClock=()=>NaN;
  assert.equal(control.clockMillis(), (midnight + 23400)*1000);
  // The bound is wide enough for any poll and far short of a day.
  assert.ok(MAX_CLOCK_DRIFT_S > 10 && MAX_CLOCK_DRIFT_S < 3600);
  control.stop();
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

test('closing the full panel folds it without any write, explicit end is confirmed once', async()=>{
  const {control,mount,sent,settle}=harness();
  await control.open(); await control.play(); const n=sent.length;
  mount.querySelector('#scenario-close').click();
  assert.equal(control.minimised,true); assert.equal(control.isOpen,true);
  assert.equal(control.status.state,'playing'); assert.equal(sent.length,n);
  mount.querySelector('#scenario-restore').click();
  assert.equal(control.minimised,false);
  mount.querySelector('#scenario-end').click();
  assert.match(mount.querySelector('#scenario-end-prompt').textContent,/FPL_all/);
  mount.querySelector('#scenario-end-cancel').click();
  assert.equal(sent.length,n);
  mount.querySelector('#scenario-end').click();
  mount.querySelector('#scenario-end-confirm').click();
  mount.querySelector('#scenario-end-confirm').click();
  await settle();
  assert.deepEqual(sent.slice(n).map(r=>r.action),['close_control','unload']);
  assert.equal(control.isOpen,false);
  control.destroy();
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

test('recovery after failed unload only retries the same inactive plan',async()=>{
  const calls=[];
  const {control,mount}=harness({
    control:async body=>{calls.push(body.action);return {...STATUS,control_open:body.action==='open_control'};},
    status:async()=>({...STATUS,control_open:false}),
    unload:async()=>{calls.push('unload');if(calls.length===3)throw Error('offline');return {loaded:false};}
  });
  await control.open();await control.close();
  assert.ok(mount.querySelector('#scenario-unload-retry'));
  await control.retryUnload();
  assert.deepEqual(calls,['open_control','close_control','unload','unload']);
  assert.equal(mount.querySelector('#scenario-unload-retry'),null);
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

test('the recovery action stays legible before a long scenario name on a narrow map',async()=>{
  const scenario='여의도에서 잠실까지 복수 기체 운항 기록 2026-12-12';
  const {control,mount,sent}=harness({status:async()=>({...STATUS,name:scenario})});
  await control.offerResume();
  const button=mount.querySelector('#scenario-resume');
  assert.ok(button.textContent.startsWith('운항 제어 다시 열기'));
  assert.equal(button.querySelector('.sc-recover-name').textContent,scenario);
  assert.match(css,/\.sc-recover-name\s*\{[^}]*margin-inline-start:\s*[68]px/);
  assert.equal(button.getAttribute('title'),scenario);
  assert.deepEqual(sent,[]);
});

test('recovery, opening and exit identify an automatically generated schedule once', async()=>{
  const current={...STATUS,name:'생성된 비행계획, 2212편',flights:2212};
  const {control,mount,messages,settle}=harness({status:async()=>current,control:async()=>current});
  try{
    await control.offerResume();
    assert.equal(mount.querySelector('.sc-recover-name').textContent,'2026-10-10, 2,212편');
    await control.open();await settle();
    assert.equal(messages.at(-1)[1],'2026-10-10, 2,212편 재생 준비');
    control.requestEnd();
    assert.match(mount.querySelector('#scenario-end-prompt').textContent,/2026-10-10, 2,212편 운항 기록/);
    for(const id of ['scenario-end','scenario-mini-close']){
      assert.match(mount.querySelector('#'+id).textContent,/운항 끝내기/);
    }
    assert.match(mount.querySelector('#scenario-end-confirm').textContent,/저장 후 종료/);
    assert.doesNotMatch(mount.querySelector('#scenario-end-prompt').textContent,/생성된 비행계획/);
    control.status={...current,name:'한강 노선'};
    control.paint();
    assert.equal(mount.querySelector('.sc-day').textContent,'2026-10-10, 한강 노선');
    control.requestEnd();
    assert.match(mount.querySelector('#scenario-end-prompt').textContent,/한강 노선 운항 기록/);
  }finally{control.destroy();}
});

test('day playback starts in a single row, keeps one transport action and exposes one group at a time',async()=>{
  const {control,mount,sent,settle}=harness();
  const find=id=>mount.querySelector('#scenario-'+id);
  await control.open(); await settle();
  try{
    assert.equal(find('play').hidden,false);
    assert.equal(find('pause').hidden,true);
    assert.equal(find('details-panel').hidden,true);
    assert.equal(find('speed-panel').hidden,true);
    assert.equal(find('more-panel').hidden,true);
    assert.match(find('overview').textContent,/947/);
    assert.equal(find('minimise'), null, 'one folding control is enough');
    find('details').click();
    assert.equal(find('details-panel').hidden,false);
    assert.equal(find('details').getAttribute('aria-expanded'),'true');
    find('choose-speed').click();
    assert.equal(find('details-panel').hidden,true);
    assert.equal(find('speed-panel').hidden,false);
    assert.equal(sent.length,1,'opening a group must never change a flight');
    find('speed-2').click();await settle();
    assert.equal(find('speed-panel').hidden,true);
    assert.equal(find('choose-speed').textContent,'×2');
    find('play').click();await settle();
    assert.equal(find('play').hidden,true);
    assert.equal(find('pause').hidden,false);
    find('more').click();
    assert.equal(find('more-panel').hidden,false);
    find('console').onkeydown({key:'Escape',stopPropagation(){},preventDefault(){}});
    assert.equal(find('more-panel').hidden,true);
    find('more').click();
    find('end').click();
    assert.equal(find('more-panel').hidden,true);
    assert.equal(find('end-prompt').hidden,false);
    find('end-cancel').click();
    find('details').click();
    find('close').click();
    assert.equal(find('details-panel').hidden,true);
    assert.equal(find('mini-play').hidden,true);
    assert.equal(find('mini-pause').hidden,false);
    assert.equal(sent.at(-1).action,'play');
  }finally{control.stop();}
});

test('a failed flight is visible even with detail folded and a new day cannot reuse an old popup',async()=>{
  const {control,mount,settle}=harness();
  await control.open(); await settle();
  try{
    control.status={...STATUS,pilot_failures:1};control.paint();
    assert.equal(mount.querySelector('#scenario-alert').hidden,false);
    assert.match(mount.querySelector('#scenario-alert').textContent,/1대/);
    assert.equal(mount.querySelector('#scenario-play').disabled,true);
    control.status={...STATUS,state:'finished'};control.paint();
    assert.equal(mount.querySelector('#scenario-alert').hidden,true);
    assert.equal(mount.querySelector('#scenario-restart').hidden,false);
    assert.equal(mount.querySelector('#scenario-play').hidden,true);
  }finally{control.stop();}
});

test('switching tasks sets an owned day aside without stopping, releasing or changing its clock',async()=>{
  const {control,mount,sent,settle}=harness();
  await control.open();await settle();
  try{
    const clock=control.clockMillis(),day=control.status.scenario_id;
    const more=mount.querySelector('#scenario-more');more.click();
    const before=sent.length;
    assert.equal(control.setAside(true),true);
    assert.equal(control.isOpen,true);
    assert.equal(control.root.hidden,true);
    assert.equal(more.getAttribute('aria-expanded'),'false');
    assert.equal(control.clockMillis(),null);
    assert.equal(control.setAside(true),false);
    assert.equal(control.setAside(false),true);
    assert.equal(control.root.hidden,false);
    assert.equal(control.clockMillis(),clock);
    assert.equal(control.status.scenario_id,day);
    assert.equal(sent.length,before);
    control.requestEnd(more);
    control.setAside(true);control.setAside(false);
    assert.equal(control.endPrompt.hidden,true);
    assert.equal(control.endId,null);
  }finally{control.destroy();}
  assert.equal(control.setAside(true),false);
});

test('send the departure sample once on initial play, never on resume, and report the confirmed state', async()=>{
 const {control,sent}=harness();
 const states=[];
 control.onStatus=status=>states.push(status.state);
 control.departure=()=>({flight_weather:{temperature_c:6}});
 try{
   await control.open();
   await control.play();await control.pause();
   assert.equal(control.stateChip.textContent,'일시정지 중','a paused status is distinct from the pause action');
   await control.play();
   const plays=sent.filter(x=>x.action==='play');
   assert.deepEqual(plays,[{action:'play',flight_weather:{temperature_c:6}},{action:'play'}]);
   assert.deepEqual(states,['ready','playing','paused','playing']);
 }finally{control.destroy();}
});

test('the day bar keeps its own time only while the same main clock is out of view',async()=>{
  const {control,settle}=harness();
  await control.open();await settle();
  try{
    const clock={dataset:{source:'scenario'},getBoundingClientRect:()=>({width:177})};
    control.document.getElementById=id=>id==='state-time'||id==='clock-mode'?clock:null;
    control.measure();
    assert.equal(control.root.getAttribute('data-shared-clock'),'true');
    clock.getBoundingClientRect=()=>({width:0});control.measure();
    assert.notEqual(control.root.getAttribute('data-shared-clock'),'true');
    assert.equal(control.clock.textContent,'06:30:00');
  }finally{control.destroy();}
});

test('the console explains an automatic speed between presets and focuses the closest usable step', async ()=>{
  const {control,mount}=harness();
  await control.open();
  try{
    control.status={...STATUS,state:'playing',requested_speed:10,speed:5,max_speed:5,speed_limited:true};
    control.paint();
    let focused=false;
    control.speedButtons.get(4).focus=()=>{focused=true;};
    const opener=mount.querySelector('#scenario-choose-speed');
    assert.equal(opener.textContent,'자동 ×5');
    assert.match(opener.title,/요청 ×10/);
    assert.match(opener.getAttribute('aria-label'),/×5/);
    assert.match(control.miniSpeed.textContent,/자동 ×5/);
    opener.click();
    assert.ok(focused);
    assert.match(mount.querySelector('#scenario-speed-panel').textContent,/요청 ×10.*자동 조절/);
    control.status={...STATUS,state:'playing',speed:10,requested_speed:10};
    control.paint();
    assert.equal(opener.textContent,'×10');
    assert.doesNotMatch(mount.querySelector('#scenario-speed-panel').textContent,/자동 조절/);
    assert.equal(control.speedButtons.get(10).getAttribute('aria-pressed'),'true');
  }finally{control.stop();}
});

test('a paused day identifies the affected flight without requiring a reset or mixing in the last failure', async ()=>{
  const {control,mount,sent}=harness();
  await control.open();
  const selected=[];control.onInspectFlight=id=>selected.push(id);
  try{
    const failure={flight_id:'FPL000005',aircraft_id:'UAM0128',time_s:23827.6,origin:'인천',destination:'수서',cause:'below_altitude'};
    control.status={...STATUS,state:'paused',pilot_failures:1,pilot_failure:failure};control.paint();
    const alert=mount.querySelector('#scenario-alert'),inspect=mount.querySelector('#scenario-failed-flight');
    for(const word of ['06:37:08','FPL000005','UAM0128','인천 → 수서','계획 고도','처음으로'])assert.ok(alert.textContent.includes(word),word);
    const before=sent.length;
    assert.equal(inspect.hidden,false);inspect.click();
    assert.deepEqual(selected,['FPL000005']);assert.equal(sent.length,before);
    assert.equal(control.minimised,true);
    assert.equal(mount.querySelector('#scenario-mini-failure').hidden,false);
    mount.querySelector('#scenario-mini-failure').click();assert.equal(selected.length,2);
    control.setMinimised(false);
    control.status.pilot_failure={...failure,cause:'waypoint_timeout'};control.paint();
    assert.match(alert.textContent,/경유점/);
    control.status={...STATUS,state:'paused',pilot_failures:1};control.paint();
    assert.equal(inspect.hidden,true);
    assert.doesNotMatch(alert.textContent,/UAM0128/);
    control.status=STATUS;control.paint();assert.equal(alert.hidden,true);
    assert.equal(mount.querySelector('#scenario-mini-failure').hidden,true);
  }finally{control.stop();}
});

test('the clock rail shows scheduled time and totals independently of completed flights',async()=>{
  const {control,mount,sent}=harness();
  await control.open();
  try{
    const line=mount.querySelector('#scenario-overview');
    const track=mount.querySelector('.sc-progress');
    assert.match(line.textContent,/기체 84대/);
    assert.match(line.textContent,/전체 947편/);
    assert.equal(track.getAttribute('role'),'progressbar');
    assert.equal(track.getAttribute('aria-valuenow'),'0');
    assert.equal(control.opens.textContent,'06:30');
    assert.equal(control.closes.textContent,'19:10:36');
    control.status={...STATUS,state:'playing',active:6,flights_completed:52,progress:.414};
    control.paint();
    assert.match(line.textContent,/지상 6대, 비행 0대/);
    assert.match(line.textContent,/완료 52 \/ 947편/);
    assert.equal(track.getAttribute('aria-valuenow'),'41.4');
    assert.equal(control.progressBar.style.width,'41.4%');
    assert.deepEqual(sent,[{action:'open_control'}]);
  }finally{control.destroy();}
});

test('the opening minutes show elapsed time and separate taxiing from flying before any arrivals',async()=>{
  const {control,sent}=harness();
  await control.open();
  try{
    const paint=(seconds,airborne)=>{
      control.status={...STATUS,state:'playing',aircraft:132,parked:127,active:5,airborne,
        flights:2016,flights_started:5,flights_completed:0,closes_s:77373,
        time_s:23400+seconds,progress:seconds/(77373-23400)};
      control.paint();
    };
    paint(114,0);
    assert.equal(control.activity.textContent,'지상 5대, 비행 0대');
    assert.equal(control.completion.textContent,'완료 0 / 2,016편');
    assert.equal(control.progressValue.textContent,'0.21%');
    assert.equal(control.progressTrack.getAttribute('aria-valuenow'),'0.21');
    assert.equal(control.progressBar.style.width,'0.21%');
    paint(125,1);assert.equal(control.activity.textContent,'지상 4대, 비행 1대');
    paint(135,5);assert.equal(control.activity.textContent,'지상 0대, 비행 5대');
    paint(145,undefined);assert.equal(control.activity.textContent,'운항 중 5대');
    assert.deepEqual(sent,[{action:'open_control'}]);
  }finally{control.destroy();}
});

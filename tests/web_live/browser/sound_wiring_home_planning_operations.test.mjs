// What the home screen, mission planning, the operation console and the operations analysis ask the
// interface sounds for (2026-12-09 sound plan, tables 10.1, 10.6, 10.7 and 10.10). Who plays a sound and
// when one may be heard is shell/sound's (interface_sound.test.mjs); this is about the asking: which press
// is marked as what, and that something which arrives by itself is said once, not on every poll.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {miniDocument, miniEvent} from './shell_dom.mjs';
import {CUE_EVENT} from '../../../platform/web/shell/sound/cue.js';
import {InterfaceSound} from '../../../platform/web/shell/sound/interface_sound.js';
import {pressCue, toggleCue, toggleState} from '../../../platform/web/shell/sound/press_cues.js';
import {SimulationPanel} from '../../../solutions/aam/integrated_operations/ui/planning/simulation_panel.js';
import {RunningStrip} from '../../../solutions/aam/integrated_operations/ui/operations/running_strip.js';
import {DayPlan} from '../../../solutions/aam/integrated_operations/ui/planning/day_plan.js';
import {ScenarioControl, SPEEDS, statusMarks} from '../../../solutions/aam/integrated_operations/ui/operations/scenario_control.js';

class PlainEvent {constructor(type, {detail} = {}) {this.type = type; this.detail = detail;}}
const settle = async () => {for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));};

// A page of the panels' fake DOM that hears what is asked of the interface sounds.
function hearing() {
  const heard = [], listeners = [];
  const document = {...fakeDocument, body: new FakeElement('body'), hidden: false, defaultView: {CustomEvent: PlainEvent},
    addEventListener: (type, listener) => {listeners.push([type, listener]);},
    removeEventListener: (type, listener) => {const at = listeners.findIndex(entry => entry[0] === type && entry[1] === listener); if (at >= 0) listeners.splice(at, 1);},
    dispatchEvent: event => {
      if (event.type === CUE_EVENT) heard.push(event.detail);
      for (const [type, listener] of [...listeners]) if (type === event.type) listener(event);
      return true;
    }};
  // What was asked for since the last look, by name.
  const take = () => heard.splice(0).map(detail => detail.kind);
  return {document, heard, take, down: () => document.dispatchEvent({type: 'pointerdown', isTrusted: true})};
}
// The same on the shell's small DOM, whose elements the press rules can read.
function miniHearing() {
  const document = miniDocument(), heard = [];
  document.defaultView = {CustomEvent: PlainEvent};
  document.addEventListener(CUE_EVENT, event => heard.push(event.detail));
  return {document, heard, take: () => heard.splice(0).map(detail => detail.kind),
    down: () => document.documentElement.dispatchEvent(miniEvent('pointerdown', {isTrusted: true}))};
}
// The interface sounds themselves on such a page, playing into nothing: what is really heard, after
// shell/sound's own rules (one action one sound, repeat gaps, a window only when it was asked for).
function audible(page) {
  const sources = [];
  const node = extra => ({connect() {}, disconnect() {}, ...extra});
  const context = {state: 'running', sampleRate: 48000, currentTime: 0, destination: {},
    createGain: () => node({gain: {value: 1, setTargetAtTime() {}}}), createStereoPanner: () => node({pan: {value: 0}}),
    createBuffer: (channels, length) => ({length, copyToChannel() {}}),
    createBufferSource: () => {const source = node({playbackRate: {value: 1}, start() {sources.push(source);}}); return source;},
    resume: () => Promise.resolve(), suspend: () => Promise.resolve(), close: () => Promise.resolve()};
  let now = 10000;
  const sound = new InterfaceSound({document: page.document, window: {matchMedia: () => ({matches: false}), CustomEvent: PlainEvent},
    storage: {getItem: () => null, setItem() {}}, cues: {renderCue: () => new Float32Array(8)}, createContext: () => context,
    clock: () => now, random: () => .5}).start();
  const played = [], play = sound.play.bind(sound);
  sound.play = (kind, options, mix) => {played.push(kind === 'ui.step' ? `ui.step x${options.step}` : kind); return play(kind, options, mix);};
  return {sound,
    // Everything heard since the last look; what was playing has ended by then.
    take: () => {for (const source of sources.splice(0)) source.onended?.(); return played.splice(0);},
    // The viewer presses something `ms` later (a press is what a window's sound waits for).
    later: (ms, press = true) => {now += ms; if (press) page.down();}};
}
// The sound a press on `node` is heard as, by the press rules themselves: a named sound (a step with
// its place), what a switch did, or null for silence.
function pressed(document, node) {
  const found = pressCue(node, document);
  if (!found) {node.click(); return null;}
  if (found.kind) {node.click(); return found.kind === 'ui.step' ? `ui.step ${found.detail.index}` : found.kind;}
  const before = toggleState(found.toggle);
  node.click();
  return toggleCue(before, toggleState(found.toggle), found.group);
}

// ---- home (10.1) -----------------------------------------------------------------------------------------
test('what leads somewhere ticks: a card of home, a row of the sidebar, of a small menu and of the search', () => {
  const {document} = miniHearing();
  for (const name of ['home-card', 'adt-nav__row', 'adt-menu__row', 'search-row']) {
    const node = document.createElement('button'); node.className = name;
    assert.deepEqual(pressCue(node, document), {kind: 'ui.tick', detail: {}}, name);
  }
  for (const [file, name] of [['home', 'home-card'], ['app_sidebar', 'adt-nav__row'], ['command_palette', 'search-row']])
    assert.ok(readFileSync(new URL(`../../../platform/web/shell/${file}.js`, import.meta.url), 'utf8').includes(name), file);
});

// ---- mission planning and the schedule (10.6) ------------------------------------------------------------
const REVIEW = {review_id: 'R1', vertiports: {S: '서울', Y: '용산'}, summary: {flights: 1, used_aircraft: 1, carried_passengers: 3, unserved_passengers: 2},
  flights: [{flight_plan_id: 'F1', aircraft_id: 'A1', origin_vertiport_id: 'S', destination_vertiport_id: 'Y', off_block_s: 86300, touchdown_s: 86500,
    route_path: [], passenger_count: 3, seat_capacity: 4}], demand: []};

const record = (id, name, gates, longitude) => ({id, name, gates, fatos: [{role: 'both'}], heading_deg: 0,
  latitude: 37.5, longitude, layout: {frame: {latitude: 37.5, longitude, altitude_m: 20, heading_deg: 0}}});
const RECORDS = [record('vp-1', '여의도', 4, 126.93), record('vp-2', '강남', 6, 127.03), record('vp-3', '김포', 2, 126.79)];

// ---- the operation console (10.7) ------------------------------------------------------------------------
const STATUS = {schema_version: 1, state: 'ready', loaded: true, control_open: true, scenario_id: 'x-1', name: 'day', date: '2026-12-09',
  speeds: SPEEDS, speed: 1, requested_speed: 1, speed_limited: false, clock: '06:30:00', time_s: 23400, progress: 0,
  aircraft: 4, flights: 10, pilot_failures: 0, next_day_error: '', psu: {}};

async function operating(first = {}, {capture = true} = {}) {
  const page = miniHearing(), sent = []; page.document.head ??= page.document.createElement('head');
  let status = {...STATUS, ...first};
  const api = {status: async () => status,
    control: async body => {
      sent.push(body);
      if (body.action === 'play') status = {...status, state: 'playing'};
      if (body.action === 'pause') status = {...status, state: 'paused'};
      if (body.action === 'stop') status = {...status, state: 'finished'};
      if (body.action === 'reset') status = {...STATUS};
      if (body.speed) status = {...status, speed: body.speed, requested_speed: body.speed};
      return status;
    }};
  const control = new ScenarioControl({api, document: page.document, mount: () => page.document.body, monotonicNow: () => 0, strip: (owner, host) => new RunningStrip({document: page.document, host, control: owner}),
    onCapture: () => capture, onRecord: () => true});
  await control.open();
  const $ = id => page.document.getElementById(id);
  // The server's day moves on by itself, and the console finds out at its next poll.
  const poll = async (change = {}) => {status = {...status, ...change}; await control.refresh(); return page.take();};
  return {...page, control, sent, $, poll, press: async id => {const kind = pressed(page.document, $(id)); await control.pending; return kind;}};
}

test('statusMarks reads what of a status is worth a sound', () => {
  assert.deepEqual(statusMarks(null), {finished: false, error: false, failed: false, unwritten: false, limit: null});
  assert.deepEqual(statusMarks({state: 'finished', next_day_error: '게이트 미확인', pilot_failures: 2, speed_limited: true, scenario_id: 'd1', requested_speed: 8, recording: {write_errors: 3}}),
    {finished: true, error: true, failed: true, unwritten: true, limit: 'd1|8'});
  assert.deepEqual(statusMarks({state: 'playing', next_day_error: '', pilot_failures: 0, speed_limited: false}),
    {finished: false, error: false, failed: false, unwritten: false, limit: null});
});

test('the console announces what the day does by itself once, and not on every poll', async () => {
  const c = await operating();
  try {
    await c.control.play(); c.take();
    assert.deepEqual(await c.poll(), []);
    assert.deepEqual(await c.poll({time_s: 30000, progress: .5}), []);
    // The day ends by itself.
    assert.deepEqual(await c.poll({state: 'finished', progress: 1}), ['ntf.end']);
    assert.deepEqual(await c.poll(), []);
    assert.deepEqual(await c.poll(), [], 'finished for an hour is said once');

    // The next day cannot be planned: the day is over too, and one poll makes one sound, the gravest.
    await c.control.reset(); await c.control.play(); c.take();
    assert.deepEqual(await c.poll({state: 'finished', next_day_error: '기체의 최종 게이트 미확인'}), ['ntf.error']);
    assert.deepEqual(await c.poll(), []);

    // A flight fails: the day pauses and the console says to reset.
    await c.control.reset(); await c.control.play(); c.take();
    assert.deepEqual(await c.poll({state: 'paused', pilot_failures: 1}), ['ntf.caution']);
    assert.deepEqual(await c.poll({pilot_failures: 2}), [], 'first appearing, not every one after');
    assert.deepEqual(await c.poll(), []);

    // A speed this computer cannot keep: told once, though it is lifted and laid again by itself.
    await c.control.reset(); await c.control.setSpeed(10); await c.control.play(); c.take();
    assert.deepEqual(await c.poll({speed: 6, speed_limited: true}), ['ntf.caution']);
    assert.deepEqual(await c.poll(), []);
    assert.deepEqual(await c.poll({speed: 10, speed_limited: false}), []);
    assert.deepEqual(await c.poll({speed: 6, speed_limited: true}), [], 'the same limit a minute later');
    // The operator asks for another speed and that is limited too: a new limit, told by the next poll.
    await c.control.setSpeed(8);
    assert.deepEqual(c.take(), [], 'an answer to a press is not announced');
    assert.deepEqual(await c.poll({speed: 6, speed_limited: true}), ['ntf.caution']);
    // The computer catches up, and the operator goes down to a speed it keeps and up again: the answer
    // without a limit forgot the one that was told, so the limit that returns is told again.
    assert.deepEqual(await c.poll({speed: 8, speed_limited: false}), []);
    await c.control.setSpeed(4); await c.control.setSpeed(8);
    assert.deepEqual(c.take(), []);
    assert.deepEqual(await c.poll({speed: 6, speed_limited: true}), ['ntf.caution']);

    // A failure and a limit in the same poll are one caution.
    await c.control.reset(); await c.control.setSpeed(10); await c.control.play(); c.take();
    assert.deepEqual(await c.poll({state: 'paused', pilot_failures: 1, speed: 6, speed_limited: true}), ['ntf.caution']);
    // An empty reply changes nothing that was heard.
    assert.deepEqual(await c.poll(), []);
  } finally {c.control.destroy();}

  // A console opened on a day that is already over, failed and limited announces none of it.
  const late = await operating({state: 'finished', next_day_error: '실패', pilot_failures: 1, speed_limited: true});
  try {
    assert.deepEqual(late.take(), []);
    assert.deepEqual(await late.poll(), []);
  } finally {late.control.destroy();}
});

// ---- through the interface sounds themselves ---------------------------------------------------------------

test('the strip of the day: the start is heard when the server says so, a speed as its place on the ladder, a picture as its shutter', async () => {
  const c = await operating();
  try {
    assert.deepEqual(c.take(), [], 'the console opening is not said here');
    c.control.togglePlay(); await c.control.pending;
    assert.deepEqual(c.take(), ['ntf.start']);
    const rows = c.control.view.speedRows();
    rows[3].press(); await c.control.pending;
    assert.deepEqual(c.heard.splice(0).map(detail => [detail.kind, detail.index]), [['ui.step', 3]]);
    c.control.capture();
    assert.deepEqual(c.take(), ['ui.shutter']);
  } finally {c.control.destroy();}
});

test('a timetable is heard once when it is there and once when it fails', async () => {
  const ports = ['A', 'B'].map((id, i) => ({id, name: id, gates: 4, layout: {gates: [1, 2, 3, 4]}, latitude: 37.5 + i / 10, longitude: 127, fatos: [{}, {}], heading_deg: 0}));
  for (const [generate, kind] of [[async () => ({review_id: 'R', summary: {}}), 'ntf.done'], [async () => {throw new Error('실패');}, 'ntf.error']]) {
    const page = miniHearing();
    const plan = new DayPlan({document: page.document, storage: null, reviewStorage: null, api: {list: async () => ({vertiports: ports}), generate, review: async () => ({summary: {}, flights: [], aircraft: []})}});
    await plan.ready; await plan.reload?.(); plan.setScope?.(['A', 'B']); page.take();
    await plan.generate();
    assert.deepEqual(page.take(), [kind]);
  }
});

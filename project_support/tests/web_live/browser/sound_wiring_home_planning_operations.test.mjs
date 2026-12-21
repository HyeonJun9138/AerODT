// What the home screen, mission planning, the operation console and the operations analysis ask the
// interface sounds for (2026-12-09 sound plan, tables 10.1, 10.6, 10.7 and 10.10). Who plays a sound and
// when one may be heard is shell/sound's (interface_sound.test.mjs); this is about the asking: which press
// is marked as what, and that something which arrives by itself is said once, not on every poll.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {miniDocument, miniEvent} from './shell_dom.mjs';
import {CUE_EVENT} from '../../../../user_application/web/shell/sound/cue.js';
import {InterfaceSound} from '../../../../user_application/web/shell/sound/interface_sound.js';
import {pressCue, toggleCue, toggleState} from '../../../../user_application/web/shell/sound/press_cues.js';
import {DomainCarousel} from '../../../../user_application/web/shell/domain_carousel.js';
import {HomeScreen} from '../../../../user_application/web/shell/home_screen.js';
import {AppSidebar} from '../../../../user_application/web/shell/app_sidebar.js';
import {SchedulingProgress, runScheduleJob} from '../../../../user_application/web/domains/uam/planning/scheduling_progress.js';
import {ScheduleReview} from '../../../../user_application/web/domains/uam/planning/schedule_review.js';
import {DemandPanel} from '../../../../user_application/web/domains/uam/planning/demand_panel.js';
import {DemandSummary} from '../../../../user_application/web/domains/uam/planning/demand_summary.js';
import {SimulationPanel} from '../../../../user_application/web/domains/uam/planning/simulation_panel.js';
import {ScenarioControl, SPEEDS, statusMarks} from '../../../../user_application/web/domains/uam/operations/scenario_control.js';
import {OperationsAnalysis} from '../../../../user_application/web/domains/uam/analysis/operations_analysis.js';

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
function ring() {
  const page = hearing();
  const root = new FakeElement('dialog'), main = new FakeElement('div'), picker = new FakeElement('div'), heading = new FakeElement('div');
  const bar = new FakeElement('div'), spacer = new FakeElement('span');
  main.className = 'home-main'; picker.className = 'home-picker'; heading.className = 'home-heading';
  bar.className = 'home-top'; spacer.className = 'home-top__spacer'; bar.append(spacer);
  picker.append(heading); main.append(picker); root.append(bar, main);
  root.addEventListener = () => {}; root.removeEventListener = () => {};
  const catalog = {solutions: [{domain: 'uam', id: 'design_analysis', state: 'ready', entry: 'modes'},
    {domain: 'drone', id: 'flight_sim', state: 'ready', entry: 'modes'}]};
  const carousel = new DomainCarousel({root, document: page.document, catalog: () => catalog, style: async () => {},
    transition: (document, kind, update) => {update(); return {finished: Promise.resolve(true)};},
    setTimer: () => 0, clearTimer: () => {}});
  carousel.prepare();
  return {...page, carousel, root};
}

test('the ring is heard turning: an arrow is marked, a dot is one of a set, and a key says so itself', () => {
  const {carousel, take} = ring();
  carousel.show({domain: 'uam'});
  assert.deepEqual(take(), [], 'shown from a card, the ring was not turned by anybody');
  assert.equal(carousel.arrows.previous.getAttribute('data-sound'), 'ui.tab');
  assert.equal(carousel.arrows.next.getAttribute('data-sound'), 'ui.tab');
  const dots = carousel.dots.children;
  assert.ok(dots.length > 1 && dots.every(dot => dot.getAttribute('aria-pressed') !== null && dot.getAttribute('data-sound') === null),
    'the dots are pressed-or-not buttons side by side, which the press rules hear as a change of view');
  // A pressed arrow or card is heard by its mark or its class, so the turn itself asks for nothing more.
  carousel.arrows.next.click(); carousel.press(carousel.frontIndex + 1);
  assert.deepEqual(take(), [], 'one press, one sound');
  let prevented = 0;
  carousel.keys({key: 'ArrowRight', preventDefault() {prevented++;}});
  carousel.keys({key: 'ArrowLeft', preventDefault() {prevented++;}});
  assert.deepEqual(take(), ['ui.tab', 'ui.tab']);
  carousel.keys({key: 'Enter', preventDefault() {prevented++;}});
  assert.deepEqual(take(), [], 'another key turns nothing');
  assert.equal(prevented, 2);
});

test('going back up on home is heard as a closing, by the pill, the control it presses, and Escape', async () => {
  const {carousel, take, root} = ring();
  assert.equal(carousel.back.getAttribute('data-sound'), 'ui.close');
  // Escape from the solutions back to the ring.
  let prevented = 0;
  carousel.cancel({preventDefault() {prevented++;}});
  assert.deepEqual(take(), ['ui.close']); assert.equal(prevented, 1);
  // On the ring already, Escape is not this move.
  assert.equal(root.dataset.picking, 'domain');
  carousel.cancel({preventDefault() {prevented++;}});
  assert.deepEqual(take(), []);

  const page = hearing(), events = new Map();
  const cards = new FakeElement('div'), theme = new FakeElement('button'), back = new FakeElement('button'), title = new FakeElement('h2');
  const languages = ['ko', 'en'].map(language => {const button = new FakeElement('button'); button.dataset.homeLanguage = language; return button;});
  const home = {dataset: {}, open: false, showModal() {this.open = true;}, close() {this.open = false;},
    addEventListener(type, listener) {events.set(type, listener);}, removeEventListener(type) {events.delete(type);},
    querySelector: selector => ({'.home-title': title, '[data-home-cards]': cards, '[data-home-theme]': theme, '[data-home-back]': back})[selector] ?? null,
    querySelectorAll: selector => selector === '[data-home-language]' ? languages : []};
  const solution = {id: 'design_analysis', domain: 'uam', label: 'OpsSim', line: '', state: 'ready', entry: 'modes',
    stages: [{id: 'modes', items: [{id: 'operations', label: '통합 운용', state: 'ready'}]}]};
  const screen = new HomeScreen({root: home, transitionMs: 0,
    document: {...page.document, documentElement: {dataset: {theme: 'dark'}}, defaultView: {CustomEvent: PlainEvent, matchMedia: () => ({matches: true})}},
    loadCatalog: async () => ({schema_version: 1, solutions: [solution], modules: []})});
  assert.equal(back.getAttribute('data-sound'), 'ui.close');
  assert.equal(theme.getAttribute('data-sound'), 'ui.tab', 'the theme is a change of view, not a thing switched on');
  assert.ok(languages.every(button => button.getAttribute('data-sound') === null), 'the languages are a segment, heard as one already');
  await screen.load(); screen.show(); screen.showModes(solution);
  page.take();
  events.get('cancel')({preventDefault() {}});
  assert.equal(screen.modesOf, null);
  assert.deepEqual(page.take(), ['ui.close'], 'Escape from the modes');
  events.get('cancel')({preventDefault() {}});
  assert.deepEqual(page.take(), [], 'with nothing to go back up from, Escape says nothing');
  screen.destroy();
});

test('the sidebar: a row ticks, the theme row is a change of view, and folding is silent', () => {
  const {document} = miniHearing();
  const catalog = {solutions: [{id: 'design_analysis', domain: 'uam', order: 1, state: 'ready', entry: 'modes', label: 'OpsSim',
    stages: [{id: 'modes', items: [{id: 'vertiport', label: 'VertiSim', opens: 'vertiport', state: 'ready'},
      {id: 'operations', label: '통합 운용', opens: 'operations', state: 'ready'}]}]}]};
  const sidebar = new AppSidebar({document, window: {innerWidth: 1440}, storage: {getItem: () => null, setItem() {}}, catalog: () => catalog}).mount();
  sidebar.show({surface: 'studio', solution: catalog.solutions[0], item: catalog.solutions[0].stages[0].items[0]});
  const row = sidebar.root.querySelector('.app-sidebar__row[data-mode="operations"]');
  assert.deepEqual(pressCue(row, document), {kind: 'ui.tick', detail: {}});
  assert.ok(sidebar.themeButton.matches('.app-sidebar__row--quiet'));
  assert.deepEqual(pressCue(sidebar.themeButton, document), {kind: 'ui.tab', detail: {}});
  assert.equal(pressCue(sidebar.toggleButton, document), null);
  sidebar.destroy?.();
});

// ---- mission planning and the schedule (10.6) ------------------------------------------------------------
const REVIEW = {review_id: 'R1', vertiports: {S: '서울', Y: '용산'}, summary: {flights: 1, used_aircraft: 1, carried_passengers: 3, unserved_passengers: 2},
  flights: [{flight_plan_id: 'F1', aircraft_id: 'A1', origin_vertiport_id: 'S', destination_vertiport_id: 'Y', off_block_s: 86300, touchdown_s: 86500,
    route_path: [], passenger_count: 3, seat_capacity: 4}], demand: []};

test('a generation that fails is heard once on its overlay, and the overlay says nothing else', async () => {
  const {document, take} = hearing();
  const progress = new SchedulingProgress({document, mount: document.body});
  const job = (states, extra = {}) => runScheduleJob({base: '/multi', request: {}, progress, wait: async () => {},
    getJSON: async url => {if (!url.includes('?')) return {review_supported: true}; const next = states.shift(); if (next instanceof Error) throw next; return next;},
    sendJSON: async () => ({job_id: 'J', state: 'running', percent: 5}), ...extra});

  // Every stage of a run that ends well: nothing, the finished schedule is announced by its window.
  const stages = state => [{id: 'demand', label: '수요 생성', state: 'done', seconds: 1}, {id: 'routes', label: '항로 계산', state}];
  const made = await job([{state: 'running', percent: 40, stages: stages('running')}, {state: 'running', percent: 80, stages: stages('done')},
    {state: 'done', review_id: 'R1', stages: stages('done')}]);
  assert.equal(made.review_id, 'R1');
  assert.deepEqual(take(), [], 'opening, stage changes and closing are silent');

  await assert.rejects(job([{state: 'error', error: '연결된 버티포트 쌍 없음'}]), /버티포트 쌍/);
  assert.equal(progress.state, 'error');
  assert.deepEqual(take(), ['ntf.error']);
  // An old server refuses before any job starts: still one failure on the overlay.
  await assert.rejects(job([], {getJSON: async () => ({review_supported: false})}), /시간표 검토/);
  assert.deepEqual(take(), ['ntf.error']);

  // Applying fails in the window its button was pressed in, and is heard there (below): the overlay,
  // up because the day still had to be built, shows the reason without a second sound.
  const lost = Object.assign(new Error('gone'), {status: 404});
  await assert.rejects(job([lost], {reviewId: 'R1'}), /gone/);
  assert.equal(progress.state, 'error', 'the reason is on the overlay');
  assert.deepEqual(take(), []);
  // With no overlay there is nothing to hear a failure on.
  progress.close();
  assert.equal(progress.fail('실패'), null);
  assert.deepEqual(take(), []);
});

test('applying a schedule is answered once: ready as the console opens, an error when it does not', async () => {
  const {document, heard, take} = hearing();
  const review = new ScheduleReview({document});
  review.open(REVIEW, {onApply: async () => true});
  assert.deepEqual(heard.splice(0), [{reason: 'window', kind: 'ui.open'}], 'the window says its own opening, as the workspace windows do');
  await review.apply();
  assert.equal(review.root, null);
  assert.deepEqual(heard.splice(0), [{kind: 'ntf.ready'}, {reason: 'window', kind: 'ui.close'}],
    'ready is said first, so the window going away adds nothing (one action, one sound)');

  // Refused: the reason stays in the window, and is heard once however often the day is redrawn.
  const root = review.open(REVIEW, {onApply: async () => {throw new Error('공유 시뮬레이션 운항 중');}});
  take();
  await review.apply();
  assert.match(root.querySelector('.sr-error').textContent, /운항 중/);
  assert.deepEqual(take(), ['ntf.error']);

  // Applied, but the console would not open: an error too. The window it replaces goes without a sound.
  review.open(REVIEW, {onApply: async () => false, onOpenControl: async () => true});
  assert.deepEqual(take(), ['ui.open'], 'put away for the next one is not a window closing');
  await review.apply();
  assert.deepEqual(take(), ['ntf.error']);
  await review.apply();
  assert.deepEqual(take(), ['ntf.ready', 'ui.close'], 'the second press opens the console');

  // Closed by the viewer, or by the page: said as a window closing, for shell/sound to judge.
  review.open(REVIEW, {}); take();
  const cross = review.root.querySelector('button[aria-label=시간표 닫기]');
  assert.ok(cross);
  cross.click();
  assert.equal(review.root, null);
  review.close();
  assert.deepEqual(take(), ['ui.close'], 'once: a window already gone says nothing');
});

const record = (id, name, gates, longitude) => ({id, name, gates, fatos: [{role: 'both'}], heading_deg: 0,
  latitude: 37.5, longitude, layout: {frame: {latitude: 37.5, longitude, altitude_m: 20, heading_deg: 0}}});
const RECORDS = [record('vp-1', '여의도', 4, 126.93), record('vp-2', '강남', 6, 127.03), record('vp-3', '김포', 2, 126.79)];

test('a schedule just made is heard finished once, before its window opens; looked at again it only opens', async () => {
  const {document, heard, take} = hearing();
  const reviewed = {review_id: 'R1', flights: [{flight_plan_id: 'F1', off_block_s: 23, touchdown_s: 321, origin_vertiport_id: 'vp-1', destination_vertiport_id: 'vp-2'}]};
  let opens = true;
  const panel = new DemandPanel({document, api: {list: async () => ({vertiports: RECORDS}), generate: async () => ({review_id: 'R1'}),
    review: async () => reviewed}, onControlPanel: plan => opens ? plan : null});
  const root = document.createElement('div');
  await panel.render(root);
  root.querySelector('#demand-scope-all').click();
  take();

  await panel.generate();
  assert.ok(panel.reviewWindow.root);
  assert.deepEqual(heard.map(detail => detail.kind), ['ntf.done', 'ui.open'], 'done first, so the opening is not heard on top of it');
  assert.ok(Number.isFinite(heard[0].elapsedMs) && heard[0].elapsedMs >= 0, 'with how long it took: a quick one is only acknowledged');
  assert.equal(heard[1].reason, 'window');
  take();

  await panel.showReview();
  assert.deepEqual(take(), ['ui.open'], 'the same schedule looked at again was not made again');

  panel.api.review = async () => {throw new Error('읽기 실패');};
  await panel.showReview();
  assert.deepEqual(take(), ['ntf.error'], 'a schedule that cannot be shown is a request refused');

  // The plan card's own way into the operation mode is answered the same way as the window's.
  panel.plan = {scenario_id: 'S1', schedule: {flights: 1}, initial_state: {placements: []}};
  panel.repaint();
  root.querySelector('#demand-plan-open').click(); await settle();
  assert.deepEqual(take(), ['ntf.ready']);
  opens = false;
  root.querySelector('#demand-plan-open').click(); await settle();
  assert.deepEqual(take(), ['ntf.error']);
  panel.reviewWindow.close();
});

test('the buttons of planning that are heard say so on themselves: the request, and the flow tabs', async () => {
  const {document} = hearing();
  const summary = new DemandSummary({document, mount: document.body});
  const window = summary.open({trips: 10, weights: [], fleet: {rows: [], totals: {}}}, {generate: async () => null});
  assert.equal(window.querySelector('#demand-summary-run').getAttribute('data-sound'), 'ui.tick');
  assert.equal(window.querySelector('#demand-summary-close').getAttribute('data-sound'), null, 'the workspace says the window closing');
  summary.destroy();

  // The flow tabs are built again on every change, so each names its sound and the one showing none.
  const planPanel = {api: {options: async () => ({reachable: {}})}, setPurpose() {}, render: slot => slot.append(new FakeElement('div')), deactivate() {}};
  const panel = new SimulationPanel({api: {list: async () => ({vertiports: []})}, document, planPanel, domainOnly: 'uam'});
  const body = new FakeElement('div');
  panel.render(body); await panel.ready;
  const marks = () => body.querySelectorAll('.sim-purpose-tab').map(tab => [tab.getAttribute('aria-pressed'), tab.getAttribute('data-sound')]);
  assert.deepEqual(marks(), [['true', 'none'], ['false', 'ui.tab']]);
  body.querySelector('#sim-flow-multi').click();
  assert.deepEqual(marks(), [['false', 'ui.tab'], ['true', 'none']]);
});

// ---- the operation console (10.7) ------------------------------------------------------------------------
const STATUS = {schema_version: 1, state: 'ready', loaded: true, control_open: true, scenario_id: 'x-1', name: 'day', date: '2026-12-09',
  speeds: SPEEDS, speed: 1, requested_speed: 1, speed_limited: false, clock: '06:30:00', time_s: 23400, progress: 0,
  aircraft: 4, flights: 10, pilot_failures: 0, next_day_error: '', psu: {}};

async function operating(first = {}, {capture = true} = {}) {
  const page = miniHearing(), sent = [];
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
  const control = new ScenarioControl({api, document: page.document, mount: page.document.body, monotonicNow: () => 0,
    onCapture: () => capture, onRecord: () => true});
  await control.open();
  const $ = id => page.document.getElementById(id);
  // The server's day moves on by itself, and the console finds out at its next poll.
  const poll = async (change = {}) => {status = {...status, ...change}; await control.refresh(); return page.take();};
  return {...page, control, sent, $, poll, press: async id => {const kind = pressed(page.document, $(id)); await control.pending; return kind;}};
}

test('statusMarks reads what of a status is worth a sound', () => {
  assert.deepEqual(statusMarks(null), {finished: false, error: false, failed: false, limit: null});
  assert.deepEqual(statusMarks({state: 'finished', next_day_error: '게이트 미확인', pilot_failures: 2, speed_limited: true, scenario_id: 'd1', requested_speed: 8}),
    {finished: true, error: true, failed: true, limit: 'd1|8'});
  assert.deepEqual(statusMarks({state: 'playing', next_day_error: '', pilot_failures: 0, speed_limited: false}),
    {finished: false, error: false, failed: false, limit: null});
});

test('each press on the console is heard as one thing: start, off, tick, a step of the ladder, a switch', async () => {
  const c = await operating();
  try {
    assert.deepEqual(c.take(), [], 'the console opening is not said here: whoever opened it says the day is ready');
    // The six speeds are one ladder; the one playing says nothing.
    assert.deepEqual(SPEEDS.map(speed => pressCue(c.$(`scenario-speed-${speed}`), c.document)?.detail?.index ?? null), [null, 1, 2, 3, 4, 5]);
    assert.equal(await c.press('scenario-speed-4'), 'ui.step 2');
    assert.deepEqual(c.take(), [], 'a step is the press itself');
    assert.equal(pressCue(c.$('scenario-speed-4'), c.document), null, 'now the one playing');

    // Play has no sound of its press: the day is heard starting when the server says it has started.
    assert.equal(await c.press('scenario-play'), null);
    assert.deepEqual(c.take(), ['ntf.start']);
    assert.equal(pressCue(c.$('scenario-play'), c.document), null, 'disabled while playing');
    assert.equal(await c.press('scenario-pause'), 'ui.off');
    assert.equal(pressCue(c.$('scenario-pause'), c.document), null, 'disabled while paused');
    assert.equal(await c.press('scenario-mini-play'), null);
    assert.deepEqual(c.take(), ['ntf.start'], 'resumed from the small bar');
    assert.equal(await c.press('scenario-mini-pause'), 'ui.off');
    assert.equal(await c.press('scenario-stop'), 'ui.off');
    assert.equal(await c.press('scenario-reset'), 'ui.tick');
    assert.deepEqual(c.take(), [], 'pause, stop and reset are the press and nothing after it');

    // Focus is a change of view; the close buttons say the closing, the console being no workspace window.
    for (const id of ['scenario-focus-mode', 'scenario-mini-focus-mode']) assert.deepEqual(pressCue(c.$(id), c.document), {kind: 'ui.tab', detail: {}});
    assert.deepEqual(pressCue(c.$('scenario-close'), c.document), {kind: 'ui.close', detail: {}});
    for (const id of ['scenario-end','scenario-mini-close']) assert.deepEqual(pressCue(c.$(id), c.document), {kind:'ui.tab',detail:{}});
    assert.deepEqual(pressCue(c.$('scenario-end-confirm'),c.document),{kind:'ui.off',detail:{}});
    assert.equal(pressCue(c.$('scenario-restore'), c.document), null);

    // Record is heard as the switch it is, by what the press did.
    assert.equal(await c.press('scenario-record'), 'ui.on');
    assert.equal(await c.press('scenario-mini-record'), 'ui.off');
    // The shutter is the picture being taken.
    assert.equal(await c.press('scenario-capture'), null);
    assert.equal(await c.press('scenario-mini-capture'), null);
    assert.deepEqual(c.take(), ['ui.shutter', 'ui.shutter']);
  } finally {c.control.destroy();}

  const failing = await operating({}, {capture: false});
  try {
    await failing.press('scenario-capture');
    assert.deepEqual(failing.take(), [], 'a picture that was not taken has no shutter');
  } finally {failing.control.destroy();}
});

test('the small bar\'s one speed button names the step it asks for, and the way back to real time', async () => {
  const c = await operating();
  try {
    const steps = [];
    for (let i = 0; i < SPEEDS.length; i++) {
      assert.equal(pressCue(c.$('scenario-mini-speed'), c.document), null, 'no press sound of its own to double the step');
      await c.control.stepSpeed();
      steps.push(...c.heard.splice(0).map(detail => [detail.kind, detail.index]));
    }
    assert.deepEqual(steps, [['ui.step', 1], ['ui.step', 2], ['ui.step', 3], ['ui.step', 4], ['ui.step', 5], ['ui.step', 0]], 'up the ladder, and round to the first');
    c.$('scenario-mini-speed').oncontextmenu({preventDefault() {}}); await c.control.pending;
    assert.deepEqual(c.take(), [], 'already at real time: not a step');
    await c.control.setSpeed(6);
    assert.deepEqual(c.take(), [], 'setSpeed itself is silent: the ladder buttons are heard by their press');
    c.$('scenario-mini-speed').oncontextmenu({preventDefault() {}}); await c.control.pending;
    assert.deepEqual(c.heard.splice(0).map(detail => [detail.kind, detail.index]), [['ui.step', 0]]);
    // A manual flight holds the day at real time: asking is not a step.
    await c.poll({manual_aircraft: 'A1'});
    await c.control.stepSpeed();
    assert.deepEqual(c.take(), []);
  } finally {c.control.destroy();}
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

    // The end the operator asked for has had its sound, the press.
    await c.control.reset(); await c.control.play(); c.take();
    await c.control.stopDay();
    assert.equal(c.control.status.state, 'finished');
    assert.deepEqual(c.take(), []);
    assert.deepEqual(await c.poll(), [], 'and the poll after it finds nothing new');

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

// ---- the operations analysis (10.10) ---------------------------------------------------------------------
const report = JSON.parse(readFileSync(new URL('../fixtures/operations_analysis.json', import.meta.url), 'utf8'));

test('an analysis the viewer waited for is heard arriving; a quick one and the periodic refresh are not', async () => {
  const {document, heard, take} = hearing();
  let now = 0, cost = 4200, available = true, visible = true;
  const summary = () => {const data = structuredClone(report); delete data.sorties; data.available = available; return data;};
  const view = new OperationsAnalysis({document, isSideVisible: () => visible, pollMs: 1e8, now: () => now,
    getJSON: async url => {
      if (url.includes('/records')) return {records: [{id: 'archive', date: '2026-09-10', name: '기록'}, {id: 'older', date: '2026-09-09', name: '기록'}]};
      now += cost; return summary();
    }});
  const body = new FakeElement('div'); document.body.append(body);
  try {
    view.render(body); await settle();
    assert.deepEqual(heard.splice(0), [{elapsedMs: 4200, kind: 'ntf.done'}], 'the first analysis took over three seconds');
    // The refresh every few seconds, however slow, is not a job the viewer asked for.
    cost = 6000; await view.refresh(); await settle();
    assert.deepEqual(take(), []);
    // Another record, read at once: the window and the picker have said all there is to say.
    cost = 300; view.choose('archive'); await settle();
    assert.deepEqual(take(), []);
    cost = 3600; view.choose('older'); await settle();
    assert.deepEqual(take(), ['ntf.done']);
    // Nothing to analyse is not a finished analysis, and one that arrives unseen is not announced.
    available = false; view.choose('archive'); await settle();
    assert.deepEqual(take(), []);
    available = true; view.choose('older');
    visible = false; await settle();
    assert.deepEqual(take(), []);
  } finally {view.destroy();}
});

test('the analysis tabs: a category is a tab, a view under it names its sound, and the arrow keys say so themselves', async () => {
  const {document, take} = hearing();
  const summary = () => {const data = structuredClone(report); delete data.sorties; data.available = true; return data;};
  const view = new OperationsAnalysis({document, isSideVisible: () => true, pollMs: 1e8, now: () => 0,
    getJSON: async url => url.includes('/records') ? {records: []} : url.includes('/sorties') ? {meta: report.meta, rows: [], page: 1, pages: 1, total: 0} : summary()});
  const body = new FakeElement('div'); document.body.append(body);
  try {
    view.render(body); await settle();
    view.open('ports'); await settle(); take();
    // Categories carry role=tab and aria-selected, which the press rules hear as a tab; they need no mark.
    assert.deepEqual(view.tabs.children.map(tab => [tab.getAttribute('role'), tab.getAttribute('aria-selected'), tab.getAttribute('data-sound')]),
      [['tab', 'false', null], ['tab', 'true', null], ['tab', 'false', null]]);
    assert.deepEqual(view.subtabs.children.map(tab => [tab.getAttribute('data-view'), tab.getAttribute('data-sound')]),
      [['sorties', 'ui.tab'], ['ports', 'none'], ['fleet', 'ui.tab'], ['fatos', 'ui.tab']]);
    view.subtabs.children[2].click(); await settle();
    assert.equal(view.tab, 'fleet');
    assert.deepEqual(view.subtabs.children.map(tab => tab.getAttribute('data-sound')), ['ui.tab', 'ui.tab', 'none', 'ui.tab'], 'the marks follow the view showing');
    assert.deepEqual(take(), [], 'a press is heard by its mark, not asked for again');
    view.tabs.children[1].onkeydown({key: 'ArrowLeft', preventDefault() {}}); await settle();
    assert.equal(view.tab, 'overview');
    assert.deepEqual(take(), ['ui.tab']);
    view.tabs.children[0].onkeydown({key: 'Home', preventDefault() {}}); await settle();
    assert.deepEqual(take(), [], 'already on the first tab');
  } finally {view.destroy();}
});

// ---- through the interface sounds themselves ---------------------------------------------------------------
test('heard through shell/sound: a generated schedule is one sound and its window adds none; applying it is ready and nothing more', async () => {
  const page = hearing(), ear = audible(page), clock = Date.now;
  let wall = 1.7e12, cost = 240000;
  Date.now = () => wall;
  try {
    const reviewed = {review_id: 'R1', flights: [{flight_plan_id: 'F1', off_block_s: 23, touchdown_s: 321, origin_vertiport_id: 'vp-1', destination_vertiport_id: 'vp-2'}]};
    const panel = new DemandPanel({document: page.document, api: {list: async () => ({vertiports: RECORDS}),
      generate: async () => {wall += cost; ear.later(cost, false); return {review_id: 'R1'};}, review: async () => reviewed,
      applyReview: async () => ({scenario_id: 'S1', schedule: {flights: 1}, initial_state: {placements: []}})},
      onControlPanel: plan => plan});
    const root = page.document.createElement('div');
    await panel.render(root);
    root.querySelector('#demand-scope-all').click();

    ear.later(0);
    await panel.generate();
    assert.deepEqual(ear.take(), ['ntf.done'], 'four minutes of work: the chime, and no window sound');
    // Made in about a second: acknowledged, not celebrated, and still no window sound.
    cost = 1200; ear.later(30000);
    await panel.generate();
    assert.deepEqual(ear.take(), ['ui.on']);
    // Looked at again on a press: a window opening.
    ear.later(30000);
    await panel.showReview();
    assert.deepEqual(ear.take(), ['ui.open']);
    // Applied: the console is ready, and the window going away is not heard on top of that.
    ear.later(5000);
    await panel.reviewWindow.apply();
    assert.equal(panel.reviewWindow.root, null);
    assert.deepEqual(ear.take(), ['ntf.ready']);
    // Closed by the page long after anything was pressed (a change of domain): nothing.
    ear.later(5000); await panel.showReview(); ear.take();
    ear.later(60000, false);
    panel.reviewWindow.close();
    assert.deepEqual(ear.take(), []);
    ear.sound.destroy();
  } finally {Date.now = clock;}
});

test('heard through shell/sound: the console from a real press to what the day does by itself', async () => {
  const c = await operating(), ear = audible(c);
  // A switch is heard once its own handler has run (a timer of shell/sound), so the look waits for that.
  const click = async id => {
    ear.later(1500); c.$(id).dispatchEvent(miniEvent('click', {isTrusted: true, button: 0}));
    await c.control.pending; await new Promise(resolve => setTimeout(resolve, 5));
    return ear.take();
  };
  try {
    assert.deepEqual(await click('scenario-speed-6'), ['ui.step x6'], 'the fourth note of the ladder');
    assert.deepEqual(await click('scenario-speed-6'), [], 'the speed already playing');
    assert.deepEqual(await click('scenario-play'), ['ntf.start']);
    assert.deepEqual(await click('scenario-mini-speed'), ['ui.step x8'], 'one step up from the small bar');
    assert.deepEqual(await click('scenario-record'), ['ui.on']);
    assert.deepEqual(await click('scenario-capture'), ['ui.shutter']);
    assert.deepEqual(await click('scenario-focus-mode'), ['ui.tab']);
    assert.deepEqual(await click('scenario-close'), ['ui.close']);
    assert.deepEqual(await click('scenario-restore'), []);
    assert.deepEqual(await click('scenario-pause'), ['ui.off']);
    assert.deepEqual(await click('scenario-play'), ['ntf.start']);
    ear.later(3000, false);
    await c.poll({state: 'finished'});
    assert.deepEqual(ear.take(), ['ntf.end']);
    for (let i = 0; i < 3; i++) {ear.later(1000, false); await c.poll();}
    assert.deepEqual(ear.take(), [], 'not again on the polls that follow');
    assert.equal(c.control.recording, true);
    assert.deepEqual(await click('scenario-reset'), ['ui.tick'], 'one sound, though reset also stops the recording');
    assert.equal(c.control.recording, false);
    assert.deepEqual(await click('scenario-close'), ['ui.close']);
    assert.equal(c.control.isOpen, true);
    assert.equal(c.control.minimised, true);
  } finally {c.control.destroy(); ear.sound.destroy();}
});

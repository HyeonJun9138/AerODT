// 다중 운용 (operations/day_page.js) and what it stands on (planning/day_plan.js): from the settings to the running day.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniDocument} from './shell_dom.mjs';
import {PageBar} from '../../../platform/web/shell/page_bar.js';
import {DayPlan} from '../../../solutions/aam/integrated_operations/ui/planning/day_plan.js';
import {DayPage} from '../../../solutions/aam/integrated_operations/ui/operations/day_page.js';
import {waitedByHour} from '../../../solutions/aam/integrated_operations/ui/analysis/day_results.js';
import {SchedulingProgress} from '../../../solutions/aam/integrated_operations/ui/planning/scheduling_progress.js';

const port = (id, name, group, longitude) => ({id, name, group, gates: 4, fatos: [{role: 'both'}], latitude: 37.5, longitude, layout: {frame: {latitude: 37.5, longitude, altitude_m: 20, heading_deg: 0}}});
const PORTS = [port('a', '여의도', '수도권', 126.93), port('b', '강남', '수도권', 127.03), port('c', '김포', '수도권', 126.79), port('u', '울산', '울산권', 129.3), port('v', '태화', '울산권', 129.31)];
const flight = (n, from, to, at) => ({flight_plan_id: 'F' + n, aircraft_id: 'UAM000' + n, origin_vertiport_id: from, destination_vertiport_id: to, off_block_s: at, in_block_s: at + 900, passenger_count: 2, seat_capacity: 4});
const REVIEW = {review_id: 'R1', flights: [flight(1, 'a', 'b', 25200), flight(2, 'b', 'a', 28800)], summary: {flights: 2, used_aircraft: 2, aircraft: 3, seed: 7, carried_passengers: 4}, demand: []};
const storage = () => {const held = new Map(); return {getItem: key => held.get(key) ?? null, setItem: (key, value) => held.set(key, String(value)), removeItem: key => held.delete(key)};};
const settle = async () => {for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve));};

function plan(overrides = {}, options = {}) {
  const asked = [], day = {scenario_id: 'S1', loaded: true, initial_state: {placements: [{vertiport_id: 'b'}]}, schedule: {busiest_origin: 'b'}};
  const own = new DayPlan({document: miniDocument(), storage: storage(), plans: {status: async () => ({scenario_id: 'S1', state: 'ready', loaded: true}), describe: async () => ({loaded: false})},
    api: {list: async () => PORTS, generate: async request => {asked.push(request); return {review_id: 'R1', summary: REVIEW.summary};}, review: async () => REVIEW, applyReview: async id => {asked.push('apply ' + id); return day;}, ...overrides},
    onControlPanel: async () => ({state: 'ready', scenario_id: 'S1'}), ...options});
  return {own, asked};
}

test('a day can be made at once: the first region is chosen, joined and has aircraft', async () => {
  const {own, asked} = plan(); await own.load();
  assert.equal(own.region, '수도권'); assert.deepEqual(own.state.scope, ['a', 'b', 'c']); assert.equal(own.livePairs, 3); assert.equal(own.problem, '');
  assert.ok(own.fleetTotals().aircraft > 0); assert.equal(own.untouched, true);
  await own.generate();
  assert.equal(asked.length, 1); assert.deepEqual(asked[0].vertiports, ['a', 'b', 'c']); assert.equal(own.review, REVIEW); assert.equal(own.stale, false);
  own.setDemand(40); assert.equal(own.stale, true, 'a changed setting makes the timetable older than its settings');
  own.setDemand(own.defaults().demand.capacity_pct); assert.equal(own.stale, false);
  own.toggle('c'); assert.equal(own.region, null); own.setRegion('울산권'); assert.deepEqual(own.state.scope, ['u', 'v']);
  own.reset(); assert.equal(own.region, '수도권'); assert.equal(own.untouched, true);
});

test('settings that make no day say why, and a repeated press is one job', async () => {
  let release; const {own, asked} = plan({generate: () => {asked.push('job'); return new Promise(done => {release = done;});}}); await own.load();
  own.setScope(['a']); assert.notEqual(own.problem, ''); await own.generate(); assert.equal(asked.length, 0); assert.equal(own.error, own.problem);
  own.setRegion('수도권'); const first = own.generate(); assert.equal(own.generate(), first); await settle(); assert.equal(asked.length, 1);
  release({review_id: 'R1', summary: REVIEW.summary}); await first; assert.equal(own.making, null);
});

test('the start puts the timetable on the decks once, and a lost reply is read before it is asked again', async () => {
  let shown = null; const {own, asked} = plan({}, {onFocus: record => {shown = record.id;}}); await own.load(); await own.generate();
  assert.equal((await own.start()).state, 'ready'); assert.equal(asked.at(-1), 'apply R1'); assert.equal(shown, 'b', 'the first look is at a deck with aircraft on it');
  await own.start(); assert.equal(asked.filter(item => item === 'apply R1').length, 1);
  const lost = plan({applyReview: async () => {throw new Error('끊김');}, review: async () => ({...REVIEW, applied: {scenario_id: 'S1'}})}).own; await lost.load(); await lost.generate(); lost.review = REVIEW;
  assert.equal((await lost.start())?.state, 'ready');
  const held = plan({}, {controlOpen: () => true}).own; await held.load(); await held.generate(); assert.equal(await held.start(), null); assert.match(held.error, /다른 운항 진행 중/);
});

test('an expired timetable is forgotten, and settings of a file are taken over', async () => {
  const {own} = plan({review: async () => {throw Object.assign(new Error('gone'), {status: 404});}}); own.reviewId = 'old'; await own.load(); await own.readReview();
  assert.equal(own.reviewId, null);
  const file = own.save(); own.setRegion('울산권'); own.read_file(JSON.stringify(file)); assert.deepEqual(own.state.scope, ['a', 'b', 'c']);
  assert.throws(() => own.read_file('{"request":{"vertiports":["x"]}}'));
});

// ---- the page -------------------------------------------------------------------
function page() {
  const document = miniDocument(); document.head ??= document.createElement('head');
  const window = {setTimeout: (...a) => setTimeout(...a), clearTimeout: id => clearTimeout(id), requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: id => clearTimeout(id), innerWidth: 1600, innerHeight: 900, matchMedia: query => ({matches: /reduced-motion/.test(query), addEventListener() {}, removeEventListener() {}})}; document.defaultView = window;
  const top = document.createElement('div'), views = document.createElement('div'), tools = document.createElement('div'), stage = document.createElement('div'); top.append(views, tools); document.documentElement.append(top, stage);
  const bar = new PageBar({document, views, tools});
  const status = {state: 'playing', scenario_id: 'S1', loaded: true, control_open: true, time_s: 25200, flights: 2, flights_completed: 0, active: 1, airborne: 1};
  const control = {isOpen: false, status: null, recovery: null, view: null, async play() {}, async close() {control.isOpen = false; return {state: 'idle'};}, ...{stale: false}};
  let day = null; const progress = new SchedulingProgress({onChange: () => day?.progressed()});
  const {own} = plan({}, {onChange: what => day?.changed(what), onControlPanel: async () => {control.isOpen = true; control.status = status; day.opened(); return status;}});
  const picks = []; const globe = {setFlightPortPicker: picker => picks.push(picker), showDemandPairs() {}, setDemandFocus() {}, select() {}, reset() {}, items: new Map(), vertiportLayer: {records: new Map(PORTS.map(item => [item.id, item])), highlightScope() {}}, viewer: {scene: {requestRender() {}}}};
  day = new DayPage({document, window, plan: own, control, strip: {whole: null, decks: null}, progress, globe: () => globe, views: {views: () => [], currentView: () => '', filmed: () => ''}, map: {}, weather: {text: () => '한낮, 맑음, 무풍', open() {}}, speeds: null,
    readResult: async path => path.includes('records') ? {records: []} : {available: false}, recording() {}, environment: () => null, rested: () => false, notify() {},
    frame: () => ({bar, stage, title() {}, back() {}, note() {}, clock() {}, release() {}}),
    running: {api: {pilots: async () => ({aircraft: []}), offers: async () => ({flights: []}), aircraft: async () => null, deck: async () => null, schedule: async () => null, record: async () => null, rules: async () => ({charts: []})}, focus: {aircraft() {}, deck() {}}}});
  const primary = () => top.querySelector('.adt-btn--primary');
  return {day, own, bar, stage, control, status, primary, picks, globe};
}

test('two presses lead from an untouched page to a flying day, and one panel stands at a time', async () => {
  const {day, own, stage, primary, control, picks} = page();
  try {
    day.open('day'); await settle();
    assert.equal(stage.dataset.day, 'setup'); assert.match(primary().textContent, /시간표 생성/); assert.ok(picks[0], 'the vertiports of the map can be pressed');
    assert.ok(day.reach('timetable')); assert.ok(day.reach('run')); assert.ok(day.reach('result'));
    primary().click(); await settle(); await settle();
    assert.equal(day.step, 'timetable'); assert.match(primary().textContent, /운항 시작/); assert.equal(picks.at(-1), null);
    assert.equal(day.setupPanel.isOpen, false); assert.equal(day.tablePanel.isOpen, true);
    own.setDemand(33); assert.match(primary().textContent, /시간표 다시 생성/, 'an older timetable is made again first');
    own.setDemand(own.defaults().demand.capacity_pct); assert.match(primary().textContent, /운항 시작/);
    primary().click(); await settle(); await settle();
    assert.equal(day.step, 'run'); assert.equal(control.isOpen, true); assert.equal(primary(), null, 'a running day is driven from its strip');
    assert.equal(day.panel.panel.isOpen, true); assert.equal(day.tablePanel.isOpen, false);
    await day.finish(); await settle();
    assert.equal(day.step, 'result'); assert.equal(day.ended, 'S1');
  } finally {day.close();}
  assert.equal(stage.children.length, 0); assert.equal(stage.dataset.day, undefined);
});

test('the lines between a few vertiports are drawn, those of a whole region only for the vertiport that is looked at', async () => {
  const {day, own, globe} = page(), drawn = [], focused = []; globe.showDemandPairs = pairs => drawn.push(pairs); globe.setDemandFocus = on => focused.push(on);
  try {
    day.open('day'); await settle();
    const pair = (from, to) => ({key: from + '|' + to, from, to, kept: true}), many = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap((from, i, all) => all.slice(i + 1).map(to => pair(from, to)));
    own.pairs = () => many.slice(0, 10); day.pinStamp = null; day.pins(true); assert.equal(drawn.at(-1).length, 10); assert.equal(focused.at(-1), true);
    own.pairs = () => many; day.pinStamp = null; day.pins(true); assert.equal(drawn.at(-1).length, 0, 'fifteen lines would lie over the routes'); assert.equal(focused.at(-1), false);
    Object.defineProperty(day.setup, 'looked', {configurable: true, get: () => 'c'}); day.setup.onLook();
    assert.equal(drawn.at(-1).length, 5); assert.ok(drawn.at(-1).every(item => [item.from, item.to].includes('c')));
  } finally {day.close();}
});

test('the card makes room for the cockpit and comes back, and an unseen day has its word in the sidebar', async () => {
  const {day, primary, status, globe} = page(), marks = []; day.badge = mark => marks.push(mark?.text ?? null);
  try {
    day.open('day'); await settle(); primary().click(); await settle(); await settle(); primary().click(); await settle(); await settle();
    assert.equal(day.panel.panel.isOpen, true);
    globe.cockpit = {active: true}; day.painted(status); assert.equal(day.panel.panel.isOpen, false);
    globe.cockpit = {active: false}; day.painted(status); assert.equal(day.panel.panel.isOpen, true);
    assert.equal(marks.at(-1), null, 'the day is on the screen');
    day.rested = () => true; day.painted(status); assert.equal(marks.at(-1), '0 %');
  } finally {day.close();}
});

test('a timetable without a flight cannot be flown and leads back to the settings', async () => {
  const {day, own, primary, stage} = page();
  try {
    day.open('day'); await settle(); primary().click(); await settle(); await settle();
    own.review = {...own.review, flights: []}; day.go('setup'); day.go('timetable'); day.paint();
    assert.equal(primary().getAttribute('aria-disabled'), 'true'); assert.match(primary().title, /편성된 비행편 없음/); assert.equal(day.tablePanel.isOpen, false);
  } finally {day.close();}
});

test('the vertiports are listed one by one only when they are chosen by hand', async () => {
  const {day, own, stage, picks} = page();
  try {
    day.open('day'); await settle();
    const chips = stage.querySelector('.day-chips');
    assert.equal(chips.hidden, true); assert.match(day.setup.portHead.root.textContent, /3곳/);
    picks[0].onToggle('b'); await settle();
    assert.equal(chips.hidden, false); assert.equal(chips.querySelectorAll('.day-chip').length, PORTS.length); assert.equal(chips.children.length, 2, 'one group for each region'); assert.deepEqual(own.state.scope, ['a', 'c'], 'a press on the map leaves one out');
    picks[0].onToggle('b'); await settle(); assert.equal(own.state.scope.length, 3);
    assert.ok(day.setup.more.contains(day.setup.rulesButton), 'the rules stand under 고급');
  } finally {day.close();}
});

test('the hours of waiting add up to the time really waited in the air', () => {
  const rows = [{hold_s: 0, hold_intervals: [[25200, 25500]]}, {hold_s: 120, hold_intervals: [[28500, 29100]]}, {hold_s: 60, hold_intervals: [], actual_arrival_s: 30000}, {hold_s: 30, hold_intervals: [[25200, 25230]]}];
  const hours = waitedByHour(rows);
  assert.deepEqual([...hours.keys()].sort(), [7, 8]);
  assert.equal(hours.get(7) * 60, 30 + 60); assert.equal(hours.get(8) * 60, 60 + 60);
});

test('운항 결과 without a record says so and leads to 다중 운용', async () => {
  const {day, stage} = page();
  try {day.open('results'); await settle(); await settle(); assert.match(stage.textContent, /운항 결과 없음/); assert.match(stage.textContent, /다중 운용/);} finally {day.close();}
});

test('the program joins the page to the map, and its words have English', () => {
  const app = readFileSync(new URL('../../../platform/web/app.js', import.meta.url), 'utf8'), html = readFileSync(new URL('../../../platform/web/index.html', import.meta.url), 'utf8');
  assert.match(app, /const dayPlan=new DayPlan\(/); assert.match(app, /dayPage=new DayPage\(/); assert.match(app, /dayPlan\.forgetPlan\(\);dayPage\?\.closed\(\)/);
  assert.match(html, /\/static\/day_page\.css/);
});

test('an area drawn on the map joins its vertiports to the choice and is let go with the step', async () => {
  const text = readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/operations/day_page.js', import.meta.url), 'utf8');
  assert.match(text, /globe\.beginScrap\(this\.scrap\)/); assert.match(text, /if \(!on && this\.scrap\) this\.area\(false\);/);
});

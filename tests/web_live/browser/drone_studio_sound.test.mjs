// The drone studio's interface sounds (2026-12-09 sound plan, tables 10.11 and 10.12): what a flight's reports
// are heard as, each once, and what the studio asks of shell/sound when the viewer changes view, pauses, takes
// off, or switches the studio's own sound off. The sounds themselves are interface_sound.test.mjs's.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {FakeElement} from './fake_dom.mjs';
import {miniDocument} from './shell_dom.mjs';
import {pressCue} from '../../../platform/web/shell/sound/press_cues.js';

// The studio imports the served /visualization/ mount; its 3D scene is a stand-in (drone_studio_frame.test.mjs).
const repo = new URL('../../../', import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('/visualization/')) return next(new URL('visualization/web/' + specifier.slice(15), repo).href, context);
    if (specifier === './drone_scene.js' && context.parentURL?.endsWith('/solutions/aam/flight_simulation/ui/drone_studio.js')) {
      return {url: 'data:text/javascript,' + encodeURIComponent(`export class DroneScene {
        constructor() {this.reducedMotion = true; this.sight = null;}
        selectModel() {} setScenario() {} setWaypoint() {} setLook() {} setWind() {} setGroundFov() {} setBuildings() {} setMarks() {} clearFlight() {}
        setView() {} render() {} destroy() {}
      }`), shortCircuit: true};
    }
    return next(specifier, context);
  },
});
const {DroneStudio, flightCues} = await import(new URL('solutions/aam/flight_simulation/ui/drone_studio.js', repo).href);
const {SETTINGS_KEY, soundSettingsOf} = await import(new URL('platform/web/shell/sound/sound_settings.js', repo).href);

const report = (extra = {}, mission = {}) => ({phase: 'flying', grounded: false, paused: false, time_s: 1, battery_pct: 80,
  north_m: 0, east_m: 0, altitude_m: 10, north_mps: 0, east_mps: 0, climb_mps: 0, heading_deg: 0, ...extra,
  mission: {index: 0, complete: false, ...mission}});
const kinds = cues => cues.map(([kind]) => kind);

test('a low battery is announced once in a flight, and again in the next flight', () => {
  const once = {}, heard = [];
  let previous = report();
  for (const battery_pct of [21, 20, 19.9, 19.5, 12, 19.9, 25, 18]) {
    const state = report({battery_pct});
    heard.push(...kinds(flightCues(previous, state, once)));
    previous = state;
  }
  assert.deepEqual(heard, ['ntf.caution'], 'not at 20, once below it, never again while it stays or wavers');
  assert.deepEqual(kinds(flightCues(null, report({battery_pct: 15}), {})), ['ntf.caution'], 'a new flight says its own');
  assert.deepEqual(flightCues(null, report(), {}), [], 'a first report with nothing to say');
});

test('one moment, one sound: a waypoint is a quiet tab, the last one is the mission done, a test ends as one result', () => {
  const at = (index, more = {}) => report({}, {index, ...more});
  assert.deepEqual(flightCues(at(0), at(1), {}), [['ui.tab', {gainDb: -2}]]);
  assert.deepEqual(flightCues(at(1), at(1), {}), [], 'the same waypoint in the next report');
  assert.deepEqual(flightCues(null, at(0), {}), [], 'the first waypoint ahead is not one passed');
  assert.deepEqual(kinds(flightCues(at(2), at(3, {complete: true}), {})), ['ntf.done'], 'the last waypoint is the end, not a tab as well');
  assert.deepEqual(flightCues(at(3, {complete: true}), at(3, {complete: true}), {}), []);
  // A flight test: passing completes the mission in the same report; failing is an error, once.
  const stage = (test_phase, more = {}, extra = {}) => report(extra, {test_phase, ...more});
  assert.deepEqual(kinds(flightCues(stage('land'), stage('complete', {complete: true, index: 4}), {})), ['ntf.done']);
  assert.deepEqual(kinds(flightCues(stage('route_cruise'), stage('failed'), {})), ['ntf.error']);
  assert.deepEqual(flightCues(stage('failed'), stage('failed'), {}), []);
  // The impact is the flight sound's own: a test a collision ends says no more, and neither does the collision.
  assert.deepEqual(flightCues(stage('route_cruise'), stage('failed', {failure_reason: 'collision'}, {phase: 'collision'}), {}), []);
  assert.deepEqual(flightCues(report(), report({phase: 'collision', obstacle: '건물'}), {}), []);
});

test('a stall is a warning as it begins in the air, and framing found is a switch coming on', () => {
  const wing = (stalled, grounded = false) => report({stalled, grounded});
  assert.deepEqual(kinds(flightCues(wing(false), wing(true), {})), ['ntf.warning']);
  assert.deepEqual(flightCues(wing(true), wing(true), {}), [], 'not at every report of the same stall');
  assert.deepEqual(flightCues(wing(false, true), wing(true, true), {}), [], 'slow on the runway is no stall');
  assert.deepEqual(kinds(flightCues(wing(true), wing(false), {})), []);
  assert.deepEqual(kinds(flightCues(wing(false), wing(true), {})), ['ntf.warning'], 'the next stall is said again');
  const framed = photo_ready => report({}, {photo_ready});
  assert.deepEqual(kinds(flightCues(framed(false), framed(true), {})), ['ui.on']);
  assert.deepEqual(flightCues(framed(true), framed(true), {}), []);
  assert.deepEqual(flightCues(framed(true), framed(false), {}), []);
});

// ---- the studio on a page that records what it is asked ----
class Element extends FakeElement {
  matches(selector) {
    const match = selector.match(/^([a-z][a-z0-9]*)?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:=(.+))?\])?$/i);
    if (!match || selector.startsWith('#')) return super.matches(selector);
    const [, tag, classes, attribute, value] = match;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    const own = (this.attributes.class ?? '').split(/\s+/);
    if (classes && !classes.split('.').filter(Boolean).every(name => own.includes(name))) return false;
    if (attribute) return value === undefined ? attribute in this.attributes : this.attributes[attribute] === value.replace(/^"|"$/g, '');
    return Boolean(tag || classes);
  }
  addEventListener() {}
  removeEventListener() {}
  prepend(...nodes) {
    const fresh = nodes.filter(node => node && typeof node !== 'string');
    for (const node of fresh) {node.remove(); node.parent = this;}
    this.children.unshift(...fresh);
  }
  contains(node) {for (let at = node; at; at = at.parent) if (at === this) return true; return false;}
  focus() {}
  showModal() {this.open = true;}
  close() {this.open = false;}
}
function windowFor(sockets = []) {
  const store = new Map();
  return {localStorage: {getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key)},
    AbortController, URL, Cesium: undefined, performance: {now: () => 0}, location: {href: 'http://127.0.0.1:8766/'},
    WebSocket: class {static OPEN = 1; constructor() {this.readyState = 1; sockets.push(this);} send() {} close() {}},
    setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    addEventListener() {}, removeEventListener() {}, matchMedia: () => ({matches: false}), getComputedStyle: () => ({overflowY: 'visible'})};
}
// Two aircraft and two ways of handling, so there is one chosen and one to choose.
function configFor(s, family) {
  const model = {id: s.modelId, name: '기체', purpose: '시험', preview_url: '/x.webp', mass_kg: 1, camera_hfov_deg: 76, rotor_span_m: .5,
    speed_mps: 12, cruise_supported: family === 'vdt'};
  return {site: {name: '시험장', wind: {from_deg: 270}, pilot: {height_m: 1.6}, heading_deg: 286, attribution: []},
    models: [model, {...model, id: 'other', name: '다른 기체'}], modes: {normal: {name: '일반', horizontal: 1}, sport: {name: '스포츠', horizontal: 1.4}},
    scenarios: [{id: 'free', name: '자유 비행', description: '자유롭게', waypoints: []}]};
}
function studio(family = 'multirotor') {
  const events = [], sockets = [];
  const document = {createElement: tag => new Element(tag), head: new Element('head'), hidden: false, activeElement: null,
    defaultView: {CustomEvent: globalThis.CustomEvent}, querySelector: () => null,
    addEventListener() {}, removeEventListener() {}, dispatchEvent: event => {events.push(event.detail); return true;}};
  const s = new DroneStudio({document, window: windowFor(sockets), host: new Element('div'), family});
  s.config = configFor(s, family);
  s.build();
  // The interface sounds asked for, in order: a kind, or [kind, detail] when it carries one.
  const heard = () => events.filter(detail => detail?.kind).map(({kind, ...detail}) => Object.keys(detail).length ? [kind, detail] : kind);
  const mutes = () => events.filter(detail => detail?.source).map(detail => [detail.source, detail.muted]);
  const key = code => s.keydown({code, target: s.panel.map, preventDefault() {}, stopPropagation() {}});
  return {s, heard, mutes, key, sockets};
}

test('a change of view is heard once, from its button or its number key; the pilot seat is a way in and a way out', () => {
  const {s, heard, key} = studio('vdt');
  assert.deepEqual(heard(), [], 'building the page asks for nothing');
  s.chooseView('ground');
  s.chooseView('ground');
  key('Digit1');
  assert.equal(s.view, 'pilot');
  s.panel.views.get('ground').click();
  key('Digit4');
  assert.deepEqual(heard(), ['ui.tab', 'trn.seat', ['trn.seat', {variant: 'out'}]]);
  // The buttons leave the sound to chooseView, or a press would be heard twice.
  for (const button of s.panel.views.values()) assert.equal(button.dataset.sound, 'none');
});

test('shell/sound reads each press of the studio as the plan says, and the keys\' buttons leave it to what they share', () => {
  // The page as a browser holds it (classes and attributes), which is all a press is told from (press_cues.js).
  const document = miniDocument(), host = document.createElement('div');
  document.body.append(host);
  const s = new DroneStudio({document, window: windowFor(), host, family: 'vdt'});
  s.config = configFor(s, 'vdt');
  s.build();
  const p = s.panel;
  // What a press of it is: a sound's name, 'switch' for what shell/sound tells from what the press did, or null.
  const press = node => {const cue = pressCue(node, document); return cue === null ? null : cue.kind ?? 'switch';};
  assert.equal(press(p.connect), 'ui.tick', 'the start is the page\'s main button');
  assert.deepEqual([p.takeoff, p.pause, p.cruise].map(press), [null, null, null], 'Space, P and T sound in what they share with their buttons');
  assert.deepEqual([...p.views.values()].map(press), [null, null, null, null, null], 'and so do the number keys');
  assert.equal(press(p.return), 'ui.tab');
  if (!p.touchBar) s.buildTouch();
  for (const [proxy, owner] of [[p.touchReturn,p.return],[p.touchTakeoff,p.takeoff],
    [p.touchPause,p.pause],[p.touchCruise,p.cruise]]) {
    assert.equal(press(proxy),press(owner));
  }
  assert.equal(press(document.getElementById('drone-end')), 'ntf.end');
  assert.deepEqual([p.photo, p.video].map(press), [null, null], 'the shutter and the recording are heard as they happen');
  // The speeds are a ladder, each its own note; the one showing is silent.
  assert.deepEqual([...p.rates.values()].map(node => pressCue(node, document)),
    [null, {kind: 'ui.step', detail: {index: 1}}, {kind: 'ui.step', detail: {index: 2}}, {kind: 'ui.step', detail: {index: 3}}]);
  // An aircraft is chosen with a tick; the one already chosen changes nothing and is silent.
  assert.deepEqual([...p.models.values()].map(press), [null, 'ui.tick']);
  s.selectModel('other');
  assert.deepEqual([...p.models.values()].map(press), ['ui.tick', null]);
  // The segments need no marking: wind, takeoff type, handling and the sky are tabs, silent where already chosen.
  assert.deepEqual(p.windEditor.strengths.map(press), [null, 'ui.tab', 'ui.tab', 'ui.tab'], 'an air taxi leaves in still air');
  assert.deepEqual(p.launchButtons.map(press), ['ui.tab', 'ui.tab']);
  assert.deepEqual(p.setup.querySelectorAll('[data-flight-mode]').map(press), [null, 'ui.tab']);
  assert.deepEqual(p.lookButtons.map(press).filter(Boolean).length, p.lookButtons.length - 5, 'only the selected style, time, weather, season and quality stay silent');
  assert.ok(p.lookButtons.map(press).every(sound => sound === null || sound === 'ui.tab'));
  // Holding a stick is flying, not a press; the studio's sound switch is a switch.
  assert.deepEqual([...p.pilotButtons.values()].map(press), Array(8).fill(null));
  assert.equal(press(s.settings.sound.switch), 'switch');
});

test('Space, P and T are heard where the key and its button meet, and only when the press does something', () => {
  const {s, heard, key} = studio('vdt');
  const flying = more => ({phase: 'flying', grounded: false, paused: false, altitude_m: 10, cruise_requested: false, battery_pct: 90, ...more});
  key('KeyP'); key('Space'); key('KeyT');
  assert.deepEqual(heard(), [], 'no flight, nothing to hear');
  s.socket = {readyState: 1, send() {}};
  s.state = flying();
  key('KeyP');
  s.state = flying({paused: true});
  s.panel.pause.click();
  assert.deepEqual(heard(), ['ui.off', 'ui.on'], 'a pause is a switch going off, the resume its coming on');
  key('Space');
  assert.equal(heard().length, 2, 'paused: Space does nothing');
  s.state = flying();
  key('Space');
  s.state = flying({phase: 'takeoff'});
  s.panel.takeoff.click();
  assert.deepEqual(heard().slice(2), ['ui.tick'], 'a landing asked for; nothing while the takeoff runs');
  s.state = flying();
  key('KeyT');
  s.pendingCruise = undefined;
  s.state = flying({altitude_m: 2});
  s.panel.cruise.click();
  assert.deepEqual(heard().slice(3), ['ui.tab'], 'a conversion asked for; none below its height');
});

test('the aircraft going out of sight in a flight is a caution once for each loss, where the sight is shown', () => {
  const {s, heard} = studio();
  const sight = level => ({level, range_m: 300, elevation_deg: 8, arcmin: 2, contrast: .1, background: 'sky', sun_angle_deg: 90,
    vlos: level === 'clear' || level === 'dot', reasons: [], screen: null});
  const see = level => {s.scene.sight = level ? sight(level) : null; s.paintSight();};
  s.scene = {};
  s.socket = {readyState: 1};
  s.state = report();
  s.view = 'ground'; // Sight belongs to the observer, not the default chase camera.
  see('lost');
  assert.deepEqual(heard(), [], 'what the view opens on is not news');
  see('faint'); see('lost'); see('lost'); see('lost');
  assert.deepEqual(heard(), ['ntf.caution'], 'once, however long it stays lost');
  see('dot'); see('lost');
  assert.deepEqual(heard(), ['ntf.caution', 'ntf.caution'], 'found and lost again is another loss');
  // Another view shows no sight; coming back to an aircraft still out of sight is no new loss.
  see('clear');
  s.view = 'chase'; see(null);
  s.view = 'ground'; see('lost');
  // Before a flight the field is only looked at.
  see('clear'); s.state = null; see('lost');
  assert.equal(heard().length, 2);
});

test('a flight is heard ready, its low battery once, and a lost line once however the socket says so', () => {
  const {s, heard, sockets} = studio();
  s.activate();
  s.connect();
  const told = message => sockets.at(-1).onmessage({data: JSON.stringify(message)});
  told({type: 'ready', run_id: 'a', frame: 0, state: report({battery_pct: 100})});
  for (const [frame, battery_pct] of [[1, 19], [2, 18], [3, 17]]) told({type: 'state', frame, state: report({battery_pct, time_s: 1 + frame})});
  assert.deepEqual(heard(), ['ntf.ready', 'ntf.caution']);
  told({type: 'error', message: 'RuntimeError: native step failed'});
  assert.deepEqual(heard().slice(2), ['ntf.error']);
  sockets[0].onerror();
  sockets[0].onclose();
  assert.deepEqual(heard().slice(3), ['ntf.warning'], 'the error and the close are one loss');
  assert.equal(s.socket, null);
  // The next flight says its own; ended by the viewer (the button's press is its sound), the line closing says nothing.
  s.connect();
  told({type: 'ready', run_id: 'b', frame: 0, state: report({battery_pct: 15})});
  assert.deepEqual(heard().slice(4), ['ntf.ready', 'ntf.caution']);
  const line = sockets.at(-1);
  s.endFlight();
  line.onclose();
  assert.equal(heard().length, 6);
  s.destroy();
});

test('the studio\'s sound switch and levels are the page\'s one set (2026-12-09: one set of sound settings)', () => {
  const {s, mutes} = studio();
  const set = soundSettingsOf(s.document), kept = () => JSON.parse(s.window.localStorage.getItem(SETTINGS_KEY));
  assert.deepEqual(set.value, {enabled: true, master: .6, interface: .7, aircraft: 1, traffic: .65, ambient: .6});
  // At the set's defaults the field's engine plays as loud as it was made to.
  assert.deepEqual(Object.values(s.sound.settings).map(value => typeof value === 'number' ? Math.round(value * 100) / 100 : value), [true, .8, 1, .7, .65]);
  s.activate();
  s.settings.sound.switch.click();
  assert.equal(set.value.enabled, false, 'switched off here is switched off everywhere');
  assert.equal(s.sound.settings.enabled, false);
  assert.equal(s.settings.sound.switch.getAttribute('aria-checked'), 'false');
  assert.equal(kept().enabled, false);
  assert.equal(s.window.localStorage.getItem('aerodt.drone.sound'), null, 'nothing is kept under the studio\'s old key');
  // Changed anywhere else (the sidebar's control, the map's), this studio follows.
  set.set({enabled: true, master: .3});
  assert.equal(s.settings.sound.switch.getAttribute('aria-checked'), 'true');
  assert.equal(Math.round(s.sound.settings.master * 100), 40);
  assert.equal(s.settings.sound.rows.get('master').readout.textContent, '30%');
  // The rows are the set's, under the names they have everywhere; a field with one aircraft has no others to turn down.
  assert.deepEqual([...s.settings.sound.rows.keys()], ['master', 'interface', 'aircraft', 'ambient']);
  const row = s.settings.sound.rows.get('interface').input;
  row.value = '45'; row.oninput();
  assert.equal(set.value.interface, .45);
  s.deactivate();
  s.destroy();
  set.set({ambient: .2});
  assert.equal(Math.round(s.sound.settings.ambient * 100), 70 * .6 / .6 * 1, 'a studio that is gone no longer follows');
  assert.deepEqual(mutes(), [], 'and it asks no muting of its own: the interface reads the same set');
});

test('a rejected flight keeps the reason through the socket close and clears it on retry',()=>{
  const {s,sockets}=studio();
  s.activate();s.connect();
  const socket=sockets.at(-1);
  socket.onmessage({data:JSON.stringify({type:'error',message:'기체 설정을 확인하세요.'})});
  socket.onerror();socket.onclose();
  assert.equal(s.panel.notice.textContent,'기체 설정을 확인하세요.');
  assert.equal(s.panel.connectionError.hidden,false);
  assert.equal(s.panel.connectionError.textContent,'기체 설정을 확인하세요.');
  s.connect();
  assert.equal(s.panel.connectionError.hidden,true);
  s.destroy();
});

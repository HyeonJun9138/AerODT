// The Library's 3D model page and the interface sounds (2026-12-09 sound plan, table 10.14): the page is built as
// a browser holds it, shell/sound listens on it as it does in the app, and what it would play is written down.
// The two sounds the page asks for itself are a seat taken or left and the end of a turntable film. The rotor
// and the touchdown are no interface sounds: they are the model's own, played by the stage (library_stage_sound.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {miniDocument, miniEvent} from './shell_dom.mjs';
import {InterfaceSound} from '../../../platform/web/shell/sound/interface_sound.js';
// The page reads the renderer's own weather table by the path the server gives it.
registerHooks({resolve:(id,ctx,next)=>next(id.startsWith('/visualization/')?new URL('../../../visualization/web/'+id.slice(15),import.meta.url).href:id,ctx)});
const {ModelGalleryStudio}=await import('../../../solutions/cinema/studio/ui/model_gallery_studio.js');

const shown = node => {for (let at = node; at?.tagName; at = at.parentNode) if (at.hidden || at.getAttribute?.('hidden') !== null && at.getAttribute?.('hidden') !== undefined) return false; return true;};
const pick = (part, value) => {part.set(value); part.input.onchange();};

test('automatic wipers follow the weather of the shoot, a chosen speed holds until the model is put back', async () => {
  const {studio} = page(), {wiper} = studio.panel.motion;
  assert.ok(wiper.root.hidden);
  studio.stage = {set() {}, scenery: {visible: true}};
  studio.asset = {id: 'kp2a', group: 'uam'};
  studio.facts = {clips: [], rotors: 4, motion: {wiper: true, gear: 'wheels', views: []}};
  Object.assign(studio.settings, {landscape: 'city', weather: 'snow'});
  studio.paint();
  assert.equal(wiper.root.hidden, false); assert.equal(wiper.value, 'auto');
  pick(wiper, 'low');
  await studio.motionAction('cruise', {rpm: .65});
  assert.equal(studio.settings.wiper, 'low');
  await studio.motionAction('reset', {});
  assert.equal(studio.settings.wiper, 'auto');
  studio.facts.motion.wiper = false; studio.paint();
  assert.ok(wiper.root.hidden);
});

test('a place is one choice: it brings its ground, its light and its hour, and the panel shows only what it has', async () => {
  const {studio, press} = page(), {panel} = studio, go = id => press(panel.places.root.children.find(node => node.getAttribute('data-id') === id));
  const open = id => !panel.sections.get(id).hidden;
  for (const [id, look, landscape] of [['hangar', 'hangar', 'studio'], ['hangar_night', 'hangar_night', 'studio'], ['tunnel', 'tunnel', 'studio'], ['neon', 'neon', 'city']]) {
    await go(id);
    assert.deepEqual([studio.settings.look, studio.settings.landscape, panel.places.value], [look, landscape, id]);
    assert.equal(open('looks'), false, 'a set has its own light');
  }
  assert.deepEqual([studio.settings.neon, studio.settings.time, studio.settings.altitude], [true, 'night', 150]);
  await go('apron');
  assert.deepEqual([studio.settings.neon, studio.settings.time, open('air'), open('port'), open('ground')], [false, 'noon', true, true, false], 'the next place opens by day');
  await go('white');
  assert.deepEqual([studio.settings.background, studio.settings.landscape, open('air'), open('looks')], ['white', 'studio', false, true]);
  await go('studio');
  assert.deepEqual([studio.settings.background, studio.settings.look, open('ground'), open('space')], ['look', 'studio', true, false]);
  const before = {...studio.settings}; await go('studio'); assert.deepEqual(studio.settings, before, 'the one that is chosen says nothing');
});

test('space has its scenes, its region and its sky, each only where it means something', async () => {
  const {studio} = page(), {panel} = studio;
  studio.stage = {set() {}, scenery: {visible: false}, space: {}};
  studio.choosePlace('space');
  assert.equal(studio.settings.look, 'earth_day');
  pick(panel.space, 'aurora'); assert.equal(panel.region.value, 'arctic');
  pick(panel.region, 'korea');
  const sky = key => panel.sky.find(item => item.key === key).part;
  sky('skyRoll').input.value = '23'; sky('skyRoll').input.oninput(); assert.equal(studio.settings.skyRoll, 23);
  pick(panel.space, 'earth_day'); assert.deepEqual([panel.region.value, studio.settings.skyRoll], ['korea', -12]);
  pick(panel.space, 'galaxy'); assert.ok(panel.region.root.hidden && sky('cloudCover').root.hidden);
  pick(panel.space, 'orbit'); assert.ok(panel.skyFold.hidden);
  studio.choosePlace('studio'); assert.equal(studio.settings.look, 'studio');
});

test('a motor fault is optional, stays through the states, and clears when the model is put back', async () => {
  const {studio} = page(), {panel} = studio;
  studio.stage = {set() {}, scenery: {visible: false}};
  studio.asset = {id: 'kp2a', group: 'uam'};
  studio.facts = {clips: [], rotors: 4, motion: {tilt: true, views: []}};
  panel.setModel(studio.facts, studio.states()); studio.paint();
  assert.ok(panel.motion.motor.root.hidden, 'no fault, no motor to choose');
  pick(panel.motion.fault, 'fire'); pick(panel.motion.motor, '2');
  assert.equal(panel.motion.motor.root.hidden, false);
  await studio.motionAction('cruise', {rpm: .6, tilt: 90});
  assert.deepEqual([studio.settings.motor, studio.settings.fault], [2, 'fire']);
  await studio.motionAction('reset', {});
  assert.equal(studio.settings.fault, 'off');
  studio.facts.rotors = 0; studio.facts.motion = {views: []}; studio.paint();
  assert.ok(panel.motion.fault.root.hidden); assert.equal(panel.still.hidden, false, 'a model that cannot move says so');
});

test('one shutter: it makes what is chosen, and ends what is being made', async () => {
  const {studio, press} = page(), {strip} = studio, made = [];
  assert.equal(strip.shutter.getAttribute('aria-disabled'), 'true'); assert.equal(strip.shutter.title, '모델 준비 중');
  studio.stage = {set() {}}; studio.asset = {id: 'kp2a', group: 'uam'}; studio.facts = {clips: [], rotors: 0, motion: {views: []}};
  Object.assign(studio, {saveStill: async () => made.push('photo'), saveFilm: async () => made.push('turn'), saveJourney: async () => made.push('flight'), toggleRecording: () => made.push('record')});
  for (const id of ['photo', 'turn', 'record']) {studio.setMode(id); studio.paint(); await press(strip.shutter);}
  assert.deepEqual(made, ['photo', 'turn', 'record']);
  studio.job = new AbortController(); studio.paint();
  assert.equal(strip.shutter.getAttribute('aria-label'), '중지');
  assert.ok(strip.modes.root.inert && studio.list.list.inert && studio.panel.root.inert, 'what is drawn is not changed under it');
  const {signal} = studio.job; await press(strip.shutter); assert.ok(signal.aborted);
});

test('a flight film stands at its vertiport while it is set up, and leaves the scene as it was', () => {
  const {studio} = page(), {panel} = studio;
  const port = id => ({id, name: id, latitude: 37, longitude: 127, layout: {frame: {}, platform: {corners_m: [1, 2, 3]}, gates: [{id: 'G1'}, {id: 'G2'}], fatos: [{id: 'F1'}]}});
  Object.assign(studio, {ports: [port('jamsil'), port('yongsan')], network: {reachable: {jamsil: ['yongsan'], yongsan: ['jamsil']}}, asset: {id: 'kp2a', group: 'uam'}, facts: {clips: [], rotors: 4, motion: {views: []}}});
  studio.choosePlace('tunnel'); const before = {...studio.settings};
  studio.setMode('flight');
  assert.equal(studio.settings.landscape, 'apron'); assert.equal(studio.flightError, '');
  assert.deepEqual([panel.from.value, panel.to.value, panel.departGate.value], ['jamsil', 'yongsan', 'G1']);
  assert.ok(panel.sections.get('places').hidden && !panel.sections.get('shots').hidden);
  studio.setMode('photo');
  assert.deepEqual(studio.settings, before);
  // What does not fly has no flight film.
  studio.asset = {id: 'iss', group: 'satellite'}; studio.paint();
  assert.equal(studio.strip.modes.root.children[3].getAttribute('aria-disabled'), 'true');
});

test('the models stand in the sidebar while the page is in sight', () => {
  const filled = [], {studio} = page({sidebar: {fill: node => filled.push(node)}});
  assert.deepEqual(filled, [studio.list.root]);
  studio.activate(); studio.deactivate();
  assert.equal(filled.at(-1), null); studio.activate(); assert.equal(filled.at(-1), studio.list.root);
});

test('the doors open for boarding, not again for the flight; it lands upright on its wheels', () => {
  const {studio} = page();
  studio.stage = {set() {}, touchdown() {}}; studio.asset = {id: 'kp2a', group: 'uam'}; studio.facts = {clips: [], rotors: 4, motion: {doors: true, occupants: 4, gear: 'wheels', tilt: true, views: []}};
  studio.setMotion({boarded: true}); assert.equal(studio.settings.door, true);
  studio.setMotion({door: false}); studio.setMotion({boarded: true, rpm: .8, tilt: 90, ground: false}); assert.equal(studio.settings.door, false);
  studio.states().find(state => state.label === '착지').press();
  assert.deepEqual([studio.settings.tilt, studio.settings.ground], [0, true]);
});

test('leaving keeps a screen recording and asks only before a film on its way is lost', () => {
  const {studio} = page(), stops = [];
  studio.activate();
  studio.recording = {stop: discard => stops.push(discard)}; studio.stage = {stop() {}, recording: true};
  assert.equal(studio.question().action, '나가기');
  studio.deactivate(); assert.deepEqual(stops, [false, false], 'stored as far as it got');
  studio.recording = null; assert.equal(studio.question(), null);
  studio.job = new AbortController(); studio.mode = 'photo'; assert.equal(studio.question(), null);
  studio.mode = 'turn'; assert.equal(studio.question().action, '중지하고 나가기');
});

function page(more = {}) {
  const document = miniDocument(), store = new Map(), heard = [];
  // The small DOM stamps the target on what it dispatches, which a real CustomEvent refuses.
  class PlainEvent {constructor(type, {detail} = {}) {this.type = type; this.detail = detail;}}
  const window = {CustomEvent: PlainEvent, setTimeout: () => 0, clearTimeout() {}, location: {search: ''}, matchMedia: () => ({matches: false})};
  document.defaultView = window;
  const sound = new InterfaceSound({document, window, storage: {getItem: () => null, setItem() {}}, cues: {}, createContext: () => null}).start();
  // A kind, or [kind, detail] when it carries one.
  sound.cue = (kind, {kind: _kind, ...detail} = {}) => {heard.push(Object.keys(detail).length ? [kind, detail] : kind);};
  const host = document.createElement('div');
  document.body.append(host);
  const storage = {getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value))};
  const studio = new ModelGalleryStudio({document, window, host, storage, fetch: async () => ({ok: false, status: 503}),
    style: async () => {}, runtime: async () => ({}), makeStage: async () => null, ...more});
  studio.build();
  // A press as the app hears it: shell/sound first, then the control's own handler, and a switch told after it.
  const press = async node => {
    const from = heard.length;
    node.dispatchEvent(miniEvent('click', {isTrusted: true, button: 0}));
    await new Promise(resolve => setTimeout(resolve, 2));
    return heard.slice(from);
  };
  return {studio, document, heard, press};
}

test('each press of the model page is heard as the plan says', async () => {
  const {studio, document, press} = page();
  studio.stage = {playing: false, setPlaying(on) {this.playing = on;}, set() {}, fit() {}, seat() {}, touchdown() {}};
  studio.asset = {id: 'kp2a', group: 'uam'}; studio.facts = {clips: ['walk'], rotors: 4, motion: {gear: 'wheels', views: []}};
  studio.panel.setModel(studio.facts, studio.states()); studio.paint();
  const {panel, strip} = studio;
  // The rotor and the clip are switches of their own.
  assert.deepEqual([await press(panel.rotor.root), await press(panel.rotor.root)], [['ui.on'], ['ui.off']]);
  assert.deepEqual([await press(panel.play.root), await press(panel.play.root)], [['ui.on'], ['ui.off']]);
  // The lights are one choice of a set: another one is a change of view, the one showing is nothing.
  const other = panel.looks.root.children.find(node => !node.hidden && node.getAttribute('aria-pressed') !== 'true');
  assert.deepEqual(await press(other), ['ui.tab']);
  assert.deepEqual(await press(other), []);
  // A picture saved is a shutter; a film is heard beginning.
  Object.assign(studio, {saveStill: async () => null, saveFilm: async () => null, select: async () => {}});
  assert.deepEqual(await press(strip.shutter), ['ui.shutter'], 'not the tick of a main button');
  studio.setMode('turn');
  assert.deepEqual(await press(strip.shutter), ['ui.on']);
  // A model picked is a tick.
  studio.list.fill({groups: ['uam'], assets: [{id: 'kp2a', group: 'uam', title: 'KP2A', variants: [{id: 'model'}]}]});
  assert.deepEqual(await press(studio.list.groups[0].part.root.children[0]), ['ui.tick']);
});

test('a seat taken and a seat left are heard as a door', () => {
  const {studio, heard} = page();
  studio.asset = {id: 'kp2a', motion: {views: [{id: 'pilot', label: '조종석'}, {id: 'cabin', label: '객실'}]}};
  studio.setSeat('pilot');
  studio.setSeat('cabin');
  studio.setSeat('out');
  assert.deepEqual(heard, ['trn.seat', 'trn.seat', ['trn.seat', {variant: 'out'}]]);
});

test('a turntable film is heard ending, drawn out or cancelled, and not when the page was left or no film began', async () => {
  const {studio, heard} = page();
  const film = async record => {
    Object.assign(studio, {active: true, facts: {}, stage: {record}, paint() {}, download() {}});
    return studio.saveFilm();
  };
  assert.ok(await film(async () => ({size: 1})));
  assert.deepEqual(heard, ['ui.off'], 'its start was the button\'s own press');
  assert.equal(await film(async () => {throw Object.assign(new Error('stopped'), {name: 'AbortError'});}), null);
  assert.deepEqual(heard, ['ui.off', 'ui.off'], 'cancelled, it is over as well');
  // Leaving the page stops the film without a sound of the page's.
  assert.equal(await film(async () => {studio.active = false; throw Object.assign(new Error('left'), {name: 'AbortError'});}), null);
  assert.equal(heard.length, 2);
  // Nothing to film: nothing begun, nothing heard.
  Object.assign(studio, {active: true, facts: null});
  assert.equal(await studio.saveFilm(), null);
  assert.equal(heard.length, 2);
});

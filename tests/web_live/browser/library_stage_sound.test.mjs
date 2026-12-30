// Library / 3D 모델: the model on the stage is heard (2026-12-09 sound plan, G16). Turning rotors are that
// airframe hovering, played through the drone studio's engine at one quiet level whatever the model weighs;
// the 착지 button's set-down is heard when the wheels meet the floor, not when the button is pressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {miniDocument} from './shell_dom.mjs';
import {acousticProfile, rotorVoice} from '../../../visualization/web/drone_sound_model.js';
import {FLIGHT_HOVER_SHARE, HOVER_SHARE, STAGE_GAIN, StageSound, stageAircraft, stageFrame} from '../../../solutions/cinema/studio/ui/stage_sound.js';
import {SoundSettings, soundSettingsOf} from '../../../platform/web/shell/sound/sound_settings.js';
// The page reads the renderer's own weather table by the path the server gives it.
registerHooks({resolve:(id,ctx,next)=>next(id.startsWith('/visualization/')?new URL('../../../visualization/web/'+id.slice(15),import.meta.url).href:id,ctx)});
const {ModelGalleryStudio}=await import('../../../solutions/cinema/studio/ui/model_gallery_studio.js');

const KP2A = {id: 'kp2a', group: 'uam', extent_m: 13.2}, KP2A_FACTS = {rotors: 4, size: [13.2, 10, 5.3], motion: {gear: 'wheels', wheels: true, rpm: 1120}};
const QUAD = {id: 'drone_camera', group: 'drone', extent_m: .71}, QUAD_FACTS = {rotors: 4, size: [.71, .63, .14], motion: {gear: null, wheels: false, rpm: null}};

test('a model is given a voice from what the gallery knows of it: its rotors, its size, its rotors\' top speed', () => {
  const quad = stageAircraft({id: 'q', rotors: 4, extentM: .71, group: 'drone'});
  assert.equal(quad.family, 'multirotor');
  assert.deepEqual([quad.model.propellers.length, quad.model.rotor_blades, quad.model.span_m], [4, 2, .71]);
  assert.ok(quad.model.mass_kg > 1 && quad.model.mass_kg < 5, `a drone of that size: ${quad.model.mass_kg} kg`);
  // A record with a rotor speed is an aircraft the flight room knows: heard at that speed, the button's setting its hover.
  const kp2a = stageAircraft({id: 'kp2a', rotors: 4, extentM: 13.2, topRpm: 1120, group: 'uam'});
  assert.equal(kp2a.family, 'vdt');
  // The button's setting is heard as the speed it really hovers at: 958 of its 1,120 a minute, as in the flight room.
  assert.deepEqual([kp2a.model.rotor_blades, kp2a.model.hover_rpm], [5, 1120 * FLIGHT_HOVER_SHARE]);
  assert.ok(Math.abs(kp2a.model.hover_rpm - 958) < 1);
  assert.ok(kp2a.model.mass_kg > 1500 && kp2a.model.mass_kg < 4000);
  assert.equal(stageAircraft({rotors: 12}).model.propellers.length, 8, 'as many voices as the engine has');
  assert.equal(stageAircraft({rotors: 0, extentM: NaN}).model.span_m, 1);
});

test('the stage as the engine takes it: the hover at the button\'s setting, one quiet place, a wall from a seat', () => {
  const {model, family} = stageAircraft({id: 'kp2a', rotors: 4, extentM: 13.2, topRpm: 1120, group: 'uam'}), profile = acousticProfile(model, family);
  const hover = stageFrame(profile, {rpm: HOVER_SHARE}, rotorVoice);
  assert.equal(hover.rotors.length, 4);
  assert.ok(Math.abs(hover.rotors[0].blade_pass_hz - 1120 * FLIGHT_HOVER_SHARE / 60 * 5) < 1e-6, 'five blades at the hover speed');
  assert.ok(Math.abs(hover.rotors[0].ratio - 1) < 1e-9);
  assert.deepEqual(hover.path, {gain: STAGE_GAIN, lowpass_hz: 9000, delay_s: 0, pan: 0});
  // Nothing of a place under the model, and no recordings asked for.
  assert.equal(hover.ambience.beds, undefined);
  assert.deepEqual([hover.ambience.wind_level, hover.ambience.city_level, hover.ambience.birds_per_minute, hover.airframe.whoosh_level], [0, 0, 0, 0]);
  // Still, it is silent; faster, louder and higher.
  assert.deepEqual(stageFrame(profile, {rpm: 0}, rotorVoice).rotors.map(voice => voice.level), [0, 0, 0, 0]);
  const full = stageFrame(profile, {rpm: 1}, rotorVoice);
  assert.ok(full.rotors[0].level > 2 * hover.rotors[0].level && full.rotors[0].blade_pass_hz > hover.rotors[0].blade_pass_hz);
  // From a seat the rotors are behind the cabin wall.
  assert.deepEqual(stageFrame(profile, {rpm: HOVER_SHARE, inside: true}, rotorVoice).path, {gain: STAGE_GAIN / 2, lowpass_hz: 650, delay_s: 0, pan: 0});
  // A model with no rotor speed of its own hovers at the button's setting too.
  const quad = stageAircraft({id: 'q', rotors: 4, extentM: .71}), small = acousticProfile(quad.model, quad.family);
  assert.ok(Math.abs(stageFrame(small, {rpm: HOVER_SHARE}, rotorVoice).rotors[0].ratio - 1) < 1e-9);
  // Before the engine is here there is nothing to play, and nothing throws.
  assert.deepEqual(stageFrame(null, {rpm: .6}).rotors, []);
});

// ---- the page's sound, with an engine that writes down what it is given ----
function stage({enabled = true} = {}) {
  const updates = [], made = [];
  class Engine {
    constructor(context, options) {made.push(options); this.aircraft = null;}
    setAircraft(profile) {this.aircraft = profile;}
    update(frame, levels) {updates.push({frame, levels});}
    close() {this.closed = true;}
  }
  class Context {
    constructor() {this.state = 'running'; Context.made = (Context.made ?? 0) + 1;}
    resume() {this.state = 'running'; return Promise.resolve();}
    suspend() {this.state = 'suspended'; return Promise.resolve();}
    close() {this.state = 'closed'; return Promise.resolve();}
  }
  const document = {}, set = soundSettingsOf(document, null);
  set.set({enabled});
  let loads = 0;
  const sound = new StageSound({window: {AudioContext: Context}, document, load: async () => {loads++; return {acousticProfile, rotorVoice, Engine};}});
  return {sound, set, updates, made, Context, loads: () => loads};
}

test('rotors that start turning are heard as that model hovering, every model at the same level', async () => {
  const {sound, updates, made, Context, loads} = stage();
  assert.equal(sound.arm(), false, 'nothing on the stage, nothing to open the device for');
  assert.equal(sound.setModel(null), null);
  assert.equal(loads(), 0, 'a model that cannot be heard asks for no engine');
  await sound.setModel(QUAD, QUAD_FACTS);
  assert.equal(loads(), 1);
  assert.equal(sound.context, null, 'and none is opened until something turns');
  sound.show({rpm: HOVER_SHARE});
  assert.equal(Context.made, 1);
  assert.deepEqual(made, [{createPlace: null}], 'no recordings of a place');
  const quad = updates.at(-1);
  assert.equal(quad.frame.rotors.length, 4);
  assert.ok(quad.frame.rotors[0].level > 0);
  // The model's own weight is taken out again: what reaches the output does not go with its size.
  const heard = update => update.frame.rotors[0].level * Math.sqrt(update.frame.rotors.length) * update.levels.aircraft;
  await sound.setModel(KP2A, KP2A_FACTS);
  assert.equal(loads(), 1, 'the engine is fetched once');
  assert.equal(sound.state.rpm, 0, 'a new model stands still');
  sound.show({rpm: HOVER_SHARE});
  const large = updates.at(-1);
  assert.ok(sound.profile.loudness > 5);
  assert.ok(Math.abs(heard(large) - heard(quad)) < 1e-9, `${heard(large)} and ${heard(quad)}`);
  assert.ok(Math.abs(large.levels.master - .8) < 1e-9);
  // Tilt and a seat are shown as they change.
  sound.show({tilt: 90, inside: true});
  assert.equal(updates.at(-1).frame.path.lowpass_hz, 650);
  // Stopped, the device is let go after a moment; the page left, at once.
  sound.show({rpm: 0});
  assert.deepEqual(updates.at(-1).frame.rotors.map(voice => voice.level), [0, 0, 0, 0]);
  assert.ok(sound.sleepTimer);
  sound.close();
  assert.equal(sound.context, null);
  sound.destroy();
});

test('the set-down is heard when the wheels meet the floor, with a knock of the struts where there are wheels', async () => {
  const {sound, updates} = stage();
  assert.equal(sound.touchdown(), false, 'no model');
  await sound.setModel(KP2A, KP2A_FACTS);
  assert.equal(sound.arm(), true, 'the 착지 press opens the device');
  updates.length = 0;
  assert.equal(sound.touchdown(.9), true);
  const [{frame, levels}] = updates;
  assert.deepEqual(frame.events.map(event => [event.type, event.wheels]), [['touchdown', 3]]);
  assert.ok(frame.events[0].strength > 1 && frame.events[0].strength < 1.6);
  assert.ok(Math.abs(levels.aircraft * sound.profile.loudness - 1) < 1e-9, 'as heavy as it is played, not as heavy as it is');
  // The next moment carries no landing.
  sound.show({tilt: 10});
  assert.deepEqual(updates.at(-1).frame.events, []);
  // Skids have no struts to knock.
  await sound.setModel({id: 'kp2a_skid', group: 'uam', extent_m: 13.2}, {rotors: 4, motion: {gear: 'skid', wheels: false, rpm: 1120}});
  sound.touchdown();
  assert.equal(updates.at(-1).frame.events[0].wheels, 0);
  sound.destroy();
});

test('it follows the page\'s one set: the levels, and silence when all sound is switched off', async () => {
  const {sound, set, updates} = stage();
  await sound.setModel(QUAD, QUAD_FACTS);
  sound.show({rpm: HOVER_SHARE});
  set.set({master: .3});
  assert.ok(Math.abs(updates.at(-1).levels.master - .4) < 1e-9);
  set.set({enabled: false});
  assert.equal(updates.at(-1).levels.enabled, false);
  assert.ok(sound.sleepTimer, 'the device is let go while nothing may be heard');
  set.set({enabled: true});
  assert.equal(sound.sleepTimer, null);
  // Switched off before anything turned, no device is opened at all.
  const quiet = stage({enabled: false});
  await quiet.sound.setModel(QUAD, QUAD_FACTS);
  quiet.sound.show({rpm: HOVER_SHARE});
  assert.equal(quiet.sound.context, null);
  assert.equal(quiet.sound.touchdown(), false);
  sound.destroy(); quiet.sound.destroy();
  set.set({master: .5});
  assert.equal(set.watchers.size, 0);
});

test('the page asks for it where the plan says: the model, its rotors, a seat, the set-down, and leaving', async () => {
  const document = miniDocument(), calls = [];
  // The small DOM stamps the target on what it dispatches, which a real CustomEvent refuses.
  class PlainEvent {constructor(type, {detail} = {}) {this.type = type; this.detail = detail;}}
  const window = {CustomEvent: PlainEvent, setTimeout: () => 0, clearTimeout() {}, location: {search: ''}, matchMedia: () => ({matches: false})};
  document.defaultView = window;
  const host = document.createElement('div');
  document.body.append(host);
  const sound = new Proxy({}, {get: (_, name) => (...args) => {calls.push([name, ...args]); return true;}});
  const facts = {clips: [], rotors: 4, size: [13.2, 10, 5.3], motion: {gear: 'wheels', wheels: true, rpm: 1120, views: [{id: 'pilot', label: '조종석'}], tilt: true, doors: false, occupants: 0, surfaces: 0}};
  const stage = {people: [], set() {}, fit() {}, seat() {}, start() {}, stop() {}, setTheme() {}, setSize() {}, setInset() {}, setClip() {}, destroy() {},
    touchdown() {calls.push(['stage.touchdown']);}, load: async () => facts};
  const studio = new ModelGalleryStudio({document, window, host, storage: {getItem: () => null, setItem() {}}, fetch: async () => ({ok: false, status: 503}),
    style: async () => {}, runtime: async () => ({}), makeStage: async () => stage, makeSound: options => {calls.push(['made', options.window === window]); return sound;}});
  assert.deepEqual(calls.splice(0), [['made', true]]);
  studio.build();
  studio.index = {assets: [{...KP2A, title: 'KP-2A', motion: {views: [{id: 'pilot', label: '조종석'}]}, variants: [{id: 'model', label: '운용 형상', uri: '/kp2a.glb'}]}], groups: ['uam']};
  studio.active = true;
  await studio.boot();
  await studio.select('kp2a');
  assert.deepEqual(calls.splice(0).map(([name, a, b]) => [name, a?.id ?? a, b === facts]),
    [['setModel', null, false], ['setModel', 'kp2a', true]], 'silent while the model is fetched, its voice once it stands');
  // The rotor button sets the hover; the slider and the tilt are told as they move; the look is not sound's business.
  studio.panel.rotor.root.onclick();
  assert.deepEqual(calls.splice(0), [['show', {rpm: HOVER_SHARE, tilt: 0}]]);
  studio.setMotion({tilt: 45});
  studio.apply({exposure: 1});
  assert.deepEqual(calls.splice(0), [['show', {rpm: HOVER_SHARE, tilt: 45}]]);
  // A seat taken is the cabin wall; a fitted view steps out again.
  studio.setSeat('pilot');
  assert.deepEqual(calls.splice(0), [['show', {inside: true}]]);
  studio.view('front');
  assert.deepEqual(calls.splice(0), [['show', {inside: false}]]);
  // 착지: the press opens the device, turns the rotors upright and lifts the model; the sound is the wheels coming down, said by the stage.
  studio.states().find(state => state.label === '착지').press();
  assert.deepEqual(calls.splice(0), [['arm'], ['show', {rpm: HOVER_SHARE, tilt: 0}], ['stage.touchdown']]);
  stage.onTouchdown(.9);
  assert.deepEqual(calls.splice(0), [['touchdown', .9]]);
  // Off screen nothing lands aloud, and the device is let go.
  studio.deactivate();
  stage.onTouchdown(.9);
  assert.deepEqual(calls.splice(0), [['close']]);
  studio.destroy();
  assert.deepEqual(calls.splice(0), [['destroy']]);
  // The stage tells the page from the gear's own moment of touchdown.
  const root = new URL('../../../solutions/cinema/studio/ui/', import.meta.url);
  assert.match(readFileSync(new URL('airframe_motion.js', root), 'utf8'), /if\(this\.lift<=0\)\{this\.lift=0;this\.hop=null;wow=true;touchdown=true;this\.onTouchdown\?\.\(HOP_SINK_MPS\);\}/);
  assert.match(readFileSync(new URL('model_stage.js', root), 'utf8'), /this\.extra\.onTouchdown=sink=>this\.onTouchdown\?\.\(sink\);/);
  assert.ok(new SoundSettings().value.enabled);
});

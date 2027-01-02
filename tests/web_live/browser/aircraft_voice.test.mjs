import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {acousticProfile, soundFrame, soundMemory} from '../../../visualization/web/drone_sound_model.js';
import {AIRCRAFT_PLANS, aircraftFrame, aircraftVoice, rotorSpeeds} from '../../../visualization/web/aircraft_voice.js';
import {entitySoundProfile} from '../../../visualization/web/entity_sound_profile.js';
import {SelectedEntityAudio} from '../../../visualization/web/selected_entity_audio.js';
import {DroneSound} from '../../../visualization/web/drone_sound.js';
import {doorListener} from '../../../visualization/web/door_motion.js';
import {doorShare} from '../../../visualization/web/cabin_passengers.js';
import {sceneSoundSample} from '../../../solutions/aam/integrated_operations/ui/audio/entity_sound_controls.js';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';

// One type of aircraft has one sound on every screen (2026-12-30 user request). The flight room's figures for a rotor
// speed are the standard, and the operations map and the planned flight are held to them here.

const near = (actual, expected, slack = 1e-9) => assert.ok(Math.abs(actual - expected) <= slack, `${actual} is not ${expected}`);
const record = id => JSON.parse(readFileSync(new URL(`../../../models/visual_assets/aircraft/civilian/${id}/asset.json`, import.meta.url), 'utf8'));
const HOVER = {kp2a: 958, projectairsim_airtaxi: 1265, joby_s4: 1138, amvlab_evtol: 1055, volocity: 872};
// The same aircraft as the flight room's catalogue gives it: the propellers and hinges of its own rig.
const roomModel = id => {
  const {rotors} = record(id).flight_visual, plan = AIRCRAFT_PLANS[id];
  const model = {id, aam_practice: true, mass_kg: plan.mass_kg, span_m: plan.span_m, cruise_supported: id !== 'volocity', speed_mps: plan.speed_mps ?? 5,
    propellers: rotors.nodes.map(node => ({node: node.name, axis: [0, 1, 0]})), aam_rotors: {tilt: rotors.tilt}};
  for (const key of ['rotor_blades', 'rotor_diameter_m', 'hover_rpm', 'cruise_speed_mps']) if (plan[key]) model[key] = plan[key];
  return model;
};

class Param {
  constructor(value = 0) {this.value = value; this.calls = 0;}
  setTargetAtTime(value) {this.value = value; this.calls++;}
  setValueAtTime(value) {this.value = value;}
  exponentialRampToValueAtTime(value) {this.value = value;} linearRampToValueAtTime(value) {this.value = value;}
  cancelScheduledValues() {}
}
class Node {
  constructor(kind) {
    this.kind = kind; this.out = [];
    for (const key of ['gain', 'frequency', 'detune', 'Q', 'pan', 'delayTime', 'threshold', 'knee', 'ratio', 'attack', 'release', 'playbackRate']) this[key] = new Param();
  }
  connect(to) {this.out.push(to); return to;} disconnect() {this.gone = true;} start() {this.started = true;} stop() {this.stopped = true;}
  setPeriodicWave(wave) {this.wave = wave;}
}
class Context {
  constructor() {Object.assign(this, {currentTime: 0, sampleRate: 8000, state: 'suspended', nodes: [], destination: new Node('destination')});}
  node(kind) {const node = new Node(kind); this.nodes.push(node); return node;}
  createGain() {return this.node('gain');} createOscillator() {return this.node('oscillator');} createBufferSource() {return this.node('source');}
  createBiquadFilter() {return this.node('filter');} createDynamicsCompressor() {return this.node('compressor');} createStereoPanner() {return this.node('panner');}
  createWaveShaper() {return this.node('shaper');} createDelay() {return this.node('delay');} createChannelMerger() {return this.node('merger');}
  createPeriodicWave(real, imag) {return {real, imag};}
  createBuffer(channels, length, rate) {const data = new Float32Array(length); return {length, duration: length / rate, getChannelData: () => data};}
  async resume() {this.state = 'running';} async suspend() {this.state = 'suspended';} async close() {this.state = 'closed';}
}
const flying = (id, extra = {}) => ({entity_id: 'u1', kind: 'uam', visual_asset_id: id, rotor_radps: HOVER[id] * Math.PI / 30, tilt_deg: 0, speed_mps: 0, flight_phase: 'takeoff', ...extra});
async function mapEngine() {
  const context = new Context(), audio = new SelectedEntityAudio({createContext: () => context, createPlace: () => ({update() {}, close() {}, prepare() {}, play: (id, options) => {played.push({id, ...options}); return true;}})}), played = [];
  await audio.enable();
  return {context, audio, played};
}

test('selected propulsion uses the instrument shaft IDs, including a stopped motor, and rejects partial packets', () => {
  const entity = flying('kp2a', {rotor_radps: 75, actuator_observation: {schema_version: 1, airframe: 'vtol-front-tiltrotor',
    rotors: ['RR', 'FR', 'RL', 'FL'].map((id, index) => ({id: 'Prop_' + id + '_actuator', speed_radps: [0, 95, 100, 105][index]}))}});
  const globe = {selected: 'u1', items: new Map([['u1', {entity, position: {x: 1, y: 0, z: 0}}]]),
    viewer: {camera: {positionWC: {x: 0, y: 0, z: 0}}}};
  const at = sceneSoundSample(globe, 0);
  const voice = aircraftVoice('kp2a'), settings = {rotorRadps: 75, distance: 20};
  const frame = aircraftFrame(voice, at.entity, settings, soundMemory(voice.profile));
  near(frame.rotors[0].blade_pass_hz, 105 * 5 / (2 * Math.PI));
  assert.equal(frame.rotors[3].level, 0);
  assert.equal(entity.rotors_rpm, undefined);
  entity.actuator_observation.rotors.pop();
  assert.equal(sceneSoundSample(globe, 300).entity.rotors_rpm, undefined);
});

test('the same rotor speed gives the same note, blades and level in the flight room and on the map', () => {
  for (const [id, rpm] of Object.entries(HOVER)) for (const share of [.7, 1, 1.15]) {
    const model = roomModel(id), profile = acousticProfile(model, 'multirotor'), voice = aircraftVoice(id);
    const {rotors: a, ...room} = profile, {rotors: b, ...map} = voice.profile;
    assert.deepEqual(map, room, id);
    assert.deepEqual(b.map(({role, blades}) => [role, blades]), a.map(({role, blades}) => [role, blades]), id + ': which rotors tilt, and their blades');
    const heard = soundFrame({profile, model, view: 'chase', memory: soundMemory(profile), seconds: 0, chaseEye: {north_m: -25, east_m: 0, up_m: 1, facing_deg: 0},
      state: {rotors_rpm: a.map(() => rpm * share), front_tilt_deg: 90, north_m: 0, east_m: 0, altitude_m: 1, airspeed_mps: 0, flight_regime: 'hover'}});
    const entity = flying(id, {rotor_radps: rpm * share * Math.PI / 30});
    const drawn = aircraftFrame(voice, entity, {distance: 25, rotorRadps: entity.rotor_radps}, soundMemory(voice.profile));
    for (const [index, rotor] of heard.rotors.entries()) for (const key of ['blade_pass_hz', 'level', 'rush_level', 'rush_hz', 'motor_level'])
      near(drawn.rotors[index][key], rotor[key], 1e-6);
    near(drawn.path.gain, heard.path.gain); near(drawn.path.lowpass_hz, heard.path.lowpass_hz, 1e-6);
    // A neighbour's one voice is the same note.
    near(entitySoundProfile(entity, 25).frequency, heard.rotors[0].blade_pass_hz, 1e-6);
  }
});

test('every air taxi is a propeller of KP-2A\'s kind at the hover, and its drive is never the larger sound', () => {
  for (const id of ['nasa_tiltwing', 'nasa_qsmr', 'nasa_lift_cruise', 'x_57', ...Object.keys(HOVER)]) {
    const rig = record(id).flight_visual, heard = entitySoundProfile(flying(id, {rotor_radps: (HOVER[id] ?? 1265) * Math.PI / 30}), 25, {rig});
    assert.ok(heard.frequency >= 69 && heard.frequency <= 101, `${id} ${heard.frequency}`);
    assert.ok(heard.heard.motor < heard.heard.level * .08, `${id}: no whine over the propellers`);
  }
});

test('in the cruise the rotors that stand still are in the mean: the ones that pull are heard at their own speed', () => {
  const kp2a = aircraftVoice('kp2a');
  assert.deepEqual(rotorSpeeds(kp2a, 400, 0), [400, 400, 400, 400]);
  assert.deepEqual(rotorSpeeds(kp2a, 400, 90), [800, 800, 0, 0]);
  const wing = rotorSpeeds(aircraftVoice('x_57', record('x_57').flight_visual), 100, 0);
  assert.deepEqual(wing, [100, 100, ...Array(12).fill(0)], 'rotors that start with the wing are still, and the mean is of an aircraft without them');
  near(entitySoundProfile(flying('kp2a', {rotor_radps: 400 * Math.PI / 30, tilt_deg: 90, speed_mps: 59}), 25).frequency, 800 / 60 * 5, 1e-6);
});

test('the listened-to aircraft is played by the room\'s engine, at the room\'s level, once', async () => {
  const {context, audio} = await mapEngine();
  audio.setVolume(.45);
  audio.update({entity: flying('kp2a'), distance: 25, rig: null});
  assert.ok(audio.engine, 'the engine of the flight room');
  assert.equal(audio.engine.rotors.length, 4);
  near(audio.engine.master.gain.value, .8, 1e-9);
  assert.equal(audio.roomOut.gain.value, 1);
  assert.ok(audio.engine.rotors.every(rotor => Math.abs(rotor.tone.frequency.value / rotor.detune - 79.83) < .1));
  assert.ok(audio.voices.every(voice => voice.output.gain.value === 0), 'and not by the cheap voice as well');
  // Another type: the first fades, then the voices are the second's.
  const nodes = context.nodes.length;
  context.currentTime = 1; audio.update({entity: flying('joby_s4', {entity_id: 'u2'}), distance: 25});
  assert.equal(audio.engine.rotors.length, 4); assert.equal(audio.engine.spread.gain.value, 0);
  context.currentTime = 1.3; audio.update({entity: flying('joby_s4', {entity_id: 'u2'}), distance: 25});
  assert.equal(audio.engine.rotors.length, 6); assert.ok(audio.engine.spread.gain.value > 0);
  // Nothing is added for every further aircraft of a kind already heard.
  for (let i = 3; i < 30; i++) {context.currentTime += .5; audio.update({entity: flying(i % 2 ? 'joby_s4' : 'kp2a', {entity_id: 'u' + i}), distance: 25});}
  assert.ok(context.nodes.filter(node => node.started && !node.stopped && node.kind === 'oscillator').length < 40);
  assert.ok(context.nodes.length > nodes);
  context.currentTime += 1; audio.update({nearby: []});
  assert.equal(audio.engine.spread.gain.value, 0, 'let go');
  // And with nothing selected for a while after: the graph stays, and the next aircraft is heard.
  for (let i = 0; i < 20; i++) {context.currentTime += .1; audio.update({nearby: []});}
  assert.ok(audio.enabled && audio.engine, 'the sound of the map outlives letting go');
  context.currentTime += .1; audio.update({entity: flying('kp2a', {entity_id: 'again'}), distance: 25});
  assert.ok(audio.engine.spread.gain.value > 0);
  await audio.setHidden(true);
  assert.equal(audio.roomOut.gain.value, 0);
  await audio.destroy();
  assert.ok(context.nodes.filter(node => node.started && node.kind === 'oscillator').every(node => node.stopped));
});

test('the landing and the lift-off of that aircraft are the room\'s, once, and not in a day run fast', async () => {
  const {context, audio} = await mapEngine(), events = [];
  const step = (phase, timeScale = 1) => {context.currentTime += .05; audio.update({entity: flying('kp2a', {flight_phase: phase}), distance: 25, timeScale});};
  step('landing');
  audio.engine.play = event => events.push(event.type); audio.playEvent = kind => events.push(kind);
  step('landing'); step('gate_in'); step('gate_in');
  assert.deepEqual(events, ['touchdown']);
  step('landing'); step('gate_in');
  assert.deepEqual(events, ['touchdown'], 'bouncing is not chatter');
  for (let i = 0; i < 100; i++) step('gate_out');
  step('takeoff');
  assert.deepEqual(events, ['touchdown', 'topout'], 'the struts run out as it leaves the deck');
  for (let i = 0; i < 100; i++) step('takeoff', 8);
  step('gate_in', 8);
  assert.equal(events.length, 2);
  await audio.destroy();
});

test('a practice aircraft has its nacelles, its cruise and its lift-off heard', () => {
  const model = roomModel('kp2a'), profile = acousticProfile(model, 'multirotor'), memory = soundMemory(profile);
  assert.deepEqual(profile.rotors.map(rotor => rotor.role), ['tilt', 'tilt', 'lift', 'lift']);
  assert.equal(profile.cruise_mps, 59, 'its cruise, not the five metres a second its stick asks for');
  assert.ok(acousticProfile(roomModel('joby_s4')).rotors.every(rotor => rotor.role === 'tilt'));
  const at = (seconds, tilt, extra = {}) => soundFrame({profile, model, view: 'pilot', memory, seconds, wind: {speed_mps: 5, from_deg: 0},
    state: {rotors_rpm: Array(4).fill(958), north_m: 0, east_m: 0, altitude_m: 20, north_mps: 40, east_mps: 0, climb_mps: 0, grounded: false,
      actuator_observation: {tilts: {a: {actual_rad: tilt * Math.PI / 180}, b: {actual_rad: tilt * Math.PI / 180}}}, ...extra}});
  assert.equal(at(0, 0).tilt.level, 0);
  let frame;
  for (let i = 1; i <= 20; i++) frame = at(i * .05, i * .4);
  assert.ok(frame.tilt.level > profile.loudness * .3, 'eight degrees a second is the drive at work');
  for (let i = 21; i <= 60; i++) frame = at(i * .05, 8);
  assert.ok(frame.tilt.level < 1e-3, 'and a held nacelle is silent');
  assert.ok(frame.stream.level > 0, 'the air at forty metres a second into five of wind');
  const ground = soundMemory(profile), sit = (seconds, grounded) => soundFrame({profile, model, view: 'chase', chaseEye: {north_m: -25, east_m: 0, up_m: 5, facing_deg: 0}, memory: ground, seconds,
    state: {rotors_rpm: Array(4).fill(900), north_m: 0, east_m: 0, altitude_m: grounded ? 0 : .3, grounded}}).events.map(event => event.type);
  sit(0, true);
  assert.deepEqual(sit(.5, false), [], 'light on its wheels is no lift-off');
  sit(.6, true); sit(1, true);
  assert.deepEqual(sit(2, false), ['topout']);
});

test('the other pilots are heard, the nearest three, from where they fly', () => {
  const context = new Context(), window = {AudioContext: class {constructor() {return context;}}, localStorage: null};
  context.state = 'running';
  const sound = new DroneSound({window}), model = roomModel('kp2a');
  sound.setModel(model, 'multirotor'); sound.apply({master: .8, traffic: .65}); sound.arm();
  const state = {rotors_rpm: Array(4).fill(958), north_m: 0, east_m: 0, altitude_m: 20, heading_deg: 0, grounded: false, front_tilt_deg: 90};
  const pilot = (id, east_m) => ({id, model: roomModel('joby_s4'), pose: {north_m: 0, east_m, altitude_m: 20, rpm: Array(6).fill(1138), tilt: Array(6).fill(0), grounded: false, stage: 'air'}});
  const pilots = [pilot('a', 60), pilot('b', -120), pilot('c', 400), pilot('d', 900), pilot('e', 4000)];
  let time = 0;
  const step = (view, others) => {time += 50; context.currentTime = time / 1000; sound.update(state, {view, site: null, chaseEye: {north_m: -25, east_m: 0, up_m: 25, facing_deg: 0, onboard: false}, milliseconds: time, others});};
  step('chase', pilots);
  const {voices} = sound.neighbours;
  assert.deepEqual([...voices.keys()], ['a', 'b', 'c']);
  const a = voices.get('a').engine, b = voices.get('b').engine;
  assert.deepEqual(a.master.out, [sound.engine.master], 'one limiter behind them all');
  assert.equal(a.stream, undefined); assert.equal(a.ambientOut, undefined);
  assert.ok(a.rotors.every(rotor => Math.abs(rotor.tone.frequency.value / rotor.detune - 85.9) < .1), 'Joby\'s note');
  assert.ok(a.panner.pan.value > .8 && b.panner.pan.value < -.8, 'each from its side');
  near(a.spread.gain.value, 1 / Math.hypot(25, 60, 5), 1e-9);
  near(a.aircraftOut.gain.value, 1.5 * .65, 1e-9);
  step('pilot', pilots);
  near(a.spread.gain.value, 1 / Math.hypot(60, .1) * .5, 1e-6);
  assert.equal(a.air.frequency.value, 1400, 'through the wall of this pilot\'s cabin');
  for (let i = 0; i < 20; i++) step('chase', pilots.slice(1));
  assert.deepEqual([...voices.keys()], ['b', 'c', 'd'], 'one gone, the next heard');
  assert.ok(a.rotors.length === 0, 'and let go');
  sound.close();
  assert.equal(sound.neighbours, null);
});

test('a door is heard as it starts to move, on every screen that draws it', async () => {
  const moved = doorListener();
  assert.deepEqual([0, 0, .1, .5, 1, 1, .9, 0, 0, .2].map(moved), [null, null, 'opening', null, null, null, 'closing', null, null, 'opening']);
  assert.equal(doorShare({aerodtDoorKey: '1:0.250'}), .25);
  assert.equal(doorShare({}), null);
  const {context, audio, played} = await mapEngine(), model = {aerodtDoorKey: '1:0.000'};
  const place = {heightM: 5, deckDistanceM: 10, time: 'noon', weather: 'fair', water: 0, windMps: 1, inside: null, aloft: 0, rotorNearM: Infinity};
  const step = (open, distance = 20) => {model.aerodtDoorKey = '1:' + open.toFixed(3); context.currentTime += .05;
    audio.update({entity: flying('kp2a', {flight_phase: 'gate_out', rotor_radps: 0}), doorModel: model, distance, place});};
  for (const open of [0, 0, .1, .5, 1, 1, .8, 0]) step(open);
  assert.deepEqual(played.map(({id}) => id), ['FOL_door_open', 'FOL_door_close']);
  step(.1, 90);
  assert.equal(played.length, 2, 'from ninety metres nobody hears a door');
  await audio.destroy();
});

test('the planned flight is heard from beside it, without being followed', () => {
  const origin = {x: 0, y: 0, z: 0}, sample = {stage: 'climb', airborne: true, rotor_radps: 100, tilt_deg: 0, speed_mps: 10, position: {longitude: 300, latitude: 0, altitude_m: 0}};
  const globe = {sceneMode: '3d', items: new Map(), viewer: {camera: {positionWC: origin, rightWC: {x: 1, y: 0, z: 0}, positionCartographic: null}},
    C: {Cartesian3: {fromDegrees: (x, y, z) => ({x, y, z})}}, flightLayer: {sample, visible: true, asset: () => ({asset_id: 'kp2a'})}};
  const heard = sceneSoundSample(globe, 1000);
  assert.equal(heard.entity, undefined);
  assert.deepEqual(heard.nearby.map(({entity, distance, pan}) => [entity.entity_id, entity.visual_asset_id, distance, pan]), [['preview:selected-flight', 'kp2a', 300, 1]]);
  globe.flightAnchor = {x: 300, y: 0, z: 0}; globe.followedFlightSample = sample;
  assert.equal(sceneSoundSample(globe, 2000).nearby.length, 0, 'followed, it is the one listened to and no neighbour');
  globe.followedFlightSample = null; globe.flightLayer.visible = false;
  assert.equal(sceneSoundSample(globe, 3000).nearby.length, 0);
});

test('a low battery is told once for an aircraft', () => {
  const told = [], panel = {hearBattery: CockpitPanel.prototype.hearBattery, onBatteryLow: () => told.push(1)};
  for (const soc of [60, 30, 19.9, 18, 21, 19, 10]) panel.hearBattery('u1', soc);
  assert.equal(told.length, 1, 'below twenty, as in the flight room');
  panel.hearBattery('u1', 80); panel.hearBattery('u1', 15);
  assert.equal(told.length, 2, 'charged again, told again');
  panel.hearBattery('u2', 12);
  assert.equal(told.length, 3);
  panel.hearBattery('u3', undefined);
  assert.equal(told.length, 3);
});

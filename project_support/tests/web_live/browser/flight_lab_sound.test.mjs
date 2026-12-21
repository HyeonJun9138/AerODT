// 비행 시험실: the tunnel and the test flights are heard (2026-12-20 user request: 풍동쪽, 비행시험쪽, 기계음 및 바람 소리
// 자연스럽게). What the 3D view shows moving is what is heard: the tunnel's fans and the air past the model, the rotors
// at the speed the test reports, the nacelles while they move; the rotors are the drone studio's and the VDT room's
// own voice, five blades for a crewed design as the Library stage has them (user_application/web/domains/flight_lab/lab_sound.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {acousticProfile, rotorVoice, tiltActuator} from '../../../../digital_twin/visualization/web/drone_sound_model.js';
import {DroneSoundEngine} from '../../../../digital_twin/visualization/web/drone_sound_engine.js';
import {FAN_X, FAN_NOTE_HZ, LabSound, LabVoice, earOf, fanHeard, labAircraft, labScene, rotorTopRpm, tunnelRoom, tunnelVoice}
  from '../../../../user_application/web/domains/flight_lab/lab_sound.js';
import {chamber} from '../../../../user_application/web/domains/flight_lab/section_geometry.js';
import {SETTINGS_KEY, soundSettingsOf} from '../../../../user_application/web/shell/sound/sound_settings.js';

class Param {
  constructor(value = 0) {this.value = value; this.targets = [];}
  setTargetAtTime(value, time, tau) {assert.ok(Number.isFinite(value) && Number.isFinite(time) && tau > 0, `target ${value} at ${time} tau ${tau}`); this.targets.push(value); this.value = value;}
  setValueAtTime(value) {this.value = value;}
  linearRampToValueAtTime(value) {this.value = value;}
  exponentialRampToValueAtTime(value) {this.value = value;}
  cancelScheduledValues() {}
}
class Node {
  constructor(context, kind, params = []) {
    this.context = context; this.kind = kind; this.connected = []; this.started = false;
    for (const name of params) this[name] = new Param(name === 'gain' ? 1 : 0);
    context.made.push(this);
  }
  connect(target) {this.connected.push(target); return target;}
  disconnect() {this.connected = []; this.context.disconnected += 1;}
  start() {assert.equal(this.started, false, 'a source starts once'); this.started = true;}
  stop() {this.stopped = true;}
  setPeriodicWave(wave) {this.wave = wave;}
}
class Context {
  constructor() {this.made = []; this.disconnected = 0; this.sampleRate = 8000; this.currentTime = 0; this.state = 'running'; this.destination = new Node(this, 'destination');}
  createGain() {return new Node(this, 'gain', ['gain']);}
  createOscillator() {return new Node(this, 'oscillator', ['frequency', 'detune']);}
  createBiquadFilter() {return new Node(this, 'filter', ['frequency', 'Q', 'gain']);}
  createDelay() {return new Node(this, 'delay', ['delayTime']);}
  createStereoPanner() {return new Node(this, 'panner', ['pan']);}
  createDynamicsCompressor() {return new Node(this, 'compressor', ['threshold', 'knee', 'ratio', 'attack', 'release']);}
  createWaveShaper() {return new Node(this, 'shaper');}
  createChannelMerger() {return new Node(this, 'merger');}
  createChannelSplitter() {return new Node(this, 'splitter');}
  createConvolver() {return new Node(this, 'convolver');}
  createConstantSource() {return new Node(this, 'constant', ['offset']);}
  createBufferSource() {return new Node(this, 'buffer', ['playbackRate']);}
  createBuffer(channels, length, rate) {const data = Array.from({length: channels}, () => new Float32Array(length)); return {duration: length / rate, numberOfChannels: channels, getChannelData: i => data[i]};}
  createPeriodicWave(real, imag) {return {real, imag};}
  suspend() {this.state = 'suspended'; return Promise.resolve();}
  resume() {this.state = 'running'; return Promise.resolve();}
  close() {this.closed = true; this.state = 'closed'; return Promise.resolve();}
}
const parts = {acousticProfile, rotorVoice, tiltActuator, Engine: DroneSoundEngine};

// KP-2A as the lab has it (family.json kp2a, trials.examine): two front nacelles that tilt, two fixed rear rotors.
const KP2A = {mtow_kg: 2192.76, diameter_m: 2.288, seats: 4, span_m: 10, cruise_mps: 59, motor_kw: 324};
const KP2A_STATS = {thrust_weight: 1.46, disk_loading: 1330, rho: 1.225, tunnel: {speed: 59},
  geometry: {extent_m: 10, wing: true, tilt_count: 2, motors: [{x: 1, y: 2, tilt: true, pusher: false}, {x: 1, y: -2, tilt: true, pusher: false},
    {x: -1.5, y: 2, tilt: false, pusher: false}, {x: -1.5, y: -2, tilt: false, pusher: false}]}};
const NORI = {mtow_kg: 1.45, diameter_m: .246, seats: 0, span_m: .478, cruise_mps: 13};
const NORI_STATS = {thrust_weight: 3.28, geometry: {extent_m: .62, wing: false, motors: [0, 1, 2, 3].map(() => ({x: 0, y: 0, tilt: false, pusher: false}))}};

test('the rotors are the design\'s own: its diameter, its top speed and hover, five blades if it carries people', () => {
  // runtime/electric_lab/motion.py: tips at 122 m/s and two more for each metre of rotor.
  assert.ok(Math.abs(rotorTopRpm(2.288) - 60 * (122 + 2 * 2.288) / (Math.PI * 2.288)) < 1e-9);
  assert.ok(Math.abs(rotorTopRpm(40) - 60 * 192 / (Math.PI * 40)) < 1e-9, 'never past 192 m/s');
  const kp2a = labAircraft(KP2A, KP2A_STATS);
  assert.deepEqual([kp2a.model.rotor_blades, kp2a.roles, kp2a.tilting], [5, ['tilt', 'tilt', 'lift', 'lift'], true]);
  assert.ok(Math.abs(kp2a.hover_rpm - kp2a.top_rpm / Math.sqrt(1.46)) < 1e-9);
  const profile = acousticProfile(kp2a.model, 'multirotor');
  assert.equal(profile.measured, true, 'heard at the speed the test reports');
  assert.deepEqual(profile.rotors.map(rotor => rotor.role), ['tilt', 'tilt', 'lift', 'lift']);
  // KP-2A at the hover: a propeller's note near the VDT room's eighty a second.
  const hover = rotorVoice(profile, profile.rotors[2], kp2a.hover_rpm, {hoverRpm: kp2a.hover_rpm});
  assert.ok(hover.blade_pass_hz > 70 && hover.blade_pass_hz < 90, `${hover.blade_pass_hz} Hz`);
  const nori = labAircraft(NORI, NORI_STATS);
  assert.deepEqual([nori.model.rotor_blades, nori.tilting], [2, false]);
  assert.equal(acousticProfile(nori.model, 'multirotor').arming_tones, true, 'a drone\'s speed controllers sing as they arm');
  const pusher = labAircraft(KP2A, {...KP2A_STATS, geometry: {...KP2A_STATS.geometry, motors: [{tilt: false, pusher: true}]}});
  assert.deepEqual([pusher.roles, pusher.model.propellers[0].axis, pusher.model.tilt.nodes], [['pusher'], [1, 0, 0], ['Tilt_0']]);
});

test('the tunnel is built round its design: one low note at the cruise whatever the size, a longer hall for a larger one', () => {
  assert.equal(FAN_X, chamber.screen + .159, 'where test_section.js puts the fans');
  const rooms = [[.62, 13], [10, 59], [14.22, 61], [2, 22]].map(([extent, cruise]) => tunnelRoom(extent, cruise));
  for (const room of rooms) {
    const atCruise = tunnelVoice(room, room.reference_mps, room.reference_mps).fan_hz;
    assert.ok(atCruise > FAN_NOTE_HZ / 1.5 && atCruise < FAN_NOTE_HZ * 1.5, `${room.extent_m}: ${atCruise} Hz`);
    assert.ok(Number.isInteger(room.note) && room.note >= 1);
  }
  assert.ok(rooms[0].reverb_s < rooms[1].reverb_s && rooms[1].reverb_s < rooms[2].reverb_s);
  assert.ok(rooms[0].size > rooms[1].size, 'a bench tunnel hisses higher');
  assert.equal(tunnelRoom(NaN, NaN).reference_mps, 20);
});

test('still air is silent; the run up raises the hum, the whine and the rush; the rotors\' wash stirs a still room', () => {
  const room = tunnelRoom(10, 59);
  const still = tunnelVoice(room, 0, 0);
  assert.deepEqual([still.fan_level, still.drive_level, still.roar_level, still.rush_level], [0, 0, 0, 0]);
  const half = tunnelVoice(room, 29.5, 29.5), full = tunnelVoice(room, 59, 59), fast = tunnelVoice(room, 100, 100);
  for (const key of ['fan_level', 'drive_level', 'roar_level', 'rush_level', 'fan_hz', 'drive_hz', 'rush_hz']) {
    assert.ok(half[key] < full[key] && full[key] < fast[key], key);
  }
  // A slow fan is felt, not heard.
  assert.equal(tunnelVoice(room, 2, 0).fan_level, 0);
  // On the stand the fans are still, and the wash is the air in the room, gustier than a tunnel's stream.
  const wash = tunnelVoice(room, 0, 0, 46);
  assert.deepEqual([wash.fan_level, wash.drive_level], [0, 0]);
  assert.ok(wash.roar_level > 0 && wash.rush_level > 0 && wash.swell > full.swell);
  assert.ok(wash.rush_level < full.rush_level, 'quieter than the tunnel at its cruise');
});

test('nearer a fan it is louder and comes from its side', () => {
  const middle = earOf({position: {x: 0, y: 0, z: -1}, matrixWorld: {elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]}});
  assert.deepEqual(fanHeard(middle, 1).gain.toFixed(3), fanHeard(middle, -1).gain.toFixed(3));
  const nearSupply = {x: 1.9, y: 0, z: -.5, right: [1, 0, 0]};
  assert.ok(fanHeard(nearSupply, 1).gain > 1.3 && fanHeard(nearSupply, -1).gain < .8);
  // Facing across the tunnel with the nose to the right: the supply fan is on the right, the extraction fan on the left.
  assert.ok(fanHeard(middle, 1).pan > .2 && fanHeard(middle, -1).pan < -.2);
  assert.equal(earOf(null), null);
});

// A FlightLab as labScene reads it: the stage's record of what its last frame showed.
const labWith = heard => ({d: KP2A, stats: KP2A_STATS, stage: {model: {}, heard,
  navigation: {lens: {position: {x: .7, y: .3, z: -.6}, matrixWorld: {elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]}}}}});

test('what is heard is what the view shows moving', () => {
  const top = rotorTopRpm(KP2A.diameter_m);
  // 공력 시험: the blower turns the fans; the rotors are still.
  const aero = labScene(labWith({air: [-59, 0, 0], speed: 59, wake: 0, tilt: 0, spinning: false, moving: true}));
  assert.deepEqual([aero.fan_mps, aero.air_mps, aero.rotors_rpm, aero.replay], [59, 59, [0, 0, 0, 0], false]);
  assert.deepEqual(aero.ear.right, [1, 0, 0]);
  // 추력 시험: only the driven rotors, at the stand's share of the top speed, and their wash.
  const stand = labScene(labWith({air: [0, 0, 0], speed: 0, wake: 46, spinning: true, moving: true, stand: {drives: [1, 1, 0, 0], speedRatio: .8}}));
  assert.deepEqual(stand.rotors_rpm, [.8 * top, .8 * top, 0, 0]);
  assert.deepEqual([stand.fan_mps, stand.wake_mps], [0, 46]);
  // 송풍 + 추력: the disks the solver drives, at the cube root of the power.
  const field = {setup: {level: .65}, disks: [{vi: 3}, {vi: 0}, {vi: 3}, {vi: 2}]};
  const powered = labScene(labWith({air: [-59, 0, 0], speed: 59, wake: 12, tilt: 30, spinning: true, moving: true, field}));
  assert.deepEqual(powered.rotors_rpm.map(rpm => Math.round(rpm)), [Math.cbrt(.65) * top, 0, Math.cbrt(.65) * top, Math.cbrt(.65) * top].map(Math.round));
  assert.equal(powered.tilt_deg, 30);
  // 시험, playing: the flight's own rotor speeds, a failed motor silent, the fans with the air along the tunnel.
  const frame = {rotors_rpm: [900, 910, 920, 930], failed_motor: 2};
  const playing = labScene(labWith({air: [-40, -1, 7], speed: Math.hypot(40, 1, 7), wake: 5, tilt: 60, spinning: true, moving: true, frame}));
  assert.deepEqual([playing.replay, playing.fan_mps, playing.rotors_rpm], [true, 40, [900, 910, 0, 930]]);
  // Paused, the picture stands still and so does the sound.
  const paused = labScene(labWith({air: [-40, 0, 0], speed: 40, wake: 5, spinning: false, moving: false, frame}));
  assert.deepEqual([paused.fan_mps, paused.air_mps, paused.wake_mps, paused.rotors_rpm], [0, 0, 0, [0, 0, 0, 0]]);
  // Nothing on show yet: nothing to hear.
  assert.equal(labScene({d: KP2A, stats: KP2A_STATS, stage: {heard: {}}}), null);
  assert.equal(labScene(null), null);
});

test('the voice runs the tunnel up at its own pace, follows a replay at once, and hears the nacelles while they move', () => {
  const context = new Context(), voice = new LabVoice(context, parts);
  voice.setAircraft(KP2A, KP2A_STATS);
  assert.equal(voice.engine.rotors.length, 4, 'a voice per rotor');
  assert.ok(voice.hall.buffer, 'the hall is made for the room');
  const settings = soundSettingsOf(null).value;
  const aero = {replay: false, fan_mps: 59, air_mps: 59, wake_mps: 0, tilt_deg: 0, rotors_rpm: [0, 0, 0, 0], ear: null};
  voice.update(aero, settings, 1 / 30, 0);
  assert.ok(voice.fan > 0 && voice.fan < 3, 'a tunnel does not reach its speed in a frame');
  for (let i = 1; i < 300; i++) voice.update(aero, settings, 1 / 30, i / 30);
  assert.ok(voice.fan > 58, 'and does in ten seconds');
  const replay = {...aero, replay: true, fan_mps: 10, air_mps: 10, rotors_rpm: [900, 900, 900, 900]};
  for (let i = 0; i < 45; i++) voice.update(replay, settings, 1 / 30, 10 + i / 30);
  assert.ok(Math.abs(voice.fan - 10) < .1 && voice.heard.every(rpm => rpm === 900), 'a replay is where its picture is');
  // The nacelles moving at twelve degrees a second are heard; held, they are not.
  let tilt = 0;
  for (let i = 0; i < 30; i++) voice.update({...aero, tilt_deg: tilt += .4}, settings, 1 / 30, 11 + i / 30);
  assert.ok(voice.tiltRate > 10 && voice.engine.actuatorGain.gain.value > 0);
  for (let i = 0; i < 30; i++) voice.update({...aero, tilt_deg: tilt}, settings, 1 / 30, 12 + i / 30);
  assert.ok(voice.tiltRate < .5);
  // A jump between tests is not a movement.
  voice.update({...aero, tilt_deg: tilt + 60}, settings, 1 / 30, 13);
  assert.ok(voice.tiltRate < .5);
  // The rotors play into the lab's hall, not straight to the device.
  assert.ok(voice.engine.ceiling.connected.includes(voice.mix) && !voice.engine.ceiling.connected.includes(context.destination));
  voice.close();
});

test('the engine plays into a room of its own when given one, and to the device otherwise', () => {
  const context = new Context(), room = context.createGain();
  assert.ok(new DroneSoundEngine(context, {createPlace: null}).ceiling.connected.includes(context.destination));
  assert.deepEqual(new DroneSoundEngine(context, {createPlace: null, destination: room}).ceiling.connected, [room]);
});

const storage = () => {const map = new Map(); return {getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), map};};
function page() {
  const listeners = new Map(), made = [];
  const target = () => ({handlers: {}, addEventListener(type, fn) {(this.handlers[type] ??= []).push(fn);}});
  const document = {hidden: false, ...target()};
  const window = {localStorage: storage(), AudioContext: class extends Context {constructor(options) {super(); this.options = options; made.push(this);}}};
  return {document, window, root: target(), made, listeners};
}

test('nothing is opened before a press in the lab; a press opens one device; leaving lets it go', async () => {
  const {document, window, root, made} = page();
  const lab = labWith({air: [-59, 0, 0], speed: 59, wake: 0, tilt: 0, spinning: false, moving: true});
  const sound = new LabSound({window, document, lab, root, load: () => Promise.resolve(parts)});
  sound.update(1 / 30);
  assert.equal(made.length, 0);
  root.handlers.pointerdown[0]();
  root.handlers.pointerdown[0]();
  assert.equal(made.length, 1, 'one device, however many presses');
  assert.equal(made[0].options.latencyHint, 'interactive');
  await sound.loading;
  sound.update(1 / 30);
  assert.equal(sound.voice.engine.rotors.length, 4, 'the design on show is the one heard');
  assert.equal(sound.audible, true);
  // The page hidden: the device sleeps; shown again with something to hear, it wakes.
  document.hidden = true; document.handlers.visibilitychange[0]();
  assert.equal(made[0].state, 'suspended');
  document.hidden = false; document.handlers.visibilitychange[0]();
  assert.equal(made[0].state, 'running');
  sound.destroy();
  assert.equal(made[0].closed, true);
  assert.equal(sound.voice, null);
  sound.update(1 / 30);
});

test('sound switched off in the one set lets the lab\'s device go', async () => {
  const {document, window, root, made} = page();
  const lab = labWith({air: [-59, 0, 0], speed: 59, wake: 0, tilt: 0, spinning: false, moving: true});
  const sound = new LabSound({window, document, lab, root, load: () => Promise.resolve(parts)});
  root.handlers.pointerdown[0]();
  await sound.loading;
  sound.update(1 / 30);
  soundSettingsOf(document).set({enabled: false});
  await new Promise(done => setTimeout(done, 5));
  assert.equal(made[0].state, 'suspended');
  assert.equal(JSON.parse(window.localStorage.getItem(SETTINGS_KEY)).enabled, false);
  assert.equal(sound.arm(), false, 'off is off until it is switched back on');
  sound.destroy();
});

test('the lab is wired to its sound: every frame, hidden, shown and left; the stage records what it shows', () => {
  const studio = readFileSync(new URL('../../../../user_application/web/domains/flight_lab/studio.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(studio, /import \{LabSound\} from '\.\/lab_sound\.js';/);
  assert.match(studio, /this\.sound=new LabSound\(\{window:this\.window,document:this\.document,lab:this,root:this\.root\}\);/);
  assert.match(studio, /tick\(dt\)\{\n    this\.sound\?\.update\(dt\);/);
  assert.match(studio, /deactivate\(\)\{[^}]*this\.sound\?\.setHidden\(true\);/);
  assert.match(studio, /activate\(\)\{\n[^\n]*this\.sound\?\.setHidden\(this\.document\.hidden\);/);
  assert.match(studio, /this\.sound\?\.destroy\(\);/);
  const tunnel = readFileSync(new URL('../../../../user_application/web/domains/flight_lab/tunnel.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(tunnel, /this\.heard=\{air,speed,wake,tilt,spinning,moving,field,stand,frame:f\};\n    if\(!this\.dirty&&!spinning/);
});

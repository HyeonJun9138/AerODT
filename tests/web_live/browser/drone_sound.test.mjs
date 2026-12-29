// The drone studio's sound player and its audio graph, against a stand-in audio context
// (visualization/web/drone_sound.js, drone_sound_engine.js): nothing is made before
// the viewer acts, the graph follows the flight, settings are kept, and everything is let go.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DroneSound, readSoundSettings} from '../../../visualization/web/drone_sound.js';
import {DroneSoundEngine} from '../../../visualization/web/drone_sound_engine.js';
import {MODEL_HOVER_RPM, acousticProfile, soundFrame, soundMemory, soundSettings} from '../../../visualization/web/drone_sound_model.js';

// Enough of Web Audio to build and drive the graph: every node records what it was told.
class Param {
  constructor(value = 0) {this.value = value; this.targets = []; this.inputs = 0;}
  setTargetAtTime(value, time, tau) {assert.ok(Number.isFinite(value) && Number.isFinite(time) && tau > 0, `target ${value} at ${time} tau ${tau}`); this.targets.push(value); this.value = value;}
  setValueAtTime(value, time) {assert.ok(Number.isFinite(value) && Number.isFinite(time)); this.value = value;}
  linearRampToValueAtTime(value, time) {assert.ok(Number.isFinite(value) && Number.isFinite(time)); this.value = value;}
  exponentialRampToValueAtTime(value, time) {assert.ok(value > 0 && Number.isFinite(time)); this.value = value;}
  cancelScheduledValues() {}
}
class Node {
  constructor(context, kind, params = []) {
    this.context = context; this.kind = kind; this.connected = []; this.started = false; this.stopped = false;
    for (const name of params) this[name] = new Param(name === 'gain' ? 1 : 0);
    context.made.push(this);
  }
  connect(target) {this.connected.push(target); if (target instanceof Param) target.inputs += 1; return target;}
  disconnect() {this.connected = []; this.context.disconnected += 1;}
  start() {assert.equal(this.started, false, 'a source starts once'); this.started = true;}
  stop() {this.stopped = true;}
  setPeriodicWave(wave) {this.wave = wave;}
}
class Context {
  constructor() {this.made = []; this.disconnected = 0; this.sampleRate = 8000; this.currentTime = 0; this.state = 'running'; this.destination = new Node(this, 'destination'); this.closed = false;}
  createGain() {return new Node(this, 'gain', ['gain']);}
  createOscillator() {return new Node(this, 'oscillator', ['frequency', 'detune']);}
  createBiquadFilter() {return new Node(this, 'filter', ['frequency', 'Q', 'gain']);}
  createDelay(max) {const node = new Node(this, 'delay', ['delayTime']); node.max = max; return node;}
  createStereoPanner() {return new Node(this, 'panner', ['pan']);}
  createDynamicsCompressor() {return new Node(this, 'compressor', ['threshold', 'knee', 'ratio', 'attack', 'release']);}
  createWaveShaper() {return new Node(this, 'shaper');}
  createChannelMerger() {return new Node(this, 'merger');}
  createConstantSource() {return new Node(this, 'constant', ['offset']);}
  createBufferSource() {return new Node(this, 'buffer', ['playbackRate']);}
  createBuffer(channels, length, rate) {const data = new Float32Array(length); return {duration: length / rate, getChannelData: () => data};}
  createPeriodicWave(real, imag) {return {real, imag};}
  suspend() {this.state = 'suspended'; return Promise.resolve();}
  resume() {this.state = 'running'; return Promise.resolve();}
  close() {this.closed = true; this.state = 'closed'; return Promise.resolve();}
}

const lift = node => ({node, axis: [0, 1, 0], turn: 1, role: 'propeller'});
const QUAD = {id: 'camera', mass_kg: 1, span_m: .715, propellers: ['FL', 'FR', 'RL', 'RR'].map(n => lift('DRONE_ROTOR_' + n))};
const HEX = {id: 'hex_pro', mass_kg: 4.2, span_m: 1.46, propellers: [1, 2, 3, 4, 5, 6].map(n => lift('DRONE_ROTOR_' + n))};
const SITE = {pilot: {north_m: -2, east_m: 8, height_m: 1.6}};
const flying = (model, extra = {}) => ({north_m: 20, east_m: 0, altitude_m: 5, north_mps: 0, east_mps: 0, climb_mps: 0, heading_deg: 0, pitch_deg: 0, roll_deg: 0,
  grounded: false, flight_regime: 'hover', rotors_rpm: model.propellers.map(() => MODEL_HOVER_RPM[model.id]), ...extra});
const storage = () => {const map = new Map(); return {getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), map};};
const browser = () => {const made = []; return {made, AudioContext: class extends Context {constructor(options) {super(); this.options = options; made.push(this);}}, setTimeout: fn => fn()};};

test('constructing and choosing an aircraft make no audio; the first click does', () => {
  const window = browser(), sound = new DroneSound({window, storage: storage()});
  sound.setModel(QUAD, 'multirotor');
  assert.equal(sound.update(flying(QUAD), {view: 'ground', site: SITE, milliseconds: 0}), false, 'nothing to play into yet');
  assert.equal(window.made.length, 0);
  assert.equal(sound.arm(), true);
  assert.equal(window.made.length, 1);
  assert.equal(sound.arm(), true);
  assert.equal(window.made.length, 1, 'one context, however many clicks');
  assert.equal(sound.engine.rotors.length, 4, 'the aircraft chosen before the click is the one heard');
  // No audio device or a browser that refuses: the studio flies on in silence.
  const broken = new DroneSound({window: {AudioContext: class {constructor() {throw new Error('no device');}}}, storage: storage()});
  assert.equal(broken.arm(), false);assert.equal(broken.engine, null);
  assert.equal(new DroneSound({window: {}, storage: storage()}).arm(), false);
});

test('the graph follows the flight: rotor pitch and level, distance, delay, the field', () => {
  const window = browser(), sound = new DroneSound({window, storage: storage()});
  sound.setModel(QUAD, 'multirotor');
  sound.arm();
  const engine = sound.engine, profile = acousticProfile(QUAD);
  assert.equal(sound.update(flying(QUAD), {view: 'ground', site: SITE, wind: {speed_mps: 3}, look: {time: 'noon'}, milliseconds: 1000}), true);
  for (const rotor of engine.rotors) {
    assert.ok(Math.abs(rotor.tone.frequency.value / profile.hover.blade_pass_hz - rotor.detune) < 1e-9);
    assert.ok(rotor.level.gain.value > 0 && rotor.depth.gain.value > 0);
  }
  assert.ok(new Set(engine.rotors.map(r => r.tone.frequency.value)).size === 4, 'no two rotors exactly alike');
  const near = engine.spread.gain.value, nearDelay = engine.delay.delayTime.value, nearAir = engine.air.frequency.value;
  assert.ok(near > 0 && nearDelay > .05 && nearDelay < .08, `23 m is ${nearDelay} s away`);
  assert.ok(engine.windGains.every(g => g.gain.value > 0) && engine.cityGain.gain.value > 0);
  // Updates closer together than the audio clock needs are skipped.
  assert.equal(sound.update(flying(QUAD), {view: 'ground', site: SITE, milliseconds: 1010}), false);
  sound.update(flying(QUAD, {north_m: 200}), {view: 'ground', site: SITE, wind: {speed_mps: 3}, milliseconds: 1100});
  assert.ok(engine.spread.gain.value < near / 5 && engine.delay.delayTime.value > nearDelay * 5 && engine.air.frequency.value < nearAir);
  assert.ok(engine.delay.delayTime.value < engine.delay.max);
  // Stopped rotors go quiet; the field stays.
  sound.update(flying(QUAD, {grounded: true, altitude_m: 0, rotors_rpm: [0, 0, 0, 0]}), {view: 'ground', site: SITE, wind: {speed_mps: 3}, milliseconds: 1200});
  assert.ok(engine.rotors.every(r => r.level.gain.value === 0) && engine.windGains[0].gain.value > 0);
});

test('another aircraft replaces the voices and lets the old ones go', () => {
  const window = browser(), sound = new DroneSound({window, storage: storage()});
  sound.setModel(QUAD, 'multirotor');
  sound.arm();
  const old = sound.engine.rotors.map(r => r.tone);
  sound.setModel(HEX, 'multirotor');
  assert.equal(sound.engine.rotors.length, 6);
  assert.ok(old.every(tone => tone.stopped && tone.connected.length === 0));
  sound.update(flying(HEX), {view: 'ground', site: SITE, milliseconds: 0});
  assert.ok(sound.engine.rotors[0].tone.frequency.value < 160, 'the hexacopter is lower than the quad');
  assert.ok(sound.engine.rotors[0].level.gain.value > 0);
});

test('events are played at the aircraft, and a new flight forgets the last one', () => {
  const window = browser(), sound = new DroneSound({window, storage: storage()});
  sound.setModel(QUAD, 'multirotor');
  sound.arm();
  const context = window.made[0];
  sound.update(flying(QUAD, {grounded: true, altitude_m: 0, rotors_rpm: [0, 0, 0, 0]}), {view: 'ground', site: SITE, milliseconds: 0});
  const before = context.made.length;
  sound.update(flying(QUAD, {grounded: true, altitude_m: 0}), {view: 'ground', site: SITE, milliseconds: 100});
  const beeps = context.made.slice(before).filter(n => n.kind === 'oscillator');
  assert.equal(beeps.length, 3, 'the speed controllers\' three notes');
  assert.ok(beeps.every(n => n.started && n.stopped));
  sound.update(flying(QUAD), {view: 'ground', site: SITE, milliseconds: 200});
  const mark = context.made.length;
  sound.resetFlight();
  sound.update(flying(QUAD, {grounded: true, altitude_m: 0}), {view: 'ground', site: SITE, milliseconds: 300});
  assert.equal(context.made.length, mark, 'no touchdown from a flight that was never seen in the air');
});

test('a view change moves the ears at once without sweeping the delay line', () => {
  const context = new Context(), engine = new DroneSoundEngine(context), profile = acousticProfile(QUAD), memory = soundMemory(profile);
  engine.setAircraft(profile);
  const settings = soundSettings(null);
  const at = (view, seconds) => engine.update(soundFrame({profile, model: QUAD, site: SITE, state: flying(QUAD, {north_m: 150}), view, memory, seconds}), settings, seconds);
  at('ground', 0);
  const far = engine.delay.delayTime.value;
  at('chase', .033);
  assert.ok(engine.delay.delayTime.targets.length === 0, 'set outright, not chased');
  assert.ok(engine.delay.delayTime.value < far / 10);
  at('fpv', .066);
  assert.equal(engine.delay.delayTime.value, 0);
});

test('settings: kept in the browser, off fades and sleeps, on wakes', () => {
  const kept = storage(), window = browser(), sound = new DroneSound({window, storage: kept});
  sound.setModel(QUAD, 'multirotor');
  sound.arm();
  const context = window.made[0];
  assert.deepEqual(sound.set({master: .4, ambient: 2}), {enabled: true, master: .4, aircraft: 1, ambient: 1});
  assert.deepEqual(readSoundSettings(kept), sound.settings);
  sound.set({enabled: false});
  assert.equal(sound.engine.master.gain.value, 0);assert.equal(context.state, 'suspended');
  assert.equal(sound.arm(), false, 'a click does not turn sound back on by itself');
  sound.set({enabled: true});
  assert.equal(sound.arm(), true);assert.equal(context.state, 'running');
  // A new player in the same browser starts from what was kept.
  assert.equal(new DroneSound({window: browser(), storage: kept}).settings.master, .4);
  assert.deepEqual(readSoundSettings({getItem() {throw new Error('blocked');}}), soundSettings(null));
});

test('a hidden page is silent and idle; closing lets go of every node and the device', () => {
  const window = browser(), sound = new DroneSound({window, storage: storage()});
  sound.setModel(QUAD, 'multirotor');
  sound.arm();
  const context = window.made[0];
  sound.setHidden(true);
  assert.equal(context.state, 'suspended');
  assert.equal(sound.update(flying(QUAD), {view: 'ground', site: SITE, milliseconds: 5000}), false);
  sound.setHidden(false);
  assert.equal(context.state, 'running');
  const sources = context.made.filter(n => n.started);
  assert.ok(sources.length > 15, 'oscillators and noise loops were running');
  sound.close();
  assert.ok(sources.filter(n => !n.stopped).length === 0, 'every source stopped');
  assert.equal(context.closed, true);assert.equal(sound.engine, null);
  // The studio may be opened again: the next click makes a fresh context.
  assert.equal(sound.arm(), true);assert.equal(window.made.length, 2);
  sound.close();sound.close();
});

test('the studio wires it: armed by a click, fed every frame, hidden with the page, closed on leaving', () => {
  const studio = readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_studio.js', import.meta.url), 'utf8');
  assert.match(studio, /import \{DroneSound\} from '\/visualization\/drone_sound\.js';/);
  assert.match(studio, /this\.sound = new DroneSound\(\{window\}\);/);
  assert.match(studio, /for \(const kind of \['pointerdown', 'keydown'\]\) this\.window\.addEventListener\(kind, \(\) => this\.sound\.arm\(\), \{signal, capture: true\}\);/);
  assert.match(studio, /this\.sound\.update\(state, \{view: this\.view, site: this\.scene\?\.site \?\? this\.config\.site, chaseEye: this\.scene\.chaseEye,\s*wind: state\.vdt\?\.wind \?\? state\.wind \?\? this\.windSetting\(\), look: this\.look, milliseconds: time,\s*deckDistanceM: \(\) => this\.scene\?\.deckDistance\?\.\(\),\s*others: pilotSounds\(this\.scene\.peers\), door: doorShare\(/);
  assert.match(studio, /this\.sound\.setHidden\(this\.document\.hidden\);/);
  assert.match(studio, /this\.endFlight\(\);\s*this\.sound\.close\(\);/);
  assert.equal((studio.match(/this\.sound\.setModel\(this\.model, this\.family\)/g) ?? []).length, 2, 'on entering and on choosing an aircraft');
  // And nothing in the player or the engine starts audio by being loaded.
  for (const file of ['drone_sound.js', 'drone_sound_engine.js', 'drone_sound_model.js']) {
    const source = readFileSync(new URL('../../../visualization/web/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^(?!\s*(\/\/|\*)).*new (window\.)?AudioContext/m, file);
    assert.doesNotMatch(source, /setInterval/, file);
  }
});

// ---- The VDT aircraft's voices (2026-11-30 user request: the multirotor, fixed-wing and tilting sounds and
// the joins between them).
test('a large rotor is a throb with overtones followed at its own pace; the nacelle drive sounds only while driven', () => {
  const KP2A = {id: 'kp2a_v04', mass_kg: 2192.76, span_m: 10, clearance_m: 0, rotor_blades: 5, rotor_diameter_m: 2.288, hover_rpm: 958.04, speed_mps: 59,
    tilt: {axis: [0, 0, 1], nodes: ['KP2_front_L', 'KP2_front_R']}, propellers: ['A_L', 'A_R', 'B_L', 'B_R'].map(lift)};
  const context = new Context(), engine = new DroneSoundEngine(context), profile = acousticProfile(KP2A, 'vdt'), memory = soundMemory(profile);
  engine.setAircraft(profile);
  const settings = soundSettings(null), taus = [];
  const pitch = engine.rotors[0].tone.frequency, follow = pitch.setTargetAtTime.bind(pitch);
  pitch.setTargetAtTime = (value, time, tau) => {taus.push(tau); follow(value, time, tau);};
  const at = (seconds, extra = {}) => {
    const frame = soundFrame({profile, model: KP2A, site: SITE, view: 'chase', memory, seconds, state: {north_m: 20, east_m: 0, altitude_m: 30, north_mps: 0, east_mps: 0,
      climb_mps: 0, heading_deg: 0, pitch_deg: 0, roll_deg: 0, grounded: false, flight_regime: 'hover', front_tilt_deg: 90, airspeed_mps: 0,
      rotors_rpm: [958, 958, 958, 958], ...extra}});
    engine.update(frame, settings, seconds);
    return frame;
  };
  at(0);
  assert.ok(taus.at(-1) > .2 && taus.at(-1) <= .3, `two metres of rotor change speed over ${taus.at(-1)} s, not six hundredths`);
  assert.ok(Math.abs(engine.rotors[0].tone.frequency.value / (958 / 60 * 5) - engine.rotors[0].detune) < 1e-9, 'at the speed it reports');
  // Its wave keeps its overtones (a hum at 80 Hz alone is not heard at all from a small loudspeaker).
  const wave = engine.rotors[0].tone.wave, amplitude = k => Math.hypot(wave.real[k], wave.imag[k]);
  assert.equal(wave.real.length, 25);
  assert.ok(amplitude(6) > .12 && amplitude(2) > amplitude(1) * .6);
  assert.equal(engine.actuatorGain.gain.value, 0, 'nacelles held: no drive');
  const clean = engine.tone.frequency.value;
  // The nacelles go over at 8 deg/s with the aircraft moving forward.
  let tilt = 90, time = 0;
  for (time = .04; time < 1.5; time += .04) at(time, {front_tilt_deg: tilt -= .32, airspeed_mps: 30, flight_regime: 'transition_to_cruise'});
  assert.ok(engine.actuatorGain.gain.value > 0);
  const [low, high] = engine.actuator.map(item => item.voice.frequency.value);
  assert.ok(low > 500 && Math.abs(high / low - 1.498) < 1e-9 && engine.actuatorFilter.frequency.value > high);
  assert.ok(engine.tone.frequency.value > clean * 1.4, 'air across the discs lets more overtones through');
  for (const end = time + 1.2; time < end; time += .04) at(time, {front_tilt_deg: tilt, airspeed_mps: 30, flight_regime: 'transition_to_cruise'});
  assert.equal(engine.actuatorGain.gain.value, 0, 'held again');
  // The lifting pair stopped for the cruise are silent; the propellers and the airframe are what is heard.
  at(time + 2, {front_tilt_deg: 0, airspeed_mps: 59, flight_regime: 'cruise', rotors_rpm: [713, 713, 40, 40]});
  for (let t = time + 2.04; t < time + 5; t += .04) at(t, {front_tilt_deg: 0, airspeed_mps: 59, flight_regime: 'cruise', rotors_rpm: [713, 713, 40, 40]});
  assert.ok(engine.rotors[2].level.gain.value === 0 && engine.rotors[3].level.gain.value === 0 && engine.rotors[0].level.gain.value > 0);
  assert.ok(engine.whooshGain.gain.value > engine.rotors[0].level.gain.value);
  // A frame that names no drive (the fade to silence) is played as none.
  const window = browser(), sound = new DroneSound({window, storage: storage()});
  engine.update(sound.silence(), settings, time + 6);
  assert.equal(engine.actuatorGain.gain.value, 0);
  // A small drone is followed as before.
  const quad = new DroneSoundEngine(new Context()), quadProfile = acousticProfile(QUAD), quadTaus = [];
  quad.setAircraft(quadProfile);
  const quadPitch = quad.rotors[0].tone.frequency, quadFollow = quadPitch.setTargetAtTime.bind(quadPitch);
  quadPitch.setTargetAtTime = (value, moment, tau) => {quadTaus.push(tau); quadFollow(value, moment, tau);};
  quad.update(soundFrame({profile: quadProfile, model: QUAD, site: SITE, state: flying(QUAD), memory: soundMemory(quadProfile), seconds: 0}), settings, 0);
  assert.equal(quadTaus.at(-1), .06);
  assert.equal(quad.rotors[0].tone.wave.real.length, 19);
});

test('onboard wind swells in level and color at both ears and follows the aircraft volume and view', () => {
  const KP2A = {id: 'kp2a_v04', mass_kg: 2192.76, span_m: 10, clearance_m: 0, rotor_blades: 5, rotor_diameter_m: 2.288, hover_rpm: 958.04, speed_mps: 59,
    tilt: {axis: [0, 0, 1], nodes: ['KP2_front_L', 'KP2_front_R']}, propellers: ['A_L', 'A_R', 'B_L', 'B_R'].map(lift)};
  const engine = new DroneSoundEngine(new Context()), profile = acousticProfile(KP2A, 'vdt'), memory = soundMemory(profile);
  engine.setAircraft(profile);
  const cruise = {north_m: 20, east_m: 0, altitude_m: 30, north_mps: 59, east_mps: 0, climb_mps: 0, heading_deg: 0, pitch_deg: 0, roll_deg: 0, grounded: false,
    flight_regime: 'cruise', front_tilt_deg: 0, airspeed_mps: 59, rotors_rpm: [713, 713, 40, 40]};
  const play = (view, seconds, settings = soundSettings(null)) => {
    const frame = soundFrame({profile, model: KP2A, site: SITE, view, memory, seconds, state: cruise});
    engine.update(frame, settings, seconds);
    return frame;
  };
  assert.equal(engine.stream.length, 2);
  assert.ok(engine.stream.every(ear => ear.out.gain.value === 0 && ear.airGain.gain.value === 0), 'nothing before a frame asks for it');
  const frame = play('fpv', 0);
  assert.ok(frame.stream.level > 0);
  for (const ear of engine.stream) {
    assert.equal(ear.out.gain.value, frame.stream.level);
    assert.equal(ear.airGain.gain.value, frame.stream.air_level);
    assert.equal(ear.body.frequency.value, frame.stream.hz);
    assert.equal(ear.air.frequency.value, frame.stream.air_hz);
    assert.equal(ear.body.type, 'lowpass');
    assert.ok(ear.color.connected.includes(ear.body.frequency) && ear.color.gain.value > 0);
    assert.ok(ear.depth.gain.value > 0 && ear.depth.gain.value < ear.out.gain.value * .6, 'shaken, never to silence');
    assert.ok(ear.airDepth.gain.value < ear.airGain.gain.value);
  }
  const commonBody = engine.nodes.find(node => engine.stream.every(ear => node.connected.includes(ear.body)));
  assert.ok(commonBody && commonBody.type === 'highpass');
  for (const filter of [commonBody, ...engine.stream.map(ear => ear.air), ...engine.windFilters]) {
    const carrier = engine.sources.find(source => source.connected.includes(filter));
    assert.ok(carrier?.buffer === engine.pink && carrier.playbackRate.inputs > 0, 'wind speed varies across each noise loop');
  }
  assert.notEqual(engine.stream[0].body, engine.stream[1].body);
  // On the aircraft's volume, as it is the aircraft's doing.
  assert.equal(engine.streamOut.gain.value, engine.aircraftOut.gain.value);
  play('fpv', .04, soundSettings({aircraft: .5}));
  assert.equal(engine.streamOut.gain.value, engine.aircraftOut.gain.value);
  assert.ok(engine.streamOut.gain.value > 0 && engine.streamOut.gain.value < 1);
  // The cabin has the low part; the chase camera and a silenced player have none.
  const cabin = play('pilot', .08);
  assert.ok(engine.stream[0].out.gain.value === cabin.stream.level && cabin.stream.level < frame.stream.level * .4 && engine.stream[0].body.frequency.value < frame.stream.hz);
  play('chase', .12);
  assert.ok(engine.stream.every(ear => ear.out.gain.value === 0 && ear.airGain.gain.value === 0 && ear.depth.gain.value === 0));
  play('fpv', .16);
  const window = browser(), sound = new DroneSound({window, storage: storage()});
  engine.update(sound.silence(), soundSettings(null), .2);
  assert.ok(engine.stream.every(ear => ear.out.gain.value === 0 && ear.airGain.gain.value === 0));
});

test('the VoloCity has eighteen voices, each a little off the others, at a propeller note three times its blade passage', () => {
  const VOLOCITY = {id: 'volocity', mass_kg: 900, span_m: 10.9186, speed_mps: 25, rotor_blades: 2, rotor_diameter_m: 2.3, hover_rpm: 871.8,
    propellers: Array.from({length: 18}, (_, index) => lift('AeroDT_Rotor_' + (index + 1)))};
  const KP2A = {id: 'kp2a_v04', mass_kg: 2192.76, span_m: 10, clearance_m: 0, rotor_blades: 5, rotor_diameter_m: 2.288, hover_rpm: 958.04, speed_mps: 59,
    tilt: {axis: [0, 0, 1], nodes: ['KP2_front_L', 'KP2_front_R']}, propellers: ['A_L', 'A_R', 'B_L', 'B_R'].map(lift)};
  const context = new Context(), engine = new DroneSoundEngine(context), profile = acousticProfile(VOLOCITY), memory = soundMemory(profile);
  engine.setAircraft(profile);
  assert.equal(engine.rotors.length, 18, 'a voice for every rotor');
  assert.equal(new Set(engine.rotors.map(rotor => rotor.detune)).size, 18, 'no two at the same pitch');
  assert.ok(engine.rotors.every(rotor => Math.abs(rotor.detune - 1) < .02));
  assert.ok(engine.rotors.every(rotor => rotor.flutter.playbackRate.value < 2), 'the later rotors wander no faster than the first eight');
  // One wave for all eighteen, and it is a propeller's, as that of KP-2A is (2026-12-16 user: the VoloCity sounded
  // like an engine). Heard at three times its blade passage, 87 times a second, nothing of it is under what is heard.
  const wave = engine.rotors[0].tone.wave, size = k => Math.hypot(wave.real[k], wave.imag[k]);
  assert.ok(engine.rotors.every(rotor => rotor.tone.wave === wave));
  assert.ok(Math.abs(size(1) - .7) < 1e-6 && size(1) > size(2) && size(2) > size(4) && size(4) > size(12), [1, 2, 4, 12].map(size).join(' '));
  // KP-2A passes its blades eighty times a second and works them hard: its wave is as it was.
  const other = new DroneSoundEngine(new Context());
  other.setAircraft(acousticProfile(KP2A, 'vdt'));
  const kept = other.rotors[0].tone.wave, kp = k => Math.hypot(kept.real[k], kept.imag[k]);
  assert.ok(Math.abs(kp(1) - .7) < 1e-6 && Math.abs(kp(3) - Math.pow(3, -1.1)) < 1e-6, `${kp(1)} ${kp(3)}`);
  // In the hover every voice is at the blade passage, and the chop in the rush is less than half of four rotors'.
  const state = {north_m: 20, east_m: 0, altitude_m: 20, north_mps: 0, east_mps: 0, climb_mps: 0, heading_deg: 0, pitch_deg: 0, roll_deg: 0, grounded: false,
    flight_regime: 'hover', airspeed_mps: 0, rotors_rpm: VOLOCITY.propellers.map(() => 871.8)};
  let frame;
  for (const seconds of [0, .2, .4, 2, 4]) {
    frame = soundFrame({profile, model: VOLOCITY, site: SITE, view: 'chase', memory, seconds, state});
    engine.update(frame, soundSettings(null), seconds);
  }
  for (const rotor of engine.rotors) assert.ok(Math.abs(rotor.tone.frequency.value / rotor.detune - 3 * 29.06) < .3, String(rotor.tone.frequency.value));
  assert.ok(engine.tone.frequency.value > 600 && engine.tone.frequency.value < 800, `the filter opens as it does for KP-2A (${engine.tone.frequency.value})`);
  assert.ok(engine.rushDepth.gain.value > 0 && engine.rushDepth.gain.value < engine.rushGain.gain.value * .3,
    `${engine.rushDepth.gain.value} of ${engine.rushGain.gain.value}`);
  // The six voices of the hexacopter are as they were.
  const hex = new DroneSoundEngine(new Context());
  hex.setAircraft(acousticProfile(HEX));
  assert.deepEqual(hex.rotors.map(rotor => Math.round((rotor.detune - 1) * 1000)), [-9, 6, 11, -4, 2, -12]);
  assert.deepEqual(hex.rotors.map(rotor => Number(rotor.flutter.playbackRate.value.toFixed(2))), [.8, .93, 1.06, 1.19, 1.32, 1.45]);
});

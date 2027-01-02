// The Web Audio graph that plays what drone_sound_model.js describes: a voice per rotor, the rush
// of the blades and the airframe, wheels, the path through the air to the listener (a delay line,
// so the Doppler shift is the real one), and the field around: wind, leaves, the city, birds,
// insects. Everything is synthesised; no recordings are loaded. It runs on any BaseAudioContext,
// so the same graph can be rendered offline and measured.
//
// The audio clock owns the smoothing: update() only names targets, and may be called at any rate.

import {AmbiencePlayer} from './ambience_player.js';
import {CarrierAudio} from './skid_carrier_audio.js';

const TAU = .05;
const SLOW = .3;
// As many voices as the aircraft has rotors, up to the VoloCity's eighteen (2026-12-16: eight of its eighteen
// were playing, and the chorus of the rest is what such an aircraft sounds like).
const MAX_ROTORS = 18;
const MAX_DELAY_S = 3;
// A view change moves the ears at once. A delay line swept that far that fast would sing, so the
// aircraft is ducked for a moment while the line is reset.
const DELAY_JUMP_S = .06;
const DUCK_S = .035;
const AIRCRAFT_OUTPUT = 1.5;
const AMBIENT_OUTPUT = .3;
// The recorded layers of the place are made at the level they are meant to be heard at. The
// surroundings sit under the ambient output and the default settings (0.3 x 0.7 x 0.8), so the
// recordings are lifted by as much and then follow the viewer's settings like the rest.
const PLACE_OUTPUT = 1 / (AMBIENT_OUTPUT * .7 * .8);
// With the recordings playing, the drawn city is a floor under them and no more.
const DRAWN_CITY_SHARE = .3;
// Under about this a blade passage is felt more than heard, and small loudspeakers do not play it at all.
const SOFT_FLOOR_HZ = 120;
// A large rotor that passes its blades slower than this at the hover has that part taken down; one that passes
// them faster than the second figure (KP-2A, eighty a second) is left as it was.
const SLOW_PASSAGE_HZ = [40, 70];
// Each rotor runs a little off the others, as real ones do; the beating between them is the sound.
const DETUNE = [-.009, .006, .011, -.004, .002, -.012, .008, -.006];
// The ninth rotor on: the same spread again, each a little aside from the rotor it would otherwise double.
const detuneOf = index => DETUNE[index % DETUNE.length] + [0, .0035, -.0027][Math.floor(index / DETUNE.length) % 3];

function random(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 4294967296;
  };
}

function noiseBuffer(context, seconds, seed, pink) {
  const length = Math.floor(seconds * context.sampleRate), buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0), next = random(seed);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < length; i++) {
    const white = next() * 2 - 1;
    if (!pink) {data[i] = white; continue;}
    // Three-pole approximation of -3 dB per octave.
    b0 = .99765 * b0 + white * .0990460;
    b1 = .96300 * b1 + white * .2965164;
    b2 = .57000 * b2 + white * 1.0526913;
    data[i] = (b0 + b1 + b2 + white * .1848) * .22;
  }
  return buffer;
}

// A slow irregular wander between -1 and 1: what a rotor's speed and a gust of wind do. A sine
// here is heard as a siren; this is noise held below a few hertz.
function wanderBuffer(context, seconds, seed) {
  const rate = context.sampleRate, length = Math.floor(seconds * rate), buffer = context.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0), next = random(seed), smooth = 1 - Math.exp(-2 * Math.PI * 5 / rate);
  let a = 0, b = 0, peak = 1e-9;
  // Run once round first so the loop joins where it started.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < length; i++) {
      a += (next() * 2 - 1 - a) * smooth;
      b += (a - b) * smooth;
      if (pass) {data[i] = b; peak = Math.max(peak, Math.abs(b));}
    }
  }
  for (let i = 0; i < length; i++) data[i] /= peak;
  return buffer;
}

// The shape of one blade passage as harmonics. Two blades buzz; five hum; a propeller in front of
// a fuselage is the harshest. `brightness` above one keeps more of the upper harmonics.
// A large rotor passes its blades under a hundred times a second: left as a hum it is one note that
// small loudspeakers cannot play at all. Its blades are heard as a throb, a note with its overtones,
// and the filter after it decides how many of them come through (more when the disc is loaded unevenly).
// `soft` (0 to 1) is for the lightly loaded blades of a many-rotor aircraft: the upper overtones fall away a
// little sooner. `hoverHz` is the blade passage at the hover: two-bladed rotors of two metres pass thirty times a
// second, and the part of that under a hundred hertz, which would otherwise be most of the level and none of the
// sound, is taken down. What is left is a hum in the band the working rotors of KP-2A are heard in.
function rotorWave(context, blades, brightness, family, seed, large = false, soft = 0, hoverHz = 0) {
  const count = large ? 24 : 18, real = new Float32Array(count + 1), imag = new Float32Array(count + 1), next = random(seed);
  const slope = large ? 1.1 + .15 * soft : (blades >= 4 ? 1.75 : family === 'conventional' ? .85 : 1.05) / brightness;
  const slow = large && hoverHz > 0 ? Math.max(0, Math.min(1, (SLOW_PASSAGE_HZ[1] - hoverHz) / (SLOW_PASSAGE_HZ[1] - SLOW_PASSAGE_HZ[0]))) : 0;
  for (let k = 1; k <= count; k++) {
    let amplitude = Math.pow(k, -slope);
    if (k === 2) amplitude *= blades >= 4 ? 1 : 1.3;
    // Most of a large rotor's first harmonic is below what is heard; it is the overtones that carry it.
    if (k === 1 && large) amplitude *= .7;
    if (slow > 0) {
      const hz = k * hoverHz;
      amplitude *= 1 - slow + slow * hz * hz / (hz * hz + SOFT_FLOOR_HZ * SOFT_FLOOR_HZ);
    }
    if (k === 3 && family === 'conventional') amplitude *= 1.25;
    const phase = next() * 2 * Math.PI;
    real[k] = amplitude * Math.cos(phase);
    imag[k] = amplitude * Math.sin(phase);
  }
  return context.createPeriodicWave(real, imag);
}

// The wave of one rotor of a profile (acousticProfile) as it is heard. The operations map gives it to its neighbours too.
export function propellerWave(context, profile, blades = profile.blades) {
  // The wave is that of the passage that is heard: a rotor heard at a multiple of its blade passage (the
  // profile's `note`) has the shape of a propeller with as many passages in a turn.
  const heard = blades * (profile.note ?? 1);
  return rotorWave(context, heard, profile.brightness, profile.family, 17 + blades, profile.large, profile.softness ?? 0,
    (profile.hover?.revs_per_s ?? 0) * heard);
}

// Nineteen seconds of noise serve every aircraft heard in one context.
const noises = new WeakMap();
function noisesOf(context, seed) {
  let held = noises.get(context);
  if (held?.seed !== seed) {
    held = {seed, white: noiseBuffer(context, 4, seed + 1, false), pink: noiseBuffer(context, 6, seed + 2, true), wander: wanderBuffer(context, 9, seed + 3)};
    noises.set(context, held);
  }
  return held;
}

export class DroneSoundEngine {
  // `createPlace` makes what plays the recorded beds and birds (ambience_player.js); pass null for
  // an engine that is rendered offline and measured, which is then drawn entirely as before.
  // `destination` is where the limited output goes: the device, or a room of its own (the flight lab's hall).
  // `surroundings` false leaves out the field around (the operations map has its own); `alone` is an aircraft heard beside
  // another: its rotors, wheels and nacelles only, into the bus of the engine it joins, which has the limiter.
  constructor(context, {seed = 20261121, createPlace = (audio, destination) => new AmbiencePlayer(audio, destination),
    destination = context.destination, surroundings = true, alone = false} = {}) {
    this.context = context;
    this.createPlace = createPlace;
    this.place = null;
    this.random = random(seed);
    this.nodes = [];
    this.sources = [];
    this.rotors = [];
    this.lastDelay = null;
    this.lastUpdate = null;
    const c = context;
    Object.assign(this, (({white, pink, wander}) => ({white, pink, wander}))(noisesOf(c, seed)));
    this.master = this.gain(0);
    this.aircraftOut = this.gain(AIRCRAFT_OUTPUT, this.master);
    if (alone) {
      this.master.connect(destination);
      this.flowSwell = this.drift(.095, 1.9);
      this.buildPath();
      this.buildAirframe();
      return;
    }
    this.limiter = this.make(c.createDynamicsCompressor());
    this.limiter.threshold.value = -9; this.limiter.knee.value = 9; this.limiter.ratio.value = 10;
    this.limiter.attack.value = .004; this.limiter.release.value = .18;
    // Past the limiter nothing may square off: a soft curve takes what is left.
    this.ceiling = this.make(c.createWaveShaper());
    // Unchanged where it is quiet (slope one at zero), and never past three quarters of full scale.
    this.ceiling.curve = Float32Array.from({length: 1025}, (_, i) => .98 * Math.tanh((i / 512 - 1) / .98));
    this.master.connect(this.limiter); this.limiter.connect(this.ceiling); this.ceiling.connect(destination);
    if (surroundings) this.ambientOut = this.gain(AMBIENT_OUTPUT, this.master);
    this.flowSwell = this.drift(.095, 1.9);
    this.buildPath();
    this.buildAirframe();
    if (surroundings) this.buildAmbient();
    this.buildStream();
  }

  make(node) {this.nodes.push(node); return node;}
  gain(value, destination) {
    const node = this.make(this.context.createGain());
    node.gain.value = value;
    if (destination) node.connect(destination);
    return node;
  }
  filter(type, frequency, q, destination) {
    const node = this.make(this.context.createBiquadFilter());
    node.type = type; node.frequency.value = frequency; node.Q.value = q;
    if (destination) node.connect(destination);
    return node;
  }
  oscillator(type, frequency, destination) {
    const node = this.make(this.context.createOscillator());
    if (typeof type === 'string') node.type = type; else node.setPeriodicWave(type);
    node.frequency.value = frequency;
    if (destination) node.connect(destination);
    node.start();
    this.sources.push(node);
    return node;
  }
  // The wander played slowly or quickly, from somewhere of its own.
  drift(rate, offset, destination) {
    const node = this.noise(this.wander, offset, destination);
    node.playbackRate.value = rate;
    return node;
  }
  noise(buffer, offset, destination) {
    const node = this.make(this.context.createBufferSource());
    node.buffer = buffer; node.loop = true;
    if (destination) node.connect(destination);
    node.start(0, offset % buffer.duration);
    this.sources.push(node);
    return node;
  }

  // Slightly vary how quickly the texture passes the listener so a long steady flight
  // does not repeat the same six seconds of wind at the same pace.
  windNoise(offset, destination, gust, rate) {
    const source = this.noise(this.pink, offset, destination);
    source.playbackRate.value = rate;
    gust.connect(this.gain(.08, source.playbackRate));
  }

  // Source -> the time the sound takes -> what the air leaves of it -> spreading -> side.
  buildPath() {
    const c = this.context;
    this.panner = this.make(c.createStereoPanner());
    this.panner.connect(this.aircraftOut);
    this.spread = this.gain(0, this.panner);
    this.air = this.filter('lowpass', 12000, .5, this.spread);
    this.delay = this.make(c.createDelay(MAX_DELAY_S));
    this.delay.delayTime.value = 0;
    this.delay.connect(this.air);
    this.source = this.gain(1, this.delay);
    // The rotors' tones pass one filter that opens as they work harder.
    this.tone = this.filter('lowpass', 2400, .6, this.source);
  }

  buildAirframe() {
    // Blade rush: broadband, and beating at the blade-passing rate like the real thing.
    this.rushGain = this.gain(0, this.source);
    this.rushFilter = this.filter('bandpass', 3500, .7, this.rushGain);
    const air = this.noise(this.white, .3, this.rushFilter);
    this.rushBeat = this.oscillator('sine', 120);
    this.rushDepth = this.gain(0);
    this.rushBeat.connect(this.rushDepth); this.rushDepth.connect(this.rushGain.gain);
    // The electric drive has a pole-passage tone and a thin, wider band above
    // it. Reuse the blade noise for the latter; no oscillator per harmonic.
    this.motorGain = this.gain(0, this.source);
    this.motorFilter = this.filter('bandpass', 700, 1.4, this.motorGain);
    const winding = this.context.createPeriodicWave(new Float32Array(7), new Float32Array([0, 1, .22, .07, .025, .08, .045]));
    this.motor = this.oscillator(winding, 700, this.motorFilter);
    this.windingGain = this.gain(0, this.source);
    this.winding = this.filter('bandpass', 1600, 5, this.windingGain);
    air.connect(this.winding);
    // The airframe through the air, and wheels on the ground.
    this.whooshGain = this.gain(0, this.source);
    this.whooshFilter = this.filter('bandpass', 700, .45, this.whooshGain);
    this.windNoise(1.7, this.whooshFilter, this.flowSwell, .89);
    this.rollGain = this.gain(0, this.source);
    this.rollFilter = this.filter('lowpass', 150, .8, this.rollGain);
    this.tyre = this.noise(this.pink, 3.1, this.rollFilter);
    this.treadGain = this.gain(0, this.source);
    this.tread = this.filter('bandpass', 720, .83, this.treadGain);
    this.tyre.connect(this.tread);
    this.rattle = this.oscillator('sine', 11);
    this.rattleDepth = this.gain(0);
    this.rattle.connect(this.rattleDepth); this.rattleDepth.connect(this.rollGain.gain);
    // The gear that drives the nacelles over: two notes a fifth apart, as a reduction gear's stages are.
    this.actuatorGain = this.gain(0, this.source);
    this.actuatorFilter = this.filter('bandpass', 1200, 1.1, this.actuatorGain);
    this.actuator = [1, 1.498].map(ratio => ({ratio, voice: this.oscillator('sawtooth', 500 * ratio, this.actuatorFilter)}));
    this.bearingGain = this.gain(0, this.actuatorFilter);
    air.connect(this.bearingGain);
    // A slow drift shared by every rotor, on top of each one's own flutter.
    this.wow = this.drift(.12, 4.2);
    this.wow.connect(this.gain(3, this.motor.detune));
    for (const {voice} of this.actuator) this.flowSwell.connect(this.gain(7, voice.detune));
  }

  // Both ears hear the same low pressure swell. Faster, local eddies give the softer upper band width.
  buildStream() {
    const c = this.context, merger = this.make(c.createChannelMerger(2));
    this.streamOut = this.gain(AIRCRAFT_OUTPUT, this.master);
    merger.connect(this.streamOut);
    const core = this.filter('highpass', 65, .7);
    this.windNoise(2.6, core, this.flowSwell, 1.04);
    this.stream = [0, 1].map(channel => {
      const out = this.gain(0), airGain = this.gain(0);
      out.connect(merger, 0, channel); airGain.connect(merger, 0, channel);
      const body = this.filter('lowpass', 400, .65, out), air = this.filter('bandpass', 1100, .75, airGain);
      core.connect(body);
      this.windNoise(1.1 + channel * 1.7, air, this.flowSwell, .93 + channel * .11);
      const gust = this.gain(1);
      this.flowSwell.connect(gust);
      this.drift(.23 + channel * .07, 3.3 + channel * 2.1, this.gain(.25, gust));
      const depth = this.gain(0, out.gain), airDepth = this.gain(0, airGain.gain), color = this.gain(0, body.frequency);
      gust.connect(depth); gust.connect(airDepth); gust.connect(color);
      return {out, body, airGain, air, depth, airDepth, color};
    });
  }

  buildAmbient() {
    const c = this.context;
    const merger = this.make(c.createChannelMerger(2));
    merger.connect(this.ambientOut);
    this.windGains = [0, 1].map(channel => {
      const out = this.gain(0);
      out.connect(merger, 0, channel);
      return out;
    });
    this.gusts = [.035, .06].map((rate, index) => this.drift(rate, 2.3 + 3.9 * index));
    this.windFilters = this.windGains.map((out, channel) => {
      const filter = this.filter('lowpass', 400, .4, out);
      this.windNoise(1.1 + channel * 2.7, filter, this.gusts[channel], .91 + channel * .12);
      return filter;
    });
    this.windColor = this.gain(0);
    this.gusts[0].connect(this.windColor);
    for (const filter of this.windFilters) this.windColor.connect(filter.frequency);
    // Each ear takes most of one gust and a little of the other, so the wind moves across the head.
    this.gustDepths = this.windGains.map((out, channel) => this.gusts.map((gust, index) => {
      const depth = this.gain(0);
      gust.connect(depth);
      depth.connect(out.gain);
      return {depth, share: index === channel ? 1 : .4};
    })).flat();
    this.center = this.gain(1, this.ambientOut);
    this.leavesGain = this.gain(0, this.center);
    const leaves = this.filter('bandpass', 1550, .8, this.leavesGain);
    this.windNoise(2.2, leaves, this.gusts[1], 1.14);
    this.gusts[1].connect(this.gain(380, leaves.frequency));
    this.leavesDepth = this.gain(0);
    this.gusts[1].connect(this.leavesDepth); this.leavesDepth.connect(this.leavesGain.gain);
    this.cityGain = this.gain(0, this.center);
    this.noise(this.pink, 4.4, this.filter('lowpass', 170, .5, this.cityGain));
    const road = this.gain(.35, this.cityGain);
    this.noise(this.pink, .9, this.filter('bandpass', 430, .5, road));
    this.cityDrift = this.drift(.02, 6.1);
    this.cityDepth = this.gain(0);
    this.cityDrift.connect(this.cityDepth); this.cityDepth.connect(this.cityGain.gain);
    // Insects: two close tones, pulsed fast, in bursts.
    this.insectGain = this.gain(0, this.center);
    const burst = this.gain(.5, this.insectGain), pulse = this.gain(.5, burst);
    const slow = this.oscillator('sine', 1.7), fast = this.oscillator('sine', 27);
    const slowDepth = this.gain(.5), fastDepth = this.gain(.5);
    slow.connect(slowDepth); slowDepth.connect(burst.gain);
    fast.connect(fastDepth); fastDepth.connect(pulse.gain);
    for (const pitch of [4350, 4720]) this.oscillator('sine', pitch, this.gain(.5, pulse));
    this.birdBus = this.gain(1, this.ambientOut);
  }

  // The voices of one airframe: a tone per rotor, each with its own flutter.
  setAircraft(profile) {
    for (const rotor of this.rotors) {
      for (const node of rotor.nodes) {
        try {node.stop?.();} catch {/* never started */}
        node.disconnect();
      }
    }
    this.profile = profile;
    this.driveRatio = null;
    // The rush of large blades is a wide band of moving air; of small ones a narrower hiss.
    this.rushFilter.Q.value = profile.large ? .5 : .7;
    const waves = new Map();
    this.rotors = profile.rotors.slice(0, MAX_ROTORS).map((rotor, index) => {
      const key = rotor.blades;
      if (!waves.has(key)) waves.set(key, propellerWave(this.context, profile, rotor.blades));
      const c = this.context;
      const level = c.createGain(); level.gain.value = 0; level.connect(this.tone);
      const tone = c.createOscillator(); tone.setPeriodicWave(waves.get(key)); tone.frequency.value = 100; tone.connect(level); tone.start();
      const flutter = c.createBufferSource(); flutter.buffer = this.wander; flutter.loop = true;
      // The ninth rotor on wanders at the pace of the first eight, not ever faster.
      flutter.playbackRate.value = .8 + .13 * (index % DETUNE.length) + .05 * Math.floor(index / DETUNE.length);
      flutter.start(0, (1.37 * index) % this.wander.duration);
      const depth = c.createGain(); depth.gain.value = 0;
      flutter.connect(depth); depth.connect(tone.frequency);
      const drift = c.createGain(); drift.gain.value = 0;
      this.wow.connect(drift); drift.connect(tone.frequency);
      return {tone, level, flutter, depth, drift, detune: 1 + detuneOf(index), nodes: [tone, flutter, level, depth, drift]};
    });
  }

  // `frame` from soundFrame(), `settings` from soundSettings(). `when` is on the audio clock.
  update(frame, settings, when = this.context.currentTime) {
    const set = (param, value, tau = TAU) => param.setTargetAtTime(value, when, tau);
    const elapsed = this.lastUpdate === null ? 0 : Math.max(0, when - this.lastUpdate);
    this.lastUpdate = when;
    set(this.master.gain, settings.enabled ? settings.master : 0, .08);
    set(this.aircraftOut.gain, AIRCRAFT_OUTPUT * settings.aircraft, .08);
    if (this.ambientOut) set(this.ambientOut.gain, AMBIENT_OUTPUT * settings.ambient, .08);
    if (this.streamOut) set(this.streamOut.gain, AIRCRAFT_OUTPUT * settings.aircraft, .08);
    if (frame.carrier && settings.enabled && settings.aircraft > 0 && settings.master > 0) {
      this.carrierAudio ??= new CarrierAudio(this.context, this.aircraftOut);
      this.carrierAudio.update([frame.carrier], when);
    } else this.carrierAudio?.update([], when);

    let tones = 0, pitch = 0, motorHz = 0, motor = 0, rushHz = 0, rush = 0, ratio = 0, harsh = 0;
    // The heard rotor follows the reported one as fast as a rotor of its size can change its speed.
    const lag = this.profile?.response_s ?? .06, large = Boolean(this.profile?.large);
    this.rotors.forEach((rotor, index) => {
      const voice = frame.rotors[index] ?? {level: 0, blade_pass_hz: 0};
      const hz = voice.blade_pass_hz * rotor.detune;
      if (hz > 1) {
        set(rotor.tone.frequency, hz, lag);
        set(rotor.depth.gain, hz * .006, SLOW);
        set(rotor.drift.gain, hz * .003, SLOW);
      }
      set(rotor.level.gain, voice.level, Math.max(.07, lag));
      tones += voice.level; pitch += voice.level * voice.blade_pass_hz; ratio += voice.level * (voice.ratio ?? 0);
      harsh += voice.level * (voice.harsh ?? 0);
      motorHz += (voice.motor_level ?? 0) * (voice.motor_hz ?? 0); motor += voice.motor_level ?? 0;
      rushHz += (voice.rush_level ?? 0) * (voice.rush_hz ?? 0); rush += (voice.rush_level ?? 0) ** 2;
    });
    if (tones > 1e-6) {
      const mean = pitch / tones, work = ratio / tones;
      // More overtones come through as the rotors work harder, and as the air crosses their discs.
      set(this.tone.frequency, Math.max(400, Math.min(9000, mean * (4 + 5 * work + 8 * harsh / tones) * (frame.brightness ?? 1))), Math.max(.12, lag));
      set(this.rushBeat.frequency, mean, Math.max(.08, lag));
    }
    const work = tones > 1e-6 ? ratio / tones : 0;
    const previous = this.driveRatio;
    this.driveRatio = work;
    const loading = previous != null && elapsed > 0 && elapsed < .5
      ? Math.min(1, Math.max(0, (work - previous) / elapsed)) : 0;
    const drive = motor / Math.sqrt(Math.max(1, this.rotors.length));
    if (motor > 1e-6) {
      const hz = motorHz / motor;
      set(this.motor.frequency, hz, .08);
      set(this.motorFilter.frequency, hz * 1.12, .08);
      set(this.winding.frequency, Math.min(5200, hz * (large ? 4.9 : 2.6)), .11);
    }
    // A brief brighter sweep as the drive loads up. Deceleration leaves the blades.
    set(this.motorGain.gain, drive * (.8 + .28 * loading), Math.max(.08, lag));
    set(this.windingGain.gain, drive * (.65 + 1.55 * loading), .095);
    const rushLevel = Math.sqrt(rush);
    if (rushLevel > 1e-6) set(this.rushFilter.frequency, rushHz / frame.rotors.reduce((sum, v) => sum + (v.rush_level ?? 0), 0), .12);
    set(this.rushGain.gain, rushLevel, Math.max(.08, lag));
    // Each blade of a large rotor is heard going by in the rush; of many rotors, less (they do not pass together).
    set(this.rushDepth.gain, rushLevel * (large ? .55 : .4) * (this.profile?.beat ?? 1), Math.max(.08, lag));

    const tilt = frame.tilt ?? {level: 0, hz: 0};
    if (tilt.hz > 1) {
      for (const {ratio: step, voice} of this.actuator) set(voice.frequency, tilt.hz * step, .1);
      set(this.actuatorFilter.frequency, tilt.hz * 2.4, .1);
    }
    set(this.actuatorGain.gain, tilt.level * .43, .09);
    set(this.bearingGain.gain, (tilt.texture ?? .35) * (.6 + .27 * (tilt.pace ?? 0)), .1);

    set(this.whooshGain.gain, frame.airframe.whoosh_level, .15);
    set(this.whooshFilter.frequency, frame.airframe.whoosh_hz, .2);
    set(this.rollGain.gain, frame.airframe.roll_level, .1);
    set(this.rollFilter.frequency, frame.airframe.roll_hz, .15);
    // Tread movement follows ground speed; the wheel hub and the contact patch
    // are distinct. On a wet deck the high spray opens up above the tyre noise.
    const rolling = frame.airframe.roll_level;
    if (rolling > 0) {
      const pace = Math.min(1, Math.max(0, frame.rollingMps ?? 0) / 7);
      const fall = frame.ambience?.fall;
      set(this.tyre.playbackRate, .57 + .81 * pace, .16);
      set(this.rattle.frequency, 2 + (large ? 12 : 20) * pace, .12);
      set(this.tread.frequency, 440 + 710 * pace + 1200 * (fall?.rain ?? 0), .25);
      set(this.treadGain.gain, rolling * (.18 + .26 * pace + .55 * (fall?.rain ?? 0)) * (1 - .42 * (fall?.snow ?? 0)), .16);
    } else if (this.wasRolling) set(this.treadGain.gain, 0, .09);
    this.wasRolling = rolling > 0;
    set(this.rattleDepth.gain, rolling * .21, .1);

    const stream = frame.stream ?? {level: 0, hz: 230, air_level: 0, air_hz: 820, buffet: 0};
    for (const ear of this.stream ?? []) {
      set(ear.out.gain, stream.level, .25);
      set(ear.body.frequency, stream.hz, .3);
      set(ear.airGain.gain, stream.air_level, .25);
      set(ear.air.frequency, stream.air_hz, .3);
      set(ear.depth.gain, stream.level * stream.buffet, .25);
      set(ear.airDepth.gain, stream.air_level * stream.buffet * 1.25, .25);
      set(ear.color.gain, stream.hz * stream.buffet * .7, .3);
    }

    this.follow(frame.path, when);
    if (this.ambientOut) this.surround(frame.ambience, when, elapsed, settings.enabled && settings.master > 0 && settings.ambient > 0, frame.connector);
    for (const event of frame.events ?? []) this.play(event, when);
  }

  follow(path, when) {
    const delay = Math.min(MAX_DELAY_S - .05, path.delay_s);
    const jump = this.lastDelay !== null && Math.abs(delay - this.lastDelay) > DELAY_JUMP_S;
    if (jump) {
      // Ears moved: fade, reset the line, fade back.
      this.spread.gain.cancelScheduledValues(when);
      this.spread.gain.setTargetAtTime(0, when, DUCK_S / 3);
      this.delay.delayTime.cancelScheduledValues(when);
      this.delay.delayTime.setValueAtTime(delay, when + DUCK_S);
      this.spread.gain.setTargetAtTime(path.gain, when + DUCK_S, DUCK_S / 2);
    } else {
      if (this.lastDelay === null) this.delay.delayTime.setValueAtTime(delay, when);
      else this.delay.delayTime.setTargetAtTime(delay, when, .06);
      this.spread.gain.setTargetAtTime(path.gain, when, .06);
    }
    this.lastDelay = delay;
    this.air.frequency.setTargetAtTime(path.lowpass_hz, when, .1);
    this.panner.pan.setTargetAtTime(path.pan, when, .1);
  }

  surround(ambience, when, elapsed, audible, connector) {
    const set = (param, value, tau = SLOW) => param.setTargetAtTime(value, when, tau);
    for (const out of this.windGains) set(out.gain, ambience.wind_level);
    for (const filter of this.windFilters) set(filter.frequency, ambience.wind_hz);
    set(this.windColor.gain, ambience.wind_hz * ambience.gust_depth * .45);
    for (const {depth, share} of this.gustDepths) set(depth.gain, ambience.wind_level * ambience.gust_depth * .5 * share);
    set(this.leavesGain.gain, ambience.leaves_level * .38);
    set(this.leavesDepth.gain, ambience.leaves_level * .32);
    // The recordings of the place: read the first time they are wanted, on a bus of their own.
    const recorded = Boolean(this.createPlace && ambience.beds);
    if (recorded && !this.place) {
      this.placeBus = this.gain(PLACE_OUTPUT, this.ambientOut);
      this.place = this.createPlace(this.context, this.placeBus);
    }
    this.place?.update(recorded ? {beds: ambience.beds, birdsPerMinute: ambience.birds_per_minute, birdsScared: Boolean(ambience.birds_scared),
      nearShare: .2, connector: audible ? connector : null, fall: audible ? ambience.fall : null} : null, when);
    const drawn = this.place ? DRAWN_CITY_SHARE : 1;
    set(this.cityGain.gain, ambience.city_level * .5 * drawn);
    set(this.cityDepth.gain, ambience.city_level * .12 * drawn);
    // Insects and birds are the recordings' when there are recordings; drawn otherwise, as before.
    set(this.insectGain.gain, this.place ? 0 : ambience.insects_level * .11);
    // Birds call now and then; how often is the only thing asked of them.
    if (!this.place && elapsed > 0 && this.random() < ambience.birds_per_minute * Math.min(elapsed, .5) / 60) this.bird(when + .02);
  }

  // A small bird: a few quick notes that slide in pitch, somewhere to one side.
  bird(when) {
    const c = this.context, next = this.random;
    const pan = c.createStereoPanner(); pan.pan.value = next() * 1.6 - .8; pan.connect(this.birdBus);
    const far = c.createBiquadFilter(); far.type = 'lowpass'; far.frequency.value = 5200 + 3000 * next(); far.connect(pan);
    const loud = .05 + .1 * next(), notes = 2 + Math.floor(next() * 4), base = 2600 + 2400 * next(), rising = next() > .4;
    let at = when;
    for (let note = 0; note < notes; note++) {
      const length = .05 + .07 * next(), from = base * (1 + .25 * (next() - .5)), to = from * (rising ? 1.35 : .72);
      const voice = c.createOscillator(), envelope = c.createGain();
      voice.type = 'sine';
      voice.frequency.setValueAtTime(from, at);
      voice.frequency.exponentialRampToValueAtTime(to, at + length);
      envelope.gain.setValueAtTime(0, at);
      envelope.gain.linearRampToValueAtTime(loud, at + length * .25);
      envelope.gain.linearRampToValueAtTime(0, at + length);
      voice.connect(envelope); envelope.connect(far);
      voice.start(at); voice.stop(at + length + .02);
      at += length + .05 + .09 * next();
    }
    const done = at + .2;
    // The filter and panner go when the last note has.
    const end = c.createConstantSource?.();
    if (end) {end.onended = () => {far.disconnect(); pan.disconnect();}; end.start(when); end.stop(done);}
  }

  // A cabin door, from the recordings of the place: at the aircraft, or beside the seat.
  door(opening, {gainDb = 0, pan = 0} = {}) {return Boolean(this.place?.play?.(opening ? 'FOL_door_open' : 'FOL_door_close', {gainDb, pan}));}
  prepareDoor() {this.place?.prepare?.('FOL_door_open', 'FOL_door_close');}

  // One-off sounds at the aircraft, so they arrive late and quiet from far away like the rest.
  play(event, when) {
    const c = this.context, loudness = this.profile?.loudness ?? 1;
    const burst = (buffer, type, frequency, q, level, length, at = when) => {
      const source = c.createBufferSource(), filter = c.createBiquadFilter(), envelope = c.createGain();
      source.buffer = buffer; filter.type = type; filter.frequency.value = frequency; filter.Q.value = q;
      envelope.gain.setValueAtTime(level, at);
      envelope.gain.exponentialRampToValueAtTime(Math.max(1e-4, level * .001), at + length);
      source.connect(filter); filter.connect(envelope); envelope.connect(this.source);
      source.start(at, this.random() * 2); source.stop(at + length + .02);
    };
    const thump = (level, at = when) => {
      const voice = c.createOscillator(), envelope = c.createGain();
      voice.frequency.setValueAtTime(82, at);
      voice.frequency.exponentialRampToValueAtTime(38, at + .16);
      envelope.gain.setValueAtTime(level, at);
      envelope.gain.exponentialRampToValueAtTime(Math.max(1e-4, level * .001), at + .22);
      voice.connect(envelope); envelope.connect(this.source);
      voice.start(at); voice.stop(at + .25);
    };
    if (event.type === 'spool_up') {
      // The speed controllers announce themselves through the motors: three rising notes.
      [1650, 2080, 2620].forEach((pitch, index) => {
        const at = when + index * .12, voice = c.createOscillator(), envelope = c.createGain();
        voice.type = 'triangle'; voice.frequency.value = pitch;
        envelope.gain.setValueAtTime(0, at);
        envelope.gain.linearRampToValueAtTime(.2 * loudness, at + .008);
        envelope.gain.setValueAtTime(.2 * loudness, at + .06);
        envelope.gain.linearRampToValueAtTime(0, at + .075);
        voice.connect(envelope); envelope.connect(this.source);
        voice.start(at); voice.stop(at + .09);
      });
    } else if (event.type === 'tilt_lock') {
      // A short double contact at the mechanical stop. More hinges settle over
      // a longer interval; the drive winding down by itself makes no knock.
      const pitch = (this.profile?.actuator_hz ?? 600) * (event.reverse ? .7 : .88);
      burst(this.pink, 'bandpass', pitch, 1.4, .29 * loudness, .12);
      burst(this.white, 'bandpass', pitch * 2.1, 1.6, .12 * loudness, .07, when + .025 + .006 * (this.profile?.drives ?? 2));
    } else if (event.type === 'touchdown') {
      const strength = (event.strength ?? .5) * loudness;
      thump(.9 * strength);
      burst(this.pink, 'lowpass', 900, .5, .5 * strength, .14);
      // The oleo taking the weight: a short knock of metal a moment after the tyres (gear_pose.js struts).
      if (event.wheels) burst(this.pink, 'bandpass', 520, 2.2, .3 * strength, .09, when + .05);
    } else if (event.type === 'wheel') {
      // Another wheel coming onto the ground: its tyre and its strut, softer than the first.
      const strength = (event.strength ?? .3) * loudness;
      for (let i = 0; i < Math.min(3, event.wheels ?? 1); i++) {
        thump(.55 * strength, when + i * .035);
        burst(this.pink, 'bandpass', 480, 2, .25 * strength, .08, when + .03 + i * .035);
      }
    } else if (event.type === 'chirp') {
      // A tyre put down moving: rubber spun up against the deck, a short squeal falling away.
      const strength = (event.strength ?? .4) * loudness;
      burst(this.white, 'bandpass', 2300, 6, .35 * strength, .16);
      burst(this.white, 'bandpass', 1700, 5, .2 * strength, .12, when + .03);
    } else if (event.type === 'topout') {
      // The struts running out to their stops as the weight comes off them at lift-off: a dull clunk.
      const strength = (event.strength ?? .35) * loudness;
      const voice = c.createOscillator(), envelope = c.createGain();
      voice.frequency.setValueAtTime(150, when);
      voice.frequency.exponentialRampToValueAtTime(95, when + .08);
      envelope.gain.setValueAtTime(.5 * strength, when);
      envelope.gain.exponentialRampToValueAtTime(Math.max(1e-4, .5 * strength * .001), when + .12);
      voice.connect(envelope); envelope.connect(this.source);
      voice.start(when); voice.stop(when + .14);
      burst(this.pink, 'bandpass', 700, 2.5, .2 * strength, .06);
    } else if (event.type === 'collision') {
      const strength = (event.strength ?? 1) * loudness;
      thump(1.2 * strength);
      burst(this.white, 'bandpass', 1300, .6, 1.1 * strength, .38);
      // Blades striking: a few sharp clicks as they stop.
      for (let i = 0; i < 6; i++) burst(this.white, 'highpass', 2600, .5, .7 * strength, .018, when + .02 + i * (.03 + .012 * i));
    }
  }

  close() {
    this.carrierAudio?.close();
    this.carrierAudio = null;
    try {this.place?.close();} catch {/* already gone */}
    this.place = null;
    for (const source of this.sources) {
      try {source.stop();} catch {/* already stopped */}
    }
    for (const rotor of this.rotors) {
      for (const node of rotor.nodes) {
        try {node.stop?.();} catch {/* already stopped */}
        node.disconnect();
      }
    }
    for (const node of this.nodes) node.disconnect();
    this.rotors = [];
    this.nodes = [];
    this.sources = [];
  }
}

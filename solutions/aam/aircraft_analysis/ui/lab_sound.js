// 비행 시험실: what the tunnel and the test flights sound like (2026-12-20 user request: 풍동쪽, 비행시험쪽,
// 기계음 및 바람 소리 자연스럽게). The room was silent while its fans turned, the air streamed and the rotors spun.
//
// One rule: what the 3D view shows moving is what is heard, at the speed it is shown moving. The tunnel's two
// fans turn when the view turns them (tunnel.js records each frame's air, rotors and tilt as `heard`); the rotors
// of the model turn when they are drawn turning, at the speed the test reports (a flight's own rotor speeds, the
// stand's and the blower's share of the top speed); the nacelles are heard when they move.
//
// The rotors are the drone studio's and the VDT room's own voice (/visualization/drone_sound_engine.js), so KP-2A
// here is the KP-2A heard there: five blades for a crewed design, two for a drone, as the Library stage has them.
// The room is drawn here: the fans' hum and the drive's whine that rise as the tunnel runs up, the roar in the duct,
// the rush of the air past the model, and the hall they are all heard in. Everything is synthesised.
//
// Nothing is made on loading. The audio device is opened by the first press in the lab, levels and the on and off
// are the page's one set (shell/sound/sound_settings.js): the rotors are 기체, the tunnel and its air 환경.
import {droneLevels, soundSettingsOf, SOUND_DEFAULTS} from '../../../../platform/web/shell/sound/sound_settings.js';
import {chamber,rotorTopRpm} from './section_geometry.js';
export {rotorTopRpm};

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const ease = value => {const x = clamp(value, 0, 1); return x * x * (3 - 2 * x);};
const finite = Number.isFinite;

// The room (test_section.js): a fan at each end, twelve blades, its disc 1.276 envelopes across.
export const FAN_X = chamber.screen + .159;
export const FAN_BLADES = 12;
const FAN_DIAMETER = 1.276;
// A tunnel fan's blade tips run at a little over the air speed in the test section.
const FAN_TIP_SHARE = 1.2;
// The fans' hum is heard at the whole multiple of their blade passage nearest this, at the speed the design is
// tested at by default (its cruise): low, like the hum of a hall, and the same note for every design.
export const FAN_NOTE_HZ = 90;
// The drive motor's whine: the motor turns this many times faster than the note it drives (a reduction gear's
// worth), and is heard far under the fans.
const DRIVE_RATIO = 4.75;
// The supply fan is a little ahead of the extraction fan: the two hums beat slowly, as two real fans do.
const FAN_DETUNE = [1, 1.0042];
// A tunnel is a heavy thing to run up: its hum takes about this long to reach a new speed, longer to run down.
const SPOOL_UP_S = .9, SPOOL_DOWN_SHARE = 1.7;
// A replay is pictures of a flight already flown: the sound follows the picture at once.
const REPLAY_S = .18;
// Levels, as amplitudes against the engine's own units (tuned by rendering offline:
// data/workspace/logs/runs/20261220-flight-lab-sound). The tunnel follows 환경, the rotors 기체.
// At the cruise in the orbit view: the duct's roar and the fans' hum about -22 dBFS each, the rush of the air -24,
// the drive's whine -37, all of it about -18; the rotors at the hover on the stand about -17.
export const TUNNEL_OUTPUT = .5;
const FAN_LEVEL = .28, DRIVE_LEVEL = .07, ROAR_LEVEL = .42, RUSH_LEVEL = .6;
// What is heard of the model's own rotors and airframe at a given distance (one over metres, as in the field).
export const ROTOR_GAIN = .3;
// The ears stand no nearer than the section's window: a bench model is not heard from a hand's breadth.
const EAR_NEAR_M = 2.5;
// The room's own compressor's makeup, undone: the hover and the tunnel at cruise stay where they were tuned.
const GLUE_TRIM = .6;
// The hall: a second of reverberation for a mid-sized tunnel, two for a full-scale one.
const WET = .3;
const IDLE_SLEEP_MS = 4000;
// A seek or a jump between tests is not the nacelles moving.
const TILT_JUMP_DEG = 8;

const loadEngine = () => Promise.all([import('/visualization/drone_sound_model.js'), import('/visualization/drone_sound_engine.js')])
  .then(([model, engine]) => ({acousticProfile: model.acousticProfile, rotorVoice: model.rotorVoice, tiltActuator: model.tiltActuator,
    Engine: engine.DroneSoundEngine}));

// The design as the sound model wants one. The rotors are the design's own: their diameter, their speed at the
// hover (top speed over the root of the thrust to weight), the nacelles that tilt and the pusher.
export function labAircraft(design, stats) {
  const motors = stats?.geometry?.motors ?? [];
  const top = rotorTopRpm(design?.diameter_m);
  const hover = top / Math.sqrt(Math.max(1, stats?.thrust_weight ?? 1.5));
  const roles = motors.map(m => m.pusher ? 'pusher' : m.tilt ? 'tilt' : 'lift');
  const model = {id: 'flight_lab', mass_kg: Math.max(.1, design?.mtow_kg ?? 1), span_m: design?.span_m || stats?.geometry?.extent_m || 1,
    rotor_blades: design?.seats ? 5 : 2, rotor_diameter_m: design?.diameter_m ?? .3, hover_rpm: hover,
    propellers: motors.map((m, i) => ({axis: m.pusher ? [1, 0, 0] : [0, 1, 0], node: 'Tilt_' + i})),
    tilt: {nodes: motors.map((m, i) => (m.pusher || m.tilt ? 'Tilt_' + i : null)).filter(Boolean)},
    cruise_supported: Boolean(stats?.geometry?.wing), speed_mps: design?.cruise_mps};
  return {model, top_rpm: top, hover_rpm: hover, roles, tilting: motors.some(m => m.tilt)};
}

// The tunnel built round a design: its size (the room is drawn in envelopes of the design), the note its fans are
// heard at, how long the hall rings.
export function tunnelRoom(extentM, cruiseMps) {
  const extent = clamp(finite(extentM) ? extentM : 1, .2, 40);
  const fan = FAN_DIAMETER * extent;
  const reference = Math.max(20, finite(cruiseMps) ? cruiseMps : 0);
  const passagePerMps = FAN_TIP_SHARE / (Math.PI * fan) * FAN_BLADES;
  const note = Math.max(1, Math.round(FAN_NOTE_HZ / (passagePerMps * reference)));
  return {extent_m: extent, fan_m: fan, reference_mps: reference, note, hz_per_mps: passagePerMps * note,
    reverb_s: clamp(.55 + .11 * extent, .55, 2.1),
    // A bench tunnel's air hisses higher than a hall's.
    size: clamp(Math.pow(4 / extent, .22), .8, 1.45)};
}

// The tunnel's voices for the fan speed and the air past the model, both in m/s of the test section, and the wash
// of the model's own rotors (their far-wake speed): in still air on the stand that is the only air in the room.
export function tunnelVoice(room, fanMps, airMps, washMps = 0) {
  const share = value => clamp((finite(value) ? Math.max(0, value) : 0) / room.reference_mps, 0, 2.5);
  const pace = share(fanMps), wash = share(washMps);
  // The wash stirs the room: it adds to the duct's roar and the air's rush, and it is gusty where the stream is not.
  const stir = Math.hypot(pace, wash), flow = Math.hypot(share(airMps), wash);
  const gusty = stir > 1e-6 ? wash * wash / (stir * stir) : 0;
  const fanHz = pace * room.reference_mps * room.hz_per_mps;
  // Under about twenty a second the hum is felt, not heard: it comes in as the fans pass that.
  const audible = ease((fanHz - 12) / 26);
  return {
    fan_hz: fanHz, fan_level: FAN_LEVEL * Math.pow(pace, 2.1) * audible,
    // More of the hum's overtones come through as the fans work harder.
    fan_tone_hz: clamp(fanHz * (3.2 + 2.4 * Math.min(pace, 1.5)), 140, 4200),
    drive_hz: fanHz * DRIVE_RATIO, drive_level: DRIVE_LEVEL * Math.pow(pace, 1.3) * ease((pace - .03) / .2),
    roar_hz: 70 + 240 * Math.min(stir, 1.6), roar_level: ROAR_LEVEL * Math.pow(stir, 2.4),
    rush_hz: (420 + 1150 * Math.min(flow, 1.8)) * room.size, rush_level: RUSH_LEVEL * Math.pow(flow, 2.8),
    swell: .12 + .3 * gusty,
  };
}

// Where the ears are: the camera, in room units, and the way its right hand points.
export function earOf(camera) {
  const p = camera?.position, m = camera?.matrixWorld?.elements;
  if (!p || ![p.x, p.y, p.z].every(finite)) return null;
  const right = m && [m[0], m[1], m[2]].every(finite) && (m[0] || m[1] || m[2]) ? [m[0], m[1], m[2]] : [1, 0, 0];
  return {x: p.x, y: p.y, z: p.z, right};
}

// How one fan is heard from the ears: louder near it than from the middle of the room, and from its side.
export function fanHeard(ear, side) {
  if (!ear) return {gain: 1, pan: 0};
  const x = side * FAN_X - ear.x, y = -ear.y, z = -ear.z, distance = Math.hypot(x, y, z);
  const gain = clamp(Math.sqrt((1 + (FAN_X / 1.5) ** 2) / (1 + (distance / 1.5) ** 2)), .35, 1.9);
  const pan = distance > 1e-6 ? clamp((ear.right[0] * x + ear.right[1] * y + ear.right[2] * z) / distance, -1, 1) * .75 : 0;
  return {gain, pan};
}

// What the view shows now, in what is heard: the fans' speed, the air past the model, the rotors, the tilt.
// `lab` is the FlightLab; null when there is nothing on show to be heard.
export function labScene(lab) {
  const stage = lab?.stage, shown = stage?.heard;
  if (!stage?.model || !shown || !lab.d || !lab.stats) return null;
  const {air = [0, 0, 0], speed = 0, wake = 0, tilt = 0, spinning = false, moving = false, field = null, stand = null, frame = null} = shown;
  const top = rotorTopRpm(lab.d.diameter_m);
  const motors = lab.stats.geometry?.motors ?? [];
  const share = field ? Math.cbrt(Math.max(0, field.setup?.level ?? 0)) : stand ? stand.speedRatio ?? 0 : 1;
  const rotors_rpm = motors.map((m, i) => {
    if (!spinning || i === frame?.failed_motor || (stand && !stand.drives?.[i]) || (field && !field.disks?.[i]?.vi)) return 0;
    const rpm = frame ? frame.rotors_rpm?.[i] : top * share;
    return finite(rpm) ? Math.max(0, rpm) : 0;
  });
  return {
    replay: Boolean(frame),
    // The fans turn with the air along the tunnel, and only while the picture moves.
    fan_mps: moving ? Math.abs(air[0] ?? 0) : 0,
    air_mps: moving ? (finite(speed) ? speed : 0) : 0,
    // A rotor's wash in still air: a stand, or the powered rotors with the blower off.
    wake_mps: spinning && finite(wake) ? Math.max(0, wake) : 0,
    tilt_deg: finite(tilt) ? tilt : 0, rotors_rpm,
    ear: earOf(stage.navigation?.lens),
  };
}

// The voices from noise: a seeded generator so a render is the same every time.
function random(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 4294967296;
  };
}
function noiseBuffer(context, seconds, seed, pink, channels = 1) {
  const length = Math.floor(seconds * context.sampleRate), buffer = context.createBuffer(channels, length, context.sampleRate);
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel), next = random(seed + 7 * channel);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = next() * 2 - 1;
      if (!pink) {data[i] = white; continue;}
      b0 = .99765 * b0 + white * .0990460;
      b1 = .96300 * b1 + white * .2965164;
      b2 = .57000 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * .1848) * .22;
    }
  }
  return buffer;
}
// A slow irregular wander between -1 and 1: the turbulence of the stream, which a sine would make a siren of.
function wanderBuffer(context, seconds, seed) {
  const rate = context.sampleRate, length = Math.floor(seconds * rate), buffer = context.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0), next = random(seed), smooth = 1 - Math.exp(-2 * Math.PI * 4 / rate);
  let a = 0, b = 0, peak = 1e-9;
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
// The hall: decaying noise whose top falls away sooner than its body, after the first few reflections.
export function hallResponse(context, seconds, seed = 20261220) {
  const rate = context.sampleRate, length = Math.max(1, Math.floor(seconds * 1.25 * rate));
  const buffer = context.createBuffer(2, length, rate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel), next = random(seed + 11 * channel);
    let low = 0, energy = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate, cut = 7500 * Math.exp(-t / (seconds * .35)) + 350;
      const k = 1 - Math.exp(-2 * Math.PI * cut / rate);
      low += ((next() * 2 - 1) - low) * k;
      // The first fifteen milliseconds are the reflections from the walls, then the room.
      const onset = clamp((t - .006) / .015, 0, 1);
      data[i] = low * Math.exp(-6.91 * t / seconds) * onset;
      energy += data[i] * data[i];
    }
    const scale = 1 / Math.sqrt(Math.max(1e-9, energy));
    for (let i = 0; i < length; i++) data[i] *= scale;
  }
  return buffer;
}
// A fan's blade passage as harmonics: the passage itself, its second (the struts behind the blades) and a falling
// row of overtones. The filter after it decides how many come through.
function fanWave(context, seed) {
  const count = 22, real = new Float32Array(count + 1), imag = new Float32Array(count + 1), next = random(seed);
  for (let k = 1; k <= count; k++) {
    let amplitude = Math.pow(k, -1.25);
    if (k === 2) amplitude *= 1.35;
    if (k === 3) amplitude *= .8;
    const phase = next() * 2 * Math.PI;
    real[k] = amplitude * Math.cos(phase); imag[k] = amplitude * Math.sin(phase);
  }
  return context.createPeriodicWave(real, imag);
}

// The room's own voices: the two fans, their drive, the duct and the air in the section.
class TunnelGraph {
  constructor(context, destination) {
    const c = this.context = context;
    this.nodes = []; this.sources = [];
    this.pink = noiseBuffer(c, 7, 31, true, 2);
    this.wander = wanderBuffer(c, 13, 41);
    this.out = this.gain(0, destination);
    const swell = this.noise(this.wander, 1.3); swell.playbackRate.value = .21;
    this.fans = [1, -1].map((side, index) => {
      const panner = this.make(c.createStereoPanner()); panner.connect(this.out);
      const near = this.gain(1, panner);
      const level = this.gain(0, near), tone = this.filter('lowpass', 400, .55, level);
      const voice = this.oscillator(fanWave(c, 51 + index), 40, tone);
      const drive = this.gain(0, near), driveBand = this.filter('bandpass', 400, 3.5, drive);
      const whine = this.oscillator('triangle', 400, driveBand);
      // The whine's octave, softer: an electric motor's magnetic hum.
      const octave = this.oscillator('sine', 800, this.gain(.35, driveBand));
      // The fans waver a little with the stream, each on its own.
      const wobble = this.gain(0); this.noise(this.wander, 3.7 + 4.1 * index, wobble).playbackRate.value = .37 + .11 * index;
      wobble.connect(voice.frequency);
      return {side, panner, near, level, tone, voice, drive, driveBand, whine, octave, wobble};
    });
    // The duct: a deep roar, swelling slowly.
    this.roar = this.gain(0, this.out);
    this.roarBand = this.filter('lowpass', 200, .6, this.roar);
    this.noise(this.pink, .4, this.roarBand);
    this.roarDepth = this.gain(0, this.roar.gain); swell.connect(this.roarDepth);
    // The section: the rush of the air past the model, a little different in each ear.
    const merger = this.make(c.createChannelMerger(2)); merger.connect(this.out);
    const split = this.make(c.createChannelSplitter(2));
    this.noise(this.pink, 2.9).connect(split);
    this.rush = [0, 1].map(channel => {
      const level = this.gain(0); level.connect(merger, 0, channel);
      const band = this.filter('bandpass', 900, .55, level);
      split.connect(band, channel);
      const depth = this.gain(0, level.gain), color = this.gain(0, band.frequency);
      const eddy = this.noise(this.wander, 5.3 + 2.2 * channel); eddy.playbackRate.value = .55 + .17 * channel;
      eddy.connect(depth); eddy.connect(color); swell.connect(depth);
      return {level, band, depth, color};
    });
  }
  make(node) {this.nodes.push(node); return node;}
  gain(value, destination) {
    const node = this.make(this.context.createGain()); node.gain.value = value;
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
    node.start(); this.sources.push(node);
    return node;
  }
  noise(buffer, offset, destination) {
    const node = this.make(this.context.createBufferSource());
    node.buffer = buffer; node.loop = true;
    if (destination) node.connect(destination);
    node.start(0, offset % buffer.duration); this.sources.push(node);
    return node;
  }
  update(voice, ear, output, when) {
    const set = (param, value, tau) => param.setTargetAtTime(value, when, tau);
    set(this.out.gain, output, .08);
    for (const [index, fan] of this.fans.entries()) {
      const heard = fanHeard(ear, fan.side), hz = voice.fan_hz * FAN_DETUNE[index];
      if (hz > 1) {
        set(fan.voice.frequency, hz, .06);
        set(fan.wobble.gain, hz * .004, .3);
        set(fan.whine.frequency, voice.drive_hz * FAN_DETUNE[index], .06);
        set(fan.octave.frequency, 2 * voice.drive_hz * FAN_DETUNE[index], .06);
        set(fan.driveBand.frequency, Math.max(60, voice.drive_hz * 1.3), .08);
      }
      set(fan.tone.frequency, voice.fan_tone_hz, .1);
      set(fan.level.gain, voice.fan_level, .06);
      set(fan.drive.gain, voice.drive_level, .06);
      set(fan.near.gain, heard.gain, .12);
      set(fan.panner.pan, heard.pan, .12);
    }
    set(this.roar.gain, voice.roar_level, .1);
    set(this.roarDepth.gain, voice.roar_level * voice.swell, .3);
    set(this.roarBand.frequency, voice.roar_hz, .15);
    for (const side of this.rush) {
      set(side.level.gain, voice.rush_level, .1);
      set(side.depth.gain, voice.rush_level * (voice.swell + .04), .3);
      set(side.band.frequency, voice.rush_hz, .15);
      set(side.color.gain, voice.rush_hz * .08, .3);
    }
  }
  close() {
    for (const source of this.sources) {try {source.stop();} catch {/* already stopped */}}
    for (const node of this.nodes) node.disconnect();
    this.sources = []; this.nodes = [];
  }
}

// Everything that is heard in the lab, on any audio context (a page's or an offline one that is rendered and
// measured). `parts` is what loadEngine() gives.
export class LabVoice {
  constructor(context, parts, destination = context.destination) {
    const c = this.context = context;
    this.parts = parts;
    this.nodes = [];
    const node = n => {this.nodes.push(n); return n;};
    // Past the mix nothing may square off.
    this.limiter = node(c.createDynamicsCompressor());
    this.limiter.threshold.value = -6; this.limiter.knee.value = 6; this.limiter.ratio.value = 8;
    this.limiter.attack.value = .004; this.limiter.release.value = .2;
    this.limiter.connect(destination);
    // Above the hover the room is held back gently: full power on the stand is louder, not twice as loud.
    this.glue = node(c.createDynamicsCompressor());
    this.glue.threshold.value = -20; this.glue.knee.value = 10; this.glue.ratio.value = 3;
    this.glue.attack.value = .03; this.glue.release.value = .4;
    // A compressor adds back what it takes at full scale (Web Audio's makeup gain): taken off again here.
    this.trim = node(c.createGain()); this.trim.gain.value = GLUE_TRIM;
    this.glue.connect(this.trim); this.trim.connect(this.limiter);
    this.mix = node(c.createGain()); this.mix.connect(this.glue);
    // The hall: a little later than the sound itself, and under it.
    this.preDelay = node(c.createDelay(.1)); this.preDelay.delayTime.value = .018;
    this.hall = node(c.createConvolver()); this.hall.normalize = false;
    this.wet = node(c.createGain()); this.wet.gain.value = WET;
    this.mix.connect(this.preDelay); this.preDelay.connect(this.hall); this.hall.connect(this.wet); this.wet.connect(this.glue);
    this.tunnel = new TunnelGraph(c, this.mix);
    this.engine = new parts.Engine(c, {createPlace: null, destination: this.mix});
    this.profile = null; this.aircraft = null; this.room = null; this.key = null;
    this.fan = 0; this.air = 0; this.wash = 0; this.heard = []; this.tilt = null; this.tiltRate = 0; this.turning = false;
  }

  // The design on show. Its rotors get their voices and the tunnel is built round it.
  setAircraft(design, stats) {
    const motors = stats?.geometry?.motors ?? [];
    const key = JSON.stringify([design?.mtow_kg, design?.diameter_m, design?.seats, design?.span_m, design?.cruise_mps, stats?.thrust_weight,
      stats?.geometry?.extent_m, motors.map(m => [m.tilt, m.pusher])]);
    if (key === this.key) return;
    this.key = key;
    this.aircraft = labAircraft(design, stats);
    this.profile = this.parts.acousticProfile(this.aircraft.model, 'multirotor');
    this.engine.setAircraft(this.profile);
    const room = tunnelRoom(stats?.geometry?.extent_m, design?.cruise_mps);
    if (!this.room || Math.abs(room.reverb_s - this.room.reverb_s) > .05) this.hall.buffer = hallResponse(this.context, room.reverb_s);
    this.room = room;
    this.heard = [];
  }

  // One moment. `scene` from labScene(), `settings` the page's one set, `dt` the seconds since the last.
  update(scene, settings, dt, when = this.context.currentTime) {
    if (!this.profile) return false;
    const levels = droneLevels(settings);
    const step = clamp(finite(dt) ? dt : 0, 0, .25);
    const live = scene && !scene.replay;
    // The fans: a tunnel runs up and down at its own pace; a replay is where the picture is.
    const fanTarget = scene?.fan_mps ?? 0, airTarget = scene?.air_mps ?? 0, washTarget = scene?.wake_mps ?? 0;
    const follow = (value, target, up) => {
      const tau = !live ? REPLAY_S : target >= value ? up : up * SPOOL_DOWN_SHARE;
      return step > 0 ? value + (target - value) * (1 - Math.exp(-step / tau)) : target;
    };
    const spool = SPOOL_UP_S * clamp(.6 + .08 * this.room.extent_m, .6, 2.4);
    this.fan = follow(this.fan, fanTarget, spool);
    this.air = follow(this.air, airTarget, spool * .6);
    // A rotor's wash builds and dies with the rotor.
    this.wash = follow(this.wash, washTarget, .35);
    // The rotors: on the stand and in the blower a large rotor runs up at the pace its size allows.
    const top = this.aircraft.top_rpm, run = clamp(.45 * (this.aircraft.model.rotor_diameter_m ?? .3), .2, 1.6);
    const targets = scene?.rotors_rpm ?? [];
    const rpms = this.profile.rotors.map(rotor => {
      const target = finite(targets[rotor.index]) ? targets[rotor.index] : 0, before = this.heard[rotor.index];
      if (!live || !finite(before) || !(step > 0)) return target;
      const most = top * step / (target >= before ? run : run * 1.8);
      return before + clamp(target - before, -most, most);
    });
    this.heard = rpms;
    // The nacelles: heard while they move, at the pace they are driven.
    const tilt = scene && this.aircraft.tilting ? scene.tilt_deg : null;
    if (step > 0) {
      const moved = tilt !== null && this.tilt !== null ? Math.abs(tilt - this.tilt) : 0;
      const rate = moved < TILT_JUMP_DEG ? moved / step : 0;
      this.tiltRate += (rate - this.tiltRate) * (1 - Math.exp(-step / .15));
    }
    this.tilt = tilt;
    const starting = rpms.some(rpm => rpm > 30);
    const events = starting && !this.turning && this.profile.arming_tones ? [{type: 'spool_up'}] : [];
    this.turning = starting;
    // From the ears: the model is at the middle of the room, as far off as the camera, in metres.
    const ear = scene?.ear ?? null, extent = this.room.extent_m;
    const away = ear ? Math.hypot(ear.x, ear.y, ear.z) * extent : 2 * extent;
    const toward = ear && away > 1e-6 ? clamp(-(ear.right[0] * ear.x + ear.right[1] * ear.y + ear.right[2] * ear.z) * extent / away, -1, 1) : 0;
    const {rotorVoice, tiltActuator} = this.parts, airspeed = this.air;
    const voices = this.profile.rotors.map(rotor => {
      const role = this.aircraft.roles[rotor.index];
      // The sound model counts its tilt the other way up: 90 is a rotor lifting.
      const tiltDeg = role === 'pusher' ? 0 : role === 'tilt' ? 90 - clamp(scene?.tilt_deg ?? 0, 0, 90) : null;
      return rotorVoice(this.profile, rotor, rpms[rotor.index] ?? 0, {hoverRpm: this.aircraft.hover_rpm, tiltDeg, airspeedMps: airspeed});
    });
    // The airframe in the stream, heard from where the model is: with the square of the air's speed past it.
    const pace = clamp(this.air / this.room.reference_mps, 0, 1.6);
    const frame = {
      rotors: voices, events, brightness: this.profile.brightness,
      airframe: {roll_level: 0, roll_hz: 100, whoosh_level: this.profile.loudness * .35 * pace * pace, whoosh_hz: (320 + 900 * pace) * this.room.size},
      tilt: this.aircraft.tilting ? tiltActuator(this.profile, this.tiltRate) : {level: 0, hz: 0},
      stream: {level: 0, hz: 230, air_level: 0, air_hz: 820, buffet: 0, mask: 0},
      path: {gain: ROTOR_GAIN / Math.max(this.profile.near_m ?? .8, EAR_NEAR_M, away), lowpass_hz: 14000, delay_s: 0, pan: toward * .6},
      ambience: {wind_level: 0, wind_hz: 300, gust_depth: 0, leaves_level: 0, city_level: 0, birds_per_minute: 0, insects_level: 0},
    };
    this.engine.update(frame, levels, when);
    const output = settings.enabled ? levels.master * settings.ambient / SOUND_DEFAULTS.ambient * TUNNEL_OUTPUT : 0;
    this.tunnel.update(tunnelVoice(this.room, this.fan, this.air, this.wash), ear, output, when);
    // Whether anything is still to be heard: a fan, the air, a rotor, the nacelles.
    return this.fan > .3 || this.air > .3 || this.wash > .3 || rpms.some(rpm => rpm > 1) || this.tiltRate > .2;
  }

  close() {
    try {this.engine.close();} catch {/* already gone */}
    this.tunnel.close();
    for (const node of this.nodes) node.disconnect();
    this.nodes = [];
  }
}

// The lab's sound on the page: opened by a press, let go when nothing is heard, the page hidden or the lab left.
export class LabSound {
  constructor({window, document = window?.document, lab, root = lab?.root, load = loadEngine} = {}) {
    Object.assign(this, {window, document, lab, load});
    let kept = null;
    try {kept = window?.localStorage ?? null;} catch {kept = null;}
    this.set = soundSettingsOf(document, kept);
    this.context = this.voice = this.parts = this.loading = null;
    this.hidden = Boolean(document?.hidden); this.closed = false; this.audible = false;
    this.events = new AbortController();
    const opts = {capture: true, signal: this.events.signal};
    const press = () => this.arm();
    root?.addEventListener?.('pointerdown', press, opts);
    root?.addEventListener?.('keydown', press, opts);
    document?.addEventListener?.('visibilitychange', () => this.setHidden(document.hidden), {signal: this.events.signal});
    // Sound switched off: let the device go at once; back on, the next moment wakes it.
    this.stopWatching = this.set.watch(value => {if (!value.enabled) this.sleep(0);});
  }

  // From a press in the lab: the only place the audio device is opened.
  arm() {
    if (this.closed || this.hidden || !this.set.value.enabled) return false;
    if (!this.context) {
      const Context = this.window?.AudioContext ?? this.window?.webkitAudioContext;
      if (!Context) return false;
      try {this.context = new Context({latencyHint: 'interactive'});} catch {this.context = null; return false;}
    }
    if (this.context.state === 'suspended') void this.context.resume?.()?.catch?.(() => {});
    if (!this.parts && !this.loading) {
      this.loading = Promise.resolve().then(() => this.load()).then(parts => {
        this.parts = parts;
        if (!this.closed && this.context) this.voice = new LabVoice(this.context, parts);
      }).catch(() => {this.loading = null;});
    }
    return true;
  }

  // Every animation frame of the lab (FlightLab.tick).
  update(dt) {
    if (!this.voice || this.closed) return;
    const {lab} = this, settings = this.set.value;
    if (lab?.d && lab?.stats) this.voice.setAircraft(lab.d, lab.stats);
    const scene = this.hidden || lab?.suspended ? null : labScene(lab);
    const audible = this.voice.update(scene, settings, dt) && settings.enabled;
    if (audible) {
      clearTimeout(this.sleepTimer); this.sleepTimer = null;
      if (this.context.state === 'suspended' && !this.hidden) void this.context.resume?.()?.catch?.(() => {});
    } else if (this.audible || !this.sleepTimer) this.sleep(IDLE_SLEEP_MS);
    this.audible = audible;
  }

  sleep(ms) {
    clearTimeout(this.sleepTimer);
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = null;
      if (!this.audible || !this.set.value.enabled || this.hidden) void this.context?.suspend?.()?.catch?.(() => {});
    }, ms);
    this.sleepTimer?.unref?.();
  }

  setHidden(hidden) {
    this.hidden = Boolean(hidden);
    if (!this.context) return;
    if (this.hidden) void this.context.suspend?.()?.catch?.(() => {});
    else if (this.audible && this.set.value.enabled) void this.context.resume?.()?.catch?.(() => {});
  }

  destroy() {
    this.closed = true;
    clearTimeout(this.sleepTimer);
    this.events.abort();
    this.stopWatching?.();
    try {this.voice?.close();} catch {/* already gone */}
    void this.context?.close?.()?.catch?.(() => {});
    this.voice = this.context = null;
  }
}

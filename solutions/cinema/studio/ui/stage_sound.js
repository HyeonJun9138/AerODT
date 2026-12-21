// Library / 3D 모델: what the model on the stage is heard doing (2026-12-09 sound plan, G16). Its rotors
// turned and the page was silent. Now turning rotors are heard as that airframe hovering, and the 착지
// button's set-down is heard as the wheels meet the floor.
//
// The voice is the drone studio's and the VDT room's own engine (/visualization/drone_sound_engine.js),
// so a rotor here is the rotor heard there. What it is given is made here: the stage has no flight, only
// a rotor speed, a tilt and a seat. The stage is a showroom, not a field: every model is played at one
// quiet level whatever it weighs, and from one place whatever the camera does.
//
// The engine is fetched when a model that can be heard is first put on the stage, as the renderer is
// fetched when the page is first opened; a page that only shows buildings never asks for it.
import {droneLevels, soundSettingsOf} from '../../../../platform/web/shell/sound/sound_settings.js';

// The 로터 회전 button sets the rotors to this share of their top speed: that is the hover.
export const HOVER_SHARE = .6;
// What that hover is heard as, for a model whose record gives a top rotor speed: the share of it the aircraft really
// hovers at. KP-2A, the one such record, turns 958 of its 1,120 a minute at the hover, and was heard here at 672, a
// fourth below itself in the flight room (2026-12-16 user: KP-2A's sound there is the right one).
export const FLIGHT_HOVER_SHARE = .855;
// What the stage microphone leaves of a hovering model: about -26 dB below full scale at the page's
// default levels (measured 2026-12-09 by rendering the engine offline for a small quadrotor and for KP-2A).
export const STAGE_GAIN = .078;
const STAGE_LOWPASS_HZ = 9000;
// From a seat inside, the rotors are behind the cabin wall (the map's cockpit figure).
const SEAT_LOWPASS_HZ = 650, SEAT_SHARE = .5;
const IDLE_SLEEP_MS = 4000;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const loadEngine = () => Promise.all([import('/visualization/drone_sound_model.js'), import('/visualization/drone_sound_engine.js')])
  .then(([model, engine]) => ({acousticProfile: model.acousticProfile, rotorVoice: model.rotorVoice, Engine: engine.DroneSoundEngine}));

// The airframe as the sound model wants one, from what the gallery knows of a model: how many rotors
// turn, how big it is, and its rotors' top speed where its record gives one.
export function stageAircraft({id = 'model', rotors = 0, extentM = 1, topRpm = null, group = null} = {}) {
  const count = clamp(Math.round(rotors) || 0, 0, 8), extent = Number.isFinite(extentM) && extentM > 0 ? extentM : 1;
  const crewed = group === 'uam' || extent > 6;
  const model = {id, mass_kg: clamp(6 * extent ** 2.3, .25, 6000), span_m: extent, rotor_blades: crewed ? 5 : 2,
    propellers: Array.from({length: count}, () => ({axis: [0, 1, 0]})), tilt: {nodes: []}};
  if (Number.isFinite(topRpm) && topRpm > 0) {
    // A record with a rotor speed is an aircraft the flight room knows: its rotors are heard at that speed.
    Object.assign(model, {hover_rpm: topRpm * FLIGHT_HOVER_SHARE, rotor_diameter_m: clamp(extent * .22, .2, 3.4)});
    return {model, family: 'vdt'};
  }
  return {model, family: 'multirotor'};
}

// One moment of the stage as the engine takes it. `rpm` is the page's 0 to 1 of top speed, `tilt` its
// 0 (lifting) to 90 (pulling), `inside` whether the eye is at a seat. `rotorVoice` is the sound model's.
export function stageFrame(profile, {rpm = 0, tilt = 0, inside = false, events = []} = {}, rotorVoice = null) {
  const share = clamp(Number(rpm) || 0, 0, 1) / HOVER_SHARE;
  // The model says nothing of its hover speed unless its record did; a thousand a minute stands for it,
  // and only its share of that is used.
  const hoverRpm = profile?.measured ? profile.model_hover_rpm : 1000;
  // The sound model's tilt is the other way up: 90 is the rotor upright.
  const tiltDeg = 90 - clamp(Number(tilt) || 0, 0, 90);
  const rotors = rotorVoice ? (profile?.rotors ?? []).map(rotor => rotorVoice(profile, rotor, share * hoverRpm, {hoverRpm, tiltDeg, airspeedMps: 0})) : [];
  return {
    rotors, events, brightness: profile?.brightness ?? 1,
    airframe: {roll_level: 0, roll_hz: 100, whoosh_level: 0, whoosh_hz: 600},
    tilt: {level: 0, hz: 0},
    stream: {level: 0, hz: 230, air_level: 0, air_hz: 820, buffet: 0, mask: 0},
    path: {gain: STAGE_GAIN * (inside ? SEAT_SHARE : 1), lowpass_hz: inside ? SEAT_LOWPASS_HZ : STAGE_LOWPASS_HZ, delay_s: 0, pan: 0},
    // A stage has no weather and no place of its own: nothing is played under the model.
    ambience: {wind_level: 0, wind_hz: 300, gust_depth: 0, leaves_level: 0, city_level: 0, birds_per_minute: 0, insects_level: 0},
  };
}

export class StageSound {
  constructor({window, document = window?.document, load = loadEngine} = {}) {
    Object.assign(this, {window, load});
    let kept = null;
    try {kept = window?.localStorage ?? null;} catch {kept = null;}
    this.set = soundSettingsOf(document, kept);
    this.stopWatching = this.set.watch(() => this.push());
    this.parts = this.loading = this.context = this.engine = this.profile = this.wanted = null;
    this.state = {rpm: 0, tilt: 0, inside: false};
    this.wheels = 0;
    this.hidden = this.closed = false;
  }

  get levels() {
    // Each model is played at the same level: its own weight is taken out again.
    const levels = droneLevels(this.set.value);
    return {...levels, aircraft: levels.aircraft / Math.max(.05, this.profile?.loudness ?? 1)};
  }

  // The model on the stage. `facts` is what the stage found in it (ModelStage.load); none, nothing to hear.
  setModel(asset = null, facts = null) {
    this.state = {rpm: 0, tilt: 0, inside: false};
    this.profile = null;
    this.wanted = asset && facts && (facts.rotors > 0 || facts.motion?.gear) ? {asset, facts} : null;
    this.wheels = facts?.motion?.wheels ? 3 : 0;
    if (!this.wanted) {this.push(); return null;}
    return this.fetch().then(() => this.describe()).catch(() => null);
  }

  fetch() {
    if (this.parts) return Promise.resolve(this.parts);
    this.loading ??= Promise.resolve().then(() => this.load()).then(parts => {this.parts = parts; return parts;})
      .catch(error => {this.loading = null; throw error;});
    return this.loading;
  }

  // The engine is here: the model in sight gets its voice, and a press that came first is answered.
  describe() {
    if (!this.parts || !this.wanted || this.closed) return;
    const {asset, facts} = this.wanted;
    const {model, family} = stageAircraft({id: asset.id, rotors: facts.rotors, extentM: asset.extent_m ?? facts.size?.[0], topRpm: facts.motion?.rpm, group: asset.group});
    this.profile = this.parts.acousticProfile(model, family);
    this.build();
    this.engine?.setAircraft(this.profile);
    this.push();
  }

  build() {
    if (this.engine || !this.context || !this.parts) return;
    try {
      // No recordings of a place are wanted here.
      this.engine = new this.parts.Engine(this.context, {createPlace: null});
      if (this.profile) this.engine.setAircraft(this.profile);
    } catch {
      this.engine = null;
    }
  }

  // From a press on the page: the only place the audio device is opened, and only when there is something to hear.
  arm() {
    if (!this.set.value.enabled || !this.wanted || this.hidden || this.closed) return false;
    if (!this.context) {
      const Context = this.window?.AudioContext ?? this.window?.webkitAudioContext;
      if (!Context) return false;
      try {this.context = new Context({latencyHint: 'interactive'});} catch {this.context = null; return false;}
    }
    this.build();
    if (this.context.state === 'suspended') void this.context.resume?.()?.catch?.(() => {});
    return true;
  }

  // What the stage shows now: {rpm, tilt, inside}. Rotors that start turning are a press, so sound may start.
  show(change = {}) {
    const before = this.state.rpm;
    this.state = {...this.state, ...change};
    if (this.state.rpm > 0 && !(before > 0)) this.arm();
    this.push();
  }

  // The wheels meet the floor (the stage says when). `sinkMps` is how fast it came down.
  touchdown(sinkMps = .9) {
    if (!this.profile || !this.arm() || !this.engine) return false;
    // The engine sizes a landing by the airframe's weight, and the levels take that weight out again:
    // every model lands as heavily as it is played.
    this.push([{type: 'touchdown', strength: clamp(.9 + sinkMps / 2, .8, 1.6), wheels: this.wheels}]);
    return true;
  }

  push(events = []) {
    if (!this.engine || !this.context) return;
    const heard = () => Boolean(this.profile) && this.state.rpm > 0 && this.set.value.enabled;
    // Sound switched back on with the rotors still turning: the switch was a press, so the device may wake.
    if (heard() && this.context.state === 'suspended' && !this.hidden) void this.context.resume?.()?.catch?.(() => {});
    this.engine.update(stageFrame(this.profile, {...this.state, events}, this.parts.rotorVoice), this.levels);
    // Nothing turning and nothing landing, or all sound switched off: the device is let go until the next press.
    clearTimeout(this.sleepTimer);
    this.sleepTimer = heard() ? null : setTimeout(() => {
      if (!heard()) void this.context?.suspend?.()?.catch?.(() => {});
    }, IDLE_SLEEP_MS);
    this.sleepTimer?.unref?.();
  }

  setHidden(hidden) {
    this.hidden = Boolean(hidden);
    if (!this.context) return;
    if (this.hidden) void this.context.suspend?.()?.catch?.(() => {});
    else if (this.state.rpm > 0 && this.set.value.enabled) void this.context.resume?.()?.catch?.(() => {});
  }

  // Leaving the page lets go of the device; coming back, the next press opens it again.
  close() {
    clearTimeout(this.sleepTimer);
    this.sleepTimer = null;
    try {this.engine?.close();} catch {/* already gone */}
    void this.context?.close?.()?.catch?.(() => {});
    this.engine = this.context = null;
  }

  destroy() {
    this.closed = true;
    this.stopWatching?.();
    this.close();
  }
}

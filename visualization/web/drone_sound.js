// The drone studio's sound: it turns the flight the page shows into what is heard at the field.
// What things sound like is in drone_sound_model.js and the audio graph in drone_sound_engine.js;
// this owns the browser side: the viewer's settings, the
// audio context (made only after the viewer has done something on the page, as browsers ask, and
// never by loading or constructing this), sleeping while the page is hidden, and letting go.
import {acousticProfile, soundFrame, soundMemory, soundSettings} from './drone_sound_model.js';
import {DroneSoundEngine} from './drone_sound_engine.js';
import {NeighbourSounds} from './neighbour_sounds.js';
import {doorListener} from './door_motion.js';

const SETTINGS_KEY = 'aerodt.drone.sound';
// The audio clock smooths between updates, so thirty a second is plenty.
const UPDATE_MS = 33;

export function readSoundSettings(storage) {
  try {
    return soundSettings(JSON.parse(storage?.getItem(SETTINGS_KEY) ?? 'null'));
  } catch {
    // A private window or blocked storage starts from the defaults.
    return soundSettings(null);
  }
}

export class DroneSound {
  constructor({window, storage = window?.localStorage, Engine = DroneSoundEngine} = {}) {
    Object.assign(this, {window, storage, Engine});
    this.settings = readSoundSettings(storage);
    this.context = null;
    this.engine = null;
    this.profile = null;
    this.memory = null;
    this.model = null;
    this.last = -Infinity;
    this.hidden = false;
  }

  get playing() { return Boolean(this.engine) && this.context?.state === 'running'; }

  // Which aircraft is heard. `family` is 'multirotor', 'conventional' or 'vdt'.
  setModel(model, family) {
    if (!model || (this.model === model && this.profile?.family === family)) return;
    this.model = model;
    this.profile = acousticProfile(model, family);
    this.memory = soundMemory(this.profile);
    this.engine?.setAircraft(this.profile);
  }

  // A flight ended or began again: nothing of the last one may be heard as an event of this one.
  resetFlight() {
    this.engine?.carrierAudio?.update([]);
    if (this.profile) this.memory = soundMemory(this.profile);
  }

  // Called from a click or a key press. Makes the audio context the first time sound is wanted,
  // and wakes it if the browser put it to sleep.
  arm() {
    if (!this.settings.enabled) return false;
    if (!this.context) {
      const Context = this.window?.AudioContext ?? this.window?.webkitAudioContext;
      if (!Context) return false;
      try {
        this.context = new Context({latencyHint: 'interactive'});
        this.engine = new this.Engine(this.context);
        if (this.profile) this.engine.setAircraft(this.profile);
      } catch {
        // No audio device, or the browser refused: the studio flies on in silence.
        this.context?.close?.().catch?.(() => {});
        this.context = this.engine = null;
        return false;
      }
    }
    if (this.context.state === 'suspended' && !this.hidden) void this.context.resume?.().catch?.(() => {});
    return true;
  }

  // One moment of the flight. `seconds` is the page's clock; nothing is done without a context.
  // `place` names where it is flown when that is not the field or the deck (AI Labs: 'campus', 'street');
  // `deckDistanceM()`: how far the nearest vertiport is from the eye, asked only when something is heard;
  // `others` are the aircraft of other pilots (neighbour_sounds.js), `door` how far this one's cabin door stands open (0 to 1).
  update(state, {view, site, chaseEye, wind, look, milliseconds, place = null, deckDistanceM = null, others = null, door = null}) {
    if (!this.engine || !this.profile || !state || this.hidden) return false;
    if (milliseconds - this.last < UPDATE_MS && milliseconds >= this.last) return false;
    this.last = milliseconds;
    const frame = soundFrame({profile: this.profile, model: this.model, state, view, site, chaseEye, wind, look, memory: this.memory,
      seconds: milliseconds / 1000, place, deckDistanceM: deckDistanceM?.() ?? undefined});
    this.engine.update(frame, this.settings);
    if (others?.length || this.neighbours) {
      this.neighbours ??= new NeighbourSounds(() => new this.Engine(this.context, {createPlace: null, alone: true, destination: this.engine.master}));
      this.neighbours.update(others ?? [], frame.listener, {level: this.settings.traffic ?? 1, wind, family: this.profile.family, site,
        seconds: milliseconds / 1000, when: this.context.currentTime});
    }
    this.hearDoor(door, frame);
    return true;
  }

  // The cabin door as it starts to open and to close: beside the seat, or from the camera when it stands near.
  hearDoor(door, frame) {
    const heard = this.doorHeard ??= doorListener();
    const moved = heard(door);
    if (door === null) return;
    this.engine.prepareDoor?.();
    const inside = Boolean(frame.listener?.onboard), distance = frame.path.distance_m;
    if (moved && (inside || distance <= 40)) this.engine.door?.(moved === 'opening', {gainDb: inside ? 0 : -20 * Math.log10(1 + distance / 15), pan: inside ? 0 : frame.path.pan});
  }

  // Change what the viewer chose; kept in this browser only.
  set(change) {
    this.settings = soundSettings({...this.settings, ...change});
    try {this.storage?.setItem(SETTINGS_KEY, JSON.stringify(this.settings));} catch {/* not kept */}
    this.rest();
    return this.settings;
  }

  // Levels decided elsewhere (the page's one set of sound settings, which every engine reads): taken as
  // they are given and not kept here. The overall and surroundings levels may pass one; the limiter is there.
  apply({enabled = true, master = 1, aircraft = 1, ambient = 1, traffic = 1} = {}) {
    const level = (value, most) => (Number.isFinite(value) ? Math.max(0, Math.min(most, value)) : 1);
    this.settings = {enabled: Boolean(enabled), master: level(master, 2), aircraft: level(aircraft, 1), ambient: level(ambient, 2), traffic: level(traffic, 1)};
    this.rest();
    return this.settings;
  }

  // Switched off while playing: fade first, then sleep, so switching off is not a click.
  rest() {
    if (!this.settings.enabled || !this.settings.master || !this.settings.ambient) this.engine?.place?.quietWeather?.();
    if (this.settings.enabled || this.context?.state !== 'running') return;
    this.engine?.update(this.silence(), this.settings);
    this.window?.setTimeout?.(() => {if (!this.settings.enabled) void this.context?.suspend?.().catch?.(() => {});}, 400);
  }

  silence() {
    return {rotors: [], airframe: {roll_level: 0, roll_hz: 100, whoosh_level: 0, whoosh_hz: 600}, events: [], brightness: 1,
      path: {gain: 0, lowpass_hz: 8000, delay_s: 0, pan: 0},
      ambience: {wind_level: 0, wind_hz: 300, gust_depth: 0, leaves_level: 0, city_level: 0, birds_per_minute: 0, insects_level: 0}};
  }

  // A hidden page makes no sound and does no audio work.
  setHidden(hidden) {
    this.hidden = Boolean(hidden);
    if (this.hidden) this.engine?.carrierAudio?.update([]);
    if (this.hidden) this.engine?.place?.quietWeather?.();
    if (!this.context) return;
    if (this.hidden) void this.context.suspend?.().catch?.(() => {});
    else if (this.settings.enabled) void this.context.resume?.().catch?.(() => {});
  }

  // Lets go of the audio device. The studio may be opened again later; the next click makes a new one.
  close() {
    this.neighbours?.close();
    this.neighbours = null;
    try {this.engine?.close();} catch {/* already gone */}
    void this.context?.close?.().catch?.(() => {});
    this.engine = this.context = null;
    this.last = -Infinity;
  }
}

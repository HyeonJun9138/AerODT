// One set of sound settings for the whole application (2026-12-09 sound plan, 4.5). Before, the map kept
// its own (overall, other aircraft, wind and surroundings, interface) and the drone studio kept another
// (overall, aircraft, surroundings), each under its own keys and each with its own on and off. Now there
// is one: whoever plays a sound reads these, and every control that changes one changes it for everyone.
//
// Each engine was made around its own default level, so each has a share here that turns the one
// overall figure into the figure it was tuned for: at the defaults below every engine plays exactly as
// loud as it did before.

export const SETTINGS_KEY = 'aerodt.sound.v2';
export const SOUND_DEFAULTS = Object.freeze({enabled: true, master: .6, interface: .7, aircraft: 1, traffic: .65, ambient: .6});
// The rows of every sound control, in the one order they are shown in: [key, Korean, English].
export const SOUND_ITEMS = Object.freeze([
  ['master', '전체', 'Overall'],
  ['interface', '조작음과 알림', 'Interface'],
  ['aircraft', '기체', 'Aircraft'],
  ['traffic', '주변 기체', 'Other aircraft'],
  ['ambient', '환경', 'Surroundings'],
]);
export const SOUND_WORDS = Object.freeze({
  ko: {sound: '소리', on: '소리 켬', off: '소리 끔', close: '소리 닫기'},
  en: {sound: 'Sound', on: 'Sound on', off: 'Sound off', close: 'Close sound'},
});

// What the engines were made around (the settings they kept before this).
const MAP_VOLUME = .45, MAP_ENVIRONMENT = .45, DRONE_MASTER = .8, DRONE_AMBIENT = .7;
const LEVELS = ['master', 'interface', 'aircraft', 'traffic', 'ambient'];
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const level = (value, fallback) => (value !== null && value !== '' && typeof value !== 'boolean' && Number.isFinite(Number(value))
  ? clamp(Number(value), 0, 1) : fallback);

export function soundSettings(saved) {
  const source = saved && typeof saved === 'object' ? saved : {};
  const settings = {enabled: typeof source.enabled === 'boolean' ? source.enabled : SOUND_DEFAULTS.enabled};
  for (const key of LEVELS) settings[key] = level(source[key], SOUND_DEFAULTS[key]);
  return settings;
}

// The figures each engine is given.
// The map (SelectedEntityAudio): its overall volume, the other aircraft, wind and surroundings, and the
// chosen aircraft's own share.
export const mapLevels = settings => ({
  volume: clamp(settings.master * MAP_VOLUME / SOUND_DEFAULTS.master, 0, 1),
  traffic: settings.traffic,
  environment: clamp(settings.ambient * MAP_ENVIRONMENT / SOUND_DEFAULTS.ambient, 0, 1),
  aircraft: settings.aircraft,
});
// The drone field and the VDT room (DroneSoundEngine). Past the default these go a little over one; the
// engine's limiter is what they meet there.
export const droneLevels = settings => ({
  enabled: settings.enabled,
  master: settings.master * DRONE_MASTER / SOUND_DEFAULTS.master,
  aircraft: settings.aircraft,
  traffic: settings.traffic,
  ambient: settings.ambient * DRONE_AMBIENT / SOUND_DEFAULTS.ambient,
});
// The interface's own sounds (InterfaceSound), as a gain on the level its tones are drawn at.
export const interfaceGain = settings => settings.interface / SOUND_DEFAULTS.interface * settings.master / SOUND_DEFAULTS.master;

// What was kept before there was one set, brought over the first time: the map's where it kept
// something, else the drone studio's, each turned back through its engine's share.
export function formerSettings(storage) {
  const read = key => {try {return storage?.getItem(key) ?? null;} catch {return null;}};
  const number = key => {const raw = read(key); return raw === null || raw === '' || !Number.isFinite(Number(raw)) ? null : Number(raw);};
  let drone = null, heard = null;
  try {drone = JSON.parse(read('aerodt.drone.sound') ?? 'null');} catch {drone = null;}
  try {heard = JSON.parse(read('aerodt.sound.interface.v1') ?? 'null');} catch {heard = null;}
  if (!drone || typeof drone !== 'object') drone = {};
  const found = {};
  const whole = read('aerodt.sound.enabled.v1');
  if (whole === 'false' || whole === 'true') found.enabled = whole === 'true';
  else if (typeof drone.enabled === 'boolean') found.enabled = drone.enabled;
  const volume = number('aerodt.sound.volume.v1'), environment = number('aerodt.sound.environment.v1'), traffic = number('aerodt.sound.traffic.v1');
  if (volume !== null) found.master = volume * SOUND_DEFAULTS.master / MAP_VOLUME;
  else if (Number.isFinite(drone.master)) found.master = drone.master * SOUND_DEFAULTS.master / DRONE_MASTER;
  if (environment !== null) found.ambient = environment * SOUND_DEFAULTS.ambient / MAP_ENVIRONMENT;
  else if (Number.isFinite(drone.ambient)) found.ambient = drone.ambient * SOUND_DEFAULTS.ambient / DRONE_AMBIENT;
  if (traffic !== null) found.traffic = traffic;
  if (Number.isFinite(drone.aircraft)) found.aircraft = drone.aircraft;
  if (Number.isFinite(heard?.level)) found.interface = heard.level;
  return Object.keys(found).length ? soundSettings(found) : null;
}

export function readSoundSettings(storage) {
  try {
    const kept = storage?.getItem(SETTINGS_KEY);
    if (kept !== null && kept !== undefined && kept !== '') return soundSettings(JSON.parse(kept));
  } catch {/* blocked or broken: as if nothing was kept */}
  const former = formerSettings(storage);
  if (former) {
    // Brought over once; the old keys are left where they are and not read again.
    try {storage?.setItem(SETTINGS_KEY, JSON.stringify(former));} catch {/* not kept */}
    return former;
  }
  return soundSettings(null);
}

export class SoundSettings {
  constructor({storage = null} = {}) {
    this.storage = storage;
    this.value = Object.freeze(readSoundSettings(storage));
    this.watchers = new Set();
  }

  // Change some of it. Everyone watching hears of it at once, inside this call, so a press that
  // switches sound on is still the press the browser lets sound start from.
  set(change = {}) {
    const next = soundSettings({...this.value, ...change});
    const changed = Object.keys(next).filter(key => next[key] !== this.value[key]);
    if (!changed.length) return this.value;
    this.value = Object.freeze(next);
    try {this.storage?.setItem(SETTINGS_KEY, JSON.stringify(next));} catch {/* not kept */}
    for (const watcher of [...this.watchers]) {
      try {watcher(this.value, changed);} catch {/* one listener's trouble is not the others' */}
    }
    return this.value;
  }

  // Called with (settings, changedKeys) on every change. Returns what stops it.
  watch(watcher) {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }
}

// The one set of the page: the same object for everyone who asks with the same document.
const pages = new WeakMap();
export function soundSettingsOf(document = globalThis.document, storage) {
  if (!document) return new SoundSettings({storage: storage ?? null});
  let settings = pages.get(document);
  if (!settings) {
    let kept = storage;
    if (kept === undefined) {try {kept = document.defaultView?.localStorage ?? null;} catch {kept = null;}}
    settings = new SoundSettings({storage: kept});
    pages.set(document, settings);
  }
  return settings;
}

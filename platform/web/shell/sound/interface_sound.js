// The sounds of the interface itself: a press, a switch, a window, an answer, a finished job.
// One place plays them for every domain, so the same button sounds the same everywhere
// (2026-12-09 sound plan: one timbre, one scale, and few of them). What a tone is made of is
// /visualization/sound_cues.js; this owns when one may be heard.
//
// No AudioContext is made until the viewer has pressed something, and none of the scene sound
// (aircraft, wind, the field) passes through here: each domain starts its own.
import {CUE_EVENT, MUTE_EVENT} from './cue.js';
import {pressCue, toggleCue, toggleState} from './press_cues.js';
import {interfaceGain} from './sound_settings.js';

export const DUCK_EVENT = 'aerodt:sound-duck';
export const LEVEL_KEY = 'aerodt.sound.interface.v1';
export const DEFAULT_LEVEL = .7;
// The whole-sound switch of the map (domains/uam/audio); switched off there, off everywhere.
const WHOLE_KEY = 'aerodt.sound.enabled.v1';
// The names used before the plan. Manual flight still sends these.
const FORMER = Object.freeze({click: 'ui.tick', request: 'ntf.send', received: 'ntf.receive', error: 'ntf.error'});
const LADDER = [1, 2, 4, 6, 8, 10];
const PICKS = new Set(['vertiport', 'aircraft', 'route']);
// Camera moves and entrances are motion: a viewer who asked for less motion hears none of them.
const MOTION = new Set(['trn.enter', 'trn.leave', 'trn.fly']);
// Loading covers and the home chooser are dialogs too, and open with no sound of their own.
const QUIET_DIALOGS = new Set(['home', 'loading', 'operations-loading']);
const ONE_ACTION_MS = 150;
// A window is heard opening or closing when the viewer has just asked for it. One the page moves
// by itself (stowed for a cockpit, restored at start) says nothing.
const ASKED_MS = 1500;
// Picking something on the map is heard as the pick. The card or panel that the pick then brings up
// (after it has read its data, so well past the hundred and fifty milliseconds above) adds nothing.
const PICK_COVERS_MS = 1500;
const BURST_MS = 2000;
const BURST_COUNT = 5;
const IDLE_SLEEP_MS = 4000;
const MOST_AT_ONCE = Object.freeze({ui: 2, ntf: 2, trn: 1});
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const family = kind => kind.slice(0, kind.indexOf('.'));
const isPicture = target => target?.tagName === 'CANVAS';
const DRAG_PX = 5;   // from here on the map takes a press for a drag (Cesium's own tolerance of a click)
const REST_MS = 2000;   // by then a map that was let go of has come to rest

// How soon the same sound may be heard again, in milliseconds.
export function repeatGap(kind) {
  if (kind.startsWith('ui.')) return 90;
  if (kind === 'ntf.done') return 10000;
  if (kind === 'ntf.send' || kind === 'ntf.receive') return 250;
  if (kind === 'ntf.ready' || kind === 'ntf.start' || kind === 'ntf.end') return 1000;
  if (kind.startsWith('ntf.')) return 4000;
  return 400;
}

export class InterfaceSound {
  // `cues` is the module that draws the tones: {renderCue(id, options) -> Float32Array}.
  // `settings` is the page's one set of sound settings (sound_settings.js): with it the level and the
  // on and off are that set's, and nothing is kept here. Without it this keeps its own level, as before.
  constructor({document = globalThis.document, window = globalThis.window, storage, cues, createContext,
    clock = () => globalThis.performance.now(), random = Math.random, settings = null} = {}) {
    Object.assign(this, {document, window, cues, clock, random, settings});
    this.createContext = createContext ?? (() => new (window.AudioContext ?? window.webkitAudioContext)({latencyHint: 'interactive'}));
    try {this.storage = storage ?? window?.localStorage ?? null;} catch {this.storage = null;}
    this.level = DEFAULT_LEVEL;
    this.mutes = new Set();
    this.context = this.bus = null;
    this.buffers = new Map();
    this.last = new Map();
    this.recent = new Map();
    this.lastAny = this.lastAsked = this.lastPick = -Infinity;
    this.active = {ui: 0, ntf: 0, trn: 0};
    this.started = this.destroyed = this.dragged = false;
    this.pressed = null;
    if (settings) {
      this.level = settings.value.interface;
      this.stopWatching = settings.watch(() => this.followSettings());
      return;
    }
    try {
      const saved = JSON.parse(this.storage?.getItem(LEVEL_KEY) ?? 'null');
      if (Number.isFinite(saved?.level)) this.level = clamp(saved.level, 0, 1);
    } catch {/* a private window starts from the default */}
    try {if (this.storage?.getItem(WHOLE_KEY) === 'false') this.mutes.add('all');} catch {/* as above */}
  }

  get silent() {
    return this.mutes.size > 0 || this.level <= 0 || Boolean(this.settings && (!this.settings.value.enabled || this.settings.value.master <= 0));
  }

  // What the bus is set to: the level against the level the tones were drawn for, and with one set of
  // settings the overall level too.
  get gain() {return this.settings ? interfaceGain(this.settings.value) : this.level / DEFAULT_LEVEL;}

  followSettings() {
    this.level = this.settings.value.interface;
    if (this.bus) this.bus.gain.setTargetAtTime(this.gain, this.context.currentTime, .03);
    if (this.silent) this.sleep();
    this.paintLevel();
  }

  start() {
    if (this.started || this.destroyed) return this;
    this.started = true;
    const d = this.document;
    this.listeners = [
      ['pointerdown', event => {
        if (!event.isTrusted) return;
        this.lastAsked = this.clock();
        // Opening the device holds the page for 55 ms and more. A press on a picture is mostly the start of a drag,
        // which makes no sound and would begin with that stall: there it is opened when the press ends where it began.
        this.pressed = isPicture(event.target) ? {x: event.clientX, y: event.clientY} : null;
        clearTimeout(this.restTimer);
        if (this.context || !this.pressed) this.wake();
      }, true],
      // The map answers what was picked with this event, before the click: the sound of the first pick needs the device.
      // After a drag, which the browser ends with a click as well, it is opened once the map rests: a warning that
      // comes later is to be heard.
      ['pointerup', event => {
        if (!event.isTrusted || !this.pressed || this.context) return;
        this.dragged = Math.hypot(event.clientX - this.pressed.x, event.clientY - this.pressed.y) >= DRAG_PX;
        if (!this.dragged) this.wake();
        else {this.restTimer = setTimeout(() => this.wake(), REST_MS); this.restTimer?.unref?.();}
      }, true],
      ['keydown', event => {
        if (!event.isTrusted || event.repeat) return;
        this.lastAsked = this.clock();
        if (event.key === 'Enter' || event.key === ' ') this.wake();
      }, true],
      ['click', event => this.press(event), true],
      ['toggle', event => this.windowToggled(event), true],
      [CUE_EVENT, event => {this.cue(event.detail?.kind, event.detail ?? {});}, false],
      [MUTE_EVENT, event => this.setMuted(event.detail?.source ?? 'all', event.detail?.muted), false],
      ['visibilitychange', () => {if (d.hidden) this.sleep();}, false],
    ];
    for (const [type, listener, capture] of this.listeners) d.addEventListener(type, listener, capture);
    this.bindLevel();
    return this;
  }

  // The level slider, where the page has one (#sound-interface); the settings windows mirror it.
  bindLevel() {
    const slider = this.slider = this.document.getElementById?.('sound-interface') ?? null;
    this.output = this.document.getElementById?.('sound-interface-value') ?? null;
    if (!slider) return;
    slider.oninput = () => this.setLevel(Number(slider.value) / 100);
    this.paintLevel();
  }

  paintLevel() {
    const percent = String(Math.round(this.level * 100));
    if (this.slider && this.slider.value !== percent) this.slider.value = percent;
    if (this.output) this.output.textContent = percent + '%';
  }

  setLevel(value) {
    if (!Number.isFinite(value)) return;
    if (this.settings) {this.settings.set({interface: clamp(value, 0, 1)}); return;}
    this.level = clamp(value, 0, 1);
    try {this.storage?.setItem(LEVEL_KEY, JSON.stringify({level: this.level}));} catch {/* not kept */}
    if (this.bus) this.bus.gain.setTargetAtTime(this.level / DEFAULT_LEVEL, this.context.currentTime, .03);
    this.paintLevel();
  }

  setMuted(source, muted) {
    if (muted) this.mutes.add(source); else this.mutes.delete(source);
    if (this.silent) this.sleep();
  }

  // Called from a press, from an activation key and at rest after a drag: the only place the audio device is opened.
  wake() {
    if (this.silent || this.destroyed || this.document.hidden) return false;
    if (!this.context) {
      try {
        this.context = this.createContext();
        this.bus = this.context.createGain();
        this.bus.gain.value = this.gain;
        this.bus.connect(this.context.destination);
      } catch {
        // No audio device, or the browser refused: the interface stays silent.
        this.context = this.bus = null;
        return false;
      }
    }
    if (this.context.state === 'suspended' || this.context.state === 'interrupted') void this.context.resume?.()?.catch?.(() => {});
    this.sleepLater();
    return true;
  }

  sleep() {
    clearTimeout(this.sleepTimer);
    this.sleepTimer = null;
    if (this.context?.state === 'running') void this.context.suspend?.()?.catch?.(() => {});
  }

  // An idle interface holds no audio device open; the next press wakes it before its click arrives.
  sleepLater() {
    clearTimeout(this.sleepTimer);
    this.sleepTimer = setTimeout(() => {
      if (this.active.ui || this.active.ntf || this.active.trn) this.sleepLater(); else this.sleep();
    }, IDLE_SLEEP_MS);
    this.sleepTimer?.unref?.();
  }

  press(event) {
    if (!event.isTrusted || event.button > 0 || this.silent) return;
    // Touch and accessibility activation can deliver a trusted click without
    // pointerdown. The click is also a chance to resume after an iOS interruption.
    this.lastAsked = this.clock();
    if (this.context ? this.context.state !== 'running' : !this.dragged || !isPicture(event.target)) this.wake();
    const found = pressCue(event.target, this.document);
    if (!found) return;
    if (found.kind) {this.cue(found.kind, found.detail); return;}
    if (found.disclosure) {
      // A summary toggles after the click, unless its handler cancelled it.
      const prior = found.disclosure.open, at = this.clock();
      const timer = setTimeout(() => {
        if (this.lastAny < at && prior !== found.disclosure.open)
          this.cue(found.disclosure.open ? 'ui.on' : 'ui.off', {gainDb: -5});
      }, 0);
      timer?.unref?.();
      return;
    }
    // What a switch sounds like depends on what the press did to it, known once its handler has run.
    const before = toggleState(found.toggle), lit = found.others.filter(node => toggleState(node) === true);
    const pressedAt = this.clock();
    const timer = setTimeout(() => {
      // The control's own handler has run. If it already said something for this press (leaving
      // a seat, starting a day), that was the sound of the action and the switch adds nothing.
      if (this.lastAny >= pressedAt) return;
      const kind = toggleCue(before, toggleState(found.toggle), lit.some(node => toggleState(node) !== true));
      if (kind) this.cue(kind);
    }, 0);
    timer?.unref?.();
  }

  // Every <dialog> on the page opens and closes through here, whoever owns it.
  windowToggled(event) {
    const node = event.target;
    if (String(node?.tagName).toUpperCase() !== 'DIALOG' || QUIET_DIALOGS.has(node.id) || node.closest?.('[data-sound="none"]')) return;
    if (event.newState === 'open') this.cue('ui.open', {reason: 'window'});
    else if (event.newState === 'closed') this.cue('ui.close', {reason: 'window'});
  }

  reducedMotion() {
    try {return Boolean(this.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);} catch {return false;}
  }

  // Play `name` if the rules allow it. True when it was heard.
  cue(name, detail = {}) {
    let kind = FORMER[name] ?? name;
    if (typeof kind !== 'string' || !kind.includes('.')) return false;
    if (this.silent || this.destroyed || !this.context || this.document.hidden) return false;
    // A job that was over at once is acknowledged, not celebrated.
    if (kind === 'ntf.done' && Number.isFinite(detail.elapsedMs) && detail.elapsedMs < 3000) kind = 'ui.on';
    const group = family(kind);
    if (!(group in MOST_AT_ONCE)) return false;
    if (MOTION.has(kind) && this.reducedMotion()) return false;
    if (kind === 'trn.fly' && Number.isFinite(detail.distanceM) && detail.distanceM < 500) return false;
    const now = this.clock();
    if (detail.reason === 'window' && now - this.lastAsked > ASKED_MS) return false;
    if (detail.reason === 'window' && kind === 'ui.open' && now - this.lastPick < PICK_COVERS_MS) return false;
    if (now - (this.last.get(kind) ?? -Infinity) < repeatGap(kind)) return false;
    // One action, one sound: a window that opens because of a press just heard says nothing more.
    if ((kind === 'ui.open' || kind === 'ui.close') && now - this.lastAny < ONE_ACTION_MS) return false;
    // A studio and its flight can both finish opening in the same frame.
    if ((kind === 'ntf.ready' && now - (this.last.get('trn.enter') ?? -Infinity) < ONE_ACTION_MS) ||
        (kind === 'trn.enter' && now - (this.last.get('ntf.ready') ?? -Infinity) < ONE_ACTION_MS)) return false;
    if (this.active[group] >= MOST_AT_ONCE[group]) return false;

    const options = {};
    if (kind === 'ui.pick') options.variant = PICKS.has(detail.variant) ? detail.variant : 'vertiport';
    if (kind === 'ui.step') {
      const place = Number.isFinite(detail.index) ? detail.index : LADDER.indexOf(detail.step);
      options.step = LADDER[clamp(Math.round(place), 0, LADDER.length - 1)];
    }
    if (kind === 'trn.enter' && detail.variant === 'long') options.variant = 'long';
    if (kind === 'trn.seat' && detail.variant === 'out') options.variant = 'out';
    if (kind === 'trn.fly') {
      options.duration = Math.round(clamp(Number.isFinite(detail.duration) ? detail.duration : 1.5, .6, 3) * 10) / 10;
      if (Number.isFinite(detail.distanceM)) options.distanceM = Math.round(clamp(detail.distanceM, 500, 5000) / 500) * 500;
    }

    const heard = (this.recent.get(kind) ?? []).filter(at => now - at < BURST_MS);
    let gainDb = Number.isFinite(detail.gainDb) ? clamp(detail.gainDb, -30, 6) : 0, pitch = 0;
    // The same sound again so soon is never quite the same sound.
    if (heard.length) {
      pitch = (this.random() * 2 - 1) * .15;
      gainDb += this.random() * 2 - 1;
    }
    if (group === 'ui' && heard.length >= BURST_COUNT) gainDb -= 6;
    heard.push(now);
    this.recent.set(kind, heard);
    this.last.set(kind, now);
    this.lastAny = now;
    if (kind === 'ui.pick') this.lastPick = now;

    try {this.play(kind, options, {gainDb, pitch, pan: detail.pan});} catch {return false;}
    // A warning is heard over the scene: whoever plays the scene lowers it for a moment.
    if (kind === 'ntf.warning' || kind === 'ntf.caution') {
      const Event = this.window?.CustomEvent ?? globalThis.CustomEvent;
      if (Event) this.document.dispatchEvent(new Event(DUCK_EVENT, {detail: {db: kind === 'ntf.warning' ? -6 : -3, seconds: .8}}));
    }
    return true;
  }

  buffer(kind, options) {
    const c = this.context, key = kind + JSON.stringify(options);
    let buffer = this.buffers.get(key);
    if (!buffer) {
      const data = this.cues.renderCue(kind, {...options, sampleRate: c.sampleRate});
      buffer = c.createBuffer(1, data.length, c.sampleRate);
      buffer.copyToChannel(data, 0);
      // Camera moves come in many lengths; the store is small and simply starts again when full.
      if (this.buffers.size >= 64) this.buffers.clear();
      this.buffers.set(key, buffer);
    }
    return buffer;
  }

  play(kind, options, {gainDb = 0, pitch = 0, pan} = {}) {
    const c = this.context, group = family(kind);
    if (c.state === 'suspended' || c.state === 'interrupted') void c.resume?.()?.catch?.(() => {});
    const source = c.createBufferSource(), gain = c.createGain();
    source.buffer = this.buffer(kind, options);
    source.playbackRate.value = 2 ** (pitch / 12);
    gain.gain.value = 10 ** (gainDb / 20);
    let tail = gain;
    // Something picked on the map is heard a little toward the side it is on.
    if (kind === 'ui.pick' && Number.isFinite(pan) && typeof c.createStereoPanner === 'function') {
      tail = c.createStereoPanner();
      tail.pan.value = clamp(pan, -.3, .3);
      gain.gain.value *= Math.SQRT2;
      gain.connect(tail);
    }
    source.connect(gain);
    tail.connect(this.bus);
    this.active[group]++;
    source.onended = () => {
      this.active[group] = Math.max(0, this.active[group] - 1);
      source.disconnect();
      gain.disconnect();
      if (tail !== gain) tail.disconnect();
    };
    source.start();
    this.sleepLater();
  }

  destroy() {
    this.destroyed = true;
    this.stopWatching?.();
    clearTimeout(this.sleepTimer);
    clearTimeout(this.restTimer);
    for (const [type, listener, capture] of this.listeners ?? []) this.document.removeEventListener(type, listener, capture);
    this.listeners = [];
    if (this.slider) this.slider.oninput = null;
    try {this.bus?.disconnect();} catch {/* already gone */}
    void this.context?.close?.()?.catch?.(() => {});
    this.context = this.bus = null;
    this.buffers.clear();
  }
}

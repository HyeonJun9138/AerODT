// What the map's frames did on one viewing computer, recorded for a stretch and handed over as a JSON file.
//
// Per frame: the browser's frame stamp (document.timeline.currentTime) and the moment of reading
// (performance.now()) where the frame began, at preRender and at postRender; the time the frame showed
// (frame_clock.js); the display cursor (time, newest state, rate, reserve, remembered hold); and the followed
// aircraft's drawn step. Per message: when it was applied, its state time, sequence, rate and size. Only a page
// opened with ?diagnostics creates one (app.js); nothing here runs otherwise, and stopping puts every hook back.
import {saveFile} from './view_capture.js';

export const FRAME_COLUMNS = ['begin_stamp', 'begin_ms', 'pre_stamp', 'pre_ms', 'post_stamp', 'post_ms', 'shown_ms',
  'cursor_s', 'newest_s', 'rate', 'reserve_s', 'hold_s', 'state_s', 'clock_rate', 'followed', 'step_m', 'drawn_s'];
export const MESSAGE_COLUMNS = ['at_ms', 'state_s', 'sequence', 'clock_rate', 'entities', 'accepted'];

const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;

export class FrameCapture {
  constructor(globe, {now = () => performance.now(), stamp = () => globalThis.document?.timeline?.currentTime,
    save = null, clock = () => new Date()} = {}) {
    Object.assign(this, {globe, now, stamp, clock});
    this.save = save ?? ((text, name) => {
      const url = URL.createObjectURL(new Blob([text], {type: 'application/json'}));
      saveFile(url, name); setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    this.active = false; this.done = null;
  }
  // Records for `seconds`, then saves the file. Resolves with the record (null if one was already running).
  start(seconds = 60) {
    if (this.active) return Promise.resolve(null);
    const scene = this.globe.viewer.scene, samples = this.globe.entityScene.samples, capture = this;
    this.frames = []; this.messages = []; this.current = null; this.last = null;
    this.startedAt = this.clock(); this.until = this.now() + seconds * 1000; this.seconds = seconds; this.active = true;
    const begin = scene.initializeFrame;
    const wrapped = function (...args) {capture.begin(); return begin.apply(this, args);};
    scene.initializeFrame = wrapped;
    const removePre = scene.preRender.addEventListener(() => this.mark('pre'));
    const removePost = scene.postRender.addEventListener(() => this.end());
    const replace = samples.replace;
    samples.replace = function (snapshot, receivedMs) {
      const accepted = replace.call(this, snapshot, receivedMs);
      capture.message(snapshot, receivedMs, accepted);
      return accepted;
    };
    this.release = () => {
      if (scene.initializeFrame === wrapped) scene.initializeFrame = begin;
      removePre?.(); removePost?.();
      if (Object.hasOwn(samples, 'replace')) delete samples.replace;
    };
    return new Promise(resolve => {this.resolve = resolve;});
  }
  begin() {this.current = {begin: [finite(this.stamp()), this.now()]};}
  mark(name) {if (this.current) this.current[name] = [finite(this.stamp()), this.now()];}
  end() {
    const frame = this.current; this.current = null;
    if (!this.active || !frame) return;
    frame.post = [finite(this.stamp()), this.now()];
    const g = this.globe, samples = g.entityScene.samples, p = samples?.playback;
    // The single-flight follow rides on flightAnchor; a tracked scenario aircraft is drawn at its item's position.
    const id = (g.tracking || g.approaching) && g.selected ? g.selected : g.flightAnchor ? 'single-flight' : null;
    const at = id === 'single-flight' ? g.flightAnchor : id ? g.items?.get(id)?.position : null;
    const position = at ? [at.x, at.y, at.z] : null;
    const step = position && this.last?.id === id ? Math.hypot(position[0] - this.last.position[0],
      position[1] - this.last.position[1], position[2] - this.last.position[2]) : null;
    this.last = position ? {id, position} : null;
    this.frames.push([frame.begin[0], frame.begin[1], frame.pre?.[0] ?? null, frame.pre?.[1] ?? null, frame.post[0], frame.post[1],
      finite(g.frameClock?.time), finite(p?.time), finite(p?.latest), finite(p?.rate), finite(p?.delayS), finite(p?.pause),
      finite(samples?.stateTime), finite(samples?.clockRate), id, step, id && id !== 'single-flight' ? finite(samples?.renderTime?.(id)) : null]);
    if (frame.post[1] >= this.until) this.stop();
  }
  message(snapshot, receivedMs, accepted) {
    if (!this.active) return;
    this.messages.push([receivedMs, finite(snapshot?.state_time), finite(snapshot?.sequence), finite(snapshot?.clock_rate),
      Array.isArray(snapshot?.entities) ? snapshot.entities.length : null, Boolean(accepted)]);
  }
  // Stops recording, puts the hooks back and saves the file unless `save` is false. Returns the record.
  stop(save = true) {
    if (!this.active) return null;
    this.active = false; this.release?.(); this.release = null;
    const started = this.startedAt, nav = globalThis.navigator, view = globalThis.window;
    const record = {schema_version: 1, kind: 'aerodt_frame_capture', started: started.toISOString(), seconds: this.seconds,
      user_agent: nav?.userAgent ?? null, device_pixel_ratio: view?.devicePixelRatio ?? null,
      screen: view?.screen ? {width: view.screen.width, height: view.screen.height} : null,
      frame_columns: FRAME_COLUMNS, frames: this.frames, message_columns: MESSAGE_COLUMNS, messages: this.messages};
    if (save) this.save(JSON.stringify(record), `aerodt-frames-${started.toISOString().replace(/[:.]/g, '-')}.json`);
    this.resolve?.(record); this.resolve = null;
    return record;
  }
}

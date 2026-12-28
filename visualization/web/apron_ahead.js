// A deck's picture, painted before it is needed and away from the thread that draws the map.
//
// A deck at map resolution is 50 to 70 ms of painting on a fast desktop and several times that on an office computer or
// a phone, all of it in one frame when a vertiport comes into range. A vertiport is prepared a kilometre before its
// deck can be seen, so there is time: the same painter (vertiport_paint.js) runs in the worker the close deck already
// uses, and what comes back is put where every other painting is kept. Whoever asks for that deck then finds it done.
//
// One painting at a time, and of those still waiting only the one asked for last: the camera has moved on since the
// others were wanted. Where the browser cannot paint in a worker, or one fails, `ready` answers yes and the deck is
// painted on the spot as before.
import {apronKey, heldApron, holdApron} from './vertiport_paint.js';

// A worker without work is let go after this long.
export const APRON_IDLE_MS = 20000;
// So many times is one painting asked after, once a frame, before its worker counts as late: a script that hangs on the
// line reports no fault. Until it answers, whoever needs a deck paints it. Asks and not seconds, because a hidden page
// draws no frames.
export const APRON_PATIENCE = 150;
const workersPaint = () => typeof Worker === 'function' && typeof OffscreenCanvas === 'function'
  && typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function';

export class ApronAhead {
  // `createCanvas(width, height)` makes the canvas the picture ends on, `arrived()` hears that one is there.
  constructor({createCanvas, arrived = () => {}, able = workersPaint(),
    create = () => new Worker(new URL('./apron_worker.js', import.meta.url), {type: 'module'})} = {}) {
    Object.assign(this, {createCanvas, arrived, able, create});
    this.keys = new WeakMap();
    this.waiting = null; this.running = null; this.worker = null; this.idle = null;
  }
  // Whether this design's picture can be used now, and with `ask` that it be painted if not. Asked every frame while
  // the answer is no, so what a layout shows is read into a key once per layout and name.
  ready(layout, name = '', options = {}, ask = true) {
    if (!this.able || !layout) return true;
    let held = this.keys.get(layout);
    if (!held || held.name !== name) this.keys.set(layout, held = {name, key: apronKey(layout, name, options)});
    const {key} = held;
    if (key === null || heldApron(key)) return true;
    if (!ask) return false;
    if (this.running && ++this.running.asked > APRON_PATIENCE) return true;
    if (this.running?.key !== key) this.waiting = {key, layout, name, options, asked: 0};
    this.next();
    // The worker may just have been refused.
    return !this.able;
  }
  next() {
    if (this.running || !this.waiting) return;
    const job = this.waiting;
    this.waiting = null;
    clearTimeout(this.idle);
    try {
      if (!this.worker) {
        this.worker = this.create();
        this.worker.onmessage = ({data}) => this.painted(data);
        this.worker.onerror = event => {event.preventDefault?.(); this.fail();};
      }
      this.running = job;
      this.worker.postMessage({picture: true, layout: job.layout, name: job.name, options: job.options});
    } catch {this.fail();}
  }
  painted({painted, bitmap, error} = {}) {
    const job = this.running;
    if (!job) {bitmap?.close?.(); return;}
    this.running = null;
    if (error || !bitmap) {this.fail(); return;}
    try {
      const canvas = this.createCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      holdApron(job.key, {canvas, ...painted});
    } catch {this.fail(); return;}
    finally {bitmap.close?.();}
    if (this.waiting) this.next();
    else {this.idle = setTimeout(() => this.release(), APRON_IDLE_MS); this.idle?.unref?.();}
    this.arrived();
  }
  release() {
    clearTimeout(this.idle);
    this.worker?.terminate();
    this.worker = this.running = this.waiting = null;
  }
  // Not tried again: from here on each deck is painted by whoever needs it.
  fail() {this.able = false; this.release(); this.arrived();}
  destroy() {this.able = false; this.release();}
}

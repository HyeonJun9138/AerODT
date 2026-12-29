// The meshes of a vertiport, asked for before they are needed and made away from the thread that draws the map.
//
// A building with its forecourt is 60,000 to 90,000 corners and a deck's kit as many again: 100 to 300 ms of arithmetic
// on a fast desktop, which used to be cut into steps between the frames of whoever was moving the map. A vertiport is
// prepared a kilometre before it can be seen, so there is time to do it elsewhere. One worker, one mesh at a time, the
// latest wish first where it is the nearer one (`sooner`).
//
// Where there is no worker, or one fails, `able` is false and the meshes are made in the page in steps as before.

// A worker without work is let go after this long.
export const MESH_IDLE_MS = 20000;
// So long may one mesh take before its worker counts as lost.
export const MESH_PATIENCE_MS = 30000;

export class MeshAhead {
  constructor({able = typeof Worker === 'function', arrived = () => {},
    create = () => new Worker(new URL('./vertiport_mesh_worker.js', import.meta.url), {type: 'module'}),
    setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id)} = {}) {
    Object.assign(this, {able, arrived, create, setTimer, clearTimer});
    this.waiting = []; this.running = null; this.worker = null; this.idle = null; this.late = null;
  }
  get busy() {return this.waiting.length + (this.running ? 1 : 0);}
  /** `done(made)` hears the mesh, or undefined where it has to be made in the page. Answers a wish that can be dropped. */
  ask(job, done, {sooner = false} = {}) {
    const wish = {job, done, drop: () => {wish.dropped = true; this.waiting = this.waiting.filter(other => other !== wish);}};
    if (!this.able) {done(undefined); return wish;}
    if (sooner) this.waiting.unshift(wish); else this.waiting.push(wish);
    this.next();
    return wish;
  }
  next() {
    if (this.running || !this.waiting.length) return;
    this.clearTimer(this.idle);
    try {
      if (!this.worker) {
        this.worker = this.create();
        this.worker.onmessage = ({data}) => this.heard(data);
        this.worker.onerror = event => {event.preventDefault?.(); this.fail(event.message);};
      }
      const wish = this.running = this.waiting.shift();
      this.late = this.setTimer(() => this.fail('no answer'), MESH_PATIENCE_MS);
      this.worker.postMessage(wish.job);
    } catch (error) {this.fail(error);}
  }
  heard({made, error} = {}) {
    const wish = this.running;
    if (!wish) return;
    if (error) {this.fail(error); return;}
    this.clearTimer(this.late);
    this.running = null;
    if (!wish.dropped) wish.done(made);
    if (this.waiting.length) this.next();
    else {this.idle = this.setTimer(() => this.release(), MESH_IDLE_MS); this.idle?.unref?.();}
    this.arrived();
  }
  release() {
    this.clearTimer(this.idle); this.clearTimer(this.late);
    this.worker?.terminate();
    this.worker = null;
  }
  // Not tried again: from here on the page makes them itself, those already asked for included.
  fail(error) {
    if (!this.able) return;
    this.able = false; console.warn('Vertiport meshes are made in the page', error);
    const left = [...(this.running ? [this.running] : []), ...this.waiting];
    this.running = null; this.waiting = []; this.release();
    for (const wish of left) if (!wish.dropped) wish.done(undefined);
    this.arrived();
  }
  destroy() {this.able = false; this.waiting = []; this.running = null; this.release();}
}

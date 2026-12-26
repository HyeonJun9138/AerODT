// GPS 끊김 시험 (2026-12-13): from the moment GPS is lost (the flight window's `GPS 끊김`), where the down lens's
// pictures put the aircraft. Each exposure the cameras take is offered (urban_flight.js onDownLens); about eight a
// second, one at a time, its down lens picture goes with the aircraft's attitude and height (which an aircraft has
// without GPS) to the server's visual position fix (/api/v1/drone/urban/visual-fix,
// intelligence/inference/drone/visual_fix_view.py), and, for the simulated inertial unit and the error shown, where the
// aircraft truly is. The answer is where the pictures put it (site metres), how widely the filter is spread, and how
// far that is from the truth: the map draws it as a ring (visual_fix_mark.js) and the flight window says the error.
// The filter starts where GPS last had the aircraft: at the first exposure at least `LOWEST_M` up after it is lost.
import {workspaceUrl} from '../../../../../platform/web/shell/simulation_workspace.js';
const PERIOD_MS = 120;
const LOWEST_M = 3;
// A first picture waits for the server's worker to start (its matchers and maps, about 3 s with a GPU).
const FIRST_TIMEOUT_MS = 95000, TIMEOUT_MS = 6000;
// After the server says it has no visual fix, it is asked again this much later.
const RETRY_MS = 15000;

export class VisualFixLink {
  // `session`: the flight page's (or a function giving it: each flight has its own); `launch`: the site north and
  // east of the course's launch point, from which the flight's north and east are measured; `onChange(shown)` hears
  // every change worth showing.
  constructor({session, launch = [0, 0], onChange = null, worker = null}) {
    this.session = typeof session === 'function' ? session : () => session;this.launch = launch;this.onChange = onChange;
    this.on = false;this.episode = 0;this.busy = false;this.sentAt = -Infinity;this.result = null;
    this.status = 'off';this.detail = '';this.started = false;this.lastTime = null;this.retryAt = 0;
    this.makeWorker = worker ?? (() => new Worker(workspaceUrl(new URL('./visual_fix_worker.js', import.meta.url)), {type: 'module'}));
    this.waiting = new Map();this.ids = 0;
  }
  // GPS is lost (true) or back (false).
  set(on) {
    on = Boolean(on);
    if (on === this.on) return;
    if (this.on) this.end();
    this.on = on;this.episode++;this.started = false;this.lastTime = null;this.result = null;this.detail = '';
    this.status = on ? 'waiting' : 'off';
    this.tell();
  }
  // A new flight in the same windows: GPS, if lost, is lost again from where the new flight is.
  restart() {
    if (!this.on) return;
    this.end();this.episode++;this.started = false;this.lastTime = null;this.result = null;this.status = 'waiting';
    this.tell();
  }
  // At every exposure: `take()` gives the down lens's picture of it (an ImageBitmap promise), taken only when sent.
  offer(state, take) {
    if (!this.on || this.busy || !state || state.paused || !(state.altitude_m >= LOWEST_M)) return;
    const now = performance.now();
    if (this.status === 'unavailable' && now < this.retryAt) return;
    if (now - this.sentAt < PERIOD_MS) return;
    // The flight's clock went back: another flight. GPS is lost again from where that one is.
    if (this.lastTime != null && state.time_s < this.lastTime - .5) this.restart();
    else if (this.lastTime != null && state.time_s <= this.lastTime) return;
    const values = [state.time_s, state.north_m, state.east_m, state.altitude_m, state.heading_deg];
    if (!values.every(Number.isFinite)) return;
    let picture;
    try {picture = take();} catch {picture = null;}
    if (!picture) return;
    this.busy = true;this.sentAt = now;
    void this.send(state, picture).finally(() => {this.busy = false;});
  }
  async send(state, picture) {
    const episode = this.episode, start = !this.started;
    let bitmap = null;
    try {
      bitmap = await picture;
      if (episode !== this.episode || !this.on) return;
      const [north, east] = this.launch;
      // The server keeps a filter per flight and per loss of GPS in it.
      if (start) this.key = String(this.session() ?? 'flight') + '-' + episode;
      const query = {session: this.key, time_s: state.time_s.toFixed(3),
        heading_deg: state.heading_deg.toFixed(3), pitch_deg: (state.pitch_deg ?? 0).toFixed(3),
        roll_deg: (state.roll_deg ?? 0).toFixed(3), altitude_m: state.altitude_m.toFixed(3),
        north_m: (north + state.north_m).toFixed(3), east_m: (east + state.east_m).toFixed(3), ...(start ? {start: '1'} : {})};
      if (start && this.status !== 'starting') {this.status = 'starting';this.tell();}
      const answer = await this.post(bitmap, query, start ? FIRST_TIMEOUT_MS : TIMEOUT_MS);
      bitmap = null;
      if (episode !== this.episode || !this.on) return;
      if (answer.status === 200) {
        this.started = true;this.lastTime = state.time_s;this.status = 'running';this.detail = '';
        this.result = {...answer.result, time_s: state.time_s};
        this.tell();
      } else if (answer.status === 503 || answer.status === 404 || answer.status === 0 && start) {
        // No worker (none installed, or it failed to start): said once, asked again later.
        this.status = 'unavailable';this.detail = answer.detail;this.retryAt = performance.now() + RETRY_MS;
        this.started = false;this.tell();
      } else if (answer.status === 422 && !start) {
        // The server no longer knows this flight's filter: it starts again from here.
        this.started = false;
      }
    } finally {
      bitmap?.close?.();
    }
  }
  post(picture, query, timeoutMs) {
    this.worker ??= this.makeWorker();
    if (!this.worker.onmessage) this.worker.onmessage = ({data}) => {
      const resolve = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      resolve?.(data);
    };
    const id = ++this.ids;
    return new Promise(resolve => {
      this.waiting.set(id, resolve);
      this.worker.postMessage({id, picture, query, timeoutMs}, [picture]);
    });
  }
  // What the flight window and the map show: null while GPS works.
  shown() {
    if (!this.on) return null;
    const r = this.result;
    return {status: this.status, detail: this.detail,
      ...(r ? {time_s: r.time_s, seconds: r.seconds, error_m: r.error_m, spread_m: r.spread_m, offset_m: r.offset_m,
        inertial_error_m: r.inertial_error_m, odometry_error_m: r.odometry_error_m, peak: r.peak, matched: r.matched,
        searched: r.searched, gated: r.gated} : {})};
  }
  tell() {this.onChange?.(this.shown());}
  // The server lets this flight's filter go.
  end() {
    if (!this.started) return;
    this.started = false;
    void fetch('/api/v1/drone/urban/visual-fix?' + new URLSearchParams({session: this.key}),
      {method: 'DELETE', cache: 'no-store'}).catch(() => {});
  }
  dispose() {
    this.set(false);
    this.worker?.terminate();this.worker = null;
    for (const resolve of this.waiting.values()) resolve({status: 0, detail: 'closed'});
    this.waiting.clear();
  }
}

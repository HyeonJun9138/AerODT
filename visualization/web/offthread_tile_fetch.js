// Runs the V-World building tile requests in a worker instead of on the main
// thread.
//
// Cesium requests every tile with an XMLHttpRequest on the main thread, and
// Blink handles an XHR's response there too: each chunk of the body as it
// arrives, the buffer it is appended to, the ArrayBuffer copied out of it at
// the end, and starting the request in the first place. For the V-World city
// that is hundreds of b3dm bodies of 0.1-1 MB while the camera turns: in a
// Chrome trace of an 18 s cockpit turn over central Seoul (2026-09-23) the
// response plumbing alone took 2.3 s of the main thread, 5 ms of each frame,
// and most in the frames that were already slow because tiles were landing.
//
// In a worker the same fetch costs the main thread one message per tile with
// the body transferred, not copied. Cesium's request scheduling, priorities,
// cancelling and retries are untouched: only the transport under
// Resource._Implementations.loadWithXhr changes, and only for GET requests of
// V-World 3D paths asking for an ArrayBuffer or text. Everything else, and
// everything after the worker fails, keeps Cesium's own XHR. Resource timings
// of the worker's requests are passed on for the streaming diagnostics.
// Display only; revalidate against the Cesium source when upgrading.
import {facadeQuery} from './vworld_compressed_textures.js';

export const VWORLD_TILE_PATH = '/api/visualization/vworld/3d/';
const TIMING_LIMIT = 64;

export function fetchTilesOffThread(C, {
  matches = url => url.includes(VWORLD_TILE_PATH),
  createWorker = () => new Worker(new URL('./tile_fetch_worker.js', import.meta.url)),
  base = globalThis.location?.href,
} = {}) {
  const implementations = C?.Resource?._Implementations, RequestErrorEvent = C?.RequestErrorEvent;
  if (!/^1\.143(?:\.0)?$/.test(C?.VERSION) || !implementations || typeof implementations.loadWithXhr !== 'function' || typeof RequestErrorEvent !== 'function') return null;
  if (implementations.aerodtOffThreadFetch) return implementations.aerodtOffThreadFetch;
  if (!Object.isExtensible(implementations) || !Object.getOwnPropertyDescriptor(implementations, 'loadWithXhr')?.writable) return null;
  const origin = base ? new URL(base).origin : null;
  let worker;
  try {worker = createWorker();} catch {return null;}
  if (!worker) return null;
  const original = implementations.loadWithXhr, pending = new Map(), timings = [], listeners = new Set();
  const watched = new Map();
  function fileKey(url) {
    if (!base || typeof url !== 'string' || !url.includes('.glb')) return;
    try {
      const file = new URL(url, base);
      if (file.origin === origin) return file.href;
    } catch { /* an address unknown to the page stays with Cesium */ }
  }
  const stats = {sent: 0, done: 0, aborted: 0, errors: 0, fallback: 0, failed: false, lastError: null};
  let serial = 0, released = false;
  const stop = () => {
    if (!worker) return;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate?.();
    worker = null;
  };
  const fail = () => {
    // A broken worker hands every request still waiting, and every later
    // one, to Cesium's own XHR.
    if (!worker) return;
    stats.failed = true;
    stop();
    for (const [id, entry] of pending) {
      const {url, responseType, headers, deferred} = entry;
      const settle = f => value => {if (pending.delete(id)) f(value);};
      const resolve = settle(value => deferred.resolve(value)), reject = settle(error => deferred.reject(error));
      try {
        entry.xhr = original.call(implementations, url, responseType, 'GET', undefined, headers, {resolve, reject}, undefined);
      } catch (error) {
        // A single bad XHR must not strand the requests behind it.
        reject(error);
      }
    }
  };
  const post = message => {
    try {worker.postMessage(message);} catch {fail();}
  };
  worker.onmessage = ({data}) => {
    const entry = pending.get(data?.id);
    if (!entry || stats.failed) return; // cancelled while in flight, or handed to XHR
    pending.delete(data.id);
    if (released && !pending.size) stop();
    if (data.timing) {
      timings.push(data.timing);
      if (timings.length > TIMING_LIMIT) timings.shift();
      for (const listener of listeners) {
        try {listener(data.timing);} catch { /* diagnostics cannot stop delivery */ }
      }
    }
    if (data.indexHit) stats.indexHits = (stats.indexHits ?? 0) + 1;
    stats.done++;
    if (data.error) {
      stats.errors++;
      stats.lastError = {status: data.status ?? null, network: Boolean(data.network), reason: data.reason ?? null, path: entry.url.split('?')[0].slice(-80)};
      entry.deferred.reject(data.network ? new RequestErrorEvent() : new RequestErrorEvent(data.status, data.body, data.headers));
    } else {
      entry.deferred.resolve(data.status === 204 ? undefined : data.body);
    }
  };
  worker.onerror = fail;
  worker.onmessageerror = fail;
  const load = function (url, responseType, method, data, headers, deferred, overrideMimeType) {
    if (released) return original.apply(this, arguments);
    const plain = (method ?? 'GET') === 'GET' && (data === undefined || data === null) && overrideMimeType === undefined &&
      (responseType === 'arraybuffer' || responseType === 'text');
    if (!plain || typeof url !== 'string' || !matches(url)) {
      const xhr = original.call(this, url, responseType, method, data, headers, deferred, overrideMimeType);
      // Observe the selected airframe on its own request. The cache,
      // scheduling, decoding and cancellation still belong to Cesium.
      if (watched.size && plain && responseType === 'arraybuffer') {
        const reports = watched.get(fileKey(url));
        if (reports) xhr?.addEventListener?.('progress', ({loaded, total, lengthComputable}) => {
          for (const report of reports) report({loaded, total: lengthComputable && total >= loaded ? total : 0});
        });
      }
      return xhr;
    }
    // Cesium inherits the root's local ground offset on every child. The
    // relay returns identical bytes for all offsets. Share that HTTP cache
    // entry, keeping the original Cesium resource for installVWorldLift.
    const request = new URL(url, base);
    if (request.origin === origin && request.pathname.startsWith(VWORLD_TILE_PATH)) request.searchParams.delete('lift');
    if (stats.failed) {
      stats.fallback++;
      return original.call(this, request.href, responseType, method, data, headers, deferred, overrideMimeType);
    }
    const id = ++serial, entry = {url: request.href, responseType, headers, deferred, xhr: null};
    pending.set(id, entry);
    stats.sent++;
    post({id, url: entry.url, responseType, headers: headers ? {...headers} : undefined});
    // Cesium cancels through this (request.cancelFunction); the scheduler
    // rejects the request itself.
    return {abort() {
      if (!pending.delete(id)) return;
      stats.aborted++;
      if (stats.failed) entry.xhr?.abort?.();
      else if (released && !pending.size) stop();
      else post({id, abort: true});
    }};
  };
  const handle = {
    watchBytes(url, report) {
      const key = fileKey(url);
      if (!key) return;
      const reports = watched.get(key) ?? new Set();
      watched.set(key, reports);
      reports.add(report);
      return () => {
        reports.delete(report);
        if (!reports.size && watched.get(key) === reports) watched.delete(key);
      };
    },
    prepareIndex(longitude, latitude, codec) {
      if (released || stats.failed || !Number.isFinite(longitude) || !Number.isFinite(latitude) ||
          Math.abs(longitude)>180 || Math.abs(latitude)>90) return;
      const cell = Math.round(longitude * 100) + '/' + Math.round(latitude * 100);
      const variant = codec === 'bc' || codec === 'astc' ? facadeQuery(codec) : 'v=7&codec=webp';
      post({index: '/api/visualization/vworld/3d-index/' + cell + '.json?' + variant});
    },
    stats() {return {...stats, pending: pending.size};},
    timings() {return timings.slice();},
    onTiming(listener) {listeners.add(listener); return () => listeners.delete(listener);},
    release() {
      if (released) return;
      released = true;
      listeners.clear();
      for (const reports of watched.values()) reports.clear();
      watched.clear();
      if (implementations.loadWithXhr === load) implementations.loadWithXhr = original;
      if (implementations.aerodtOffThreadFetch === handle) delete implementations.aerodtOffThreadFetch;
      // The last answer (or cancellation) closes the worker if it is still busy.
      if (!pending.size) stop();
    },
  };
  implementations.loadWithXhr = load;
  implementations.aerodtOffThreadFetch = handle;
  return handle;
}

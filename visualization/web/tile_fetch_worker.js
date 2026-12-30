// The map's V-World building tile requests, run off the main thread.
// Protocol (see offthread_tile_fetch.js):
//   in:  {id, url, responseType: 'arraybuffer'|'text', headers} | {id, abort: true}
//   out: {id, status, body, timing} | {id, status, error: true, body, headers, timing} | {id, error: true, network: true}
// The body of an ArrayBuffer response is transferred, not copied.
const controllers = new Map();

// Keep only the two most recent areas. A miss never waits for an index,
// and a new destination cancels any obsolete speculative request.
const indexes = new Map();
let preparing;
async function prepareIndex(path) {
  if (preparing?.path === path) return;
  preparing?.controller.abort();
  preparing = null;
  const cached = indexes.get(path);
  if (cached) {
    indexes.delete(path);
    if (cached.until > performance.now()) {
      // A return visit makes this one of the two most recent areas again.
      indexes.set(path, cached);
      return;
    }
  }
  const controller = new AbortController();
  preparing = {path, controller};
  try {
    const response = await fetch(path, {mode: 'same-origin', signal: controller.signal});
    if (response.status !== 200) return;
    const entries = await response.json();
    if (controller.signal.aborted || !entries || Object.keys(entries).length > 48) return;
    const age = Number(response.headers.get('age')) || 0;
    if (age >= 3600) return;
    indexes.set(path, {entries, until: performance.now() + (3600 - Math.max(0, age)) * 1000});
    if (indexes.size > 2) indexes.delete(indexes.keys().next().value);
  } catch {
    // Older servers and interrupted visits still use ordinary tile URLs.
  } finally {
    if (preparing?.controller === controller) preparing = null;
  }
}

function indexedText(url) {
  if (!indexes.size || !url.includes('.json')) return;
  const target = new URL(url);
  if (target.origin !== self.location.origin || !target.pathname.endsWith('.json')) return;
  const key = target.pathname + target.search;
  for (const {entries, until} of indexes.values()) {
    if (until > performance.now() && Object.hasOwn(entries, key) && typeof entries[key] === 'string') return entries[key];
  }
}

const headerText = headers => {
  let text = '';
  for (const [name, value] of headers) text += `${name}: ${value}\r\n`;
  return text;
};

// One task can see several finished responses. Save the others' entries before
// clearing the worker buffer. Resource Timing has no request id: overlapping
// requests to the same URL cannot safely be labelled with one another's bytes.
const timingRequests = new Map();
function startTiming(url) {
  const request = timingRequests.get(url);
  if (request) {
    request.count++;
    request.shared = true;
  } else {
    timingRequests.set(url, {count: 1, start: performance.now()});
  }
}

function timingOf(url) {
  try {
    const request = timingRequests.get(url);
    if (!request.entry) {
      for (const entry of performance.getEntriesByType('resource')) {
        const active = timingRequests.get(entry.name);
        if (!active || entry.startTime < active.start) continue;
        if (active.entry) active.shared = true;
        active.entry = entry;
      }
      performance.clearResourceTimings();
    }
    const entry = !request.shared && request.entry;
    return entry ? {name: entry.name, duration: entry.duration, transferSize: entry.transferSize, responseStatus: entry.responseStatus} : null;
  } catch {
    return null;
  }
}

// A far tile of plain blocks is measured on its way through, so that the shader can give it floors and windows
// (far_block_faces.js). Without that module, or where it finds something else, the tile goes on as it came.
// A photo tile of a district whose pictures lie under a veil is told how to lift it (photo_tints.js).
let dressing, tinting;
async function dressed(url, body) {
  if (!(body instanceof ArrayBuffer) || !url.includes('.b3dm')) return body;
  try {
    tinting ??= import('./photo_tints.js');
    const {tintOf, tintedTile, isBridgePhoto} = await tinting, tint = tintOf(url);
    if (!/[?&]texture=far(&|$)/.test(url)) return tintedTile(body, tint, isBridgePhoto(url));
    dressing ??= import('./far_block_faces.js');
    return (await dressing).dressFarBlocks(body, tint);
  } catch {
    return body;
  }
}

self.onmessage = async ({data}) => {
  if (data.index) return prepareIndex(data.index);
  const {id} = data;
  if (data.abort) {
    controllers.get(id)?.abort();
    controllers.delete(id);
    return;
  }
  const text = indexedText(data.url);
  if (text !== undefined) {
    const body = data.responseType === 'arraybuffer' ? new TextEncoder().encode(text).buffer : text;
    self.postMessage({id, status: 200, body, indexHit: true}, body instanceof ArrayBuffer ? [body] : []);
    return;
  }
  const controller = new AbortController();
  controllers.set(id, controller);
  startTiming(data.url);
  try {
    const response = await fetch(data.url, {headers: data.headers ?? undefined, signal: controller.signal, credentials: 'same-origin'});
    const {status} = response;
    const sent = status === 204 ? undefined : data.responseType === 'arraybuffer' ? await response.arrayBuffer() : await response.text();
    const body = status === 200 ? await dressed(data.url, sent) : sent;
    if (controller.signal.aborted) return;
    const transfer = body instanceof ArrayBuffer ? [body] : [];
    if (status < 200 || status >= 300) {
      self.postMessage({id, status, error: true, body, headers: headerText(response.headers), timing: timingOf(data.url)}, transfer);
    } else {
      self.postMessage({id, status, body, timing: timingOf(data.url)}, transfer);
    }
  } catch (error) {
    if (!controller.signal.aborted) self.postMessage({id, error: true, network: true, reason: String(error?.message ?? error).slice(0, 160)});
  } finally {
    if (!--timingRequests.get(data.url).count) timingRequests.delete(data.url);
    controllers.delete(id);
  }
};

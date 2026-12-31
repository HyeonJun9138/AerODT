// What the photo city asks the server for, in three cases where Cesium 1.143 does nothing.
//
// The sides of the picture while the camera travels. Cesium holds every tile well off the middle back
// (`priorityDeferred`) until the camera has kept its place for `foveatedTimeDelay`. Behind an aircraft it never does,
// so the sides stayed bare for the whole flight and came in a burst after it. The wait is lifted for a frame whenever
// the city has next to nothing under way and the last frame left nothing of the middle to ask for: a side then only
// takes the place of an idle connection, and the middle, which Cesium ranks first, is served before it. A phone keeps
// to half as many, and asks for none in a turn that is already behind.
//
// A tile whose answer was lost. One dropped connection, or one 503 of the relay, left its tile FAILED for the rest of
// the visit: a gap, or a block that stays coarse until the page is loaded again. It is asked for again after about 2,
// 10 and 60 seconds, a few tiles at a time so that a relay coming back is not met by all of them at once. An answer
// that says the tile does not exist (404), or a file that cannot be read, is final. A tile nobody looks at any more is
// only made ready to be asked for.
//
// A place that is got ready before it is shown (view_ahead.js). Cesium ranks the photographs of the ground before every
// block, and there are always more of them than places: the city's first request went out once the ground was complete,
// 1.3 s after a cut. `aerodtFirst` says how many of its requests go before the ground meanwhile.
//
// Display only; revalidate against the Cesium source when upgrading.
export const SIDE_WAIT_S = .15, SIDE_REQUESTS = 4;
export const RETRY_AFTER_MS = [2000, 10000, 60000], RETRIES_AT_ONCE = 4, RETRY_PAUSE_MS = 500;

const underWay = ({statistics}) => statistics.numberOfPendingRequests + statistics.numberOfTilesProcessing;
const sideRequests = tileset => tileset.aerodtTileWindow ? SIDE_REQUESTS / 2 : SIDE_REQUESTS;

// Once a frame, before the city decides what to ask for.
export function paceSideRequests(tileset, camera) {
  if (!tileset?.statistics || !tileset.foveatedScreenSpaceError) return;
  const idle = camera?.timeSinceMoved < SIDE_WAIT_S && tileset.show && !tileset.aerodtBusyTurn &&
    tileset._requestedTiles?.length === 0 && underWay(tileset) < sideRequests(tileset);
  const wait = idle ? 0 : SIDE_WAIT_S;
  if (tileset.foveatedTimeDelay !== wait) tileset.foveatedTimeDelay = wait;
}

// Whether the same question may be answered the next time: no answer came, or the server was in trouble or too busy.
export function answerWasLost(C, error) {
  if (!C.RequestErrorEvent || !(error instanceof C.RequestErrorEvent)) return false;
  const status = error.statusCode;
  return status === undefined || status >= 500 || status === 408 || status === 425 || status === 429;
}

export function tendCityRequests(C, {clock = () => performance.now(), random = Math.random} = {}) {
  const sets = C?.Cesium3DTileset?.prototype, tiles = C?.Cesium3DTile?.prototype, states = C?.Cesium3DTileContentState;
  if (!/^1\.143(?:\.0)?$/.test(C?.VERSION ?? '') || typeof sets?.prePassesUpdate !== 'function' ||
      typeof tiles?.requestContent !== 'function' || !Number.isFinite(states?.FAILED) || !Number.isFinite(states.UNLOADED)) return null;
  if (sets.aerodtCityRequests) return sets.aerodtCityRequests;
  const before = sets.prePassesUpdate, request = tiles.requestContent;
  // tileset -> its lost tiles: `tries` counts each until it is there, `waiting` holds the ones whose time has not come.
  const records = new WeakMap(), stats = {lost: 0, retried: 0, recovered: 0, givenUp: 0};
  const lose = (tileset, tile, error) => {
    let record = records.get(tileset);
    const tried = record?.tries.get(tile) ?? 0;
    if (tried >= RETRY_AFTER_MS.length || !answerWasLost(C, error)) {
      if (record?.tries.delete(tile)) stats.givenUp++;
      return;
    }
    if (!record) {record = {tries: new Map(), waiting: [], next: Infinity}; records.set(tileset, record);}
    if (!tried) stats.lost++;
    const at = clock() + RETRY_AFTER_MS[tried] * (.8 + .4 * random());
    record.tries.set(tile, tried + 1);
    record.waiting.push({tile, at});
    record.next = Math.min(record.next, at);
  };
  // A tile the last picture did not want is free to be asked for whenever somebody looks, and starts afresh then. A
  // frame of another eye may lie between that picture and this one (shared_view_camera.js).
  const unseen = (tile, frameNumber) => frameNumber - tile._touchedFrame > 2;
  const again = (record, now, frameNumber) => {
    let freed = 0, next = Infinity;
    record.waiting = record.waiting.filter(({tile, at}) => {
      if (tile.isDestroyed?.()) {record.tries.delete(tile); return false;}
      if (at > now || freed === RETRIES_AT_ONCE) {next = Math.min(next, at > now ? at : now + RETRY_PAUSE_MS); return true;}
      if (tile._contentState !== states.FAILED) return false;
      tile._contentState = states.UNLOADED;
      if (unseen(tile, frameNumber)) record.tries.delete(tile);
      else {freed++; stats.retried++;}
      return false;
    });
    record.next = next;
  };
  sets.prePassesUpdate = function (frameState) {
    if (this.aerodtPhotoRequests) {
      paceSideRequests(this, frameState?.camera);
      const record = records.get(this);
      if (record?.waiting.length) {const now = clock(); if (now >= record.next) again(record, now, frameState?.frameNumber);}
    }
    return before.call(this, frameState);
  };
  tiles.requestContent = function (...args) {
    const tileset = this._tileset;
    if (!tileset?.aerodtPhotoRequests) return request.apply(this, args);
    // The view was only just chosen and its ground is still on its way: that comes first (drone_scene.js).
    if (tileset.aerodtGroundFirst) return undefined;
    // Only as many sides as there are idle connections, however many the lifted wait lets through.
    if (tileset.foveatedTimeDelay === 0 && this.priorityDeferred && underWay(tileset) >= sideRequests(tileset)) return undefined;
    // The scheduler asks for the rank again in this same picture; the next look at the city sets it anew.
    if (tileset.statistics?.numberOfPendingRequests < tileset.aerodtFirst) this._priority = -1;
    const asked = request.apply(this, args);
    if (typeof asked?.then !== 'function') return asked;
    return asked.then(content => {
      const record = records.get(tileset);
      // `undefined`: put off by the scheduler, not answered.
      if (content !== undefined && record?.tries.delete(this)) {
        stats.recovered++;
        for (const tile of record.tries.keys())
          if (tile.isDestroyed?.() || (tile._contentState === states.UNLOADED && unseen(tile, this._touchedFrame))) record.tries.delete(tile);
        if (!record.tries.size) tileset.aerodtRecovered?.();
      }
      return content;
    }, error => {
      if (!this.isDestroyed?.() && this._contentState === states.FAILED) lose(tileset, this, error);
      throw error;
    });
  };
  const handle = {
    stats(tileset) {return {...stats, waiting: records.get(tileset)?.waiting.length ?? 0};},
    release() {sets.prePassesUpdate = before; tiles.requestContent = request; delete sets.aerodtCityRequests;},
  };
  sets.aerodtCityRequests = handle;
  return handle;
}

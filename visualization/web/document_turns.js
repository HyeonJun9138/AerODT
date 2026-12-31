// The photo city's documents become tiles a few milliseconds at a time.
//
// The city is a chain of tileset documents: every quarter names its blocks in one, and a block its finer parts in the
// next. Cesium 1.143 turns a document into tile objects the moment its bytes are in, outside any limit: a volume, a
// matrix and an address for each, 0.03 to 0.05 ms on a fast PC and three times that on an office laptop. A document
// holds 70 tiles as a rule and 463 at most, and several land together when the camera turns to a new quarter, so
// single frames of an office laptop lost 40, 55 and 79 ms to it (2026-12-28).
//
// Here they stand in line, first in, first out, and each frame goes on with the first until its share is used up. A
// long document is made in pieces, by the engine's own loadTileset, a branch at a time, and hangs in the city only
// when it is whole: a traversal never meets half of one. A document that lands while this frame's share is unused is
// made at once, so one that comes alone waits for nothing, as before.
//
// The engine awaits what its factory answers (Cesium3DTile.requestContent, makeContent): meanwhile the tile counts as
// loading, its request has already been closed (no slot is held), and nothing is a failure. A tile destroyed while it
// waits is dropped. One the view has left is dropped too and is as unloaded as before it was asked for, so the next
// view that wants it asks again. The root document is not fetched through the factory and never waits, nor does
// anything while a cover stands over the picture. Display only; revalidate against the Cesium source when upgrading.
export const DOCUMENT_TURN_MS = 3;
// Tiles made in one go, and the fewest a frame makes whatever they cost: a usual document, so that a slow computer
// gets on with a new quarter too. In a phone's turn that is already behind, a third of that.
export const PIECE_TILES = 24, LEAST_TILES = 64, LEAST_TILES_BUSY = 24;

const branches = header => Array.isArray(header?.children) ? header.children : [];

// How many tiles each branch of a document holds, itself included.
export function branchSizes(root) {
  const order = [root], sizes = new Map();
  for (let i = 0; i < order.length; i++) for (const child of branches(order[i])) order.push(child);
  for (let i = order.length - 1; i >= 0; i--) {
    let size = 1;
    for (const child of branches(order[i])) size += sizes.get(child);
    sizes.set(order[i], size);
  }
  return sizes;
}

// Makes the document's tiles under `tile`, yielding how many it has made wherever it may be left. Answers the content
// and how many were made since.
function* piecemeal(C, make, tileset, tile, resource, json) {
  const root = json?.root, sizes = root && !json.asset?.tilesetVersion ? branchSizes(root) : null;
  // A document that names a version of its own changes every address below it: the engine's business.
  if (!sizes || sizes.get(root) <= PIECE_TILES) return {content: make(tileset, tile, resource, json), made: sizes?.get(root) ?? PIECE_TILES};
  // A branch too long for one piece is made without its children, which then follow one branch at a time.
  const alone = (header, load) => {
    const kept = header.children;
    header.children = [];
    try {return load();} finally {header.children = kept;}
  };
  const content = alone(root, () => make(tileset, tile, resource, json)), top = tile.children.pop();
  const open = [[top, root]];
  let made = 1;
  while (open.length) {
    const [parent, header] = open.pop();
    for (const child of branches(header)) {
      const long = sizes.get(child) > PIECE_TILES, load = () => tileset.loadTileset(resource, {asset: json.asset, root: child}, parent);
      if (long) open.push([alone(child, load), child]);
      else load();
      made += long ? 1 : sizes.get(child);
      if (made >= PIECE_TILES) {yield made; made = 0;}
    }
    // The engine asks this of a tile once its children are there; it was asked when there were none.
    if (tileset._cullWithChildrenBounds) C.Cesium3DTileOptimizations.checkChildrenWithinParent(parent);
  }
  tile.children.push(top);
  return {content, made};
}

export function takeDocumentTurns(C, {clock = () => performance.now(), turnMs = DOCUMENT_TURN_MS} = {}) {
  const factory = C?.Cesium3DTileContentFactory, sets = C?.Cesium3DTileset?.prototype, tiles = C?.Cesium3DTile?.prototype;
  if (!/^1\.143(?:\.0)?$/.test(C?.VERSION ?? '') || typeof factory?.externalTileset !== 'function' ||
      typeof sets?.prePassesUpdate !== 'function' || typeof sets.loadTileset !== 'function' ||
      typeof tiles?.requestContent !== 'function' || typeof C.Cesium3DTileOptimizations?.checkChildrenWithinParent !== 'function' ||
      !Number.isFinite(C.Cesium3DTileContentState?.UNLOADED)) return null;
  if (sets.aerodtDocumentTurns) return sets.aerodtDocumentTurns;
  const writable = (target, key) => Object.getOwnPropertyDescriptor(target, key)?.writable;
  const destroy = sets.destroy;
  if (!Object.isExtensible(sets) || !writable(factory, 'externalTileset') || !writable(sets, 'prePassesUpdate') ||
      !writable(tiles, 'requestContent') || (typeof destroy === 'function' && !writable(sets, 'destroy'))) return null;
  const external = factory.externalTileset, before = sets.prePassesUpdate, request = tiles.requestContent;
  const lines = new WeakMap(), busy = new Set(), LEFT = new Error('The view has left this document');
  const stats = {whole: 0, waited: 0, dropped: 0, tiles: 0, mostMs: 0};
  const covered = () => tiles.aerodtTileBudget?.covered === true;
  const lineOf = tileset => {
    let line = lines.get(tileset);
    if (!line) {line = {waiting: [], spent: 0, made: 0}; lines.set(tileset, line);}
    return line;
  };
  // The last picture this view drew may lie two frames back: while the cockpit's external camera is open, a frame of
  // that other eye comes in between (shared_view_camera.js). It cancels whatever it does not see itself, and a long
  // document dropped on its word was asked for and begun again after every one of its frames, and never finished.
  const left = (tile, frameNumber) => tile.isDestroyed?.() ||
    Boolean(tile._request?.cancelled && frameNumber - tile._touchedFrame > 2);
  // A removed city no longer draws frames. Settle its outstanding content
  // promises before Cesium destroys the tiles and their statistics.
  const abandon = (tileset, statistics) => {
    const line = lines.get(tileset);
    for (const work of line.waiting) {
      if (statistics) statistics.numberOfTilesTotal -= work.made;
      stats.dropped++;
      work.reject(LEFT);
    }
    busy.delete(tileset);
    lines.delete(tileset);
  };
  const removing = function (...args) {
    if (busy.has(this)) abandon(this, this.statistics);
    return destroy.apply(this, args);
  };
  if (typeof destroy === 'function') sets.destroy = removing;
  // Goes on with the line until this frame's share is used up.
  const advance = (tileset, line, frameNumber, whole = false) => {
    const least = tileset.aerodtBusyTurn ? LEAST_TILES_BUSY : LEAST_TILES, open = whole || covered();
    // While the picture stands still the tiles are given more of a frame, and so are the documents that name them.
    const share = Math.max(turnMs, tiles.aerodtTileBudget?.budgetMs ?? 0);
    while (line.waiting.length && (open || line.made < least || line.spent < share)) {
      const work = line.waiting[0], started = clock();
      if (frameNumber !== undefined && left(work.tile, frameNumber)) {
        line.waiting.shift(); stats.dropped++;
        if (tileset.statistics) tileset.statistics.numberOfTilesTotal -= work.made;
        work.reject(LEFT);
        continue;
      }
      try {
        const {done, value} = work.steps.next(), made = done ? value.made : value;
        work.made += made; line.made += made; stats.tiles += made;
        if (done) {line.waiting.shift(); work.resolve(value.content);}
      } catch (error) {line.waiting.shift(); work.reject(error);}
      line.spent += Math.max(0, clock() - started);
      stats.mostMs = Math.max(stats.mostMs, line.spent);
    }
    if (line.waiting.length) busy.add(tileset); else busy.delete(tileset);
    // A per-instance destroy implementation may have bypassed the prototype.
    for (const other of busy) if (other.isDestroyed?.()) abandon(other);
  };
  factory.externalTileset = function (tileset, tile, resource, json, ...rest) {
    if (!tileset?.aerodtPhotoRequests || covered()) {stats.whole++; return external.call(this, tileset, tile, resource, json, ...rest);}
    const line = lineOf(tileset), make = (...given) => external.apply(this, given);
    return new Promise((resolve, reject) => {
      line.waiting.push({tile, made: 0, steps: piecemeal(C, make, tileset, tile, resource, json), resolve, reject});
      if (line.waiting.length === 1) advance(tileset, line);
      if (line.waiting.length) stats.waited++;
    });
  };
  sets.prePassesUpdate = function (frameState) {
    const line = lines.get(this);
    if (line) {
      line.spent = 0; line.made = 0;
      if (line.waiting.length) {
        advance(this, line, frameState?.frameNumber);
        // A map that draws only when asked to (comm_globe.js) must draw on, or the rest would wait for the next touch.
        frameState?.afterRender?.push(() => true);
      }
    }
    return before.call(this, frameState);
  };
  tiles.requestContent = function (...args) {
    const asked = request.apply(this, args);
    if (!this._tileset?.aerodtPhotoRequests || typeof asked?.catch !== 'function') return asked;
    return asked.catch(error => {
      if (error !== LEFT) throw error;
      // Neither loaded nor failed: what it was before it was asked for.
      this.hasTilesetContent = false; this.hasRenderableContent = true;
      this._contentState = C.Cesium3DTileContentState.UNLOADED;
      return undefined;
    });
  };
  const installed = factory.externalTileset, updating = sets.prePassesUpdate, asking = tiles.requestContent;
  const handle = {
    stats(tileset) {return {...stats, waiting: lines.get(tileset)?.waiting.length ?? 0};},
    // Back to the engine's own way; what still stands in line is made at once, so that no tile loads for ever.
    release() {
      if (sets.aerodtDocumentTurns !== handle) return;
      for (const tileset of [...busy]) {
        if (!busy.has(tileset)) continue;
        if (tileset.isDestroyed?.()) abandon(tileset);
        else advance(tileset, lines.get(tileset), undefined, true);
      }
      if (factory.externalTileset === installed) factory.externalTileset = external;
      if (sets.prePassesUpdate === updating) sets.prePassesUpdate = before;
      if (tiles.requestContent === asking) tiles.requestContent = request;
      if (sets.destroy === removing) sets.destroy = destroy;
      delete sets.aerodtDocumentTurns;
    },
  };
  sets.aerodtDocumentTurns = handle;
  return handle;
}

// Bounds how much 3D Tiles content is finished on the main thread per frame.
//
// Cesium 1.143 finishes every tile in a tileset's processing queue in the
// same frame (`processTiles` in Cesium3DTileset: a plain loop over the queue,
// no time slice). Finishing a tile is the expensive part of loading it: the
// vertex and index buffers go to the GPU, the batch texture is written, the
// draw commands and the program are built, and the style is evaluated for
// every feature. A city tile of Cesium OSM Buildings is thousands of
// features, so one arrival is tens of milliseconds, and a flight across a
// city fetches several at once - which is a frame of a hundred milliseconds
// or more whenever a batch lands. The terrain and imagery queue has had a
// time slice for years (`_loadQueueTimeSlice`); tilesets have none.
//
// This gives them one. `Cesium3DTile.prototype.process` is what the loop
// calls per tile, so it is wrapped: within one frame, once the wrapped calls
// have used the allowance, the remaining tiles are left in the queue for the
// next frame. A tile that is still waiting for its bytes costs a few
// microseconds, so the loop still walks past all of those; what the allowance
// bounds is how many tiles that have arrived are finished per frame - one,
// as a rule, since finishing one already spends it. The first call of a frame
// is always made, whatever the allowance, so a single tile can never wait
// forever because it costs more than the budget on its own.
//
// Display only: every tile retains its detail. Deferred tiles get FIFO turns
// so a partially processed head cannot monopolize the allowance indefinitely.
export const DEFAULT_TILE_PROCESS_BUDGET_MS = 3;
// While the picture stands still and nothing is followed, nobody sees a frame that took a little longer, as long as
// the next one is on time: tiles that have arrived may then use up to this much of a frame. How much of it is found
// out by trying, a millisecond a frame more while the main thread is done within two thirds of the frame's
// interval and the frames come on time, two less when they are not. The first movement takes it back.
export const RESTING_TILE_MS = 8, REST_HOLDS_MS = 250;

// The map and the drone share the handheld request window and FIFO below.
// A camera turn can expose many cached tiles in one frame. Give input and
// aircraft drawing first use of the next few frames when the view falls
// behind. Neither tile resolution nor the simulation clock is changed.
export function paceMapUploads(tileset, moving, now, recentMs, frameInfo) {
  if (!tileset?.aerodtTileWindow) return;
  if (!moving || !tileset.show) {
    tileset.aerodtBusyTurn = false;
    tileset.aerodtTurnUntil = 0;
    return;
  }
  const interval = Math.max(1000 / 30, frameInfo?.periodMs || 0);
  if (recentMs > interval * 1.25 || frameInfo?.cpuMs > interval * .8) {
    // The wide-area map needs more headroom to finish a sweep than chase
    // view. Halving its queue leaves work for the next camera pass.
    tileset.aerodtTurnPacing??={slots:Math.ceil(tileset.aerodtTileWindow*.75),ms:2};
    tileset.aerodtTurnUntil = now + 240;
  }
  tileset.aerodtBusyTurn = now < (tileset.aerodtTurnUntil ?? 0);
}

const anySide = value => value > 0;

// A tileset's tile.process limit does not cover a model's asynchronous
// texture and vertex jobs. Cesium 1.143 shares a 50 ms total between all
// three job kinds. In particular a texture can borrow unused buffer time.
// Change the ceiling on this scene only. The scheduler still owns job order,
// retries, and the per-frame reset. Never raise a stricter host limit.
export function focusUploadBudget(C, scene, handheld) {
  const jobs = scene?.frameState?.jobScheduler;
  const ceiling = handheld ? 3 : 5;
  if (C?.VERSION !== '1.143.0' || !jobs || !(jobs.totalBudget > ceiling) ||
      jobs._totalBudget !== jobs.totalBudget || !Number.isFinite(jobs._totalUsedThisFrame)) return null;
  const usual = jobs.totalBudget;
  let reduced = false;
  return (active, upgrade, now) => {
    // A phone can show the exterior well before the selected cabin arrives.
    // Its GPU jobs often begin *after* the camera has stopped. Limit just
    // the upload, never the network wait or the lifetime of a parked rig.
    if (handheld && upgrade?.model && !upgrade.exterior && !upgrade.error &&
        now - upgrade.arrivedAt < 6000 && (!upgrade.model.ready || !upgrade.texturesReady)) active = true;
    if (active === reduced) return;
    if (jobs._totalBudget !== (reduced ? ceiling : usual)) return;
    jobs._totalBudget = active ? ceiling : usual;
    reduced = active;
  };
}

export function budgetTileProcessing(C, {budgetMs = DEFAULT_TILE_PROCESS_BUDGET_MS, clock = () => performance.now()} = {}) {
  const proto = C?.Cesium3DTile?.prototype;
  if (!proto || typeof proto.process !== 'function') return null;
  if (proto.aerodtTileBudget) return proto.aerodtTileBudget;
  const original = proto.process;
  const usual = Math.max(0, Number(budgetMs) || 0);
  let allowance = usual, cover = null, spare = 0, toldAt = 0;
  const settle = () => {allowance = cover ?? usual + spare;};
  const frames = new WeakMap(), fallbackContext = {};
  const stats = {processed: 0, deferred: 0, frames: 0};
  proto.process = function (tileset, frameState) {
    // Independent scenes can have identical frame numbers.
    const context = frameState?.context ?? fallbackContext;
    let frame = frames.get(context);
    if (!frame) {frame = {key: undefined, spent: 0, calls: 0, serial: 0, pending: new Map()}; frames.set(context, frame);}
    const key = frameState?.frameNumber ?? frameState;
    if (key !== frame.key) {
      // Drop tiles no longer visited (camera moved or content was evicted).
      for (const [tile, seen] of frame.pending) if (seen < frame.serial) frame.pending.delete(tile);
      frame.turn = frame.pending.keys().next().value;
      frame.key = key; frame.spent = 0; frame.calls = 0; frame.serial++; stats.frames++;
      // A map that has fallen silent (another 3D view has the screen) does not speak for the one that draws now.
      if (spare && clock() - toldAt > REST_HOLDS_MS) {spare = 0; settle();}
    }
    // A partially processed first tile can spend the allowance EVERY frame.
    // FIFO debt gives later tiles their turn instead of starving forever.
    // A phone turning through several blocks may already be missing frames.
    // Keep the next upload in FIFO order without throttling other scenes.
    // Where a walk through the city serves two pictures (city_turns.js), the one without a walk finishes the tiles of both.
    const share=tileset?.aerodtTurns?.room??1;
    const slice=(tileset?.aerodtBusyTurn?Math.min(tileset.aerodtTurnPacing?.ms??1,allowance):allowance)*share;
    if (share === 0 || (frame.calls === 0 && frame.turn && frame.turn !== this) ||
        (frame.calls > 0 && frame.spent >= slice)) {
      frame.pending.set(this, frame.serial); stats.deferred++; return undefined;
    }
    frame.pending.delete(this);
    const started = clock();
    // The engine stretches a photograph whose sides are no powers of two on a canvas before it takes it: some 45 ms at
    // once for a large one, and up to four times its size on the card. Only WebGL 1 needs that.
    const sides = context.webgl2 ? C.Math : null, asked = sides?.isPowerOfTwo;
    if (asked) sides.isPowerOfTwo = anySide;
    try {
      return original.call(this, tileset, frameState);
    } finally {
      if (asked) sides.isPowerOfTwo = asked;
      frame.spent += Math.max(0, clock() - started);
      frame.calls++;
      stats.processed++;
    }
  };
  const budget = {
    get budgetMs() {return allowance;},
    // Whether a cover stands over the picture: nothing that arrives needs to wait then (document_turns.js).
    get covered() {return cover !== null && cover > usual;},
    stats() {return {...stats};},
    // Another allowance for a while (behind a loading screen nobody is watching frames, and the
    // tiles are wanted sooner); with nothing, the usual one again.
    allow(ms) {
      const wanted = Number(ms);
      cover = Number.isFinite(wanted) && wanted >= 0 ? wanted : null;
      settle();
    },
    // Told once a frame whether the picture stands still, and how the frames are doing (see RESTING_TILE_MS).
    rest({still = false, recentMs, cpuMs, periodMs} = {}) {
      const interval = Math.max(1000 / 30, periodMs || 0);
      const fits = recentMs <= interval * 1.25 && cpuMs <= interval * .66;
      toldAt = clock();
      spare = still ? Math.max(0, Math.min(RESTING_TILE_MS - usual, spare + (fits ? 1 : -2))) : 0;
      settle();
    },
    // Back to Cesium's own loop; nothing that was deferred is lost, it is
    // simply finished the next time the queue is walked.
    release() {
      if (proto.process !== original) proto.process = original;
      delete proto.aerodtTileBudget;
    },
  };
  proto.aerodtTileBudget = budget;
  return budget;
}

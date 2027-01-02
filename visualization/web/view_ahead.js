// The end of a move of the view, loaded before and while the view goes there.
//
// Cesium has a second camera for the end of a flight (globe.js preloadDestination points it there). What it looks at
// loads only for the 3D tiles that ask for it, and never for the ground. Here the photo city asks for it as long as a
// move lasts, and the ground there is chosen and loaded in a pass of its own, of which nothing is drawn. So a move from
// near by sets out once its end is there (globe.js stepApproach), and what lies along the way asks for little while the
// view rushes past it: the place gone to comes first.
//
// A piece of ground is there after some six steps: its height is asked for, laid out beside the page and handed to the
// card, and only then are its photographs asked for, unpacked and handed over. Cesium takes one step a picture, so a
// place took 1.5 to 2.5 s with everything on the disk of the server. While a view waits, for its way or under the still
// of a cut (globe.js holdPicture), the steps are taken in the free time between two pictures as well.
//
// The ground pass uses parts of Cesium 1.143 that are not its documented surface. Where they are not there, or fail, the
// ground loads on arrival, as it did before.

const FAILED = 0, UNLOADED = 0, LOADING = 1, PROCESSING = 2;   // TerrainState.FAILED, Cesium3DTileContentState
export const AHEAD = Object.freeze({
  waitingMs: 4, goingMs: 2,          // how long the ground's queue works in one pass, before and during the move,
  betweenMs: 5,                      // and in one between two pictures,
  extraHere: 2,                      // the normal render already visits this camera's ground
  pictureMs: 1000 / 30, spareMs: 9,  // of which one is due this often, and this much before it the last pass has begun
  cityFirst: 4,                      // requests of the city that go before those of the ground while the view waits
  goingEveryMs: 60, thereEveryMs: 220, // how often there is one during it, while ground is missing and after that
  room: 320,                         // so many more pieces of ground are kept meanwhile: both places have to fit
  keptMs: 4000,                      // and for so long after the move, until the view has taken them over
  still: 3,                          // passes in a row without anything missing: a document can name more tiles
  memory: .9,                        // of the city's own memory: beyond it, no second place is taken in
});

// One look of `camera` at the ground (without one: of the picture's own): chooses the pieces it would draw and loads what is
// missing of them. Gives how many are still missing, or null where this cannot be done.
export function groundAhead(scene, camera, volume, {error = 2, ms = AHEAD.waitingMs, kept = null} = {}) {
  const {globe, frameState} = scene, surface = globe?._surface, provider = surface?._tileProvider;
  if (typeof scene.updateFrameState !== 'function' || !frameState?.passes || !Array.isArray(frameState.commandList) || camera && !volume ||
      !Array.isArray(surface?._tilesToRender) || !Array.isArray(surface._tileLoadQueueHigh) || !Array.isArray(surface._tileLoadQueueMedium) ||
      typeof provider?.endUpdate !== 'function' || ![globe.beginFrame, globe.update, globe.render, globe.endFrame].every(pass => typeof pass === 'function')) return null;
  const {passes} = frameState, before = {...passes}, {maximumScreenSpaceError, loadingDescendantLimit} = globe;
  const slice = surface._loadQueueTimeSlice, commands = frameState.commandList.length;
  // Nothing of it is drawn, and what the pictures of the ground still need of the card is left to the picture that follows.
  const own = ['initialize', 'endUpdate'].map(name => [name, Object.getOwnPropertyDescriptor(provider, name)]);
  // Which pieces the picture itself was made of decides how the next one is chosen: that stays as it was.
  const drawn = surface._tilesToRender.slice(), marks = new Map(), picture = surface._lastSelectionFrameNumber, active = kept?.active;
  const {camera: eye, cullingVolume} = frameState;
  for (let tile of drawn) for (; tile && !marks.has(tile); tile = tile.parent) marks.set(tile, [tile._lastSelectionResult, tile._lastSelectionResultFrame]);
  try {
    scene.updateFrameState();
    if (camera) Object.assign(frameState, {camera, cullingVolume: volume});
    for (const name of Object.keys(passes)) passes[name] = name === 'render';
    globe.maximumScreenSpaceError = error;
    globe.loadingDescendantLimit = 1000;   // straight to the detail: no coarser ground is shown meanwhile
    if (Number.isFinite(slice)) surface._loadQueueTimeSlice = Math.max(slice, ms);
    if (kept) kept.active = false;
    for (const [name] of own) provider[name] = () => {};
    globe.beginFrame(frameState);
    globe.update(frameState);
    globe.render(frameState);
    globe.endFrame(frameState);
    const coming = tiles => tiles.filter(tile => tile?.data?.terrainState !== FAILED).length;
    return coming(surface._tileLoadQueueHigh) + coming(surface._tileLoadQueueMedium) + (surface._tilesToRender.length ? 0 : 1);
  } catch {
    return null;
  } finally {
    for (const [name, was] of own) if (was) Object.defineProperty(provider, name, was); else delete provider[name];
    for (let tile of surface._tilesToRender) for (; tile && !marks.has(tile); tile = tile.parent) {marks.set(tile, null); tile._lastSelectionResultFrame = undefined;}
    for (const [tile, mark] of marks) if (mark) [tile._lastSelectionResult, tile._lastSelectionResultFrame] = mark;
    surface._tilesToRender.splice(0, surface._tilesToRender.length, ...drawn);
    surface._lastSelectionFrameNumber = picture;
    Object.assign(globe, {maximumScreenSpaceError, loadingDescendantLimit});
    if (Number.isFinite(slice)) surface._loadQueueTimeSlice = slice;
    if (kept) kept.active = active;
    frameState.commandList.length = Math.min(commands, frameState.commandList.length);
    Object.assign(passes, before);
    Object.assign(frameState, {camera: eye, cullingVolume});
  }
}

export class ViewAhead {
  // `city` gives the photo city's tiles, or nothing while they are not shown; `requests` is Cesium's request scheduler
  // and `gate` what bounds it (map_request_gate.js).
  constructor(scene, {city = () => null, requests = null, gate = null, clock = () => performance.now(), later = run => setTimeout(run)} = {}) {
    Object.assign(this, {scene, city, requests, gate, clock, later, first: null, on: false, set: null, wanted: new Set(), quiet: 0, looks: 0, missing: Infinity, groundAt: -Infinity,
      look: null, pictureAt: 0, asked: false, off: false, room: null, restAt: null});
  }
  // Whether the end of the move is there, as far as a bounded wait asks: its ground, and the city around it.
  get stands() {return this.on && this.looks > 1 && (!this.missing || this.off) && (!this.set || this.quiet >= AHEAD.still);}
  // Once a picture, while Cesium's second camera stands at the end of a move. `waiting`: the move has not set out yet.
  // `here`: the picture's own camera is there already, under a still, and only its ground is to come sooner.
  step(now, {error, waiting = false, here = false, kept = null, cpuMs} = {}) {
    const {scene} = this, {globe} = scene;
    if (!this.on || here !== this.look?.here) {
      if (this.on) this.leaveCity();
      Object.assign(this, {on: true, quiet: 0, looks: 0, missing: Infinity, groundAt: -Infinity});this.wanted.clear();
      if (!here && !this.room && globe?.tileCacheSize > 0) this.room = {was: globe.tileCacheSize, set: globe.tileCacheSize = globe.tileCacheSize + AHEAD.room};
    }
    Object.assign(this, {restAt: null, pictureAt: this.clock(), look: {here, error, kept, waiting, extra: 0}});
    if (!here) {
      this.takeCity(this.city(), waiting);
      // The second camera looked at the city just before this, for the picture that is about to be drawn: what it asked for
      // stands in the set's own list. The first time that is still what the last picture asked for.
      if (this.set && this.looks) this.countCity();
    }
    this.rank(waiting ? here ? this.city() : this.set : null);
    this.looks++;
    // Under a still the regular pass already advances *this* camera's ground.
    // Leave the city priority intact but don't walk the same terrain twice
    // on every late frame. A separate destination camera always gets a turn.
    const busy=this.look.busy=here && waiting && cpuMs>AHEAD.pictureMs-AHEAD.spareMs;
    if (this.off || now < this.groundAt) return;
    this.sparing(() => this.ground(waiting ? AHEAD.waitingMs : AHEAD.goingMs));
    this.groundAt = now + (busy ? AHEAD.pictureMs*3 : waiting ? 0 : this.missing ? AHEAD.goingEveryMs : AHEAD.thereEveryMs);
    if (waiting && !busy) this.between();
  }
  ground(ms) {
    const {scene, look} = this;
    const missing = groundAhead(scene, look.here ? null : scene.preloadFlightCamera, scene.preloadFlightCullingVolume, {error: look.error, ms, kept: look.kept});
    if (missing === null) this.off = true;else this.missing = missing;
  }
  // The steps between two pictures: what has come meanwhile is taken further, and what is free to be asked for goes out.
  between() {
    if (this.asked || this.off || !this.missing) return;
    this.asked = true;
    this.later(() => {
      this.asked = false;
      if (!this.on || !this.look?.waiting || this.look.busy || !this.look.here && !this.scene.preloadFlightCullingVolume ||
          this.clock() - this.pictureAt > AHEAD.pictureMs - AHEAD.spareMs) return;
      // The network or a worker may still have the same pieces. Repeating
      // a quadtree traversal up to eight times before the next draw then
      // just competes with the next press. Keep the first head start and
      // the full allowance for a different, as yet unseen destination.
      const before = this.missing;
      this.sparing(() => {this.requests?.update?.();this.ground(AHEAD.betweenMs);});
      if (this.look.here && (++this.look.extra >= AHEAD.extraHere || this.missing === before)) return;
      this.between();
    });
  }
  // Ground and city come side by side: the city's first few requests go before the photographs (city_requests.js), and
  // as long as it has any it could not send, the ground's own passes leave places free for them.
  rank(city) {
    if (this.first && this.first !== city) this.first.aerodtFirst = 0;
    if (city) city.aerodtFirst = AHEAD.cityFirst;
    this.first = city ?? null;
  }
  sparing(ask) {
    const wants = this.gate && this.first?._requestedTiles?.some(tile => tile._contentState === UNLOADED);
    if (wants) this.gate.leaving(AHEAD.cityFirst, ask);else ask();
  }
  // Once a picture without such a move. The room for a second place is given back when the view has settled in it.
  rest(now) {
    if (this.on) {this.on = false;this.look = null;this.rank(null);this.leaveCity();this.restAt = now;}
    if (this.restAt === null || now - this.restAt < AHEAD.keptMs) return;
    this.restAt = null;
    const {globe} = this.scene;
    if (this.room && globe?.tileCacheSize === this.room.set) globe.tileCacheSize = this.room.was;
    this.room = null;
  }
  takeCity(city, waiting) {
    const set = city && !city.isDestroyed?.() && !(city.totalMemoryUsageInBytes > city.cacheBytes * AHEAD.memory) ? city : null;
    if (set !== this.set) {
      this.leaveCity();
      if (set) {this.set = set;this.were = {preloadFlightDestinations: set.preloadFlightDestinations, cullRequestsWhileMoving: set.cullRequestsWhileMoving};}
    }
    if (!set) return;
    set.preloadFlightDestinations = true;
    set.cullRequestsWhileMoving = !waiting;   // what the view rushes past is not asked for
    const pre = this.scene.preloadFlightCamera;
    // Tiles off the middle of a picture wait until its camera has stood still a moment, which nobody tells this one.
    if (pre) pre.timeSinceMoved = 60;
  }
  leaveCity() {
    if (this.set && !this.set.isDestroyed?.()) Object.assign(this.set, this.were);
    this.set = null;this.wanted.clear();this.quiet = 0;
  }
  countCity() {
    const asked = this.set._requestedTiles ?? [], {wanted} = this;
    for (const tile of asked) wanted.add(tile);
    let left = 0;
    for (const tile of wanted) {
      if (tile._contentState === LOADING || tile._contentState === PROCESSING) left++;
      else if (!asked.includes(tile)) wanted.delete(tile);
      else left++;
    }
    this.quiet = left ? 0 : this.quiet + 1;
  }
}

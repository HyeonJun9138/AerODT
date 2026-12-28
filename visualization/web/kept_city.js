// How much of the photo city stays loaded around one place.
//
// Cesium lets go of tiles outside the picture once the city weighs more than `cacheBytes`. With the GPU's own texture
// format that is 192 MiB: right for a fast flight across the city, which never comes back to what it has passed. But a
// dense view on a large screen weighs twice as much by itself (Gwanghwamun from 300 m, 2673 by 1568 pixels: 485 tiles,
// 400 MiB), so nothing beside it was kept, and whoever turned away and back met the same blocks arriving again: 37 of
// them and half a second for 110 degrees, none with this (2026-12-28). So the longer view of one place keeps two and
// a half times what the picture itself uses, never less than before, and never more than leaves the picture its share
// of a total that is the same as ever (BuildingTileFocus.holdCity).
//
// The place is where the eye or the ground it looks at has stood still for a moment: turning keeps the eye, circling
// and zooming keep the ground. Whoever travels on keeps nothing for it, and what was kept goes a little at a time, so
// that no frame has a whole quarter to take down.
const MIB = 1024 * 1024;
export const KEPT_CITY = {share: 2.5, stillMetres: 75, stillMs: 5000, awayMetres: 800, awayShare: .25,
  growBytes: 32 * MIB, shrinkBytes: 4 * MIB, leaveBytes: 16 * MIB};

// Whatever is to go, by a turn of the view, a city left behind or a smaller amount to keep, Cesium 1.143 takes down in
// one loop, each tile with its buffers and 9 to 36 textures: 257 tiles were 11 ms of a frame on a fast PC
// (2026-12-28), and several times that elsewhere. Here the loop stops after this many milliseconds and goes on in the
// next frame, the longest unseen first as before. Memory that is wanted back at once is asked for with
// trimLoadedTiles, and still comes back at once.
export const UNLOAD_TURN_MS = 2;
export function unloadInTurns(C, {clock = () => performance.now(), turnMs = UNLOAD_TURN_MS} = {}) {
  const proto = C?.Cesium3DTilesetCache?.prototype;
  if (!/^1\.143(?:\.0)?$/.test(C?.VERSION ?? '') || typeof proto?.unloadTiles !== 'function') return null;
  if (proto.aerodtUnloadTurns) return proto.aerodtUnloadTurns;
  const unloadTiles = proto.unloadTiles;
  proto.unloadTiles = function (tileset, unload) {
    if (this._trimTiles || !tileset?.aerodtPhotoRequests || !(tileset.totalMemoryUsageInBytes > tileset.cacheBytes))
      return unloadTiles.call(this, tileset, unload);
    const until = clock() + turnMs;
    let late = false;
    // The engine's own loop asks these two whether to go on.
    const weight = {get cacheBytes() {return tileset.cacheBytes;}, get totalMemoryUsageInBytes() {return late ? 0 : tileset.totalMemoryUsageInBytes;}};
    return unloadTiles.call(this, weight, (_, tile) => {unload(tileset, tile); late = clock() >= until;});
  };
  const handle = {release() {proto.unloadTiles = unloadTiles; delete proto.aerodtUnloadTurns;}};
  proto.aerodtUnloadTurns = handle;
  return handle;
}

const metres = (a, b) => Math.hypot((a.longitude - b.longitude) * Math.cos(a.latitude * Math.PI / 180), a.latitude - b.latitude) * 111320;
const point = ({longitude, latitude}) => ({longitude, latitude});

// What the tiles of the last picture weigh.
export function pictureBytes(tileset) {
  let bytes = 0;
  for (const {content} of tileset?._selectedTiles ?? []) if (content)
    bytes += (content.geometryByteLength || 0) + (content.texturesByteLength || 0) + (content.batchTableByteLength || 0);
  return bytes;
}

export class KeptCity {
  constructor(least, most) {Object.assign(this, {least, most, bytes: least, place: null, since: null, still: false});}
  // One pass, five times a second. `eye` and `focus` in degrees; `used`: what the picture weighs; `tight`: a display
  // that needs everything it has for the frame. Answers what may stay loaded.
  step({now, eye, focus, range = 0, used = 0, loading = false, tight = false}) {
    const moved = from => from ? Math.min(metres(eye, from.eye), metres(focus, from.focus)) : Infinity;
    if (tight) this.place = this.since = null;
    else {
      if (moved(this.since) > KEPT_CITY.stillMetres) {this.since = {at: now, eye: point(eye), focus: point(focus)}; this.still = false;}
      else if (now - this.since.at >= KEPT_CITY.stillMs) {
        this.still = true;
        this.place = this.since; this.since = {at: now, eye: point(eye), focus: point(focus)};
      }
      if (moved(this.place) > Math.max(KEPT_CITY.awayMetres, range * KEPT_CITY.awayShare)) this.place = null;
    }
    const wanted = this.place ? Math.max(this.least, Math.min(this.most, used * KEPT_CITY.share)) : this.least;
    if (!this.place) this.bytes = Math.max(wanted, this.bytes - KEPT_CITY.leaveBytes);
    // On the way through the place, and while its tiles are still coming, the amount is left as it is.
    else if (this.still && wanted > this.bytes) this.bytes = Math.min(wanted, this.bytes + KEPT_CITY.growBytes);
    else if (this.still && !loading) this.bytes = Math.max(wanted, this.bytes - KEPT_CITY.shrinkBytes);
    return this.bytes;
  }
}

// Handing a streamed city the outlines it is cut away inside (clip_regions.js), without a hitch in the picture.
//
// The outlines change after the city is on the screen: the buildings the decks stand in answer a moment after the decks
// do, a cell that failed answers later still, and a vertiport is moved. Cesium 1.143 makes three things of that, all in
// the next frame (measured 2026-12-28 over Jamsil, 131 outlines):
//
// * A new collection makes every loaded tile build its draw commands again: 72 tiles, 26 to 33 ms on a fast desktop, over
//   100 on an office computer. The commands depend on how many regions there are and on nothing else, so while that
//   number stays the same the outlines are changed inside the collection the city already has (`cutTileset`).
// * The same outlines handed over again as a new list did all of it for nothing. They are compared by value.
// * The picture of distances, 4096 pixels a side, is drawn anew. Each of its 17 million pixels walked through the
//   outlines of all regions before its own: 114 ms on the graphics chip of an office computer. Told where its own
//   region's outlines start it takes 20, and the picture is the same to the last bit (`installOutlineStarts`).
//
// Display only. Revalidate against the Cesium source when upgrading (ClippingPolygonCollection.update and its packing,
// PolygonSignedDistanceFS, updateClippingPolygons of the model and of the tile).
import {clipPolygons, CLIP_QUALITY} from './clip_regions.js';

const outlinesKey = rings => rings.map(ring => ring.map(point => `${point.longitude},${point.latitude}`).join(';')).join('|');

// Cuts `tileset` to these outlines ([{longitude, latitude}, ...] in degrees each). Answers what it took: 'same' when it
// was cut to them already, 'changed' when its tiles could stay as they are, 'new' when they are built again.
export function cutTileset(C, tileset, rings) {
  if (tileset.aerodtClippedRings === rings) return 'same';
  const key = outlinesKey(rings);
  tileset.aerodtClippedRings = rings;
  if (tileset.aerodtClippedKey === key) return 'same';
  tileset.aerodtClippedKey = key;
  if (!rings.length) {tileset.clippingPolygons = undefined; tileset.aerodtClipRegions = null; return 'new';}
  const held = tileset.clippingPolygons, before = tileset.aerodtClipRegions;
  // The engine is handed more than the outlines: left to group them itself it cut at few of them (clip_regions.js).
  const {polygons, regions} = clipPolygons(C, rings, {regions: before});
  tileset.aerodtClipRegions = regions;
  if (held?.aerodtAlwaysClip === true && regions !== null && regions === before && Array.isArray(held._polygons)
    && typeof held._totalPositions === 'number' && (held.extentsCount === regions || held.extentsCount === 0)) {
    held._polygons = polygons;
    held._totalPositions = -1;   // the engine looks at the outlines again only when the number of corners is another
    held.aerodtRevision = (held.aerodtRevision ?? 0) + 1;
    return 'changed';
  }
  // Kept on every tile, also where no outline is (clipping_memo.js): the first tile near a deck otherwise links a program
  // of its own in flight and the GPU stalls 120-160 ms (measured with the wider preset). Inside an outline the tileset is
  // cut away; everywhere else it is untouched.
  tileset.clippingPolygons = Object.assign(new C.ClippingPolygonCollection({polygons, quality: CLIP_QUALITY}), {aerodtAlwaysClip: true});
  return 'new';
}

const EVERY = 'for (int polygonIndex = 0; polygonIndex < u_polygonsLength; polygonIndex++) {';
const OWN = `vec4 aerodtOwn = getExtents(u_extentsLength + regionIndex);
    lastPolygonIndex = int(aerodtOwn.x + 0.5);
    int aerodtOutlines = int(aerodtOwn.y + 0.5);
    for (int polygonIndex = 0; polygonIndex < aerodtOutlines; polygonIndex++) {`;

// The engine's fragment shader with the walk kept to the pixel's own region, or null when it is another shader.
export function ownOutlinesShader(text) {
  return typeof text === 'string' && text.split(EVERY).length === 2 ? text.replace(EVERY, OWN) : null;
}

// Where the outlines of each region start in the engine's packed positions, and how many there are: [start, count, ...].
// The engine sorts them by region and writes for each: corners and region, south and west, height and width, the corners.
export function outlineStarts(packed, outlines, regions) {
  const starts = new Array(regions * 2).fill(0);
  let at = 0;
  for (let index = 0, last = -1; index < outlines; index++) {
    const corners = packed[2 * at], region = packed[2 * at + 1];
    if (!(corners >= 0) || !(region >= last) || region >= regions) return null;
    if (starts[2 * region + 1]++ === 0) starts[2 * region] = at;
    at += 3 + corners; last = region;
  }
  return starts;
}

export function installOutlineStarts(C) {
  const kind = C?.ClippingPolygonCollection?.prototype, update = kind?.update;
  if (typeof update !== 'function') return null;
  if (kind.aerodtOutlineStarts) return kind.aerodtOutlineStarts;
  const kit = {pictures: 0, uninstall() {kind.update = update; delete kind.aerodtOutlineStarts;}};
  let seen, made = null;
  // The starts go where the engine's own table of regions ends: it has two rows, one entry an outline, and uses one entry
  // a region. (There are at least as many outlines as regions.)
  function start(collection, command) {
    const table = collection._extentsFloat32View, texture = collection._extentsTexture, regions = collection.extentsCount;
    if (command.fragmentShaderSource !== seen) {seen = command.fragmentShaderSource; made = ownOutlinesShader(seen);}
    if (made === null || !texture?.copyFrom || !(table?.length >= regions * 8)) return;
    const starts = outlineStarts(collection._float32View, collection.length, regions);
    if (!starts) return;
    for (let region = 0; region < regions; region++) {
      table[4 * (regions + region)] = starts[2 * region];
      table[4 * (regions + region) + 1] = starts[2 * region + 1];
    }
    texture.copyFrom({source: {width: texture.width, height: texture.height, arrayBufferView: table}});
    command.fragmentShaderSource = made;
    kit.pictures++;
  }
  kind.update = function (frameState) {
    const before = this._signedDistanceComputeCommand;
    update.call(this, frameState);
    const command = this._signedDistanceComputeCommand;
    if (command && command !== before && this.aerodtAlwaysClip === true) start(this, command);
  };
  return kind.aerodtOutlineStarts = kit;
}

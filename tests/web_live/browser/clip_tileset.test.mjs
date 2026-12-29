import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cutTileset, installOutlineStarts, outlineStarts, ownOutlinesShader} from '../../../visualization/web/clip_tileset.js';

const RADIANS = Math.PI / 180, EAST_M = 111320 * Math.cos(37.5 * RADIANS), NORTH_M = 111320;
const square = (longitude, latitude, half) => [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  .map(([x, y]) => ({longitude: longitude + x * half / EAST_M, latitude: latitude + y * half / NORTH_M}));
const boundsOf = ring => ({
  west: Math.min(...ring.map(point => point.longitude)) * RADIANS, east: Math.max(...ring.map(point => point.longitude)) * RADIANS,
  south: Math.min(...ring.map(point => point.latitude)) * RADIANS, north: Math.max(...ring.map(point => point.latitude)) * RADIANS});

// The parts of Cesium 1.143 that matter here: a collection looks at its polygons again only when the number of corners
// is another, and a tile builds its commands again when the collection or its number of regions is another.
function cesium({measures = true} = {}) {
  class Rectangle {
    constructor(west = 0, south = 0, east = 0, north = 0) {Object.assign(this, {west, south, east, north});}
    static clone(from, result) {return Object.assign(result ?? new Rectangle(), {west: from.west, south: from.south, east: from.east, north: from.north});}
  }
  class ClippingPolygon {constructor({positions}) {this.positions = positions;} get length() {return this.positions.length;}}
  if (measures) ClippingPolygon.prototype.computeSphericalExtents = function (result) {return Object.assign(result ?? new Rectangle(), boundsOf(this.positions));};
  class ClippingPolygonCollection {
    constructor({polygons}) {this._polygons = [...polygons]; this._totalPositions = 0; this._extentsCount = 0; this.looks = 0;}
    get length() {return this._polygons.length;}
    get extentsCount() {return this._extentsCount;}
    update() {
      const corners = this._polygons.reduce((sum, polygon) => sum + polygon.length, 0);
      if (corners === this._totalPositions) return;
      this._totalPositions = corners; this.looks++;
      this._extentsCount = this.regions;
    }
  }
  return {Rectangle, ClippingPolygon, ClippingPolygonCollection, Cartesian3: {fromDegrees: (longitude, latitude) => ({longitude, latitude})}};
}
const city = count => Array.from({length: count}, (_, index) => square(126.80 + (index % 7) * 0.05, 37.40 + Math.floor(index / 7) * 0.05, 60));
// what the tileset does with its collection in a frame
const frame = tileset => {const held = tileset.clippingPolygons; if (held) {held.regions = tileset.aerodtClipRegions; held.update();}};

test('the buildings under the decks change the outlines of a city whose tiles stay as they are', () => {
  const C = cesium(), tileset = {clippingPolygons: undefined}, decks = city(28);
  assert.equal(cutTileset(C, tileset, decks), 'new');
  frame(tileset);
  const held = tileset.clippingPolygons;
  assert.equal(held.aerodtAlwaysClip, true);assert.equal(held.extentsCount, 33);assert.equal(held.looks, 1);
  // each deck's buildings stand beside it: more outlines, the same regions
  const hosts = decks.map(ring => square(ring[0].longitude + 0.0006, ring[0].latitude + 0.0004, 25));
  assert.equal(cutTileset(C, tileset, [...decks, ...hosts]), 'changed');
  assert.equal(tileset.clippingPolygons, held, 'the same collection, so no tile is built again');
  frame(tileset);
  assert.equal(held.extentsCount, 33);assert.equal(held.looks, 2);assert.equal(held.aerodtRevision, 1);
  assert.equal(held.length, 28 + 28 + 28 + 5, 'decks, buildings, a pin a region and the fillers');
});

test('a change that keeps the number of corners is looked at too', () => {
  const C = cesium(), tileset = {clippingPolygons: undefined}, decks = city(3);
  cutTileset(C, tileset, decks);frame(tileset);
  const moved = [decks[0], decks[1], square(126.95, 37.41, 60)];
  assert.equal(cutTileset(C, tileset, moved), 'changed');frame(tileset);
  assert.equal(tileset.clippingPolygons.looks, 2);
});

test('the same outlines handed over again cost nothing', () => {
  const C = cesium(), tileset = {clippingPolygons: undefined}, decks = city(4);
  cutTileset(C, tileset, decks);frame(tileset);
  assert.equal(cutTileset(C, tileset, decks), 'same');
  assert.equal(cutTileset(C, tileset, decks.map(ring => ring.map(point => ({...point})))), 'same', 'compared by value: a survey asked again makes new lists');
  frame(tileset);
  assert.equal(tileset.clippingPolygons.looks, 1);
});

test('fewer decks keep the regions the city has, more than it has cells for are a new collection', () => {
  const C = cesium(), tileset = {clippingPolygons: undefined};
  cutTileset(C, tileset, city(28));frame(tileset);
  const held = tileset.clippingPolygons;
  assert.equal(cutTileset(C, tileset, city(9)), 'changed', 'made up to the same number with polygons out at sea');
  frame(tileset);
  assert.equal(held.extentsCount, 33);
  assert.equal(cutTileset(C, tileset, city(35)), 'new');
  assert.notEqual(tileset.clippingPolygons, held);
  frame(tileset);
  assert.equal(cutTileset(C, tileset, []), 'new', 'no vertiport left: the city is whole again');
  assert.equal(tileset.clippingPolygons, undefined);
  assert.equal(cutTileset(C, tileset, city(2)), 'new');
  assert.equal(tileset.aerodtClipRegions, 2);
});

test('an engine whose regions cannot be planned gets a new collection each time, as before', () => {
  const C = cesium({measures: false}), tileset = {clippingPolygons: undefined};
  assert.equal(cutTileset(C, tileset, city(2)), 'new');
  assert.equal(cutTileset(C, tileset, city(3)), 'new');
});

// ---- the picture of distances
const WALK = `void main() {
    int lastPolygonIndex = 0;
    int regionIndex = getPolygonIndex(dimension, v_textureCoordinates);
    for (int polygonIndex = 0; polygonIndex < u_polygonsLength; polygonIndex++) {
        // one outline
    }
}`;
// As the engine packs them: sorted by region, two numbers a texel.
function pack(outlines) {
  const packed = [];
  for (const {region, corners} of [...outlines].sort((a, b) => a.region - b.region)) {
    packed.push(corners, region, 0, 0, 0, 0);
    for (let corner = 0; corner < corners; corner++) packed.push(corner, corner);
  }
  return new Float32Array(packed);
}

test('each region is told where its own outlines start and how many there are', () => {
  const outlines = [{region: 1, corners: 5}, {region: 0, corners: 4}, {region: 2, corners: 3}, {region: 1, corners: 7}];
  const packed = pack(outlines), starts = outlineStarts(packed, 4, 3);
  assert.deepEqual(starts, [0, 1, 7, 2, 25, 1]);
  for (let region = 0; region < 3; region++) assert.equal(packed[2 * starts[2 * region] + 1], region, 'an outline of that region starts there');
  assert.equal(outlineStarts(new Float32Array([4, 5, 0, 0]), 1, 3), null, 'a region the engine does not have');
  assert.equal(outlineStarts(new Float32Array(2), 3, 3), null, 'numbers that are not outlines');
});

test('the walk starts at the region of the pixel, and another shader is left alone', () => {
  const own = ownOutlinesShader(WALK);
  assert.match(own, /lastPolygonIndex = int\(aerodtOwn\.x \+ 0\.5\);/);
  assert.match(own, /polygonIndex < aerodtOutlines; polygonIndex\+\+/);
  assert.ok(!own.includes('u_polygonsLength'));
  assert.ok(own.indexOf('int regionIndex') < own.indexOf('getExtents(u_extentsLength + regionIndex)'), 'the region is known by then');
  assert.equal(ownOutlinesShader('void main() {}'), null);
  assert.equal(ownOutlinesShader(undefined), null);
});

test('only the pictures of a city that is always cut are told, and the engine can have its own way back', () => {
  const uploads = [];
  class Collection {
    constructor(always) {this.aerodtAlwaysClip = always;}
    get length() {return 4;}
    get extentsCount() {return 3;}
    update() {
      if (this._signedDistanceComputeCommand) return;
      this._float32View = pack([{region: 0, corners: 4}, {region: 1, corners: 5}, {region: 1, corners: 7}, {region: 2, corners: 3}]);
      this._extentsFloat32View = new Float32Array(4 * 2 * 4);   // two rows of one entry an outline
      this._extentsFloat32View.set([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
      this._extentsTexture = {width: 4, height: 2, copyFrom: ({source}) => uploads.push([...source.arrayBufferView])};
      this._signedDistanceComputeCommand = {fragmentShaderSource: WALK};
    }
  }
  const C = {ClippingPolygonCollection: Collection}, own = Collection.prototype.update;
  const kit = installOutlineStarts(C);
  assert.equal(installOutlineStarts(C), kit, 'once');
  const city = new Collection(true);
  city.update({});
  assert.equal(city._signedDistanceComputeCommand.fragmentShaderSource, ownOutlinesShader(WALK));
  assert.deepEqual(uploads[0].slice(0, 12), [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3], 'the regions themselves are untouched');
  assert.deepEqual(uploads[0].slice(12, 24), [0, 1, 0, 0, 7, 2, 0, 0, 25, 1, 0, 0]);
  city.update({});
  assert.equal(uploads.length, 1, 'a frame without a new picture changes nothing');
  const other = new Collection(false);
  other.update({});
  assert.equal(other._signedDistanceComputeCommand.fragmentShaderSource, WALK);
  assert.equal(kit.pictures, 1);
  kit.uninstall();
  assert.equal(Collection.prototype.update, own);
  assert.equal(installOutlineStarts({}), null);
});

test('the map and the flight room both cut their city this way', () => {
  const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
  const globe = read('visualization/web/globe.js');
  assert.match(globe, /import \{installOutlineStarts\} from '\.\/clip_tileset\.js';/);
  assert.match(globe, /tilesets:\(\)=>\[this\.buildings\?\.tileset,this\.vworld3d\?\.tileset\]/);
  assert.match(read('visualization/web/vertiport_world.js'), /if \(tileset && 'clippingPolygons' in tileset\) cutTileset\(C, tileset, this\.rings\);/);
  assert.match(globe, /installOutlineStarts\(C\);/);
  assert.match(read('solutions/aam/flight_simulation/ui/drone_buildings.js'), /cutTileset\(C, tileset, rings\) !== 'same'/);
  // The engine's distance texture is 4096 a side times `quality` (64 MB at 1): a handheld page asks for half the side
  // (2026-12-16, memory_class.js), everything else for all of it.
  assert.match(read('visualization/web/clip_tileset.js'), /new C\.ClippingPolygonCollection\(\{polygons, quality: CLIP_QUALITY\}\), \{aerodtAlwaysClip: true\}/);
  assert.match(read('visualization/web/clip_regions.js'), /export const CLIP_QUALITY = handheld\(\) \? \.5 : 1;/);
});

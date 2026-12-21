import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PIN_SLACK, REGIONS_MAX, REGION_PAD, clipPolygons, exactRegion, farRing, heldCount, installStatedBounds, pinBounds, planRegions, regionsHeld}
  from '../../../../digital_twin/visualization/web/clip_regions.js';

const RADIANS = Math.PI / 180, EAST_M = 111320 * Math.cos(37.5 * RADIANS), NORTH_M = 111320;
// A square outline `half` metres each way from its middle, in degrees.
const square = (longitude, latitude, half) => [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  .map(([x, y]) => ({longitude: longitude + x * half / EAST_M, latitude: latitude + y * half / NORTH_M}));
const boundsOf = ring => ({
  west: Math.min(...ring.map(point => point.longitude)) * RADIANS, east: Math.max(...ring.map(point => point.longitude)) * RADIANS,
  south: Math.min(...ring.map(point => point.latitude)) * RADIANS, north: Math.max(...ring.map(point => point.latitude)) * RADIANS});
const grown = (bounds, pad = REGION_PAD) => {
  const height = (bounds.north - bounds.south) * pad, width = (bounds.east - bounds.west) * pad;
  return {south: bounds.south - height, west: bounds.west - width, north: bounds.north + height, east: bounds.east + width};
};
const meet = (a, b) => !(Math.max(a.south, b.south) >= Math.min(a.north, b.north) || Math.max(a.west, b.west) >= Math.min(a.east, b.east));
const within = (inner, outer) => inner.south >= outer.south && inner.north <= outer.north && inner.west >= outer.west && inner.east <= outer.east;
const powerOfTwo = value => value > 0 && Number.isFinite(value) && value === 2 ** Math.round(Math.log2(value));

// The engine's own grouping of polygons into regions, as read from Cesium
// 1.143 (ClippingPolygonCollection): each polygon's bounds grown 2.5 sizes,
// joined to the first region it meets, which then takes in every other region
// it has grown into.
function engineRegions(bounds, pad = REGION_PAD) {
  const list = [];
  const join = (into, other) => Object.assign(into, {south: Math.min(into.south, other.south), west: Math.min(into.west, other.west),
    north: Math.max(into.north, other.north), east: Math.max(into.east, other.east)});
  bounds.forEach((each, index) => {
    const extent = grown(each, pad);
    let at = list.findIndex(entry => meet(entry.extent, extent));
    if (at === -1) {list.push({extent, members: [index]}); return;}
    const entry = list[at];
    entry.members.push(index); join(entry.extent, extent);
    for (let other = 0; other < list.length; other++) {
      if (other === at || !meet(list[other].extent, entry.extent)) continue;
      entry.members.push(...list[other].members); join(entry.extent, list[other].extent);
      list.splice(other, 1); if (other < at) at--; other = -1;
    }
  });
  return list;
}
// One over each span as the engine stores it: a 32-bit float.
const stored = extent => [Math.fround(1 / (extent.north - extent.south)), Math.fround(1 / (extent.east - extent.west))];

function cesium({measures = true} = {}) {
  class Rectangle {
    constructor(west = 0, south = 0, east = 0, north = 0) {Object.assign(this, {west, south, east, north});}
    static clone(from, result) {return Object.assign(result ?? new Rectangle(), {west: from.west, south: from.south, east: from.east, north: from.north});}
  }
  class ClippingPolygon {constructor({positions}) {this.positions = positions;}}
  if (measures) ClippingPolygon.prototype.computeSphericalExtents = function (result) {
    return Object.assign(result ?? new Rectangle(), boundsOf(this.positions));
  };
  return {Rectangle, ClippingPolygon, Cartesian3: {fromDegrees: (longitude, latitude) => ({longitude, latitude})}};
}

test('the engine has a cell for every region only at some counts', () => {
  for (let count = 0; count <= 25; count++) assert.equal(regionsHeld(count), true, `${count} regions each have a cell`);
  for (let count = 26; count <= 32; count++) assert.equal(regionsHeld(count), false, `${count} regions: five cells a side, 25 cells`);
  for (let count = 33; count <= 36; count++) assert.equal(regionsHeld(count), true, `${count} regions: six cells a side`);
  for (const count of [37, 48, 64, 65, 100]) assert.equal(regionsHeld(count), false);
  assert.equal(REGIONS_MAX, 36);
  assert.equal(heldCount(25), 25);
  assert.equal(heldCount(28), 33, '28 vertiports are made up to 33 regions');
  assert.equal(heldCount(36), 36);
  assert.equal(heldCount(37), null);
});

test('a region is pinned to spans the engine multiplies by exactly', () => {
  const outline = boundsOf(square(127.0716, 37.5154, 142));
  const {regions, fillers} = planRegions([outline]);
  assert.equal(regions.length, 1);
  assert.equal(fillers, 0);
  const [{region, pin, members}] = regions;
  assert.deepEqual(members, [0]);
  assert.ok(within(grown(outline), region), 'it holds what the engine would have made of the outline');
  for (const span of [region.north - region.south, region.east - region.west]) assert.ok(powerOfTwo(span), 'each span is a power of two (radians)');
  const natural = grown(outline);
  assert.ok(region.north - region.south < 2 * PIN_SLACK * (natural.north - natural.south), 'and less than twice what it has to hold');
  assert.ok(region.east - region.west < 2 * PIN_SLACK * (natural.east - natural.west));
  assert.equal(exactRegion(pin), true, 'grown the engine\'s way and stored as 32-bit floats, one over each span is a power of two');
  assert.deepEqual(stored(grown(pin)).map(powerOfTwo), [true, true]);
  assert.equal(exactRegion(outline), false, 'which an outline as it comes is not');
  const again = pinBounds(region);
  assert.ok(Math.abs((again.north - again.south) * (1 + 2 * REGION_PAD) - (region.north - region.south)) < 1e-15);
});

test('two vertiports in one band of latitude stay two regions, each exact', () => {
  // Jamsil and a deck 16 km west of it, half a kilometre north: the later one's
  // region covers the latitudes of the earlier one's outline, which is what
  // left the stadium standing.
  const jamsil = boundsOf(square(127.0716, 37.5154, 142)), west = boundsOf(square(126.8900, 37.5200, 110));
  const {regions, fillers} = planRegions([jamsil, west]);
  assert.equal(regions.length, 2);
  assert.equal(fillers, 0);
  assert.ok(regions[1].region.south < jamsil.north && regions[1].region.north > jamsil.south, 'the bands do overlap');
  assert.equal(meet(regions[0].region, regions[1].region), false);
  for (const {pin} of regions) assert.equal(exactRegion(pin), true);
});

test('outlines whose regions would meet are one region that holds them all', () => {
  const deck = boundsOf(square(127.0276, 37.4979, 70)), host = boundsOf(square(127.0290, 37.4985, 25)), far = boundsOf(square(126.9780, 37.5665, 60));
  const {regions} = planRegions([deck, far, host]);
  assert.equal(regions.length, 2);
  const shared = regions.find(each => each.members.includes(0));
  assert.deepEqual([...shared.members].sort(), [0, 2], 'a building beside its deck is in the deck\'s region');
  assert.ok(within(grown(deck), shared.region) && within(grown(host), shared.region));
  assert.equal(exactRegion(shared.pin), true);
});

test('the count is made up to one the engine has cells for', () => {
  const spread = count => Array.from({length: count}, (_, index) => boundsOf(square(126.80 + (index % 7) * 0.05, 37.40 + Math.floor(index / 7) * 0.05, 60)));
  assert.equal(planRegions(spread(25)).fillers, 0);
  const twentyEight = planRegions(spread(28));
  assert.equal(twentyEight.regions.length, 28);
  assert.equal(twentyEight.fillers, 5, '28 regions have 25 cells; 33 have 36');
  assert.equal(planRegions(spread(26)).fillers, 7);
  assert.equal(planRegions(spread(33)).fillers, 0);
  assert.equal(planRegions([]).regions.length, 0);
  assert.equal(planRegions([]).fillers, 0);
});

test('more outlines than the engine can ever hold are joined, nearest first', () => {
  const bounds = Array.from({length: 40}, (_, index) => boundsOf(square(126.60 + index * 0.02, 37.50, 50)));
  const {regions, fillers} = planRegions(bounds);
  assert.equal(regions.length, REGIONS_MAX);
  assert.equal(fillers, 0);
  assert.deepEqual(regions.flatMap(each => each.members).sort((a, b) => a - b), bounds.map((_, index) => index), 'every outline is in exactly one region');
  for (const each of regions) {
    assert.equal(exactRegion(each.pin), true);
    for (const member of each.members) assert.ok(within(grown(bounds[member]), each.region));
    if (each.members.length > 1) assert.equal(Math.abs(each.members[0] - each.members[1]), 1, 'neighbours were joined, not far ends');
  }
  for (let a = 0; a < regions.length; a++) for (let b = a + 1; b < regions.length; b++) assert.equal(meet(regions[a].region, regions[b].region), false);
});

test('the far polygons are nowhere near a city and apart from one another', () => {
  const rings = Array.from({length: 40}, (_, index) => farRing(index));
  for (const ring of rings) {
    assert.equal(ring.length, 3);
    assert.ok(ring.every(point => point.longitude < 110 && point.latitude < 12), 'far south-west of Korea, where no city is streamed');
  }
  const regions = engineRegions(rings.map(boundsOf));
  assert.equal(regions.length, 40, 'each is a region of its own');
});

test('the engine, grouping what it is handed, makes the planned regions and every one that cuts is exact', () => {
  const C = cesium();
  // 28 vertiports over a city, some with the buildings they stand in beside them.
  const rings = [];
  for (let index = 0; index < 28; index++) {
    const longitude = 126.82 + (index % 6) * 0.047 + (index % 5) * 0.003, latitude = 37.44 + Math.floor(index / 6) * 0.036 + (index % 4) * 0.002;
    rings.push(square(longitude, latitude, 55 + (index % 5) * 22));
    if (index % 3 === 0) rings.push(square(longitude + 0.0011, latitude + 0.0004, 30));
    if (index % 7 === 0) rings.push(square(longitude - 0.0013, latitude - 0.0006, 18));
  }
  const {polygons, regions, fillers} = clipPolygons(C, rings);
  assert.equal(fillers, 5);
  assert.equal(regions, 33);
  assert.equal(polygons.length, rings.length + 28 + fillers, 'the outlines, one pinning polygon a region, and the fillers');
  assert.ok(polygons.every(polygon => polygon.aerodtFrozen === true));
  const pins = polygons.filter(polygon => polygon.aerodtBounds);
  assert.equal(pins.length, 28);
  assert.ok(pins.every(polygon => polygon.positions.every(point => point.longitude < 110)), 'a pinning polygon is far away: it cuts nothing');
  const stated = pins[0].computeSphericalExtents();
  assert.deepEqual({...stated}, {...pins[0].aerodtBounds}, 'it states its bounds');
  assert.notEqual(stated, pins[0].aerodtBounds, 'as a copy the engine may write to');
  assert.deepEqual({...polygons[0].computeSphericalExtents()}, {west: boundsOf(rings[0]).west, south: boundsOf(rings[0]).south, east: boundsOf(rings[0]).east, north: boundsOf(rings[0]).north},
    'an outline is still measured');
  const made = engineRegions(polygons.map(polygon => polygon.computeSphericalExtents()));
  assert.equal(made.length, regions, 'the engine makes as many regions as were planned');
  assert.equal(regionsHeld(made.length), true);
  for (const region of made) {
    const cuts = region.members.some(member => member < rings.length);
    if (cuts) assert.deepEqual(stored(region.extent).map(powerOfTwo), [true, true], 'a region with outlines in it is multiplied by exactly');
  }
  // Without the pins the same outlines are 28 regions, none of them exact.
  const bare = engineRegions(rings.map(boundsOf));
  assert.equal(bare.length, 28);
  assert.equal(regionsHeld(bare.length), false);
  assert.ok(bare.every(region => !stored(region.extent).every(powerOfTwo)));
});

test('an engine that cannot be told bounds is handed the outlines alone', () => {
  const C = cesium({measures: false});
  assert.equal(installStatedBounds(C), false);
  const rings = [square(127.07, 37.51, 100), square(126.98, 37.56, 60)];
  const {polygons, regions, fillers} = clipPolygons(C, rings);
  assert.equal(polygons.length, 2);
  assert.equal(regions, null);
  assert.equal(fillers, 0);
  assert.deepEqual(clipPolygons(cesium(), []).polygons, []);
});

test('bounds are stated once per engine, and other polygons are left to it', () => {
  const C = cesium(), measure = C.ClippingPolygon.prototype.computeSphericalExtents;
  assert.equal(installStatedBounds(C), true);
  const wrapped = C.ClippingPolygon.prototype.computeSphericalExtents;
  assert.notEqual(wrapped, measure);
  assert.equal(installStatedBounds(C), true);
  assert.equal(C.ClippingPolygon.prototype.computeSphericalExtents, wrapped, 'not wrapped twice');
  const plain = new C.ClippingPolygon({positions: square(127, 37.5, 40)});
  assert.deepEqual({...plain.computeSphericalExtents()}, {...measure.call(plain)});
});

test('the globe hands the engine the planned polygons, on every tile', () => {
  const globeSource = readFileSync(new URL('../../../../digital_twin/visualization/web/globe.js', import.meta.url), 'utf8');
  assert.match(globeSource, /import \{clipPolygons,CLIP_QUALITY\} from '\.\/clip_regions\.js';/);
  assert.match(globeSource, /const \{polygons, regions\} = clipPolygons\(C, rings\);/);
  // The engine's distance texture is 4096 a side times `quality` (64 MB at 1): a handheld page asks for half the side
  // (2026-12-16, memory_class.js), everything else for all of it. Both places that make a collection pass it.
  assert.match(globeSource, /new C\.ClippingPolygonCollection\(\{polygons, quality: CLIP_QUALITY\}\), \{aerodtAlwaysClip: true\}/);
  const drone = readFileSync(new URL('../../../../user_application/web/domains/drone/drone_buildings.js', import.meta.url), 'utf8');
  assert.match(drone, /new C\.ClippingPolygonCollection\(\{polygons, quality: CLIP_QUALITY\}\), \{aerodtAlwaysClip: true\}/);
  const regions = readFileSync(new URL('../../../../digital_twin/visualization/web/clip_regions.js', import.meta.url), 'utf8');
  assert.match(regions, /export const CLIP_QUALITY = handheld\(\) \? \.5 : 1;/);
});

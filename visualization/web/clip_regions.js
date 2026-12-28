// Outlines a streamed city is cut to, handed to the engine so that it cuts to
// every one of them.
//
// Cesium (1.143) does not test a fragment against the outlines themselves. It
// groups them into regions -- each outline's bounds grown 2.5 times its size on
// every side, joined where they meet -- draws one signed-distance picture per
// region into the cells of one texture, and has each vertex of a tile say
// which region it is in and where. Two things in that go wrong with as many
// outlines as a city of vertiports has (measured 2026-11-23, 28 vertiports,
// ANGLE on Direct3D 11; evidence in
// data/workspace/logs/runs/20261122T194500Z-deck-host-buildings):
//
// * The vertex keeps the place it has in the region "nearest" to it, and takes
//   a later region's instead when that one is nearer along either axis alone.
//   Inside its own region the distance should be exactly nothing, so no later
//   region can be nearer. It is the leftover of a rounded multiplication
//   instead, and a later region in the same band of latitude or longitude has
//   a leftover of its own: about every other vertex was handed to a region
//   kilometres away, and the building stood. Jamsil was cut only when it was
//   the last outline in the list. The multiplication is by one over the
//   region's span, so a region whose spans are powers of two is multiplied
//   exactly and its distance is exactly nothing: each group of outlines is
//   therefore given one more polygon that cuts nothing and whose stated bounds
//   make the region just that size (`pin`).
// * The texture has ceil(log2(regions)) cells a side. That holds every region
//   up to 25, and 33 to 36; with 26 to 32, or more than 36, the last ones have
//   no cell and are never cut (28 vertiports: the last three). The count is
//   therefore made up to one that fits with polygons far out at sea
//   (`fillers`), and groups are joined, nearest first, above the most there
//   can be.
//
// Display only. Both are the engine's own behaviour: revalidate against the
// Cesium source when upgrading (ClippingPolygonCollection, the model's clipping
// polygons stage, PolygonSignedDistanceFS).

import {handheld} from './memory_class.js';

// The engine draws every region's signed distances into one square float texture, 4096 pixels a side times the
// collection's `quality`: 64 MB at 1, whatever the outlines. A handheld page (memory_class.js) takes half the side,
// 16 MB: a deck's edge is then cut to about two metres instead of one. Passed where a collection is made.
export const CLIP_QUALITY = handheld() ? .5 : 1;
// How far the engine grows an outline's bounds into a region, in outline sizes.
export const REGION_PAD = 2.5;
// The most regions the engine's texture has cells for.
export const REGIONS_MAX = 36;
// A pinned region is this much larger than what it has to hold, so nothing in
// it comes to lie on its edge.
export const PIN_SLACK = 1.04;

// Whether the engine's texture has a cell for every one of `count` regions.
export function regionsHeld(count) {
  if (!Number.isInteger(count) || count < 0) return false;
  if (count <= 2) return true;
  return Math.ceil(Math.log2(count)) ** 2 >= count;
}
// The smallest count from `count` up that it has, or null beyond the most.
export function heldCount(count) {
  for (let next = count; next <= REGIONS_MAX; next++) if (regionsHeld(next)) return next;
  return null;
}

// Bounds are {south, west, north, east} in radians, as the engine measures a
// polygon (ClippingPolygon.computeSphericalExtents).
const grown = (bounds, pad) => {
  const height = Math.max((bounds.north - bounds.south) * pad, 0), width = Math.max((bounds.east - bounds.west) * pad, 0);
  return {south: bounds.south - height, west: bounds.west - width, north: bounds.north + height, east: bounds.east + width};
};
const joined = (a, b) => ({south: Math.min(a.south, b.south), west: Math.min(a.west, b.west), north: Math.max(a.north, b.north), east: Math.max(a.east, b.east)});
// The engine's own test (Rectangle.simpleIntersection): touching is not meeting.
const meet = (a, b) => !(Math.max(a.south, b.south) >= Math.min(a.north, b.north) || Math.max(a.west, b.west) >= Math.min(a.east, b.east));
const powerOfTwo = value => Number.isFinite(value) && value > 0 && value === 2 ** Math.round(Math.log2(value));

// The region a group of outlines is given: round what it has to hold, each
// span the next power of two up.
function pinnedRegion(held, slack) {
  const lat = 2 ** Math.ceil(Math.log2((held.north - held.south) * slack)), lon = 2 ** Math.ceil(Math.log2((held.east - held.west) * slack));
  const middleLat = (held.south + held.north) / 2, middleLon = (held.west + held.east) / 2;
  return {south: middleLat - lat / 2, north: middleLat + lat / 2, west: middleLon - lon / 2, east: middleLon + lon / 2};
}
// The bounds that the engine grows into exactly `region`: its middle part.
export function pinBounds(region, pad = REGION_PAD) {
  const share = 1 / (1 + 2 * pad), lat = (region.north - region.south) * share, lon = (region.east - region.west) * share;
  const middleLat = (region.south + region.north) / 2, middleLon = (region.west + region.east) / 2;
  return {south: middleLat - lat / 2, north: middleLat + lat / 2, west: middleLon - lon / 2, east: middleLon + lon / 2};
}
// Whether the engine, growing `bounds` its own way and storing one over each
// span as a 32-bit float, ends with powers of two.
export function exactRegion(bounds, pad = REGION_PAD) {
  const region = grown(bounds, pad);
  return powerOfTwo(Math.fround(1 / (region.north - region.south))) && powerOfTwo(Math.fround(1 / (region.east - region.west)));
}

// From the bounds of every outline, the regions the engine is to make of them:
// which outlines each holds (`members`, indices into `bounds`), the bounds its
// pinning polygon states (`pin`), and how many far-off polygons make the count
// up to one the texture has cells for (`fillers`). `keep`: how many regions the city has now. The count is made up to that
// where it can be, because as long as it stays the same the city's tiles need not be built again (clip_tileset.js).
export function planRegions(bounds, {pad = REGION_PAD, slack = PIN_SLACK, limit = REGIONS_MAX, keep = 0} = {}) {
  let groups = (bounds ?? []).map((each, index) => ({members: [index], held: grown(each, pad)}));
  // Regions that meet are joined by the engine, and the joined one is no
  // longer the pinned size: they are joined here first, until none meet.
  const settle = () => {
    for (;;) {
      for (const group of groups) group.region ??= pinnedRegion(group.held, slack);
      let found = null;
      for (let a = 0; a < groups.length && !found; a++) {
        for (let b = a + 1; b < groups.length; b++) if (meet(groups[a].region, groups[b].region)) {found = [a, b]; break;}
      }
      if (!found) return;
      const [a, b] = found;
      groups[a] = {members: [...groups[a].members, ...groups[b].members], held: joined(groups[a].held, groups[b].held)};
      groups.splice(b, 1);
    }
  };
  settle();
  // More than the texture can ever hold: the two nearest become one region,
  // a coarser picture of both rather than no cut at one of them.
  while (groups.length > limit) {
    let nearest = null, least = Infinity;
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        const one = groups[a].region, other = groups[b].region;
        const apart = Math.hypot((one.south + one.north - other.south - other.north) / 2, (one.west + one.east - other.west - other.east) / 2);
        if (apart < least) {least = apart; nearest = [a, b];}
      }
    }
    const [a, b] = nearest;
    groups[a] = {members: [...groups[a].members, ...groups[b].members], held: joined(groups[a].held, groups[b].held)};
    groups.splice(b, 1);
    settle();
  }
  const count = keep >= groups.length && keep <= limit && regionsHeld(keep) ? keep : heldCount(groups.length) ?? groups.length;
  return {regions: groups.map(group => ({members: group.members, region: group.region, pin: pinBounds(group.region, pad)})), fillers: count - groups.length};
}

// A small triangle where no city is, one for each index: far from every
// outline and from one another, so each is a region of its own.
export function farRing(index) {
  const longitude = 100 + (index % 12) * 0.5, latitude = 4 + Math.floor(index / 12) * 0.5;
  return [{longitude, latitude}, {longitude: longitude + 0.001, latitude}, {longitude, latitude: latitude + 0.001}];
}

// Lets a polygon state its bounds instead of having them measured: one that
// carries `aerodtBounds` (a Rectangle) answers with it. Every other polygon
// is measured by the engine as before.
export function installStatedBounds(C) {
  const polygon = C?.ClippingPolygon?.prototype, measure = polygon?.computeSphericalExtents;
  if (typeof measure !== 'function' || typeof C.Rectangle?.clone !== 'function') return false;
  if (polygon.aerodtStatedBounds) return true;
  polygon.computeSphericalExtents = function (result) {
    return this.aerodtBounds ? C.Rectangle.clone(this.aerodtBounds, result) : measure.call(this, result);
  };
  polygon.aerodtStatedBounds = true;
  return true;
}

// The engine's polygons for these outlines ([{longitude, latitude}, ...] in
// degrees each): one per outline, then one pinning polygon per region and the
// fillers. `regions` is how many regions the engine will make of them (null
// where the engine cannot be told bounds: the outlines alone, as before).
export function clipPolygons(C, rings, {regions: keep} = {}) {
  // Never edited once built (a changed outline is a new polygon), so each
  // keeps the rectangle it first computes (clipping_memo.js).
  const polygonOf = ring => Object.assign(new C.ClippingPolygon({
    positions: ring.map(point => C.Cartesian3.fromDegrees(point.longitude, point.latitude))}), {aerodtFrozen: true});
  const polygons = rings.map(polygonOf);
  if (!polygons.length || !installStatedBounds(C)) return {polygons, regions: null, fillers: 0};
  const plan = planRegions(polygons.map(polygon => polygon.computeSphericalExtents()), {keep: keep ?? 0});
  let far = 0, pinned = 0;
  for (const {pin} of plan.regions) {
    if (!exactRegion(pin)) continue;
    polygons.push(Object.assign(polygonOf(farRing(far++)), {aerodtBounds: new C.Rectangle(pin.west, pin.south, pin.east, pin.north)}));
    pinned++;
  }
  for (let index = 0; index < plan.fillers; index++) polygons.push(polygonOf(farRing(far++)));
  return {polygons, regions: plan.regions.length + plan.fillers, fillers: plan.fillers, pinned};
}

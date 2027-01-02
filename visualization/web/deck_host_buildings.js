// The buildings a vertiport stands in, as outlines a streamed city can be cut to.
//
// A deck placed on a building takes the building's ground. The extruded city
// knows every building it draws and drops the whole of any whose footprint
// runs into a deck. A streamed photo mesh knows no buildings, only surface:
// cut to the deck's own outline, a stadium the deck stands in is left as a
// horseshoe of stands round it, and an office block as a slice of wall beside
// the cladding. So the footprints of those same buildings are asked for here
// -- from the cells the extruded city is built from -- and handed back as
// outlines for the mesh to be cut to as well.
//
// Only what has to be: a building wholly under a deck is already gone with the
// deck's own outline, so only the ones that reach outside it are returned.
// Presentation only. Nothing is removed from any data; take the vertiport away
// and its buildings are back.
import {atOnce, inTurns} from './in_turns.js';

// One cell of the building service, in degrees (the extruded city's own).
export const CELL_DEGREES = 0.01;
// How far a building's outline is pushed out before the mesh is cut to it. A
// footprint is the wall at the ground; the mesh has eaves, canopies and a
// metre or two of its own error, and a sliver of roof left hanging is worse
// than a metre of pavement gone with it.
export const HOST_OUTSET_M = 3;
// A clipping outline is walked for every texel of the mask it is drawn into:
// more points than this are thinned evenly, and more buildings than this are
// cut back to the largest.
export const HOST_POINTS_MAX = 72, HOSTS_MAX = 220;
// Cells whose buildings could not be fetched are asked for again this many
// times, this long apart.
export const HOST_RETRIES = 3, HOST_RETRY_MS = 20000;
// A footprint is what the register calls the building, and that is not always
// all of it: the arena the Jamsil deck stands in is registered with an outline
// of 6,800 m2, a good deal less than the building in the photo mesh, so with
// that outline gone its outer ring would still stand round the deck. Where a
// deck has taken a building's place, the mesh is
// therefore cleared a little further out as well -- as far as the nearest
// building that is left standing, less a gap, and never more than this. A deck
// on open ground has displaced nothing and gets none of it, so a viaduct that
// passes a riverside deck is not cut. Kiosks and sheds do not stop it: a
// neighbour is a building with a floor area and a storey.
export const HOST_REACH_M = 40, NEIGHBOUR_GAP_M = 2;
export const NEIGHBOUR_MIN_M2 = 60, NEIGHBOUR_MIN_HEIGHT_M = 3.5;

const METRES_PER_DEGREE = 111320;

export async function fetchBuildings(column, row, {signal} = {}) {
  const timeout = AbortSignal.timeout(25000);
  const response = await fetch(`/api/visualization/vworld/buildings/${column}/${row}`,
    {priority:'low',signal: signal ? AbortSignal.any([signal, timeout]) : timeout});
  if (!response.ok) throw new Error('Building provider unavailable');
  return response.json();
}

function boundsOf(ring) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const {longitude, latitude} of ring) {
    if (longitude < west) west = longitude;
    if (longitude > east) east = longitude;
    if (latitude < south) south = latitude;
    if (latitude > north) north = latitude;
  }
  return {west, south, east, north};
}

// The cells a ring touches, as [column, row] pairs.
export function cellsUnder(ring) {
  const {west, south, east, north} = ring.bounds ?? boundsOf(ring);
  const cells = [];
  if (![west, south, east, north].every(Number.isFinite)) return cells;
  for (let column = Math.floor(west / CELL_DEGREES); column <= Math.floor(east / CELL_DEGREES); column++) {
    for (let row = Math.floor(south / CELL_DEGREES); row <= Math.floor(north / CELL_DEGREES); row++) cells.push([column, row]);
  }
  return cells;
}

// A footprint as the service gives it ([[longitude, latitude], ...], closed
// on its first point) made ready to cut with: opened, thinned to `limit`
// points and pushed `metres` out from its middle. Null for one too small to be
// a polygon.
export function hostOutline(outer, {metres = HOST_OUTSET_M, limit = HOST_POINTS_MAX} = {}) {
  let points = (outer ?? []).filter(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]));
  if (points.length > 1 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) points = points.slice(0, -1);
  if (points.length < 3) return null;
  if (points.length > limit) {
    const kept = [];
    for (let index = 0; index < limit; index++) kept.push(points[Math.floor(index * points.length / limit)]);
    points = kept;
  }
  const middle = points.reduce((sum, [x, y]) => [sum[0] + x / points.length, sum[1] + y / points.length], [0, 0]);
  const east = METRES_PER_DEGREE * (Math.cos(middle[1] * Math.PI / 180) || 1e-9), north = METRES_PER_DEGREE;
  let area = 0;
  const ring = points.map(([longitude, latitude], index) => {
    const [nextX, nextY] = points[(index + 1) % points.length];
    area += (longitude - middle[0]) * east * (nextY - middle[1]) * north - (nextX - middle[0]) * east * (latitude - middle[1]) * north;
    const dx = (longitude - middle[0]) * east, dy = (latitude - middle[1]) * north, away = Math.hypot(dx, dy);
    if (!(away > 0)) return {longitude, latitude};
    return {longitude: longitude + dx / away * metres / east, latitude: latitude + dy / away * metres / north};
  });
  ring.bounds = boundsOf(ring);
  ring.area_m2 = Math.abs(area) / 2;
  return ring;
}

// From buildings as the service gives them, the outlines of the ones a deck
// stands in. `decks` are the decks' own outlines ([{longitude, latitude}, ...]
// each); `clips` the same decks as the mesh is already cut to them. `overlaps`
// and `inside` are the footprint tests the map uses everywhere else.
export function hostOutlines(decks, clips, buildings, tests) {return atOnce(outlineSteps(decks, clips, buildings, tests));}
// The same search as steps: it may be left after every few buildings.
function* outlineSteps(decks, clips, buildings, {overlaps, inside, limit = HOSTS_MAX} = {}) {
  const hosts = [], seen = new Set();
  let at = 0;
  for (const building of buildings ?? []) {
    if ((++at & 15) === 0) yield;
    for (const part of building?.rings ?? []) {
      const outer = part?.outer;
      if (!Array.isArray(outer) || outer.length < 4 || !overlaps(decks, outer)) continue;
      // Wholly under a deck: the deck's own outline has already taken it.
      if (outer.every(([longitude, latitude]) => inside(clips, longitude, latitude))) continue;
      const key = `${building.id ?? ''}|${outer.length}|${outer[0][0]},${outer[0][1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ring = hostOutline(outer);
      if (ring) hosts.push(ring);
    }
  }
  return hosts.sort((a, b) => b.area_m2 - a.area_m2).slice(0, limit);
}

const segmentDistance = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
};
// How near two closed outlines in local metres come to one another: every
// corner of each against every side of the other.
function outlineGap(a, b) {
  let gap = Infinity;
  // Avoid constructing iterators for every edge pair during a city survey.
  for (let side = 0; side < 2; side++) {
    const from = side ? b : a, to = side ? a : b;
    for (let j = 0; j < from.length; j++) {
      const p = from[j];
      for (let index = 0; index < to.length; index++) {
        const start = to[index], end = to[(index + 1) % to.length];
        gap = Math.min(gap, segmentDistance(p[0], p[1], start[0], start[1], end[0], end[1]));
      }
    }
  }
  return gap;
}
function openLocalRing(outer, local) {
  const points = new Array(outer.length - 1);
  for (let i = 0; i < points.length; i++) points[i] = local(outer[i][0], outer[i][1]);
  return points;
}
function footprintArea(points) {
  let sum = 0;
  for (let index = 0; index < points.length; index++) {
    const point = points[index], next = points[(index + 1) % points.length];
    sum += point[0] * next[1] - next[0] * point[1];
  }
  return Math.abs(sum) / 2;
}

// Neighbour tests use the actual extents of each response. A footprint can
// cross a tile boundary or contain several outer rings. The requested cell
// number alone would miss part of the search at a seam.
function extentOf(buildings) {
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
  for(const b of buildings)for(const part of b?.rings??[]){
    const outer=part?.outer;
    if(!Array.isArray(outer)||outer.length<4)continue;
    for(const p of outer){
      west=Math.min(west,p[0]);east=Math.max(east,p[0]);
      south=Math.min(south,p[1]);north=Math.max(north,p[1]);
    }
  }
  return {west,south,east,north};
}
function* nearby(cells,middle,east,north,span) {
  for(const {items,box} of cells){
    if((box.west-middle[0])*east>span||(middle[0]-box.east)*east>span||
       (box.south-middle[1])*north>span||(middle[1]-box.north)*north>span)continue;
    yield* items;
  }
}

// How far beyond its own outline the mesh round one deck may be cleared: 0 for
// a deck that stands in no building; otherwise out to the nearest neighbour
// left standing, less a gap, and at most `HOST_REACH_M`.
export function hostReach(deck, buildings, tests) {return atOnce(reachSteps(deck, buildings, tests));}
function* reachSteps(deck, buildings, {overlaps, limit = HOST_REACH_M, cells} = {}) {
  const middle = deck.reduce((sum, point) => [sum[0] + point.longitude / deck.length, sum[1] + point.latitude / deck.length], [0, 0]);
  const east = METRES_PER_DEGREE * (Math.cos(middle[1] * Math.PI / 180) || 1e-9), north = METRES_PER_DEGREE;
  const local = (longitude, latitude) => [(longitude - middle[0]) * east, (latitude - middle[1]) * north];
  const ring = deck.map(point => local(point.longitude, point.latitude));
  const span = Math.max(...ring.map(([x, y]) => Math.hypot(x, y))) + limit + NEIGHBOUR_GAP_M;
  let hosted = false, nearest = Infinity;
  const candidates = cells ? nearby(cells,middle,east,north,span) : buildings;
  let at = 0;
  for (const building of candidates ?? []) {
    if ((++at & 15) === 0) yield;
    for (const part of building?.rings ?? []) {
      const outer = part?.outer;
      if (!Array.isArray(outer) || outer.length < 4) continue;
      // A city-wide survey tests each deck against many remote cells.
      // Reject them before materialising a local polygon per deck. Keep
      // the exact same vertex test (including the omitted closing point).
      let near = false;
      for (let i = 0; i < outer.length - 1; i++) {
        const point = outer[i];
        if (Math.abs((point[0] - middle[0]) * east) <= span &&
            Math.abs((point[1] - middle[1]) * north) <= span) {near = true; break;}
      }
      if (!near) continue;
      if (overlaps([deck], outer)) {hosted = true; continue;}
      if (!(Number(building.height_m) > NEIGHBOUR_MIN_HEIGHT_M)) continue;
      const points = openLocalRing(outer, local);
      if (!(footprintArea(points) >= NEIGHBOUR_MIN_M2)) continue;
      nearest = Math.min(nearest, outlineGap(points, ring));
    }
  }
  if (!hosted) return 0;
  return Math.max(0, Math.min(limit, Math.floor((nearest - NEIGHBOUR_GAP_M) * 10) / 10));
}

// The neighbours that stand on a deck's plot, the few metres round it a forecourt is laid on: outlines that do not run
// into the deck and come nearer to it than `metres`. A shed counts: nobody paves through one.
export const PLOT_M = 3, SHED_MIN_M2 = 12;
export function plotNeighbours(deck, buildings, tests) {return atOnce(besideSteps(deck, buildings, tests));}
function* besideSteps(deck, buildings, {overlaps, metres = PLOT_M, cells} = {}) {
  const middle = deck.reduce((sum, point) => [sum[0] + point.longitude / deck.length, sum[1] + point.latitude / deck.length], [0, 0]);
  const east = METRES_PER_DEGREE * (Math.cos(middle[1] * Math.PI / 180) || 1e-9), north = METRES_PER_DEGREE;
  const local = (longitude, latitude) => [(longitude - middle[0]) * east, (latitude - middle[1]) * north];
  const ring = deck.map(point => local(point.longitude, point.latitude)), found = [];
  const low = [0, 1].map(k => Math.min(...ring.map(p => p[k])) - metres), high = [0, 1].map(k => Math.max(...ring.map(p => p[k])) + metres);
  let at = 0;
  for (const building of (cells ? nearby(cells, middle, east, north, Math.max(...ring.map(([x, y]) => Math.hypot(x, y))) + metres) : buildings) ?? []) {
    if ((++at & 15) === 0) yield;
    for (const part of building?.rings ?? []) {
      const outer = part?.outer;
      if (!Array.isArray(outer) || outer.length < 4) continue;
      let west = Infinity, south = Infinity, most = -Infinity, top = -Infinity;
      for (let i = 0; i < outer.length; i++) {
        const point = outer[i];
        west = Math.min(west, point[0]); most = Math.max(most, point[0]);
        south = Math.min(south, point[1]); top = Math.max(top, point[1]);
      }
      if ((west - middle[0]) * east > high[0] || (most - middle[0]) * east < low[0] ||
          (south - middle[1]) * north > high[1] || (top - middle[1]) * north < low[1]) continue;
      const points = openLocalRing(outer, local);
      if (footprintArea(points) < SHED_MIN_M2 || outlineGap(points, ring) >= metres || overlaps([deck], outer)) continue;
      found.push(outer.slice(0, -1).map(([x, y]) => [x, y]));
    }
  }
  return found;
}

export class HostBuildings {
  constructor({load = fetchBuildings, overlaps, inside} = {}) {
    Object.assign(this, {load, overlaps, inside});
    // What each cell answered, kept: a deck that is put back where it was asks nothing.
    this.cells = new Map();
    this.extents = new WeakMap();
    this.pending = new Map();
    this.slots = 2;
    this.waiters = [];
  }
  // Fifty background footprint requests used to fill the same connections
  // the visible ground and route heights need. Keep two in flight across
  // edits, sharing an in-progress read only within its cancellation scope.
  async read(key, column, row, signal) {
    if (this.slots) this.slots--;
    else await new Promise(resolve => this.waiters.push(resolve));
    try {
      signal?.throwIfAborted();
      if (!this.cells.has(key)) {
        const answer = await this.load(column, row, {signal});
        signal?.throwIfAborted();
        this.cells.set(key, answer?.buildings ?? []);
      }
    } finally {
      if (this.waiters.length) this.waiters.shift()();
      else this.slots++;
    }
  }
  cell(key, column, row, signal) {
    const pending = this.pending.get(key);
    if (pending && pending.signal === signal) return pending.promise;
    const request = {signal};
    request.promise = this.read(key, column, row, signal).finally(() => {
      if (this.pending.get(key) === request) this.pending.delete(key);
    });
    this.pending.set(key, request);
    return request.promise;
  }
  // The outlines of every building these decks stand in. Cells that could not
  // be fetched are left out and named in `failed`, so the caller can ask again.
  async under(decks, clips, {signal} = {}) {
    const wanted = new Map();
    for (const deck of decks ?? []) for (const [column, row] of cellsUnder(deck)) wanted.set(`${column},${row}`, [column, row]);
    const failed = [];
    await Promise.all([...wanted].map(async ([key, [column, row]]) => {
      if (this.cells.has(key)) return;
      try {await this.cell(key, column, row, signal);}
      catch {failed.push(key);}
    }));
    // From here on it is arithmetic over every building of some fifty cells: 88 ms in one piece on a fast desktop, in
    // the middle of the first gesture. It takes turns with the pictures instead (in_turns.js).
    return inTurns(this.surveySteps(decks ?? [], clips, wanted, failed));
  }
  * surveySteps(decks, clips, wanted, failed) {
    const buildings = [], cells = [];
    for (const key of wanted.keys()) {
      yield;
      const items=this.cells.get(key);
      if(!items?.length)continue;
      let box=this.extents.get(items);
      if(!box)this.extents.set(items,box=extentOf(items));
      cells.push({items,box});
      for(const building of items)buildings.push(building);
    }
    const hosts = yield* outlineSteps(decks, clips, buildings, {overlaps: this.overlaps, inside: this.inside});
    // One answer per deck, in the order the decks were given.
    const reaches = [];
    for (const deck of decks) {reaches.push(yield* reachSteps(deck, buildings, {overlaps: this.overlaps, cells})); yield;}
    const beside = [];
    for (const deck of decks) {beside.push(yield* besideSteps(deck, buildings, {overlaps: this.overlaps, cells})); yield;}
    return {hosts, reaches, beside, failed, cells: wanted.size};
  }
}

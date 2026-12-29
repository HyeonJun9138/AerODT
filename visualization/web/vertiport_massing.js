// The form of the building a vertiport stands on, and what stands round its
// deck.
//
// A deck drawn straight down to the ground is a box, or a drum when the deck
// is round, and no amount of painted glazing changes that: what tells a
// building from a block is its outline against the sky and the shadow lines
// across it. So the deck here is a slab that oversails the storeys below it;
// the storey under it is glazed and set back; the slab is carried on ribs, or
// on raking columns where the deck is round or low; a lift and stair tower
// stands outside the deck edge and rises past it; and the deck edge carries
// what a real one does -- a safety net, wind screens along the sides nothing
// flies over, lighting masts and a wind cone.
//
// Nothing here decides the deck. Its outline, its height and everything
// painted on it are the layout's, and every part below stays inside the three
// metres round the outline the map already leaves clear of other buildings.
// These are display meshes in local metres (east, north, up from the ground
// the building stands on), built once per design and afterwards only placed.

import {entranceOf, perimeterOf, podiumHeight, pushRing, ringOf} from './vertiport_base.js';
import {FACADE_BURY_M, facadePlan} from './vertiport_shell.js';
import {RELIEF, elevationSpans, wallLines, windowGrid} from './vertiport_architecture.js';
import {NEAR, madeOf, place} from './vertiport_kit.js';

// The lowest deck that has a storey under it worth setting back: below this a
// platform is a deck edge, and it keeps the plain clad wall it always had.
export const MASSING_FROM_M = 5.2;
// The deck's own edge beam, and the floor-to-deck height of the storey under
// it when the layout does not say (it does: `terminal.floor_drop_m`).
export const DECK_SLAB_M = 0.9;
export const LOBBY_DROP_M = 4.6;
// A deck lower than this is a pavilion: one glazed storey under a wide roof.
export const PAVILION_BELOW_M = 11;
// How far the parts that stand outside the deck edge reach. The map clears
// three metres round every outline; all of these stay inside it.
export const NET_OUT_M = 1.6, TOWER_OUT_M = 2.6;
// How far in from the deck edge the terminal floor's own glass stands (the layout's `terminal.inset_m`), less a hand.
export const ROOM_IN_M = 2.85;
export const TOWER_W_M = 7.2, TOWER_UP_M = 7.4, CAB_M = 2.8, TOWER_BURY_M = 3;
// Clear of the flying: a tower keeps this far outside every FATO's safety
// area, and a screen stands only where the deck edge is this far from one.
export const TOWER_CLEAR_M = 16, SCREEN_CALM_M = 18, DOOR_CLEAR_M = 20;
export const SCREEN_TOP_M = [3.2, 2.6], MAST_M = 9, MAST_EVERY = 14;
// A car park under the terminal floors: one open deck, the upstand along its
// edge, and how much clad building has to be left above the decks.
export const GARAGE_FLOOR_M = 3.2, GARAGE_UPSTAND_M = 1.15, GARAGE_OVER_M = 3.4;
const RIB_PITCH_M = 6, MULLION_PITCH_M = 3.2, NET_PITCH_M = 3.1, FLAT_EDGE_M = 6;

// What each part is drawn in. A profile is the building's character, the same
// four the painted walls and the ground floor already use, so a warm stone
// building does not get a cold steel deck edge.
const SHARED = {
  mullion: '#c2cacc', post: '#7a8589', rail: '#aab3b6', kick: '#8b959a',
  mast: '#8b9499', lamp: '#f3efd2', net: '#2c3438', screen: '#bfe1ea', void: '#262d31',
  reveal: '#424e53', cap: '#a1b0b4', downlight: '#ffe5bd', batten: '#a47552',
  window: '#8d999c', plinth: '#8f9490', shoeSteel: '#7c888d', cabWall: '#a9b1b2',
};
const STRUCTURE = {
  terminal: {...SHARED, fascia: '#dfe3e2', soffit: '#7f898c', rib: '#c9cfcf', glass: '#3d5a62', sill: '#cfd4d3',
    head: '#5b6a6e', ledge: '#d3d8d7', fin: '#e3e7e6', frame: '#c6cccb', strut: '#e6eaea', shoe: '#6f7a7f',
    core: '#848b8c', coreTrim: '#ad715a', slot: '#4f6f78', cab: '#2f464e', roof: '#d9dedd'},
  civic: {...SHARED, fascia: '#e2dac9', soffit: '#8b8275', rib: '#d2c8b6', glass: '#3d5651', sill: '#d5c7b1',
    head: '#6b655a', ledge: '#d9cdb9', fin: '#e4dccb', frame: '#cdbfa9', strut: '#ece6d8', shoe: '#7b7468',
    core: '#a39683', coreTrim: '#a27e5a', slot: '#55706a', cab: '#31443f', roof: '#ded5c3'},
  pavilion: {...SHARED, fascia: '#dcdfd6', soffit: '#7d8177', rib: '#c6c8bb', glass: '#3a544d', sill: '#d5c9b2',
    head: '#59655d', ledge: '#cfd0c2', fin: '#dfe0d4', frame: '#c2c3b4', strut: '#b08a62', shoe: '#6d7168',
    core: '#726351', coreTrim: '#956b46', slot: '#648078', cab: '#2f4640', roof: '#d3d9d4'},
  operations: {...SHARED, fascia: '#d2d9de', soffit: '#737d84', rib: '#b9c2c8', glass: '#30485a', sill: '#c2c9ca',
    head: '#57666f', ledge: '#c3cbd0', fin: '#d0d7dc', frame: '#b3bcc2', strut: '#d9e0e5', shoe: '#5f6b73',
    core: '#6d777e', coreTrim: '#d19a2e', slot: '#465f6e', cab: '#2a3d4b', roof: '#cbd3d9'},
};
// How far away a part is still drawn, and whether it is see-through. Posts,
// mullions and net arms are a few centimetres across: past a couple of
// kilometres they are under a pixel and only cost triangles.
const TIER = {
  mullion: 'detail', post: 'detail', rail: 'detail', kick: 'detail',
  mast: 'detail', lamp: 'detail', net: 'sheer', screen: 'sheer',
  reveal: 'detail', cap: 'detail', downlight: 'detail', batten: 'detail',
};
const ALPHA = {net: 0.42, screen: 0.34};
// The parts that are glass: they mirror the sky where everything else only
// takes the light (vertiport_materials.js).
const GLOSS = new Set(['glass', 'slot', 'cab']);

// The colour a part of this character is drawn in: for whatever draws a part
// of the building outside this mesh, such as the deck's own edge.
export function massingColour(profile, part) {
  return (STRUCTURE[profile] ?? STRUCTURE.terminal)[part] ?? '#9aa2a8';
}

const clamp = (low, value, high) => Math.min(high, Math.max(low, value));
const round3 = value => Math.round(value * 1000) / 1000 + 0;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = vector => {const length = Math.hypot(...vector) || 1; return vector.map(value => value / length);};
const up3 = ([x, y], z) => [x, y, z];

function signedArea(points) {
  let sum = 0;
  for (let index = 0, count = points.length; index < count; index++) {
    const [x1, y1] = points[index], [x2, y2] = points[(index + 1) % count];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

// The outline set in by `metres`, point for point and in the order it was
// given. The painted walls are laid out by walking the ring the shell gave,
// so a body ring has to be that same walk, a little further in.
export function insetRing(points, metres) {
  const pushed = pushRing(points, -metres);
  return signedArea(points) < 0 ? pushed.reverse() : pushed;
}

// A number that belongs to the place a design stands on, so two decks of the
// same design a few kilometres apart are not the same building twice. Rounded
// to about a hundred metres: a nudge does not change the building.
export function siteSeed(layout) {
  const frame = layout?.frame ?? {};
  let hash = 2166136261;
  for (const value of [Math.round((Number(frame.latitude) || 0) * 1000), Math.round((Number(frame.longitude) || 0) * 1000),
    layout?.gates?.length ?? 0, layout?.fatos?.length ?? 0]) {
    hash = Math.imul(hash ^ (value & 0xffff), 16777619);
    hash = Math.imul(hash ^ ((value >>> 16) & 0xffff), 16777619);
  }
  // Stirred until every bit depends on every input: taken a few bits at a
  // time below, an unstirred hash gives a whole city the same answer.
  hash ^= hash >>> 16; hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13; hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

// What the building under this deck is, or null for a platform too low or too
// small to be one. `shell` is the layer's own (`shellOf`): the outline turned
// to the layout's heading. `profile` is the character the walls are painted in.
export function massingPlan(layout, shell, profile = 'terminal') {
  const height = Number(layout?.platform?.height_m) || 0;
  const outline = shell?.points;
  if (!Array.isArray(outline) || outline.length < 3 || !(height >= MASSING_FROM_M)) return null;
  const short = Math.min(Number(shell.width_m) || 0, Number(shell.depth_m) || 0);
  // Set in from both sides the rings below have to leave a building standing.
  if (!(short >= 40)) return null;
  const form = shell.curved ? 'bowl' : height < PAVILION_BELOW_M ? 'pavilion' : 'stack';
  const seed = siteSeed(layout);
  const over = round3(form === 'bowl' ? clamp(7, 0.062 * short, 14) : form === 'pavilion' ? 3 : clamp(3, 0.036 * short, 5.5));
  const recess = form === 'stack' ? 1.3 : 0;
  const drop = clamp(3.2, Number(layout.terminal?.floor_drop_m) || LOBBY_DROP_M, height - 0.6);
  const lobbyFloor = round3(height - drop);
  const podium = podiumHeight(height);
  // The clad wall runs from the podium (or, with none, from below the ground)
  // up to the floor of the glazed storey, in the half-metre steps its painting
  // is cached at.
  let wall = Math.max(0.5, Math.round((lobbyFloor - (podium > 0 ? podium : -FACADE_BURY_M)) * 2) / 2);
  const body = insetRing(outline, over);
  const storeys = facadePlan(wall).storeys;
  let relief = form === 'stack'
    ? (storeys >= 2 ? ['fins', 'ledges', 'frame', 'garage'][seed % 4] : lobbyFloor - podium >= 4 ? 'fins' : 'plain')
    : form === 'bowl' ? (storeys >= 2 ? 'ledges' : 'plain') : 'plain';
  // A terminal over a car park: open decks from the podium up, and the clad
  // floors only above them. It needs two decks to read as one.
  let garage = 0;
  if (relief === 'garage') {
    const decks = Math.floor((lobbyFloor - podium - GARAGE_OVER_M) / GARAGE_FLOOR_M);
    if (podium > 0 && decks >= 2) {
      garage = decks * GARAGE_FLOOR_M;
      wall = Math.max(0.5, Math.round((lobbyFloor - podium - garage) * 2) / 2);
    } else relief = 'fins';
  }
  return {form, relief, seed, profile: Object.hasOwn(STRUCTURE, profile) ? profile : 'terminal',
    height_m: height, slab_m: DECK_SLAB_M, over_m: over, recess_m: recess,
    lobby_floor_m: lobbyFloor, podium_m: podium, wall_top_m: lobbyFloor, wall_m: wall, garage_m: garage,
    screen_top_m: SCREEN_TOP_M[(seed >>> 3) % SCREEN_TOP_M.length],
    // The solid behind the walls. Open decks are looked into, so behind them
    // it stands back out of the light.
    body, lobby: recess ? insetRing(outline, over + recess) : body, mass: garage ? insetRing(outline, over + 0.9) : body};
}

// ---------------------------------------------------------------------------
// Walking a ring. Everything round a deck edge is placed by walking it at a
// pitch: where a post stands, which way is out, and whether the edge there is
// a straight side or the turn of a corner.

// Points along a polyline about `pitch` apart, each with the outward normal
// of an anticlockwise ring (the right-hand side of the walk), the factor that
// carries an offset round a corner without cutting it, and how much straight
// edge it has on either side.
export function trace(points, pitch, {closed = true} = {}) {
  const count = points.length, edges = closed ? count : count - 1;
  if (count < 2 || !(pitch > 0)) return [];
  const edgeOf = index => {
    const a = points[index % count], b = points[(index + 1) % count];
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    return {a, b, length, normal: length > 0 ? [dy / length, -dx / length] : [0, 0]};
  };
  const samples = [];
  for (let index = 0; index < edges; index++) {
    const {a, b, length, normal} = edgeOf(index);
    if (!(length > 0)) continue;
    const steps = Math.max(1, Math.round(length / pitch));
    for (let step = 0; step < steps; step++) {
      let out = normal, mitre = 1;
      if (step === 0 && (closed || index > 0)) {
        const before = edgeOf((index - 1 + count) % count).normal;
        const sx = before[0] + normal[0], sy = before[1] + normal[1], sum = Math.hypot(sx, sy);
        if (sum > 1e-6) {out = [sx / sum, sy / sum]; mitre = 1 / Math.max(0.5, out[0] * normal[0] + out[1] * normal[1]);}
      }
      const t = step / steps;
      samples.push({point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], normal: out, mitre,
        edge: index, room: Math.min(t, 1 - t) * length, flat: length >= FLAT_EDGE_M && step > 0});
    }
  }
  if (!closed) {
    const {b, normal} = edgeOf(edges - 1);
    samples.push({point: [b[0], b[1]], normal, mitre: 1, edge: edges - 1, room: 0, flat: false});
  }
  return samples;
}

// `count` places spread evenly round a ring by distance walked, starting
// `phase` of a pitch along: where columns stand.
export function stations(ring, count, phase = 0) {
  const lengths = ring.map(([x, y], index) => {
    const [nx, ny] = ring[(index + 1) % ring.length];
    return Math.hypot(nx - x, ny - y);
  });
  const perimeter = lengths.reduce((sum, length) => sum + length, 0);
  if (!(perimeter > 0) || !(count > 0)) return [];
  const places = [];
  for (let step = 0; step < count; step++) {
    let target = ((step + phase) / count % 1 + 1) % 1 * perimeter, edge = 0;
    while (edge < ring.length - 1 && target > lengths[edge]) {target -= lengths[edge]; edge++;}
    const [x, y] = ring[edge], [nx, ny] = ring[(edge + 1) % ring.length];
    const t = lengths[edge] > 0 ? target / lengths[edge] : 0, length = lengths[edge] || 1;
    places.push({point: [x + (nx - x) * t, y + (ny - y) * t], normal: [(ny - y) / length, -(nx - x) / length]});
  }
  return places;
}

const off = ({point, normal, mitre = 1}, metres) =>
  [point[0] + normal[0] * metres * mitre, point[1] + normal[1] * metres * mitre];
const tangentOf = normal => [-normal[1], normal[0]];

// How far a point on the deck is outside the nearest FATO's safety area.
// Infinity for a layout with none, so nothing is kept clear of nothing.
export function fatoGap(fatos, [x, y]) {
  let gap = Infinity;
  for (const fato of fatos ?? []) {
    const centre = fato?.center_m;
    if (!Array.isArray(centre)) continue;
    gap = Math.min(gap, Math.hypot(x - centre[0], y - centre[1]) - (Number(fato.safety_radius_m ?? fato.radius_m) || 0));
  }
  return gap;
}

// Where the lift and stair towers stand: on a straight side, as far from the
// flying as the deck allows, clear of the doors, and never two together. A
// deck with nowhere clear of its FATOs has none.
export function towerSites(outline, plan, {fatos = [], curved = false, keepClear = []} = {}) {
  const ring = ringOf(outline);
  const open = trace(ring, 4).filter(sample =>
    (curved || sample.room >= TOWER_W_M / 2 + 1.5)
    && fatoGap(fatos, sample.point) >= TOWER_CLEAR_M
    && keepClear.every(([x, y]) => Math.hypot(sample.point[0] - x, sample.point[1] - y) >= TOWER_W_M / 2 + DOOR_CLEAR_M));
  if (!open.length) return [];
  const calm = sample => Math.min(80, fatoGap(fatos, sample.point));
  const pick = (candidates, salt) => {
    if (!candidates.length) return null;
    const best = Math.max(...candidates.map(calm));
    // Anywhere about as calm as the calmest will do, and the site decides
    // which, so every deck of one design does not grow its tower in one place.
    const pool = candidates.filter(sample => calm(sample) >= best - 6);
    return pool[salt % pool.length];
  };
  const first = pick(open, plan.seed >>> 5);
  const sites = [first];
  if (perimeterOf(ring) >= 430) {
    const apart = Math.max(40, 0.5 * Math.sqrt(Math.abs(signedArea(ring))));
    const second = pick(open.filter(sample =>
      Math.hypot(sample.point[0] - first.point[0], sample.point[1] - first.point[1]) >= apart), plan.seed >>> 9);
    if (second) sites.push(second);
  }
  return sites.map(({point, normal}) => ({point: point.map(round3), normal}));
}

// The stretches of edge protection that grow into a tall screen: the parts of
// the layout's own barrier runs that are well clear of every FATO, so the
// sides aircraft fly over stay as low as the layout made them.
export function screenRuns(layout, outline, {calm = SCREEN_CALM_M} = {}) {
  const barrier = layout?.barrier, runs = [];
  const pitch = clamp(2, Number(barrier?.post_pitch_m) || 3, 4);
  const ring = ringOf(outline);
  const centre = ring.reduce((sum, [x, y]) => [sum[0] + x / ring.length, sum[1] + y / ring.length], [0, 0]);
  for (const run of barrier?.runs_m ?? []) {
    if (!Array.isArray(run) || run.length < 2) continue;
    let stretch = [];
    const close = () => {if (stretch.length >= 4) runs.push(stretch); stretch = [];};
    for (const sample of trace(run, pitch, {closed: false})) {
      // A run is drawn in whichever direction the layout walked it; out is
      // away from the middle of the deck either way.
      const outward = (sample.point[0] - centre[0]) * sample.normal[0] + (sample.point[1] - centre[1]) * sample.normal[1] >= 0;
      const turned = outward ? sample : {...sample, normal: [-sample.normal[0], -sample.normal[1]]};
      if (fatoGap(layout.fatos, sample.point) >= calm) stretch.push(turned); else close();
    }
    close();
  }
  return runs;
}

// ---------------------------------------------------------------------------
// Mesh building. Every face is wound anticlockwise seen from outside and
// carries the normal that winding gives it, so a face that is lit is also a
// face that survives back-face culling.

class Parts {
  constructor(palette) {this.palette = palette; this.groups = new Map();}
  into(name) {
    if (!this.groups.has(name)) this.groups.set(name, {positions: [], normals: [], indices: []});
    return this.groups.get(name);
  }
  // `light` is each corner's share of the sky below 1, and above 1 the lamplight on it (vertiport_materials.js).
  quad(name, a, b, c, d, light = null) {
    const group = this.into(name), normal = unit(cross(sub(b, a), sub(d, a)));
    const base = group.positions.length / 3;
    [a, b, c, d].forEach((point, k) => {
      const l = light ? light[k] : 1;
      group.positions.push(point[0], point[1], point[2]); group.normals.push(normal[0] * l, normal[1] * l, normal[2] * l);
    });
    group.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  // A plate with no thickness, seen from both sides.
  sheet(name, a, b, c, d) {this.quad(name, a, b, c, d); this.quad(name, d, c, b, a);}
  // The outside of a ring between two heights, or (`inside`) its inside.
  band(name, ring, lowZ, highZ, inside = false) {
    for (let index = 0; index < ring.length; index++) {
      const p = ring[index], q = ring[(index + 1) % ring.length];
      if (inside) this.quad(name, up3(q, lowZ), up3(p, lowZ), up3(p, highZ), up3(q, highZ));
      else this.quad(name, up3(p, lowZ), up3(q, lowZ), up3(q, highZ), up3(p, highZ));
    }
  }
  // The flat ring between two outlines of the same walk, facing up or down.
  flat(name, outer, inner, z, up = true) {
    for (let index = 0; index < outer.length; index++) {
      const next = (index + 1) % outer.length;
      const a = up3(outer[index], z), b = up3(outer[next], z), c = up3(inner[next], z), d = up3(inner[index], z);
      if (up) this.quad(name, a, b, c, d); else this.quad(name, d, c, b, a);
    }
  }
  // A box `depth` along `out` and `width` across it, its middle `offset`
  // along `out` from `centre`. The front and the two sides are always there;
  // the rest is left off wherever it can never be seen.
  box(name, centre, out, {width, depth, lowZ, highZ, offset = 0, top = true, back = true, bottom = false}) {
    const side = tangentOf(out);
    const at = (a, b, z) => [
      centre[0] + out[0] * (offset + depth / 2 * b) + side[0] * (width / 2 * a),
      centre[1] + out[1] * (offset + depth / 2 * b) + side[1] * (width / 2 * a), z];
    this.quad(name, at(-1, 1, lowZ), at(1, 1, lowZ), at(1, 1, highZ), at(-1, 1, highZ));
    this.quad(name, at(1, -1, lowZ), at(1, -1, highZ), at(1, 1, highZ), at(1, 1, lowZ));
    this.quad(name, at(-1, 1, lowZ), at(-1, 1, highZ), at(-1, -1, highZ), at(-1, -1, lowZ));
    if (top) this.quad(name, at(-1, -1, highZ), at(-1, 1, highZ), at(1, 1, highZ), at(1, -1, highZ));
    if (back) this.quad(name, at(1, -1, lowZ), at(-1, -1, lowZ), at(-1, -1, highZ), at(1, -1, highZ));
    if (bottom) this.quad(name, at(1, -1, lowZ), at(1, 1, lowZ), at(-1, 1, lowZ), at(-1, -1, lowZ));
  }
  // A square member from one point to another: a strut, a pole, a rail.
  beam(name, from, to, size) {
    const axis = unit(sub(to, from));
    const reference = Math.abs(axis[2]) > 0.95 ? [1, 0, 0] : [0, 0, 1];
    const s = unit(cross(reference, axis)), t = cross(axis, s), half = size / 2;
    const corner = (point, a, b) => [point[0] + (s[0] * a + t[0] * b) * half, point[1] + (s[1] * a + t[1] * b) * half,
      point[2] + (s[2] * a + t[2] * b) * half];
    const order = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
    for (let index = 0; index < 4; index++) {
      const [a, b] = order[index], [c, d] = order[(index + 1) % 4];
      this.quad(name, corner(from, a, b), corner(from, c, d), corner(to, c, d), corner(to, a, b));
    }
  }
  // A round member that is thickest in the middle, as a tube worked for buckling is.
  limb(name, from, to, thick, thin, sides = 14) {
    const axis = unit(sub(to, from)), s = unit(cross(Math.abs(axis[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1], axis)), t = cross(axis, s), group = this.into(name);
    const first = group.positions.length / 3, rings = thick === thin ? [[0, thin], [1, thin]]
      : [[0, thin], [0.32, thick * 0.97], [0.68, thick * 0.97], [1, thin]];
    for (const [along, radius] of rings) for (let k = 0; k <= sides; k++) {
      const angle = k / sides * Math.PI * 2, c = Math.cos(angle), d = Math.sin(angle);
      const n = [0, 1, 2].map(i => s[i] * c + t[i] * d);
      for (let i = 0; i < 3; i++) {group.positions.push(from[i] + (to[i] - from[i]) * along + n[i] * radius); group.normals.push(n[i]);}
    }
    for (let r = 0; r + 1 < rings.length; r++) for (let k = 0; k < sides; k++) {
      const a = first + r * (sides + 1) + k, b = a + 1, c = b + sides + 1, d = a + sides + 1;
      group.indices.push(a, b, c, a, c, d);
    }
  }
  kit(name, shape) {place(group => this.into(group), name, shape);}
  finish(meta) {
    const groups = [...this.groups.entries()].filter(([, group]) => group.indices.length).map(([name, group]) => ({
      name, color: this.palette[madeOf(name)] ?? '#9aa2a8',
      ...(name.endsWith(NEAR) ? {tier: 'near'} : TIER[name] ? {tier: TIER[name]} : {}),
      ...(ALPHA[name] ? {alpha: ALPHA[name]} : {}), ...(GLOSS.has(name) ? {gloss: true} : {}),
      positions: group.positions, normals: group.normals, indices: group.indices, triangles: group.indices.length / 3}));
    return {...meta, groups, triangles: groups.reduce((sum, group) => sum + group.triangles, 0)};
  }
}

// The deck edge from underneath: the fascia of the slab, its soffit back to
// the glazed storey, and the ribs that carry the overhang.
function deckEdge(parts, outline, lobby, plan, blocked, open) {
  const top = plan.height_m, under = top - plan.slab_m;
  // A hand's width proud of the slab the layer draws, so the two never share
  // a pixel, and stopped short of the deck paint.
  parts.band('fascia', pushRing(outline, 0.12), under - 0.06, top - 0.02);
  parts.flat('soffit', pushRing(outline, 0.12), open ? pushRing(outline, -ROOM_IN_M) : lobby, under - 0.05, false);
  // Folded metal nosing and a recessed light under the drip edge. Both
  // stop below the safety net and leave the deck cap completely unchanged.
  ledge(parts, 'cap', pushRing(outline, .12), .15, under - .09, .18);
  parts.band('reveal', pushRing(outline, .135), under + .09, under + .24);
  parts.flat('downlight', pushRing(outline, .21), pushRing(outline, .025), under - .101, false);
  const reach = Math.min(plan.over_m + plan.recess_m - 0.06, open ? ROOM_IN_M : Infinity);
  const deep = clamp(0.7, reach * 0.26, 1.5), half = 0.16, crown = under - 0.06;
  for (const sample of trace(outline, RIB_PITCH_M)) {
    if (blocked(sample.point)) continue;
    const side = tangentOf(sample.normal);
    const at = (inward, across, z) => [sample.point[0] - sample.normal[0] * inward + side[0] * across,
      sample.point[1] - sample.normal[1] * inward + side[1] * across, z];
    const root = reach, tip = 0.3, rootZ = crown - deep, tipZ = crown - 0.2;
    parts.quad('rib', at(tip, half, tipZ), at(root, half, rootZ), at(root, half, crown), at(tip, half, crown));
    parts.quad('rib', at(root, -half, rootZ), at(tip, -half, tipZ), at(tip, -half, crown), at(root, -half, crown));
    parts.quad('rib', at(root, half, rootZ), at(tip, half, tipZ), at(tip, -half, tipZ), at(root, -half, rootZ));
    parts.quad('rib', at(tip, -half, tipZ), at(tip, half, tipZ), at(tip, half, crown), at(tip, -half, crown));
  }
}

// The glazed storey under the deck: the one floor every vertiport has, where
// the layout's own terminal is. Set back behind the wall below where the
// building is a stack, so the deck reads as a roof floating over it.
function lobbyStorey(parts, body, lobby, plan) {
  const floor = plan.lobby_floor_m, under = plan.height_m - plan.slab_m;
  if (!(under - floor >= 2)) return;
  const sill = floor + 0.3, head = under - 0.3;
  parts.band('sill', lobby, floor, sill);
  parts.band('glass', lobby, sill, head);
  parts.band('head', lobby, head, under);
  for (const sample of trace(lobby, MULLION_PITCH_M)) {
    parts.box('mullion', sample.point, sample.normal, {width: 0.16, depth: 0.2, offset: 0.1, lowZ: sill, highZ: head, top: false, back: false});
    // A deeper sun blade between neighbouring bays. It stands behind the
    // deck perimeter even where there is no terrace below the glass.
    if (sample.room >= 0.6 || plan.form === 'bowl' && sample.mitre < 1.025) {
      parts.box(plan.profile === 'operations' ? 'cap' : 'batten', sample.point, sample.normal,
        {width:.095, depth:.37, offset:.38, lowZ:sill, highZ:head, back:false, bottom:true});
    }
  }
  const transom = round3(head - (head - sill) * .27);
  parts.band('mullion', pushRing(lobby, 0.06), transom - 0.06, transom + 0.06);
  ledge(parts, 'reveal', lobby, .42, sill - .09, .09);
  ledge(parts, 'cap', lobby, .71, head, .12);
  parts.band('downlight', pushRing(lobby, .085), head - .08, head - .015);
  if (plan.recess_m > 0) {
    // The terrace the recess leaves, and the upstand that ends the wall below.
    const inner = pushRing(body, -0.3);
    parts.flat('ledge', body, lobby, floor - 0.03, true);
    parts.band('ledge', body, floor - 0.02, floor + 0.42);
    parts.flat('ledge', body, inner, floor + 0.42, true);
    parts.band('ledge', inner, floor, floor + 0.42, true);
  }
}

// A band that stands out round the building at one height.
function ledge(parts, name, ring, out, lowZ, thick) {
  const outer = pushRing(ring, out);
  parts.band(name, outer, lowZ, lowZ + thick);
  parts.flat(name, outer, ring, lowZ + thick, true);
  parts.flat(name, outer, ring, lowZ, false);
}

// One elevation as a path: a place on it for a fraction of its length, and the way out of the wall there.
function alongWall(shell, span) {
  const path = span.indices.map(index => shell.cladding[index]), walked = [0];
  for (let i = 1; i < path.length; i++) walked.push(walked[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = walked.at(-1);
  return {flat: path.length === 2, on: fraction => {
    const want = fraction * total;
    let i = 1;
    while (i < path.length - 1 && walked[i] < want) i++;
    const a = path[i - 1], b = path[i], l = walked[i] - walked[i - 1] || 1, t = (want - walked[i - 1]) / l, way = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    return {point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], normal: [way[1], -way[0]], way};
  }};
}

// Depth on the clad wall: a shelf at every floor and upright blades on the lines of the windows, so the glass lies in
// a recess and a wall seen along its length closes up. A blade is darkest where it meets the wall and at its foot
// takes the light of the ground floor's lamps.
function wallRelief(parts, body, plan, heading) {
  const low = plan.podium_m > 0 ? plan.podium_m + plan.garage_m + 0.05 : 0.4, high = plan.lobby_floor_m - 0.15;
  if (!(high - low >= 3) || plan.relief === 'plain') return;
  const face = facadePlan(plan.wall_m), foot = plan.wall_top_m - plan.wall_m;
  const floors = [];
  for (let storey = 1; storey <= face.storeys; storey++) floors.push(round3(foot + face.plinth_m + storey * face.band_m / face.storeys));
  const {shelf, blade, every, half} = RELIEF[plan.relief], name = {fins: 'fin', frame: 'frame', garage: 'frame', ledges: 'ledge'}[plan.relief];
  // The cladding stands eight centimetres off the ring; everything here
  // starts from its face, not from inside it.
  const skin = 0.09, thick = plan.relief === 'frame' ? 0.34 : 0.18, wall = pushRing(body, skin), lip = pushRing(wall, shelf);
  for (const z of floors) {
    if (z > high) continue;
    for (let i = 0; i < lip.length; i++) {
      const j = (i + 1) % lip.length, a = lip[i], b = lip[j], c = wall[j], d = wall[i];
      const paint = plan.relief === 'fins' ? 'ledge' : name;
      parts.quad(paint, up3(a, z - thick), up3(b, z - thick), up3(b, z), up3(a, z));
      parts.quad(paint, up3(a, z), up3(b, z), up3(c, z), up3(d, z), [1, 1, .6, .6]);
      parts.quad(paint, up3(d, z - thick), up3(c, z - thick), up3(b, z - thick), up3(a, z - thick), [.35, .35, .8, .8]);
    }
  }
  if (!plan.clad) return;
  const upright = (point, normal, wide, deep, zs) => {
    const way = tangentOf(normal), at = (across, out, z) => [point[0] + way[0] * across + normal[0] * out, point[1] + way[1] * across + normal[1] * out, z];
    for (let k = 0; k + 1 < zs.length; k++) {
      const [a, b] = [zs[k], zs[k + 1]], lamp = k === 0 ? 1.55 : 1;
      parts.quad(name, at(-wide, deep, a), at(wide, deep, a), at(wide, deep, b), at(-wide, deep, b), [lamp, lamp, 1, 1]);
      parts.quad(name, at(wide, deep, a), at(wide, 0, a), at(wide, 0, b), at(wide, deep, b), [lamp, k ? .5 : 1.3, .5, 1]);
      parts.quad(name, at(-wide, 0, a), at(-wide, deep, a), at(-wide, deep, b), at(-wide, 0, b), [k ? .5 : 1.3, lamp, 1, .5]);
    }
  };
  const zs = high - low > 6 ? [low, low + 3, high] : [low, high];
  for (const span of elevationSpans(plan.clad, heading)) {
    if (span.kind === 'corner') {
      // Round the corner the blades close up into a fluted turn.
      if (blade > 0) for (const index of span.indices.slice(1, -1)) {
        const [x, y] = plan.clad.cladding[index], [bx, by] = plan.clad.points[index], l = Math.hypot(x - bx, y - by) || 1;
        upright([x, y], [(x - bx) / l, (y - by) / l], Math.min(half, .12), blade * .6, zs);
      }
      continue;
    }
    const {on} = alongWall(plan.clad, span), lines = wallLines(plan.profile, span);
    if (blade > 0) for (let k = 0; k <= lines; k += every) {
      const {point, normal, way} = on(k / lines), inward = k === 0 ? half : k === lines ? -half : 0;
      upright([point[0] + way[0] * inward, point[1] + way[1] * inward], normal, half, blade, zs);
    }
    // Shelves that reach this far are hung from one another by slim rods at their edge.
    if (plan.relief === 'ledges') for (let k = 0; k < lines; k += every) {
      const {point, normal} = on(k / lines), x = point[0] + normal[0] * (shelf - .10), y = point[1] + normal[1] * (shelf - .10);
      parts.beam('mullion', [x, y, foot + face.plinth_m], [x, y, Math.min(high, floors.at(-1) - thick)], .07);
    }
  }
}

const near = name => name + NEAR;

// Frames on the painted windows: a head, a sill and the uprights between the panes stand out from the glass.
function windowFrames(parts, shell, plan, heading) {
  if (!shell?.cladding) return;
  const foot = plan.wall_top_m - plan.wall_m;
  for (const span of elevationSpans(shell, heading)) {
    const grid = windowGrid(plan.profile, span, plan.wall_m);
    if (!grid.storeys.length) continue;
    const {flat, on} = alongWall(shell, span);
    const at = (from, out, z) => [from.point[0] + from.normal[0] * out, from.point[1] + from.normal[1] * out, z];
    const group = 'window' + NEAR;
    for (const {left, right, bays} of grid.groups) {
      const stops = Array.from({length: bays + 1}, (_, bay) => on(left + (right - left) * bay / bays));
      // On a straight wall a sill is one length; on a curved one it turns at every pane.
      const runs = flat ? [[stops[0], stops[bays]]] : stops.slice(1).map((stop, bay) => [stops[bay], stop]);
      for (const {bottom, top} of grid.storeys) {
        const low = foot + bottom, high = foot + top;
        stops.forEach((here, bay) => {
          const wide = bay === 0 || bay === bays ? .05 : .028, out = bay === 0 || bay === bays ? .17 : .12;
          const side = (way, reach, z) => {const [x, y] = at(here, reach, z); return [x + here.way[0] * way * wide, y + here.way[1] * way * wide, z];};
          parts.quad(group, side(-1, out, low), side(1, out, low), side(1, out, high), side(-1, out, high));
          parts.quad(group, side(1, out, low), side(1, 0, low), side(1, 0, high), side(1, out, high));
          parts.quad(group, side(-1, 0, low), side(-1, out, low), side(-1, out, high), side(-1, 0, high));
        });
        for (const [from, to] of runs) {
          for (const [z, out] of [[low - .08, .22], [high, .19]]) parts.quad(group, at(from, out, z), at(to, out, z), at(to, out, z + .08), at(from, out, z + .08));
          parts.quad(group, at(from, .22, low), at(to, .22, low), at(to, 0, low), at(from, 0, low));
          parts.quad(group, at(from, 0, high), at(to, 0, high), at(to, .19, high), at(from, .19, high));
          parts.quad(group, at(from, .19, high + .08), at(to, .19, high + .08), at(to, 0, high + .08), at(from, 0, high + .08));
        }
      }
    }
  }
}

// Open parking decks between the podium and the clad floors: a dark depth to
// look into, the pale upstand along the edge of every deck, and the columns
// that carry them. This is what most rooftop decks actually stand on.
function parkingDecks(parts, body, plan) {
  const low = plan.podium_m, high = plan.wall_top_m - plan.wall_m;
  const decks = Math.max(1, Math.round((high - low) / GARAGE_FLOOR_M)), rise = (high - low) / decks;
  const edge = pushRing(body, 0.09), depth = pushRing(body, -0.8);
  parts.band('void', depth, low, high);
  for (let deck = 0; deck < decks; deck++) {
    const floor = low + deck * rise;
    parts.band('ledge', edge, floor, floor + GARAGE_UPSTAND_M);
    parts.flat('ledge', edge, depth, floor + GARAGE_UPSTAND_M, true);
    parts.flat('soffit', edge, depth, floor + rise - 0.25, false);
    parts.band('ledge', edge, floor + rise - 0.25, floor + rise);
  }
  for (const sample of trace(body, 8)) {
    if (sample.room < 1.2) continue;
    parts.box('frame', sample.point, sample.normal, {width: 0.7, depth: 0.6, offset: -0.18, lowZ: low, highZ: high, top: false, back: false});
  }
  return decks;
}

// Raking columns round the deck: a zigzag from the ground to the rim of a
// round deck, or slim timber pairs under the edge of a low one.
function rakingColumns(parts, outline, plan, blocked) {
  const perimeter = perimeterOf(outline), under = plan.height_m - plan.slab_m;
  const bowl = plan.form === 'bowl';
  const pitch = bowl ? 11 : 13, count = Math.round(clamp(8, perimeter / pitch, 96));
  const footIn = bowl ? Math.max(2, plan.over_m - 2) : 0.9, headIn = bowl ? 1.3 : 0.9;
  const spread = bowl ? 0.5 : 0.22, size = bowl ? clamp(0.55, plan.height_m * 0.028, 1.2) : clamp(0.3, plan.height_m * 0.034, 0.45);
  const feet = stations(outline, count), left = stations(outline, count, -spread), right = stations(outline, count, spread);
  let stood = 0;
  const cast = name => (name === 'steel' ? 'shoeSteel' : name === 'shoe' ? 'plinth' : name) + NEAR;
  feet.forEach((foot, index) => {
    const base = off(foot, -footIn);
    if (blocked(foot.point, bowl ? pitch / 2 : 2)) return;
    for (const head of [left[index], right[index]]) {
      const bearing = off(head, -headIn);
      // Six-sided far away; close by a round skin stands around it.
      const from = up3(base, 0.35), to = up3(bearing, under - 0.1);
      parts.limb('strut', from, to, size * 0.54, size * 0.385, 6);
      parts.limb('strut' + NEAR, from, to, size * 0.56, size * 0.4, 14);
      // The bearing under the slab: a plate with its stiffeners and the housing of the pin.
      parts.kit('strut_head', {at: up3(bearing, under - 0.05), out: head.normal, scale: [size * 1.05, size * 1.05, size * 1.05], rename: cast});
    }
    // One casting takes both columns, on a plinth carried down to firm ground.
    const cast_ = size / 0.9;
    parts.box('shoe', base, foot.normal, {width: 2.36 * cast_, depth: 1.7 * cast_, lowZ: -TOWER_BURY_M, highZ: 0.02, top: false});
    parts.kit('strut_foot', {at: up3(base, 0), out: foot.normal, scale: [cast_, cast_, cast_], rename: cast});
    stood++;
  });
  return stood;
}

// A lift and stair tower outside the deck edge: a shaft from the ground past
// the deck, a glazed slot up its face, and a cab over the deck with the mast
// the port's antennas hang on.
function coreTower(parts, {point, normal}, plan, open) {
  const top = plan.height_m, under = top - plan.slab_m, head = top + TOWER_UP_M, cab = head - CAB_M;
  const side = tangentOf(normal), back = plan.over_m + plan.recess_m;
  const shaft = (depth, lowZ, highZ) => parts.box('core', point, normal, {width: TOWER_W_M, depth: depth + TOWER_OUT_M,
    offset: (TOWER_OUT_M - depth) / 2, lowZ, highZ, top: false});
  if (open && back > ROOM_IN_M) {
    shaft(back, -TOWER_BURY_M, plan.lobby_floor_m - 0.5);
    shaft(ROOM_IN_M, plan.lobby_floor_m - 0.5, under);
  } else shaft(back, -TOWER_BURY_M, under);
  parts.box('core', point, normal, {width: TOWER_W_M, depth: TOWER_OUT_M - 0.14, offset: (TOWER_OUT_M + 0.14) / 2,
    lowZ: under, highZ: cab, top: false});
  const out = metres => [point[0] + normal[0] * metres, point[1] + normal[1] * metres];
  parts.kit('tower_cab', {at: up3(out(TOWER_OUT_M / 2 - 0.05), cab), out: normal, scale: [1, 1, .92], rename: part => (part === 'core' ? 'cabWall' : part)});
  // On the outer face: the stair's glazing, and the one stripe of colour.
  const face = (name, centre, width, lowZ, highZ, proud) => {
    const at = (across, z) => [point[0] + normal[0] * (TOWER_OUT_M + proud) + side[0] * (centre + across),
      point[1] + normal[1] * (TOWER_OUT_M + proud) + side[1] * (centre + across), z];
    parts.quad(name, at(-width / 2, lowZ), at(width / 2, lowZ), at(width / 2, highZ), at(-width / 2, highZ));
  };
  face('slot', -TOWER_W_M * 0.17, 1.5, 1.2, cab - 0.7, 0.04);
  face('coreTrim', TOWER_W_M * 0.33, 0.5, 0.3, cab - 0.22, 0.05);
  // Joints between the storeys of cladding, the way in at the foot, the plant's louvre under the cab.
  const flank = (way, z) => {
    const at = (along, height) => [point[0] + normal[0] * along + side[0] * way * (TOWER_W_M / 2 + .012), point[1] + normal[1] * along + side[1] * way * (TOWER_W_M / 2 + .012), height];
    const from = z > under ? .14 : -back, a = way > 0 ? TOWER_OUT_M : from, b = way > 0 ? from : TOWER_OUT_M;
    parts.quad('reveal', at(a, z), at(b, z), at(b, z + .035), at(a, z + .035));
  };
  for (let z = 3.55; z < cab - 1.9; z += 1.6) {
    face('reveal', 0, TOWER_W_M, z, z + .035, .012);
    if (!open || z < plan.lobby_floor_m - .6 || z > under) for (const way of [-1, 1]) flank(way, z);
  }
  parts.kit('tower_door', {at: [...out(TOWER_OUT_M + .02).map((v, i) => v + side[i] * .78), 0.02], out: normal});
  parts.kit('louvre', {at: [...out(TOWER_OUT_M + .02).map((v, i) => v + side[i] * .8), cab - 1.15], out: normal, scale: [.9, .9, 1]});
  for (let z = cab - 1.15; z > 1.4; z -= 3.2) face('mullion', -TOWER_W_M * .17, 1.57, z, z + .14, .065);
  const mast = [point[0] + normal[0] * TOWER_OUT_M / 2 + side[0] * TOWER_W_M * 0.3,
    point[1] + normal[1] * TOWER_OUT_M / 2 + side[1] * TOWER_W_M * 0.3];
  parts.kit('antenna', {at: up3(mast, head + 0.29), out: normal});
}

// The bays of the safety net, each a pair of neighbouring stations of the
// deck's edge: all the way round but for the towers.
function netRuns(outline, blocked) {
  const samples = trace(outline, NET_PITCH_M);
  return samples.map((here, index) => [here, samples[(index + 1) % samples.length]])
    .filter(([here, next]) => !blocked(here.point) && !blocked(next.point));
}
// The same bays for what holds the net, which is drawn with the deck's other
// small equipment (vertiport_deck_kit.js).
export function netBays(layout, shell, plan) {
  if (!plan || !shell?.points) return [];
  const {outline, atTower} = towersOf(layout, shell, plan);
  return netRuns(outline, atTower);
}

// The safety net every raised deck carries: a strip of mesh standing out
// from the edge, a little below it and rising outward. Its arms and edge tube
// are the deck kit's.
function safetyNet(parts, outline, plan, blocked) {
  const top = plan.height_m, low = top - 0.55, high = top - 0.18;
  netRuns(outline, blocked).forEach(([here, next]) => {
    const a0 = off(here, 0.14), a1 = off(here, NET_OUT_M), b0 = off(next, 0.14), b1 = off(next, NET_OUT_M);
    parts.quad('net', up3(a0, low), up3(a1, high), up3(b1, high), up3(b0, low));
  });
}

// Tall screens on the calm sides, growing out of the rail the layout already
// put there, with the lighting masts that stand on the same line.
function windScreens(parts, runs, layout, plan) {
  const top = plan.height_m, rail = Number(layout.barrier?.height_m) || 1.1, crown = top + plan.screen_top_m;
  const masts = [];
  for (const run of runs) {
    run.forEach((here, index) => {
      parts.beam('post', up3(here.point, top), up3(here.point, crown), 0.13);
      const next = run[index + 1];
      if (next) {
        parts.quad('screen', up3(here.point, top + rail), up3(next.point, top + rail), up3(next.point, crown - 0.12), up3(here.point, crown - 0.12));
        parts.sheet('rail', up3(here.point, crown - 0.12), up3(next.point, crown - 0.12), up3(next.point, crown), up3(here.point, crown));
      }
      if (index % MAST_EVERY !== 0 && index !== run.length - 1) return;
      // A mast: the pole on the screen line, its head turned in over the deck.
      parts.limb('mast', up3(here.point, top), [here.point[0], here.point[1], top + MAST_M + .1], .125, .105, 8);
      parts.kit('mast_foot', {at: up3(here.point, top), out: here.normal, rename: near});
      parts.kit('floodlight', {at: up3(here.point, top + MAST_M), out: here.normal});
      masts.push(here.point);
    });
  }
  return masts;
}

// The mast stays with the building. Leave three metres for the rotating
// bridle and sleeve, even when the wind blows straight towards a FATO.
function windsockMount(parts, outline, layout, plan, blocked, masts) {
  const fatos = layout.fatos ?? [];
  if (!fatos.length) return null;
  let best = null;
  for (const sample of trace(pushRing(outline, -0.45), 3)) {
    const gap = fatoGap(fatos, sample.point);
    if (gap < 5 || blocked(sample.point, 3, 3)) continue;
    if (masts.some(([x, y]) => Math.hypot(x - sample.point[0], y - sample.point[1]) < 3.4)) continue;
    if (!best || Math.abs(gap - 6) < Math.abs(best.gap - 6)) best = {...sample, gap};
  }
  if (!best) return null;
  const {point, normal} = best, top = plan.height_m;
  // Round roofs may have screens all the way around. The slack tail has
  // to hang clear of the glass, even on the sheltered side.
  const pivot = top + Math.max(5.05, plan.screen_top_m + 2.5);
  parts.box('mast', point, normal, {width: 0.38, depth: 0.38, lowZ: top, highZ: top + 0.16});
  // A round pole with a bearing and two raised collars at the swivel.
  const circle = radius => Array.from({length: 12}, (_, i) =>
    [point[0] + radius * Math.cos(i * Math.PI / 6), point[1] + radius * Math.sin(i * Math.PI / 6)]);
  const pole = circle(.047), bearing = circle(.067), collar = circle(.078);
  parts.band('mast', pole, top + .16, pivot - .095, true);
  parts.band('post', bearing, pivot - .08, pivot + .08, true);
  for (const z of [pivot - .095, pivot + .08]) {
    parts.band('rail', collar, z, z + .015, true);
    parts.flat('rail', collar, bearing, z + .015);
    parts.flat('rail', collar, bearing, z, false);
  }
  const cap = up3(point, pivot + .12);
  for (let i = 0; i < bearing.length; i += 2) {
    parts.quad('mast', cap, up3(bearing[i], pivot + .095), up3(bearing[i + 1], pivot + .095),
      up3(bearing[(i + 2) % bearing.length], pivot + .095));
  }
  parts.flat('mast', bearing, pole, pivot - .095, false);
  return up3(point, pivot);
}

// The outline of the deck, the towers on it and the ways in they keep clear of.
function towersOf(layout, shell, plan) {
  const outline = ringOf(shell.points), body = ringOf(plan.body), heading = Number(layout?.frame?.heading_deg) || 0;
  // The doors the ground floor has: the public way in on the design's front,
  // and the service door the busier characters carry on another side.
  const doors = [entranceOf(body, heading)];
  if (plan.profile === 'operations') doors.push(entranceOf(body, heading + 90));
  if (plan.profile === 'terminal') doors.push(entranceOf(body, heading + 180));
  const keepClear = doors.filter(Boolean).map(door => door.centre);
  const towers = towerSites(outline, plan, {fatos: layout?.fatos, curved: Boolean(shell.curved), keepClear});
  const atTower = (point, margin = 0.4, endMargin = 1.5) => towers.some(tower => {
    const dx = point[0] - tower.point[0], dy = point[1] - tower.point[1];
    const across = Math.abs(dx * -tower.normal[1] + dy * tower.normal[0]), along = dx * tower.normal[0] + dy * tower.normal[1];
    return across <= TOWER_W_M / 2 + margin && Math.abs(along) <= Math.max(plan.over_m, TOWER_OUT_M) + endMargin;
  });
  return {outline, body, keepClear, towers, atTower};
}

// Where the lift towers stand: the forecourt goes round them.
export const towerPlaces = (layout, shell, plan) => towersOf(layout, shell, plan).towers.map(tower => tower.point);

// The whole of it as colour groups, in the shape the base of the building is
// already drawn in: `groups` of positions, normals and indices in local
// metres, each with its colour, and for the fine or see-through parts the
// tier that says how far away it is still worth drawing.
//
// `open` leaves out what stands where the terminal floor is, for as long as somebody is on it and sees it from inside.
export function massingMesh(...given) {
  const steps = massingSteps(...given);
  for (;;) {const {done, value} = steps.next(); if (done) return value;}
}
// The same in steps, so that a map somebody is turning gets a frame between them.
export function* massingSteps(layout, shell, plan, {open = false} = {}) {
  if (!plan || !shell?.points) return null;
  const palette = STRUCTURE[plan.profile] ?? STRUCTURE.terminal, parts = new Parts(palette);
  const lobby = ringOf(plan.lobby), {outline, body, keepClear, towers, atTower} = towersOf(layout, shell, plan);
  const atDoor = (point, margin) => keepClear.some(([x, y]) => Math.hypot(point[0] - x, point[1] - y) <= plan.over_m + 6 + margin);

  deckEdge(parts, outline, lobby, plan, atTower, open);
  yield;
  if (!open) lobbyStorey(parts, body, lobby, plan);
  yield;
  const heading = Number(layout?.frame?.heading_deg) || 0;
  if (plan.garage_m > 0) parkingDecks(parts, body, plan);
  if (plan.form === 'stack' || plan.form === 'bowl') wallRelief(parts, body, plan, heading);
  yield;
  if (plan.wall_m > 0) windowFrames(parts, plan.clad, plan, heading);
  yield;
  const columns = plan.form === 'stack' ? 0
    : rakingColumns(parts, outline, plan, (point, margin) => atTower(point, margin) || atDoor(point, margin));
  for (const tower of towers) coreTower(parts, tower, plan, open);
  safetyNet(parts, outline, plan, atTower);
  yield;
  const screens = screenRuns(layout, outline);
  const masts = windScreens(parts, screens, layout ?? {}, plan);
  const windsock = windsockMount(parts, outline, layout ?? {}, plan, atTower, masts);
  return parts.finish({form: plan.form, relief: plan.relief, towers, columns, masts: masts.length, cone: Boolean(windsock), windsock,
    screens: screens.length, screen_m: round3(screens.reduce((sum, run) => sum + (run.length - 1) * 3, 0))});
}

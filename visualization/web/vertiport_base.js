// The lower storeys of the building a vertiport stands on: the part a person
// on the ground meets, and the part a clad wall on its own cannot carry.
//
// A vertiport is a 6 to 35 metre building with a deck on top. Painting the
// whole of it with one repeating window tile gives the thing every storey a
// terminal has except the one that matters: the ground floor is where a
// building has its structure, its depth and its way in, and a printed window
// grid at eye level reads as a wall of windows rather than as architecture.
//
// The podium has its own paving, masonry, glass and front doors. Architecture
// follows the layout's outline, height and heading. These meshes are display
// geometry, built once per design and afterwards only placed.
//
// The mesh is raw vertex arrays in local metres (east, north, up) around the
// layout frame, grouped by colour so the whole base is one primitive with a
// handful of instances — the same shape the deck's own slab is drawn in.

import {facadeWall} from './vertiport_shell.js';
import {RoofWindsock} from './vertiport_windsock.js';
import {GLASS_ALPHA, LIGHT_ALPHA, structureFragment, sunLit, surfaceWeather} from './vertiport_materials.js';
import {displayOnly} from './display_only.js';

// A building shorter than this keeps the plain clad wall it has today: below
// about three storeys there is no room for a colonnade under the deck, and a
// terrace round a two-metre plinth reads as a kerb.
export const PODIUM_FROM_M = 9;
// The base storey: tall enough to be a public ground floor, never so tall that
// it swallows the tower. Half-metre steps, so the cladding above it is painted
// at the same coarse pitch its cache already uses.
export const PODIUM_MIN_M = 4.5, PODIUM_MAX_M = 9, PODIUM_OF_BUILDING = 0.28;
// The canopy: the slab the colonnade carries, and the lit line under its edge.
export const CANOPY_M = 0.9, CANOPY_OUT_M = 1.05, COVE_M = 0.16;
// The terrace the building stands on, how far it is buried so a slope still
// meets stone rather than air, and the flight up to it.
export const TERRACE_OUT_M = 2.6, TERRACE_BURY_M = 2.4;
export const STEP_RISE_M = 0.15, STEP_TREAD_M = 0.42, STEP_COUNT = 3;
export const TERRACE_RISE_M = STEP_RISE_M * STEP_COUNT;
// The colonnade. The pitch is a target: the columns are spread evenly round
// the ring so the last bay is the same as the first.
export const COLUMN_SPACING_M = 9, COLUMN_MIN = 12, COLUMN_MAX = 56;
export const COLUMN_SIDES = 6, COLUMN_TAPER = 0.9;
export const COLUMN_SHOE_M = 0.27, COLUMN_SHOE_OF_RADIUS = 1.22;
// The gap between a column and the glass behind it. Without it the two share
// pixels at distance and the colonnade reads as a pattern on the wall.
export const COLUMN_GAP_M = 0.18;
// The way in: how wide the doors and the flight are, and how far the entrance
// canopy reaches over the steps.
export const ENTRANCE_W_M = 12, PORTAL_H_M = 3.4;

// Cool, and lit rather than coloured: a pale structure against dark glass is
// what reads as a terminal at the distance a deck is usually looked at from,
// and the one saturated colour is the light line, which is the map's own.
export const BASE = {
  terrace: '#aab2b8', terraceEdge: '#8f979d', step: '#bcc3c8', cheek: '#a3abb1',
  column: '#e4e9ec', trim: '#9fb0b8',
  glass: '#22323c', door: '#16222a',
  canopy: '#6b747b', soffit: '#4d565d', cove: '#7fe9f5',
};

const SITE_COLOURS = {
  paving: '#9b9b91', curb: '#c1c3b8', planter: '#85867d',
  soil: '#53543f', foliage: '#596c47', foliageTop: '#6e8055',
  door: '#263b41', steel: '#647176', frame: '#a0a8a7', glass: '#527078',
  lintel: '#767e7d', sill: '#a9a89b', serviceDoor: '#46555a',
  bollard: '#7d7f74', bollardCap: '#b7a05e', threshold: '#c3c3b7',
};

const FRONTAGES = {
  civic: {
    width: 13, depth: 2.6, glazing: 0.32, opening: 0.7, bay: 9, supports: 4, landscape: true,
    colours: {wall: '#a49b88', canopy: '#393e3e', support: '#b5aa94', trim: '#836c52', paving: '#aaa498'},
  },
  pavilion: {
    width: 9.6, depth: 2.35, glazing: -0.24, opening: 0.88, bay: 7.5, supports: 2, landscape: true,
    colours: {wall: '#8b7f6f', canopy: '#4d4d43', support: '#80664d', trim: '#85694e', paving: '#9a9687', bench: '#816b51'},
  },
  operations: {
    width: 7, depth: 1.9, glazing: 0.65, opening: 0.42, bay: 8, supports: 2, service: true,
    colours: {wall: '#6c7572', canopy: '#3e4a4b', support: '#535e5f', trim: '#7f8989', paving: '#858985'},
  },
  terminal: {
    width: 15, depth: 2.68, glazing: 0, opening: 0.84, bay: 11, supports: 3, service: true,
    colours: {wall: '#8b969c', canopy: '#4c595e', support: '#a49c8c', trim: '#947966', paving: '#949b99'},
  },
};

const round3 = value => Math.round(value * 1000) / 1000 + 0;
// The base is drawn where the rest of the building is drawn, so it never
// appears or goes without its wall.
export const BASE_ID = id => `vertiport:${id}:base`;
// Where a placed base stands, from the frame it was placed by.
const originOf = (C, matrix) => {
  const column = C?.Matrix4?.getTranslation?.(matrix, new C.Cartesian3());
  return column && Number.isFinite(column.x) ? column : null;
};
const distanceBetween = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
// A matrix of its own for every primitive that shares a placement: Cesium
// keeps the object it is handed, and two primitives on one object move as one
// only until somebody writes to it.
const C_clone = (C, matrix) => (C?.Matrix4?.clone ? C.Matrix4.clone(matrix, new C.Matrix4()) : matrix);
const clamp = (low, value, high) => Math.min(high, Math.max(low, value));

function signedArea(points) {
  let sum = 0;
  for (let index = 0, count = points.length; index < count; index++) {
    const [x1, y1] = points[index], [x2, y2] = points[(index + 1) % count];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

// The same ring walked anticlockwise, whichever way the layout gave it. Every
// winding rule below depends on it: anticlockwise is what makes an edge normal
// point out of the building and a face wind outward under back-face culling.
export function ringOf(points) {
  const ring = (points ?? []).filter(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))
    .map(([x, y]) => [x, y]);
  return signedArea(ring) < 0 ? ring.reverse() : ring;
}

// Outward normal of each edge of an anticlockwise ring: the edge from point
// `index` to the next one.
function edgeNormals(ring) {
  return ring.map(([x, y], index) => {
    const [nx, ny] = ring[(index + 1) % ring.length];
    const dx = nx - x, dy = ny - y, length = Math.hypot(dx, dy) || 1;
    return [dy / length, -dx / length];
  });
}

// The ring pushed out by `metres` on its own edges: each vertex moves along the
// bisector of its two edges, far enough that both edges land exactly `metres`
// out — a mitre. A radial push from the centroid (what the 8 cm cladding offset
// uses, where the error is under a millimetre) moves the middle of a long side
// by `metres` and its corners by much less, and at the two and a half metres a
// terrace stands out, that difference is a visibly crooked terrace.
export function pushRing(points, metres) {
  const ring = ringOf(points);
  if (ring.length < 3) return ring;
  const normals = edgeNormals(ring);
  return ring.map(([x, y], index) => {
    const previous = normals[(index - 1 + ring.length) % ring.length], current = normals[index];
    const bx = previous[0] + current[0], by = previous[1] + current[1];
    const length = Math.hypot(bx, by) || 1;
    const bisector = [bx / length, by / length];
    // Clamped so a ring that doubles back on itself grows a spike rather than
    // running off to infinity.
    const reach = metres / Math.max(0.25, bisector[0] * current[0] + bisector[1] * current[1]);
    return [round3(x + bisector[0] * reach), round3(y + bisector[1] * reach)];
  });
}

export function perimeterOf(ring) {
  let total = 0;
  for (let index = 0; index < ring.length; index++) {
    const [x, y] = ring[index], [nx, ny] = ring[(index + 1) % ring.length];
    total += Math.hypot(nx - x, ny - y);
  }
  return total;
}

// The base storey of a building this tall, or 0 for one too short to carry one.
// Height alone decides it, so the wall above can be painted for the remaining
// height without knowing anything about the footprint.
export function podiumHeight(buildingHeightM) {
  const height = Number(buildingHeightM) || 0;
  if (!(height >= PODIUM_FROM_M)) return 0;
  return Math.round(clamp(PODIUM_MIN_M, height * PODIUM_OF_BUILDING, PODIUM_MAX_M) * 2) / 2;
}

// The clad wall above the base: what the facade is painted for and what the
// shell's rows are laid out over. A building with no base keeps the buried
// skirt the cladding used to carry on its own.
export function cladHeight(buildingHeightM) {
  const height = Number(buildingHeightM) || 0;
  const podium = podiumHeight(height);
  return podium > 0 ? Math.max(0.2, Math.round((height - podium) * 2) / 2) : facadeWall(height);
}

// What the base of this building is made of, or null when it has none. `ring`
// is the wall face in local metres — the cladding ring, so the glazing lands
// where the wall above it does.
export function basePlan(buildingHeightM, ring) {
  const podium = podiumHeight(buildingHeightM);
  const face = ringOf(ring);
  if (!(podium > 0) || face.length < 3) return null;
  const perimeter = perimeterOf(face);
  // A footprint too small to stand a terrace round without it closing on
  // itself. No vertiport is anywhere near this; it is here so a hand-made
  // layout cannot produce a knot of geometry.
  if (!(perimeter > 16 * TERRACE_OUT_M)) return null;
  const columns = Math.round(clamp(COLUMN_MIN, perimeter / COLUMN_SPACING_M, COLUMN_MAX));
  const radius = round3(clamp(0.34, podium * 0.075, 0.62));
  return {
    podium_m: podium,
    // The canopy hangs under the tower, so the colonnade stops below it.
    soffit_m: round3(podium - CANOPY_M),
    terrace_m: TERRACE_RISE_M,
    perimeter_m: round3(perimeter),
    columns, pitch_m: round3(perimeter / columns), radius_m: radius,
    // The gap keeps the column clear of the glass; the tower above overhangs
    // the whole colonnade by the canopy's own reach.
    column_out_m: round3(radius + COLUMN_GAP_M),
  };
}

// Where the way in is: the middle of the side the layout's own design frame
// calls front (its south side), turned with the building. Deterministic, so
// the same design always has its doors in the same place, and it follows a
// heading edit round the building without anything else being told.
export function entranceOf(ring, headingDeg = 0) {
  const face = ringOf(ring);
  if (face.length < 3) return null;
  const angle = (Number(headingDeg) || 0) * Math.PI / 180;
  // `rotatePoints` maps a design point to the display; the design frame's
  // south, [0, -1], arrives here.
  // `+ 0` so a heading of zero gives north as 0 rather than -0.
  const out = [-Math.sin(angle) + 0, -Math.cos(angle) + 0];
  const reach = face.map(([x, y]) => x * out[0] + y * out[1]);
  const far = Math.max(...reach);
  const front = face.filter((_, index) => reach[index] >= far - 0.5);
  const middle = front.reduce((sum, [x, y]) => [sum[0] + x / front.length, sum[1] + y / front.length], [0, 0]);
  // Slid back out onto the wall itself: the mean of the front points sits a
  // few centimetres inside it wherever the corner curves reach into the side,
  // and the doors and the flight are measured from the face.
  const inside = far - (middle[0] * out[0] + middle[1] * out[1]);
  const centre = [middle[0] + out[0] * inside, middle[1] + out[1] * inside];
  return {centre: [round3(centre[0]), round3(centre[1])], out, along: [-out[1], out[0]]};
}

// ---------------------------------------------------------------------------
// Mesh building. Positions are [east, north, up] in metres around the layout
// frame; every face is wound anticlockwise seen from outside, because the
// appearance that draws this culls back faces.

class Mesh {
  constructor() {this.positions = []; this.normals = []; this.indices = [];}
  vertex([x, y, z], [nx, ny, nz]) {
    this.positions.push(x, y, z); this.normals.push(nx, ny, nz);
    return this.positions.length / 3 - 1;
  }
  // Four corners in order round the face, seen from outside.
  quad(a, b, c, d, normal) {
    const base = this.vertex(a, normal);
    this.vertex(b, normal); this.vertex(c, normal); this.vertex(d, normal);
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  get triangles() {return this.indices.length / 3;}
}

// The outside face of a ring between two heights.
function band(mesh, ring, lowZ, highZ) {
  const normals = edgeNormals(ring);
  for (let index = 0; index < ring.length; index++) {
    const [x, y] = ring[index], [nx, ny] = ring[(index + 1) % ring.length];
    const [ex, ey] = normals[index];
    mesh.quad([x, y, lowZ], [nx, ny, lowZ], [nx, ny, highZ], [x, y, highZ], [ex, ey, 0]);
  }
}

// The flat ring between an outer and an inner outline at one height, facing up
// or (`up` false) down — a terrace top, a canopy's upper face, a soffit.
function deck(mesh, outer, inner, z, up = true) {
  const normal = [0, 0, up ? 1 : -1];
  for (let index = 0; index < outer.length; index++) {
    const next = (index + 1) % outer.length;
    const a = [outer[index][0], outer[index][1], z], b = [outer[next][0], outer[next][1], z];
    const c = [inner[next][0], inner[next][1], z], d = [inner[index][0], inner[index][1], z];
    if (up) mesh.quad(a, b, c, d, normal); else mesh.quad(d, c, b, a, normal);
  }
}

// A regular prism standing on its axis, with a top cap and no bottom: a column
// foot sits in the terrace and its head in the soffit, so neither is ever seen.
function column(mesh, [x, y], lowRadius, highRadius, lowZ, highZ, sides = COLUMN_SIDES) {
  const at = (radius, z, step) => {
    const angle = step / sides * Math.PI * 2;
    return [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, z];
  };
  for (let step = 0; step < sides; step++) {
    const angle = (step + 0.5) / sides * Math.PI * 2;
    const normal = [Math.cos(angle), Math.sin(angle), 0];
    mesh.quad(at(lowRadius, lowZ, step), at(lowRadius, lowZ, step + 1),
      at(highRadius, highZ, step + 1), at(highRadius, highZ, step), normal);
  }
  const centre = mesh.vertex([x, y, highZ], [0, 0, 1]);
  const rim = [];
  for (let step = 0; step < sides; step++) rim.push(mesh.vertex(at(highRadius, highZ, step), [0, 0, 1]));
  for (let step = 0; step < sides; step++) mesh.indices.push(centre, rim[step], rim[(step + 1) % sides]);
}

// A box standing on the ground plane, `depth` along `out` and `width` across
// it: every part of the entrance is one of these.
function block(mesh, centre, out, {width, depth, lowZ, highZ, offset = 0}) {
  // A right-handed frame: `out` across the depth, `side` across the width, up.
  // Each face is laid down in the order that winds it anticlockwise from
  // outside for that frame; the two horizontal ones close the box.
  const side = [-out[1], out[0]];
  const at = (a, b, z) => [
    centre[0] + out[0] * (offset + depth / 2 * b) + side[0] * (width / 2 * a),
    centre[1] + out[1] * (offset + depth / 2 * b) + side[1] * (width / 2 * a), z];
  const forward = [out[0], out[1], 0], across = [side[0], side[1], 0];
  const back = value => [-value[0], -value[1], -value[2]];
  mesh.quad(at(-1, 1, lowZ), at(1, 1, lowZ), at(1, 1, highZ), at(-1, 1, highZ), forward);
  mesh.quad(at(1, -1, lowZ), at(-1, -1, lowZ), at(-1, -1, highZ), at(1, -1, highZ), back(forward));
  mesh.quad(at(1, -1, lowZ), at(1, -1, highZ), at(1, 1, highZ), at(1, 1, lowZ), across);
  mesh.quad(at(-1, 1, lowZ), at(-1, 1, highZ), at(-1, -1, highZ), at(-1, -1, lowZ), back(across));
  mesh.quad(at(-1, -1, highZ), at(-1, 1, highZ), at(1, 1, highZ), at(1, -1, highZ), [0, 0, 1]);
  mesh.quad(at(1, -1, lowZ), at(1, 1, lowZ), at(-1, 1, lowZ), at(-1, -1, lowZ), [0, 0, -1]);
}

// Positions evenly spread round a ring, with the outward normal of the edge
// each one landed on: where the columns stand.
export function spreadRing(ring, count) {
  const normals = edgeNormals(ring);
  const lengths = ring.map(([x, y], index) => {
    const [nx, ny] = ring[(index + 1) % ring.length];
    return Math.hypot(nx - x, ny - y);
  });
  const perimeter = lengths.reduce((sum, length) => sum + length, 0) || 1;
  const places = [];
  let edge = 0, walked = 0;
  for (let step = 0; step < count; step++) {
    const target = (step + 0.5) * perimeter / count;
    while (edge < ring.length - 1 && walked + lengths[edge] < target) {walked += lengths[edge]; edge++;}
    const t = lengths[edge] > 0 ? (target - walked) / lengths[edge] : 0;
    const [x, y] = ring[edge], [nx, ny] = ring[(edge + 1) % ring.length];
    places.push({point: [round3(x + (nx - x) * t), round3(y + (ny - y) * t)], normal: normals[edge]});
  }
  return places;
}

function layers() {
  const groups = new Map();
  const into = name => {
    if (!groups.has(name)) groups.set(name, new Mesh());
    return groups.get(name);
  };
  return {groups, into};
}

function finishMesh(groups, palette, layout) {
  const built = [...groups.entries()].map(([name, mesh]) => ({name, color: palette[name],
    positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, triangles: mesh.triangles}));
  return {...layout, groups: built, triangles: built.reduce((sum, group) => sum + group.triangles, 0)};
}

// The wall near this position along the entrance, as a depth relative to the
// middle of the front. At a curved facade the ends of a canopy sit farther
// back than its centre. Measure them against the actual wall before projecting.
function facadeDepth(ring, {centre, along, out}, station) {
  let mostForward = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ax = a[0] - centre[0], ay = a[1] - centre[1];
    const bx = b[0] - centre[0], by = b[1] - centre[1];
    const from = ax * along[0] + ay * along[1], to = bx * along[0] + by * along[1];
    if (from === to || station < Math.min(from, to) || station > Math.max(from, to)) continue;
    const t = (station - from) / (to - from);
    const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
    mostForward = Math.max(mostForward, x * out[0] + y * out[1]);
  }
  return mostForward;
}

function frontageParts(into, ring, entry) {
  return (name, {at = 0, width, inner, outer, lowZ, highZ, round = false}) => {
    const setback = Math.min(facadeDepth(ring, entry, at - width / 2), facadeDepth(ring, entry, at + width / 2));
    if (!Number.isFinite(setback) || highZ <= lowZ) return;
    const centre = entry.centre.map((value, axis) => value + at * entry.along[axis]);
    const offset = setback + (outer + inner) / 2, depth = outer - inner;
    if (round) {
      const position = centre.map((value, axis) => value + offset * entry.out[axis]);
      const radius = Math.min(width, depth) / 2;
      column(into(name), position, radius, radius * 0.64, lowZ, highZ, 7);
      return;
    }
    block(into(name), centre, entry.out, {
      width, depth, offset, lowZ, highZ,
    });
  };
}

function podiumGlazing(into, ring, {out}, style, rise, soffit) {
  const normals = edgeNormals(ring);
  const available = soffit - rise;
  const top = soffit - 0.24, bottom = Math.max(rise + 0.2, top - available * style.opening);
  for (const [i, a] of ring.entries()) {
    const [nx, ny] = normals[i];
    if (nx * out[0] + ny * out[1] < style.glazing) continue;
    const b = ring[(i + 1) % ring.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const bays = Math.max(1, Math.round(length / style.bay));
    const gap = length > style.bay * 0.55 ? 0.32 / length : 0.013;
    for (let bay = 0; bay < bays; bay++) {
      const from = bay / bays + gap, to = (bay + 1) / bays - gap;
      if (to <= from) continue;
      const at = (t, z, offset) => [
        a[0] + (b[0] - a[0]) * t + nx * offset,
        a[1] + (b[1] - a[1]) * t + ny * offset, z,
      ];
      const face = (name, low, high, offset) => into(name).quad(
        at(from, low, offset), at(to, low, offset), at(to, high, offset), at(from, high, offset), [nx, ny, 0]);
      face('glass', bottom, top, 0.065);
      face('sill', bottom, bottom + 0.12, 0.08);
      if (top - bottom > 3.6) face('frame', (bottom + top) / 2, (bottom + top) / 2 + 0.12, 0.08);
    }
  }
}

function publicEntrance(part, style, rise, soffit, podium) {
  const {width, depth, supports, landscape, service} = style;
  const head = Math.min(soffit - 0.38, rise + 3.75);
  const threshold = rise + 0.035;
  part('paving', {width: width + 3, inner: -0.2, outer: 2.65, lowZ: -1.4, highZ: threshold});
  part('threshold', {width: width * 0.68, inner: -0.12, outer: 1.35, lowZ: rise, highZ: threshold + 0.025});
  part('trim', {width: width * 0.7, inner: -0.38, outer: 0.24, lowZ: threshold, highZ: head});
  part('door', {width: width * 0.63, inner: -0.22, outer: 0.28, lowZ: threshold, highZ: head - 0.31});
  part('frame', {width: 0.12, inner: 0.23, outer: 0.34, lowZ: threshold, highZ: head - 0.30});
  part('canopy', {width: width + 1.3, inner: -0.7, outer: depth, lowZ: head, highZ: head + 0.32});
  part('lintel', {width: width + 1.3, inner: depth - 0.09, outer: depth + 0.03, lowZ: head + 0.16, highZ: head + 0.29});
  const isTerminal = style === FRONTAGES.terminal, isCivic = style === FRONTAGES.civic;
  const crown = isTerminal ? podium + 0.68 : podium - 0.12;
  const postDepth = isCivic ? 1.52 : Math.min(depth - 0.32, 2.14);
  if (isTerminal || isCivic) {
    part('support', {width: width + 1.24, inner: -0.46, outer: postDepth + 0.19, lowZ: crown - 0.27, highZ: crown});
  }
  for (let i = 0; i < supports; i++) {
    const t = supports > 1 ? i / (supports - 1) - 0.5 : 0;
    // Put the central pier of the main terminal off axis, clear of the doors.
    const at = Math.abs(t) < 0.02 ? width * 0.34 : width * (t * 0.94 + Math.sign(t) * 0.055);
    const tall = isTerminal || isCivic;
    part('support', {at, width: tall ? 0.66 : 0.25, inner: postDepth - 0.19, outer: postDepth + 0.14,
      lowZ: rise - 0.08, highZ: tall ? crown - 0.18 : head});
  }
  for (const side of [-1, 1]) {
    const at = side * (width / 2 + 3.5);
    // The two kerbs frame the pickup edge and leave an open approach to the doors.
    const curbWidth = (width + 0.7) / 2;
    part('curb', {at: side * (curbWidth / 2 + 1.15), width: curbWidth, inner: 2.48, outer: 2.68,
      lowZ: rise - 0.06, highZ: threshold + 0.11});
    if (landscape) {
      part('planter', {at, width: 4.7, inner: 1.03, outer: 2.28, lowZ: rise - 0.18, highZ: rise + 0.46});
      part('soil', {at, width: 4.34, inner: 1.2, outer: 2.11, lowZ: rise + 0.44, highZ: rise + 0.475});
      for (let shrub = -1; shrub <= 1; shrub++) {
        const centre = at + shrub * 1.4;
        const inset = shrub === 0 ? 0 : 0.12;
        part('foliage', {at: centre - 0.24, width: 1.23, inner: 1.24 + inset, outer: 2.07,
          lowZ: rise + 0.47, highZ: rise + 0.92 - inset, round: true});
        part('foliageTop', {at: centre + 0.24, width: 0.88, inner: 1.27, outer: 2.02 - inset,
          lowZ: rise + 0.47, highZ: rise + 0.82 + inset, round: true});
      }
    }
    if (style.colours.bench) {
      const bench = side * (width / 2 + 0.7);
      part('bench', {at: bench, width: 1.9, inner: 1.12, outer: 1.58, lowZ: rise + 0.39, highZ: rise + 0.47});
      for (const leg of [-0.73, 0.73]) {
        part('steel', {at: bench + leg, width: 0.13, inner: 1.15, outer: 1.55, lowZ: rise, highZ: rise + 0.39});
      }
    }
    if (service) {
      part('bollard', {at: side * (width / 2 + 0.44), width: 0.16, inner: 2.13, outer: 2.29,
        lowZ: threshold, highZ: threshold + 0.94});
      part('bollardCap', {at: side * (width / 2 + 0.44), width: 0.16, inner: 2.13, outer: 2.29,
        lowZ: threshold + 0.88, highZ: threshold + 0.97});
    }
  }
}

function serviceEntrance(part, rise, soffit) {
  const height = Math.min(4.5, soffit - rise - 0.3);
  const span = {width: 6.4, inner: -0.28, outer: 0.16};
  part('serviceDoor', {...span, lowZ: rise, highZ: rise + height});
  for (let z = rise + 0.36; z < rise + height - 0.08; z += 0.36) {
    part('steel', {...span, inner: 0.1, outer: 0.176, lowZ: z, highZ: z + 0.024});
  }
  part('canopy', {width: 7.8, inner: -0.35, outer: 1.45, lowZ: rise + height, highZ: rise + height + 0.22});
  part('curb', {width: 7.8, inner: 1.8, outer: 2.14, lowZ: rise, highZ: rise + 0.075});
}

function siteBase(ring, plan, headingDeg, profile) {
  const style = FRONTAGES[profile];
  const entrance = entranceOf(ring, headingDeg);
  const {groups, into} = layers();
  const {podium_m: podium, soffit_m: soffit} = plan;
  const rise = 0.18;
  const paving = pushRing(ring, 2.22);
  const cornice = pushRing(ring, 0.44);
  band(into('wall'), ring, rise, podium);
  band(into('paving'), paving, -TERRACE_BURY_M, rise);
  deck(into('paving'), paving, ring, rise);
  band(into('canopy'), cornice, podium - 0.35, podium);
  deck(into('canopy'), cornice, ring, podium);
  deck(into('lintel'), cornice, ring, podium - 0.35, false);
  podiumGlazing(into, ring, entrance, style, rise, soffit);
  publicEntrance(frontageParts(into, ring, entrance), style, rise, soffit, podium);
  if (style.service) {
    const service = entranceOf(ring, headingDeg + (profile === 'operations' ? 90 : 180));
    serviceEntrance(frontageParts(into, ring, service), rise, soffit);
  }
  return finishMesh(groups, {...SITE_COLOURS, ...style.colours}, {profile, podium_m: podium, columns: style.supports, entrance});
}

// Short buildings keep the wall and deck. Their only new volume is the
// sheltered entrance, so the facade still reaches the local ground.
export function lowBaseMesh(face, height, {headingDeg = 0, profile = 'pavilion'} = {}) {
  height = Number(height);
  const ring = ringOf(face);
  if (!Number.isFinite(height) || height < 3 || height >= PODIUM_FROM_M ||
      ring.length < 3 || !Object.hasOwn(FRONTAGES, profile)) return null;
  const entrance = entranceOf(ring, headingDeg);
  const style = {...FRONTAGES[profile], width: 6.4, depth: 1.75, supports: 2, service: true};
  const {groups, into} = layers();
  publicEntrance(frontageParts(into, ring, entrance), style, 0.06, Math.min(height - 0.35, 3.8), 0);
  return groups.size ? finishMesh(groups, {...SITE_COLOURS, ...style.colours}, {profile, podium_m: 0, columns: style.supports, entrance}) : null;
}

// The whole base as colour groups. `face` is the wall face in local metres
// (the cladding ring the facade above is drawn on) and heights are metres
// above the ground the building stands on.
export function baseMesh(face, plan, {headingDeg = 0, profile} = {}) {
  if (!plan) return null;
  const glass = ringOf(face);
  if (Object.hasOwn(FRONTAGES, profile)) return siteBase(glass, plan, headingDeg, profile);
  const terraceRing = pushRing(glass, TERRACE_OUT_M);
  const canopyRing = pushRing(glass, CANOPY_OUT_M);
  const {groups, into} = layers();
  const {podium_m: podium, soffit_m: soffit, terrace_m: rise, radius_m: radius, column_out_m: out} = plan;

  // The terrace: a low stone platform the whole building stands on, buried
  // deep enough that a slope meets stone and not the underside of a slab.
  band(into('terraceEdge'), terraceRing, -TERRACE_BURY_M, rise - 0.08);
  band(into('terrace'), terraceRing, rise - 0.08, rise);
  deck(into('terrace'), terraceRing, glass, rise);

  // The colonnade: a shoe, then a shaft tapering into the soffit.
  const columns = into('column');
  for (const {point, normal} of spreadRing(glass, plan.columns)) {
    const centre = [point[0] + normal[0] * out, point[1] + normal[1] * out];
    column(columns, centre, radius * COLUMN_SHOE_OF_RADIUS, radius * COLUMN_SHOE_OF_RADIUS, rise, rise + COLUMN_SHOE_M);
    column(columns, centre, radius, radius * COLUMN_TAPER, rise + COLUMN_SHOE_M, soffit);
  }

  // The lobby behind them, and the line that divides it into floors: a two
  // storey lobby without one reads as a single impossibly tall pane.
  band(into('glass'), glass, rise, soffit);
  const transom = round3(rise + (soffit - rise) / 2);
  if (soffit - rise > 5) band(into('trim'), pushRing(glass, 0.06), transom - 0.07, transom + 0.07);

  // The canopy the colonnade carries, with the tower standing back on top of
  // it: an overhanging edge, a lit line under it, and the shaded underside
  // that makes the whole storey read as sheltered rather than printed.
  band(into('canopy'), canopyRing, soffit + COVE_M, podium);
  band(into('cove'), canopyRing, soffit, soffit + COVE_M);
  deck(into('soffit'), canopyRing, glass, soffit, false);
  deck(into('canopy'), canopyRing, glass, podium);

  // The way in: doors in the glass, a flight down off the terrace with a lit
  // parapet either side, and a canopy of its own over the steps.
  const entrance = entranceOf(glass, headingDeg);
  if (entrance) {
    const {centre, out: forward} = entrance;
    block(into('trim'), centre, forward, {width: ENTRANCE_W_M * 0.62, depth: 0.3, offset: 0.1, lowZ: rise, highZ: rise + PORTAL_H_M});
    block(into('door'), centre, forward, {width: ENTRANCE_W_M * 0.62 - 0.5, depth: 0.32, offset: 0.16, lowZ: rise, highZ: rise + PORTAL_H_M - 0.35});
    const steps = into('step');
    for (let step = 0; step < STEP_COUNT; step++) {
      block(steps, centre, forward, {width: ENTRANCE_W_M, depth: STEP_TREAD_M,
        offset: TERRACE_OUT_M + STEP_TREAD_M * (step + 0.5), lowZ: -TERRACE_BURY_M, highZ: rise - STEP_RISE_M * (step + 1)});
    }
    const flight = STEP_TREAD_M * STEP_COUNT;
    for (const side of [-1, 1]) {
      const cheek = [centre[0] - forward[1] * side * (ENTRANCE_W_M / 2 + 0.3), centre[1] + forward[0] * side * (ENTRANCE_W_M / 2 + 0.3)];
      block(into('cheek'), cheek, forward, {width: 0.6, depth: flight + TERRACE_OUT_M * 0.4,
        offset: TERRACE_OUT_M * 0.8 + flight / 2, lowZ: -TERRACE_BURY_M, highZ: rise + 0.55});
      block(into('cove'), cheek, forward, {width: 0.6, depth: flight + TERRACE_OUT_M * 0.4,
        offset: TERRACE_OUT_M * 0.8 + flight / 2, lowZ: rise + 0.55, highZ: rise + 0.63});
    }
    const reach = TERRACE_OUT_M + flight + 0.6;
    block(into('canopy'), centre, forward, {width: ENTRANCE_W_M + 3, depth: reach,
      offset: reach / 2, lowZ: soffit - 0.62, highZ: soffit - 0.2});
    block(into('cove'), centre, forward, {width: ENTRANCE_W_M + 3, depth: 0.14,
      offset: reach - 0.07, lowZ: soffit - 0.72, highZ: soffit - 0.62});
  }

  return finishMesh(groups, BASE, {podium_m: podium, columns: plan.columns, entrance});
}

// ---------------------------------------------------------------------------

// How far the finer tiers of a building are drawn. A group may carry a `tier`:
// 'detail' for parts a few centimetres across (posts, mullions, net arms),
// 'sheer' for the see-through ones (the net, the wind screens). Past these
// distances they are under a pixel, or a tint nobody can tell from the sky.
export const DETAIL_REACH_M = 2500, SHEER_REACH_M = 5000;
const TIERS = [
  {tier: 'detail', reach: DETAIL_REACH_M, translucent: false},
  {tier: 'sheer', reach: SHEER_REACH_M, translucent: true},
];

function surfaceAlpha(group) {
  if (group.gloss || group.name === 'glass' || group.name === 'door') return GLASS_ALPHA;
  if (group.name === 'downlight' || group.name === 'cove' || group.name === 'lamp') return LIGHT_ALPHA;
  return group.alpha ?? 1;
}

// The bases of every placed vertiport: one primitive each, because a colonnade
// is fifty small solids and fifty entities per deck is a different order of
// cost from one. Each colour group is an instance carrying the batch
// attributes the map's other colour geometry carries, so they share its
// compiled program; the whole base is placed by one matrix, and a design that
// has not changed is not rebuilt. The finer tiers are a primitive each beside
// it, so the building far away costs only its mass.
//
// `paced` where somebody is watching: the mass of one building, or one of its
// finer tiers, is built in a frame, the nearest first. Each tier is built about
// a kilometre before it is shown and not when the mass is, 17 km away: of the
// 10 to 20 ms a building takes on a fast desktop the finer two are half.
export class BaseStructures {
  constructor(C, scene, {paced = false} = {}) {
    this.C = C; this.scene = scene; this.byId = new Map(); this.visible = true;
    this.waiting = new Map(); this.paced = paced;
    // Whether the scene's light is a sun somebody chose (vertiport_materials.js).
    this.lit = sunLit(C, scene);
  }
  // How one tier of a building is shaded. A faint building is being edited,
  // not looked at: it keeps the plain colour it always had.
  appearance(tier, fade) {
    const C = this.C, sheer = tier === 'sheer';
    const source = fade < 1 ? null : sheer ? (this.lit ? structureFragment({lit: true, sheer: true}) : null)
      : structureFragment({lit: this.lit});
    const appearance = new C.PerInstanceColorAppearance({translucent: sheer || fade < 1, closed: !sheer,
      ...(source ? {fragmentShaderSource: source} : {})});
    if (source && this.lit && !sheer) appearance.uniforms = {u_vpClimate: surfaceWeather(C, this.scene)};
    return appearance;
  }
  // The look changed: the same geometry under the other light. Answers
  // whether anything had to change.
  setLit(lit) {
    const next = Boolean(lit);
    if (next === this.lit) return false;
    this.lit = next;
    for (const held of this.byId.values()) {
      held.primitive.appearance = this.appearance('mass', held.fade);
      for (const extra of held.extras) extra.primitive.appearance = this.appearance(extra.tier, held.fade);
    }
    return true;
  }
  // A preview supplies its mesh. A fixed site supplies a stable factory,
  // called only for a new placement within range. Its temporary arrays
  // can be collected as soon as the typed geometry has been constructed.
  // `matrix` is the layout frame standing on the ground,
  // `far` how far away the base is still drawn, `fade` 1 or the dimmed alpha.
  set(id, {mesh: source, matrix, far = Infinity, fade = 1, key = null}) {
    const held = this.byId.get(id);
    if (held && key !== null && held.key === key && held.mesh === source) {
      // The same base in the same place: only the transform can have moved.
      held.primitive.modelMatrix = matrix;
      for (const extra of held.extras) extra.primitive.modelMatrix = C_clone(this.C, matrix);
      held.windsock?.place(matrix);
      held.far = far;
      held.origin = originOf(this.C, matrix);
      return held.primitive;
    }
    // What stood here comes back whole in the same frame: nothing blinks.
    const stood = new Set(held?.extras.map(extra => extra.tier));
    this.clear(id);
    if (!matrix || (typeof source !== 'function' && !source?.groups?.length)) return null;
    // Cesium also combines geometry for show=false primitives. Leave bases
    // outside the overview on the CPU until the camera is 1 km short of far.
    const origin = originOf(this.C, matrix), eye = this.scene.camera?.positionWC;
    if (Number.isFinite(far) && eye && origin && distanceBetween(eye, origin) > far + 1000) {
      this.waiting.set(id, {mesh: source, matrix, far, fade, key, origin});
      return null;
    }
    const mesh = typeof source === 'function' ? source() : source;
    if (!mesh?.groups?.length) return null;
    const C = this.C;
    const attribute = (values, size, datatype) => new C.GeometryAttribute({componentDatatype: datatype, componentsPerAttribute: size, values});
    const instance = (group, name) => new C.GeometryInstance({
      id: name,
      geometry: new C.Geometry({
        attributes: {
          position: attribute(new Float64Array(group.positions), 3, C.ComponentDatatype.DOUBLE),
          normal: attribute(new Float32Array(group.normals), 3, C.ComponentDatatype.FLOAT),
        },
        indices: group.positions.length / 3 > 65535 ? new Uint32Array(group.indices) : new Uint16Array(group.indices),
        primitiveType: C.PrimitiveType.TRIANGLES,
        boundingSphere: C.BoundingSphere.fromVertices(group.positions),
      }),
      // Show and colour. Not the distance condition the map's entity batches
      // carry: Cesium evaluates that one against a per-instance bounding
      // sphere it fixes when the primitive is built, and under a model matrix
      // that is the wrong sphere — measured, the whole base disappears at any
      // distance. How far a base is drawn is `tick`'s business instead.
      attributes: {
        show: new C.ShowGeometryInstanceAttribute(this.visible),
        // Glass says so in its alpha while the building is solid; a faint
        // building is faint all over.
        color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(group.color)
          .withAlpha(fade < 1 ? (group.alpha ?? 1) * fade : surfaceAlpha(group))),
      },
    });
    const mass = mesh.groups.filter(group => !group.tier);
    const primitive = this.scene.primitives.add(new C.Primitive({
      geometryInstances: mass.map(group => instance(group, BASE_ID(id))), modelMatrix: matrix,
      appearance: this.appearance('mass', fade),
      asynchronous: false, allowPicking: true, show: this.visible}));
    const extras = [], later = [];
    for (const {tier, reach, translucent} of TIERS) {
      const groups = mesh.groups.filter(group => group.tier === tier);
      if (!groups.length) continue;
      const make = at => {const part = new C.Primitive({
        geometryInstances: groups.map(group => instance(group, `${BASE_ID(id)}:${tier}`)), modelMatrix: C_clone(C, at),
        // A see-through sheet is one face seen from either side; everything
        // else here is a closed solid or a plate drawn on both of its sides.
        appearance: this.appearance(tier, fade),
        asynchronous: false, allowPicking: !translucent, show: this.visible});
        return {reach, tier, primitive: this.scene.primitives.add(translucent ? displayOnly(part) : part)};};
      if (this.paced && Number.isFinite(far) && !stood.has(tier)) later.push({reach, make});
      else extras.push(make(matrix));
    }
    const mount = mesh.massing?.windsock;
    const windsock = mount && this.scene.preRender && C.Matrix4?.multiplyByTranslation
      ? new RoofWindsock(C, this.scene, mount, fade) : null;
    const heldBase = {primitive, extras, later, windsock, key, mesh: source, far, fade, origin};
    this.byId.set(id, heldBase);
    if (windsock) this.showWindsock(heldBase, eye && origin ? distanceBetween(eye, origin) : 0);
    return primitive;
  }
  showWindsock(held, away) {
    held.windsock.show(this.visible && away <= Math.min(held.far, DETAIL_REACH_M)
      && this.scene.mode === this.C.SceneMode.SCENE3D, held.primitive.modelMatrix, this.lit, away);
  }
  // Which bases the camera is near enough to. A base is the size of a doorway
  // and there are at most a couple of dozen of them, so this is one distance
  // each, on the frame the lamps are already being walked on.
  //
  // A base that comes near enough is built in that frame: one of them, the nearest, and none where `admit` says the
  // frame already has its share of building to do. Built a kilometre before it is shown, it can wait its turn. Behind a
  // cover nobody waits for a frame: `spendMs` is how long such a frame may go on building.
  tick(admit = true, spendMs = 0) {
    const camera = this.scene?.camera?.positionWC;
    this.setLit(sunLit(this.C, this.scene));
    if (this.visible && admit) {
      const until = spendMs > 0 ? performance.now() + spendMs : 0;
      let built = false;
      while (this.buildNext(camera)) {built = true; if (!(performance.now() < until)) break;}
      if (built) this.scene.requestRender?.();
    }
    let shown = 0;
    for (const held of this.byId.values()) {
      const away = camera && held.origin ? distanceBetween(camera, held.origin) : 0;
      const show = this.visible && (!Number.isFinite(held.far) || away <= held.far);
      if (held.windsock) this.showWindsock(held, away);
      if (held.primitive.show !== show) held.primitive.show = show;
      for (const extra of held.extras) {
        const close = show && away <= extra.reach;
        if (extra.primitive.show !== close) extra.primitive.show = close;
      }
      if (show) shown++;
    }
    return shown;
  }
  // The nearest thing that is near enough to be built: a building's mass, or a finer tier of one that stands. `count`
  // answers how many there are instead.
  buildNext(camera, count = false) {
    let next = null, least = Infinity, due = 0;
    const offer = (reach, origin, build) => {
      const away = camera && origin ? distanceBetween(camera, origin) : 0;
      if (away > reach + 1000) return;
      due++;
      if (away < least) {next = build; least = away;}
    };
    for (const [id, item] of this.waiting) offer(item.far, item.origin, () => this.set(id, this.waiting.get(id)));
    for (const held of this.byId.values()) for (const part of held.later) {
      offer(Math.min(part.reach, held.far), held.origin, () => {
        held.later.splice(held.later.indexOf(part), 1);
        held.extras.push(part.make(held.primitive.modelMatrix));
      });
    }
    if (count) return due;
    next?.();
    return next !== null;
  }
  // What is near enough and not built yet: the first view waits for it (initial_view.js).
  get pending() {return this.visible ? this.buildNext(this.scene?.camera?.positionWC, true) : 0;}
  clear(id) {
    if (this.waiting.delete(id)) return true;
    const held = this.byId.get(id);
    if (!held) return false;
    this.scene.primitives.remove(held.primitive);
    held.windsock?.destroy();
    for (const extra of held.extras) this.scene.primitives.remove(extra.primitive);
    this.byId.delete(id);
    return true;
  }
  setVisible(visible) {
    this.visible = Boolean(visible);
    this.tick();
  }
  destroy() {this.waiting.clear(); for (const id of [...this.byId.keys()]) this.clear(id);}
}

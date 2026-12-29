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
import {NEAR, madeOf, place, stretch} from './vertiport_kit.js';
import {RoofWindsock} from './vertiport_windsock.js';
import {FORECOURT_COLOURS, Frontage, PLOT_OUT_M, forecourtSteps} from './vertiport_forecourt.js';
import {SolidMesh, packCorners} from './vertiport_solid.js';
import {GLASS_ALPHA, LIGHT_ALPHA, PANE_ALPHA, STONE_ALPHA, siteUniforms, structureFragment, sunLit, surfaceWeather} from './vertiport_materials.js';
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
  ...FORECOURT_COLOURS,
  paving: '#9b9b91', curb: '#c1c3b8', planter: '#85867d',
  soil: '#53543f', foliage: '#596c47', foliageTop: '#6e8055',
  door: '#263b41', steel: '#647176', frame: '#a0a8a7', glass: '#527078',
  lintel: '#767e7d', sill: '#a9a89b', serviceDoor: '#46555a',
  bark: '#6b5b48', letters: '#f1f4f4', shoe: '#6f7a7f', soffit: '#c9cbc6', downlight: '#ffe5bd', lamp: '#f3efd2', bench: '#816b51',
  bollard: '#7d7f74', bollardCap: '#b7a05e', threshold: '#c3c3b7',
};

const FRONTAGES = {
  civic: {
    width: 13, depth: 2.6, glazing: 0.12, opening: 0.88, bay: 9, supports: 4, landscape: true,
    colours: {wall: '#a49b88', canopy: '#393e3e', support: '#b5aa94', trim: '#836c52', paving: '#aaa498'},
  },
  pavilion: {
    width: 9.6, depth: 2.35, glazing: -0.24, opening: 0.88, bay: 7.5, supports: 2, landscape: true,
    colours: {wall: '#8b7f6f', canopy: '#4d4d43', support: '#80664d', trim: '#85694e', paving: '#9a9687', bench: '#816b51'},
  },
  operations: {
    width: 7, depth: 1.9, glazing: 0.35, opening: 0.72, bay: 8, supports: 2, service: true,
    colours: {wall: '#6c7572', canopy: '#3e4a4b', support: '#535e5f', trim: '#7f8989', paving: '#858985'},
  },
  terminal: {
    width: 15, depth: 2.68, glazing: -0.05, opening: 0.88, bay: 9, supports: 3, service: true, landscape: true,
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
  const built = [...groups.entries()].filter(([, mesh]) => mesh.indices.length).map(([name, mesh]) => ({name, color: palette[madeOf(name)],
    ...(name.endsWith(NEAR) ? {tier: 'near'} : name === 'guard' ? {tier: 'sheer', alpha: 0.26} : {}),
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

const entranceHead = (rise, soffit) => Math.min(soffit - 0.38, rise + 3.75);
const dockHeight = (rise, soffit) => Math.min(4.5, soffit - rise - 0.3);

function podiumGlazing(into, ring, {out}, style, rise, soffit, doors = []) {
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
      // The curtain wall itself: uprights with a nose, a weathered sill, a drip at the head, and thin bars between.
      const wide = (to - from) * length, near = group => into(group + NEAR);
      const kit = (name, t, z, shape = {}) => place(near, name, {at: at(t, z, 0.03), out: [nx, ny], ...shape});
      // A doorway stands in front of the wall: sills stop at it and uprights start over it.
      const shut = doors.filter(door => door.out[0] * nx + door.out[1] * ny > 0.99).map(door => {
        const t = ((door.centre[0] - a[0]) * (b[0] - a[0]) + (door.centre[1] - a[1]) * (b[1] - a[1])) / (length * length);
        return {low: t - door.half / length, high: t + door.half / length, head: door.head};
      });
      const foot = t => shut.reduce((z, door) => (t > door.low && t < door.high ? Math.max(z, door.head) : z), bottom);
      let runs = [[from, to]];
      for (const door of shut) if (door.head > bottom) runs = runs.flatMap(([p, q]) => (door.high <= p || door.low >= q ? [[p, q]]
        : [[p, door.low], [door.high, q]].filter(([s, e]) => (e - s) * length > 0.2)));
      for (const [p, q] of runs) kit('sill_out', (p + q) / 2, bottom, {scale: [(q - p) * length / 2 + 0.05, 1, 1]});
      kit('head_out', (from + to) / 2, top, {scale: [wide / 2 + 0.05, 1, 1]});
      for (const t of [from, to]) if (top - foot(t) > 1.6) kit('mullion_out', t, foot(t), {up: stretch(0.5, 1.5, top - foot(t) - 2)});
      const panes = Math.max(1, Math.round(wide / 1.9));
      for (let pane = 1; pane < panes; pane++) {
        const t = from + (to - from) * pane / panes, half = 0.03 / length, low = foot(t);
        if (low >= top) continue;
        const bar = (s, z, out) => {const [x, y] = at(t + s * half, z, out); return [x, y, z];}, frame = near('frame');
        const ax = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
        frame.quad(bar(-1, low, 0.17), bar(1, low, 0.17), bar(1, top, 0.17), bar(-1, top, 0.17), [nx, ny, 0]);
        frame.quad(bar(1, low, 0.17), bar(1, low, 0.06), bar(1, top, 0.06), bar(1, top, 0.17), [ax[0], ax[1], 0]);
        frame.quad(bar(-1, low, 0.06), bar(-1, low, 0.17), bar(-1, top, 0.17), bar(-1, top, 0.06), [-ax[0], -ax[1], 0]);
      }
    }
  }
}

// Kit parts along a frontage, placed as `frontageParts` places blocks: `at` along it, `offset` out from the wall.
function frontageKit(into, ring, entry) {
  // `row` is how wide a row of parts is that must stand in one line even where the wall behind it curves.
  return (name, {at = 0, offset = 0, width = 1, row = 0, z, turn = false, ...shape}) => {
    const [low, high] = row ? [-row / 2, row / 2] : [at - width / 2, at + width / 2];
    const setback = Math.min(facadeDepth(ring, entry, low), facadeDepth(ring, entry, high));
    if (!Number.isFinite(setback)) return;
    const away = setback + offset;
    place(group => into(group + NEAR), name, {out: turn ? entry.along : entry.out, ...shape,
      at: [entry.centre[0] + at * entry.along[0] + away * entry.out[0], entry.centre[1] + at * entry.along[1] + away * entry.out[1], z]});
  };
}

function publicEntrance(part, kit, style, rise, soffit, podium) {
  const {width, depth, supports, landscape, service} = style;
  const head = entranceHead(rise, soffit);
  const threshold = rise + 0.035;
  part('paving', {width: width + 3, inner: -0.2, outer: 2.65, lowZ: -1.4, highZ: threshold});
  part('threshold', {width: width * 0.68, inner: -0.12, outer: 1.35, lowZ: rise, highZ: threshold + 0.025});
  part('trim', {width: width * 0.7, inner: -0.38, outer: 0.24, lowZ: threshold, highZ: head});
  part('door', {width: width * 0.63, inner: -0.22, outer: 0.28, lowZ: threshold, highZ: head - 0.31});
  // The draught lobby: doorways side by side, their leaves in a header with its sensor.
  const doors = Math.max(1, Math.round(width * 0.64 / 3.6)), doorway = width * 0.66 / doors, clear = head - threshold - 0.03;
  for (let i = 0; i < doors; i++) kit('entrance_bay', {at: (i - (doors - 1) / 2) * doorway, row: width * 0.66, z: threshold + 0.02,
    scale: [doorway / 3.6, Math.min(1, clear / 3.3), 1], up: stretch(2.62, 3.05, Math.max(0, clear - 3.3))});
  // The canopy over it, whole bays wide, hung or carried.
  const reach = width + 1.3, bays = Math.max(2, Math.round(reach / 3)), bay = reach / bays;
  part('canopy', {width: reach, inner: -0.7, outer: 0.03, lowZ: head, highZ: head + 0.41});
  for (let i = 0; i < bays; i++) kit('canopy_bay', {at: (i - (bays - 1) / 2) * bay, row: reach, z: head, scale: [bay / 3, 1, depth / 2.6]});
  const isTerminal = style === FRONTAGES.terminal, isCivic = style === FRONTAGES.civic, tall = isTerminal || isCivic;
  const crown = isTerminal ? podium + 0.68 : podium - 0.12;
  const postDepth = isCivic ? 1.52 : Math.min(depth - 0.32, 2.14);
  if (tall) part('support', {width: width + 1.24, inner: -0.46, outer: postDepth + 0.19, lowZ: crown - 0.27, highZ: crown});
  const hung = !tall && podium - head > 2.1;
  if (hung) for (let i = 0; i < bays; i++) kit('canopy_tie', {at: (i - (bays - 1) / 2) * bay, row: reach, z: head, scale: [1, 1, depth / 2.6]});
  else for (let i = 0; i < supports; i++) {
    const t = supports > 1 ? i / (supports - 1) - 0.5 : 0;
    // Put the central pier of the main terminal off axis, clear of the doors.
    const at = Math.abs(t) < 0.02 ? width * 0.36 : width * (t * 0.94 + Math.sign(t) * 0.055);
    const high = (tall ? crown - 0.27 : head) - threshold, thick = tall ? 1 : 0.62;
    // From across town the column is only this post, which up close is inside it.
    const post = postDepth - (tall ? 0.12 : 0);
    part('support', {at, width: 0.12, inner: post - 0.06, outer: post + 0.06, lowZ: threshold, highZ: threshold + high * 0.62});
    kit('porch_column', {at, width: 0.12, offset: tall ? postDepth - 0.12 : postDepth, z: threshold,
      scale: [thick, Math.min(1, high / 3), thick], up: stretch(0.6, 1.6, Math.max(0, high - 3))});
  }
  if (width >= 9 && podium - head > 0.9) kit('letters', {offset: depth - 0.62, row: reach, z: head + 0.40});
  for (const side of [-1, 1]) {
    // The two kerbs frame the pickup edge and leave an open approach to the doors.
    const curbWidth = (width + 0.7) / 2;
    part('curb', {at: side * (curbWidth / 2 + 1.15), width: curbWidth, inner: 2.48, outer: 2.68,
      lowZ: rise - 0.06, highZ: threshold + 0.11});
    if (landscape) {
      kit('tree_out', {at: side * (width / 2 + 1.75), offset: 1.62, z: rise});
      for (const further of [3.6, 6.05]) kit('planter_out', {at: side * (width / 2 + further), width: 2.35, offset: 1.6, z: rise});
    }
    if (style.colours.bench) kit('bench_out', {at: side * (width / 2 + 8.4), width: 1.9, offset: 1.2, z: rise});
    if (service) for (const inward of [0.44, -1.1]) kit('bollard_out', {at: side * (width / 2 + inward), offset: 2.21, z: threshold});
  }
  if (service) kit('stop_sign', {at: width / 2 + (landscape ? 8.3 : 2.4), offset: 2.3, z: rise, turn: true});
  return hung ? 0 : supports;
}

function serviceEntrance(part, kit, rise, soffit) {
  const height = dockHeight(rise, soffit);
  const span = {width: 6.4, inner: -0.28, outer: 0.16};
  part('serviceDoor', {...span, lowZ: rise, highZ: rise + height});
  kit('dock_door', {width: 6.4, z: rise, scale: [1, height / 4.52, 1]});
  part('canopy', {width: 7.8, inner: -0.35, outer: 1.45, lowZ: rise + height, highZ: rise + height + 0.22});
  part('curb', {width: 7.8, inner: 1.8, outer: 2.14, lowZ: rise, highZ: rise + 0.075});
}

// The wall between the windows of the ground floor stands forward of them as piers, and the floor above on a shelf with
// lamps in its underside: the glass is behind both.
function groundDepth(into, ring, rise, soffit, podium, bay, doors) {
  const normals = edgeNormals(ring);
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]), [nx, ny] = normals[i];
    if (length < 2.6) continue;
    const bays = Math.max(1, Math.round(length / bay));
    for (let k = 0; k <= bays; k++) {
      const t = k / bays, inward = k === 0 ? 0.32 : k === bays ? -0.32 : 0;
      const at = [a[0] + (b[0] - a[0]) * t - ny * inward, a[1] + (b[1] - a[1]) * t + nx * inward];
      if (doors.some(door => door.out[0] * nx + door.out[1] * ny > 0.99
        && Math.hypot(at[0] - door.centre[0], at[1] - door.centre[1]) < door.half + 0.6)) continue;
      block(into('wall'), at, [nx, ny], {width: 0.62, depth: 0.42, offset: 0.21, lowZ: rise, highZ: soffit});
      block(into('steel' + NEAR), at, [nx, ny], {width: 0.68, depth: 0.46, offset: 0.21, lowZ: rise, highZ: rise + 0.22});
    }
    const lamps = Math.max(1, Math.round(length / 3)), light = into('downlight' + NEAR);
    for (let k = 0; k < lamps; k++) {
      const t = (k + 0.5) / lamps, x = a[0] + (b[0] - a[0]) * t + nx * 0.58, y = a[1] + (b[1] - a[1]) * t + ny * 0.58, h = 0.09;
      const c = (u, v) => [x - ny * u * h + nx * v * h, y + nx * u * h + ny * v * h, podium - 0.365];
      light.quad(c(-1, -1), c(1, -1), c(1, 1), c(-1, 1), [0, 0, -1]);
    }
  }
}

// What the shader and the forecourt have to know of the plot: how far the paving reaches from the wall.
const plotWidth = (ring, outline) => {
  const edge = pushRing(outline, PLOT_OUT_M);
  let least = Infinity;
  for (const [x, y] of ring) for (let i = 0; i < edge.length; i++) {
    const [ax, ay] = edge[i], [bx, by] = edge[(i + 1) % edge.length], l = Math.hypot(bx - ax, by - ay);
    if (l > 0) least = Math.min(least, Math.abs(((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / l));
  }
  return Math.floor(least * 100) / 100;
};

// A building is made in steps, so that a map somebody is turning gets a frame between them (BaseStructures).
export function finishSteps(steps) {
  for (;;) {const {done, value} = steps.next(); if (done) return value;}
}

function* siteBase(ring, plan, headingDeg, profile, plot) {
  const style = FRONTAGES[profile];
  const entrance = entranceOf(ring, headingDeg);
  const {groups, into} = layers();
  const {podium_m: podium, soffit_m: soffit} = plan;
  const rise = 0.18;
  const paving = pushRing(ring, 2.22);
  const cornice = pushRing(ring, 0.98);
  band(into('wall'), ring, rise, podium);
  if (!plot) {
    band(into('paving'), paving, -TERRACE_BURY_M, rise);
    deck(into('paving'), paving, ring, rise);
  }
  band(into('canopy'), cornice, podium - 0.35, podium);
  deck(into('canopy'), cornice, ring, podium);
  deck(into('lintel'), cornice, ring, podium - 0.35, false);
  const service = style.service ? entranceOf(ring, headingDeg + (profile === 'operations' ? 90 : 180)) : null;
  const doors = [{...entrance, half: style.width * 0.36, head: entranceHead(rise, soffit) + 0.36},
    ...(service ? [{...service, half: 3.9, head: rise + dockHeight(rise, soffit) + 0.22}] : [])];
  podiumGlazing(into, ring, entrance, style, rise, soffit, doors);
  groundDepth(into, ring, rise, podium - 0.35, podium, style.bay, doors);
  const columns = publicEntrance(frontageParts(into, ring, entrance), frontageKit(into, ring, entrance), style, rise, soffit, podium);
  if (service) serviceEntrance(frontageParts(into, ring, service), frontageKit(into, ring, service), rise, soffit);
  if (plot) yield;
  const ground = plot ? yield* forecourtSteps(into, new Frontage(ring, entrance, pushRing), {...plot, width: plotWidth(ring, plot.outline),
    landscape: Boolean(style.landscape), service, entranceWidth: style.width}) : null;
  return finishMesh(groups, {...SITE_COLOURS, ...style.colours}, {profile, podium_m: podium, columns, entrance, hall: [rise, podium - 0.35],
    ...(ground ? {forecourt: ground} : {})});
}

// Short buildings keep the wall and deck. Their only new volume is the
// sheltered entrance, so the facade still reaches the local ground.
export const lowBaseMesh = (...given) => finishSteps(lowBaseSteps(...given));
export function* lowBaseSteps(face, height, {headingDeg = 0, profile = 'pavilion', plot = null} = {}) {
  height = Number(height);
  const ring = ringOf(face);
  if (!Number.isFinite(height) || height < 3 || height >= PODIUM_FROM_M ||
      ring.length < 3 || !Object.hasOwn(FRONTAGES, profile)) return null;
  const entrance = entranceOf(ring, headingDeg);
  const style = {...FRONTAGES[profile], width: 6.4, depth: 1.75, supports: 2, service: true};
  const {groups, into} = layers();
  const columns = publicEntrance(frontageParts(into, ring, entrance), frontageKit(into, ring, entrance), style, 0.06, Math.min(height - 0.35, 3.8), 0);
  if (plot) yield;
  const ground = plot ? yield* forecourtSteps(into, new Frontage(ring, entrance, pushRing), {...plot, width: plotWidth(ring, plot.outline),
    landscape: true, entranceWidth: style.width}) : null;
  return groups.size ? finishMesh(groups, {...SITE_COLOURS, ...style.colours}, {profile, podium_m: 0, columns, entrance, hall: [0.06, 3.4],
    ...(ground ? {forecourt: ground} : {})}) : null;
}

// The whole base as colour groups. `face` is the wall face in local metres
// (the cladding ring the facade above is drawn on) and heights are metres
// above the ground the building stands on.
// `plot` is the ground the building may use: {outline: the deck's, drop: how far the ground falls below the doors,
// towers: where the lift towers stand, lean: without what is only seen from close by}. Without it the building keeps
// a plain strip of paving round its foot.
export const baseMesh = (...given) => finishSteps(baseSteps(...given));
export function* baseSteps(face, plan, {headingDeg = 0, profile, plot = null} = {}) {
  if (!plan) return null;
  const glass = ringOf(face);
  if (Object.hasOwn(FRONTAGES, profile)) return yield* siteBase(glass, plan, headingDeg, profile, plot);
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
// 'near' for what is modelled to be walked past (doors, window frames, planting, castings),
// 'detail' for parts a few centimetres across (posts, mullions, net arms),
// 'sheer' for the see-through ones (the net, the wind screens). Past these
// distances they are under a pixel, or a tint nobody can tell from the sky.
export const NEAR_REACH_M = 700, DETAIL_REACH_M = 2500, SHEER_REACH_M = 5000;
const TIERS = [
  {tier: 'near', reach: NEAR_REACH_M, translucent: false},
  {tier: 'detail', reach: DETAIL_REACH_M, translucent: false},
  {tier: 'sheer', reach: SHEER_REACH_M, translucent: true},
];

function surfaceAlpha(group) {
  const name = madeOf(group.name);
  if (name === 'slot' || name === 'cab' || name === 'carGlass' || name === 'liftGlass') return PANE_ALPHA;
  if (group.gloss || name === 'glass' || name === 'door') return GLASS_ALPHA;
  if (name === 'downlight' || name === 'cove' || name === 'lamp' || name === 'letters') return LIGHT_ALPHA;
  if (name === 'plinthWall') return STONE_ALPHA;
  return group.alpha ?? 1;
}
const bytesOf = (hex, alpha) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).concat(alpha === 1 ? 255 : (alpha * 256) | 0);
/** A building's mesh as it goes to the card: {mass, near, detail, sheer}, each one buffer (vertiport_solid.js). */
export function packTiers(mesh) {
  const tiers = {};
  for (const group of mesh.groups) (tiers[group.tier ?? 'mass'] ??= []).push({positions: group.positions, normals: group.normals, indices: group.indices,
    colour: bytesOf(group.color, surfaceAlpha(group))});
  return Object.fromEntries(Object.entries(tiers).map(([tier, parts]) => [tier, packCorners(parts)]));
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
//
// Where there is a worker (`ahead`, vertiport_mesh_ahead.js) the meshes come from it as buffers ready for the card, and a
// frame has only their upload; a building that is built anew stands as it was until the new one is there.
export class BaseStructures {
  constructor(C, scene, {paced = false, ahead = null} = {}) {
    this.direct = SolidMesh.able(C, scene); this.ahead = paced && this.direct ? ahead : null;
    this.C = C; this.scene = scene; this.byId = new Map(); this.visible = true;
    this.waiting = new Map(); this.paced = paced;
    // Whether the scene's light is a sun somebody chose (vertiport_materials.js).
    this.lit = sunLit(C, scene);
  }
  // How one tier of a building is shaded. A faint building is being edited,
  // not looked at: it keeps the plain colour it always had.
  appearance(tier, fade, site) {
    const C = this.C, sheer = tier === 'sheer';
    const source = fade < 1 ? null : sheer ? (this.lit ? structureFragment({lit: true, sheer: true}) : null)
      : structureFragment({lit: this.lit, site: Boolean(site)});
    const appearance = new C.PerInstanceColorAppearance({translucent: sheer || fade < 1, closed: !sheer,
      ...(source ? {fragmentShaderSource: source} : {})});
    if (source && this.lit && !sheer) appearance.uniforms = {u_vpClimate: surfaceWeather(C, this.scene), ...(site ? siteUniforms(C, site) : {})};
    return appearance;
  }
  // The programs of a building, for the loading screen to have them made before one comes up.
  sample() {
    const {C} = this, part = {positions: [-1, 0, 0, 1, 0, 0, 0, 0, 1], normals: [0, -1, 0, 0, -1, 0, 0, -1, 0], indices: [0, 1, 2], colour: [160, 160, 160, 255]};
    return new SolidMesh(C, this.scene, {packed: packCorners([part]), matrix: C.Matrix4.clone(C.Matrix4.IDENTITY, new C.Matrix4()), appearance: this.appearance('mass', 1, {}),
      id: 'vertiport-sample', pick: 'whole'});
  }
  // The look changed: the same geometry under the other light. Answers
  // whether anything had to change.
  setLit(lit) {
    const next = Boolean(lit);
    if (next === this.lit) return false;
    this.lit = next;
    for (const held of this.byId.values()) {
      held.primitive.appearance = this.appearance('mass', held.fade, held.site);
      for (const extra of held.extras) extra.primitive.appearance = this.appearance(extra.tier, held.fade, held.site);
    }
    return true;
  }
  // A preview supplies its mesh. A fixed site supplies a stable factory,
  // called only for a new placement within range. Its temporary arrays
  // can be collected as soon as the typed geometry has been constructed.
  // `matrix` is the layout frame standing on the ground,
  // `far` how far away the base is still drawn, `fade` 1 or the dimmed alpha.
  // Where somebody is watching a source that comes in `steps` is made over a few frames, and drawn in one after them.
  // `now`: what stands is replaced within this frame.
  set(id, {mesh: source, matrix, far = Infinity, fade = 1, key = null, made = null, now = false}) {
    const held = this.byId.get(id);
    if (held && key !== null && held.key === key && held.mesh === source) {
      // The same base in the same place: only the transform can have moved.
      held.primitive.modelMatrix = matrix;
      for (const extra of held.extras) extra.primitive.modelMatrix = C_clone(this.C, matrix);
      held.windsock?.place(matrix);
      held.far = far;
      held.origin = originOf(this.C, matrix);
      if (this.waiting.get(id)?.standing) this.drop(id);
      return held.primitive;
    }
    if (held && !made && !now && this.ahead?.able && source?.job && held.fade === 1 && fade === 1 && matrix) {
      // Something about it is different now, its forecourt mostly: it is made beside the frame and changes places when it is there.
      if (this.waiting.get(id)?.mesh === source) {Object.assign(this.waiting.get(id), {matrix, far, key}); return held.primitive;}
      this.drop(id);
      this.waiting.set(id, {mesh: source, matrix, far, fade, key, origin: originOf(this.C, matrix), standing: true});
      return held.primitive;
    }
    // What stood here comes back whole in the same frame: nothing blinks.
    const stood = new Set(held?.extras.map(extra => extra.tier)), begun = this.waiting.get(id);
    if (begun?.mesh === source) this.waiting.delete(id); else this.drop(id);
    this.clear(id);
    if (!matrix || (typeof source !== 'function' && !source?.groups?.length)) return null;
    // Cesium also combines geometry for show=false primitives. Leave bases
    // outside the overview on the CPU until the camera is 1 km short of far.
    const origin = originOf(this.C, matrix), eye = this.scene.camera?.positionWC;
    if (Number.isFinite(far) && eye && origin && distanceBetween(eye, origin) > far + 1000) {
      this.waiting.set(id, {mesh: source, matrix, far, fade, key, origin});
      return null;
    }
    if (this.paced && !held && !made && Number.isFinite(far) && source.steps) {
      this.waiting.set(id, {mesh: source, matrix, far, fade, key, origin, ...(begun?.mesh === source ? {run: begun.run, made: begun.made, wish: begun.wish} : {})});
      return null;
    }
    const mesh = made ?? (typeof source === 'function' ? source() : source);
    if (!mesh?.groups?.length && !mesh?.packed) return null;
    const C = this.C;
    // Straight to the card, but for a faint building: that one is drawn as it always was.
    const packed = mesh.packed ?? (this.direct && fade === 1 ? packTiers(mesh) : null);
    const solid = (tier, at) => this.scene.primitives.add(new SolidMesh(C, this.scene, {packed: packed[tier], matrix: at, appearance: this.appearance(tier, fade, mesh.site),
      id: tier === 'mass' ? BASE_ID(id) : `${BASE_ID(id)}:${tier}`, pick: tier === 'sheer' ? null : 'whole', show: this.visible}));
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
    const primitive = packed ? solid('mass', matrix) : this.scene.primitives.add(new C.Primitive({
      geometryInstances: mesh.groups.filter(group => !group.tier).map(group => instance(group, BASE_ID(id))), modelMatrix: matrix,
      appearance: this.appearance('mass', fade, mesh.site),
      compressVertices: false, asynchronous: false, allowPicking: true, show: this.visible}));
    const extras = [], later = [];
    for (const {tier, reach, translucent} of TIERS) {
      const groups = packed ? null : mesh.groups.filter(group => group.tier === tier);
      if (packed ? !packed[tier] : !groups.length) continue;
      const make = at => {const part = packed ? solid(tier, C_clone(C, at)) : this.scene.primitives.add(new C.Primitive({
        geometryInstances: groups.map(group => instance(group, `${BASE_ID(id)}:${tier}`)), modelMatrix: C_clone(C, at),
        // A see-through sheet is one face seen from either side; everything
        // else here is a closed solid or a plate drawn on both of its sides.
        appearance: this.appearance(tier, fade, mesh.site),
        // Uncompressed: a corner's normal is shorter where less sky reaches it (vertiport_kit.js).
        compressVertices: false, asynchronous: false, allowPicking: !translucent, show: this.visible}));
        return {reach, tier, primitive: translucent ? displayOnly(part) : part};};
      if (this.paced && Number.isFinite(far) && !stood.has(tier)) later.push({reach, make});
      else extras.push(make(matrix));
    }
    const mount = mesh.massing?.windsock;
    const windsock = mount && this.scene.preRender && C.Matrix4?.multiplyByTranslation
      ? new RoofWindsock(C, this.scene, mount, fade) : null;
    const heldBase = {primitive, extras, later, windsock, key, site: mesh.site, mesh: source, far, fade, origin};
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
    for (const [id, item] of this.waiting) {
      // Being made beside the frame: due, and nothing for this frame to do.
      const beside = this.ahead?.able && item.mesh.job && !item.made && !item.run;
      if (beside && (item.wish || this.ahead.busy >= 2)) {if (count) offer(item.far, item.origin, null); continue;}
      offer(item.far, item.origin, () => {
        if (beside) {
          item.wish = this.ahead.ask(item.mesh.job, made => {
            item.wish = null;
            // Not made there: here, in steps, from the next frame on.
            if (made === undefined) return;
            if (made) item.made = made; else if (this.waiting.get(id) === item) this.waiting.delete(id);
            this.scene.requestRender?.();
          });
          return;
        }
        if (!this.paced || !item.mesh.steps || item.made) {this.set(id, item); return;}
        const step = (item.run ??= item.mesh.steps()).next();
        if (!step.done) return;
        if (step.value) item.made = step.value; else this.waiting.delete(id);
      });
    }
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
  drop(id) {this.waiting.get(id)?.wish?.drop(); return this.waiting.delete(id);}
  clear(id) {
    if (this.drop(id) && !this.byId.has(id)) return true;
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
  destroy() {for (const id of [...this.waiting.keys()]) this.drop(id); for (const id of [...this.byId.keys()]) this.clear(id);}
}

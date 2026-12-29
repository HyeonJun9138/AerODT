// What stands on a deck and round its edge, drawn as one thing.
//
// The glazed edge barrier, the arms and edge tube of the safety net, the bodies of the inset lights, the foam monitors
// and fire cabinets, the frames of the stand signs, and the chargers and lounges as they look from across the deck:
// some twenty kinds of piece, each modelled once in Blender (tools/visual_assets/blender/facility_deck.py) and repeated
// here in the deck's own metres. A deck used to spend 112 draw commands on its chargers and lounges alone; all of this
// is two, one solid and one of glass, whatever the number of stands. Close by, the full models take over one at a time
// (vertiport_facility_detail.js) and the far piece in here steps aside for each.
//
// Display only. Positions, sizes and headings are the layout's; the few pieces it does not place (monitors, cabinets)
// stand on floor that is clear of every operational circle, lane, door and walkway, or not at all.
import {deckPart} from './vertiport_deck_parts.js';
import {elevationOf, lampsOf} from './deck_lights.js';
import {NET_OUT_M} from './vertiport_massing.js';
import {structureFragment, sunLit, surfaceWeather} from './vertiport_materials.js';
import {awaitSigns, keepSigns, signsOf} from './vertiport_signs.js';
import {SolidMesh, packCorners} from './vertiport_solid.js';

// The barrier as it was modelled.
const BARRIER_M = 1.1;
// The deck's drawn surface above the height the layout says, and the lights' bodies, which show through the close-up
// paint (28 mm) and stay under their own sprites (35 mm).
const SURFACE_M = .02, LAMP_M = .0255;
const PANE = [159, 216, 230, 74];
export const DECK_KIT_REACH_M = 3000;

// A growing mesh in the deck's frame: east, north, up from the deck. Typed from the start: a deck is some 80,000
// corners, put together in the frame it comes up in.
class Mesh {
  constructor(corners = 1024) {
    this.corners = 0; this.faces = 0;
    this.p = new Float64Array(corners * 3); this.n = new Float32Array(corners * 3); this.c = new Uint8Array(corners * 4); this.i = new Uint32Array(corners * 2);
  }
  room(corners, faces) {
    const grown = (array, need) => {
      if (need <= array.length) return array;
      const more = new array.constructor(Math.max(need, array.length * 2)); more.set(array); return more;
    };
    const total = this.corners + corners;
    this.p = grown(this.p, total * 3); this.n = grown(this.n, total * 3); this.c = grown(this.c, total * 4); this.i = grown(this.i, this.faces + faces);
  }
  get positions() {return this.p.subarray(0, this.corners * 3);}
  get normals() {return this.n.subarray(0, this.corners * 3);}
  get colours() {return this.c.subarray(0, this.corners * 4);}
  get indices() {return this.i.subarray(0, this.faces);}
  // `x`: where the piece's own x axis points on the deck, as a unit vector; `scale` along its x, up and back.
  put(name, [east, north, up], [xe, xn], [sx, sy, sz] = [1, 1, 1]) {
    const {positions: p, normals: n, colours, indices} = deckPart(name);
    this.room(p.length / 3, indices.length);
    const base = this.corners, at = base * 3, {p: P, n: N, i: I} = this;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] * sx, z = p[i + 2] * sz, k = at + i;
      P[k] = east + x * xe + z * xn; P[k + 1] = north + x * xn - z * xe; P[k + 2] = up + p[i + 1] * sy;
      const nx = n[i] / sx, ny = n[i + 1] / sy, nz = n[i + 2] / sz, long = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      N[k] = (nx * xe + nz * xn) / long; N[k + 1] = (nx * xn - nz * xe) / long; N[k + 2] = ny / long;
    }
    this.c.set(colours, base * 4);
    for (let i = 0; i < indices.length; i++) I[this.faces + i] = base + indices[i];
    this.corners += p.length / 3; this.faces += indices.length;
  }
  quad(points, colour) {
    this.room(4, 6);
    const base = this.corners, [a, b, , d] = points;
    const u = b.map((v, i) => v - a[i]), v = d.map((w, i) => w - a[i]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], long = Math.hypot(...n) || 1;
    points.forEach((point, k) => {
      this.p.set(point, (base + k) * 3); this.n.set(n.map(w => w / long), (base + k) * 3); this.c.set(colour, (base + k) * 4);
    });
    this.i.set([base, base + 1, base + 2, base, base + 2, base + 3], this.faces);
    this.corners += 4; this.faces += 6;
  }
  get empty() {return !this.faces;}
}

const unit = (a, b) => {const x = b[0] - a[0], y = b[1] - a[1], n = Math.hypot(x, y) || 1; return [x / n, y / n];};
const between = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
// The x axis of a piece that faces a compass heading.
const facing = degrees => {const h = degrees * Math.PI / 180; return [Math.cos(h), -Math.sin(h)];};

function edgeBarrier(solid, sheer, barrier, pitch) {
  const {height, runs} = barrier, tall = height / BARRIER_M, stood = [];
  const post = (point, along) => {
    if (stood.some(p => Math.hypot(p[0] - point[0], p[1] - point[1]) < .3)) return;
    stood.push(point);
    solid.put('barrier_post', [...point, SURFACE_M], along, [1, tall, 1]);
  };
  for (const run of runs) for (let k = 1; k < run.length; k++) {
    const a = run[k - 1], b = run[k], along = unit(a, b), length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!(length > .05)) continue;
    const bays = Math.max(1, Math.round(length / pitch));
    for (let bay = 0; bay < bays; bay++) {
      const p = between(a, b, bay / bays), q = between(a, b, (bay + 1) / bays), wide = length / bays;
      post(p, along);
      solid.put('barrier_run', [...p, SURFACE_M], along, [wide, tall, 1]);
      const gap = Math.min(.045 / wide, .4), s = between(p, q, gap), t = between(p, q, 1 - gap);
      const low = SURFACE_M + .10 * tall, high = SURFACE_M + height - .075 * tall;
      sheer.quad([[...s, low], [...t, low], [...t, high], [...s, high]], PANE);
    }
    post(b, along);
  }
}

// The net itself is the building's (its see-through tier); these are what holds it. `bays`: vertiport_massing.js netBays.
function netFrame(solid, bays) {
  const off = s => [s.point[0] + s.normal[0] * NET_OUT_M * s.mitre, s.point[1] + s.normal[1] * NET_OUT_M * s.mitre], armed = new Set();
  for (const [here, next] of bays) {
    for (const s of [here, next]) if (!armed.has(s)) {
      armed.add(s);
      solid.put('net_arm', [...s.point, 0], s.normal, [s.mitre, 1, 1]);
    }
    const a = off(here), b = off(next);
    solid.put('net_edge', [...a, 0], unit(a, b), [Math.hypot(b[0] - a[0], b[1] - a[1]), 1, 1]);
  }
}

const toSegment = (p, a, b) => {
  const x = b[0] - a[0], y = b[1] - a[1], n = x * x + y * y, t = n ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / n)) : 0;
  return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y);
};
const within = (p, ring) => {
  let yes = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) yes = !yes;
  }
  return yes;
};
const toRing = (p, ring) => within(p, ring) ? 0 : Math.min(...ring.map((v, i) => toSegment(p, v, ring[(i + 1) % ring.length])));

// How far a point of the deck is from everything it must stay clear of, less the clearance each asks for: a FATO's
// safety area three metres, a stand and a lane one and a half, a lounge, a cabinet, a sign or a walkway a little more
// than a person's width, and two and a half in front of a lounge's door.
export function freeOf(layout, signs = []) {
  const side = Number(layout.dimensions?.charger_size_m) || 3;
  return p => Math.min(
    ...(layout.fatos ?? []).map(f => Math.hypot(p[0] - f.center_m[0], p[1] - f.center_m[1]) - (f.safety_radius_m ?? f.radius_m) - 3),
    ...(layout.gates ?? []).map(g => Math.hypot(p[0] - g.center_m[0], p[1] - g.center_m[1]) - g.radius_m - 1.5),
    ...(layout.edges ?? []).flatMap(e => e.points_m.slice(1).map((v, i) => toSegment(p, e.points_m[i], v) - e.width_m / 2 - 1.5)),
    ...(layout.terminal?.deck_walkways_m ?? []).flatMap(path => path.slice(1).map((v, i) => toSegment(p, path[i], v) - 1.5)),
    ...(layout.chargers ?? []).map(c => Math.hypot(p[0] - c.center_m[0], p[1] - c.center_m[1]) - side * .71 - 1.2),
    ...(layout.boarding_points ?? []).flatMap(b => b.lounge?.corners_m ? [toRing(p, b.lounge.corners_m) - 1.2,
      Math.hypot(p[0] - b.lounge.outside_m[0], p[1] - b.lounge.outside_m[1]) - 2.5]
      : [Math.hypot(p[0] - b.center_m[0], p[1] - b.center_m[1]) - Math.hypot(...b.size_m) / 2 - 1.2]),
    ...signs.map(s => Math.hypot(p[0] - s.center[0], p[1] - s.center[1]) - s.radius - 1.2), Infinity);
}

// Two foam monitors that between them reach the touchdown areas, a cabinet beside each and up to two more far from
// both. All stand just inside the barrier and look at the deck.
export function fireEquipment(layout, signs = signsOf(layout)) {
  const runs = (layout.barrier?.runs_m ?? []).filter(run => run?.length >= 2);
  const corners = layout.platform?.outline_m?.length >= 3 ? layout.platform.outline_m : layout.platform?.corners_m ?? [];
  if (!runs.length || corners.length < 3 || !(layout.fatos?.length)) return [];
  const middle = [0, 1].map(k => corners.reduce((sum, p) => sum + p[k], 0) / corners.length);
  const free = freeOf(layout, signs), spots = [];
  for (const run of runs) for (let k = 1; k < run.length; k++) {
    const a = run[k - 1], b = run[k], along = unit(a, b), length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let inward = [-along[1], along[0]];
    if ((middle[0] - a[0]) * inward[0] + (middle[1] - a[1]) * inward[1] < 0) inward = inward.map(v => -v);
    const steps = Math.max(1, Math.floor(length / 2.4));
    for (let step = 0; step < steps; step++) {
      const edge = between(a, b, (step + .5) / steps), at = [edge[0] + inward[0] * .85, edge[1] + inward[1] * .85];
      if (free(at) > 0) spots.push({at, inward});
    }
  }
  if (!spots.length) return [];
  const apart = (p, q) => Math.hypot(p.at[0] - q.at[0], p.at[1] - q.at[1]);
  const reach = spot => Math.max(...layout.fatos.map(f => Math.hypot(spot.at[0] - f.center_m[0], spot.at[1] - f.center_m[1])));
  const best = (list, score) => list.reduce((top, item) => {const s = score(item); return !top || s > top.s + 1e-6 ? {item, s} : top;}, null)?.item;
  const placed = [], first = best(spots, spot => -reach(spot));
  placed.push({...first, kind: 'foam_monitor'});
  const second = best(spots, spot => Math.min(apart(spot, first), 60) - .25 * reach(spot));
  if (second && apart(second, first) > 12) placed.push({...second, kind: 'foam_monitor'});
  const clear = spot => placed.every(other => apart(spot, other) > 2);
  for (const monitor of placed.slice()) {
    const beside = best(spots.filter(clear), spot => -apart(spot, monitor));
    if (beside && apart(beside, monitor) < 9) placed.push({...beside, kind: 'fire_cabinet'});
  }
  for (let extra = 0; extra < 2; extra++) {
    const far = best(spots.filter(clear), spot => Math.min(...placed.map(other => apart(spot, other))));
    if (far && Math.min(...placed.map(other => apart(far, other))) > 15) placed.push({...far, kind: 'fire_cabinet'});
  }
  return placed;
}

// Everything a deck's kit draws. `boxes` and `furniture` are the layer's own (vertiport_layer.js chargerBoxes,
// deckFurniture), `net` the bays of the safety net. Heights are above the deck.
export function deckKit(layout, {boxes = null, furniture = null, net = [], ids = kind => id => `${kind}:${id}`} = {}) {
  const solid = new Mesh(100000), sheer = new Mesh(), standIns = [], signs = signsOf(layout);
  if (furniture?.barrier) edgeBarrier(solid, sheer, furniture.barrier, Number(layout.barrier?.post_pitch_m) || 3);
  netFrame(solid, net);
  for (const {point, kind} of lampsOf(layout))
    solid.put(kind === 'beacon' ? 'beacon' : 'lamp', [point[0], point[1], kind === 'beacon' ? SURFACE_M + elevationOf(kind) - .27 : LAMP_M], [1, 0]);
  const fire = fireEquipment(layout, signs);
  for (const {kind, at, inward} of fire) solid.put(kind, [...at, SURFACE_M], [inward[1], -inward[0]]);
  for (const sign of signs) solid.put('sign_frame', [...sign.center, .028], sign.normal);
  const standIn = (id, name, centre, heading, scale = [1, 1, 1]) => {
    const mesh = new Mesh();
    mesh.put(name, [...centre, SURFACE_M], facing(heading), scale);
    standIns.push({id, mesh});
  };
  (boxes?.centres ?? []).forEach((centre, index) => {
    const size = boxes.height / 2.64;
    standIn(ids('charger')(layout.chargers[index].id), 'charger_far', centre, boxes.headings[index], [size, size, size]);
  });
  for (const point of furniture?.boarding ?? []) if (point.kind === 'lounge') {
    // The room is modelled from its corner: x along the front from the core's end, z from the front to the back.
    const heading = point.bearing - 90, [xe, xn] = facing(heading), [length, depth] = point.size, a = -length / 2, d = -depth / 2;
    standIn(ids('boarding')(point.id), point.party ? 'lounge_party_far' : 'lounge_far',
      [point.centre[0] + a * xe + d * xn, point.centre[1] + a * xn - d * xe], heading, [length / 9.6, point.height / 3.6, depth / 5.2]);
  }
  return {solid, sheer, standIns, fire, signs};
}

/** A kit as it goes to the card: one buffer of everything solid, the stand-ins as parts of it, and one of glass. */
export function packKit(kit) {
  const part = (mesh, id = null) => ({id, positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, colours: mesh.colours});
  const solid = [...(kit.solid.empty ? [] : [part(kit.solid)]), ...kit.standIns.map(({id, mesh}) => part(mesh, id))];
  return {solid: solid.length ? packCorners(solid) : null, sheer: kit.sheer.empty ? null : packCorners([part(kit.sheer)]), names: kit.standIns.map(({id}) => id)};
}

const clone = (C, matrix) => C.Matrix4.clone(matrix, new C.Matrix4());

// The kits of the decks that are up: two primitives each. `ahead` puts them together beside the frame where it can.
export class DeckKits {
  constructor(C, scene, {ahead = null} = {}) {
    this.C = C; this.scene = scene; this.byId = new Map(); this.visible = true; this.lit = sunLit(C, scene);
    this.direct = SolidMesh.able(C, scene); this.ahead = this.direct ? ahead : null;
  }
  static able(C, scene) {
    return Boolean(scene?.primitives && C.Primitive && C.Geometry && C.GeometryAttribute && C.GeometryInstance && C.PerInstanceColorAppearance &&
      C.ShowGeometryInstanceAttribute && C.Transforms?.eastNorthUpToFixedFrame && C.ComponentDatatype?.UNSIGNED_BYTE);
  }
  appearance(sheer, fade) {
    const {C} = this, source = fade < 1 || sheer && !this.lit ? null : structureFragment({lit: this.lit, sheer});
    const appearance = new C.PerInstanceColorAppearance({translucent: sheer || fade < 1, closed: !sheer,
      ...(source ? {fragmentShaderSource: source} : {})});
    if (source && this.lit && !sheer) appearance.uniforms = {u_vpClimate: surfaceWeather(C, this.scene)};
    return appearance;
  }
  geometry(mesh, fade) {
    const {C} = this, attribute = (values, size, type, normalize = false) => new C.GeometryAttribute({componentDatatype: type, componentsPerAttribute: size, normalize, values});
    const colours = new Uint8Array(mesh.colours);
    if (fade < 1) for (let i = 3; i < colours.length; i += 4) colours[i] *= fade;
    const positions = new Float64Array(mesh.positions);
    return new C.Geometry({
      attributes: {position: attribute(positions, 3, C.ComponentDatatype.DOUBLE), normal: attribute(new Float32Array(mesh.normals), 3, C.ComponentDatatype.FLOAT),
        color: attribute(colours, 4, C.ComponentDatatype.UNSIGNED_BYTE, true)},
      indices: positions.length / 3 > 65535 ? new Uint32Array(mesh.indices) : new Uint16Array(mesh.indices),
      primitiveType: C.PrimitiveType.TRIANGLES, boundingSphere: C.BoundingSphere.fromVertices(positions)});
  }
  // One light body as a kit is drawn, for the loading screen to have the engine make both programs before a deck needs them.
  sample(sheer) {
    const mesh = new Mesh();
    if (sheer) mesh.quad([[-1, 0, 0], [1, 0, 0], [1, 0, 1], [-1, 0, 1]], PANE); else mesh.put('lamp', [0, 0, 0], [1, 0]);
    if (this.direct) return new SolidMesh(this.C, this.scene, {packed: packCorners([{positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, colours: mesh.colours}]),
      matrix: this.C.Matrix4.clone(this.C.Matrix4.IDENTITY, new this.C.Matrix4()), appearance: this.appearance(sheer, 1), id: 'vertiport-sample', pick: sheer ? null : 'parts', shadows: !sheer});
    return {name: sheer ? 'deck-glass' : 'deck-kit', allowPicking: !sheer, geometry: () => this.geometry(mesh, 1), appearance: () => this.appearance(sheer, 1),
      attributes: () => ({show: new this.C.ShowGeometryInstanceAttribute(true)})};
  }
  has(id) {return this.byId.has(id);}
  // `make` answers the kit and is asked only where something has to be built: the same layout on ground measured anew is
  // moved. `matrix` stands on the deck; `now`: built within this frame, where one is replaced and nothing may blink; otherwise
  // `job` is the same kit for the worker.
  set(id, make, {layout, matrix, far = DECK_KIT_REACH_M, fade = 1, now = true, job = null}) {
    const {C, scene} = this, before = this.byId.get(id);
    if (before && before.layout === layout && before.fade === fade) {
      before.far = far;
      before.origin = C.Matrix4.getTranslation(matrix, new C.Cartesian3()); before.matrix = matrix;
      for (const part of [before.solid, before.sheer]) if (part) part.modelMatrix = clone(C, matrix);
      return;
    }
    this.clear(id);
    if (!now && job && fade === 1 && this.ahead?.able) {
      const held = {layout, fade, far, matrix, origin: C.Matrix4.getTranslation(matrix, new C.Cartesian3()), wanted: new Map(), applied: new Map(), solid: null, sheer: null};
      this.byId.set(id, held);
      held.wish = this.ahead.ask(job, made => {
        held.wish = null;
        if (this.byId.get(id) !== held) return;
        if (made?.signs) keepSigns(layout, made.signs);
        this.stand(id, held, made ?? packKit(make()));
      }, {sooner: true});
      awaitSigns(layout, () => Boolean(held.wish) && this.byId.get(id) === held);
      return;
    }
    const kit = make();
    if (this.direct && fade === 1) {
      const held = {layout, fade, far, matrix, origin: C.Matrix4.getTranslation(matrix, new C.Cartesian3()), wanted: new Map(), applied: new Map(), solid: null, sheer: null};
      this.byId.set(id, held);
      this.stand(id, held, packKit(kit));
      return;
    }
    const drawn = (parts, sheer) => scene.primitives.add(new C.Primitive({
      geometryInstances: parts.map(part => new C.GeometryInstance({id: part.id, geometry: this.geometry(part.mesh, fade),
        attributes: {show: new C.ShowGeometryInstanceAttribute(part.show ?? true)}})),
      modelMatrix: clone(C, matrix), appearance: this.appearance(sheer, fade), asynchronous: !now, allowPicking: !sheer,
      shadows: sheer || fade < 1 ? C.ShadowMode?.DISABLED : C.ShadowMode?.CAST_ONLY, show: this.visible}));
    const held = {layout, fade, far, origin: C.Matrix4.getTranslation(matrix, new C.Cartesian3()), wanted: new Map(), applied: new Map(), solid: null, sheer: null};
    for (const {id: name} of kit.standIns) {held.wanted.set(name, true); held.applied.set(name, true);}
    const solid = [...(kit.solid.empty ? [] : [{id: `vertiport:${id}:deck-kit`, mesh: kit.solid}]), ...kit.standIns];
    if (solid.length) held.solid = drawn(solid, false);
    if (!kit.sheer.empty) held.sheer = drawn([{id: `vertiport:${id}:deck-glass`, mesh: kit.sheer}], true);
    this.byId.set(id, held);
  }
  // A packed kit on its deck. The far piece of a charger or lounge whose full model came first stays away.
  stand(id, held, {solid, sheer, names}) {
    const {C, scene} = this, drawn = (packed, glass) => scene.primitives.add(new SolidMesh(C, scene, {packed, matrix: clone(C, held.matrix), appearance: this.appearance(glass, 1),
      id: `vertiport:${id}:${glass ? 'deck-glass' : 'deck-kit'}`, pick: glass ? null : 'parts', shadows: !glass, show: this.visible}));
    for (const name of names) {if (!held.wanted.has(name)) held.wanted.set(name, true); held.applied.set(name, true);}
    if (solid) held.solid = drawn(solid, false);
    if (sheer) held.sheer = drawn(sheer, true);
    scene.requestRender?.();
  }
  // Kits that are still being put together (initial_view.js waits for them).
  get pending() {let n = 0; for (const held of this.byId.values()) if (held.wish) n++; return n;}
  // What the facility models switch in place of an entity of their own.
  standIn(id, name) {
    const kits = this;
    return {get show() {const held = kits.byId.get(id); return held?.wanted.get(name) ?? Boolean(held?.wish);}, set show(value) {kits.showStandIn(id, name, Boolean(value));}};
  }
  // The full model of one charger or lounge is up (or gone): its far piece steps aside (or comes back). Applied at once
  // where the engine has the kit on the card, otherwise as soon as it does.
  showStandIn(id, name, show) {
    const held = this.byId.get(id);
    if (!held || !held.wish && !held.wanted.has(name) || held.wanted.get(name) === show) return;
    held.wanted.set(name, show);
    this.apply(held);
  }
  apply(held) {
    if (!held.solid?.ready) return;
    for (const [name, show] of held.wanted) {
      if (!held.applied.has(name) || held.applied.get(name) === show) continue;
      if (held.solid.showPart) {if (held.solid.showPart(name, show)) {held.applied.set(name, show); this.scene.requestRender?.();} continue;}
      const attributes = held.solid.getGeometryInstanceAttributes(name);
      if (!attributes) continue;
      attributes.show = this.C.ShowGeometryInstanceAttribute.toValue(show, attributes.show);
      held.applied.set(name, show);
      this.scene.requestRender?.();
    }
  }
  tick() {
    const camera = this.scene?.camera?.positionWC, lit = sunLit(this.C, this.scene);
    for (const held of this.byId.values()) {
      if (lit !== this.lit) held.stale = true;
    }
    this.lit = lit;
    for (const held of this.byId.values()) {
      if (held.stale) {
        held.stale = false;
        if (held.solid) held.solid.appearance = this.appearance(false, held.fade);
        if (held.sheer) held.sheer.appearance = this.appearance(true, held.fade);
      }
      const show = this.visible && (!camera || this.C.Cartesian3.distance(camera, held.origin) <= held.far);
      if (held.solid && held.solid.show !== show) held.solid.show = show;
      if (held.sheer && held.sheer.show !== show) held.sheer.show = show;
      this.apply(held);
    }
  }
  setFar(far) {for (const held of this.byId.values()) held.far = far;}
  setVisible(visible) {this.visible = Boolean(visible); this.tick();}
  clear(id) {
    const held = this.byId.get(id);
    if (!held) return;
    held.wish?.drop();
    if (held.solid) this.scene.primitives.remove(held.solid);
    if (held.sheer) this.scene.primitives.remove(held.sheer);
    this.byId.delete(id);
  }
  destroy() {for (const id of [...this.byId.keys()]) this.clear(id);}
}

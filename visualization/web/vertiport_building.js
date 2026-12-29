// A vertiport's building and what stands on its deck, worked out from its layout.
//
// Arithmetic on the layout alone: no canvas, no scene and no engine, so that the layer that draws vertiports
// (vertiport_layer.js), the pictures made of them elsewhere and the worker that puts the meshes together ahead of their
// use (vertiport_mesh_worker.js) all ask the same functions.
import {handheld} from './memory_class.js';
import {rotateLayout} from './vertiport_paint.js';
import {boundsOf, cornerRadius, rotationOf, offsetOutline, outlineTexture, roundedOutline, rotatePoints} from './vertiport_shell.js';
import {madeOf} from './vertiport_kit.js';
import {baseSteps, basePlan, finishSteps, lowBaseSteps, pushRing} from './vertiport_base.js';
import {PLOT_OUT_M} from './vertiport_forecourt.js';
import {buildingProfile} from './vertiport_architecture.js';
import {massingSteps, massingPlan, netBays, siteSeed, towerPlaces} from './vertiport_massing.js';
import {deckKit} from './vertiport_deck_kit.js';

// How far the cladding stands clear of the mass it covers, so the two never
// fight for the same pixels.
const FACADE_OFFSET_METRES = 0.08;
// The building outline a layout stands on: the platform rectangle with its
// corners taken off. It is worked out in the design frame, where the deck
// texture is painted, and then turned to the layout's heading, so the paint
// stays attached to the shape. Cached against the platform it was built from,
// because a preview moving with the cursor asks for it every frame.
const shells = new WeakMap();
// Fixed buildings keep the layout and a stable mesh factory. A preview
// dragged by the cursor can keep one mesh, while the map drops the scratch
// arrays once Cesium owns the geometry.
const bases = new WeakMap(), openBases = new WeakMap();
// The form of the building under a deck (vertiport_massing.js): its plan, and
// the shell of the body the walls and the ground floor are built on, which
// stands in from the deck edge. Null for a platform too low to be a building;
// that one keeps the plain wall under its own outline.
const massings = new WeakMap();
export function massingOf(layout) {
  const platform = layout?.platform;
  const shell = shellOf(layout);
  if (!shell) return null;
  const height = Math.max(0, Number(platform?.height_m) || 0);
  const heading = Number(layout?.frame?.heading_deg) || 0;
  const profile = buildingProfile(layout, shell), seed = siteSeed(layout);
  const cached = platform ? massings.get(platform) : null;
  if (cached && cached.heading === heading && cached.height === height && cached.profile === profile
      && cached.seed === seed && cached.layout === layout) return cached.massing;
  const plan = massingPlan(layout, shell, profile);
  const massing = plan ? {plan,
    shell: {...shell, points: plan.body, cladding: offsetOutline(plan.body, FACADE_OFFSET_METRES)}} : null;
  // The windows' frames stand on the very walls the painter paints.
  if (massing) plan.clad = massing.shell;
  if (platform) massings.set(platform, {heading, height, profile, seed, layout, massing});
  return massing;
}
// The ground floor and the structure above it as one mesh, so the building is
// placed, shown, faded and taken away as one thing.
const GROUND_GLASS = new Set(['glass', 'door']);
function joinMeshes(ground, upper, profile, site) {
  if (!upper) return ground && {...ground, site};
  // The ground floor's glazing mirrors the sky like the glazing above it.
  const groups = [...(ground?.groups ?? []).map(group => (GROUND_GLASS.has(madeOf(group.name)) ? {...group, gloss: true} : group)),
    ...upper.groups];
  return {profile, podium_m: 0, columns: 0, entrance: null, ...ground, site,
    massing: {form: upper.form, relief: upper.relief, towers: upper.towers, columns: upper.columns,
      masts: upper.masts, screens: upper.screens, cone: upper.cone, windsock: upper.windsock},
    groups, triangles: groups.reduce((sum, group) => sum + group.triangles, 0)};
}
// The building in its own measures, for the shader that shades it: where its hall and the storey under the deck have
// floor and ceiling, the outline of the deck and of the body under it as rounded rectangles of the design's own frame.
export function siteMeasures(layout, massing, hall) {
  const shell = shellOf(layout), heading = Number(layout?.frame?.heading_deg) || 0, height = Math.max(0, Number(layout?.platform?.height_m) || 0);
  const {cos, sin} = rotationOf(heading), design = shell.points.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
  const {min, max} = boundsOf(design), half = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2], plan = massing?.plan;
  const radius = shell.curved ? Math.min(...half) : cornerRadius(2 * half[0], 2 * half[1], layout.platform?.corner_radius_m ?? null) * .85;
  const over = plan ? plan.over_m : 0, under = plan ? height - plan.slab_m : 0;
  return {hall: [...(hall ?? [0, 0]), ...(plan ? [plan.lobby_floor_m, under] : [0, 0])], roof: [...half, radius, over ? under : 0],
    body: [half[0] - over - .35, half[1] - over - .35, Math.max(0, radius - over), over ? 1 : 0], turn: [cos, sin, (min[0] + max[0]) / 2, (min[1] + max[1]) / 2]};
}
// `open` while somebody is on the terminal floor: the same building without what stands where that room is. `ground` is
// what the forecourt is built for: {drop: how far the ground falls below the doors within the plot, rim: how far at places
// along the edge of it, taken: outlines of neighbours that stand on it, lean: without what is only seen from close by}.
export function baseSource(layout, open = false, ground = {}) {
  const {drop = 0, rim = null, taken = null, lean = handheld()} = ground, laid = JSON.stringify([drop, rim, taken, lean]);
  const platform = layout?.platform;
  const height = Math.max(0, Number(platform?.height_m) || 0);
  const heading = Number(layout?.frame?.heading_deg) || 0;
  const shell = shellOf(layout);
  if (!shell) return null;
  const profile = buildingProfile(layout, shell);
  const massing = massingOf(layout);
  const kept = open ? openBases : bases, cached = platform ? kept.get(platform) : null;
  if (cached && cached.heading === heading && cached.height === height && cached.profile === profile
      && cached.massing === massing && cached.laid === laid) return cached;
  const face = massing?.shell.cladding ?? shell.cladding;
  const plan = basePlan(height, face);
  const steps = function* () {
    const appearance = {headingDeg: heading, profile, plot: {outline: shell.points, drop, rim, taken, lean,
      towers: massing ? towerPlaces(layout, shell, massing.plan) : []}};
    const ground = plan ? yield* baseSteps(face, plan, appearance) : yield* lowBaseSteps(face, height, appearance);
    yield;
    return joinMeshes(ground, massing ? yield* massingSteps(layout, shell, massing.plan, {open}) : null, profile, siteMeasures(layout, massing, ground?.hall));
  };
  // `job`: the same building put together in the worker (vertiport_mesh_worker.js).
  const build = Object.assign(() => finishSteps(steps()), {steps, job: {part: 'building', layout, open, ground: {drop, rim, taken, lean}}});
  const source = {heading, height, profile, massing, laid, build};
  if (platform) kept.set(platform, source);
  return source;
}

export function baseOf(layout, drop = 0, more = {}) {
  const source = baseSource(layout, false, {drop, ...more});
  if (!source) return null;
  if (!Object.hasOwn(source, 'preview')) source.preview = source.build();
  return source.preview;
}

export function shellOf(layout) {
  const platform = layout?.platform;
  const heading = Number(layout?.frame?.heading_deg) || 0;
  const cached = platform ? shells.get(platform) : null;
  if (cached && cached.heading === heading) return cached.shell;
  const designPlatform = rotateLayout(layout, 0).platform;
  const design = designPlatform?.corners_m ?? [];
  if (design.length < 3) return null;
  const outline = designPlatform?.outline_m?.length >= 3 ? designPlatform.outline_m
    : roundedOutline(design, cornerRadius(boundsOf(design).max[0] - boundsOf(design).min[0],
        boundsOf(design).max[1] - boundsOf(design).min[1], platform?.corner_radius_m));
  const bounds = boundsOf(designPlatform?.outline_m?.length >= 3 ? outline : design);
  const width = bounds.max[0] - bounds.min[0], depth = bounds.max[1] - bounds.min[1];
  const points = rotatePoints(outline, heading);
  let perimeter = 0;
  for (let index = 0; index < points.length; index++) {
    const from = points[index], to = points[(index + 1) % points.length];
    perimeter += Math.hypot(to[0] - from[0], to[1] - from[1]);
  }
  const shell = {points, cladding: offsetOutline(points, FACADE_OFFSET_METRES), curved: designPlatform?.outline_m?.length >= 3,
    texture: outlineTexture(outline, bounds), width_m: width, depth_m: depth, perimeter_m: perimeter};
  if (platform) shells.set(platform, {heading, shell});
  return shell;
}

// Places along the edge of the plot, in local metres: where the ground is asked for that the forecourt meets there.
export function rimPoints(layout, step = 6) {
  const shell = shellOf(layout);
  if (!shell) return [];
  const edge = pushRing(shell.points, PLOT_OUT_M), points = [];
  let left = 0;
  for (let i = 0; i < edge.length; i++) {
    const a = edge[i], b = edge[(i + 1) % edge.length], long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < long; left += step) points.push([a[0] + (b[0] - a[0]) * left / long, a[1] + (b[1] - a[1]) * left / long]);
    left -= long;
  }
  return points;
}

// The charging cabinets a layout carries, in local metres: a square building
// per stand, standing on the deck on the side the layout kept free of taxiways.
// Returns null when a layout has none, which is how a vertiport saved before
// them still draws.
export function chargerBoxes(layout, deckLift = 0) {
  const chargers = layout?.chargers ?? [];
  const dims = layout?.dimensions ?? {};
  const side = Number(dims.charger_size_m), height = Number(dims.charger_height_m);
  if (!chargers.length || !(side > 0) || !(height > 0)) return null;
  // A station is built for people: the footprint grows with the aircraft of a port, the cabinet in it does not. A
  // footprint smaller than the station holds a smaller one, whole.
  const drawn = Math.min(side, CHARGER_M[0]), tall = Math.min(height, drawn * CHARGER_M[1] / CHARGER_M[0]);
  const heading = Number(layout.frame?.heading_deg) || 0;
  const gates = new Map((layout.gates ?? []).map(gate => [gate.id, gate.center_m]));
  return {side: drawn, height: tall, heading, centres: chargers.map(charger => charger.center_m), lift: deckLift + tall / 2,
    // Each with its front to its own stand: square to the deck where the stands are in rows, straight at it on a ring.
    headings: chargers.map(({center_m: c, gate}) => {
      const g = gates.get(gate);
      if (!g || Math.hypot(g[0] - c[0], g[1] - c[1]) < .01) return heading;
      const bearing = Math.atan2(g[0] - c[0], g[1] - c[1]) * 180 / Math.PI;
      return ((layout.pattern === 'radial' ? bearing : heading + Math.round((bearing - heading) / 90) * 90) % 360 + 360) % 360;
    })};
}
// The charging station as it was modelled (tools/visual_assets/blender/facility_charger.py): footprint and height, and
// how far in front of its middle the cable leaves it.
export const CHARGER_M = [2.376, 2.64], CHARGER_OUTLET_M = .47;

// Whether two rooms on a deck stand in each other, by more than a hand's breadth. On a narrow split deck the lounges
// of two opposite stands share 1.74 m of floor; both are then drawn up to one wall between them.
function roomsMeet(a, b) {
  let gap = -Infinity;
  for (const ring of [a, b]) for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length], n = [q[1] - p[1], p[0] - q[0]], long = Math.hypot(...n) || 1;
    const along = points => points.map(v => (v[0] * n[0] + v[1] * n[1]) / long), u = along(a), v = along(b);
    gap = Math.max(gap, Math.min(...v) - Math.max(...u), Math.min(...u) - Math.max(...v));
  }
  return gap < -.1;
}

// What the people side of a layout puts on the deck, in local metres: the runs
// of edge protection right round it, and the boarding shelter beside each
// stand's charging cabinet. The layout decided all of it; this only reports it
// in the shape the scene draws.
export function deckFurniture(layout) {
  const barrier = layout?.barrier;
  const runs = (barrier?.runs_m ?? []).filter(run => Array.isArray(run) && run.length >= 2);
  const height = Number(barrier?.height_m) || 0;
  const boarding = (layout?.boarding_points ?? []).filter(point => point?.center_m && point.size_m);
  if (!runs.length && !boarding.length) return null;
  const rooms = boarding.map(point => point.lounge?.corners_m).filter(ring => ring?.length >= 3);
  const party = point => rooms.some(ring => ring !== point.lounge.corners_m && point.lounge.corners_m?.length >= 3 && roomsMeet(ring, point.lounge.corners_m));
  return {
    heading: Number(layout?.frame?.heading_deg) || 0,
    barrier: height > 0 && runs.length ? {height, runs} : null,
    // A stand with a lounge is drawn as its lounge (the core is inside it), turned the way the layout says.
    boarding: boarding.map(point => (point.lounge?.center_m && point.lounge.size_m ? {id: point.id, gate: point.gate,
      centre: point.lounge.center_m, size: point.lounge.size_m, height: Number(point.lounge.height_m) || 3.6,
      kind: 'lounge', bearing: Number(point.lounge.bearing_deg) || 0, ...(party(point) ? {party: true} : {})} : {id: point.id, gate: point.gate,
      centre: point.center_m, size: point.size_m, height: Number(point.height_m) || 2.8, kind: 'core'})),
  };
}

// Everything of a layout's deck that is drawn as one light body, the far looks of its stations and lounges included.
export const deckKitOf = (layout, prefix) => {
  const plan = massingOf(layout)?.plan;
  return deckKit(layout, {boxes: chargerBoxes(layout, .02), furniture: deckFurniture(layout),
    net: plan ? netBays(layout, shellOf(layout), plan) : [], ids: kind => name => `${prefix}${kind}:${name}`});
};

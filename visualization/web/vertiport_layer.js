import {VertiportFacilityDetail} from './vertiport_facility_detail.js';
import {guidePost} from './stand_guidance.js';
// World-space annotations obey depth: aircraft and opaque geometry occlude them.
// Places generated vertiport layouts on the globe as a raised platform slab
// with a painted deck on top (markings, taxi lanes and the name, see
// vertiport_paint.js), plus a marker that stays visible from any distance.
// Geometry comes from the server's model-library layout in local metres; this
// layer only resolves the ground height, converts to world positions and
// draws. It holds no definitions of its own.
import {PAINT, cachedApron, paintChargerFace, paintShelterFace, rotateLayout} from './vertiport_paint.js';
import {ApronAhead} from './apron_ahead.js';
import {handheld, HANDHELD} from './memory_class.js';
import {DeckLights, elevationOf, lampsOf} from './deck_lights.js';
import {VertiportLights} from './vertiport_lights.js';
import {VertiportNames} from './vertiport_names.js';
import {shellMesh} from './vertiport_shell.js';
import {CHARGER_M, CHARGER_OUTLET_M, baseOf, baseSource, chargerBoxes, deckFurniture, deckKitOf, massingOf, rimPoints, shellOf, siteMeasures} from './vertiport_building.js';
import {BaseStructures, cladHeight, pushRing} from './vertiport_base.js';
import {elevationAtlas, paintElevations, wallMeasures} from './vertiport_architecture.js';
import {massingColour} from './vertiport_massing.js';
import {DECK_KIT_REACH_M, DeckKits} from './vertiport_deck_kit.js';
import {MeshAhead} from './vertiport_mesh_ahead.js';
import {LitImageMaterialProperty, litImageReady, sunLit} from './vertiport_materials.js';
import {VertiportPilotDetail} from './vertiport_pilot_detail.js';
import {TerminalShells} from './terminal_shell.js';
import {gateSigns, paintBoard, peopleOn} from './terminal_board.js';
import {TerminalPeople} from './terminal_people.js';
import {TerminalInterior, concourse, interiorBlocks} from './terminal_interior.js';
import {terminalKit} from './terminal_kit.js';

export {rotateLayout, baseOf, chargerBoxes, deckFurniture, massingOf, shellOf, siteMeasures};

const PLATFORM_EDGE = '#3b464f';
const MARKER_COLOR = '#7fe9f5';
const NAME_COLOR = '#c9f2fa';
// The edge a vertiport wears while the pointer is over it.
const HOVER_COLOR = '#ffffff';
const SELECTED_COLOR = '#8edbea';
const SCOPE_COLOR = '#8af2b8';
const PREVIEW_ID = '__preview__';
// Markings are readable up to here; beyond it only the marker and name remain.
const NEAR_METRES = 8000;
// How finely a deck is painted here: the painter's own measure, coarser on a handheld page.
const DECK_PAINT = Object.freeze(handheld() ? {maxPixelsPerMetre: HANDHELD.paintedPerMetre} : {});
// What a frame under a cover may spend on putting vertiports up.
const COVERED_STAGING_MS = 24;
// How soon after one part the next one out of range is let go while somebody is watching, and how soon while something
// nearer is still to be put up.
const RELEASE_MS = 120, RELEASE_BUSY_MS = 1500;
// A second press can restore the previous camera before its picture fades.
// Reuse the parts already present, never a copy of the facility or its paint.
const SWITCH_GRACE_MS = 1200;
const BASE_WAIT_FRAMES=6;
const NAME_BILLBOARD_FROM = 350;
// How far the slab reaches below its deck, so a slope shows no gap under it.
const SKIRT_METRES = 8;
// A tile that is not loaded answers with a height far from the ground the
// cursor sits on; anything beyond this is discarded rather than believed.
const PLAUSIBLE_RELIEF_METRES = 300;
// A deck whose ground could not be measured is measured again: this long after
// the first failure and twice as long after each one that follows, up to the
// cap, for as long as it stands on a guess. One request of thirty points every
// half minute is nothing; a vertiport left on the wrong ground is not.
export const GROUND_RETRY_S = 3, GROUND_RETRY_MAX_S = 30;
// How near the camera has to be for the ground the map is showing to stand in
// for a measurement. The map only holds fine terrain near the camera: asked
// about a place three hundred kilometres off it answered 880 m under the true
// ground (measured), which is a worse guess than none.
export const STAND_IN_REACH_M = 8000;
const DECK_LIFT_METRES = 0.03;
// How far the solid behind the walls is let down while the terminal floor above it is open: the escalators' well.
const STOREY_OPEN_M = 5;
// A vertiport is a landmark, not a city, so its marker does go eventually and
// the map is the map again — but not before the network can be taken in whole:
// 200 km up is the whole metropolitan area in one view, which is where an
// operator looks to see where the ports are. This is a camera distance, not an
// altitude, and from 200 km over Seoul the eighteen ports measure 199.9–205.7 km
// away, so the limit carries the headroom a tilted view of the same height
// needs. The route network leaves at the same distance.
const MARKER_FAR_METRES = 260000;
// How faint a vertiport being edited is drawn. It stays on the map where it was
// saved, so the preview of what it is becoming reads against what is there now
// instead of against a second solid deck.
const DIM_ALPHA = 0.3;
// The people side: a glazed edge barrier with a metal rail.
const BARRIER_GLASS = '#9fd8e6';
const BARRIER_RAIL = '#dfe6ea';
// The name beside the far marker, at the size it was designed at; the display
// setting scales it and every other name together.
const MARKER_LABEL_SIZE = 12;

export function localToWorld(C, frame, points, height = 0) {
  const origin = C.Cartesian3.fromDegrees(frame.longitude, frame.latitude, height);
  const enu = C.Transforms.eastNorthUpToFixedFrame(origin);
  return points.map(([east, north, up = 0]) => C.Matrix4.multiplyByPoint(enu, new C.Cartesian3(east, north, up), new C.Cartesian3()));
}

export function layoutToWorld(C, layout, height = 0) {
  const frame = layout.frame;
  const [origin] = localToWorld(C, frame, [[0, 0]], height);
  const circles = group => localToWorld(C, frame, group.map(item => item.center_m), height)
    .map((center, index) => ({...group[index], center}));
  const shell = shellOf(layout);
  return {
    origin,
    platform: localToWorld(C, frame, layout.platform?.corners_m ?? [], height),
    outline: shell ? localToWorld(C, frame, shell.points, height) : [],
    cladding: shell ? localToWorld(C, frame, shell.cladding, height) : [],
    texture: shell?.texture ?? [],
    perimeter: shell?.perimeter_m ?? 0,
    fatos: circles(layout.fatos ?? []).map(item => ({id: item.id, role: item.role, marking: item.marking, radius: item.radius_m,
      safety: item.safety_radius_m ?? item.radius_m, tlof: item.tlof_radius_m ?? 0, center: item.center})),
    gates: circles(layout.gates ?? []).map(item => ({id: item.id, marking: item.marking, radius: item.radius_m, center: item.center})),
    taxiways: (layout.edges ?? []).map(edge => ({id: edge.id, width: edge.width_m, positions: localToWorld(C, frame, edge.points_m, height)})),
  };
}

// The ground a vertiport covers, in degrees: its own outline pushed out a
// little. A deck built on top of an existing building leaves that building
// standing through it and around it, which reads as two buildings in the same
// place; handing these to the building layers lets them leave that ground to
// the vertiport. Offset along the edges to cover cladding and door frontage,
// including the middle of long sides where a push from the centre falls short.
export function footprintsOf(layouts, expandMetres = 3) {
  const rings = [];
  for (const layout of layouts ?? []) {
    const shell = layout && shellOf(layout);
    if (!shell || shell.points.length < 3) continue;
    const outline = expandMetres === 0 ? shell.points : pushRing(shell.points, expandMetres);
    const ring = geographicPoints(layout.frame, outline);
    // The box around it, worked out once. Every building in view is tested
    // against every ring, so recomputing this per building would walk these
    // outlines tens of millions of times to answer a question that never
    // changes while the vertiports stand still.
    ring.bounds = degreeBounds(ring);
    rings.push(ring);
  }
  return rings;
}

// The bounding box of a ring, so a building on the other side of the city is
// rejected without walking its outline.
function degreeBounds(points, longitude = point => point.longitude, latitude = point => point.latitude) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const point of points) {
    const x = longitude(point), y = latitude(point);
    if (x < west) west = x;
    if (x > east) east = x;
    if (y < south) south = y;
    if (y > north) north = y;
  }
  return {west, south, east, north};
}

function pointInPolygon(polygon, longitude, latitude, x = point => point.longitude, y = point => point.latitude) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[index], b = polygon[previous];
    if ((y(a) > latitude) !== (y(b) > latitude)
      && longitude < (x(b) - x(a)) * (latitude - y(a)) / (y(b) - y(a)) + x(a)) {
      inside = !inside;
    }
  }
  return inside;
}

// Whether two segments cross. Touching at an endpoint is not crossing: two
// buildings that share a wall are neighbours, not one inside the other.
function segmentsCross(p, q, r, s) {
  const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = side(p, q, r), d2 = side(p, q, s), d3 = side(r, s, p), d4 = side(r, s, q);
  return (d1 > 0) !== (d2 > 0) && (d3 > 0) !== (d4 > 0);
}

// Whether a building's outline — [[longitude, latitude], ...] — overlaps one of
// these rings at all.
//
// Testing one point of the building, its centre, misses the case this exists
// for: a neighbour whose middle is outside the deck but whose corner runs
// through it stays standing and pokes out of the vertiport. Two polygons
// overlap exactly when a corner of one is inside the other or their edges
// cross, and all three are cheap after a bounding-box rejection.
export function overlapsFootprint(rings, outline) {
  if (!rings?.length || !outline || outline.length < 3) return false;
  const box = degreeBounds(outline, point => point[0], point => point[1]);
  for (const ring of rings) {
    if (ring.length < 3) continue;
    const ringBox = ring.bounds ?? degreeBounds(ring);
    if (box.east < ringBox.west || ringBox.east < box.west
      || box.north < ringBox.south || ringBox.north < box.south) continue;
    // A corner of the building standing on the deck's ground.
    for (const point of outline) if (pointInPolygon(ring, point[0], point[1])) return true;
    // Or the deck entirely inside the building, which has no corner of its own
    // inside and no crossing edge.
    for (const point of ring) {
      if (pointInPolygon(outline, point.longitude, point.latitude,
        item => item[0], item => item[1])) return true;
    }
    // Or a wall driven straight across it.
    for (let index = 0; index < outline.length; index++) {
      const a = outline[index], b = outline[(index + 1) % outline.length];
      for (let at = 0; at < ring.length; at++) {
        const c = ring[at], d = ring[(at + 1) % ring.length];
        if (segmentsCross(a, b, [c.longitude, c.latitude], [d.longitude, d.latitude])) return true;
      }
    }
  }
  return false;
}

// Whether a point in degrees falls inside one of those rings.
export function insideFootprint(rings, longitude, latitude) {
  for (const ring of rings ?? []) {
    let inside = false;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      const a = ring[index], b = ring[previous];
      if ((a.latitude > latitude) !== (b.latitude > latitude)
        && longitude < (b.longitude - a.longitude) * (latitude - a.latitude) / (b.latitude - a.latitude) + a.longitude) {
        inside = !inside;
      }
    }
    if (inside) return true;
  }
  return false;
}

// Whether `at` lies inside `outline`: points on the earth round `centre`, `at` measured from it, `up` the vertical there.
function withinOutline(outline, centre, up, at) {
  // Two directions along the ground, whichever way they point.
  const flat = Math.hypot(up.x, up.y), ex = flat ? -up.y / flat : 1, ey = flat ? up.x / flat : 0;
  const nx = -up.z * ey, ny = up.z * ex, nz = up.x * ey - up.y * ex;
  const east = q => q.x * ex + q.y * ey, north = q => q.x * nx + q.y * ny + q.z * nz;
  const x = east(at), y = north(at), corner = q => {
    const from = {x: q.x - centre.x, y: q.y - centre.y, z: q.z - centre.z};
    return [east(from), north(from)];
  };
  let inside = false, [bx, by] = corner(outline.at(-1));
  for (const q of outline) {
    const [ax, ay] = corner(q);
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
    bx = ax; by = ay;
  }
  return inside;
}

// Where the ground matters for a platform: its origin, a grid over the slab
// (corners included) and every marking centre, so a bump inside the outline
// is not missed.
export function groundSamplePoints(layout, steps = 4) {
  const corners = layout.platform?.corners_m ?? [];
  const centre = layout.platform?.outline_center_m, radius = Number(layout.platform?.outline_radius_m);
  const circular = Array.isArray(centre) && Number.isFinite(radius) && radius > 0;
  const underDeck = point => !circular || Math.hypot(point[0]-centre[0],point[1]-centre[1]) <= radius + .001;
  const points = [[0, 0]];
  if (corners.length === 4) {
    const [c0, c1, , c3] = corners;
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) {
      const u = i / steps, w = j / steps;
      const point=[c0[0] + u * (c1[0] - c0[0]) + w * (c3[0] - c0[0]), c0[1] + u * (c1[1] - c0[1]) + w * (c3[1] - c0[1])];
      if (underDeck(point)) points.push(point);
    }
  }
  if (circular) for (let i=0;i<(layout.platform.outline_m?.length??0);i+=8) points.push(layout.platform.outline_m[i]);
  for (const item of [...(layout.fatos ?? []), ...(layout.gates ?? [])]) points.push(item.center_m);
  return points;
}

// Geographic positions of local-metre points, close enough for terrain sampling.
export function geographicPoints(frame, points) {
  const metresPerDegree = 111320;
  const cosLat = Math.cos(frame.latitude * Math.PI / 180) || 1e-9;
  return points.map(([east, north]) => ({longitude: frame.longitude + east / (metresPerDegree * cosLat), latitude: frame.latitude + north / metresPerDegree}));
}

// Reuse the native lounge exit and stand orientation on recorded days.
export function loungeStations(records) {
  const stations=Object.create(null);
  for(const {id,layout} of records){
    if(!layout?.frame)continue;
    const stands=Object.create(null),guides=Object.create(null);
    for(const point of layout.boarding_points??[]){
      const seats=point.lounge?.crew_m;
      if(!(seats?.spots?.length>=2))continue;
      const [a,b]=geographicPoints(layout.frame,seats.spots);
      stands[point.gate]=[a.longitude,a.latitude,b.longitude-a.longitude,b.latitude-a.latitude,seats.bearing_deg];
      const guide=guidePost(layout,point);
      if(guide)guides[point.gate]=guide;
    }
    if(Object.keys(stands).length)stations[id]={stands,guides};
  }
  return stations;
}

// Flight GLBs already have their feet at Y=0. Three centimetres clear the deck
// paint (top + 0.02 m), not a model-dependent or seat-dependent arbitrary lift.
export const DECK_CONTACT_CLEARANCE_M = 0.03;
export function deckSurfaceOffset(layout, top, referenceAltitude, position, replayRadius) {
  const frame=layout?.frame;
  if(!frame || ![top,referenceAltitude,position?.longitude,position?.latitude,position?.height,
      frame.latitude,frame.longitude].every(Number.isFinite))return 0;
  const rad=Math.PI/180;
  const east=(position.longitude/rad-frame.longitude)*111320*Math.cos(frame.latitude*rad);
  const north=(position.latitude/rad-frame.latitude)*111320;
  let radius=0;
  for(const [x,y] of layout.platform?.corners_m ?? [])radius=Math.max(radius,Math.hypot(x,y));
  const fade=(value,near,far)=>{const t=Math.max(0,Math.min(1,(value-near)/(far-near)));return 1-t*t*(3-2*t);};
  // Full registration on the deck and the first 10 m of the vertical. Fade
  // back to reported altitude by 150 m AGL / 250 m beyond the footprint.
  // A much higher display deck needs a longer vertical blend: smoothstep's
  // maximum slope is 1.5/span, so 1.6*delta prevents a rising aircraft from
  // visually descending (or crossing the deck) as its correction fades out.
  const delta=top+DECK_CONTACT_CLEARANCE_M-referenceAltitude;
  // Older watch tracks start at the platform height alone, without the
  // elevation of the site. Carry that missing datum through low approaches
  // and holdings, easing it out by cruise or before the two routes overlap.
  if(replayRadius>radius*2 && Math.abs(referenceAltitude-layout.platform?.height_m)<.05){
    const vertical=fade(position.height-referenceAltitude,100,Math.max(300,100+1.6*delta));
    return delta*vertical*fade(Math.hypot(east,north),replayRadius/2,replayRadius);
  }
  const blendTop=Math.max(150,10+1.6*Math.max(0,delta));
  const weight=fade(position.height-referenceAltitude,10,blendTop)*fade(Math.hypot(east,north),radius,radius+250);
  return delta*weight;
}

const defaultCanvas = (width, height) => {
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  return canvas;
};

// Ground under a following preview: the whole footprint measured from tiles
// already in memory, reduced by the layout's reference. No request is made, so
// a moving preview never waits; with nothing loaded the cursor height carries it.
export function followGround(layout, pose, heightAt) {
  const reference = layout.ground_reference ?? 'highest';
  if (reference === 'manual' && Number.isFinite(layout.frame?.altitude_m)) {
    const height = layout.frame.altitude_m;
    return {reference, top: height, bottom: height, min: height, max: height, mean: height};
  }
  const frame = {...layout.frame, latitude: pose.latitude, longitude: pose.longitude};
  // The cursor height comes from a ray against the rendered globe and is
  // trustworthy; tile samples are not, so keep only those near it.
  const cursor = Number.isFinite(pose.height) ? pose.height : null;
  const heights = [];
  for (const point of geographicPoints(frame, groundSamplePoints(layout))) {
    const height = heightAt?.(point.longitude, point.latitude);
    if (!Number.isFinite(height)) continue;
    if (cursor !== null && Math.abs(height - cursor) > PLAUSIBLE_RELIEF_METRES) continue;
    heights.push(height);
  }
  if (cursor !== null) heights.push(cursor);
  if (!heights.length) {
    const height = Number.isFinite(pose.height) ? pose.height : 0;
    return {reference, top: height, bottom: height, min: height, max: height, mean: height};
  }
  const min = Math.min(...heights), max = Math.max(...heights);
  const mean = heights.reduce((a, b) => a + b, 0) / heights.length;
  return {reference, top: reference === 'lowest' ? min : reference === 'mean' ? mean : max, bottom: min, min, max, mean};
}

// Local ENU surfaces used both by the moving Cesium preview and camera exports.
export function deckSurfaces(layout, shell = shellOf(layout)) {
  // Rows from the buried foot to the top of the clad wall: the lowest band
  // repeats the foot of the facade, so the part below the cladding reads as
  // plinth and the windows keep the height they were painted for. A building
  // with a form of its own carries that wall on its body, in from the deck
  // edge and stopping under the glazed storey; the deck is still the
  // layout's outline.
  const massing = massingOf(layout);
  const wall = massing ? massing.plan.wall_m : cladHeight(Number(layout.platform?.height_m) || 0);
  const crown = massing ? massing.plan.height_m - massing.plan.wall_top_m : 0;
  const sides = shellMesh(massing?.shell.points ?? shell.points, shell.texture,
    {rows: [[-(crown + wall + SKIRT_METRES), 0], [-(crown + wall), 0], [-crown, 1]], capHeight: DECK_LIFT_METRES}).sides;
  const mesh = {sides, cap: massing ? shellMesh(shell.points, shell.texture, {capHeight: DECK_LIFT_METRES}).cap
    : shellMesh(shell.points, shell.texture, {rows: [[-(wall + SKIRT_METRES), 0], [-wall, 0], [0, 1]], capHeight: DECK_LIFT_METRES}).cap};
  return {...mesh, wall, facade: massing?.shell ?? shell, lift: DECK_LIFT_METRES};
}

// The moving preview: the building shell and its painted deck, built once and
// afterwards only transformed. Entity geometry would be rebuilt on every frame
// of a CallbackProperty, which is far too heavy for a textured deck.
class FollowPreview {
  constructor(C, scene, layout, shell, painted, facade, cabinets, visible) {
    this.C = C; this.scene = scene; this.layout = layout;
    this.thickness = Math.max(0, Number(layout.platform?.height_m) || 0);
    const mesh = deckSurfaces(layout, shell);
    this.slab = scene.primitives.add(this.textured(mesh.sides, facade));
    this.deck = scene.primitives.add(this.textured(mesh.cap, painted.canvas));
    // What stands on the deck is the placed vertiport's own kit: charging stations, lounges, the net and the balustrade.
    this.kits = DeckKits.able(C, scene) ? new DeckKits(C, scene) : null;
    // Without it, every cabinet in one primitive: they share a face, so only their places differ.
    const boxes = !this.kits && cabinets && chargerBoxes(layout, DECK_LIFT_METRES);
    this.boxes = boxes ? scene.primitives.add(new C.Primitive({
      geometryInstances: boxInstances(C, boxes),
      appearance: new C.MaterialAppearance({materialSupport: C.MaterialAppearance.MaterialSupport.TEXTURED,
        material: C.Material.fromType('Image', {image: cabinets.canvas}), closed: true, translucent: false}),
      asynchronous: false})) : null;
    // The base stands on the ground rather than under the deck, so it is placed
    // by its own matrix; everything else about it is the placed building's.
    this.base = baseOf(layout);
    this.bases = this.base && C.Primitive ? new BaseStructures(C, scene) : null;
    this.setVisible(visible);
  }
  textured(mesh, image) {
    const C = this.C;
    const attribute = (values, size, datatype) => new C.GeometryAttribute({componentDatatype: datatype, componentsPerAttribute: size, values});
    return new C.Primitive({
      geometryInstances: new C.GeometryInstance({geometry: new C.Geometry({
        attributes: {
          position: attribute(new Float64Array(mesh.positions), 3, C.ComponentDatatype.DOUBLE),
          normal: attribute(new Float32Array(mesh.normals), 3, C.ComponentDatatype.FLOAT),
          st: attribute(new Float32Array(mesh.st), 2, C.ComponentDatatype.FLOAT),
        },
        indices: new Uint16Array(mesh.indices),
        primitiveType: C.PrimitiveType.TRIANGLES,
        boundingSphere: C.BoundingSphere.fromVertices(mesh.positions)})}),
      appearance: texturedAppearance(C, image),
      asynchronous: false});
  }
  // The shell is already turned to the layout's heading, so a pose only needs
  // the local frame that stands on it.
  update(pose, ground) {
    const C = this.C;
    const origin = C.Cartesian3.fromDegrees(pose.longitude, pose.latitude, ground.top + this.thickness);
    const matrix = C.Transforms.eastNorthUpToFixedFrame(origin, undefined, new C.Matrix4());
    this.slab.modelMatrix = matrix;
    this.deck.modelMatrix = C.Matrix4.clone(matrix, new C.Matrix4());
    if (this.boxes) this.boxes.modelMatrix = C.Matrix4.clone(matrix, new C.Matrix4());
    this.kits?.set(PREVIEW_ID, () => deckKitOf(this.layout, `vertiport:${PREVIEW_ID}:`), {layout: this.layout, matrix});
    this.bases?.set(PREVIEW_ID, {mesh: this.base, key: 'preview',
      matrix: C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(pose.longitude, pose.latitude, ground.top), undefined, new C.Matrix4()),
      far: this.far ?? NEAR_METRES * 2});
    this.origin = origin;
    this.ground = ground;
  }
  setVisible(visible) {
    this.slab.show = visible; this.deck.show = visible;
    if (this.boxes) this.boxes.show = visible;
    this.kits?.setVisible(visible);
    this.bases?.setVisible(visible);
  }
  destroy() {
    this.scene.primitives.remove(this.slab); this.scene.primitives.remove(this.deck);
    if (this.boxes) this.scene.primitives.remove(this.boxes);
    this.kits?.destroy();
    this.bases?.destroy();
  }
}

// The image-textured appearance the preview slab, deck and cabinets are drawn
// with. Exported so the loading screen can compile its program before the
// first placement does.
export function texturedAppearance(C, image, repeats = 1, {translucent = false, closed = false} = {}) {
  return new C.MaterialAppearance({materialSupport: C.MaterialAppearance.MaterialSupport.TEXTURED,
    material: C.Material.fromType('Image', {image, repeat: new C.Cartesian2(repeats, 1)}), closed, translucent});
}

// Box instances for a set of cabinets, turned with the layout so they stand
// square to the deck rather than to north.
function boxInstances(C, boxes) {
  const spin = C.Matrix3.fromRotationZ(-C.Math.toRadians(boxes.heading));
  return boxes.centres.map(([east, north]) => new C.GeometryInstance({
    geometry: C.BoxGeometry.fromDimensions({vertexFormat: C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat,
      dimensions: new C.Cartesian3(boxes.side, boxes.side, boxes.height)}),
    modelMatrix: C.Matrix4.fromRotationTranslation(spin, new C.Cartesian3(east, north, boxes.lift), new C.Matrix4())}));
}

export class VertiportLayer {
  // `groundHeights` answers terrain heights for a list of {longitude, latitude};
  // `heightAt` answers one height from loaded tiles without a request;
  // `onPlaced(id, {reference, top, min, max, mean})` hears where a deck ended up.
  // `paced`: somebody is watching while vertiports come up, so their parts take turns with the pictures and a deck is
  // painted ahead of its use (prepareDecks). Without it everything in range is there after one frame, which is what a
  // caller that takes a single picture needs.
  constructor(C, viewer, {groundHeights = async points => points.map(() => 0), heightAt = () => undefined,
    onPlaced = () => {}, onRemeasured = () => {}, createCanvas = defaultCanvas, paced = false} = {}) {
    this.C = C; this.entities = viewer.entities; this.scene = viewer.scene;
    this.groundHeights = groundHeights; this.heightAt = heightAt; this.onPlaced = onPlaced; this.createCanvas = createCanvas;
    this.owned = new Map(); this.annotations = new Map(); this.records = new Map(); this.versions = new Map(); this.visible = true;
    this.detailDistance = NEAR_METRES;
    // How far a vertiport's building (platform, mass, facades) is kept as drawn parts. Each facade and deck is a
    // draw command of its own wherever the camera looks, so a handheld page keeps them only for the ports close
    // by (performance_profile.js HANDHELD_FRAME) and shows the rest by their markers.
    this.structureDistance = NEAR_METRES * 4;
    this.leanStaging = false;
    this.deckDetails=new Map();
    this.removeDeckCheck=this.scene?.preUpdate?.addEventListener?.(()=>this.prepareDecks());
    this.paced=Boolean(paced&&this.removeDeckCheck);
    // These are live structure/deck groups, not just cache keys. Do not
    // extend their lifetime on a low-memory page or an unclassified phone.
    const phone=handheld(),memory=globalThis.navigator?.deviceMemory??(phone?0:8);
    this.cutReuseLimit=memory<8?0:(phone?4:24);
    this.releaseAfter=undefined;
    // Under a cover nobody sees a long frame, and the sooner everything stands the sooner the cover lifts.
    this.covered=false;
    // How many vertiports in range still wait for parts of theirs.
    this.decksPending=0;
    this.aprons=this.paced?new ApronAhead({createCanvas,arrived:()=>this.scene.requestRender?.()}):null;
    this.recordSignatures = new Map(); this.placements = new Map(); this.loadingMarkers = new Set();
    // How much larger than its design size each name is drawn, from the display
    // setting. Every label carries the size it was designed at, so a change is a
    // font written over the labels that exist rather than a redraw.
    this.labelScale = 1;
    // While a preview follows the cursor, primitives carry it; only the transform moves.
    this.following = null; this.followState = null; this.followPreview = null;
    // Whether the scene is lit by a chosen sun: the painted walls and decks
    // read this every frame, so a change of look is not a rebuild.
    this.sunLit = sunLit(C, viewer.scene);
    // Ground already resolved per position: a design edit at the same place
    // shows at once and is only rebuilt if a fresh sample disagrees.
    this.groundCache = new Map();
    // A layout owns its elevations. Replacement releases the old canvases,
    // while terrain refreshes can reuse them on the same walls.
    this.facades = new WeakMap();
    // Ids drawn faint, and the ground each placement used, so a change of
    // emphasis redraws without measuring the terrain again.
    this.dimmed = new Set(); this.grounds = new Map();
    // The decks standing on ground that could not be measured, waiting to be
    // measured again, and who hears when one finally is.
    this.remeasure = new Map(); this.onRemeasured = onRemeasured;
    // The record each standing building was built from, and the place and
    // reference its ground was asked for.
    this.built = new Map(); this.groundKeys = new Map();
    // The vertiport under the pointer, drawn with a bright edge.
    this.hovered = null; this.selected = null;
    // How a page writes a name, `(id, name, ends)`, and what it writes behind it, `(id)` (vertiport_world.js).
    this.titleOf = null; this.noteOf = null;
    // The lamps of every placed deck, in one point collection.
    this.lights = viewer.scene?.primitives && C.PointPrimitiveCollection
      ? new DeckLights(C, viewer.scene) : null;
    // From high up: a light and a slim name for each. Where the engine cannot draw them the round marks stay.
    this.jewels = VertiportLights.fits(C, viewer.scene) ? new VertiportLights(C, viewer.scene) : null;
    this.names = VertiportNames.fits(C, viewer.scene) ? new VertiportNames(C, viewer.scene, {near: () => this.detailDistance,
      changed: () => {this.revision = (this.revision ?? 0) + 1;}}) : null;
    // The colonnade, terrace and steps of every placed building.
    // Their meshes, and what stands on the decks, are put together beside the frame.
    this.meshes = this.paced ? new MeshAhead({arrived: () => this.scene.requestRender?.()}) : null;
    this.bases = viewer.scene?.primitives && C.Primitive ? new BaseStructures(C, viewer.scene, {paced: this.paced, ahead: this.meshes}) : null;
    // Outlines of the neighbouring buildings that stand on a plot, by its layout (setNeighbours).
    this.neighbours = new WeakMap();
    this.pilotDetail = viewer.scene?.primitives && typeof C.Material === 'function' ? new VertiportPilotDetail(C, viewer.scene, createCanvas) : null;
    this.facilityDetail = viewer.scene?.primitives ? new VertiportFacilityDetail(C, viewer.scene) : null;
    // The barrier, net arms, light bodies, fire equipment, sign frames and far facilities of every deck that is up.
    this.deckKits = DeckKits.able(C, viewer.scene) ? new DeckKits(C, viewer.scene, {ahead: this.meshes}) : null;
    // The storey under each deck, stood up only while somebody is there to walk it.
    this.terminals = new TerminalShells(C, this.entities, {
      furnish: this.bases && C.DrawCommand && C.VertexArray && C.Texture ? (id, place, ready) => this.furnishTerminal(id, place, ready) : null,
      opened: (id, open) => this.openStorey(id, open)});
    // ...and the life in it: the schedule on the wall and the people it puts
    // in the room. Both are fed from one answer, so they cannot disagree.
    this.terminalPeople = null; this.terminalBoard = null;
  }

  // Stand this deck's interior up, or take it down. Answers whether it is up.
  //
  // On demand rather than on distance: it is hidden under its own deck, so
  // nothing above ground can see it, and the caller knows the one thing
  // proximity cannot -- that a person is about to be inside it.
  showTerminal(id, on = true, {staffed = true} = {}) {
    const up = this.terminals.set(id, on, {layout: this.records.get(id)?.layout, deckTop: this.deckTop(id)});
    if (!on || !up || !staffed) {this.terminalPeople?.hide(); this.terminalBoard = this.terminalSaid = null;}
    else if (!this.terminalPeople && this.scene?.primitives && this.C.Model?.fromGltfAsync) {
      this.terminalPeople = new TerminalPeople(this.C, this.scene,
        {assets: this.personAsset ?? (() => null), budget: handheld() ? 16 : 40, warning: this.onWarning ?? (() => {})});
      void this.terminalPeople.fill();
    }
    return up;
  }

  // The finished interior of one deck: the kit is fetched once for the page, the floor put together off the frame.
  furnishTerminal(id, {layout, deckTop}, ready) {
    const held = {room: null, gone: false,
      setVisible(value) {if (this.room) this.room.show = value;},
      destroy: () => {held.gone = true; if (held.room) this.scene.primitives.remove(held.room); held.room = null;}};
    terminalKit().then(kit => {
      if (held.gone) return;
      held.room = this.scene.primitives.add(new TerminalInterior(this.C, this.scene, {layout, kit, createCanvas: this.createCanvas,
        floor: deckTop - (Number(layout.terminal?.floor_drop_m) || 0), near: handheld() ? .5 : 1, onReady: ready}));
      held.room.show = this.visible !== false;
      if (this.terminalSaid) held.room.tell(this.boardCanvas, gateSigns(this.terminalBoard));
      this.scene.requestRender?.();
    }).catch(error => {
      if (held.gone) return;
      held.failed = true;
      console.warn('Terminal interior unavailable', id, error);
    });
    return held;
  }
  // While that interior stands, the building outside leaves its place free: the glazed storey, the ribs and the shaft
  // that would run through the room, and the top of the solid behind the walls, where the escalators come up.
  openStorey(id, open) {
    const record = this.records.get(id), plan = record && massingOf(record.layout)?.plan, held = this.bases?.byId.get(id);
    const mass = this.entities.getById(`vertiport:${id}:mass`);
    if (!plan) return;
    if (mass?.polygon) mass.polygon.extrudedHeight = this.deckTop(id) - (plan.height_m - plan.wall_top_m) - (open ? STOREY_OPEN_M : 0);
    if (held) this.bases.set(id, {mesh: baseSource(record.layout, open, this.plotOf(id)).build, key: held.key, matrix: held.primitive.modelMatrix, far: held.far, fade: held.fade, now: true});
    this.scene.requestRender?.();
  }

  // The ground a forecourt is made for: how far it falls below the doors, in all and place by place along the edge of the
  // plot, and who stands on it. Whole and half metres: a terrain that comes in a little finer is the same forecourt.
  plotOf(id, ground = this.grounds.get(id)) {
    const taken = this.neighbours.get(this.records.get(id)?.layout);
    return {drop: ground ? Math.max(0, Math.ceil(ground.top - ground.bottom - .3)) : 0,
      rim: ground?.rim?.map(([x, y, height]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round((ground.top - height) * 2) / 2]) ?? null,
      taken: taken?.length ? taken : null};
  }
  // The buildings that stand on the plots, once the map knows them (globe.js clipHostBuildings): `found` maps a layout to
  // outlines in degrees. A forecourt that is up and has to give way is made anew beside the frame.
  setNeighbours(found) {
    for (const [id, record] of this.records) {
      const {layout} = record, rings = found.get(layout);
      if (!rings) continue;
      const {longitude, latitude} = layout.frame, north = 111320, east = north * Math.cos(latitude * Math.PI / 180);
      const local = rings.map(ring => ring.map(([x, y]) => [Math.round((x - longitude) * east * 10) / 10, Math.round((y - latitude) * north * 10) / 10]));
      if (JSON.stringify(local) === JSON.stringify(this.neighbours.get(layout) ?? [])) continue;
      this.neighbours.set(layout, local);
      const held = this.bases?.byId.get(id) ?? this.bases?.waiting.get(id);
      const mesh = held && baseSource(layout, this.terminals.rooms.get(id)?.ready === true, this.plotOf(id))?.build;
      if (mesh) this.bases.set(id, {mesh, key: held.key, matrix: held.matrix ?? held.primitive.modelMatrix, far: held.far, fade: held.fade});
    }
  }

  // What the deck's board says, and therefore who is standing where. One
  // answer drives both: a second reading of 'who is waiting' would drift
  // from the first within a minute.
  showTerminalLife(id, board, waiting, {roster = true} = {}) {
    const record = this.records.get(id), plan = record?.layout?.terminal?.plan;
    if (!this.terminals.has(id) || !plan) return 0;
    this.terminalBoard = board ?? null;
    const signs = gateSigns(board), room = this.terminals.rooms.get(id)?.held?.room;
    const said = JSON.stringify([id, board?.clock, board?.departures, board?.arrivals]);
    if (said !== this.terminalSaid) {
      this.boardCanvas ??= this.createCanvas(1, 1);
      paintBoard(this.boardCanvas, board, {title: record.name || '운항 시간표', now: board?.clock ?? ''});
      this.terminalSaid = said;
      room?.tell(this.boardCanvas, signs);
    }
    const face = this.entities.getById(`vertiport:${id}:terminal:board:face`);
    if (face?.wall) {
      this.boardCanvas ??= this.createCanvas(1, 1);
      if (paintBoard(this.boardCanvas, board, {title: record.name || '운항 시간표', now: board?.clock ?? ''}) >= 0) {
        // A fresh material each time: Cesium uploads the canvas when the
        // material is replaced, and the same object is not re-read.
        face.wall.material = new this.C.ImageMaterialProperty({image: this.boardCanvas});
      }
    }
    // Each gate says which flight it is boarding, so standing at one tells
    // you what the wall a hundred metres away would have.
    for (const lounge of plan.lounges ?? []) {
      const sign = this.entities.getById(`vertiport:${id}:terminal:lounge:${lounge.id}:sign`);
      if (sign?.label) sign.label.text = signs.get(lounge.gate) ?? `${lounge.gate} 탑승 대기`;
    }
    if (!roster) return 0;
    const people = peopleOn(concourse(record.layout.terminal), {waiting});
    return this.terminalPeople?.show(people, record.layout.frame, this.deckTop(id) - (Number(record.layout.terminal?.floor_drop_m) || 0)) ?? 0;
  }
  // The vertiport a scene pick landed on, or null for anything else. Entity
  // ids are `vertiport:<id>:<part>`; the preview is not a vertiport to pick.
  pick(picked) {
    const identity = picked?.id;
    const name = typeof identity === 'string' ? identity : identity?.id;
    if (typeof name !== 'string' || !name.startsWith('vertiport:')) return null;
    const rest = name.slice('vertiport:'.length);
    const end = rest.indexOf(':');
    const id = end === -1 ? rest : rest.slice(0, end);
    const target = id === PREVIEW_ID ? this.selected : id;
    return target ? {kind: 'vertiport', id: target} : null;
  }
  // A small GPU pick rectangle includes the marker and the edges of the deck.
  // Prefer the exact hit; only search neighbours when it missed a facility.
  pickAt(position, picked, radius = 16) {
    if (this.visible === false) return null;
    const direct = this.pick(picked);
    if (direct) return direct;
    for (const candidate of this.scene?.drillPick?.(position, 8, radius * 2, radius * 2) ?? []) {
      const hit = this.pick(candidate); if (hit) return hit;
    }
    return null;
  }
  // The vertiport whose floor a line of sight ({origin, direction}, on the earth) comes to first, or null: for what the
  // pointer means where something lies over a deck that is nothing to press itself. Arithmetic only, so a moving pointer
  // can ask as often as it likes. A floor is seen from above, and not from as low as `lowest` (the sine of the angle),
  // where a hair's breadth on the screen is most of a deck.
  floorUnder(ray, {lowest = .05} = {}) {
    if (this.visible === false || !ray) return null;
    const {origin: o, direction: d} = ray;
    let nearest = null;
    for (const [id, {state, radius}] of this.deckDetails) {
      if (!this.owned.has(id)) continue;
      const {origin: p, outline} = state.world, height = Math.hypot(p.x, p.y, p.z);
      if (outline.length < 3 || !(height > 0)) continue;
      const u = {x: p.x / height, y: p.y / height, z: p.z / height}, down = -(d.x * u.x + d.y * u.y + d.z * u.z);
      if (!(down > lowest)) continue;
      const metres = ((o.x - p.x) * u.x + (o.y - p.y) * u.y + (o.z - p.z) * u.z) / down;
      if (!(metres > 0) || nearest && metres >= nearest.metres) continue;
      const at = {x: o.x + d.x * metres - p.x, y: o.y + d.y * metres - p.y, z: o.z + d.z * metres - p.z};
      if (Math.hypot(at.x, at.y, at.z) > radius) continue;
      if (withinOutline(outline, p, u, at)) nearest = {kind: 'vertiport', id, metres};
    }
    return nearest;
  }
  setSelected(id = null) {
    if (this.selected === id) return false;
    const previous = this.selected; this.selected = id;
    for (const target of new Set([previous, id, PREVIEW_ID])) if (target) this.applyHighlight(target);
    return true;
  }
  // Hover changes colours on the entities that are already there, so pointing
  // at a vertiport costs nothing. Returns true when the hover moved.
  setHovered(id = null) {
    const next = id ?? null;
    if (this.hovered === next) return false;
    const previous = this.hovered;
    this.hovered = next;
    for (const target of new Set([previous, next, PREVIEW_ID])) if (target) this.applyHighlight(target);
    return true;
  }
  // The multi-selection is a render hint only. Keep it separate from the
  // single vertiport being edited or hovered, and redraw changed markers only.
  highlightScope(ids) {
    const before=this.scopeMarkers??new Set(),after=new Set(ids);
    this.scopeMarkers=after;
    let changed=false;
    for(const id of new Set([...before,...after])){
      if(before.has(id)===after.has(id))continue;
      this.applyHighlight(id);changed=true;
    }
    return changed;
  }
  markerNameVisible(id) {
    if (this.labelsVisible === false) return false;
    const pair = this.flightEndpoints;
    return !pair?.from || !pair.to || id === pair.from || id === pair.to || id === this.hovered || id === this.selected;
  }
  // Who is at each vertiport, on the way there and gone from it: a Map or an object, id -> {here, inbound, outbound}. The
  // number stands behind the name, and a light breathes once when somebody comes or goes. `jump`: the clock was moved.
  setPresence(presence, {jump = false} = {}) {
    this.jewels?.setPresence(presence, {jump});
    this.names?.setPresence(presence);
    this.scene?.requestRender?.();
  }
  // Where the names lie on the screen (CSS px): what else is written on the map keeps clear of them.
  nameBoxes() {return this.names?.boxes() ?? [];}
  // `rectangles()`: what lies over the map (CSS px), where no name goes. Asked again while the map rests.
  keepNamesClear(rectangles) {
    if (this.names) Object.assign(this.names, {taken: rectangles ?? (() => []), askedAt: -Infinity});
  }
  // Planning a single flight is independent of a layout edit or a
  // multi-site selection. With both endpoints known, only name these
  // two sites and the one under the pointer. Every marker remains clickable.
  setFlightEndpoints(pair) {
    const before=this.flightEndpoints;
    if(['from','to','departure','arrival','translate'].every(k=>before?.[k]===pair?.[k]))return false;
    this.flightEndpoints=pair;
    const all = Boolean(before?.from && before.to) !== Boolean(pair?.from && pair.to)
      || before?.translate !== pair?.translate;
    const sites = all ? this.owned.keys() : new Set([before?.from,before?.to,pair?.from,pair?.to]);
    for(const id of sites){
      if(id)this.applyHighlight(id);
    }
    return true;
  }
  title(id, name, pair) {
    if (!name) return name;
    return this.titleOf ? this.titleOf(id, name, pair) : pair?.translate ? pair.translate(name) : name;
  }
  // The words of a name alone. What stands under it is left as it is: a colour written again builds its batch again.
  retitle(id) {
    const pair = this.flightEndpoints, name = this.title(id, this.records.get(id)?.name, pair);
    if (!name || this.selected === id || this.scopeMarkers?.has(id)) return;
    const role = pair?.from === id ? pair.departure : pair?.to === id ? pair.arrival : '', text = role ? `${role}  ${name}` : name;
    const note = this.noteOf?.(id) ?? '';
    for (const entity of this.annotations.get(id) ?? []) if (entity.label) entity.label.text = note ? `${text}  ${note}` : text;
    // Names drawn as pictures of their own are told the two apart: how far it is changes all the time.
    this.names?.say?.(id, text, note);
  }
  applyHighlight(id) {
    const entities = this.owned.get(id);
    if (!entities) return;
    const owner = id === PREVIEW_ID ? this.selected : id;
    const selected = Boolean(owner && this.selected === owner);
    const lit = Boolean(owner && this.hovered === owner);
    const picked = !selected && this.scopeMarkers?.has(id);
    const pair = !selected && !picked ? this.flightEndpoints : null;
    const start = pair?.from === id, end = pair?.to === id;
    const endpoint = start || end;
    const role = start ? pair.departure : end ? pair.arrival : '';
    const accent = selected ? SELECTED_COLOR : picked ? SCOPE_COLOR : start ? '#87f3d3' :
      end ? '#ffcf85' : lit ? HOVER_COLOR : PLATFORM_EDGE;
    const name = this.records.get(id)?.name;
    const title = this.title(id, name, pair);
    const text = picked ? `✓ ${title}` : role ? `${role}  ${title}` : title;
    const fade = this.dimmed.has(id) ? DIM_ALPHA : 1;
    const meant = selected ? 'selected' : picked ? 'scope' : start ? 'from' : end ? 'to' : lit ? 'hover' : 'rest';
    this.jewels?.mark(id, {role: meant, faint: fade});
    this.names?.mark(id, {role: meant, faint: fade, text: text ?? '', shown: this.markerNameVisible(id)});
    for (const entity of entities) {
      const name = typeof entity.id === 'string' ? entity.id : '';
      if (name.endsWith(':platform') && entity.polygon) {
        entity.polygon.outlineColor = this.color(accent, fade);
        entity.polygon.outlineWidth = selected || picked || endpoint ? 5 : lit ? 3 : 1;
      } else if (name.endsWith(':selection-edge') && entity.polyline) {
        entity.polyline.show = (selected || picked || endpoint || lit) && !(id === this.selected && this.owned.has(PREVIEW_ID));
        entity.polyline.material = this.color(accent, 1);
        entity.polyline.width = selected ? 5 : 3;
      } else if (name.endsWith(':marker') && entity.point) {
        entity.point.pixelSize = selected || endpoint ? 16 : picked || lit ? 13 : 9;
        entity.point.color = this.color(selected || picked || lit || endpoint ? accent : MARKER_COLOR, fade);
        if (title && entity.label) {
          entity.label.text = text;
          entity.label.show = this.markerNameVisible(id) && !this.names?.has(id);
          if(this.C.VerticalOrigin && this.C.Cartesian2) {
            // Place the two captions on opposite sides of nearby points.
            entity.label.verticalOrigin = end ? this.C.VerticalOrigin.TOP : this.C.VerticalOrigin.BOTTOM;
            entity.label.pixelOffset = new this.C.Cartesian2(0, end ? 12 : -10);
          }
          entity.label.fillColor = this.color(endpoint ? accent : '#e6fbff', fade);
          entity.label.showBackground = true;
          entity.label.scale = endpoint ? 1.15 : 1;
        }
      } else if (name.endsWith(':name') && entity.label) {
        entity.label.fillColor = this.color(selected || picked || endpoint || lit ? accent : NAME_COLOR, selected ? 1 : fade);
        if (this.C.DistanceDisplayCondition) entity.label.distanceDisplayCondition = new this.C.DistanceDisplayCondition(selected ? 0 : NAME_BILLBOARD_FROM, this.detailDistance);
        if (this.C.NearFarScalar) entity.label.scaleByDistance = new this.C.NearFarScalar(500, 1, NEAR_METRES, selected ? 1 : .35);
        entity.label.showBackground = true;
        if (title) entity.label.text = selected ? `${title} (편집 중)` : text;
        entity.label.show = this.labelsVisible !== false && !(id === this.selected && this.owned.has(PREVIEW_ID));
      }
    }
    if (this.noteOf?.(id)) this.retitle(id);
  }
  // The vertiports drawn faint: the one being edited, or none.
  setDimmed(ids = []) {
    const next = new Set(ids);
    const changed = [...new Set([...next, ...this.dimmed])].filter(id => next.has(id) !== this.dimmed.has(id));
    this.dimmed = next;
    for (const id of changed) {
      const record = this.records.get(id), ground = this.grounds.get(id);
      if (!record || !ground) continue;
      this.rebuild(id, record, ground);
    }
    return changed.length > 0;
  }
  // The face every charging cabinet wears, painted once for the whole layer.
  cabinets() {
    if (this.cabinetFace === undefined) this.cabinetFace = paintChargerFace(this.createCanvas);
    return this.cabinetFace;
  }
  // The face of a boarding shelter, painted once and shared by every stand.
  shelters() {
    if (this.shelterFace === undefined) this.shelterFace = paintShelterFace(this.createCanvas);
    return this.shelterFace;
  }
  facade(layout, shell) {
    let facade = this.facades.get(layout);
    if (!facade) {
      // A building with a form of its own is clad on its body, up to the floor
      // of the glazed storey; a low platform on its own outline, up to the deck.
      const massing = massingOf(layout);
      facade = paintElevations(layout, massing?.shell ?? shell,
        massing ? massing.plan.wall_m : cladHeight(layout.platform?.height_m), this.createCanvas);
      this.facades.set(layout, facade);
    }
    return facade;
  }
  // The picture on a wall or a deck, taking the light the building takes.
  // A faint one (being edited) and a Cesium without custom materials keep the
  // plain image material.
  picture(image, tint, at, repeat, wall = null) {
    const C = this.C;
    if (tint.transparent || !litImageReady(C) || !C.Ellipsoid?.WGS84?.geodeticSurfaceNormal) {
      return new C.ImageMaterialProperty({image, ...(repeat ? {repeat} : {}), ...tint});
    }
    return new LitImageMaterialProperty(C, {image, repeat, scene: this.scene, wall,
      up: C.Ellipsoid.WGS84.geodeticSurfaceNormal(at, new C.Cartesian3()), lit: () => this.sunLit});
  }
  groundKey(frame) {return `${frame.latitude},${frame.longitude},${frame.altitude_m ?? ''}`;}
  color(css, alpha) {return this.C.Color.fromCssColorString(css).withAlpha(alpha);}
  raise(position, up) {const C = this.C; return new C.Cartesian3(position.x, position.y, position.z + up);}
  labelFont(size, weight = 'bold') {return `${weight} ${Math.round(size * this.labelScale * 10) / 10}px sans-serif`;}
  // Names are drawn at the operator's size; null or an unusable value is ignored.
  setLabelScale(scale) {
    const next = Number(scale);
    if (!Number.isFinite(next) || next <= 0 || next === this.labelScale) return false;
    this.labelScale = next;
    this.names?.setScale(next);
    for (const entities of this.owned.values()) {
      for (const entity of entities) if (entity.label && entity.aerodtLabelSize) entity.label.font = this.labelFont(entity.aerodtLabelSize);
    }
    return true;
  }
  // Change only display ranges; existing geometry, textures and measured deck
  // heights stay ready when the camera approaches again.
  setPerformanceOptions({detailDistance, lifeDistance, structureDistance} = {}) {
    this.facilityDetail?.setLifeDistance(lifeDistance);
    if (Number.isFinite(structureDistance) && structureDistance > 0) {
      this.structureDistance = Math.min(NEAR_METRES * 4, Math.max(1000, structureDistance));
      this.leanStaging = true;
    } else {this.structureDistance = NEAR_METRES * 4; this.leanStaging = false;}
    const value = Number(detailDistance);
    if (!Number.isFinite(value)) return false;
    const next = Math.max(1000, Math.min(NEAR_METRES, value));
    if (next === this.detailDistance) return false;
    // A shorter range is what a display found slow is given, in the middle of its slow frames. The parts already
    // standing keep the range they were built with: a new one, even one with the same number in it, takes an entity
    // out of its batch and has the whole batch built again, for every deck and wall of every vertiport at once.
    // What is out of reach now is let go by prepareDecks, a group a frame, and is built with the new range when it
    // comes back. A longer range is asked for by a person, and its parts have to be seen from further away at once.
    const standing = next < this.detailDistance && Boolean(this.removeDeckCheck);
    this.detailDistance = next;
    this.facilityDetail?.setDetailDistance(next);
    this.deckKits?.setFar(Math.min(next, DECK_KIT_REACH_M));
    const C = this.C;
    for (const [id, entities] of this.owned) for (const entity of entities) {
      const part = String(entity.id).slice(`vertiport:${id}:`.length);
      const range = far => new C.DistanceDisplayCondition(0, far);
      // Seen from as far as ever, whatever the range of a deck.
      if (part === 'platform' || part === 'mass') continue;
      if (standing && id !== PREVIEW_ID && part !== 'name' && part !== 'marker') continue;
      if (part.startsWith('facade:') && entity.wall) entity.wall.distanceDisplayCondition = range(next * 2);
      else if (part === 'deck' && entity.polygon) entity.polygon.distanceDisplayCondition = range(next);
      else if (part === 'name' && entity.label) entity.label.distanceDisplayCondition = new C.DistanceDisplayCondition(NAME_BILLBOARD_FROM, next);
      else if (part === 'marker') {
        const far = new C.DistanceDisplayCondition(this.loadingMarkers.has(id) ? 0 : next, MARKER_FAR_METRES);
        if (entity.point) entity.point.distanceDisplayCondition = far;
        if (entity.label) entity.label.distanceDisplayCondition = far;
      } else for (const property of ['box', 'model', 'wall', 'polyline']) {
        if (entity[property]) entity[property].distanceDisplayCondition = range(Math.min(next, 3000));
      }
    }
    this.scene?.requestRender?.();
    return true;
  }
  label(position, text, {size = 14, weight = 'bold', offsetY = 0, color = '#ffffff', near = 0, far = this.detailDistance, alpha = 1} = {}) {
    const C = this.C;
    return {position, aerodtLabelSize: size, label: {text, font: this.labelFont(size, weight), fillColor: this.color(color, alpha),
      outlineColor: this.color('#06121a', .9 * alpha), outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: C.VerticalOrigin.CENTER, pixelOffset: new C.Cartesian2(0, offsetY),
      disableDepthTestDistance: 0, distanceDisplayCondition: new C.DistanceDisplayCondition(near, far),
      scaleByDistance: new C.NearFarScalar(500, 1, NEAR_METRES, .35)}};
  }
  // The painted deck for a record. Paintings are cached by what they show, not
  // by which layout object asked: a heading slider tick, a server answer with
  // the same design or a list refresh all hand back the same canvas.
  painting(record) {
    const layout = record.layout;
    // Nothing finer takes over from a preview close by (`pilotDetail` is for saved decks): it is painted in full.
    return cachedApron(layout, record.name ?? '', this.createCanvas, record.id === PREVIEW_ID ? {} : DECK_PAINT);
  }
  // Ground under the platform, sampled over a grid and every marking, then
  // reduced by the layout's ground reference: the deck clears the highest
  // point, sits at the mean, at the lowest, or at a stated altitude. The base
  // always sinks below the lowest sample.
  //
  // A sample that could not be measured is not the ellipsoid. A terrain tile
  // that fails to arrive answers nothing, and reading that nothing as a height
  // of zero put a deck forty metres under Seoul: the whole building buried,
  // with the tops of its masts showing through the ground. So when most of the
  // samples are missing, the ground the map is already showing there stands in
  // for them -- coarser than a measurement by a few metres, never wrong by the
  // height of a hill -- and the answer is marked uncertain: it is not
  // remembered, and the deck is measured again (`remeasureGrounds`).
  async resolveGround(layout) {
    const frame = layout.frame, reference = layout.ground_reference ?? 'highest';
    if (reference === 'manual' && Number.isFinite(frame.altitude_m)) {
      return {reference, top: frame.altitude_m, bottom: frame.altitude_m, min: frame.altitude_m, max: frame.altitude_m, mean: frame.altitude_m};
    }
    const points = geographicPoints(frame, groundSamplePoints(layout));
    // The edge of the plot is asked for with them. It says how the forecourt meets the street, never where the deck goes.
    const edge = rimPoints(layout);
    let heights = [], rim = null;
    try {
      const all = (await this.groundHeights([...points, ...geographicPoints(frame, edge)])) ?? [];
      heights = all.slice(0, points.length).filter(Number.isFinite);
      rim = edge.map(([x, y], index) => [x, y, all[points.length + index]]).filter(place => Number.isFinite(place[2]));
    } catch {heights = [];}
    const uncertain = heights.length * 2 < points.length;
    if (uncertain) heights = heights.concat(this.shownGround(frame, points));
    // Nothing measured and nothing on the map either (terrain not ready): the ellipsoid for now.
    if (!heights.length) return {reference, top: 0, bottom: 0, min: 0, max: 0, mean: 0, uncertain: true};
    const min = Math.min(...heights), max = Math.max(...heights), mean = heights.reduce((a, b) => a + b, 0) / heights.length;
    const top = reference === 'lowest' ? min : reference === 'mean' ? mean : max;
    return {reference, top, bottom: min, min, max, mean, ...(rim?.length > 8 ? {rim} : {}), ...(uncertain ? {uncertain: true} : {})};
  }
  // The ground the map is already showing under these points, or nothing when
  // the camera is too far from them for what it shows to be believed.
  shownGround(frame, points) {
    const eye = this.scene?.camera?.positionWC;
    if (eye) {
      const at = this.C.Cartesian3.fromDegrees(frame.longitude, frame.latitude, 0);
      if (Math.hypot(eye.x - at.x, eye.y - at.y, eye.z - at.z) > STAND_IN_REACH_M) return [];
    }
    return points.map(point => this.heightAt?.(point.longitude, point.latitude)).filter(Number.isFinite);
  }
  // The decks whose ground could not be measured, measured again when their
  // time comes. Walked on the beat the lamps use; `seconds` is that beat's
  // clock. A deck that is measured at last tells `onRemeasured`, because what
  // stands on it -- the routes into its FATOs -- was placed by the old height.
  remeasureGrounds(seconds) {
    for (const [id, entry] of this.remeasure) {
      const record = this.records.get(id);
      if (!record) {this.remeasure.delete(id); continue;}
      if (entry.due === null) {
        entry.due = seconds + Math.min(GROUND_RETRY_MAX_S, GROUND_RETRY_S * 2 ** (entry.attempts - 1));
        continue;
      }
      if (seconds < entry.due || entry.running || this.placements.has(id)) continue;
      entry.running = true;
      void this.place(id, record).catch(() => {}).then(() => {
        entry.running = false;
        const ground = this.grounds.get(id);
        if (this.records.get(id) === record && ground && !ground.uncertain && !this.remeasure.has(id)) this.onRemeasured(id);
      });
    }
    return this.remeasure.size;
  }
  // Heights and world positions for a layout over ground {top, bottom}.
  geometryState(layout, ground) {
    const thickness = Math.max(0, Number(layout.platform?.height_m) || 0);
    const top = ground.top + thickness, base = ground.bottom - Math.max(3, thickness);
    return {top, base, ground, surface: top + 0.02, world: layoutToWorld(this.C, layout, top)};
  }
  // Following: `dynamic` wraps every value in a callback so a moved pose is
  // picked up each frame without rebuilding the entities.
  platformDrawings(id,record,state){
    const C=this.C,within=far=>new C.DistanceDisplayCondition(0,far);
    const descriptions=[],prefix=`vertiport:${id}:`;
    const fade=this.dimmed.has(id)?DIM_ALPHA:1;
    const tint = fade < 1 ? {color: this.color('#ffffff', fade), transparent: true} : {};
    if (state.world.outline.length >= 3) {
      const facade = this.facade(record.layout, shellOf(record.layout));
      const massing = massingOf(record.layout), plan = massing?.plan;
      // How far below the deck the clad wall stops: nothing for a plain
      // platform, the glazed storey and the slab for a building.
      const crown = plan ? plan.height_m - plan.wall_top_m : 0;
      const open = this.terminals.rooms.get(id)?.ready === true;
      const cladding = plan ? localToWorld(C, record.layout.frame, massing.shell.cladding, state.top) : state.world.cladding;
      if (plan) {
        // The deck is a slab of its own, oversailing the building: the edge
        // beam here, the storeys under it in the mesh the base carries.
        descriptions.push({id: prefix + 'platform', polygon: {hierarchy: new C.PolygonHierarchy(state.world.outline),
          height: state.top - plan.slab_m, extrudedHeight: state.top, closeTop: false,
          material: this.color(massingColour(plan.profile, 'fascia'), fade),
          outline: true, outlineColor: this.color(PLATFORM_EDGE, fade * .43), outlineWidth: 1,
          distanceDisplayCondition: within(NEAR_METRES * 4)}});
        // Its top is concrete from the start. The painted deck comes over it when its picture is there; until then the
        // pale tone of the edge lay under the aircraft like a white sheet, for seconds after a jump (2026-12-30).
        descriptions.push({id: prefix + 'deck-plain', polygon: {hierarchy: new C.PolygonHierarchy(state.world.outline),
          height: state.top, material: this.color(PAINT.deck, fade), distanceDisplayCondition: within(NEAR_METRES * 4)}});
        // The mass of the body, from below the lowest ground to the floor of
        // the glazed storey. Above ground the cladding and the base cover it;
        // what stays visible is the part of a slope they do not reach.
        descriptions.push({id: prefix + 'mass', polygon: {
          hierarchy: new C.PolygonHierarchy(localToWorld(C, record.layout.frame, plan.mass, state.top)),
          height: state.base, extrudedHeight: state.top - crown - (open ? STOREY_OPEN_M : 0), material: this.color(facade.foundation, fade),
          distanceDisplayCondition: within(NEAR_METRES * 4)}});
      } else {
      // The mass: the rounded footprint from below the lowest ground to the
      // deck. Above ground the cladding covers it; what stays visible is the
      // part of a slope the cladding does not reach.
      descriptions.push({id: prefix + 'platform', polygon: {hierarchy: new C.PolygonHierarchy(state.world.outline), height: state.base,
        extrudedHeight: state.top, material: this.color(facade.foundation, fade),
        outline: true, outlineColor: this.color(PLATFORM_EDGE, fade * .43), outlineWidth: 1,
        distanceDisplayCondition: within(NEAR_METRES * 4)}});
      }
      // Polygon outline width is clamped to one pixel on many Windows GPUs.
      // A polyline gives hover and selection a reliable screen-space border.
      descriptions.push({id: prefix + 'selection-edge', polyline: {
        positions: [...state.world.outline, state.world.outline[0]], width: 3,
        material: this.color(HOVER_COLOR, 1), show: false, arcType: C.ArcType?.NONE,
        distanceDisplayCondition: within(this.detailDistance)}});
      if (cladding.length >= 3) {
        const head = state.top - crown, foot = head - facade.height;
        facade.elevations.forEach((span, index) => {
          const positions = span.indices.map(at => cladding[at]);
          descriptions.push({id: `${prefix}facade:${index}`, wall: {positions,
            minimumHeights: positions.map(() => foot), maximumHeights: positions.map(() => head),
            material: this.picture(span.canvas, tint, state.world.origin, new C.Cartesian2(1, 1),
              wallMeasures(facade.profile, plan?.relief, span, facade.height, plan ? {over: plan.over_m, up: crown - plan.slab_m} : {})),
            distanceDisplayCondition: within(this.detailDistance * 2)}});
        });
      }
      // The building entrance and its forecourt share a batched ground mesh.
      if (this.bases) {
        const mesh = baseSource(record.layout, open, this.plotOf(id, state.ground))?.build;
        const frame = record.layout.frame;
        this.bases.set(id, mesh ? {
          // Not the height: a deck whose ground is measured again is moved with everything on it, not built again.
          mesh, key: `${fade}`,
          matrix: C.Transforms.eastNorthUpToFixedFrame(
            C.Cartesian3.fromDegrees(frame.longitude, frame.latitude, state.top - (Number(record.layout.platform?.height_m) || 0)),
            undefined, new C.Matrix4()),
          far: this.detailDistance * 2, fade,
        } : {mesh: null, matrix: null, far: 0});
      }
    }
    return descriptions;
  }
  build(id, record, ground, stood = null) {
    const C = this.C;
    const fixed = this.geometryState(record.layout, ground);
    const S = () => fixed;
    const val = fn => fn();
    const state = S();
    const descriptions = [];
    const prefix = `vertiport:${id}:`;
    // Faint while this vertiport is being edited: the paint keeps its colours
    // and loses its weight, so the preview beside it is the solid one.
    const fade = this.dimmed.has(id) ? DIM_ALPHA : 1;
    if (state.world.outline.length >= 3) {
      if (id !== PREVIEW_ID && fade === 1) this.pilotDetail?.set(id, record, shellOf(record.layout), state.top);
    }
    // The lamps: placed on the deck this vertiport actually came out at, in
    // one point collection rather than as entities, because a lit field is
    // thousands of them.
    if (this.lights) {
      const lamps = lampsOf(record.layout);
      this.lights.set(id, record.layout,
        lamps.length ? localToWorld(C, record.layout.frame,
          lamps.map(lamp => [...lamp.point, elevationOf(lamp.kind)]), state.surface) : [],
        state.surface, id===PREVIEW_ID ? null : shellOf(record.layout)?.points);
    }
    descriptions.push(...this.stageDeck(id,record,state,stood));
    if (record.name) {
      // Close up the painted name reads on the deck; further out a billboard takes over, then the marker.
      descriptions.push({id: prefix + 'name', ...this.label(val(() => this.raise(S().world.origin, 1)), record.name, {size: 13, offsetY: -34, color: NAME_COLOR, near: NAME_BILLBOARD_FROM, alpha: fade})});
      const far = new C.DistanceDisplayCondition(this.detailDistance, MARKER_FAR_METRES);
      descriptions.push({id: prefix + 'marker', position: val(() => this.raise(S().world.origin, 2)), aerodtLabelSize: MARKER_LABEL_SIZE,
        point: {pixelSize: 9, color: this.color(MARKER_COLOR, fade), outlineColor: this.color('#06121a', .9 * fade), outlineWidth: 2,
          disableDepthTestDistance: 0, distanceDisplayCondition: far},
        label: {text: record.name, font: this.labelFont(MARKER_LABEL_SIZE), fillColor: this.color('#e6fbff', fade), outlineColor: this.color('#06121a', .9 * fade),
          outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE, verticalOrigin: C.VerticalOrigin.BOTTOM, pixelOffset: new C.Cartesian2(0, -10),
          disableDepthTestDistance: 0, distanceDisplayCondition: far}});
    }
    return descriptions;
  }
  // Cesium still allocates the texture of every polygon outside its
  // distanceDisplayCondition. Heights and ground references, lamps and
  // names stay in the map. The outer walls and close deck have different
  // reach, so each is admitted and retired at its own distance.
  // Use a margin for the bounding sphere and a wider one when leaving.
  deckDistance(entry){
    const scene=this.scene,eye=scene?.camera?.positionWC;
    if(!eye||(this.C.SceneMode&&scene.mode!==this.C.SceneMode.SCENE3D))return 0;
    const p=entry.state.world.origin;
    return Math.hypot(eye.x-p.x,eye.y-p.y,eye.z-p.z)-entry.radius;
  }
  // `stood`: what was drawn of this vertiport until now, where one is replaced. It comes back in the same frame, so
  // that nothing blinks; one that is new waits for its turn.
  stageDeck(id,record,state,stood=null){
    if(id===PREVIEW_ID||!this.removeDeckCheck)
      return [...this.platformDrawings(id,record,state),...this.deckDrawings(id,record,state)];
    const p=state.world.origin;
    let radius=0;
    for(const q of state.world.outline)radius=Math.max(radius,Math.hypot(q.x-p.x,q.y-p.y,q.z-p.z));
    const entry={state,record,radius,deck:null,structure:null};
    this.deckDetails.set(id,entry);
    const distance=this.deckDistance(entry),now=group=>!this.paced||Boolean(stood?.[group]);
    const visible=[];
    if(now('structure')&&distance<=this.structureDistance+this.stagingMargin(this.structureDistance,2000))visible.push(...this.loadParts(id,entry,'structure'));
    if(now('deck')&&distance<=this.detailDistance+this.stagingMargin(this.detailDistance,1000))visible.push(...this.loadParts(id,entry,'deck'));
    return visible;
  }
  loadParts(id,entry,group){
    const parts=group==='structure'?this.platformDrawings(id,entry.record,entry.state):
      this.deckDrawings(id,entry.record,entry.state);
    entry[group]=new Set(parts.map(part=>part.id));
    return parts;
  }
  // The lead in which parts are prepared before their range and the slack before they are let go. Where parts
  // are kept only close by (leanStaging), both shrink with the range so the slack does not undo it.
  stagingMargin(limit,metres){return this.leanStaging?Math.min(metres,limit*(metres>2000?.5:.25)):metres;}
  stageParts(id,entry,group){
    this.entities.suspendEvents?.();
    try{this.add(id,this.loadParts(id,entry,group),true);}
    finally{this.entities.resumeEvents?.();}
    this.scene.requestRender?.();
  }
  releaseParts(id,entry,group){
    this.entities.suspendEvents?.();
    try{
      if(group==='structure')this.bases?.clear(id);
      else {this.facilityDetail?.clearPort(id); this.deckKits?.clear(id);}
      const keep=[];
      for(const e of this.owned.get(id))if(entry[group].has(e.id))this.entities.remove(e);else keep.push(e);
      this.owned.set(id,keep);
      entry[group]=null;
      this.revision++;
    }finally{this.entities.resumeEvents?.();}
  }
  prepareDecks(){
    if(!this.visible)return;
    // A jump from the regional map into the cockpit crosses many LOD radii
    // in one tick. Reserve the first upload for the actual site below us.
    // Never queue old records or destinations across a camera move.
    const frame=this.scene.frameState?.frameNumber;
    if(Number.isFinite(frame)&&this.lastDeckFrame===frame)return;
    const structureLimit=this.structureDistance,deckLimit=this.detailDistance,margin=(limit,metres)=>this.stagingMargin(limit,metres);
    const wanting=[],leaving=[];
    for(const [id,entry] of this.deckDetails){
      if(!this.owned.has(id))continue;
      const d=this.deckDistance(entry);
      if(entry.structure&&d>structureLimit+margin(structureLimit,6500))leaving.push({id,entry,group:'structure',metres:d-structureLimit});
      if(entry.deck&&d>deckLimit+margin(deckLimit,3500))leaving.push({id,entry,group:'deck',metres:d-deckLimit});
      const structure=!entry.structure&&d<=structureLimit+margin(structureLimit,2000);
      const deck=!entry.deck&&d<=deckLimit+margin(deckLimit,1000);
      if(structure||deck)wanting.push({id,entry,metres:d,structure,deck});
    }
    this.decksPending=wanting.length+(this.bases?.pending??0)+(this.deckKits?.pending??0);
    // A frame that lets something go does not build as well.
    if(this.releaseLeft(leaving,wanting.length>0)&&this.paced&&!this.covered){this.lastDeckFrame=frame;return;}
    if(!wanting.length)return;
    wanting.sort((a,b)=>a.metres-b.metres);
    const stage=(port,group)=>{
      this.lastDeckFrame=frame;
      // This is the engine's own frame: a fault that leaves it stops the whole map for good. A part that cannot be
      // drawn (no canvas to be had on a phone) is left out until the camera comes back to it, and the others go on.
      try{this.stageParts(port.id,port.entry,group);}
      catch(error){port.entry[group]??=new Set();console.warn('Vertiport part left out',port.id,group,error);}
    };
    if(!this.paced||this.covered){
      const until=performance.now()+(this.covered?COVERED_STAGING_MS:0);
      for(const port of wanting){
        if(port.structure)stage(port,'structure');
        if(port.deck)stage(port,'deck');
        if(!(performance.now()<until))return;
      }
      return;
    }
    // Watched: one group of one vertiport in a frame, the nearest first, its walls before its deck. A deck comes up
    // when its picture is there; until then the frame goes to the next in line.
    let asked=false;
    for(const port of wanting){
      if(port.structure){stage(port,'structure');return;}
      if(this.aprons.ready(port.entry.record.layout,port.entry.record.name??'',DECK_PAINT,!asked)){stage(port,'deck');return;}
      asked=true;
    }
  }
  // What is out of range is not drawn, so letting it go is only a matter of memory. All of it in the frame in which a
  // camera leaves for another aircraft was 80 to 100 ms of taking entities out of the engine's lists (measured
  // 2026-12-28). Watched, the farthest goes first, one at a time and not while something nearer is still to be put up.
  // Answers whether anything went.
  releaseLeft(leaving,busy){
    if(!leaving.length){this.releaseAfter=undefined;return false;}
    // As for a part that is put up: a fault must not leave the engine's own frame, nor come again in the next one.
    const letGo=({id,entry,group})=>{
      try{this.releaseParts(id,entry,group);}
      catch(error){entry[group]=null;console.warn('Vertiport part not let go cleanly',id,group,error);}
    };
    if(!this.paced||this.covered){this.releaseAfter=undefined;leaving.forEach(letGo);return true;}
    const now=performance.now();
    // Interactive cuts use the live budget (covered=false) while the scene
    // holds the last picture. Measure from the first part out of range.
    // Keep the original deadline if another cut arrives or the picture fades.
    if(this.scene.aerodtCovered)this.releaseAfter??=now+SWITCH_GRACE_MS;
    if(leaving.length<=this.cutReuseLimit&&now<(this.releaseAfter??-Infinity))return false;
    if(now-(this.lastRelease??-Infinity)<(busy?RELEASE_BUSY_MS:RELEASE_MS))return false;
    this.lastRelease=now;
    letGo(leaving.reduce((a,b)=>b.metres>a.metres?b:a));
    return true;
  }
  // These entities stop at the detail distance or earlier. Ground, deck
  // reference, base, marker, lights and terminal have independent lifetimes.
  deckDrawings(id,record,state){
    const C=this.C,descriptions=[],prefix=`vertiport:${id}:`;
    const fade=this.dimmed.has(id)?DIM_ALPHA:1;
    const tint=fade<1?{color:this.color('#ffffff',fade),transparent:true}:{};
    const within=far=>new C.DistanceDisplayCondition(0,far);
    if(state.world.outline.length>=3){
      const painted = this.painting(record);
      if (painted) {
        // The deck texture maps onto the platform rectangle the paint was made
        // in, so the rounded outline carries it corner for corner.
        const corners = state.world.texture.map(([s, t]) => new C.Cartesian2(s, t));
        descriptions.push({id: prefix + 'deck', polygon: {shadows:C.ShadowMode?.RECEIVE_ONLY,hierarchy: new C.PolygonHierarchy(state.world.outline), height: state.surface,
          material: this.picture(painted.canvas, tint, state.world.origin), textureCoordinates: new C.PolygonHierarchy(corners),
          distanceDisplayCondition: within(this.detailDistance)}});
      }
    }
    const boxes = chargerBoxes(record.layout, 0.02), furniture = deckFurniture(record.layout), kits = this.deckKits;
    if (kits) {
      const {layout} = record, {frame} = layout;
      kits.set(id, () => deckKitOf(layout, prefix), {layout, fade, now: !this.paced || kits.has(id), job: {part: 'kit', layout, prefix}, far: Math.min(this.detailDistance, DECK_KIT_REACH_M),
        matrix: C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(frame.longitude, frame.latitude, state.top), undefined, new C.Matrix4())});
    }
    if (boxes) {
      // Small square buildings standing on the deck beside their stands; the
      // layout already chose the side that keeps them off the taxiway.
      const positions = localToWorld(C, record.layout.frame, boxes.centres, state.top + boxes.lift);
      record.layout.chargers.forEach((charger, index) => {
        const position = positions[index];
        const orientation=C.Transforms.headingPitchRollQuaternion(position,new C.HeadingPitchRoll(C.Math.toRadians(boxes.headings[index]),0,0));
        const size=[boxes.side,boxes.side,boxes.height];
        if(kits){descriptions.push({id:`${prefix}charger:${charger.id}`,position,orientation,aerodtFacility:{kind:'charger',size,fade,standIn:id}});return;}
        descriptions.push({id:`${prefix}charger:${charger.id}`,position,orientation,
          box:{dimensions:new C.Cartesian3(boxes.side*.84,boxes.side*.84,boxes.height*.9),
            material:this.color('#8aa9b1',.82*fade),outline:true,outlineColor:this.color('#344c56',fade),
            distanceDisplayCondition:within(Math.min(this.detailDistance,3000))},
          aerodtFacility:{kind:'charger',size,fade}});
      });
    }
    // The people side: edge protection right round the deck, and the shelter
    // people come out of beside each stand's cabinet.
    if (furniture) {
      const heading = C.Math.toRadians(furniture.heading);
      if (furniture.barrier && !kits) {
        const {height, runs} = furniture.barrier;
        runs.forEach((run, index) => {
          const positions = localToWorld(C, record.layout.frame, run, state.top);
          descriptions.push({id: `${prefix}barrier:${index}`, wall: {positions,
            minimumHeights: positions.map(() => state.top + 0.02),
            maximumHeights: positions.map(() => state.top + height - 0.08),
            material: this.color(BARRIER_GLASS, 0.42 * fade),
            outline: true, outlineColor: this.color(BARRIER_RAIL, 0.9 * fade), outlineWidth: 1,
            distanceDisplayCondition: within(Math.min(this.detailDistance, 3000))}});
          // The rail along the top is what makes a glazed balustrade read as
          // something solid rather than a tinted pane floating on a deck.
          descriptions.push({id: `${prefix}barrier-rail:${index}`, polyline: {
            positions: localToWorld(C, record.layout.frame, run, state.top + height),
            width: 2.5, arcType: C.ArcType?.NONE, material: this.color(BARRIER_RAIL, fade),
            distanceDisplayCondition: within(Math.min(this.detailDistance, 3000))}});
        });
      }
      for (const point of furniture.boarding) {
        const [position] = localToWorld(C, record.layout.frame, [point.centre], state.top + point.height / 2 + 0.02);
        // A lounge's long side lies along its own bearing (east is a bearing of 90); a bare core turns with the deck.
        const turn=point.kind==='lounge'?C.Math.toRadians(point.bearing-90):heading;
        const orientation=C.Transforms.headingPitchRollQuaternion(position,new C.HeadingPitchRoll(turn,0,0));
        const facility={kind:point.kind==='lounge'?(point.party?'party':'lounge'):'boarding',size:[point.size[0],point.size[1],point.height],fade};
        if(kits&&point.kind==='lounge'){descriptions.push({id:`${prefix}boarding:${point.id}`,position,orientation,aerodtFacility:{...facility,standIn:id}});continue;}
        descriptions.push({id:`${prefix}boarding:${point.id}`,position,orientation,
          box:{dimensions:new C.Cartesian3(point.size[0]*.95,point.size[1]*.95,point.height*.78),
            material:this.color('#a9b9b2',.58*fade),outline:true,outlineColor:this.color('#567171',fade),
            distanceDisplayCondition:within(Math.min(this.detailDistance,3000))},
          aerodtFacility:facility});
      }
    }
    return descriptions;
  }
  add(id, descriptions, append=false) {
    // `revision` counts every change to what is drawn (see RouteLayer.add).
    this.revision = (this.revision ?? 0) + 1;
    const facilities=[];
    const created = descriptions.flatMap(description => {
      const {aerodtFacility,...drawing}=description;
      const facility=fallback=>facilities.push({id:drawing.id,kind:aerodtFacility.kind,position:drawing.position,
        orientation:drawing.orientation,size:aerodtFacility.size,fade:aerodtFacility.fade,standIn:Boolean(aerodtFacility.standIn),fallback});
      // What the deck kit already draws for the far view has no box of its own: the piece in the kit comes and goes.
      if(aerodtFacility?.standIn){facility(this.deckKits.standIn(aerodtFacility.standIn,drawing.id));return [];}
      // A common nameplate across measured, pending and moving sites. Keep
      // the dark border on the pin itself, clear of bright satellite imagery.
      if (drawing.label && /:(marker|name)$/.test(drawing.id)) {
        const C = this.C;
        Object.assign(drawing.label, {
          showBackground: true, backgroundColor: this.color('#081d2b', .82),
          backgroundPadding: new C.Cartesian2(6, 3),
          style: C.LabelStyle.FILL ?? C.LabelStyle.FILL_AND_OUTLINE
        });
      }
      const entity = this.entities.add(drawing);
      entity.show = this.visible;
      if(entity.label)entity.label.show=this.labelsVisible!==false;
      if(aerodtFacility)facility(entity);
      return entity;
    });
    if(append)this.owned.get(id).push(...created);
    else{
      this.owned.set(id, created);
      this.annotations.set(id,created.filter(entity=>entity.label||entity.point));
    }
    // Appending just the walls must not evict an installed deck.
    if(!append||facilities.length)this.facilityDetail?.setPort(id,facilities);
    const pin = id !== PREVIEW_ID && descriptions.find(description => description.id === `vertiport:${id}:marker`);
    if (Number.isFinite(pin?.position?.x)) {
      this.jewels?.set(id, pin.position);
      if (this.records.get(id)?.name) this.names?.set(id, pin.position);
    }
    // A vertiport rebuilt while the pointer is on it keeps its bright edge.
    if (this.jewels || this.hovered === id || this.selected === id || this.scopeMarkers?.has(id) || this.flightEndpoints || (id === PREVIEW_ID && this.selected)) this.applyHighlight(id);
    else if (this.titleOf && !append) this.retitle(id);
    if (id === PREVIEW_ID && this.selected) this.applyHighlight(this.selected);
  }
  rebuild(id, record, ground) {
    // Batch each phase separately: Cesium's EntityCollection cancels a removal
    // followed by an addition with the same id inside one suspended transaction.
    // That leaves visualizers bound to the discarded entity (or pending marker).
    // Two notifications retain batching without losing replacement identities.
    const stood = this.deckDetails.get(id);
    this.entities.suspendEvents?.();
    try {
      this.remove(id, {keepRecord: true, keepBase: true});
    } finally {
      this.entities.resumeEvents?.();
    }
    this.entities.suspendEvents?.();
    try {this.add(id, this.build(id, record, ground, stood));}
    finally {this.entities.resumeEvents?.();}
    // The building's base was left standing to be moved (BaseStructures.set). Not where its walls stay down this time.
    if (this.deckDetails.has(id) && !this.deckDetails.get(id).structure) this.bases?.clear(id);
    if (this.deckDetails.has(id) && !this.deckDetails.get(id).deck) this.deckKits?.clear(id);
  }
  // A preview at a cursor pose {latitude, longitude, height}. The deck sits on
  // the highest ground under the whole footprint (measured from loaded tiles),
  // so it is never buried, and later poses only move the transform.
  follow(layout, name = '', pose) {
    const record = {id: PREVIEW_ID, name, layout};
    this.versions.set(PREVIEW_ID, (this.versions.get(PREVIEW_ID) ?? 0) + 1);
    this.records.set(PREVIEW_ID, record);
    this.remove(PREVIEW_ID, {keepRecord: true});
    // A follow that replaces a follow has to take the previous primitives with
    // it: leaving them behind is what left an older deck standing on the map
    // every time the design or the heading changed mid-placement.
    this.clearFollow();
    const painted = this.painting(record);
    const shell = shellOf(layout);
    this.following = layout;
    this.followPreview = painted && shell && this.scene?.primitives
      ? new FollowPreview(this.C, this.scene, layout, shell, painted,
        elevationAtlas(this.facade(layout, shell).elevations, this.createCanvas), DeckKits.able(this.C, this.scene) ? null : this.cabinets(), this.visible) : null;
    this.add(PREVIEW_ID, this.followLabels(PREVIEW_ID, record));
    this.moveFollow(pose);
    // A following preview is measured too, so the panel can show the ground
    // under it while it is being placed, not only once it is placed.
    const ground = followGround(layout, pose, this.heightAt);
    this.onPlaced(PREVIEW_ID, {reference: ground.reference, top: ground.top + Math.max(0, Number(layout.platform?.height_m) || 0),
      min: ground.min, max: ground.max, mean: ground.mean});
    return Promise.resolve();
  }
  moveFollow(pose) {
    if (!this.following) return;
    const ground = followGround(this.following, pose, this.heightAt);
    this.followState = this.geometryState(this.posed(this.following, pose), ground);
    this.followPreview?.update(pose, ground);
    this.scene?.requestRender?.();
  }
  // A following preview keeps only its two labels as entities: cheap, and they
  // read the pose each frame without rebuilding any geometry.
  followLabels(id, record) {
    if (!record.name) return [];
    const C = this.C, prefix = `vertiport:${id}:`;
    const origin = up => new C.CallbackProperty(() => this.raise(this.followState.world.origin, up), false);
    const far = new C.DistanceDisplayCondition(this.detailDistance, MARKER_FAR_METRES);
    return [
      {id: prefix + 'name', ...this.label(origin(1), record.name, {size: 13, offsetY: -34, color: '#c9f2fa', near: NAME_BILLBOARD_FROM})},
      {id: prefix + 'marker', position: origin(2), aerodtLabelSize: MARKER_LABEL_SIZE,
        point: {pixelSize: 9, color: this.color(MARKER_COLOR, 1), outlineColor: this.color('#06121a', .9), outlineWidth: 2,
          disableDepthTestDistance: 0, distanceDisplayCondition: far},
        label: {text: record.name, font: this.labelFont(MARKER_LABEL_SIZE), fillColor: this.color('#e6fbff', 1), outlineColor: this.color('#06121a', .9),
          outlineWidth: 3, style: C.LabelStyle.FILL_AND_OUTLINE, verticalOrigin: C.VerticalOrigin.BOTTOM, pixelOffset: new C.Cartesian2(0, -10),
          disableDepthTestDistance: 0, distanceDisplayCondition: far}}];
  }
  posed(layout, pose) {return {...layout, frame: {...layout.frame, latitude: pose.latitude, longitude: pose.longitude}};}
  clearFollow() {
    this.followPreview?.destroy();
    this.followPreview = null; this.following = null; this.followState = null;
  }
  pendingMarker(id, record) {
    const C = this.C, frame = record.layout.frame;
    const sampled = this.heightAt?.(frame.longitude, frame.latitude);
    const height = Number.isFinite(sampled) ? sampled : 0;
    const position = C.Cartesian3.fromDegrees(frame.longitude, frame.latitude, height);
    return [{id: `vertiport:${id}:marker`, position,
      point: {pixelSize: 9, color: this.color(MARKER_COLOR, 1), outlineColor: this.color('#06121a', .9), outlineWidth: 2,
        heightReference: C.HeightReference?.CLAMP_TO_GROUND, disableDepthTestDistance: 0,
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, MARKER_FAR_METRES)},
      ...this.label(position, record.name ?? '', {size: MARKER_LABEL_SIZE, offsetY: -18, color: NAME_COLOR, far: MARKER_FAR_METRES})}];
  }
  // Only a lightweight marker appears before terrain resolves. It never
  // reports a guessed deck height to flight contact/presentation code.
  async place(id, record) {
    const version = (this.versions.get(id) ?? 0) + 1;
    this.versions.set(id, version);
    this.records.set(id, record);
    const key = this.groundKey(record.layout.frame) + '|' + (record.layout.ground_reference ?? 'highest');
    const cached = this.groundCache.get(key);
    const settle = ground => {
      if (id === PREVIEW_ID) this.clearFollow();
      this.loadingMarkers.delete(id);
      this.grounds.set(id, ground);
      this.built.set(id, record); this.groundKeys.set(id, key);
      this.rebuild(id, record, ground);
      const thickness = Math.max(0, Number(record.layout.platform?.height_m) || 0);
      this.onPlaced(id, {reference: ground.reference, top: ground.top + thickness, min: ground.min, max: ground.max, mean: ground.mean});
    };
    if (cached) settle(cached);
    else if (!this.owned.has(id)) {
      this.loadingMarkers.add(id);
      this.add(id, this.pendingMarker(id, record));
    }
    const measured = await this.resolveGround(record.layout);
    if (this.versions.get(id) !== version || this.records.get(id) !== record) return;
    if (!measured.uncertain) this.groundCache.set(key, measured);
    // A measurement that failed does not unseat one that succeeded at this
    // very place: the deck stays where it was measured to be.
    const standing = this.grounds.get(id);
    const held = measured.uncertain && standing && !standing.uncertain && this.groundKeys.get(id) === key;
    const ground = held ? standing : measured;
    // Ground that could not be measured is asked for again; ground that was is
    // the end of it. A preview is not asked again: it is measured afresh
    // wherever it is put down. Nor is a deck whose measurement is remembered.
    if (measured.uncertain && !cached && id !== PREVIEW_ID) {
      this.remeasure.set(id, {attempts: (this.remeasure.get(id)?.attempts ?? 0) + 1, due: null, running: false});
    } else this.remeasure.delete(id);
    // An answer that says what the building already stands on changes nothing
    // on the map: a guess asked about again every half minute is not rebuilt
    // every half minute.
    const same = standing && this.built.get(id) === record && this.owned.has(id) && standing.top === ground.top
      && standing.bottom === ground.bottom && Boolean(standing.uncertain) === Boolean(ground.uncertain);
    if (!same && (!cached || cached.top !== ground.top || cached.bottom !== ground.bottom)) settle(ground);
  }
  // The deck height of a placed vertiport, for whatever stands on it; null until placed.
  contactDecks() {
    const decks=[];
    for(const [id,record] of this.records){
      const height=this.deckTop(id),shell=shellOf(record.layout);
      if(!Number.isFinite(height)||!shell)continue;
      const outline=localToWorld(this.C,record.layout.frame,shell.points,height).map(p=>{
        const c=this.C.Cartographic.fromCartesian(p);
        return [this.C.Math.toDegrees(c.longitude),this.C.Math.toDegrees(c.latitude)];
      });
      decks.push({id,height_m:height,outline});
    }
    return decks;
  }
  // Every surface a person may stand on here, and every way between them.
  //
  // The deck is the one the aircraft lands on -- the same polygon as
  // `contactDecks`, so a pilot can only walk where their aircraft could have
  // stood. Under it is the terminal storey the layout derives, and the stair
  // cores are the structures already standing beside each charger. A level is
  // carried because the two floors are the same longitude and latitude: which
  // one you are on is a fact about the person, not about the point.
  walkWorld() {
    const C=this.C,surfaces=[],links=[],blocks=[];
    for(const [id,record] of this.records){
      const deckTop=this.deckTop(id),shell=shellOf(record.layout);
      if(!Number.isFinite(deckTop)||!shell)continue;
      const frame=record.layout.frame;
      const ring=(points,height)=>localToWorld(C,frame,points,height).map(point=>{
        const at=C.Cartographic.fromCartesian(point);
        return [C.Math.toDegrees(at.longitude),C.Math.toDegrees(at.latitude)];
      });
      const place=(point,height)=>{const [lon,lat]=ring([point],height)[0];return {longitude:lon,latitude:lat};};
      surfaces.push({id,level:0,height_m:deckTop,outline:ring(shell.points,deckTop)});
      const terminal=record.layout.terminal;
      if(!Array.isArray(terminal?.outline_m)||terminal.outline_m.length<3)continue;
      const floor=deckTop-(Number(terminal.floor_drop_m)||0);
      surfaces.push({id:`${id}:terminal`,level:-1,height_m:floor,outline:ring(terminal.outline_m,floor)});
      // The fit-out is solid where it stands: shops, benches, the screening
      // wall. The cores are deliberately not in here -- they are the way
      // between floors, and a walker has to be able to step into one.
      (terminal.plan?.blocks_m??[]).forEach((outline,index)=>{
        if(!Array.isArray(outline)||outline.length<3)return;
        blocks.push({id:`${id}:block:${index}`,level:-1,outline:ring(outline,floor)});
      });
      interiorBlocks(record.layout).forEach((outline,index)=>
        blocks.push({id:`${id}:fitting:${index}`,level:-1,outline:ring(outline,floor)}));
      for(const core of terminal.cores??[]){
        if(!Array.isArray(core?.center_m)||!Array.isArray(core?.size_m))continue;
        // A square of the door's longer side, square to east and north. The
        // footprint is a turned rectangle, but this is a threshold rather than
        // a wall: slightly generous is a door nobody can miss, and the extra
        // is under a metre on one axis.
        const half=Math.max(core.size_m[0],core.size_m[1])/2;
        const foot=[[-half,-half],[half,-half],[half,half],[-half,half]]
          .map(([x,y])=>[core.center_m[0]+x,core.center_m[1]+y]);
        links.push({id:`${id}:${core.id}:down`,from:0,to:-1,core:core.id,gate:core.gate,
          outline:ring(foot,deckTop),exit:place(core.landing_m??core.center_m,floor)});
        links.push({id:`${id}:${core.id}:up`,from:-1,to:0,core:core.id,gate:core.gate,
          outline:ring(foot,floor),exit:place(core.deck_exit_m??core.center_m,deckTop)});
      }
    }
    return {surfaces,links,blocks};
  }
  deckTop(id) {
    const record = this.records.get(id), ground = this.grounds.get(id);
    // Per-frame registration must not rebuild every outline, FATO and gate
    // merely to retrieve one scalar height.
    return record && ground ? ground.top+Math.max(0,Number(record.layout.platform?.height_m)||0) : null;
  }
  // Only a change to this deck can invalidate a selected aircraft's converted
  // track. A new placement changes the version; a later terrain sample changes
  // the top without starting another placement.
  surfaceVersion(id) {
    return `${this.versions.get(id) ?? 0}:${this.deckTop(id) ?? 'unplaced'}`;
  }
  // Where the cabinet a charging connection names (or the stand it is at) stands, for the cable that
  // leaves it: its centre, the height of its cable track (mid-height, in the
  // displayed deck's frame), its footprint side and the heading it is turned
  // to. Null for a cabinet this layer has not placed.
  chargerCabinet(connection) {
    const record = this.records.get(connection?.vertiport_id);
    const charger = record?.layout?.chargers?.find(item => connection?.charger_id ? item.id === connection.charger_id : item.gate === connection?.gate);
    const boxes = charger && chargerBoxes(record.layout, 0.02);
    const top = boxes ? this.deckTop(connection.vertiport_id) : null;
    const centre = charger?.center_m;
    if (!boxes || !Number.isFinite(top) || !Array.isArray(centre) || !centre.slice(0, 2).every(Number.isFinite)) return null;
    // The same east-north-up placement the cabinet model itself gets (the flat
    // metres-per-degree shortcut drifts by decimetres 80 m from the frame).
    let [{longitude, latitude}] = geographicPoints(record.layout.frame, [centre]);
    if (this.C.Cartographic?.fromCartesian && this.C.Transforms?.eastNorthUpToFixedFrame) {
      const carto = this.C.Cartographic.fromCartesian(localToWorld(this.C, record.layout.frame, [centre], 0)[0]);
      if (carto) {longitude = carto.longitude * 180 / Math.PI; latitude = carto.latitude * 180 / Math.PI;}
    }
    return {longitude, latitude, altitude: top + boxes.lift, side: boxes.side, height: boxes.height,
      heading_deg: boxes.headings[record.layout.chargers.indexOf(charger)], outlet_m: CHARGER_OUTLET_M * boxes.side / CHARGER_M[0]};
  }
  surfaceOffset(reference,position) {
    if(!reference)return 0;
    return deckSurfaceOffset(this.records.get(reference.vertiport_id)?.layout,
      this.deckTop(reference.vertiport_id),reference.altitude_m,position,reference.replay_radius_m);
  }
  // The map shows exactly the saved list; anything not in it is removed.
  show(records, onProgress) {
    const keep = new Set(records.map(record => record.id));
    // How many decks this list actually placed, changed or took away, so the
    // caller knows whether anything standing on them needs redrawing.
    let changed = 0;
    for (const id of [...this.records.keys()]) if (id !== PREVIEW_ID && !keep.has(id)) {this.remove(id); changed++;}
    const placements = records.filter(record => record.layout).map(record => {
      const id = record.id;
      // API list refreshes return fresh objects. Compare display content, not
      // identity, so an unchanged deck does not repaint/re-upload or resample.
      const signature = JSON.stringify([record.name ?? '', record.layout]);
      const pending = this.placements.get(id);
      if (pending?.signature === signature) {changed++; return pending.promise;}
      if (this.recordSignatures.get(id) === signature && this.owned.has(id)
          && this.grounds.has(id) && !this.grounds.get(id).uncertain) return Promise.resolve();
      changed++;
      this.recordSignatures.set(id, signature);
      const placement = {signature, promise: this.place(id, record)};
      this.placements.set(id, placement);
      return placement.promise.finally(() => {
        if (this.placements.get(id) === placement) this.placements.delete(id);
      });
    });
    this.showChanged = changed;
    if (!onProgress) return Promise.all(placements);
    let done = 0;
    return Promise.all(placements.map(placement => placement.then(value => {
      onProgress(++done, placements.length);
      return value;
    })));
  }
  preview(layout, name = '') {
    if (!layout) {this.remove(PREVIEW_ID); return Promise.resolve();}
    return this.place(PREVIEW_ID, {id: PREVIEW_ID, name, layout});
  }
  setLabelsVisible(value) {
    this.labelsVisible = Boolean(value);
    for (const [id,entities] of this.owned) for (const entity of entities) {
      if (entity.label) entity.label.show = entity.id?.endsWith?.(':marker') ? this.markerNameVisible(id) && !this.names?.has(id) : this.labelsVisible;
    }
    for (const id of this.owned.keys()) this.names?.reveal(id, this.markerNameVisible(id));
  }
  setVisible(visible) {
    this.visible = Boolean(visible);
    for (const entities of this.owned.values()) for (const entity of entities) entity.show = this.visible;
    this.facilityDetail?.setVisible(this.visible);
    this.followPreview?.setVisible(this.visible);
    this.lights?.setVisible(this.visible);
    if (this.jewels) this.jewels.visible = this.visible;
    if (this.names) this.names.visible = this.visible;
    this.bases?.setVisible(this.visible);
    this.deckKits?.setVisible(this.visible);
    this.pilotDetail?.setVisible(this.visible);
    this.terminals?.setVisible(this.visible);
    if (!this.visible) this.terminalPeople?.hide();
  }
  // The lamps burn brighter and dimmer as the seconds pass; the beacon flashes.
  tickLights(seconds, atmosphere) {
    // The bases are walked on the same beat: which of them the camera is near
    // enough to is a distance each, for at most a couple of dozen buildings.
    this.sunLit = sunLit(this.C, this.scene);
    this.remeasureGrounds(seconds);
    // Not in a frame that has just built a vertiport's walls or its deck, which was noted before the engine
    // counted the frame on. A long run of such frames keeps the bases waiting for BASE_WAIT_FRAMES at most.
    const frame = this.paced && !this.covered ? this.scene?.frameState?.frameNumber : undefined;
    const busy = Number.isFinite(frame) && this.lastDeckFrame >= frame - 1 && (this.basesWaited ?? 0) < BASE_WAIT_FRAMES;
    this.basesWaited = busy ? (this.basesWaited ?? 0) + 1 : 0;
    this.bases?.tick(!busy, this.covered ? COVERED_STAGING_MS : 0);
    this.followPreview?.bases?.tick();
    this.followPreview?.kits?.tick();
    this.deckKits?.tick();
    this.pilotDetail?.setLit(this.sunLit);
    this.pilotDetail?.tick();
    return Boolean(this.lights?.tick(seconds, atmosphere));
  }
  tickFacilityDetail(now,frame) {
    if(!this.facilityDetail)return;
    this.facilityDetail.tick({cameraPosition:this.scene?.camera?.positionWC,now,frame});
  }
  noteFacilityLens(position,now) {this.facilityDetail?.noteLens(position,now);}
  setLightsEnabled(enabled) {return Boolean(this.lights?.setEnabled(enabled));}
  // Terrain came or went: every platform needs its ground height again.
  refresh() {
    this.groundCache.clear();
    return Promise.all([...this.records.entries()].map(([id, record]) => this.place(id, record)));
  }
  remove(id, {keepRecord = false, keepBase = false} = {}) {
    if (this.owned.has(id)) this.revision = (this.revision ?? 0) + 1;
    for (const entity of this.owned.get(id) ?? []) this.entities.remove(entity);
    this.deckDetails.delete(id);
    this.owned.delete(id);
    this.annotations.delete(id);
    if(!keepRecord)this.facilityDetail?.clearPort(id);
    this.lights?.clear(id);
    if (!keepBase) {this.bases?.clear(id); this.deckKits?.clear(id);}
    this.pilotDetail?.clear(id);
    this.terminals?.clear(id);
    if (!keepRecord) {
      this.jewels?.remove(id);
      this.names?.remove(id);
      if (this.hovered === id) this.hovered = null;
      if (this.selected === id) this.setSelected(null);
      this.records.delete(id); this.grounds.delete(id); this.remeasure.delete(id); this.built.delete(id); this.groundKeys.delete(id); this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
      this.recordSignatures.delete(id); this.placements.delete(id); this.loadingMarkers.delete(id);
      if (id === PREVIEW_ID) this.clearFollow();
    }
    if (id === PREVIEW_ID && this.selected) this.applyHighlight(this.selected);
  }
  clear() {for (const id of [...new Set([...this.owned.keys(), ...this.records.keys()])]) this.remove(id);}
  destroy() {this.removeDeckCheck?.();this.removeDeckCheck=null;this.aprons?.destroy();this.meshes?.destroy();this.clear(); this.facilityDetail?.destroy(); this.lights?.destroy(); this.jewels?.destroy(); this.names?.destroy(); this.bases?.destroy(); this.deckKits?.destroy(); this.pilotDetail?.destroy(); this.terminals?.destroy(); this.terminalPeople?.destroy();}
}

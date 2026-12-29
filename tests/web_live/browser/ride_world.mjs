// A flat world with the map's real frame() (globe.js) and a camera as the engine's: for the moves to an aircraft and what
// comes in between (ride_frames.test.mjs). A frame of reference is its origin alone, east, north and up are x, y and z,
// and the middle of the earth lies as far under the scene as it does in the engine's coordinates: a camera that is
// measured from the wrong place shows at once.
import {LiveGlobe} from '../../../visualization/web/globe.js';
import {ChaseFollow} from '../../../visualization/web/chase_follow.js';
import {CameraRangeMotion} from '../../../visualization/web/camera_motion.js';
import {FrameTiming} from '../../../visualization/web/frame_timing.js';
import {CameraEnvironment} from '../../../visualization/web/camera_environment.js';
import {CameraGlide} from '../../../visualization/web/camera_glide.js';
import {WatchView} from '../../../visualization/web/watch_view.js';

export const DEG = Math.PI / 180, EARTH_M = 6371000;
export const wrap = degrees => degrees - 360 * Math.round(degrees / 360);
export const size = v => Math.hypot(v.x, v.y, v.z), dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
export const minus = (a, b) => ({x: a.x - b.x, y: a.y - b.y, z: a.z - b.z});
export const unit = v => {const n = size(v); return {x: v.x / n, y: v.y / n, z: v.z / n};};
export const cross = (a, b) => ({x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x});
export const between = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) / DEG;

class Cartesian3 {
  constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}
  static clone(a, r = new Cartesian3()) {return Object.assign(r, {x: a.x, y: a.y, z: a.z});}
  static add(a, b, r) {return Object.assign(r, {x: a.x + b.x, y: a.y + b.y, z: a.z + b.z});}
  static subtract(a, b, r) {return Object.assign(r, minus(a, b));}
  static multiplyByScalar(a, k, r) {return Object.assign(r, {x: a.x * k, y: a.y * k, z: a.z * k});}
  static normalize(a, r) {return Object.assign(r, unit(a));}
  static cross(a, b, r) {return Object.assign(r, cross(a, b));}
  static dot(a, b) {return dot(a, b);}
  static magnitude(a) {return size(a);}
  static distance(a, b) {return size(minus(a, b));}
  static fromDegrees(x, y, z) {return new Cartesian3(x, y, z + EARTH_M);}
}
class Matrix4 {
  constructor(at = {x: 0, y: 0, z: 0}) {this.at = {x: at.x, y: at.y, z: at.z};}
  get 12() {return this.at.x;} get 13() {return this.at.y;} get 14() {return this.at.z;}
  static clone(m) {return new Matrix4(m.at);}
  static multiplyByPoint(m, p, r) {return Object.assign(r, {x: p.x + m.at.x, y: p.y + m.at.y, z: p.z + m.at.z});}
  static multiplyByPointAsVector(m, p, r) {return Object.assign(r, {x: p.x, y: p.y, z: p.z});}
  static inverseTransformation(m, r) {r.at = {x: -m.at.x, y: -m.at.y, z: -m.at.z}; return r;}
  static equals(a, b) {return a === b;}
}
Matrix4.IDENTITY = new Matrix4();
const C = {Cartesian3, Matrix4,
  Ellipsoid: {WGS84: {geodeticSurfaceNormal: (p, r = {}) => Object.assign(r, {x: 0, y: 0, z: 1})}},
  Cartographic: class {static fromCartesian(p, e, r = {}) {return Object.assign(r, {longitude: p.x, latitude: p.y, height: p.z - EARTH_M});}},
  BoundingSphere: class {constructor(center, radius) {Object.assign(this, {center, radius});}},
  HeadingPitchRange: class {constructor(heading, pitch, range) {Object.assign(this, {heading, pitch, range});}},
  Transforms: {eastNorthUpToFixedFrame: (p, e, r = new Matrix4()) => {r.at = {x: p.x, y: p.y, z: p.z}; return r;}},
  Math: {toRadians: d => d * DEG, toDegrees: r => r / DEG}};

// As the engine's camera: `position` is measured from the frame it is in, `positionWC` from the middle of the earth.
class Camera {
  constructor(eye) {
    Object.assign(this, {frustum: {fov: 65 * DEG, fovy: 40 * DEG, aspectRatio: 16 / 9, left: -1000, right: 1000}, transform: Matrix4.IDENTITY,
      position: {x: eye.x, y: eye.y, z: eye.z + EARTH_M}, roll: 0, flights: []});
  }
  get direction() {return this.directionWC;} set direction(d) {this.directionWC = {x: d.x, y: d.y, z: d.z};}
  get up() {return this.upWC;} set up(d) {this.upWC = {x: d.x, y: d.y, z: d.z};}
  get right() {return cross(this.directionWC, this.upWC);} set right(d) {}
  get heading() {return Math.atan2(this.directionWC.x, this.directionWC.y);}
  get pitch() {return Math.asin(Math.max(-1, Math.min(1, this.directionWC.z)));}
  get positionWC() {
    const o = this.transform.at, p = new Cartesian3(this.position.x + o.x, this.position.y + o.y, this.position.z + o.z);
    return Object.assign(p, {clone: () => new Cartesian3(p.x, p.y, p.z)});
  }
  get positionCartographic() {const p = this.positionWC; return {longitude: p.x, latitude: p.y, height: p.z - EARTH_M};}
  aim(d) {const g = unit(d), right = unit(cross(g, Math.abs(g.z) > .999999 ? {x: 0, y: 1, z: 0} : {x: 0, y: 0, z: 1})); this.directionWC = g; this.upWC = cross(right, g);}
  lookAtTransform(m, offset) {
    const p = offset ?? minus(this.positionWC, m.at);
    if (![p.x, p.y, p.z].every(Number.isFinite)) throw Error('no place for a camera: ' + JSON.stringify(p));
    this.transform = m; this.position = {x: p.x, y: p.y, z: p.z}; if (offset) this.aim({x: -p.x, y: -p.y, z: -p.z});
  }
  lookAt(target, offset) {
    if ('range' in offset) {
      const {heading: h, pitch: p, range: r} = offset;
      offset = {x: -Math.sin(h) * Math.cos(p) * r, y: -Math.cos(h) * Math.cos(p) * r, z: -Math.sin(p) * r};
    }
    this.lookAtTransform(new Matrix4(target), offset);
  }
  setView({destination, orientation}) {
    this.transform = Matrix4.IDENTITY; this.position = {x: destination.x, y: destination.y, z: destination.z};
    if (orientation?.direction) {this.directionWC = {...orientation.direction}; this.upWC = {...orientation.up};}
  }
  moveForward(k) {const d = this.directionWC, p = this.position; this.position = {x: p.x + d.x * k, y: p.y + d.y * k, z: p.z + d.z * k};}
  // Flights of the engine's own are kept, and are over at once where a test says so.
  flyTo(options) {this.flights.push(options);}
  cancelFlight() {} computeViewRectangle() {} getPickRay() {} pickEllipsoid() {}
}

// `eye` is where the camera stands, `ground(place)` the height of the ground there. The flight is at `at` and the
// aircraft of the day are added by `add`. `frame()` is one picture, `as()` runs what happens between two of them.
export function rideWorld({eye = {x: 600, y: 900, z: 700}, style = 'heading', heading = 0, ground = () => 0} = {}) {
  const clock = {now: 1000}, camera = new Camera(eye), chase = new ChaseFollow(), items = new Map();
  chase.setStyle(style);
  camera.aim({x: -eye.x, y: -eye.y, z: 300 - eye.z});
  const scene = {globe: {tilesLoaded: true, getHeight: ground}, screenSpaceCameraController: {minimumZoomDistance: 1, enableInputs: true},
    requestRender() {}, camera, frameState: {frameNumber: 0}};
  const samples = {epoch: 1, stateTime: 100, clockRate: 1, continuityVersion: () => 0, renderTime: () => 100, beginFrame() {}};
  const nothing = () => {};
  const globe = Object.assign(Object.create(LiveGlobe.prototype), {C, chase, items, scratch: new Cartesian3(), center: {}, selected: null, tracking: false,
    sceneMode: '3d', modeToken: 0, modeTransition: null, timing: new FrameTiming(), cameraEnvironment: new CameraEnvironment(), buildingAppearance: {},
    surface: {update: () => true}, buildings: {setSurfaceReady: nothing, update: nothing}, approachDetail: 0, pendingTiles: 0, lastDetail: 0, lastLod: 0,
    lastHoverPick: -Infinity, detail: null, clearHover: nothing, cue: nothing, onSelect: nothing, onView: nothing, onHover: nothing, onMode: nothing,
    onTerrainFlat: nothing, refreshDetails: nothing, applyDetail: nothing, updateGroundScale: nothing, cameraGlide: new CameraGlide(),
    viewer: {camera, scene, resolutionScale: 1, canvas: {clientHeight: 900, clientWidth: 1600, style: {}, getBoundingClientRect: () => ({left: 0, top: 0})}},
    motion: new CameraRangeMotion({now: () => clock.now}), trajectory: {show: nothing, clear: nothing, follow: () => false, update: nothing},
    entityScene: {operationsView: true, sizeOf: () => 10, assets: new Map(), samples, items, layers: {}, refreshPosition: nothing, updatePositions: nothing,
      updateLod: nothing, updateManualGround: nothing, applyVisibility: nothing, setHovered: nothing, updateLabelFades: nothing},
    flightLayer: {asset: () => ({size_m: 10}), sample: null, plan: null, updateLabelLayout: nothing,
      show(plan) {this.plan = plan; this.sample = null; return 1;}, moveTo(sample) {this.sample = sample; return true;}}});
  globe.watchView = new WatchView(globe);
  const at = {x: 0, y: 0, z: 300};
  const sample = {heading_deg: heading, time_s: 0, position: {get longitude() {return at.x;}, get latitude() {return at.y;}, get altitude_m() {return at.z;}}};
  const as = run => {const was = performance.now; performance.now = () => clock.now; try {return run();} finally {performance.now = was;}};
  const flight = () => ({x: at.x, y: at.y, z: at.z + EARTH_M});
  return {globe, camera, chase, clock, at, sample, as,
    add(id, place, more = {}) {
      const item = {assetId: 'a', position: Cartesian3.fromDegrees(place.x, place.y, place.z),
        entity: {entity_id: id, kind: 'uam', source: 'scenario', orientation_source: 'attitude', heading_deg: heading, ...more}};
      items.set(id, item); return item;
    },
    frame(ms = 16) {clock.now += ms; as(() => globe.frame());},
    // The player goes on by one picture, with the camera following (plan_panel.js emit).
    play(speed = 1) {sample.time_s += .016 * speed; at.y += .8 * speed; as(() => {globe.moveFlight(sample); globe.followFlight(sample);});},
    // Which way round the aircraft the camera stands from its nose, how high and how far.
    stands(point = flight(), nose = sample.heading_deg) {
      const c = minus(camera.positionWC, point);
      return {round: wrap(Math.atan2(c.x, c.y) / DEG - nose), up: Math.asin(c.z / size(c)) / DEG, range: size(c)};
    },
    // Where the aircraft is in the picture: degrees to the right of the middle and over it.
    seen(point = flight()) {
      const to = unit(minus(point, camera.positionWC)), ahead = dot(to, camera.directionWC);
      return {across: Math.atan2(dot(to, camera.right), ahead) / DEG, above: Math.atan2(dot(to, camera.upWC), ahead) / DEG};
    }};
}

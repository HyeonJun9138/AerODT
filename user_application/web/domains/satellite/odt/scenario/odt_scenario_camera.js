// 운용 시나리오 viewer, the camera director: where the camera stands for a build of the story and how it gets there.
//
// Two shots only. `wide` for 상황 and 확인: the whole formation with its ground marks. `near` for a step: a little
// closer and leaning toward the acting part. North is up and the pitch is fixed, so the Earth never swings; only the
// aim and the range change. The distance is set by scale (kilometres a CSS pixel), not by a fixed range, so the Earth
// picture is as sharp on every screen size, and the aim is shifted so that the formation stands in the middle of the
// free part of the stage (what the open panels leave).
//
// The pose is worked out again on every tick, because the formation moves, and written with `lookAt` followed by
// `lookAtTransform(IDENTITY)`: no flight is started, so there is nothing to cancel when the person takes the camera.
// A change of shot is eased over wall time from the pose last written. The director holds the camera after `take()`
// and lets go with `release()`; while the person holds it, `update` does nothing.
//
// The pure part (everything but the class) takes and gives positions as plain arrays [x, y, z], Earth-fixed metres.

const EARTH_RADIUS_M = 6378137;                  // the sphere of odt_orbit.js
const WGS84_POLAR_M = 6356752.3142451793;        // the engine lays its local frame on this ellipsoid (lookAt)
const RAD = Math.PI / 180;

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

export const VIEW = deepFreeze({heading_deg:0, pitch_deg:-58, aim_height_m:450e3, lean:0.35,
  scale_km_px:{wide:2.64, near:2.31}, formation_km:{width:330, height:700},
  pad_px:{wide:{x:330, y:150}, narrow:{x:150, y:48}}, range_km:{min:1800, max:6000},
  ease_s:{take:1.2, enter:2.4}, tan_half_fov:Math.tan(Math.PI / 6)});      // the engine's 60 deg field on the longer side

const AIM_RADIUS_M = EARTH_RADIUS_M + VIEW.aim_height_m;
// A subject that jumps this far against the formation's centre between two ticks is another subject: the move is eased.
const SUBJECT_STEP_M = 50e3;
// lookAt forgets the heading when it looks straight down; a pose read from the camera stays this side of it.
const STEEPEST_RAD = 89.9 * RAD;
const BOX = deepFreeze({width:1400, height:800, insets:{left:0, right:0, top:0, bottom:0}, narrow:false});
const ORIGIN = Object.freeze([0, 0, 0]);

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = vector => Math.sqrt(dot(vector, vector));
const scaled = (vector, by) => [vector[0] * by, vector[1] * by, vector[2] * by];
const between = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const number = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);

// The same direction, `radius` from the Earth's centre.
function toRadius(vector, radius) {
  const size = length(vector);
  return size > 0 ? scaled(vector, radius / size) : [0, 0, radius];
}

// East and north at a point, given its up. At a pole east has no direction of its own; one is given.
function eastNorth(point, up) {
  const flat = Math.hypot(point[0], point[1]);
  const east = flat > 1e-9 ? [-point[1] / flat, point[0] / flat, 0] : [0, 1, 0];
  return {east, north: cross(up, east), up};
}

// A stage box in the numbers the arithmetic needs. Anything missing is zero; a box without a size is no box.
function measure(box) {
  const width = number(box?.width, 0), height = number(box?.height, 0);
  if (!(width > 0) || !(height > 0)) return null;
  const insets = box.insets ?? {};
  return {width, height, left: number(insets.left), right: number(insets.right), top: number(insets.top), bottom: number(insets.bottom),
    narrow: box.narrow === true};
}

// A position as an array, whether it came as one or as an engine vector {x, y, z}; null when it is not a position.
function pointOf(value) {
  const point = Array.isArray(value) ? value : value && typeof value === 'object' ? [value.x, value.y, value.z] : null;
  return point && Number.isFinite(point[0]) && Number.isFinite(point[1]) && Number.isFinite(point[2]) ? point : null;
}

// Clamp to 0..1, then slow out and slow in.
export function easeInOut(k) {
  const u = clamp(number(k), 0, 1);
  return u * u * (3 - 2 * u);
}

// How far the camera stands from its aim, in metres. The scale of the shot, or the scale at which the formation
// still fits the free part of the stage when that is smaller; held between the nearest and the farthest range.
export function rangeFor(shot, box) {
  const {width, height, left, right, top, bottom, narrow} = measure(box) ?? measure(BOX);
  const pad = narrow ? VIEW.pad_px.narrow : VIEW.pad_px.wide;
  const fit = Math.max(VIEW.formation_km.height / Math.max(60, height - top - bottom - pad.y),
    VIEW.formation_km.width / Math.max(60, width - left - right - pad.x));
  const scale = Math.max(VIEW.scale_km_px[shot] ?? VIEW.scale_km_px.wide, fit);
  return clamp(scale * Math.max(width, height) / 2 / VIEW.tan_half_fov, VIEW.range_km.min, VIEW.range_km.max) * 1000;
}

// What the camera looks at: the middle of the formation, in a near shot leaning toward the subject, at the aim height.
export function aimFor(centre, subject, shot) {
  if (shot !== 'near' || !subject) return toRadius(centre, AIM_RADIUS_M);
  const lean = VIEW.lean;
  return toRadius([centre[0] + (subject[0] - centre[0]) * lean, centre[1] + (subject[1] - centre[1]) * lean,
    centre[2] + (subject[2] - centre[2]) * lean], AIM_RADIUS_M);
}

// The aim moved so that what it held stands at the middle of the free part of the stage, not of the canvas.
// A pixel across is `range * tan / half the longer side` metres at the aim; up the screen the tilted view shortens
// the ground by the sine of the pitch. The aim keeps its distance from the Earth's centre.
export function shiftAim(aim, range_m, box) {
  const {width, height, left, right, top, bottom} = measure(box) ?? measure(BOX);
  const radius = length(aim);
  const {east, north} = eastNorth(aim, toRadius(aim, 1));
  const metres = range_m * VIEW.tan_half_fov / (Math.max(width, height) / 2);
  const across = -(left - right) / 2 * metres, along = (top - bottom) / 2 * metres / Math.sin(-VIEW.pitch_deg * RAD);
  return toRadius([aim[0] + east[0] * across + north[0] * along, aim[1] + east[1] * across + north[1] * along,
    aim[2] + east[2] * across + north[2] * along], radius);
}

// The pose of a shot: {aim, heading, pitch, range}, radians and metres.
export function targetPose(centre, subject, shot, box) {
  const range = rangeFor(shot, box);
  return {aim: shiftAim(aimFor(centre, subject, shot), range, box), heading: VIEW.heading_deg * RAD, pitch: VIEW.pitch_deg * RAD, range};
}

// The pose `k` of the way from `a` to `b`: the aim turns round the Earth's centre while its height changes evenly,
// the range changes evenly in its logarithm (so a long pull-in does not rush at the end), the heading turns the
// short way, the pitch changes evenly. The two ends are the two poses themselves.
export function blendPose(a, b, k) {
  if (!(k > 0)) return {aim: [a.aim[0], a.aim[1], a.aim[2]], heading: a.heading, pitch: a.pitch, range: a.range};
  if (k >= 1) return {aim: [b.aim[0], b.aim[1], b.aim[2]], heading: b.heading, pitch: b.pitch, range: b.range};
  const ra = length(a.aim), rb = length(b.aim), ua = toRadius(a.aim, 1), ub = toRadius(b.aim, 1);
  const angle = Math.acos(clamp(dot(ua, ub), -1, 1)), sine = Math.sin(angle);
  // Two directions as good as equal (or opposite, which no pass gives): a straight mix is the same thing.
  const wa = sine > 1e-9 ? Math.sin((1 - k) * angle) / sine : 1 - k, wb = sine > 1e-9 ? Math.sin(k * angle) / sine : k;
  const mixed = [ua[0] * wa + ub[0] * wb, ua[1] * wa + ub[1] * wb, ua[2] * wa + ub[2] * wb];
  const turn = ((b.heading - a.heading + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return {aim: toRadius(length(mixed) > 1e-9 ? mixed : ua, ra + (rb - ra) * k), heading: a.heading + turn * k,
    pitch: a.pitch + (b.pitch - a.pitch) * k, range: Math.exp(Math.log(a.range) + (Math.log(b.range) - Math.log(a.range)) * k)};
}

// The camera as it stands, as a pose that `lookAt` gives back unchanged: the aim is where its line of sight meets the
// sphere of the aim height (under the camera when it looks past that sphere), the range the distance to it, and the
// heading and the pitch are measured where lookAt measures them, in the local frame at the aim. The camera's own
// `heading` and `pitch` are measured at the camera, some ten degrees off at these distances, so they are not used,
// except the heading when the camera looks straight down and the aim's frame cannot tell it.
function standingPose(camera) {
  const eye = pointOf(camera.positionWC), sight = pointOf(camera.directionWC);
  if (!eye || !sight) return null;
  const height = length(eye);
  if (!(height > 0) || !(length(sight) > 0)) return null;
  const direction = toRadius(sight, 1);
  // A camera at or under the aim height looks down at a sphere half way to the ground instead, so the aim stays ahead of it.
  const radius = height > AIM_RADIUS_M + 1e3 ? AIM_RADIUS_M : (height + EARTH_RADIUS_M) / 2;
  const toward = dot(eye, direction), reach = toward * toward - (height * height - radius * radius);
  const along = reach >= 0 ? -toward - Math.sqrt(reach) : -1;
  const aim = along > 0 ? [eye[0] + direction[0] * along, eye[1] + direction[1] * along, eye[2] + direction[2] * along] : toRadius(eye, radius);
  const offset = [eye[0] - aim[0], eye[1] - aim[1], eye[2] - aim[2]], range = Math.max(1, length(offset));
  const normal = [aim[0] / (EARTH_RADIUS_M * EARTH_RADIUS_M), aim[1] / (EARTH_RADIUS_M * EARTH_RADIUS_M), aim[2] / (WGS84_POLAR_M * WGS84_POLAR_M)];
  const {east, north, up} = eastNorth(aim, toRadius(normal, 1));
  const e = dot(offset, east), n = dot(offset, north), u = dot(offset, up);
  const heading = Math.hypot(e, n) > range * 1e-6 ? Math.atan2(-e, -n) : number(camera.heading);
  return {aim, heading, pitch: clamp(-Math.asin(clamp(u / range, -1, 1)), -STEEPEST_RAD, STEEPEST_RAD), range};
}

const samePose = (a, b) => Boolean(a && b) && a.aim[0] === b.aim[0] && a.aim[1] === b.aim[1] && a.aim[2] === b.aim[2]
  && a.heading === b.heading && a.pitch === b.pitch && a.range === b.range;

const sameBox = (a, b) => a.width === b.width && a.height === b.height && a.narrow === b.narrow && a.insets.left === b.insets.left
  && a.insets.right === b.insets.right && a.insets.top === b.insets.top && a.insets.bottom === b.insets.bottom;

// The box as the director keeps it, or null when it has no size.
function keptBox(box) {
  const m = measure(box);
  return m ? {width: m.width, height: m.height, insets: {left: m.left, right: m.right, top: m.top, bottom: m.bottom}, narrow: m.narrow} : null;
}

export class OdtScenarioCamera {
  constructor(C, widget, {now = () => globalThis.performance.now(), reduced = () => false} = {}) {
    Object.assign(this, {C, widget, now, reduced});
    // The stage tells the real box with setBox before the first tick; until then the canvas's own size, read once here.
    this.box = keptBox({width: widget?.canvas?.clientWidth, height: widget?.canvas?.clientHeight}) ?? keptBox(BOX);
    this.held = false;          // the director holds the camera
    this.closed = false;
    this.entered = false;       // a pose has been written at least once
    this.pending = null;        // take() was called: {seconds} until the next tick starts the move
    this.ease = null;           // {from, at, seconds} while a move runs
    this.applied = null;        // the pose last written, while the director has held the camera since
    this.shot = null;
    this.lean = ORIGIN;         // the subject against the centre at the last tick
    this.boxChanged = false;
  }

  // {width, height, insets:{left, right, top, bottom}, narrow}: the stage in CSS px and what covers it.
  setBox(box) {
    const next = keptBox(box);
    if (!next || sameBox(next, this.box)) return;
    this.box = next;
    this.boxChanged = true;
  }

  // The director holds the camera and eases from where it stands. Without `seconds`: the entrance the first time
  // (from the whole Earth), the ordinary move afterwards.
  take({seconds} = {}) {
    if (this.closed) return;
    this.held = true;
    this.pending = {seconds: Number.isFinite(seconds) ? seconds : null};
    this.ease = null;
    this.applied = null;
  }

  // The person holds it: nothing more is written, a move under way stops where it is.
  release() {
    this.held = false;
    this.pending = null;
    this.ease = null;
    this.applied = null;
  }

  get following() {
    return this.held && !this.closed;
  }

  // One tick. `centre` is the middle of the formation, `subject` the middle of what a near shot leans to (or null),
  // each as [x, y, z] or as an engine vector. Writes the pose when the director holds the camera and it has changed.
  // Answers true while a move is still running, so the caller keeps drawing.
  update({centre, subject = null, shot = 'wide'} = {}) {
    if (!this.following) return false;
    const camera = this.widget?.camera ?? this.widget?.scene?.camera, middle = pointOf(centre);
    if (!camera || !middle) return false;
    const towards = shot === 'near' ? pointOf(subject) : null;
    const target = targetPose(middle, towards, shot, this.box);
    const lean = towards ? [towards[0] - middle[0], towards[1] - middle[1], towards[2] - middle[2]] : ORIGIN;
    const now = this.now(), still = Boolean(this.reduced());   // with motion reduced a move is a cut
    if (this.pending) {
      const from = standingPose(camera), seconds = this.pending.seconds ?? (this.entered ? VIEW.ease_s.take : VIEW.ease_s.enter);
      this.pending = null;
      this.ease = from && seconds > 0 ? {from, at: now, seconds} : null;
    } else if (this.applied && (shot !== this.shot || this.boxChanged || between(lean, this.lean) > SUBJECT_STEP_M)) {
      this.ease = {from: this.applied, at: now, seconds: VIEW.ease_s.take};
    }
    this.shot = shot;
    this.lean = lean;
    this.boxChanged = false;
    let pose = target, easing = false;
    if (this.ease) {
      const k = still ? 1 : (now - this.ease.at) / (this.ease.seconds * 1000);
      if (k >= 1) this.ease = null;
      else {
        pose = blendPose(this.ease.from, target, easeInOut(k));
        easing = true;
      }
    }
    this.apply(camera, pose);
    return easing;
  }

  // lookAt, then the camera is set free of the frame lookAt put it in: it keeps where it stands and how it looks.
  apply(camera, pose) {
    if (samePose(pose, this.applied)) return;
    const C = this.C;
    camera.lookAt(new C.Cartesian3(pose.aim[0], pose.aim[1], pose.aim[2]), new C.HeadingPitchRange(pose.heading, pose.pitch, pose.range));
    camera.lookAtTransform(C.Matrix4.IDENTITY);
    this.applied = pose;
    this.entered = true;
  }

  destroy() {
    this.release();
    this.closed = true;
    this.widget = null;
  }
}

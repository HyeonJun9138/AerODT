// The camera the operator is shown glides to where their hand has put it.
//
// A map answers a mouse at once: every frame the camera is wherever the drag says, so a quick hand turns the view by
// ten degrees in a single frame, and a hand whose movements arrive unevenly (a remote desktop delivers them in
// bursts) turns it unevenly. On a display that shows about thirty frames a second that is seen as the picture
// jumping, however fast each frame was drawn. Here the pose the input has reached (the goal) and the pose that is
// drawn (the shown) are two things. The shown one follows the goal through two short lags, so that it starts and
// stops gradually, and never turns or travels faster than a set rate; the more it is behind, the more of that rate
// it is allowed, so a long swing still arrives soon after the hand does.
//
// The native controller reads the mouse. This layer bounds its queued turn and decides which pose is drawn:
//   restore(camera)  before input is read (the start of a frame): the camera is put back at the goal;
//   apply(camera, …) when everything that moves the camera this frame has done so: the camera is set to the shown pose.
// A pose arrived at in one step that no hand makes (a view being set) is taken at once. A camera that somebody else
// moved between the two calls is theirs: it is not put back.
//
// Two kinds of camera: free over the globe (position, direction, up), and anchored — orbiting something that moves,
// where the camera's position is its offset from that thing and it always looks at it.
export const GLIDE = Object.freeze({
  first_s: 0.14, second_s: 0.19,
  turn_dps: 24, turn_gain: 0.30,    // degrees per second, plus a gain per degree of steering lead
  turn_behind_deg: 45,              // maximum queued turn; caps rotation at 37.5 degrees per second
  pan_behind: 0.8,                  // maximum remaining free drag in lengths of the displayed view
  travel_per_s: 0.92, travel_gain: 0.35, travel_behind: 2.0,  // 0.92 to 1.62 view-lengths per second
  jump_deg: 45, jump_lengths: 3.0,  // a goal that moves this much in one frame was set, not steered
});

// A hand turning a selected aircraft needs a short follow distance. Two
// small filters smooth uneven pointer arrival. Even after a stall, accept
// at most 12 degrees of backlog and show less than 8 degrees in one step.
const HAND_ORBIT = Object.freeze({...GLIDE, first_s:.025, second_s:.031,
  turn_dps:145, turn_gain:2.5, turn_behind_deg:12});
// A finger (2026-12-17, the owner on a phone, twice: "스무스하게 회전되게하는 그런게 전혀 없어진거 같거든", then of a
// first version that kept the view close to the finger: "마우스 처럼 좀 완충 되어 따라오게 해달래도?? 너무 빠르면
// 오히려 로딩하느라 버벅인다고"). A phone's screen is a hand wide: a thumb's sweep asks for a third of a turn in
// a fraction of a second, several times what a mouse asks for, and every degree of it uncovers ground the phone
// has to load. So a finger is cushioned, not followed closely.
//   On a map with nothing selected it is drawn with the glide's own settings (GLIDE), the ones a mouse has there;
//   the monitoring map uses the same glide (globe.js glideCamera).
//   Turning a selected aircraft it has these. The view starts after the finger and comes up to it over a quarter
//   of a second, turns no faster than 42 to 64 degrees a second (a full circle in about six seconds, where a
//   mouse may turn it in two), keeps at most 22 degrees still to show, and when the finger lifts shows them as
//   it slows to a stop, in under a second (globe.js endCameraDrag); a new press takes the view where it is.
export const TOUCH_ORBIT = Object.freeze({...GLIDE, first_s:.10, second_s:.14,
  turn_dps:42, turn_gain:1.0, turn_behind_deg:22});

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => {const n = length(a) || 1; return [a[0] / n, a[1] / n, a[2] / n];};
const lerp = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const vector = v => [v.x, v.y, v.z];
const put = (v, a) => {v.x = a[0]; v.y = a[1]; v.z = a[2];};
const DEGREES = 180 / Math.PI;
// A display shows its frames at an even pace; the moment a frame's code runs is not as even (measured on this map:
// 27 and 36 ms turn about under a display showing one every 31). A step sized by the raw gap carries that
// unevenness into the motion, where a steady hand had none. Advance one measured display interval per image. When
// a tile upload stalls the renderer, the next image takes one step and the remaining motion stays in the glide.
const PACE_GAPS = 25, PACE_TRUSTED = 6, PACE_LONGEST_MS = 120;
const MAX_STEP_MS = 1000 / 24;
// A display that is steadily slower than that is followed at its own measured pace. A phone drawing a heavy view
// turns out 8 to 12 pictures a second; held to a 24th of a second a picture, the glide showed a third to a half of
// each second's motion, so the view fell behind the finger, turned at one fixed step a frame whatever the hand
// did, and stopped short when the finger lifted (measured 2026-12-17 on a phone-sized page following an aircraft:
// every frame of a drag the same 7 degrees, 100 to 160 ms apart). Its pace is the mean of its recent single
// frames, so one stalled frame on a faster display is still one ordinary step.
const SLOW_DISPLAY_STEP_MS = PACE_LONGEST_MS;

// The quaternion (x, y, z, w) of the camera's axes: right, up and backward as the columns of a rotation.
function attitude(direction, up) {
  const z = unit([-direction[0], -direction[1], -direction[2]]);
  const x = unit(cross(up, z)), y = cross(z, x);
  const m00 = x[0], m10 = x[1], m20 = x[2], m01 = y[0], m11 = y[1], m21 = y[2], m02 = z[0], m12 = z[1], m22 = z[2];
  const trace = m00 + m11 + m22;
  let q;
  if (trace > 0) {const s = Math.sqrt(trace + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];}
  else if (m00 > m11 && m00 > m22) {const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];}
  else if (m11 > m22) {const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];}
  else {const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];}
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}
function axes(q) {
  const [x, y, z, w] = q;
  return {right: [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    up: [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    direction: [-2 * (x * z + y * w), -2 * (y * z - x * w), -(1 - 2 * (x * x + y * y))]};
}
const turnBetween = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * DEGREES;
function slerp(a, b, f) {
  let cosine = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const to = cosine < 0 ? [-b[0], -b[1], -b[2], -b[3]] : b;
  cosine = Math.abs(cosine);
  let wa = 1 - f, wb = f;
  if (cosine < 0.99999) {const angle = Math.acos(cosine), sine = Math.sin(angle); wa = Math.sin((1 - f) * angle) / sine; wb = Math.sin(f * angle) / sine;}
  const q = [a[0] * wa + to[0] * wb, a[1] * wa + to[1] * wb, a[2] * wa + to[2] * wb, a[3] * wa + to[3] * wb];
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}
// Orbit in bearing and elevation. A horizontal drag near the zenith still turns the image by the full bearing.
// Shortest-arc interpolation of offset vectors instead tips toward the zenith and accelerates the apparent turn.
const bearingDelta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
// Cesium lookAtTransform fixes the screen's right to the local X axis when squared horizontal < 1e-10.
const POLE_RATIO = 1e-5, POLE_ELEVATION = Math.acos(POLE_RATIO);
function read(camera, anchored, size) {
  const p = vector(camera.position);
  if (!anchored) return {p, q: attitude(vector(camera.direction), vector(camera.up)), size};
  const range = length(p) || 1, horizontal = Math.hypot(p[0], p[1]);
  const bearing = horizontal < POLE_RATIO * range ? 0 : Math.atan2(p[0], -p[1]);
  return {p, bearing, elevation: Math.atan2(p[2], horizontal), size: range};
}
function between(a, b, f, anchored) {
  if (!anchored) return {p: lerp(a.p, b.p, f), q: slerp(a.q, b.q, f), size: a.size + (b.size - a.size) * f};
  const bearing = a.bearing + f * bearingDelta(a.bearing, b.bearing);
  let elevation = a.elevation + f * (b.elevation - a.elevation);
  // Cross into the engine's fixed north-up orientation only when the displayed bearing has arrived there.
  if (Math.abs(elevation) >= POLE_ELEVATION && Math.abs(bearingDelta(0, bearing)) > 1e-6) {
    elevation = Math.sign(elevation) * (POLE_ELEVATION - 1e-10);
  }
  const size = a.size * Math.pow(b.size / a.size, f), horizontal = size * Math.cos(elevation);
  const p = [horizontal * Math.sin(bearing), -horizontal * Math.cos(bearing), size * Math.sin(elevation)];
  return {p, bearing, elevation, size};
}
// How far apart two poses are: degrees the picture turns, and travel in lengths of the starting view (free) or
// as the ratio of the two distances (anchored).
function apart(a, b, anchored) {
  if (anchored) return {turn: DEGREES * Math.hypot(bearingDelta(a.bearing, b.bearing), b.elevation - a.elevation),
    travel: Math.abs(Math.log(b.size / a.size))};
  return {turn: turnBetween(a.q, b.q), travel: distance(a.p, b.p) / a.size};
}
function write(camera, pose, anchored) {
  if (anchored) {
    // The camera looks at what it orbits from wherever it stands (as the map's own follow puts it).
    camera.lookAtTransform(camera.transform, {x: pose.p[0], y: pose.p[1], z: pose.p[2]});
    return;
  }
  const a = axes(pose.q);
  put(camera.position, pose.p); put(camera.direction, a.direction); put(camera.up, a.up); put(camera.right, a.right);
}

// The same follow for a view kept as two angles about an aircraft instead of a camera of the engine (the flight room's
// chase view, drone_view_angle.js): the two lags, the rate and the bound of the map's own, for a mouse and for a finger.
// `shown` and `goal` are {azimuth, elevation} in degrees.
const anglesBetween = (a, b, f) => ({azimuth: a.azimuth + (b.azimuth - a.azimuth) * f, elevation: a.elevation + (b.elevation - a.elevation) * f});
const anglesApart = (a, b) => Math.hypot(b.azimuth - a.azimuth, b.elevation - a.elevation);
export class AngleGlide {
  constructor() {this.touch = false; this.reset();}
  get settings() {return this.touch ? TOUCH_ORBIT : HAND_ORBIT;}
  reset() {this.middle = null;}
  // A quick drag leaves no more than this still to show; the next movement goes on from the goal accepted here.
  bound(shown, goal) {
    const behind = anglesApart(shown, goal), most = this.settings.turn_behind_deg;
    return behind > most ? anglesBetween(shown, goal, most / behind) : goal;
  }
  step(shown, goal, seconds) {
    const s = this.settings, dt = Math.min(PACE_LONGEST_MS / 1000, seconds), behind = anglesApart(shown, goal);
    if (behind < .01) {this.middle = null; return goal;}
    const middle = this.middle = anglesBetween(this.middle ?? shown, goal, -Math.expm1(-dt / s.first_s));
    const turn = anglesApart(shown, middle), most = (s.turn_dps + s.turn_gain * Math.min(behind, s.turn_behind_deg)) * dt;
    return anglesBetween(shown, middle, Math.min(-Math.expm1(-dt / s.second_s), turn > 0 ? most / turn : 1));
  }
}

export class CameraGlide {
  constructor({now = () => globalThis.performance?.now?.() ?? Date.now(), settings = GLIDE} = {}) {
    this.now = now; this.settings = settings; this.on = true;
    this.reset();
  }
  // The poses coincide on reset, snap and arrival. Restoring the input pose at the beginning of a frame clears
  // pending but the map still needs to defer picking and detail work while the displayed pose is catching up.
  get gliding() {return this.shown !== this.goal;}
  reset() {this.goal = this.middle = this.shown = null; this.pending = null; this.anchored = false; this.stamp = null; this.panning = false;}
  // Mouse release keeps the last rendered pose as the starting point, even if
  // the user presses and steers again before the next frame.
  stopAtShown() {
    this.goal = this.middle = this.shown;
    this.pending = null;
    this.panning = false;
  }
  releaseTurn() {
    if (!this.anchored || !this.gliding || !this.shown || !this.goal) return false;
    // Keep only a few degrees of the user's own turn. Never add angular momentum after release.
    for (const name of ['goal','middle']) {
      const angle = apart(this.shown, this[name], true).turn;
      if (angle > 4) this[name] = between(this.shown, this[name], 4 / angle, true);
    }
    return true;
  }
  // Apply a manual zoom to both the camera and the saved drag poses. The zoom
  // is complete on this frame, while a simultaneous turn keeps its smoothing.
  moveRange(camera, current, target) {
    const before = vector(camera.position);
    camera.moveForward(current - target);
    if (!this.shown) return;
    const ratio = target / current;
    const position = vector(camera.position);
    const shift = position.map((value, i) => value - before[i]);
    for (const pose of new Set([this.shown, this.middle, this.goal])) {
      pose.p = pose.p.map((value, i) => this.anchored ? value * ratio : value + shift[i]);
      pose.size *= ratio;
    }
    if (this.pending) put(this.pending, position);
  }
  // A free camera was moved by a zoom toward a place on the ground (the monitoring map keeps the place under the
  // mouse or between the fingers where it is): as with moveRange, the move is complete on this frame and whatever
  // turn or drag is still being shown keeps its smoothing. `before` is where the camera was, `ratio` what the
  // viewing distance was multiplied by.
  shift(camera, before, ratio = 1) {
    if (!this.shown || this.anchored) return;
    const position = vector(camera.position), by = position.map((value, i) => value - before[i]);
    for (const pose of new Set([this.shown, this.middle, this.goal])) {
      pose.p = pose.p.map((value, i) => value + by[i]);
      pose.size *= ratio;
    }
    if (this.pending) put(this.pending, position);
  }
  // The frame an anchored camera rides in moved under it: the follow camera turned with the aircraft, or the point it
  // looks at rose (chase_follow.js). Every pose is carried with it, so what the hand has queued is kept and nothing
  // glides for a move no hand made. `move` maps an offset [east, north, up] to the same offset in the moved frame.
  carry(move) {
    if (!this.anchored || !this.shown) return;
    for (const pose of new Set([this.shown, this.middle, this.goal])) {
      const p = move(pose.p), range = length(p) || 1, horizontal = Math.hypot(p[0], p[1]);
      pose.p = p; pose.size = range;
      pose.bearing = horizontal < POLE_RATIO * range ? 0 : Math.atan2(p[0], -p[1]);
      pose.elevation = Math.atan2(p[2], horizontal);
    }
  }
  // Duration of this visible step, in seconds.
  elapsed(now) {
    const gap = this.stamp === null ? 0 : now - this.stamp;
    this.stamp = now;
    if (!(gap > 0)) return 0;
    if (gap < PACE_LONGEST_MS) {
      (this.gaps ??= []).push(gap);
      if (this.gaps.length > PACE_GAPS) this.gaps.shift();
      if (this.gaps.length >= PACE_TRUSTED && (this.paced = (this.paced ?? 0) + 1) % 8 === 1) {
        // The mean of the gaps that were one frame (a gap far over the middle one was a frame missed).
        const middle = [...this.gaps].sort((a, b) => a - b)[this.gaps.length >> 1];
        const single = this.gaps.filter(value => value < middle * 1.5);
        this.frameMs = single.reduce((sum, value) => sum + value, 0) / single.length;
      }
    }
    return (this.frameMs ? Math.min(SLOW_DISPLAY_STEP_MS, this.frameMs) : Math.min(MAX_STEP_MS, gap)) / 1000;
  }
  // Put the camera back where input had it, unless somebody has moved it since it was drawn.
  restore(camera) {
    const pending = this.pending;
    if (!pending) return false;
    this.pending = null;
    // Moved, that is, by more than arithmetic does: a camera that follows something is re-anchored to it between
    // frames, and its offset comes back a hair different (measured: under half a millimetre at 300 m). Taking that
    // for somebody's move dropped the glide every few frames, and with it the turn that had yet to be shown.
    const p = camera.position, slack = 1e-3 + (this.anchored ? 1e-4 : 1e-9) * Math.hypot(pending.x, pending.y, pending.z);
    if (Math.abs(p.x - pending.x) > slack || Math.abs(p.y - pending.y) > slack || Math.abs(p.z - pending.z) > slack) {this.reset(); return false;}
    write(camera, this.goal, this.anchored);
    return true;
  }
  /**
   * `size` is the length things in view are away (metres): free, about the distance to the ground the view looks at;
   * anchored, it is taken from the offset. `enabled` false means somebody else owns the camera this frame.
   * Returns whether the camera was set to a pose other than the goal.
   */
  apply(camera, {enabled = true, anchored = false, size = 1, steering = false, rangeMotion = false,
    handOrbit = false, touch = false, pixelsPerRadian = 0, now = this.now()} = {}) {
    if (this.pending) this.restore(camera);                 // drawn twice without input in between
    if (!enabled || !this.on) {this.reset(); return false;}
    let goal = read(camera, anchored, Math.max(1, size));
    const first = !this.shown || this.anchored !== anchored;
    const dt = this.elapsed(now);
    this.anchored = anchored;
    // `touch`: the hand turning the aircraft is a finger, which is cushioned where a mouse is followed closely.
    const s = handOrbit && anchored && !rangeMotion ? (touch ? TOUCH_ORBIT : HAND_ORBIT) : this.settings;
    // A large programmatic view change snaps. A drag delivered in a single batch after a stall still glides.
    const leap = first || steering ? null : apart(this.goal, goal, anchored);
    if (first || (leap && (leap.turn > s.jump_deg || leap.travel > s.jump_lengths))) {
      this.panning = false;
      this.goal = this.middle = this.shown = goal;
      return false;
    }
    let behind = apart(this.shown, goal, anchored);
    if (steering || rangeMotion) this.panning = steering && !rangeMotion && !anchored;
    // A fast sustained drag can lap the picture. Shortest-arc interpolation would then reverse a continuing turn.
    // Limit the queued part of the gesture; the next pointer delta is applied to this accepted goal by restore().
    const atPole = anchored && Math.abs(goal.elevation) >= POLE_ELEVATION;
    // A drag about a far terrain pivot can put the camera kilometres ahead even if it turned just a few degrees.
    // Keep its position and attitude on the same bounded step, including native inertia after pointer release.
    // An explicit wheel/button range continues towards its full requested zoom distance.
    const acceptedTurn = !atPole && behind.turn > s.turn_behind_deg ? s.turn_behind_deg / behind.turn : 1;
    const acceptedPan = this.panning && behind.travel > s.pan_behind ? s.pan_behind / behind.travel : 1;
    if (acceptedTurn < 1 || acceptedPan < 1) {
      goal = between(this.shown, goal, Math.min(acceptedTurn, acceptedPan), anchored);
      behind = apart(this.shown, goal, anchored);
    }
    this.goal = goal;
    // Both the turn and the translation shift the image. Once their combined remaining displacement at the view
    // distance is below a quarter display pixel, land exactly and let stationary detail and hover resume.
    const arrived = pixelsPerRadian > 0
      ? (behind.turn / DEGREES + behind.travel) * pixelsPerRadian < .25
      : behind.turn < 2e-4 && behind.travel < 2e-6;
    if (arrived) {
      this.panning = false;
      this.middle = this.shown = goal;
      return false;
    }
    if (dt > 0) {
      this.middle = between(this.middle, goal, -Math.expm1(-dt / s.first_s), anchored);
      const step = apart(this.shown, this.middle, anchored);
      const turn = (s.turn_dps + s.turn_gain * Math.min(behind.turn, s.turn_behind_deg)) * dt;
      const travel = (s.travel_per_s + s.travel_gain * Math.min(behind.travel, s.travel_behind)) * dt;
      const f = Math.min(-Math.expm1(-dt / s.second_s), step.turn > 0 ? turn / step.turn : 1, step.travel > 0 ? travel / step.travel : 1);
      this.shown = between(this.shown, this.middle, f, anchored);
    }
    write(camera, this.shown, anchored);
    this.pending = {x: camera.position.x, y: camera.position.y, z: camera.position.z};
    return true;
  }
}

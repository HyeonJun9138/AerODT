// How the camera rides with a followed aircraft (2026-12-16 user request: besides the free view, one held to the way
// the aircraft is going, from a little above and behind it with the aircraft in the lower middle of the picture, on a
// spring arm that keeps its small oscillations off the picture).
//
//   heading  the camera turns with the aircraft: what a first visit gets. It eases in behind it and a little above,
//            and puts it in the lower middle of what the panels leave uncovered. A turn made by hand is kept
//            relative to the aircraft, so a side view stays a side view through a turn.
//   free     the camera keeps its own bearing over the ground and the operator turns it by hand.
//
// The heading the camera turns with goes through a critically damped spring (the rotation lag of a game's spring
// arm): a turn is followed a moment late and never overshot, and the yaw ripple of a flown aircraft (a controller
// hunting, a track interpolated in steps) is smoothed off the picture. The position keeps its own spring
// (camera_spring_arm.js). The aircraft is put low in the picture by looking at a point above it, not by tilting the
// lens: the camera still looks at the point it turns round, so picking, zooming and the hand's orbit work as before.
// The heading is the one the aircraft is drawn with (its nose): an aircraft goes where its nose points, and a hover
// or a slow drift backwards then never swings the camera round to the front. Display only: nothing here touches the
// flight.
import {CHASE_WAYS, CHASE_WAY_KEY, chaseWay} from './flight_views.js';

export const FOLLOW_STYLES = Object.freeze(CHASE_WAYS.map(way => way.id));
export const FOLLOW_STYLE_KEY = CHASE_WAY_KEY;
export const CHASE = Object.freeze({
  omega: 4,            // rad/s: a 1 Hz yaw ripple is kept to 0.29 of itself and 2 Hz to 0.09; a 10°/s turn lags 5°
  elevation_deg: 15,   // the chase view looks at the aircraft from this far above level
  below: 1 / 3,        // the aircraft sits this share of the way from the middle to the bottom of the uncovered view
  settle_s: 0.8,       // easing in behind the aircraft
  lift_s: 0.25,        // time constant of the look point rising, or settling back on the aircraft
  step_s: 0.1,         // the longest step taken at once: after a stall the spring and the lift catch up gradually
});
const RAD = Math.PI / 180;
export const followStyle = chaseWay;
const wrap = degrees => degrees - 360 * Math.round(degrees / 360);
const near = (a, b) => Boolean(a && b) && Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3 && Math.abs(a.z - b.z) < 1e-3;

// A heading (compass degrees) followed by a critically damped spring. The value is unwrapped: it keeps counting past
// 360, so the difference between two frames is the turn made, whichever way round north it went.
export class HeadingSpring {
  constructor(omega = CHASE.omega, step = CHASE.step_s) {this.omega = omega; this.step = step; this.reset();}
  reset() {this.at = null; this.value = NaN; this.rate = 0;}
  update(degrees, now) {
    if (!Number.isFinite(degrees) || !Number.isFinite(now)) return this.value;
    if (this.at === null || !Number.isFinite(this.value)) {this.value = degrees; this.rate = 0; this.at = now; return this.value;}
    const dt = Math.min(this.step, Math.max(0, (now - this.at) / 1000));
    this.at = Math.max(this.at, now);
    if (!(dt > 0)) return this.value;
    // The target taken the short way round from where the spring is, held over the step: the exact critically damped
    // solution, so the result does not depend on the frame rate.
    const target = this.value + wrap(degrees - this.value), w = this.omega;
    const x = this.value - target, v = this.rate, b = v + w * x, e = Math.exp(-w * dt);
    this.value = target + (x + b * dt) * e;
    this.rate = (v - w * b * dt) * e;
    return this.value;
  }
}

// An offset east, north, up (metres) turned about the vertical by `degrees`, clockwise seen from above: the way a
// heading grows, so a camera behind an aircraft stays behind it when the aircraft turns by that much.
export function turnOffset(offset, degrees, result = {x: 0, y: 0, z: 0}) {
  const a = degrees * RAD, c = Math.cos(a), s = Math.sin(a), x = offset.x, y = offset.y;
  result.x = x * c + y * s; result.y = y * c - x * s; result.z = offset.z;
  return result;
}
// Where the camera stands from the aircraft: the compass bearing (degrees) and the height above level (degrees).
export const bearingOf = offset => Math.atan2(offset.x, offset.y) / RAD;
export const elevationOf = offset => Math.atan2(offset.z, Math.hypot(offset.x, offset.y)) / RAD;
export function placeOffset(bearing, elevation, range, result = {x: 0, y: 0, z: 0}) {
  const flat = range * Math.cos(elevation * RAD);
  result.x = flat * Math.sin(bearing * RAD); result.y = flat * Math.cos(bearing * RAD); result.z = range * Math.sin(elevation * RAD);
  return result;
}

// How far above the aircraft the camera has to look for the aircraft to sit `below` of the half-height under the
// middle of the picture (a negative share: above it), seen from `offset` (the camera from the aircraft, east, north,
// up) in a picture `fovy` radians tall. Looking steeply down or up there is no lower middle to keep, so the shift
// fades out between 45° and 75°.
export function lookLift(offset, fovy, below = CHASE.below) {
  const range = Math.hypot(offset.x, offset.y, offset.z);
  if (!(range > 0) || !(fovy > 0 && fovy < Math.PI) || !Number.isFinite(below) || below === 0) return 0;
  const elevation = Math.atan2(offset.z, Math.hypot(offset.x, offset.y)), steep = Math.abs(elevation) / RAD;
  const fade = steep <= 45 ? 1 : steep >= 75 ? 0 : (1 + Math.cos((steep - 45) / 30 * Math.PI)) / 2;
  const theta = Math.atan(Math.max(-.6, Math.min(.6, below)) * fade * Math.tan(fovy / 2));
  return theta ? range * Math.sin(theta) / Math.cos(elevation - theta) : 0;
}

// The share of the whole picture's half-height below its middle that puts the aircraft `below` of the way down the
// part left uncovered, when panels cover `top` and `bottom` CSS pixels of a picture `height` pixels tall (a summary
// strip along the bottom of a phone). With almost nothing uncovered it keeps to the whole picture.
export function uncoveredBelow(height, top = 0, bottom = 0, below = CHASE.below) {
  if (!(height > 0)) return below;
  const t = Math.max(0, Math.min(height, Number(top) || 0)), b = Math.max(0, Math.min(height - t, Number(bottom) || 0));
  const open = height - t - b;
  if (open < height / 4 || (!t && !b)) return below;
  return (t + open / 2 * (1 + below) - height / 2) / (height / 2);
}

// The same move made to an offset held as an array (the camera glide's poses): carried round with the aircraft, then
// re-measured from the look point after its rise.
export function carryOffset(p, move) {
  const a = (move.turn || 0) * RAD, c = Math.cos(a), s = Math.sin(a);
  return [p[0] * c + p[1] * s, p[1] * c - p[0] * s, p[2] + (move.from || 0) - (move.to || 0)];
}

// The heading an aircraft of the map's entity scene is drawn with now (compass degrees), or NaN when its orientation
// is not known.
export function drawnHeading(scene, item, now) {
  const manual = scene?.manualSample?.(item);
  if (Number.isFinite(manual?.heading_deg)) return manual.heading_deg;
  const entity = item?.entity;
  if (!['ground_track', 'attitude'].includes(entity?.orientation_source)) return NaN;
  const heading = scene?.samples?.heading?.(entity.entity_id, now);
  return Number.isFinite(heading) ? heading : Number.isFinite(entity.heading_deg) ? entity.heading_deg : NaN;
}

export class ChaseFollow {
  constructor(settings = CHASE) {
    this.settings = settings; this.style = 'free';
    this.spring = new HeadingSpring(settings.omega, settings.step_s);
    this.cover = {top: 0, bottom: 0};
    this.reset();
  }
  // A new follow: the spring starts from the heading then and, in the heading style, the camera eases in behind.
  reset() {this.spring.reset(); this.key = null; this.at = null; this.heading = NaN; this.lift = 0; this.origin = null; this.settle = null;}
  setStyle(style) {
    const next = followStyle(style);
    if (next !== this.style) {this.style = next; this.settle = next === 'heading' ? {} : null;}
    return this.style;
  }
  // Back behind the aircraft at the chase height: the view's 기본 in the heading style.
  settleBehind() {
    if (this.style !== 'heading') return false;
    this.settle = {};
    return true;
  }
  // The operator moved the view: an easing in progress stops where it has got to.
  handTaken() {this.settle = null;}
  // How far the camera's frame stands above the aircraft: only while it is still the frame the last step set.
  liftAt(origin) {return this.lift && near(origin, this.origin) ? this.lift : 0;}

  /**
   * One frame of following. `offset` is the camera's offset from the frame it rides in now (east, north, up metres:
   * Cesium's camera.position under lookAt), `origin` that frame's origin and `anchor` the aircraft this frame (ECEF),
   * `up` the unit vertical at the anchor, `heading` the aircraft's compass heading (NaN when unknown), `now` the frame's
   * time (ms), `key` who is followed, `fovy` the picture's vertical angle (radians), `height` its height (CSS px).
   * `hold` leaves the camera as it is (the free way) for this frame. Rewrites `offset` to the camera's offset from the
   * point to look at, written to `aim` and returned with the move made (degrees turned, the lift before and after) and
   * whether an easing set the pose.
   */
  step({offset, origin, anchor, up, heading, now, key, fovy, height, aim = {x: 0, y: 0, z: 0}, hold = false}) {
    const s = this.settings, from = this.liftAt(origin);
    const c = {x: offset.x, y: offset.y, z: offset.z + from};
    if (key !== this.key) {
      this.spring.reset(); this.heading = NaN; this.key = key;
      if (this.style === 'heading') this.settle = {};
    }
    const dt = this.at === null || !(now > this.at) ? 0 : Math.min(s.step_s, (now - this.at) / 1000);
    if (this.at === null || now > this.at) this.at = now;
    const smooth = this.spring.update(heading, now);
    const chase = this.style === 'heading' && !hold;
    let turn = 0, settling = false;
    if (chase && Number.isFinite(smooth)) {
      if (Number.isFinite(this.heading)) {turn = smooth - this.heading; if (turn) turnOffset(c, turn, c);}
      const settle = this.settle;
      if (settle) {
        if (settle.started === undefined) {
          settle.started = now; settle.bearing = wrap(bearingOf(c) - smooth - 180); settle.elevation = elevationOf(c);
        }
        const t = Math.min(1, Math.max(0, (now - settle.started) / (s.settle_s * 1000))), k = t * t * (3 - 2 * t);
        placeOffset(smooth + 180 + settle.bearing * (1 - k), settle.elevation + (s.elevation_deg - settle.elevation) * k,
          Math.hypot(c.x, c.y, c.z), c);
        settling = true;
        if (t >= 1) this.settle = null;
      }
    }
    this.heading = smooth;
    const want = chase ? lookLift(c, fovy, uncoveredBelow(height, this.cover.top, this.cover.bottom, s.below)) : 0;
    let lift = hold ? 0 : dt > 0 ? from + (want - from) * -Math.expm1(-dt / s.lift_s) : from;
    if (!want && Math.abs(lift) < 1e-3) lift = 0;
    this.lift = lift;
    offset.x = c.x; offset.y = c.y; offset.z = c.z - lift;
    aim.x = anchor.x + up.x * lift; aim.y = anchor.y + up.y * lift; aim.z = anchor.z + up.z * lift;
    this.origin = {x: aim.x, y: aim.y, z: aim.z};
    return {aim, turn, from, to: lift, settling};
  }
}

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
  settle_s: 0.8,       // easing in behind the aircraft, and settle_turn_s more for coming half way round: three
  settle_turn_s: 2.2,  // seconds in all, as the move to a pressed aircraft takes (approach_path.js turnDuration)
  lift_s: 0.25,        // time constant of the look point rising, or settling back on the aircraft
  aside_s: 0.8,        // an aircraft whose approach was cut short glides to its place in the picture
  step_s: 0.1,         // the longest step taken at once: after a stall the spring and the lift catch up gradually
  gap_s: 1,            // after a longer one the view is round with the aircraft at once
});
// The outside view by the size of the aircraft (the longer of its measures, metres): one table for every aircraft that is
// followed, on the map (globe.js) and in the flight room (drone_view_angle.js ChaseOrbit). A map with nothing followed
// keeps its own limits.
export const OUTSIDE = Object.freeze({
  first: 2.5,          // sizes away at the first look, after 기본 and after the Home key
  nearest: .65,        // sizes away at the nearest: rotors, doors and people can be looked at
  least_m: .7,
  first_least_m: 6,    // a drone is flown by what lies round it: that stays in the picture
  farthest_m: 4000,    // in a flight room, which ends with its city; the map goes out to its own limit
  floor_m: 1.7,        // the eye over the ground: as high as a person's
  unknown_m: 12,       // an aircraft whose size is not known yet
  small_m: 5,          // smaller than this it is a drone: seen from close to the ground, and quicker in its heading
  small_floor_m: .18, small_omega: 6,
});
export function outsideView(size) {
  const o = OUTSIDE, known = Number.isFinite(size) && size > 0 ? size : o.unknown_m, small = known < o.small_m;
  const nearest = Math.max(o.least_m, known * o.nearest);
  return {range: Math.max(o.first_least_m, nearest, known * o.first), nearest, farthest: o.farthest_m,
    floor: small ? o.small_floor_m : o.floor_m, omega: small ? o.small_omega : CHASE.omega, elevation: CHASE.elevation_deg, small};
}
// How much further off the first look is on a touch screen, whose bars and rows of buttons leave a low band open: in a
// low, wide picture the lens's fixed angle lies across it, so the aircraft would fill that band.
export function outsideFit(width, height, touch = true) {
  if (!touch || !(width > 0 && height > 0)) return 1;
  const inset = width > height ? 100 : 208;
  return Math.max(1, Math.min(1.85, .235 * Math.max(width, height) / Math.max(1, height - 2 * inset)));
}
// 앞에서, 옆에서, 뒤에서: the way the camera looks, in degrees clockwise from the aircraft's heading.
export const SIDE_DEG = Object.freeze({front: 145, side: 90, rear: 28});
const RAD = Math.PI / 180, NOWHERE = Object.freeze({x: 0, y: 0, z: 0});
export const followStyle = chaseWay;
const wrap = degrees => degrees - 360 * Math.round(degrees / 360);
const scaled = (a, k) => ({x: a.x * k, y: a.y * k, z: a.z * k});
const near = (a, b) => Boolean(a && b) && Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3 && Math.abs(a.z - b.z) < 1e-3;

// A heading (compass degrees) followed by a critically damped spring. The value is unwrapped: it keeps counting past
// 360, so the difference between two frames is the turn made, whichever way round north it went.
export class HeadingSpring {
  constructor(omega = CHASE.omega, step = CHASE.step_s) {this.omega = omega; this.step = step; this.reset();}
  reset() {this.at = null; this.value = NaN; this.rate = 0;}
  // Round with it at once, counting on.
  snap(degrees, now) {this.value = Number.isFinite(this.value) ? this.value + wrap(degrees - this.value) : degrees; this.rate = 0; this.at = now;}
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
  const elevation = Math.atan2(offset.z, Math.hypot(offset.x, offset.y));
  return liftFor(offset, lookTilt(elevation, fovy, below));
}
// The same as the angle (radians) the camera looks over the aircraft, for a camera `elevation` radians above level.
export function lookTilt(elevation, fovy, below = CHASE.below) {
  if (!(fovy > 0 && fovy < Math.PI) || !Number.isFinite(below) || below === 0) return 0;
  return Math.atan(Math.max(-.6, Math.min(.6, below)) * levelShare(elevation) * Math.tan(fovy / 2));
}
function levelShare(elevation) {
  const steep = Math.abs(elevation) / RAD;
  return steep <= 45 ? 1 : steep >= 75 ? 0 : (1 + Math.cos((steep - 45) / 30 * Math.PI)) / 2;
}

// Aim beside the aircraft without moving the eye. For a yaw change a, a horizontal distance h
// becomes h*cos(a) forward and -h*sin(a) across. The screen x is the latter divided by depth.
// Leave the lens symmetric so terrain picking, depth effects and the cockpit use their usual rays.
function besideAircraft(c, fovy, across, below) {
  const h=Math.hypot(c.x,c.y), elevation=Math.atan2(c.z,h);
  const tilt=lookTilt(elevation,fovy,below);
  const q=across*Math.tan(fovy/2)*levelShare(elevation)*Math.cos(tilt);
  if(!q||h<1e-6)return NOWHERE;
  const sin=Math.max(-.8,Math.min(.8,-q*Math.hypot(h,c.z)/(h*Math.hypot(1,q))));
  const cos=Math.sqrt(1-sin*sin);
  return {x:sin*(c.x*sin-c.y*cos),y:sin*(c.y*sin+c.x*cos),z:0};
}
// The camera stays on an orbit about the hull. Only its line of sight changes to make room for panels.
// Resolve the lateral offset first, then measure vertical framing in that same plane.
export function aircraftFraming(c, fovy, across, down) {
  const side = across ? besideAircraft(c, fovy, across, down) : NOWHERE;
  const along = side === NOWHERE ? c : {x: c.x - side.x, y: c.y - side.y, z: c.z};
  const lift = down ? lookLift(along, fovy, down) : 0;
  return {side, lift};
}

// The height above the aircraft of the point that a camera at `offset` sees `tilt` radians over it.
export function liftFor(offset, tilt) {
  const range = Math.hypot(offset.x, offset.y, offset.z), elevation = Math.atan2(offset.z, Math.hypot(offset.x, offset.y));
  return range > 0 && tilt ? range * Math.sin(tilt) / Math.cos(elevation - tilt) : 0;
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
  const a = (move.turn || 0) * RAD, c = Math.cos(a), s = Math.sin(a), held = move.held ?? NOWHERE, left = move.left ?? NOWHERE;
  const x = p[0] + held.x, y = p[1] + held.y;
  return [x * c + y * s - left.x, y * c - x * s - left.y, p[2] + (move.from || 0) + held.z - (move.to || 0) - left.z];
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
  reset() {this.spring.reset(); this.key = null; this.at = null; this.heading = NaN; this.lift = 0; this.aside = null; this.origin = null; this.settle = null; this.leapt = false; this.across = this.down = 0; this.shift = NOWHERE;}
  // The aircraft is at another time of its flight than a moment ago (a day played from elsewhere, a slider): that is no
  // turn to follow. The view goes round with it in that very frame and keeps its place.
  leap() {this.leapt = true;}
  turned(heading, now) {
    const {spring} = this, leapt = this.leapt || spring.at !== null && now - spring.at > this.settings.gap_s * 1000;
    if (leapt && Number.isFinite(heading)) {spring.snap(heading, now); this.leapt = false;}
    return spring.update(heading, now);
  }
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
  // From the front, a side or the rear quarter (SIDE_DEG): the same easing to that side of the aircraft, at the height it
  // is seen from now. In the free way the camera keeps the bearing it has come to.
  settleBeside(degrees) {
    if (!Number.isFinite(degrees)) return false;
    this.settle = {to: degrees, level: true};
    return true;
  }
  // The operator moved the view: an easing in progress stops where it has got to.
  handTaken() {this.settle = null;}
  // A move that ends riding with this aircraft (globe.js focus) asks every frame where that is now: the heading the
  // camera turns with (degrees, counting on past 360) and its height above level. The move so ends behind an aircraft
  // that has been turning meanwhile, on the very spring that then keeps it there. Null in the free way, and while the
  // heading is not known.
  seat({heading, now, key}) {
    if (this.style !== 'heading') return null;
    if (key !== this.key) {this.reset(); this.key = key;}
    const smooth = this.turned(heading, now);
    return Number.isFinite(smooth) ? {heading: smooth, elevation: this.settings.elevation_deg} : null;
  }
  // The move is over: the camera rides on from where it stands, looking `lift` metres over the aircraft at `origin`, with
  // nothing left to ease in. Where a hand has stopped it on the way, it looks `aside` (metres east, north and up) past
  // that as well, and the aircraft glides to its place in the picture from there.
  take({key, now, origin, lift = 0, aside = null, across = 0, down, side = NOWHERE}) {
    if (key !== this.key) {this.reset(); this.key = key;}
    this.heading = this.spring.value; this.at = now; this.settle = null;
    this.lift = lift; this.origin = {x: origin.x, y: origin.y, z: origin.z};
    this.aside = aside && Math.hypot(aside.x, aside.y, aside.z) > 1e-3 ? {from: {...aside}, now: {...aside}, began: now} : null;
    this.shift = this.aside?.now ?? side;
    this.across = across;
    this.down = down ?? (lift ? null : 0);
  }
  // How far the camera's frame stands above the aircraft: only while it is still the frame the last step set.
  liftAt(origin) {return this.lift && near(origin, this.origin) ? this.lift : 0;}
  // An open panel and a move a hand stopped can each shift the view beside the aircraft.
  asideAt(origin) {return this.shift !== NOWHERE && near(origin, this.origin) ? this.shift : NOWHERE;}

  /**
   * One frame of following. `offset` is the camera's offset from the frame it rides in now (east, north, up metres:
   * Cesium's camera.position under lookAt), `origin` that frame's origin and `anchor` the aircraft this frame (ECEF),
   * `up` the unit vertical at the anchor, `heading` the aircraft's compass heading (NaN when unknown), `now` the frame's
   * time (ms), `key` who is followed, `fovy` the picture's vertical angle (radians), `height` its height (CSS px).
   * `hold` leaves the camera as it is (the free way) for this frame. Rewrites `offset` to the camera's offset from the
   * point to look at, written to `aim` and returned with the move made (degrees turned, the lift before and after) and
   * whether an easing set the pose, and whether the point is `off` the aircraft.
   */
  step({offset, origin, anchor, up, heading, now, key, fovy, height, below = this.settings.below, across = 0, aim = {x: 0, y: 0, z: 0}, hold = false}) {
    const s = this.settings, from = this.liftAt(origin), held = this.asideAt(origin);
    const c = {x: offset.x + held.x, y: offset.y + held.y, z: offset.z + from + held.z};
    if (key !== this.key) {
      this.spring.reset(); this.leapt = false; this.heading = NaN; this.key = key;
      if (this.style === 'heading') this.settle = {};
    }
    const dt = this.at === null || !(now > this.at) ? 0 : Math.min(s.step_s, (now - this.at) / 1000);
    if (this.at === null || now > this.at) this.at = now;
    const smooth = this.turned(heading, now);
    const chase = this.style === 'heading' && !hold;
    let turn = 0, settling = false;
    if (!hold && Number.isFinite(smooth)) {
      if (chase && Number.isFinite(this.heading)) {turn = smooth - this.heading; if (turn) turnOffset(c, turn, c);}
      const settle = this.settle;
      if (settle) {
        const to = settle.to ?? 0;
        if (settle.started === undefined) {
          settle.started = now; settle.bearing = wrap(bearingOf(c) - smooth - 180 - to); settle.elevation = elevationOf(c);
          settle.ms = 1000 * (s.settle_s + s.settle_turn_s * Math.abs(settle.bearing) / 180);
        }
        const t = Math.min(1, Math.max(0, (now - settle.started) / settle.ms)), k = t * t * (3 - 2 * t);
        const level = settle.level ? settle.elevation : s.elevation_deg;
        placeOffset(smooth + 180 + to + settle.bearing * (1 - k), settle.elevation + (level - settle.elevation) * k,
          Math.hypot(c.x, c.y, c.z), c);
        settling = true;
        if (t >= 1) this.settle = null;
      }
    }
    this.heading = smooth;
    const framing = !hold && (chase || below === 0);
    const down = framing ? uncoveredBelow(height, this.cover.top, this.cover.bottom, below) : 0;
    const goal = framing && Number.isFinite(across) ? across : 0;
    this.across += (goal-this.across)*-Math.expm1(-dt/.16);
    if(hold || Math.abs(goal-this.across)<1e-5)this.across=goal;
    // Smooth changes of layout, never a change in the length or angle of the arm.
    if (this.down === null || hold) this.down = down;
    this.down += (down - this.down) * -Math.expm1(-dt / s.lift_s);
    if (Math.abs(down - this.down) < 1e-5) this.down = down;
    const {side, lift} = aircraftFraming(c, fovy, this.across, this.down);
    this.lift = lift;
    const gone = !this.aside || (this.origin && held === NOWHERE) || hold ? 1 : Math.min(1, Math.max(0, (now - this.aside.began) / (s.aside_s * 1000)));
    const share = 1 - gone * gone * (3 - 2 * gone);
    let left = side;
    if (share > 0) {
      const moving = this.aside.now = scaled(this.aside.from, share);
      left = {x:moving.x+side.x, y:moving.y+side.y, z:moving.z};
    } else this.aside = null;
    this.shift = left;
    offset.x = c.x - left.x; offset.y = c.y - left.y; offset.z = c.z - lift - left.z;
    const rise = lift + left.z;
    aim.x = anchor.x + up.x * rise; aim.y = anchor.y + up.y * rise; aim.z = anchor.z + up.z * rise;
    if (left !== NOWHERE) {
      const flat = Math.hypot(up.x, up.y), ex = flat ? -up.y / flat : 1, ey = flat ? up.x / flat : 0;   // east; north is up × east
      aim.x += ex * left.x - up.z * ey * left.y; aim.y += ey * left.x + up.z * ex * left.y; aim.z += (up.x * ey - up.y * ex) * left.y;
    }
    this.origin = {x: aim.x, y: aim.y, z: aim.z};
    return {aim, turn, from, to: lift, held, left, settling, off: Boolean(lift) || left !== NOWHERE};
  }
}

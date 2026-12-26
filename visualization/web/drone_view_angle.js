// The angle the drone field's main picture takes in. The pilot's own view is wide, as a person's
// is: standing at the field one sees the aircraft and the ground, the sky and the other places
// round it together, and a narrow picture of the aircraft alone leaves the rest out of sight. The
// chase and overhead views are cameras, and keep the narrower picture they were composed for.
// Presentation only: nothing here touches the flight.
import {CHASE, HeadingSpring} from './chase_follow.js';
import {CHASE_WAY_KEY, chaseWay} from './flight_views.js';

// Horizontal angle for the pilot's view (the larger side of the picture, as Cesium reads it).
export const GROUND_FOV_DEG = 90;
export const CAMERA_FOV_DEG = 60;
// What the pilot may choose for their own view: from the camera angle to a very wide one. The widest
// was 110; the pilot asked to be able to draw back further (2026-11-22 user request). At 140 a flat
// picture stretches what is at its sides a good deal, as the widest setting of a game does; past
// that the sides are mostly stretch.
export const GROUND_FOV_MIN = 60;
export const GROUND_FOV_MAX = 140;
export const GROUND_FOV_STEP = 5;
export const VDT_FOV_MIN = 20;
export const VDT_FOV_MAX = 150;
export const PILOT_FOV_DEG = 80;
// How fast the angle follows a change of view, per second (about a fifth of a second to settle).
const EASE_PER_SECOND = 6;

// A chosen angle kept inside what the view allows; anything that is not a number is the default.
function clampFov(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
}
export const clampGroundFov = (value, vdt = false) =>
  clampFov(value, vdt ? VDT_FOV_MIN : GROUND_FOV_MIN, vdt ? VDT_FOV_MAX : GROUND_FOV_MAX, GROUND_FOV_DEG);
export const clampPilotFov = value => clampFov(value, VDT_FOV_MIN, VDT_FOV_MAX, PILOT_FOV_DEG);

export function fovForView(view, ground = GROUND_FOV_DEG, pilot = PILOT_FOV_DEG, vdt = false) {
  if (view === 'ground') return clampGroundFov(ground, vdt);
  if (view === 'pilot') return clampPilotFov(pilot);
  return CAMERA_FOV_DEG;
}

// The mouse wheel over the pilot's picture changes the same angle: turned toward the viewer the
// picture draws back (wider), turned away it closes in. One notch of an ordinary wheel is one step
// of the slider. A wheel reports its travel in pixels, about 100 a notch, less with the page zoomed,
// and a touchpad a few at a time; so the travel is turned into degrees in proportion, and what does
// not yet make a whole degree is kept for the next event.
const WHEEL_NOTCH_PX = 100;
const WHEEL_LINE_PX = WHEEL_NOTCH_PX / 3, WHEEL_PAGE_PX = WHEEL_NOTCH_PX * 3;   // wheels that report lines or pages
export function wheelPixels(deltaY, deltaMode = 0) {
  return Number.isFinite(deltaY) ? deltaY * (deltaMode === 1 ? WHEEL_LINE_PX : deltaMode === 2 ? WHEEL_PAGE_PX : 1) : 0;
}

// `rest`: travel kept from the events before (pixels). Returns the whole degrees to add to the angle
// and the travel still kept. A turn the other way starts afresh.
export function wheelAngle(rest, deltaY, deltaMode = 0) {
  const kept = Number.isFinite(rest) ? rest : 0;
  if (!Number.isFinite(deltaY) || deltaY === 0) return {degrees: 0, rest: kept};
  const pixels = wheelPixels(deltaY, deltaMode);
  const travel = (kept * pixels < 0 ? 0 : kept) + pixels;
  const degrees = Math.trunc(travel * GROUND_FOV_STEP / WHEEL_NOTCH_PX);
  return {degrees, rest: travel - degrees * WHEEL_NOTCH_PX / GROUND_FOV_STEP};
}

// The chase camera orbits the model origin. Its angles are relative to the nose and the local
// horizon, so the pilot can keep watching the same side through a turn without inheriting roll.
const RAD = Math.PI / 180;
const ORBIT_DEG_PER_PIXEL = .25;
const ORBIT_LIMIT_DEG = 85;
export const CHASE_GROUND_CLEARANCE_M = .18;
// The point the chase camera turns round may be moved off the aircraft: up or down, and to either side
// (2026-12-03 user request: the view moved up and down, not only turned). The aircraft then sits off the middle of
// the picture. The shift is kept as a share of the camera's distance, so the aircraft keeps its place in the picture
// as the camera closes in or draws back; at these limits it is still inside a 60° picture.
export const PIVOT_UP_LIMIT = .3, PIVOT_SIDE_LIMIT = .5, PIVOT_STEP = .05;
const clampShare = (value, limit) => Math.max(-limit, Math.min(limit, value));
// Two ways of keeping to the aircraft (2026-12-16 user request, the same two as the map's follow, chase_follow.js):
// 'heading' turns with it on a spring arm and puts it low in the clear part of the picture; 'free' keeps its own
// bearing over the ground while the aircraft yaws under it. A drone yaws quicker than an air taxi, so its spring is
// stiffer: a 90°/s pirouette is followed about 30° late, and a 2 Hz yaw ripple is kept to a fifth of itself.
// The choice is the map's too: one name for every flight (flight_views.js). What was chosen here before that is read once.
const OLD_CHASE_KEY = 'aerodt.drone.chaseStyle';
export function readChaseWay(storage) {
  try {
    const old = storage?.getItem(OLD_CHASE_KEY);
    if (old) {
      storage.removeItem(OLD_CHASE_KEY);
      if (!storage.getItem(CHASE_WAY_KEY)) storage.setItem(CHASE_WAY_KEY, chaseWay(old));
    }
    return chaseWay(storage?.getItem(CHASE_WAY_KEY));
  } catch {
    return chaseWay(null);   // a private window keeps nothing
  }
}
export function saveChaseWay(storage, way) {
  try {storage?.setItem(CHASE_WAY_KEY, chaseWay(way));} catch { /* not kept */ }
}
export const DRONE_CHASE_OMEGA = 6;
const wrapDegrees = degrees => degrees - 360 * Math.round(degrees / 360);
// Looking steeply down or up there is no lower middle of the picture to keep: the shift fades out from 45° to 75°.
const steepFade = degrees => {const steep = Math.abs(degrees); return steep <= 45 ? 1 : steep >= 75 ? 0 : (1 + Math.cos((steep - 45) / 30 * Math.PI)) / 2;};
export class ChaseOrbit {
  constructor(model, {vdt = false, onStand = false, style = 'heading'} = {}) {
    this.style = style === 'free' ? 'free' : 'heading';
    this.spring = new HeadingSpring(DRONE_CHASE_OMEGA);
    this.heading = NaN;   // the heading the camera turns with, through the spring
    this.base = NaN;      // the free way: the heading its bearing is counted from, held
    this.framing = 0;     // how far below the middle of the clear picture the aircraft is to sit (radians)
    this.framed = 0;      // the same, as eased
    const span = model?.span_m ?? .6;
    this.clearance = model?.clearance_m ?? 0;
    this.groundHeight = 0;  // Last terrain height under the eye, relative to the field origin.
    const aft = 4.9 + span * 1.25, rise = 2.25 + span - this.clearance;
    this.azimuth = this.targetAzimuth = 0;
    this.elevation = this.targetElevation = Math.atan2(rise, aft) / RAD;
    // Leave instrument space on both sides at the initial VDT chase zoom.
    this.range = this.targetRange = Math.max(Math.hypot(aft, rise),vdt?span*2.55:0);
    this.minRange = Math.max(.7, span * (vdt ? .7 : 1));
    this.maxRange = this.range * (vdt ? 32 : 16);
    // Where the orbit's centre is, from the aircraft: up and to the right of the picture, in shares of the distance.
    this.pivotUp = this.targetPivotUp = 0;
    this.pivotSide = this.targetPivotSide = 0;
    if (onStand) {
      this.onStand = true;
      this.azimuth = this.targetAzimuth = span > 6 ? 132 : -133;
      this.elevation = this.targetElevation = span > 6 ? 13 : 17;
      this.range = this.targetRange = Math.max(.96, span * 2.06, this.minRange);
      this.pivotUp = this.targetPivotUp = span > 6 ? .038 : .01;
      this.flightRange = Math.max(this.range, span * (vdt ? 2.65 : 2.4));
    }
  }

  // The view comes back from another one: at once where it stands by now, with the heading of now. What the orbit was
  // still easing to when it was left (the move from the stand, an old heading) is no swing round the aircraft later.
  // `flying`: the aircraft left its stand while it was seen from its seat, and nobody told this view.
  arrive(flying = false) {
    if (flying) this.trackFlight();
    if (this.onStand) return;
    this.spring.reset();
    this.tracking = false;
    this.azimuth = this.targetAzimuth;
    this.elevation = this.targetElevation;
    this.range = this.targetRange;
    this.pivotUp = this.targetPivotUp;
    this.pivotSide = this.targetPivotSide;
  }

  // A change of way keeps the picture where it is: the bearing is carried across, and to the heading the camera then
  // eases in behind the aircraft at the flight's height.
  setStyle(style) {
    const next = style === 'free' ? 'free' : 'heading';
    if (next === this.style) return next;
    const live = Number.isFinite(this.heading) ? this.heading : 0;
    if (next === 'free') this.base = live;
    else {
      this.azimuth = wrapDegrees(this.azimuth + (Number.isFinite(this.base) ? this.base : live) - live);
      this.base = NaN;
      this.tracking = true;
      this.targetAzimuth = 0;
      this.targetElevation = 15;
    }
    this.style = next;
    return next;
  }

  // Held to the heading, the aircraft sits a third of the way from the middle to the bottom of the clear band of
  // the picture (`clear`: the share of its height left clear, the band centred by the scene's own pitch).
  frame(fovy, clear = 1) {
    const share = Number.isFinite(clear) && clear > 0 ? Math.min(1, clear) : 1;
    this.framing = fovy > 0 && fovy < Math.PI ? Math.atan(CHASE.below * share * Math.tan(fovy / 2)) : 0;
  }

  // Inspect the nose and one side on the stand. When control passes to the pilot,
  // ease behind the aircraft once. Never undo a framing chosen by the user.
  trackFlight() {
    if (!this.onStand) return;
    this.onStand = false;
    this.tracking = true;
    this.targetAzimuth = 0;
    this.targetElevation = 15;
    this.targetRange = this.flightRange;
  }

  minimumRise(altitude, range) {
    return Math.max(-range, Math.min(.99 * range, this.groundHeight + CHASE_GROUND_CLEARANCE_M - altitude - this.clearance));
  }

  // The rise is from the orbit's centre, which is above the aircraft by its shift.
  minimumElevation(altitude = Infinity) {
    const range = this.targetRange;
    return Math.max(-ORBIT_LIMIT_DEG, Math.asin(this.minimumRise(altitude + this.targetPivotUp * range, range) / range) / RAD);
  }

  // A touch can interrupt the long automatic move from the stand. Start at
  // the visible pose once, then accumulate every hand delta between frames.
  takeControl() {
    this.manuallyFramed = true;
    this.onStand = false;
    if (!this.tracking) return;
    this.tracking = false;
    this.targetAzimuth = this.azimuth;
    this.targetElevation = this.elevation;
    this.targetRange = this.range;
  }

  setElevation(degrees, altitude) {
    this.takeControl();
    const floor = this.minimumElevation(altitude);
    this.elevation = Math.max(floor, this.elevation);
    this.targetElevation = Math.max(floor, Math.min(ORBIT_LIMIT_DEG, degrees));
  }

  raise(degrees, altitude) {
    this.takeControl();
    // Start at the reachable height after a descent so the first upward input lifts the eye.
    this.setElevation(Math.max(this.minimumElevation(altitude), this.targetElevation) + degrees, altitude);
  }

  drag(dx, dy, altitude) {
    this.takeControl();
    this.targetAzimuth += dx * ORBIT_DEG_PER_PIXEL;
    if (dy) this.raise(dy * ORBIT_DEG_PER_PIXEL, altitude);
  }

  zoom(factor) {
    this.takeControl();
    this.targetRange = Math.max(this.minRange, Math.min(this.maxRange, this.targetRange * factor));
  }

  // The centre moved by shares of the distance: `up` raises it, `side` moves it to the right of the picture.
  movePivot(side, up) {
    this.takeControl();
    if (Number.isFinite(side)) this.targetPivotSide = clampShare(this.targetPivotSide + side, PIVOT_SIDE_LIMIT);
    if (Number.isFinite(up)) this.targetPivotUp = clampShare(this.targetPivotUp + up, PIVOT_UP_LIMIT);
  }

  // A drag of the picture, `share` of the distance a pixel (from the picture's height and angle): the ground and the
  // aircraft go with the pointer, as a map does when it is held and moved.
  pan(dx, dy, share) {
    const each = Number.isFinite(share) && share > 0 ? share : .0012;
    this.movePivot(-dx * each, dy * each);
  }

  centrePivot() {
    this.takeControl();
    this.targetPivotSide = this.targetPivotUp = 0;
  }

  // How far the centre is set above the aircraft (metres), for the readout.
  pivotHeight() {
    return this.targetPivotUp * this.targetRange;
  }

  // Only the user's offset eases. The orbit centre uses the very same position as the aircraft on this frame.
  advance(seconds, reducedMotion) {
    // Most of a direct drag should reach the next picture, even at 30 Hz.
    // Keep the deliberate move from the stand separate from hand movement.
    const blend = reducedMotion || !(seconds > 0) ? 1 : -Math.expm1(-seconds / (this.tracking ? .32 : .02));
    this.azimuth += (this.targetAzimuth - this.azimuth) * blend;
    if (this.tracking && Math.abs(this.targetAzimuth - this.azimuth) < .02) this.tracking = false;
    this.elevation += (this.targetElevation - this.elevation) * blend;
    this.range += (this.targetRange - this.range) * blend;
    this.pivotUp += (this.targetPivotUp - this.pivotUp) * blend;
    this.pivotSide += (this.targetPivotSide - this.pivotSide) * blend;
    // The aircraft's place low in the picture comes and goes with the way, eased like the look point on the map.
    const framing = this.style === 'heading' ? this.framing : 0;
    this.framed = reducedMotion || !(seconds > 0) ? framing : this.framed + (framing - this.framed) * -Math.expm1(-seconds / CHASE.lift_s);
    this.reduced = Boolean(reducedMotion);
  }

  // The eye, and the centre it looks at and turns round (`pivot`), in the flight frame. With the frame's time (ms)
  // the heading goes through the spring arm; without it, or with reduced motion, it is taken as it is.
  eye(state, now) {
    const raw = state.heading_deg ?? 0;
    const live = this.heading = Number.isFinite(now) && !this.reduced ? this.spring.update(raw, now) : raw;
    if (this.style === 'free' && !Number.isFinite(this.base)) this.base = live;
    const facing = (this.style === 'free' ? this.base : live) + this.azimuth, f = facing * RAD;
    // Looking at a point above the aircraft puts it below the middle: `framed` below, seen from this elevation.
    const theta = this.framed * steepFade(this.elevation);
    const framing = theta ? Math.sin(theta) / Math.cos(this.elevation * RAD + theta) : 0;
    const side = this.pivotSide * this.range, lift = (this.pivotUp + framing) * this.range;
    const north = state.north_m - side * Math.sin(f), east = state.east_m + side * Math.cos(f);
    const center = state.altitude_m + this.clearance + lift;
    // At the field floor, keep the orbit radius as the aircraft settles even if it was being watched from below.
    const rise = Math.max(Math.sin(this.elevation * RAD) * this.range, this.minimumRise(state.altitude_m + lift, this.range));
    const horizontal = Math.sqrt(this.range * this.range - rise * rise);
    return {north_m: north - horizontal * Math.cos(f), east_m: east - horizontal * Math.sin(f), up_m: center + rise,
      facing_deg: facing, onboard: false, pivot: {north_m: north, east_m: east, up_m: center}};
  }
}

// How much further than its far wall a picture reaches at its corners. A picture ends at a flat
// wall `far` away along its middle, so off the middle it shows things further off than that: by 1
// over the cosine of the angle off the middle, most at the corners. `fovDeg` is the angle across the
// picture's longer side and `aspect` its width over its height.
export function cornerReach(fovDeg, aspect = 16 / 9) {
  const long = Math.tan(Math.min(179, Math.max(1, Number(fovDeg) || CAMERA_FOV_DEG)) * Math.PI / 360);
  const shape = Number.isFinite(aspect) && aspect > 0 ? Math.min(aspect, 1 / aspect) : 1;
  return Math.hypot(1, long, long * shape);
}

// The angle after `seconds` more, moving from `current` toward the view's own. With reduced motion
// or no time passed (the first frame) it is there at once.
export function easedFov(current, view, seconds, reducedMotion = false, ground, pilot, vdt) {
  const want = fovForView(view, ground, pilot, vdt);
  if (!Number.isFinite(current) || reducedMotion || !(seconds > 0)) return want;
  const next = current + (want - current) * Math.min(1, seconds * EASE_PER_SECOND);
  return Math.abs(want - next) < .1 ? want : next;
}

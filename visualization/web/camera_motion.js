// Camera distances are metres (2D: orthographic width). Motion uses a monotonic
// wall clock, never the paused, accelerated or reversed orbital analysis clock.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
export const cameraNow = () => globalThis.performance?.now?.() ?? Date.now();
export const cameraEase = t => t * t * (3 - 2 * t);
// A ground look-ahead for the two independent cache users: building indexes and imagery parents.
// Samples and results are in degrees. Two consecutive strides in roughly the same direction are
// required. Never extrapolate a cut, a missed pick or a stalled frame, or drive the camera from this.
export class GroundLead {
  next(point, now) {
    const before = this.before, last = this.stride;
    this.before = this.stride = null;
    if (!point || !Number.isFinite(point.longitude + point.latitude + now)) return null;
    const {longitude, latitude} = point;
    this.before = {longitude, latitude, now};
    if (!before) return null;
    const dt = now - before.now;
    if (dt < 80 || dt > 550) return null;
    const dx = longitude - before.longitude, dy = latitude - before.latitude;
    const east = dx * Math.cos(latitude * Math.PI / 180), length = Math.hypot(east, dy);
    const metres = length * (6378137 * Math.PI / 180);
    if (metres < 2 || metres > 1200) return null;
    this.stride = {east, dy, length};
    if (!last || last.east * east + last.dy * dy < .75 * last.length * length) return null;
    const scale = Math.min(420 / dt, 1000 / metres);
    return {longitude: longitude + dx * scale, latitude: latitude + dy * scale};
  }
}
// What the hand asks of the view of a followed aircraft, one rule for the map (globe.js) and for the flight room
// (drone_view_angle.js ChaseOrbit).
//   The wheel: about 3 % of the distance a notch. A slow frame never batches several notches into one jump: what a
//   picture may take is bounded. The accepted zoom settles over a short wall-clock interval.
//   A drag: the engine's own turn, 1.77 of a full circle across the picture and of half a circle over its height.
export const HAND = Object.freeze({wheel: .00028, wheel_most_px: 120, line_px: 16, across_deg: 1.77 * 360, over_deg: 1.77 * 180});
export function queueWheel(queued, deltaY, deltaMode = 0, page = 800, most = HAND.wheel_most_px) {
  const pixels = deltaY * (deltaMode === 1 ? HAND.line_px : deltaMode === 2 ? page : 1), kept = queued || 0;
  if (!Number.isFinite(pixels) || !pixels) return kept;
  return clamp((Math.sign(kept) === Math.sign(pixels) ? kept : 0) + pixels, -most, most);
}
// Remaining error in logarithmic range, in the same pixels as queueWheel. An exact critically damped step gives
// the same distance at 30 and 120 Hz. A reversal starts from rest, a stalled frame cannot swallow a whole notch.
export function wheelStep(pixels, velocity, seconds, instant = false) {
  const dt = clamp(seconds, 0, .05), omega = 36;
  const v = pixels * velocity < 0 ? velocity : 0;
  const b = v + omega * pixels, e = Math.exp(-omega * dt);
  const left = (pixels + b * dt) * e;
  if (instant || left * pixels <= 0 || Math.abs(left) < .025)
    return {step: pixels, remaining: 0, velocity: 0};
  return {step: pixels - left, remaining: left, velocity: (v - omega * b * dt) * e};
}
// A distance on its way to another one after `ms` more: what the buttons and the slider ask for.
export function easeRange(current, target, ms) {
  const step = clamp(Math.log(target / current) * -Math.expm1(-ms / 230), -ms * .009, ms * .009);
  return current * Math.exp(step);
}

export class CameraRangeMotion {
  constructor({ now = cameraNow } = {}) {
    this.now = now;
    this.cancel();
  }

  get active() { return this.target !== null; }

  cancel() {
    this.target = null;
    this.direction = 0;
    this.stamp = null;
  }

  moveTo(current, target) {
    if (!(current > 0) || !Number.isFinite(current) || !(target > 0) || !Number.isFinite(target)) return false;
    if (!this.active) this.stamp = this.now();
    this.direction = Math.sign(current - target);
    this.target = target;
    return true;
  }

  wheel(current, delta, { minimum = 1, maximum = Number.MAX_VALUE, focusRange = 0 } = {}) {
    if (!Number.isFinite(delta) || !delta || !(current > 0) || !Number.isFinite(current)) return false;
    // Accumulate same-direction input, but reverse from the displayed distance,
    // not from an unseen goal. A reverse wheel immediately cancels auto-approach.
    const base = this.active && Math.sign(delta) === this.direction ? this.target : current;
    const gain = .0012 + (focusRange > 0 ? clamp(Math.log(base / (focusRange * 5)) * .0009, 0, .006) : 0);
    let target = base * Math.exp(-clamp(delta, -240, 240) * gain);
    if (delta > 0 && focusRange > 0 && base > focusRange * 8 && target <= Math.max(20_000, focusRange * 100)) {
      target = focusRange;
    }
    // Continued input during the approach must not drive through the model.
    if (delta > 0 && focusRange > 0 && current > focusRange * 8 && base <= focusRange) target = focusRange;
    return this.moveTo(current, clamp(target, minimum, maximum));
  }

  advance(current) {
    if (!this.active) return current;
    if (!(current > 0) || !Number.isFinite(current)) { this.cancel(); return current; }
    const now = this.now();
    // Dropped/background frames are not replayed as a single huge camera jump.
    const dt = clamp(now - this.stamp, 0, 50);
    this.stamp = now;
    const error = Math.log(this.target / current);
    if (Math.abs(error) < 1e-5) {
      const target = this.target; this.cancel(); return target;
    }
    return easeRange(current, this.target, dt);
  }
}

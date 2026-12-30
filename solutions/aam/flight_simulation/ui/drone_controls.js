// Mode 2 on two hands: left throttle/yaw, right pitch/roll. Pushing the right stick forward lowers the nose.
// What each key is called stands in flight_views.js. Z and X climb and descend however the aircraft flies.
const lateral = {right: [['ArrowRight'], ['ArrowLeft']], yaw: [['KeyD', 'KeyE'], ['KeyA', 'KeyQ']]};
const HOVER_KEYS = {...lateral, forward: [['ArrowUp'], ['ArrowDown']],
  climb: [['KeyW', 'KeyZ', 'KeyR'], ['KeyS', 'KeyX', 'KeyF']]};
const WING_KEYS = {...lateral, forward: [['KeyW'], ['KeyS']],
  climb: [['ArrowDown', 'KeyZ', 'KeyR'], ['ArrowUp', 'KeyX', 'KeyF']]};
// Flown from a map with one hand, along the body's own axes: W and S forward and back, A and D left and right,
// Q and E turn, Z up and X down. The arrows move it as W, A, S and D do.
const DIRECT_KEYS = {forward: [['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']], right: [['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']],
  yaw: [['KeyE'], ['KeyQ']], climb: [['KeyZ'], ['KeyX']]};
const PROFILES = {vdt: HOVER_KEYS, conventional: WING_KEYS, cruise: WING_KEYS, multirotor: HOVER_KEYS, direct: DIRECT_KEYS};
const MOVEMENT_KEYS = new Set(Object.values(HOVER_KEYS).flat(2));
// Held with any of them: a quarter of the way, as in the seat over the map (manual_flight_input.js).
const FINE_KEYS = ['ShiftLeft', 'ShiftRight'];
const FINE = .25;

export const movementKey = code => MOVEMENT_KEYS.has(code);
export const fineKey = code => FINE_KEYS.includes(code);

export function canResumeVdtLanding(state) {
  return state?.phase === 'landing' && !state.grounded && !state.paused && state.battery_pct > 4;
}

export function onboardAttitude(state, bodyMounted) {
  return {
    pitch_deg: state.gimbal_deg + (bodyMounted ? state.pitch_deg : 0),
    roll_deg: bodyMounted ? state.roll_deg : 0,
  };
}

export function flightAxes(keys, axes = HOVER_KEYS) {
  return Object.fromEntries(Object.entries(axes).map(([axis, [positive, negative]]) =>
    [axis, Number(positive.some(code => keys.has(code))) - Number(negative.some(code => keys.has(code)))]));
}

// The flight socket samples inputs every 40 ms. A shorter key press still needs
// to reach one simulation step, with a little room for scheduling jitter.
const MIN_TAP_MS = 64;
const MAX_TAP_MS = 200;
const KEEPALIVE_MS = 70;
const STICK_INTERVAL_MS = 20;

export class FlightKeyboard {
  constructor(window, send, {family = 'vdt', onChange = () => {}, confirmTouch} = {}) {
    this.window = window;
    this.send = send;
    this.onChange = onChange;
    this.confirmTouch = confirmTouch;
    this.axes = PROFILES[family];
    this.touchRevision = 0;
    // A physical key and several fingers may all hold the same control.
    this.keys = new Map();
    this.held = flightAxes(this.keys, this.axes);
    this.lastSent = this.held;
    this.lastSentAt = -Infinity;
    this.taps = {};
    this.reports = 0;
    this.nextTapReport = Infinity;
  }

  observeStep(time) {
    if (!Number.isFinite(time) || time === this.lastStep) return;
    this.lastStep = time;
    this.reports++;
    if (this.reports >= this.nextTapReport) this.flush();
  }

  setProfile(profile) {
    const axes = PROFILES[profile];
    if (this.axes === axes) return;
    const next = flightAxes(this.keys, axes);
    // Move held controls atomically. Let an already released tap finish its sample
    // and preserve the minimum hold on axes that stay assigned, such as yaw.
    for (const axis of Object.keys(next)) {
      if (this.held[axis] && !next[axis]) delete this.taps[axis];
    }
    this.axes = axes;
    this.flush();
    this.onChange();
  }

  press(code, source = code) {
    const sources = this.keys.get(code);
    if (sources) {sources.add(source); return;}
    this.keys.set(code, new Set([source]));
    this.flush();
    this.onChange();
  }

  release(code, source = code) {
    const sources = this.keys.get(code);
    if (!sources?.delete(source) || sources.size) return;
    this.keys.delete(code);
    this.flush();
    this.onChange();
  }

  releaseAll() {
    const changed = this.keys.size > 0;
    this.sticks = null;
    this.keys.clear();
    this.taps = {};
    this.flush();
    if (changed) this.onChange();
  }

  // A continuous input does not get the minimum keyboard tap duration.
  // Coalesce travel, never the start or release of either hand. Two pointer
  // moves can arrive together just before a long Cesium frame.
  setSticks(value) {
    const old = this.sticks;
    if (value) this.touchRevision++;
    this.sticks = value;
    const stoppedOrReversed = !value || old && Object.keys(old).some(axis => old[axis] && old[axis]*value[axis]<=0);
    const started = old && value && ((!old.lx && !old.ly && (value.lx || value.ly)) ||
      (!old.rx && !old.ry && (value.rx || value.ry)));
    const paired = value && (value.lx || value.ly) && (value.rx || value.ry);
    const due = this.lastSentAt + STICK_INTERVAL_MS;
    const wait = due - this.window.performance.now();
    if (old && !stoppedOrReversed && !started && (paired || wait > 0)) {
      // Pointer moves for the two hands arrive separately before a frame.
      // Keep the latest pair and one timer as a fallback if there is no draw.
      if (this.stickDue !== undefined) return;
      this.stickDue = due;
      this.window.clearTimeout(this.timer);
      this.timer = this.window.setTimeout(() => this.flush(), Math.max(0, Math.ceil(wait)));
    } else this.flush();
  }

  flushDueSticks() {
    if (!this.sticks) return;
    if (this.stickDue === undefined && !Object.values(this.lastSent).some(Boolean)) return;
    const due = this.stickDue ?? (this.lastSentAt + KEEPALIVE_MS);
    if (this.window.performance.now() >= due) this.flush();
  }

  flush() {
    this.stickDue = undefined;
    this.window.clearTimeout(this.timer);
    const now = this.window.performance.now();
    if (this.sticks && this.confirmTouch?.() === false) this.sticks = null;
    const held = flightAxes(this.keys, this.axes);
    const input = {...held};
    let next = Infinity;
    this.nextTapReport = Infinity;
    for (const [axis, [positive, negative]] of Object.entries(this.axes)) {
      const value = held[axis];
      if (value && value !== this.held[axis]) {
        // A state already in transit can arrive just after the press. Give a short
        // tap a second flight report, bounded by wall time if the link stops.
        this.taps[axis] = {value, until: now + MIN_TAP_MS, deadline: now + MAX_TAP_MS,
          report: this.reports ? this.reports + 2 : 0};
      }
      const tap = this.taps[axis];
      if (!tap) continue;
      // Opposing held keys cancel immediately. Only a released tap can finish
      // its sample, and a new direction replaces it on that axis.
      const opposed = !value && positive.some(code => this.keys.has(code)) && negative.some(code => this.keys.has(code));
      if (opposed || now >= tap.deadline || (now >= tap.until && this.reports >= tap.report)) delete this.taps[axis];
      else if (!value) {
        input[axis] = tap.value;
        if (this.reports < tap.report) this.nextTapReport = Math.min(this.nextTapReport, tap.report);
        next = Math.min(next, now < tap.until ? tap.until : tap.deadline);
      }
    }
    this.held = held;
    if (FINE_KEYS.some(code => this.keys.has(code))) for (const axis of Object.keys(input)) input[axis] *= FINE;
    if (this.sticks) {
      const {lx,ly,rx,ry} = this.sticks;
      const wing = this.axes === WING_KEYS;
      input.yaw = lx;
      input.right = rx;
      input.forward = wing ? ly : ry;
      input.climb = wing ? -ry || 0 : ly;
    }
    const active = Object.values(input).some(Boolean);
    const changed = Object.keys(input).some(axis => input[axis] !== this.lastSent[axis]);
    if (changed || active && now - this.lastSentAt >= KEEPALIVE_MS) {
      this.lastSent = input;
      this.lastSentAt = now;
      this.send(input, this.sticks ? this.touchRevision : undefined);
    }
    // Keep the held controls alive even if neither Cesium view is drawing.
    if (active) next = Math.min(next, this.lastSentAt + KEEPALIVE_MS);
    this.timer = Number.isFinite(next) ? this.window.setTimeout(() => this.flush(), Math.ceil(next - now)) : undefined;
  }
}

// Only the visible joint positions are sampled between reports. The instruments
// and flight log keep the original measured positions and controller commands.
function jointAngles(previous, current, t) {
  if (!Array.isArray(current) || previous?.length !== current.length) return current;
  return current.map((angle, index) => Number.isFinite(angle) && Number.isFinite(previous[index])
    ? previous[index] + (angle - previous[index]) * t : angle);
}

function hingeAngles(from, to, dt, t) {
  const start = from.tilt_from_vertical_deg, end = to.tilt_from_vertical_deg;
  const angles = jointAngles(start, end, t);
  if (!(dt > 0) || angles === end) return angles;
  // Cubic Hermite between the actual shaft positions. Limit the two endpoint
  // slopes on a reversal so even a long playback frame stays between its stops.
  for (let i = 0; i < angles.length; i++) {
    const v0 = from.tilt_rate_deg_s?.[i], v1 = to.tilt_rate_deg_s?.[i];
    const delta = end[i] - start[i];
    if (!delta || !Number.isFinite(v0) || !Number.isFinite(v1) || !Number.isFinite(start[i]) || !Number.isFinite(end[i])) continue;
    const a = Math.max(0, v0 * dt / delta), b = Math.max(0, v1 * dt / delta);
    const scale = 3 / Math.max(3, Math.hypot(a, b));
    const fraction = t*t*(3-2*t) + t*(1-t)*scale*((1-t)*a - t*b);
    angles[i] = start[i] + delta * Math.max(0, Math.min(1, fraction));
  }
  return angles;
}

function blendAir(from, to, pose, t) {
  // Interpolate the vector, not its bearing through north. Only the visual
  // sample changes, the two reports remain suitable for replay and logging.
  const a = from.vdt.wind?.ned_mps, b = to.vdt.wind?.ned_mps;
  if (a?.length === 3 && b?.length === 3 && a.every(Number.isFinite) && b.every(Number.isFinite)) {
    const ned_mps = a.map((value,i) => value + t*(b[i]-value));
    const [n,e,d] = ned_mps;
    pose.vdt.wind = {...to.vdt.wind, ned_mps, up_mps:-d, speed_mps:Math.hypot(n,e),
      from_deg:n || e ? (Math.atan2(-e,-n)*180/Math.PI+360)%360 : 0};
  }
  const nearPad = d => Number.isFinite(d?.hub_agl_m) && d.hub_agl_m < 8*d.radius_m;
  if (Array.isArray(from.vdt.drives) && Array.isArray(to.vdt.drives) &&
      (from.vdt.drives.some(nearPad) || to.vdt.drives.some(nearPad))) {
    pose.vdt.drives = to.vdt.drives.map((drive,i) => {
      const previous = from.vdt.drives[i], row = {...drive};
      for (const key of ['hub_agl_m','ground_gain','ground_force_n','thrust_n']) {
        if (Number.isFinite(previous?.[key]) && Number.isFinite(drive[key]))
          row[key] = previous[key] + t*(drive[key]-previous[key]);
      }
      return row;
    });
  }
}

export function interpolateFlight(from, to, fraction) {
  if (!from || fraction >= 1) return to;
  const t = Math.max(0, fraction);
  const pose = {...to};
  for (const field of ['north_m', 'east_m', 'altitude_m', 'pitch_deg', 'roll_deg', 'gimbal_deg']) {
    pose[field] = from[field] + (to[field] - from[field]) * t;
  }
  if (Number.isFinite(from.terrain_rise_m) && Number.isFinite(to.terrain_rise_m)) {
    pose.terrain_rise_m = from.terrain_rise_m + (to.terrain_rise_m - from.terrain_rise_m) * t;
  }
  if (Number.isFinite(from.front_tilt_deg) && Number.isFinite(to.front_tilt_deg)) {
    pose.front_tilt_deg = from.front_tilt_deg + (to.front_tilt_deg - from.front_tilt_deg) * t;
  }
  if (to.rotors_rpm) pose.rotors_rpm = jointAngles(from.rotors_rpm, to.rotors_rpm, t);
  if (to.surface_deg) pose.surface_deg = jointAngles(from.surface_deg, to.surface_deg, t);
  if (to.control_surface_deg) pose.control_surface_deg = jointAngles(from.control_surface_deg, to.control_surface_deg, t);
  // Everything on a deck moves by the clock of the flight: the walkers, the crew and the carrier.
  if ((to.vdt || to.ground_service) && Number.isFinite(from.time_s) && Number.isFinite(to.time_s))
    pose.time_s = from.time_s + t*(to.time_s-from.time_s);
  // The empty carrier's wheel and motor speeds use distance per display second.
  // The odometer changes reference when docking, so never blend across phases.
  const a = from.ground_service?.carrier, b = to.ground_service?.carrier;
  if (a && b && a.equipment === b.equipment && a.phase === b.phase && a.inbound === b.inbound) {
    const carrier = {...b};
    for (const key of ['north_m', 'east_m', 'travel_m', 'grip', 'lift_m']) {
      if (Number.isFinite(a[key]) && Number.isFinite(b[key])) carrier[key] = a[key] + (b[key]-a[key])*t;
    }
    if (Number.isFinite(a.heading_deg) && Number.isFinite(b.heading_deg)) {
      const turn = (b.heading_deg - a.heading_deg + 540) % 360 - 180;
      carrier.heading_deg = (a.heading_deg + turn*t + 360) % 360;
    }
    pose.ground_service = {...to.ground_service, carrier};
  }
  if (from.actuator_observation && to.actuator_observation) {
    // The shared AAM rig interpolates signed hinge angles and shaft speeds
    // by physical ID. Keep the two immutable samples until the render call.
    pose.rotorBlend = {previous:from.actuator_observation, fraction:t};
  }
  const channel = to.vdt ? 'vdt' : 'nacelles';
  if (from[channel] && to[channel]) {
    const hinges = hingeAngles(from[channel], to[channel], to.time_s - from.time_s, t);
    pose[channel] = {...to[channel], tilt_from_vertical_deg: hinges};
    if (to.vdt) {
      pose.vdt.surface_deg = jointAngles(from.vdt.surface_deg, to.vdt.surface_deg, t);
      blendAir(from,to,pose,t);
    }
    if (hinges?.length === 2 && hinges.every(Number.isFinite)) pose.front_tilt_deg = 90 - (hinges[0] + hinges[1]) / 2;
  }
  const turn = (to.heading_deg - from.heading_deg + 540) % 360 - 180;
  pose.heading_deg = (from.heading_deg + turn * t + 360) % 360;
  return pose;
}

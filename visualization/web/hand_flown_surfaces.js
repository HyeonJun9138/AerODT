// The control surfaces of an aircraft somebody flies by hand.
//
// On the wing a flight model that reports its surfaces is drawn by what it reports. On the rotors, where they carry
// nothing, and without a report they show what the stick asks for, as the seat over the map has always shown it
// (manual_flight_display.js), and on the wing also what the attitude hold works against: the same modest figure the map
// draws for an aircraft without a surface report.
import {ControlSurfacePose, surfaceCommands, surfaceRates} from './control_surface_pose.js';

const FULL_DEG = 20, SLEW_DEG_S = 90, SETTLE_S = .08, RATE_SETTLE_S = .15, HANDOVER_S = .6;
const held = v => Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;

// Left aileron, right aileron, elevator and rudder (deg) `elapsed` seconds on toward the stick's place.
export function surfaceDemand(previous, stick, elapsed) {
  const roll = held(stick?.roll), pitch = held(stick?.pitch), yaw = held(stick?.yaw), from = previous ?? [0, 0, 0, 0];
  return [-FULL_DEG * roll, FULL_DEG * roll, FULL_DEG * pitch, FULL_DEG * yaw].map((v, i) =>
    from[i] + Math.max(-SLEW_DEG_S * elapsed, Math.min(SLEW_DEG_S * elapsed, (v - from[i]) * (1 - Math.exp(-elapsed / SETTLE_S)))));
}

// The flight room's axes as a stick. On the rotors forward lowers the nose; on the wing it is the speed, and climb the stick.
export function stickOf(input, onWing) {
  return input ? {roll: input.right, pitch: onWing ? input.climb : -(input.forward ?? 0), yaw: input.yaw} : null;
}

// What the flight itself says of them, in the same four. The KP-2A reports its actuators: the aileron pair and the two
// ruddervators, whose sum is the elevator and whose difference the rudder (the mix of its asset).
export function reportedSurfaces(state) {
  const four = state?.control_surface_deg, three = state?.surface_deg;
  if (four?.length === 4 && four.every(Number.isFinite)) return four;
  if (three?.length === 3 && three.every(Number.isFinite)) {
    const [aileron, left, right] = three;
    return [aileron, -aileron, -(left + right) / 2, (right - left) / 1.4];
  }
  return null;
}

export class HandFlownSurfaces {
  constructor(C, spec) {this.pose = new ControlSurfacePose(C, spec); this.native = this.pose.native; this.demand = null; this.rates = {}; this.share = null;}

  // `state` is the flight's pose as drawn, `input` the held axes, `dt` seconds of flight since the last picture.
  update(model, state, input, dt) {
    if (!model || !this.pose.spec.length) return;
    if (this.model !== model) {this.pose.attach(model); this.model = model;}
    const tilts = state.nacelles?.tilt_from_vertical_deg?.filter(Number.isFinite) ?? [];
    const tilt = state.tilt_deg ?? (tilts.length ? tilts.reduce((a, b) => a + b, 0) / tilts.length : 0);
    const reported = reportedSurfaces(state), onWing = Boolean(state.cruise_requested || tilt > 45);
    // From one to the other within the transition, not in one picture. A flight met in the cruise is drawn as reported.
    const goal = reported && onWing && !state.grounded ? 1 : 0;
    this.share = this.share === null ? goal : this.share + Math.max(-dt / HANDOVER_S, Math.min(dt / HANDOVER_S, goal - this.share));
    if (dt > 0) {
      const now = surfaceRates(this.before, state, this.before ? dt : 0), share = 1 - Math.exp(-dt / RATE_SETTLE_S);
      for (const key of Object.keys(now)) this.rates[key] = (this.rates[key] ?? 0) + (now[key] - (this.rates[key] ?? 0)) * share;
      this.before = {roll_deg: state.roll_deg, pitch_deg: state.pitch_deg, heading_deg: state.heading_deg};
      this.demand = surfaceDemand(this.demand, state.grounded ? null : stickOf(input, onWing), dt);
    }
    const sample = {airborne: !state.grounded, tilt_deg: tilt, speed_mps: Math.hypot(state.north_mps ?? 0, state.east_mps ?? 0),
      roll_deg: state.roll_deg, pitch_deg: state.pitch_deg, ...this.rates};
    const hold = surfaceCommands(sample, false), asked = this.demand ?? [0, 0, 0, 0];
    let angles = [asked[0] - hold.roll, asked[1] + hold.roll, asked[2] + hold.pitch, asked[3] + hold.yaw];
    if (reported) angles = angles.map((own, i) => own + (reported[i] - own) * this.share);
    this.pose.native = true;
    this.pose.update({manual: true, manual_surface_display_deg: angles});
  }
}

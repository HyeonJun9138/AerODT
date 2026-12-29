// The panel angles of a drone whose flight does not report them as drawn (catalog.py PANEL_ANGLES): worked out from each
// report as it arrives and kept with it as `surface_deg`, so the display turns and interpolates them like any other joint.
// Channels, degrees: 0 left aileron, 1 right aileron, 2 elevator (positive with the trailing edge down), 3 rudder and the
// nose wheel linked to it (positive to starboard), 4 the main wheels' roll (positive forward).
//
// source 'runway_loads': the flight model's own aileron, elevator and rudder, positive to roll right, nose up, nose right.
// source 'motion': the flight model turns the aircraft with its rotors and commands no surface. The deflection shown is the
// one that would make the reported turn, the moment balance solved for the control: Cl = Ix p'/(q S b) - Clp pb/2V - ...
// Below the reference speed the pressure of that speed is used, so a hovering aircraft asks for no more than it can.
// source 'reported': the flight reports the angles of its own `panels` (the KP-2C). Two places are added after them: the
// nose leg, linked to the flight model's rudder (it reports no steering angle of its own), and the wheels' roll.
const RAD = Math.PI / 180, AIR = 1.225;
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));
const finite = value => Number.isFinite(value) ? value : 0;

// The catalog's hinges in the form the display reads.
export function hingePanels(model) {
  if (model?.panel_angles && !model.control_surfaces) model.control_surfaces = model.panel_angles.hinges;
  return model;
}

// Air velocity in the body: forward, right, down. The report's attitude is heading, pitch, roll in degrees.
function airVelocity(state) {
  const wind = state.wind?.ned_mps ?? [0, 0, 0];
  const north = finite(state.north_mps) - finite(wind[0]), east = finite(state.east_mps) - finite(wind[1]);
  const down = -finite(state.climb_mps) - finite(wind[2]);
  const [sy, cy, sp, cp, sr, cr] = [state.heading_deg, state.pitch_deg, state.roll_deg]
    .flatMap(angle => [Math.sin(finite(angle) * RAD), Math.cos(finite(angle) * RAD)]);
  const ahead = north * cy + east * sy, aside = east * cy - north * sy;
  const below = ahead * sp + down * cp;
  return [ahead * cp - down * sp, aside * cr + below * sr, below * cr - aside * sr];
}

export class PanelAngles {
  constructor(model) {
    this.spec = model?.panel_angles ?? null;
    this.reset();
  }

  reset() {
    this.time = null;
    this.rates = null;
    this.stick = [0, 0, 0];
    this.wheel = this.wheelRate = 0;
  }

  observe(state) {
    const reported = this.spec?.source === 'reported';
    if (!this.spec || !state || Boolean(state.surface_deg) !== reported) return state;
    if (this.time !== null && state.time_s < this.time) this.reset();
    const dt = this.time === null ? 0 : state.time_s - this.time;
    this.time = state.time_s;
    if (reported) {
      this.roll(state, dt);
      state.surface_deg = [...state.surface_deg.slice(0, this.spec.panels), finite(state.runway_loads?.rudder_deg), this.wheel];
      return state;
    }
    if (this.spec.source === 'runway_loads') {
      const loads = state.runway_loads ?? {};
      this.stick = [loads.aileron_deg, loads.elevator_deg, loads.rudder_deg].map(finite);
    } else this.follow(state, dt);
    this.roll(state, dt);
    const [aileron, elevator, rudder] = this.stick;
    state.surface_deg = [aileron, -aileron, -elevator, rudder, this.wheel];
    return state;
  }

  follow(state, dt) {
    const rates = state.sensors?.imu?.angular_velocity_radps;
    if (!rates || !(dt > 0)) return;
    const {spec} = this, lag = 1 - Math.exp(-dt / spec.servo_response_s);
    const turning = this.rates ? rates.map((rate, axis) => (rate - this.rates[axis]) / dt) : [0, 0, 0];
    this.rates = rates;
    const demand = state.grounded ? [0, 0, 0] : this.balance(rates, turning, airVelocity(state));
    this.stick = this.stick.map((angle, axis) => angle + (clamp(demand[axis], spec.limit_deg) - angle) * lag);
  }

  balance([p, q, r], [dp, dq, dr], [ahead, right, down]) {
    const {roll, pitch, yaw, span_m: b, chord_m: c, inertia_kgm2: [ix, iy, iz], reference_speed_mps: least} = this.spec;
    const speed = Math.hypot(ahead, right, down), used = Math.max(speed, least);
    const force = .5 * AIR * used * used * this.spec.wing_area_m2, share = (speed / used) ** 2;
    const alpha = ahead > 1 ? Math.atan2(down, ahead) * share : 0, beta = ahead > 1 ? Math.asin(right / speed) * share : 0;
    return [
      (ix * dp / (force * b) - roll.damping * p * b / (2 * used) - roll.sideslip * beta) / roll.control,
      (iy * dq / (force * c) - pitch.damping * q * c / (2 * used) - pitch.alpha * alpha) / pitch.control,
      (iz * dr / (force * b) - yaw.damping * r * b / (2 * used) - yaw.sideslip * beta) / yaw.control,
    ].map(angle => angle / RAD);
  }

  // The wheels turn with the ground under them and run down in the air.
  roll(state, dt) {
    const radius = this.spec.wheel_radius_m;
    if (!radius || !(dt > 0)) return;
    const speed = state.ground_speed_mps ?? Math.hypot(finite(state.north_mps), finite(state.east_mps));
    this.wheelRate = state.grounded ? finite(speed) / radius : this.wheelRate * Math.exp(-dt / .8);
    this.wheel += this.wheelRate * dt / RAD;
  }
}

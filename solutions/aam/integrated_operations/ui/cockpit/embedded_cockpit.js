// The AAM cockpit's own displays and switches in a pilot seat that another scene moves (the drone
// flight room and VehicleTwin's free flight). One cockpit for every way an AAM aircraft is flown:
// this wraps the same CockpitView the map uses (its panel, console, switches and external camera)
// and only feeds it the host scene's seat and flight state. Nothing of the panel is drawn here.
import {CockpitView} from './cockpit_view.js';

const finite = Number.isFinite;
const mean = value => {
  const list = (Array.isArray(value) ? value : [value]).filter(finite);
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : undefined;
};

// How far the rotors that tilt were measured from upright, in a flight that says it only on its way to the wing.
const measuredTilt = actuators => mean(Object.values(actuators?.tilts ?? {}).map(hinge => hinge?.actual_rad * 180 / Math.PI));

// The flight room's state, as the state the cockpit displays read. Only what was measured is
// passed; the displays dash what is missing.
export function seatState(state = {}) {
  const {north_mps: north, east_mps: east, climb_mps: climb} = state;
  const moving = finite(north) && finite(east);
  const ground = moving ? Math.hypot(north, east) : undefined;
  const entity = {
    entity_id: 'seat', kind: 'uam', orientation_source: 'attitude',
    heading_deg: state.heading_deg, pitch_deg: state.pitch_deg, roll_deg: state.roll_deg,
    altitude_m: state.altitude_m,
    recorded_speed_mps: finite(state.airspeed_mps) ? state.airspeed_mps : ground,
    ground_speed_mps: ground,
    velocity_ned_mps: moving && finite(climb) ? [north, east, -climb] : undefined,
    vertical_speed_mps: finite(climb) ? climb : undefined,
    track_deg: ground > .5 ? (Math.atan2(east, north) * 180 / Math.PI + 360) % 360 : undefined,
    airborne: typeof state.grounded === 'boolean' ? !state.grounded : undefined,
    actuator_observation: state.actuator_observation,
  };
  const soc = state.vdt?.battery?.soc_pct ?? state.battery_pct;
  const telemetry = {
    battery_soc_pct: finite(soc) ? soc : undefined, rotor_rpm: mean(state.rotors_rpm),
    tilt_deg: mean(state.nacelles?.tilt_from_vertical_deg ?? state.vdt?.tilt_from_vertical_deg ?? state.tilt_deg)
      ?? measuredTilt(state.actuator_observation),
    flight_phase: typeof state.flight_regime === 'string' ? state.flight_regime : undefined,
  };
  if (state.vdt?.battery) telemetry.energy = state.vdt.battery;
  return {entity, telemetry, mission: {route_points: []}, stateTime: state.time_s, epoch: null, nearby: [],
    stale: false, systemNote: '', nearbyNote: ''};
}

export class EmbeddedCockpit {
  // `host` is the element of the scene's stage the panel layer is laid over (it is clipped to it).
  constructor({C, viewer, host, Camera, screenCorners, screenTransform, document, setPanelState = null}) {
    this.view = new CockpitView({globe: {C, viewer, items: new Map()}, Camera, screenCorners, screenTransform,
      document, setPanelState, embedded: true});
    host.after(this.view.panel.root);
    this.seated = false;
    this.lastState = -Infinity;
    this.focus = null;
  }
  get panel() {return this.view.panel;}
  get profile() {return this.view.profile ?? null;}
  get scale() {return this.view.scale ?? 1;}
  // How bright the panel lighting knob has the cabin (1 at full), for the host's cabin light.
  get panelLight() {
    const hardware = this.view.hardware;
    return hardware?.active ? 1 - .16 * hardware.levels.panel : 1;
  }

  // Take the seat of this aircraft. Called every frame the pilot is in it; cheap when nothing changed.
  seat({profile, assetId, model, matrix, scale}) {
    const view = this.view;
    if (!this.seated || view.profile !== profile || view.model !== model) {
      if (this.seated) this.leave();
      Object.assign(view, {profile, assetId, model});
      view.camera.active = true;
      view.camera.viewpoint = 'pilot';
      view.panel.open();
      view.hideScreens();
      view.panel.setCabin?.(profile, assetId);
      this.seated = true;
      this.lastState = -Infinity;
    }
    view.matrix = matrix;
    view.scale = scale;
    view.updateHardware(null);
  }

  // The displays repaint ten times a second; their turning parts follow every frame between.
  update(state, now) {
    if (!this.seated) return;
    const view = this.view, shown = seatState(state);
    view.paintConsole(now, {controls: null, dockControls: null, ground: null, telemetry: shown.telemetry,
      attitude: shown.entity, chart: null, stale: false, psu: null});
    if (now - this.lastState < 100) {
      view.panel.paintMotion?.('seat', {heading_deg: state.heading_deg, pitch_deg: state.pitch_deg, roll_deg: state.roll_deg});
      return;
    }
    this.lastState = now;
    view.panel.update(shown, now);
  }

  leave() {
    if (!this.seated) return;
    const view = this.view;
    this.seated = false;
    view.externalCamera?.stop();
    view.camera.active = false;
    view.panel.close();
    view.hideScreens();
  }

  destroy() {
    this.leave();
    this.view.destroy();
  }
}

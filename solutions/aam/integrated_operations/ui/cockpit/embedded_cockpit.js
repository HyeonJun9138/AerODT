// The AAM cockpit's own displays and switches in a pilot seat that another scene moves (the drone
// flight room and VehicleTwin's free flight). One cockpit for every way an AAM aircraft is flown:
// this wraps the same CockpitView the map uses (its panel, console, switches and external camera)
// and only feeds it the host scene's seat and flight state. Nothing of the panel is drawn here.
import {CockpitView} from './cockpit_view.js';
import {airframeFor} from './cockpit_airframes.js';
import {SeatControls, SeatDecks, seatChart, seatGround, seatPoint, seatTraffic, seatWeather} from './seat_reports.js';
import {STAGES} from '../../../flight_simulation/ui/vdt_gate_controls.js';

const finite = Number.isFinite;
const mean = value => {
  const list = (Array.isArray(value) ? value : [value]).filter(finite);
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : undefined;
};

// How far the rotors that tilt were measured from upright, in a flight that says it only on its way to the wing.
const measuredTilt = actuators => mean(Object.values(actuators?.tilts ?? {}).map(hinge => hinge?.actual_rad * 180 / Math.PI));

const RAD = Math.PI / 180, SEAT_COVER_MS = 150;
const seatRotor = name => `Prop_${name}_actuator`;
// What each rotor does, where the flight reports it in another form than the actuator packet: a multirotor's rotors by
// their own names, and the drives of VehicleTwin's KP-2A in the order they are wired (front right, rear left, front left,
// rear right) with its two nacelles, left first.
export function seatActuators(state) {
  if (state.actuator_observation) return state.actuator_observation;
  const rotors = {}, many = state.multirotor, vdt = state.vdt;
  if (Array.isArray(many?.rotor_ids) && many.rotors) {
    const {rpm = [], thrust_n = [], failed = []} = many.rotors;
    many.rotor_ids.forEach((id, i) => {rotors[id] = {speed_radps: rpm[i] * Math.PI / 30, thrust_n: thrust_n[i], failed: failed[i] === true};});
    return {schema_version: 1, airframe: 'multirotor', rotors};
  }
  if (!Array.isArray(vdt?.drives) || vdt.drives.length !== 4) return undefined;
  ['FR', 'RL', 'FL', 'RR'].forEach((name, i) => {
    rotors[seatRotor(name)] = {speed_radps: vdt.drives[i]?.rpm * Math.PI / 30, thrust_n: vdt.drives[i]?.thrust_n};
  });
  const tilts = {}, at = (list, i) => list?.[i] * RAD;
  ['FL', 'FR'].forEach((name, i) => {
    tilts[name] = {rotor_id: seatRotor(name), actual_rad: at(vdt.tilt_from_vertical_deg, i),
      target_rad: at(vdt.tilt_target_from_vertical_deg, i), rate_radps: at(vdt.tilt_rate_deg_s, i)};
  });
  return {schema_version: 1, airframe: 'vtol-front-tiltrotor', rotors, tilts};
}

// Over the ground or the deck under the aircraft: how far that lies above the place it took off from, as the flight reports
// it, else as the scene draws it.
const seatHeight = ({grounded, altitude_m, terrain_rise_m}, drawn_m) => {
  const rise = finite(terrain_rise_m) ? terrain_rise_m : drawn_m;
  return grounded === true ? 0 : finite(altitude_m) && finite(rise) ? Math.max(0, altitude_m - rise) : undefined;
};

function seatRoute(state, scenario) {
  const points = (scenario?.waypoints ?? []).filter(point => finite(point?.north_m) && finite(point?.east_m));
  if (!points.length) return {route_points: []};
  const route_points = [{...seatPoint(0, 0, 'HOME'), altitude_m: 0},
    ...points.map((point, i) => ({...seatPoint(point.north_m, point.east_m, `WP ${i + 1}`), altitude_m: point.altitude_m}))];
  const index = state.mission?.complete ? points.length - 1 : state.mission?.index;
  return {route_points, next_waypoint: route_points[index + 1]?.name, origin_name: 'HOME', destination_name: route_points.at(-1).name};
}

// The flight room's state, as the state the cockpit displays read. Only what was measured is
// passed; the displays dash what is missing.
export function seatState(state = {}, scenario = null, {traffic, surface = null, takeoff_s, landing_s, ground_rise_m} = {}) {
  const {north_mps: north, east_mps: east, climb_mps: climb} = state;
  const moving = finite(north) && finite(east), placed = finite(state.north_m) && finite(state.east_m);
  const airspeed = finite(state.airspeed_mps) ? state.airspeed_mps : state.vdt?.aero?.tas_mps;
  const actuators = seatActuators(state);
  const ground = moving ? Math.hypot(north, east) : undefined;
  const entity = {
    entity_id: 'seat', kind: 'uam', orientation_source: 'attitude',
    heading_deg: state.heading_deg, pitch_deg: state.pitch_deg, roll_deg: state.roll_deg,
    ...placed ? seatPoint(state.north_m, state.east_m) : {}, id: undefined, name: undefined,
    altitude_m: state.altitude_m, altitude_reference: 'field', height_m: seatHeight(state, ground_rise_m),
    airspeed_mps: finite(airspeed) ? airspeed : undefined, sideslip_deg: state.vdt?.aero?.beta_deg,
    recorded_speed_mps: finite(airspeed) ? airspeed : undefined,
    ground_speed_mps: ground,
    velocity_ned_mps: moving && finite(climb) ? [north, east, -climb] : undefined,
    vertical_speed_mps: finite(climb) ? climb : undefined,
    track_deg: ground > .5 ? (Math.atan2(east, north) * 180 / Math.PI + 360) % 360 : undefined,
    airborne: typeof state.grounded === 'boolean' ? !state.grounded : undefined,
    actuator_observation: actuators,
  };
  // The angle of the path is worth drawing only above walking pace (FLIGHT_PATH_MIN_MPS).
  if (ground >= 8 && finite(climb)) entity.flight_path_deg = Math.atan2(climb, ground) / RAD;
  const pack = state.vdt?.battery ?? state.multirotor?.battery;
  const soc = state.vdt?.battery?.soc_pct ?? state.battery_pct;
  const telemetry = {
    battery_soc_pct: finite(soc) ? soc : undefined, rotor_rpm: mean(state.rotors_rpm),
    tilt_deg: mean(state.nacelles?.tilt_from_vertical_deg ?? state.vdt?.tilt_from_vertical_deg ?? state.tilt_deg)
      ?? measuredTilt(actuators),
    // On the ground the phase is what the ground procedure is at, not the way the aircraft would fly.
    flight_phase: state.grounded === true ? STAGES[state.ground_service?.stage]?.[0] ?? '주기'
      : typeof state.flight_regime === 'string' ? state.flight_regime : undefined,
  };
  if (pack) telemetry.energy = pack;
  const timing = {elapsed_clock: true, now_s: state.time_s};
  if (finite(takeoff_s)) timing.actual_takeoff_s = takeoff_s;
  if (finite(landing_s)) timing.actual_landing_s = landing_s;
  const mission = {hand_flown: true, ...seatRoute(state, scenario), timing, surface};
  if (surface?.name) mission.origin_name = surface.name;
  // Outside a session of several pilots no other traffic is reported to this seat, which is not the same as an empty
  // sky: the display says so.
  return {entity, telemetry, mission, stateTime: state.time_s, epoch: null, stale: false, systemNote: '', nearbyNote: '', nearby: traffic};
}

export class EmbeddedCockpit {
  // `host` is the element of the scene's stage the panel layer is laid over (it is clipped to it). `Stick` and `Throttle`
  // are the map cockpit's own, so the hands hold the same levers here.
  constructor({C, viewer, host, Camera, Stick, Throttle, screenCorners, screenTransform, document, setPanelState = null}) {
    this.view = new CockpitView({globe: {C, viewer, items: new Map()}, Camera, Stick, Throttle, screenCorners, screenTransform,
      document, setPanelState, embedded: true});
    // The overhead switches and dials work the lamps of the aircraft the host draws.
    this.view.hardware.overheadSource = () => this.seated ? this.lamps ?? null : null;
    host.after(this.view.panel.root);
    this.controls = new SeatControls();
    this.decks = new SeatDecks(C);
    this.clock = {};
    this.removeTurn = viewer.scene.postRender?.addEventListener(() => this.turn(performance.now()));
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

  // The curtain of the map's seat: it covers the picture, `change` is made in the dark, and the first picture drawn
  // after it opens the curtain again. A second change of mind under the curtain takes the place of the first.
  // The fade is counted from the next picture: a slow one must not open on a curtain that has only begun to fall.
  cover(change) {
    this.pending = {change, at: this.pending?.at};
    this.curtain('1', '0');
  }
  uncover() {
    if (!this.pending && !this.changed) return;
    this.pending = null;
    this.changed = false;
    this.curtain('0', '');
  }
  curtain(cover, panel) {
    if (this.view.seatCurtain) this.view.seatCurtain.style.opacity = cover;
    this.view.panel.root.style.opacity = panel;
  }
  // After each drawn picture.
  turn(now) {
    if (this.changed) {
      // The picture after a change can take seconds the first time: a view asked for meanwhile is still to be made.
      this.changed = false;
      if (!this.pending) {this.curtain('0', ''); return;}
    }
    if (!this.pending) return;
    this.pending.at ??= now + SEAT_COVER_MS;
    if (now < this.pending.at) return;
    const {change} = this.pending;
    this.pending = null;
    this.changed = true;
    change();
  }

  // Every frame of the flight, in the seat or outside it: where the hands hold the stick and the lever, and when the
  // wheels left the ground and met it again. `lamps` is the switch bank of the aircraft the host draws (gear_pose.js).
  // Returns the controls as they stand.
  fly(state, input, dt, assetId, lamps = null) {
    this.lamps = lamps;
    this.craft ??= airframeFor(assetId, seatActuators(state));
    const clock = this.clock, now = state.time_s;
    if (!(now >= clock.now)) this.clock = {now, down: now};
    else {
      clock.now = now;
      if (!state.grounded) {
        // A bounce at touchdown is not another takeoff.
        if (clock.down !== undefined && now - clock.down > 2) {clock.takeoff_s = now; clock.landing_s = undefined;}
        clock.down = undefined;
      } else if (clock.down === undefined) {
        clock.down = now;
        if (clock.takeoff_s !== undefined) clock.landing_s = now;
      }
    }
    return this.held = this.controls.update(state, input, dt, this.craft?.maxRpm);
  }

  // Take the seat of this aircraft. Called every frame the pilot is in it; cheap when nothing changed.
  // `place`: which seat of the cabin the host looks out of (cockpit_camera.js cabinPlaces).
  seat({profile, assetId, model, matrix, scale, place = 'pilot'}) {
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
    // The panel over the windscreen is looked at from the pilot's own seat. Whoever sits somewhere does not see
    // somebody sitting there (cockpit_view.js showOccupants).
    const seat = place === 'overhead' ? 'pilot' : place;
    if (view.camera.viewpoint !== seat || !model?.aerodtPilotView) {
      if (view.camera.viewpoint !== seat) view.hideScreens();
      view.camera.viewpoint = seat;
      view.showOccupants?.(false);
    }
    view.updateHardware(this.held ?? null);
  }

  // The displays repaint ten times a second; their turning parts follow every frame between. `room` is the host scene:
  // its wind and sky, its decks, its ground procedure and the other pilots in it (seat_reports.js).
  update(state, now, scenario = null, room = {}) {
    if (!this.seated) return;
    const view = this.view, due = !(now - this.lastState < 100);
    if (due) {
      const records = this.decks?.records(room.vertiports?.layers?.[0]?.records, room.frame);
      this.shown = seatState(state, scenario, {traffic: seatTraffic(room.peers?.peers), surface: seatChart(state, records), ...this.clock,
        ground_rise_m: -room.groundDrop?.(room.map, state.north_m, state.east_m)});
      const {telemetry, entity} = this.shown;
      this.lower = {controls: null, dockControls: null, ground: seatGround(state, room.gateScene?.walks),
        telemetry: {...telemetry, battery_pct: telemetry.battery_soc_pct, airborne: entity.airborne},
        attitude: entity, chart: null, stale: false, psu: null, psuless: true, weather: seatWeather(state, room)};
    }
    view.paintConsole(now, this.lower);
    if (!due) {
      view.panel.paintMotion?.('seat', {heading_deg: state.heading_deg, pitch_deg: state.pitch_deg, roll_deg: state.roll_deg});
      return;
    }
    this.lastState = now;
    view.panel.update(this.shown, now);
  }

  leave() {
    if (!this.seated) return;
    const view = this.view;
    this.seated = false;
    view.externalCamera?.stop();
    view.camera.active = false;
    view.showOccupants?.(false);
    view.panel.close();
    view.hideScreens();
  }

  destroy() {
    // A change still under the curtain is made, so that the host is not left between two views.
    this.pending?.change();
    this.uncover();
    this.removeTurn?.();
    this.leave();
    this.view.destroy();
  }
}

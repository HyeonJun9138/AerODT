// What a flight room knows beyond the aircraft's own state, as the reports the cockpit displays read on the map:
// the hands on the controls, the ground service, the deck chart, the weather and the other pilots of the session.
// Nothing is made up here. What a hand flight does not have is left out or named as absent, never as not received.
import {observedCockpit} from './cockpit_observed.js';
import {surfaceChart} from './cockpit_surface.js';
import {STAGES} from '../../../flight_simulation/ui/vdt_gate_controls.js';
const node = import.meta.url.startsWith('file:'), shared = node ? '../../../../../visualization/web/' : '/visualization/';
const {stickOf} = await import(shared + 'hand_flown_surfaces.js');
const {cabinAt} = await import(shared + 'cabin_passengers.js');
const {SCENE_WEATHER} = await import(shared + 'scene_look.js');

// The stages of a KP-2A flight in which no test programme flies it (drone_studio.js automaticTest).
const BY_HAND = ['idle', 'manual', 'complete', 'failed'];
const finite = Number.isFinite, RAD = Math.PI / 180, METRES_PER_DEGREE = 111320, SETTLE_S = .08;
const mean = list => {
  const values = (Array.isArray(list) ? list : [list]).filter(finite);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : undefined;
};

// The flight room counts metres from the pad it takes off from; the map display counts degrees. The pad is put at 0, 0,
// where a degree is as long one way as the other, so distances and bearings are the room's own.
export const seatPoint = (north, east, name) => ({name, id: name,
  latitude_deg: north / METRES_PER_DEGREE, longitude_deg: east / METRES_PER_DEGREE});

// The stick and the thrust lever as they stand in this flight. Hands move the stick; a flight that flies itself (takeoff,
// return, landing, a test) shows its attitude there, as the map does. The room has no throttle command, so the lever
// stands at the measured rotor speed, the figure beside it on the propulsion display.
export class SeatControls {
  constructor() {this.value = null;}
  update(state = {}, input = null, dt = 0, fullRpm = null) {
    const tilt = mean((state.nacelles ?? state.vdt)?.tilt_from_vertical_deg ?? state.tilt_deg) ?? 0;
    const speed = mean(state.rotors_rpm), stage = state.mission?.test_phase;
    const byItself = Boolean(stage) && !BY_HAND.includes(stage) || !['ready', 'flying'].includes(state.phase ?? 'flying');
    const seen = observedCockpit({}, {rotor_radps: finite(speed) ? speed * Math.PI / 30 : undefined,
      roll_deg: state.roll_deg, pitch_deg: state.pitch_deg}, null, fullRpm).controls;
    const hand = byItself ? seen : {throttle: seen.throttle, ...stickOf(input ?? {}, state.cruise_requested || tilt > 45)};
    const share = this.value && dt >= 0 ? 1 - Math.exp(-dt / SETTLE_S) : 1;
    const now = this.value ??= {};
    for (const axis of ['throttle', 'roll', 'pitch', 'yaw']) {
      const goal = finite(hand[axis]) ? hand[axis] : 0, from = now[axis] ?? goal, next = from + (goal - from) * share;
      now[axis] = Math.abs(goal - next) < 1e-4 ? goal : next;
    }
    // A flight that flies itself takes no input: the command column of the primary display stays empty.
    now.source = byItself ? 'observation' : 'hand';
    now.enabled = !byItself;
    // The same column in a hand flight: the axes the hands give. A thrust command is not one of them.
    now.hands = byItself ? null : Object.assign(this.hands ??= {}, {roll: now.roll, pitch: now.pitch, yaw: now.yaw});
    return now;
  }
}

// The ground page of the lower glass. The words are the flight room's own (vdt_gate_controls.js).
const STEP = {boarding: 1, alighting: 1, requested: 2, charging: 3, charged: 4};
const CHARGER = {requested: 'REQUESTED', charging: 'CONNECTED', charged: 'COMPLETE'};
export function seatGround(state = {}, walks = null) {
  const service = state.ground_service, stage = service?.stage;
  if (!stage) return {phase: 'parked', readOnly: true, available: false, door_state: 'CLOSED', charger_state: 'NONE',
    passengers_remaining: 0, reason: state.time_s > 0 ? '지상 지원 없는 비행' : '비행 시작 전', airborne_reason: '비행 중'};
  const walk = service.walk ?? walks?.[service.vertiport]?.[stage], elapsed = Math.max(0, state.time_s - service.start_s);
  const open = walk ? cabinAt(service, {walk, phase: stage, elapsed_s: elapsed}).open : 0;
  return {phase: stage, status: STAGES[stage]?.[0], step: STEP[stage], readOnly: true, available: false,
    door_state: open >= 1 ? 'OPEN' : !(open > 0) ? 'CLOSED' : elapsed * 2 < walk.duration_s ? 'OPENING' : 'CLOSING',
    charger_state: CHARGER[stage] ?? (service.charger ? 'STANDBY' : 'NONE'),
    passengers_remaining: service.on_board ?? service.passengers,
    reason: `주기장 ${service.gate}${service.fato ? ` / FATO ${service.fato}` : ''}`,
    airborne_reason: '비행 중, 착륙 뒤 지상 절차'};
}

// The room's vertiports, stood in the room's own metres so that the map's deck chart can be drawn from them.
// `frame` is the room's east-north-up frame on the earth.
export class SeatDecks {
  constructor(C) {this.C = C; this.placed = new Map();}
  records(records, frame) {
    if (!records?.size || !frame) return null;
    if (this.frame !== frame) {this.frame = frame; this.inverse = this.C.Matrix4.inverseTransformation(frame, new this.C.Matrix4()); this.placed.clear();}
    for (const [id, record] of records) {
      const at = record?.layout?.frame;
      if (!at || this.placed.get(id)?.from === record) continue;
      const local = this.C.Matrix4.multiplyByPoint(this.inverse, this.C.Cartesian3.fromDegrees(at.longitude, at.latitude, 0), new this.C.Cartesian3());
      this.placed.set(id, {from: record, name: record.name,
        layout: {...record.layout, frame: {...at, latitude: local.y / METRES_PER_DEGREE, longitude: local.x / METRES_PER_DEGREE}}});
    }
    return this.placed;
  }
}
export function seatChart(state, records) {
  const service = state?.ground_service;
  if (!service?.vertiport || !records?.has(service.vertiport) || !finite(state.north_m) || !finite(state.east_m)) return null;
  const here = seatPoint(state.north_m, state.east_m), end = {vertiport: service.vertiport, gate: service.gate, fato: service.fato};
  const chart = surfaceChart(records, {...here, phase: 'gate_out'}, {departure: end}, null);
  const corner = service.drive;
  if (chart && finite(corner?.north_m) && finite(corner?.east_m)) {
    chart.taxiPath = [here, seatPoint(corner.north_m, corner.east_m)];
    chart.taxiGranted = !corner.blocked;
  }
  return chart;
}

// The weather glass: the wind the flight is in now, and the sky as this screen draws it. A temperature or a pressure is
// shown only where the chosen weather has one.
export function seatWeather(state = {}, room = {}) {
  const parameters = room.sky?.parameters, look = parameters?.look ?? room.sky?.look, preset = SCENE_WEATHER[look?.weather];
  const wind = state.vdt?.wind ?? state.wind ?? room.wind;
  if (!finite(wind?.speed_mps) || !finite(wind?.from_deg)) return null;
  const from = wind.from_deg * RAD, metres = value => finite(value) && value > 0 ? value : null;
  return {
    station: {rain_mm_h: 0, snow_water_mm_h: 0, ...preset?.station, ...look?.station,
      wind_north_mps: -wind.speed_mps * Math.cos(from), wind_east_mps: -wind.speed_mps * Math.sin(from)},
    applied: true, source: '현재 기상', sky: preset?.label, heading: finite(state.heading_deg) ? state.heading_deg : null,
    visibility: metres(parameters?.haze?.visibility), base: metres(parameters?.cloud?.base),
  };
}

// The other pilots of a 동시 접속 비행 where they are drawn; undefined in a flight of one's own, which has no traffic to report.
export function seatTraffic(peers) {
  if (!peers) return undefined;
  return [...peers.values()].filter(peer => finite(peer.pose?.north_m) && finite(peer.pose?.east_m)).map(peer => ({
    ...seatPoint(peer.pose.north_m, peer.pose.east_m), id: undefined, entity_id: 'peer:' + peer.id, kind: 'uam',
    name: peer.row?.nickname, altitude_m: peer.pose.altitude_m, heading_deg: peer.pose.heading_deg}));
}

import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {darkCss} from './css_text.mjs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {STAGE_COLORS, alongLeg, bearingDeg, clock, distanceM, legAt, legMarks, metres, mixHeading,
  readRun, roundCorners, sampleFlight, sampleRun, speedKph, totalSeconds} from '../../../platform/web/flight_plan.js';
import {FlightLayer, MODEL_HEADING_OFFSET_DEG, VISIBLE_METRES} from '../../../visualization/web/flight_layer.js';
import {PlanPanel, SPEEDS, arrivalsFor, batteryLevel, firstFlyablePair} from '../../../solutions/aam/integrated_operations/ui/planning/plan_panel.js';

const web = new URL('../../../platform/web/', import.meta.url);
const app = readFileSync(new URL('app.js', web), 'utf8');
const css = darkCss(readFileSync(new URL('styles.css', web), 'utf8'));
const globe = readFileSync(new URL('../../visualization/web/globe.js', web), 'utf8');
const simulation = readFileSync(browserResourceFile('/static/domains/uam/planning/simulation_panel.js'), 'utf8');

// A plan shaped exactly as the server answers one, small enough to reason about.
const leg = (stage, name, path, start, duration, distance, speed, from, to, extra = {}) => ({
  stage, stage_label: stage, kind: {gate_out: 'ground', gate_in: 'ground', charge: 'ground',
    takeoff: 'vertical', landing: 'vertical'}[stage] ?? 'air',
  segment: 'X', name, path, start_s: start, end_s: start + duration, duration_s: duration,
  distance_m: distance, speed_mps: speed, battery_start_pct: from, battery_end_pct: to,
  energy_kwh: (from - to) / 100 * 110, ...extra});
// The states an engine run produced, as the Data Layer keeps them: a leg and a
// fraction through it, so the display places them against the resolved plan.
const RECORDED = [];
const RUN = {run_id: '20260910T040506Z-abcd1234', label: '여의도 → 봉천',
  summary: {engine: 'kinematic-plan-integrator', states: 0, rate_hz: 5}};
const PLAN = {
  aircraft: {id: 'aerodt_airtaxi', asset_id: 'projectairsim_airtaxi'},
  vehicle: {id: 'UAM-VP1-VP2', label: '에어택시', passengers: 3, capacity: 4},
  departure: {vertiport: 'VP1', name: '여의도', gate: 'G1', fato: 'F1'},
  arrival: {vertiport: 'VP2', name: '봉천', gate: 'G1', fato: 'F2', charger: 'C1'},
  legs: [
    leg('gate_out', 'G1 → F1', [[126.90, 37.50, 20], [126.902, 37.50, 20]], 0, 50, 176, 4, 100, 99.8),
    leg('takeoff', 'F1 이륙', [[126.902, 37.50, 20], [126.902, 37.50, 50]], 50, 10, 0, 3, 99.8, 99),
    leg('cruise', 'F1 → F2', [[126.902, 37.50, 50], [126.92, 37.50, 50]], 60, 40, 1590, 45, 99, 96),
    leg('landing', 'F2 착륙', [[126.92, 37.50, 50], [126.92, 37.50, 20]], 100, 10, 0, 3, 96, 95),
    leg('gate_in', 'F2 → G1', [[126.92, 37.50, 20], [126.922, 37.50, 20]], 110, 50, 176, 4, 95, 94.8),
    leg('charge', 'G1 충전', [[126.922, 37.50, 20], [126.922, 37.50, 20]], 160, 40, 0, 0, 94.8, 100,
      {charge_kwh: 5.7, gate: 'G1', charger: 'C1'}),
  ],
  totals: {duration_s: 200, flight_duration_s: 160, air_distance_m: 1590, ground_distance_m: 352,
    energy_kwh: 5.7, battery_start_pct: 100, battery_landing_pct: 94.8, battery_end_pct: 100, waypoints: 2},
};

// Fill the recorded states from the plan, the way the engine would.
for (let t = 0; t <= 200; t = Math.round((t + 0.2) * 1000) / 1000) {
  const at = sampleFlight(PLAN, Math.min(200, t));
  RECORDED.push({t: Math.min(200, t), leg: at.leg_index, f: at.leg_fraction, stage: at.stage, kind: at.kind,
    mode: at.tilt_deg >= 85 ? 'fixed_wing' : at.tilt_deg <= 5 ? 'multirotor' : 'transition',
    latitude: at.position.latitude, longitude: at.position.longitude,
    altitude_m: at.position.altitude_m, datum: 'msl',
    heading_deg: at.heading_deg, pitch_deg: at.pitch_deg, tilt_deg: at.tilt_deg,
    speed_mps: at.speed_mps, battery_pct: at.battery_pct, distance_done_m: at.distance_done_m});
}
RUN.summary.states = RECORDED.length;

test('a recorded run is read back and looked up, not re-simulated', () => {
  const recorded = readRun(PLAN, RECORDED);
  assert.equal(recorded.length, RECORDED.length);
  assert.equal(recorded[0].stage_label, 'gate_out', 'the leg it belongs to names it');
  assert.equal(recorded[0].passengers, 3, 'and the plan says who is aboard');
  // Between two recorded states the vehicle moves, but what it is doing is one
  // of them rather than an average of two that never happened.
  const between = sampleRun(recorded, 60.1);
  assert.ok(between.time_s === 60.1);
  assert.ok(['takeoff', 'cruise'].includes(between.stage));
  const exact = sampleRun(recorded, 80);
  assert.ok(Math.abs(exact.position.longitude - sampleFlight(PLAN, 80).position.longitude) < 1e-6,
    'a lookup lands where the plan says');
  // Held inside the flight at both ends, like the plan sampler.
  assert.equal(sampleRun(recorded, -10).time_s, 0);
  assert.equal(sampleRun(recorded, 9999).time_s, 200);
  assert.equal(sampleRun(recorded, 9999).done, true);
  // The last state can lie a moment behind the plan's rounded total or before it: the clock's end is the end.
  const late = readRun(PLAN, [...RECORDED.slice(0, -1), {...RECORDED.at(-1), t: 200.04}]);
  assert.equal(sampleRun(late, 200).done, true);
  assert.equal(sampleRun(late, 199.9).done, false);
  assert.equal(sampleRun(readRun(PLAN, RECORDED.slice(0, -1)), 200).done, true);
  assert.equal(sampleRun([], 0), null);
  // Reading back is stateless too.
  assert.deepEqual([0, 40, 120].map(t => sampleRun(recorded, t)),
    [120, 40, 0].map(t => sampleRun(recorded, t)).reverse());
});

test('a heading turns the short way round, so the nose never whips across the compass', () => {
  // The seam at north. A hovering airframe reports 0 and 360 either side of it,
  // and a taxiway corner turns ninety degrees, not two hundred and seventy.
  assert.equal(mixHeading(0, 360, 0.5), 0, 'the same heading twice is not a full turn');
  assert.equal(Math.round(mixHeading(359, 1, 0.5)), 0);
  assert.equal(Math.round(mixHeading(1, 359, 0.5)), 0);
  assert.equal(mixHeading(355, 5, 0.25), 357.5, 'a quarter of the way across the seam');
  assert.equal(Math.round(mixHeading(55, 325, 0.5)), 10, 'the corner turns the near way');
  // Ordinary turns are untouched, and every answer is a heading.
  assert.equal(mixHeading(90, 120, 0), 90);
  assert.equal(mixHeading(90, 120, 1), 120);
  assert.equal(Math.round(mixHeading(90, 120, 0.5)), 105);
  for (const [a, b] of [[0, 179], [10, 350], [200, 20], [359.9, 0.1]]) {
    for (const t of [0, 0.3, 0.5, 0.7, 1]) {
      const at = mixHeading(a, b, t);
      assert.ok(at >= 0 && at < 360, `${a}->${b} at ${t} stays a heading`);
    }
  }
  assert.equal(mixHeading(undefined, 90, 0), 0, 'a missing heading is north, not NaN');
});

test('a recorded run played across the seam turns a degree, not a full circle', () => {
  // Two states either side of north, exactly what a hovering flown airframe
  // records: read between them, the nose must not sweep the long way round.
  const recorded = readRun(PLAN, [
    {t: 0, leg: 1, f: 0, stage: 'takeoff', kind: 'vertical', mode: 'multirotor', latitude: 37.5,
      longitude: 126.902, altitude_m: 20, heading_deg: 359, pitch_deg: 0, tilt_deg: 0,
      speed_mps: 0, battery_pct: 100, distance_done_m: 0},
    {t: 1, leg: 1, f: 1, stage: 'takeoff', kind: 'vertical', mode: 'multirotor', latitude: 37.5,
      longitude: 126.902, altitude_m: 50, heading_deg: 1, pitch_deg: 0, tilt_deg: 0,
      speed_mps: 0, battery_pct: 99, distance_done_m: 0},
  ]);
  for (let t = 0; t <= 1; t += 0.1) {
    const at = sampleRun(recorded, t).heading_deg;
    assert.ok(at > 358 || at < 2, `at ${t.toFixed(1)}s the heading is ${at}, not near north`);
  }
});

test('a plan is sampled by time: any second is a place, a stage and a battery level', () => {
  assert.equal(totalSeconds(PLAN), 200);
  const start = sampleFlight(PLAN, 0);
  assert.equal(start.stage, 'gate_out');
  assert.deepEqual([start.position.longitude, start.position.altitude_m], [126.90, 20]);
  assert.equal(start.battery_pct, 100);
  assert.equal(start.passengers, 3, 'who is aboard travels with the sample');
  // Half way through the taxi is half way along its path and half its battery cost.
  const taxi = sampleFlight(PLAN, 25);
  assert.ok(Math.abs(taxi.position.longitude - 126.901) < 1e-6);
  assert.ok(Math.abs(taxi.battery_pct - 99.9) < 1e-6);
  // The take-off stands still and climbs.
  const lifting = sampleFlight(PLAN, 55);
  assert.equal(lifting.stage, 'takeoff');
  assert.equal(lifting.position.longitude, 126.902, 'a vertical leg does not move over the ground');
  assert.ok(Math.abs(lifting.position.altitude_m - 35) < 1e-6, 'but it does rise');
  assert.equal(lifting.airborne, true);
  // Charging is the only stage the battery climbs in.
  const charging = sampleFlight(PLAN, 180);
  assert.equal(charging.charging, true);
  assert.ok(charging.battery_pct > PLAN.legs[4].battery_end_pct);
  assert.equal(charging.speed_mps, 0);
  assert.equal(charging.color, STAGE_COLORS.charge);
  // Time is held inside the flight at both ends.
  assert.equal(sampleFlight(PLAN, -50).time_s, 0);
  const over = sampleFlight(PLAN, 5000);
  assert.equal(over.time_s, 200);
  assert.equal(over.done, true);
  assert.equal(over.battery_pct, 100);
  assert.equal(sampleFlight({legs: []}, 0), null);
});

test('the way through the air turns along curves, on the ground it is as planned', () => {
  const corner = [[126.902, 37.50, 50, 'msl'], [126.95, 37.50, 50, 'agl'], [126.95, 37.54, 50, 'msl']], taxi = [[126.90, 37.50, 20], [126.901, 37.50, 20], [126.901, 37.501, 20]];
  const plan = {...PLAN, legs: [leg('gate_out', 'G1 → F1', taxi, 0, 50, 176, 4, 100, 99.8), leg('cruise', 'F1 → F2', corner, 50, 200, 8000, 45, 99, 96)]};
  const drawn = roundCorners(plan), [ground, air] = drawn.legs;
  assert.deepEqual(ground, plan.legs[0]); assert.ok(air.path.length > 12);
  assert.deepEqual([air.path[0], air.path.at(-1)].map(point => point.map(value => (typeof value === 'number' ? Number(value.toFixed(9)) : value))), [corner[0], corner[2]]);
  assert.ok(air.path.slice(1, -1).every(point => point[3] === 'agl'), 'the datum stays with the heights');
  assert.ok(Math.min(...air.path.map(([longitude, latitude]) => distanceM({longitude, latitude}, {longitude: 126.95, latitude: 37.5}))) > 800, 'nobody flies over a corner of ninety degrees');
  assert.equal(roundCorners(drawn), drawn, 'drawn once'); assert.equal(roundCorners(null), null); assert.equal(plan.legs[1].path, corner);
  // The aircraft in the middle of the turn is on the curve too.
  const turning = sampleFlight(drawn, 50 + 200 * .52); assert.ok(turning.heading_deg > 10 && turning.heading_deg < 80);
});

test('sampling is stateless, so scrubbing back gives exactly what playing forward gave', () => {
  const forward = [0, 25, 55, 80, 120, 180].map(t => sampleFlight(PLAN, t));
  const backward = [180, 120, 80, 55, 25, 0].map(t => sampleFlight(PLAN, t)).reverse();
  assert.deepEqual(forward, backward);
});

test('a leg that stands still keeps the heading it arrived with, and the distance flown only grows', () => {
  const cruise = sampleFlight(PLAN, 80);
  assert.ok(cruise.heading_deg > 80 && cruise.heading_deg < 100, 'due east along the cruise');
  // Landing and charging do not move, so they hold the cruise heading.
  assert.equal(Math.round(sampleFlight(PLAN, 105).heading_deg), Math.round(cruise.heading_deg));
  assert.equal(Math.round(sampleFlight(PLAN, 180).heading_deg), Math.round(sampleFlight(PLAN, 130).heading_deg));
  let last = -1;
  for (let t = 0; t <= 200; t += 5) {
    const at = sampleFlight(PLAN, t);
    assert.ok(at.distance_done_m >= last, 'distance never goes backwards');
    last = at.distance_done_m;
    assert.ok(at.remaining_s >= 0 && at.remaining_s <= 200);
  }
});

test('the pieces a sample is built from', () => {
  assert.ok(Math.abs(distanceM({latitude: 37.5, longitude: 126.9}, {latitude: 37.5, longitude: 126.902}) - 176.6) < 1);
  assert.equal(Math.round(bearingDeg({latitude: 37.5, longitude: 126.9}, {latitude: 37.5, longitude: 126.91})), 90);
  assert.equal(Math.round(bearingDeg({latitude: 37.5, longitude: 126.9}, {latitude: 37.51, longitude: 126.9})), 0);
  const marks = legMarks(PLAN.legs[0]);
  assert.equal(marks.marks.length, 2);
  assert.ok(marks.total > 170);
  assert.equal(legMarks(PLAN.legs[1]).total, 0, 'a vertical leg covers no ground');
  assert.equal(alongLeg(PLAN.legs[1], 0.5).altitude_m, 35);
  assert.equal(alongLeg({path: []}, 0.5), null);
  assert.equal(legAt(PLAN, 60).index, 2, 'a boundary belongs to the leg that starts there');
  assert.equal(legAt(PLAN, 59.9).index, 1);
  assert.equal(clock(65), '1:05');
  assert.equal(clock(3725), '1:02:05');
  assert.equal(metres(950), '950 m');
  assert.equal(metres(1590), '1.59 km');
  assert.equal(speedKph(45), '162 km/h');
  assert.equal(batteryLevel(80), 'ready');
  assert.equal(batteryLevel(45), 'caution');
  assert.equal(batteryLevel(20), 'low');
});

// ---- the map ----------------------------------------------------------
class Cartesian3 {constructor(x, y, z) {Object.assign(this, {x, y, z});} static fromDegrees(lon, lat, h = 0) {return new Cartesian3(lon, lat, h);}}
class Entities {constructor() {this.values = [];} add(d) {const e = {...d}; this.values.push(e); return e;} remove(e) {this.values = this.values.filter(v => v !== e);}}
class Primitives {constructor() {this.values = [];} add(p) {this.values.push(p); return p;} remove(p) {this.values = this.values.filter(v => v !== p);}}
const C = {Cartesian3, Cartesian2: class {constructor(x, y) {this.x = x; this.y = y;}},
  Color: {fromCssColorString: css => ({css, withAlpha(alpha) {return {css, alpha};}})},
  LabelStyle: {FILL_AND_OUTLINE: 'fo'}, VerticalOrigin: {BOTTOM: 'b'},
  DistanceDisplayCondition: class {constructor(near, far) {this.near = near; this.far = far;}},
  PolylineDashMaterialProperty: class {constructor(o) {Object.assign(this, o); this.dashed = true;}},
  ArcType: {NONE: 'none'}, PrimitiveCollection: Primitives,
  HeadingPitchRoll: class {constructor(h, p, r) {Object.assign(this, {heading: h, pitch: p, roll: r});}},
  Math: {toRadians: degrees => degrees * Math.PI / 180},
  Transforms: {headingPitchRollToFixedFrame: (position, hpr) => ({position, hpr, scale: 1})},
  Matrix4: {multiplyByUniformScale: (matrix, scale) => {matrix.scale = scale; return matrix;}}};

test('the map draws the whole plan once and then only moves the aircraft', () => {
  const entities = new Entities();
  const engine = {...C, BillboardCollection: Primitives, Color: {...C.Color, WHITE: {withAlpha: alpha => ({alpha})}}};
  const layer = new FlightLayer(engine, {entities, scene: {primitives: new Primitives()}});
  assert.equal(layer.show(PLAN), 6, 'a line per leg, including the ones that stand still');
  const lines = entities.values.filter(e => e.polyline && e.aerodtFlight?.kind === 'leg');
  assert.equal(lines.length, 6);
  assert.equal(lines[2].polyline.material.css, STAGE_COLORS.cruise, 'each leg in its own colour');
  assert.equal(lines[0].polyline.distanceDisplayCondition.far, VISIBLE_METRES);
  const marker = entities.values.find(e => e.point);
  const name = layer.flightName.label;
  assert.equal(name.text, 'UAM-VP1-VP2');
  const count = entities.values.length;
  // Moving writes positions; nothing is added or removed.
  assert.equal(layer.moveTo(sampleFlight(PLAN, 80)), true);
  assert.equal(entities.values.length, count, 'a played second rebuilds nothing');
  assert.equal(marker.position.x, sampleFlight(PLAN, 80).position.longitude);
  assert.equal(marker.point.color.css, STAGE_COLORS.cruise);
  assert.match(name.text, /순항/);
  const drop = entities.values.find(e => e.polyline && !e.aerodtFlight);
  assert.equal(drop.polyline.positions[0].z, 0, 'a line down to the ground under it');
  assert.equal(drop.polyline.positions[1].z, marker.position.z);
  assert.equal(layer.moveTo(null), false);
  layer.setVisible(false);
  assert.ok(entities.values.every(e => e.show === false));
  assert.equal(layer.show(null), 0);
  assert.equal(entities.values.length, 0, 'clearing the plan takes it all off');
});

test('the line down to the ground is moved with the aircraft, never handed to Cesium as a new shape', () => {
  class CallbackProperty {constructor(read, isConstant) {Object.assign(this, {read, isConstant});} getValue() {return this.read();}}
  const entities = new Entities(), layer = new FlightLayer({...C, CallbackProperty}, {entities, scene: {primitives: new Primitives()}});
  layer.show(PLAN);
  const {polyline} = entities.values.find(e => e.polyline && !e.aerodtFlight), {positions} = polyline;
  assert.equal(positions.isConstant, false, 'a line that may move is not put in a batch');
  let written = 0;
  Object.defineProperty(polyline, 'positions', {get: () => positions, set: () => {written++;}});
  for (const seconds of [55, 80, 105]) {
    const {position} = sampleFlight(PLAN, seconds);
    layer.moveTo(sampleFlight(PLAN, seconds));
    assert.deepEqual(positions.getValue().map(p => [p.x, p.y, p.z]),
      [[position.longitude, position.latitude, 0], [position.longitude, position.latitude, position.altitude_m]]);
  }
  assert.equal(written, 0);
});

test('the model is turned to fly the path it is on, not ninety degrees across it', () => {
  const entities = new Entities();
  const layer = new FlightLayer(C, {entities, scene: {primitives: new Primitives()}},
    {assets: () => ({uri: '/visual-assets/x.glb', size_m: 8})});
  layer.show(PLAN);
  // The library loads a glTF forward-axis X, but a heading frame points its +Y
  // along the heading, so the frame is built a quarter turn back. Without this
  // the aircraft crabs sideways down the whole cruise — which is what it did.
  assert.equal(MODEL_HEADING_OFFSET_DEG, 90);
  const cruise = sampleFlight(PLAN, 80);
  const matrix = layer.matrixFor(cruise);
  const degrees = radians => Math.round(radians * 180 / Math.PI) || 0;   // no negative zero
  assert.equal(degrees(matrix.hpr.heading), Math.round(cruise.heading_deg) - 90);
  // Metre-authored geometry keeps its native size; no 15 m normalization.
  assert.equal(matrix.scale, 1, 'pose must preserve native metre scale');
  // A leg that stands still keeps the heading it arrived with, so a hover on
  // the deck faces the way it taxied rather than snapping north.
  const hovering = layer.matrixFor(sampleFlight(PLAN, 105));
  assert.equal(degrees(hovering.hpr.heading), degrees(matrix.hpr.heading));
});

// ---- the panel --------------------------------------------------------
const OPTIONS = {
  vertiports: [{id: 'VP1', name: '여의도', gates: ['G1'], takeoff_fato: 'F1', landing_fato: 'F2'},
    {id: 'VP2', name: '봉천', gates: ['G1'], takeoff_fato: 'F1', landing_fato: 'F2'},
    {id: 'VP3', name: '외딴곳', gates: ['G1'], takeoff_fato: 'F1', landing_fato: 'F2'}],
  reachable: {VP1: ['VP2', 'VP3'], VP2: [], VP3: []},
  aircraft: [{id: 'aerodt_airtaxi', passenger_capacity: 4}],
  stages: [], defaults: {passengers: 3, battery_start_pct: 100},
};

function harness({fail = false, options = OPTIONS, run = RUN} = {}) {
  const body = new FakeElement("div"), dock = new FakeElement("div"), page = new FakeElement("main");
  page.append(body, dock);
  const asked = [], preparedAsked = [], plans = [], samples = [], focused = [], followed = [], notices = [];
  let time = 0;
  // A stand-in for requestAnimationFrame: one callback is pending at a time and
  // the player re-books it each frame, which is what a timer cannot model.
  let pending = null, id = 0;
  const panel = new PlanPanel({
    api: {
      options: async () => options,
      prepare: async body => {preparedAsked.push(body); return {plan_id: "plan-test", plan: PLAN};},
      // The engine flies it and the Data Layer keeps it; the panel is handed
      // the recorded run, not a plan to simulate itself.
      fly: async body => {
        asked.push(body);
        if (fail) throw Object.assign(new Error('no'), {data: {message: '항로가 이어지지 않습니다.'}});
        return {run, plan: PLAN, states: RECORDED};
      },
    },
    document: fakeDocument, controlHost: dock, notify: (s, m) => notices.push([s, m]),
    onPlan: plan => plans.push(plan), onSample: sample => samples.push(sample), onFocus: s => focused.push(s),
    onFollow: s => followed.push(s),
    setTimer: fn => {pending = fn; return ++id;}, clearTimer: () => {pending = null;},
    now: () => time,
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  // Frames of a fifth of a second, which is inside the step the player clamps
  // a long stall to, so playing `seconds` really advances that many seconds.
  const advance = seconds => {
    for (let left = seconds; left > 1e-9; left -= 0.2) {
      time += Math.min(0.2, left) * 1000;
      const frame = pending; pending = null;
      if (frame) frame();
    }
  };
  return {panel, body, page, dock, asked, preparedAsked, plans, samples, focused, followed, notices, settle, advance,
    frames: () => pending};
}

test('a late options response cannot replace the next form, and a multi-flight editor never requests a hidden single-flight form',async()=>{
  const h=harness();let releases=[];
  h.panel.api.options=()=>new Promise(resolve=>releases.push(resolve));
  const old=h.panel.render(h.body),fresh=h.panel.render(h.body);
  assert.match(h.body.textContent,/불러오는 중/);
  releases[1](OPTIONS);await fresh;releases[0]({vertiports:[]});await old;
  assert.equal(h.panel.options,OPTIONS);assert.ok(h.page.querySelector('#plan-prepare'));
  const multi=harness();let requests=0;
  multi.panel.api.options=async()=>{requests++;return OPTIONS;};
  multi.panel.setPurpose('multi');await multi.panel.render(multi.body);
  assert.equal(requests,0);multi.panel.setPurpose('single');await multi.panel.render(multi.body);
  assert.equal(requests,1);assert.equal(multi.asked.length,0);
});

test('the tab opens on a pair the network can actually fly, and only offers arrivals it reaches', async () => {
  const {panel, body, page} = harness();
  panel.render(body);
  await panel.ready;
  assert.equal(page.querySelector('[name=from_vertiport]').value, 'VP1');
  const values = select => page.querySelector(select).children.map(option => option.attributes.value);
  assert.deepEqual(values('#plan-to_vertiport'), ['VP2', 'VP3']);
  assert.deepEqual(values('#plan-from_vertiport'), ['VP1'], 'VP2 and VP3 reach nowhere, so they are not departures');
  assert.deepEqual(arrivalsFor(OPTIONS, 'VP1').map(item => item.id), ['VP2', 'VP3']);
  // The flight control choices are named in Korean only; the keys stay on hover.
  assert.deepEqual(page.querySelector('#plan-control_mode').children.map(option => option.textContent), ['자동 비행', '수동 비행']);
  assert.deepEqual(firstFlyablePair(OPTIONS), {from: 'VP1', to: 'VP2'});
  assert.equal(firstFlyablePair({vertiports: [], reachable: {}}), null);
  assert.equal(page.querySelector('[name=passengers]').value, '3');
});

test('nothing to fly is said plainly rather than offering an empty form', async () => {
  const {panel, body, page} = harness({options: {...OPTIONS, reachable: {VP1: [], VP2: [], VP3: []}}});
  panel.render(body);
  await panel.ready;
  // An empty state in a few words; where to make a pair is said on hover.
  assert.equal(page.querySelector('#plan-no-pair').textContent, '운항 설계에서 두 버티포트를 잇는 항로를 먼저 만들어 주세요.');
  assert.match(page.querySelector('#plan-no-pair').getAttribute('title'), /이착륙장을 항로로 연결/);
  assert.equal(page.querySelector('#plan-build'), null);
});

test('생성 asks for the flight, draws it on the map and opens the monitor at the first second', async () => {
  const {panel, body, page, asked, plans, samples, notices, settle} = harness();
  panel.render(body);
  await panel.ready;
  await panel.prepare();
  page.querySelector('#plan-build').click();
  await settle();
  assert.deepEqual(asked, [{plan_id: 'plan-test'}]);
  assert.equal(plans.length, 1, 'the map is given the plan once');
  assert.equal(panel.recorded.length, RECORDED.length, 'and the panel plays the stored states');
  // The provenance line names the engine, so a run walked through the plan is
  // never read as one the airframe and its controller actually flew.
  assert.match(page.querySelector('#plan-source').textContent, /계획 적분 \(동역학 없음\), \d+개 상태 @ 5 Hz/);
  assert.match(page.querySelector('#plan-source').textContent, /20260910T040506Z-abcd1234/);
  assert.match(notices.at(-1)[1], /저장 20260910T040506Z-abcd1234/);
  assert.equal(samples.at(-1).time_s, 0);
  assert.match(notices.at(-1)[1], /여의도 출발, 봉천 도착/);
  assert.equal(page.querySelector('#plan-summary').textContent.includes('탑승 3/4명'), true);
  assert.equal(page.querySelector('#plan-stage').textContent, 'gate_out');
  // The flight of its conditions; the 40 s of charging after it are counted by themselves.
  assert.equal(page.querySelector('#plan-clock').textContent, '0:00 / 2:40');
  // The vehicle's own readings are the vehicle's to give when it is selected;
  // the console says where the replay is and what it is flying.
  assert.equal(page.querySelector('#plan-battery-text'), null);
  assert.equal(page.querySelector('#plan-altitude'), null);
  assert.equal(Math.round(samples.at(-1).position.altitude_m), 20, 'the map still gets the height');
  assert.equal(page.querySelectorAll('.flight-phase').length, 6, 'the flight is listed stage by stage');
  assert.equal(page.querySelector('#plan-leg-0').getAttribute('data-state'), 'now');
  assert.equal(page.querySelector('#plan-leg-3').getAttribute('data-state'), 'next');
  assert.match(page.querySelector('#plan-summary').textContent, /비행 2:40, 충전 포함 3:20/);
});

test('a flight the physics flew says so, and says the taxi was not', async () => {
  const {panel, body, page, settle} = harness({run: {...RUN, summary: {
    ...RUN.summary, engine: 'native-fastphysics-simpleflight',
    ground_engine: 'kinematic-plan-integrator'}}});
  panel.render(body);
  await panel.ready;
  await panel.prepare();
  page.querySelector('#plan-build').click();
  await settle();
  const source = page.querySelector('#plan-source').textContent;
  assert.match(source, /동역학 및 제어 비행 \(FastPhysics \+ SimpleFlight\)/);
  assert.match(source, /지상 구간은 계획 적분/, 'the ground is not claimed as flown');
});

test('playing advances the flight, the monitor follows it and it stops at the end', async () => {
  const {panel, body, page, samples, advance, settle} = harness();
  panel.render(body);
  await panel.ready;
  await panel.prepare();
  page.querySelector('#plan-build').click();
  await settle();
  panel.setSpeed(1);
  page.querySelector('#plan-play').click();
  assert.equal(page.querySelector('#plan-play').textContent, '일시정지');
  advance(80);
  assert.equal(Math.round(panel.time), 80);
  assert.equal(page.querySelector('#plan-stage').textContent, 'cruise');
  assert.equal(page.querySelector('#plan-rate').textContent, '×1');
  assert.equal(Math.round(samples.at(-1).speed_mps * 3.6), 162, 'the speed goes to the map, not to a readout here');
  assert.equal(page.querySelector('#plan-leg-2').getAttribute('data-state'), 'now');
  assert.equal(page.querySelector('#plan-leg-0').getAttribute('data-state'), 'done');
  assert.ok(samples.at(-1).airborne, 'the map is told where it is on every tick');
  assert.equal(page.querySelector('#plan-scrub').value, '80');
  // Pausing holds it; playing again carries on from there.
  page.querySelector('#plan-play').click();
  const held = panel.time;
  advance(30);
  assert.equal(panel.time, held, 'a paused flight does not move');
  assert.equal(page.querySelector('#plan-play').textContent, '재생');
  page.querySelector('#plan-play').click();
  advance(200);
  assert.equal(panel.time, 200, 'it ends where the plan ends');
  assert.equal(panel.timer, null, 'and stops itself there rather than looping');
  assert.equal(samples.at(-1).charging, true, 'the flight ends plugged in at the stand');
  assert.equal(Math.round(samples.at(-1).battery_pct), 100, 'charged back to full');
});

test('a record whose last state lies a moment behind the planned end says that it is over, and plays again from its start', async () => {
  const {panel, body, page, advance, settle} = harness();
  panel.render(body);
  await panel.ready;
  await panel.prepare();
  page.querySelector('#plan-build').click();
  await settle();
  panel.recorded = [...panel.recorded.slice(0, -1), {...panel.recorded.at(-1), time_s: 200.04}];
  panel.seek(199); page.querySelector('#plan-play').click(); advance(5);
  assert.equal(panel.timer, null);
  assert.equal(page.querySelector('#plan-transport-state').textContent, '재생 완료');
  assert.equal(page.querySelector('#plan-play').textContent, '재생');
  page.querySelector('#plan-play').click(); advance(1);
  assert.ok(panel.time > 0 && panel.time < 20, 'from the start again');
});

test('the scrubber, the leg list and the speed button move the same clock', async () => {
  const {panel, body, page, samples, followed, advance, settle} = harness();
  panel.render(body);
  await panel.ready;
  await panel.prepare();
  page.querySelector('#plan-build').click();
  await settle();
  const scrub = page.querySelector('#plan-scrub');
  scrub.value = '150'; scrub.oninput();
  assert.equal(panel.time, 150);
  assert.equal(page.querySelector('#plan-stage').textContent, 'gate_in');
  assert.equal(samples.at(-1).time_s, 150);
  // A leg in the list jumps to where it begins.
  page.querySelector('#plan-leg-5').click();
  assert.equal(panel.time, 160);
  assert.equal(samples.at(-1).charging, true);
  // 처음으로 rewinds and stops.
  page.querySelector('#plan-stop').click();
  assert.equal(panel.time, 0);
  assert.equal(panel.timer, null);
  // Opening the chooser does not change the playback speed.
  // 1, 2, 4, 10, 30: the steps an operator asked for, in that order.
  assert.deepEqual(SPEEDS, [1, 2, 4, 10, 30]);
  const button = page.querySelector('#plan-rate');
  const before = panel.speed;
  button.click();
  assert.equal(panel.speed,before);
  const next=SPEEDS[(SPEEDS.indexOf(before) + 1) % SPEEDS.length];
  page.querySelector('#plan-speed-'+next).click();
  assert.equal(panel.speed,next);
  // And the right button on it puts the replay back to real time from anywhere.
  button.oncontextmenu({preventDefault: () => {}});
  assert.equal(panel.speed, 1);
  assert.equal(page.querySelector('#plan-rate').textContent, '×1');
  // 기체 추적 rides the camera along, and pressing it again hands it back.
  const follow = page.querySelector('#plan-follow');
  assert.equal(follow.textContent, '추적 중', 'new execution attaches the camera without an extra click');
  assert.equal(panel.following, true);
  assert.equal(follow.textContent, '추적 중');
  assert.equal(followed.at(-1).time_s, 0, 'the camera is put on the aircraft at once');
  const rode = followed.length;
  panel.setSpeed(1);
  panel.play();
  advance(2);
  assert.ok(followed.length > rode + 5, 'and moves with it on every frame, not once a tick');
  panel.pause();
  follow.click();
  assert.equal(panel.following, false);
  assert.equal(followed.at(-1), null, 'letting go hands the camera back');
});

test('a refused flight is reported, while closing the editor does not stop independent replay', async () => {
  const {panel, body, page, settle, advance} = harness({fail: true});
  panel.render(body);
  await panel.ready;
  await panel.prepare();
  page.querySelector('#plan-build').click();
  await settle();
  assert.equal(page.querySelector('#plan-error').textContent, '항로가 이어지지 않습니다.');
  assert.equal(page.querySelector('#plan-vehicle'), null, 'and no monitor is opened for a flight that is not there');
  const other = harness();
  other.panel.render(other.body);
  await other.panel.ready;
  await other.panel.prepare();
  other.page.querySelector('#plan-build').click();
  await other.settle();
  other.page.querySelector('#plan-play').click();
  other.panel.deactivate();
  assert.notEqual(other.panel.timer, null, 'closing the editor leaves the independent replay clock running');
  const held = other.panel.time;
  other.advance(60);
  assert.ok(other.panel.time > held);
  other.panel.destroy();assert.equal(other.panel.timer,null);
});

test('the page and the globe carry the flight plan through to the map', () => {
  assert.match(app, /import \{PlanPanel\} from '\.\.\/\.\.\/solutions\/aam\/integrated_operations\/ui\/planning\/plan_panel\.js(?:\?v=[^']+)?'/);
  assert.match(app, /\/api\/simulation\/plans\/options/);
  assert.match(app, /fly:definition=>sendJSON\('POST','\/api\/simulation\/runs',definition,\{\},300000\)/,
    'VDT batch flight can outlast the 12-second editor timeout');
  assert.match(app, /\/api\/simulation\/runs\/\$\{encodeURIComponent\(runId\)\}\/states/,
    'and can read a stored run back');
  assert.match(app, /onPlan:plan=>\{liveGlobe\?\.showFlightPlan\(plan\);if\(!plan\)liveGlobe\?\.clearHover\(\)/);
  assert.match(app, /onSample:sample=>\{?liveGlobe\?\.moveFlight\(sample\)/);
  assert.match(globe, /this\.flightLayer=new FlightLayer\(C,v,\{assets:/, 'the layer is given the asset catalogue');
  assert.match(globe, /deckTopOf\(id\)/, 'and the deck heights a plan is resolved against');
  assert.match(globe, /this\.flightLayer\?\.pick\(/, 'a click on the aircraft is answered');
  assert.match(app, /groundHeights:async\(points,\{signal\}=\{\}\)=>\{[\s\S]{0,160}liveGlobe\?liveGlobe\.groundHeights\(points,\{failed:null,signal\}\)/);
  assert.match(app,/waitForScene:async[\s\S]{0,130}flight=globe\.flightLayer[\s\S]{0,140}await flight\.waitForFrame\(\{signal\}\);\}finally\{globe\.coverMap\(-cover\);\}\s*await globe\.waitForActiveView\(\{signal/);
  assert.match(app, /deckTop:id=>liveGlobe\?\.deckTopOf\(id\)/);
  assert.match(app, /onFlightPick:/, 'the page hears the click');
  assert.match(globe, /showFlightPlan\(plan\)/);
  assert.match(globe, /moveFlight\(sample\)/);
  assert.match(globe, /this\.flightLayer\?\.destroy\(\)/);
  assert.match(simulation, /this\.planPanel\.render\(slot\)/, 'the plans tab delegates like the routes tab');
  assert.match(simulation, /this\.planPanel\?\.deactivate\(\)/);
  assert.match(css, /\.plan-battery-fill\{[^}]*background:#7fe0a3/);
  assert.match(css, /\.plan-leg\[data-state=now\]/);
});

test('single and multi tabs preserve the chosen visual model and never launch on selection', async () => {
  const visual_models=['projectairsim_airtaxi','x_57','joby_s4','kp2a','amvlab_evtol'].map((id,i)=>({id,name:id,note:'visual only',passenger_capacity:[4,4,2,6,8][i]}));
  const h=harness({options:{...OPTIONS,visual_models}});await h.panel.render(h.body);
  assert.equal(h.page.querySelector('#plan-visual_asset_id').children.length,5);
  h.page.querySelector('#plan-visual_asset_id').value='joby_s4';h.panel.showModel();
  assert.equal(h.panel.values().passengers,2);
  assert.equal(h.page.querySelector('#plan-passengers').max,'2');
  h.page.querySelector('#plan-tab-multi').click();
  assert.equal(h.panel.single.hidden,true);assert.equal(h.panel.multi.hidden,false);assert.equal(h.asked.length,0);
  h.page.querySelector('#plan-tab-single').click();assert.equal(h.panel.values().visual_asset_id,'joby_s4');
  h.panel.deactivate();await h.panel.render(h.body);assert.equal(h.panel.values().visual_asset_id,'joby_s4');
  await h.panel.prepare();await h.panel.build();assert.equal(h.preparedAsked[0].visual_asset_id,'joby_s4');assert.equal(h.asked[0].plan_id,'plan-test');
});

test('aircraft preview distinguishes dynamics and controller while preserving operating speeds', async () => {
  const visual_models=[
    {id:'kp2a',name:'KP2A',flight_model:{label:'전방 2로터 틸트 · 1,600 kg',max_speed_mps:40,tilt_count:2,controller_id:'front-tiltrotor-wrench-v3'}},
    {id:'joby_s4',name:'Joby S4',dynamics_asset_id:'projectairsim_airtaxi',flight_model:{label:'쿼드 틸트 · 1,600 kg',max_speed_mps:55,tilt_count:4,controller_id:'model-based-tiltrotor-h2-operational-v1'}}];
  const h=harness({options:{...OPTIONS,visual_models}});await h.panel.render(h.body);
  h.page.querySelector('#plan-visual_asset_id').value='kp2a';h.panel.showModel();
  assert.match(h.panel.modelPreview.textContent,/속도는 운용 설정 적용/);
  assert.doesNotMatch(h.panel.modelPreview.textContent,/undefined|대표 기체/);
  assert.doesNotMatch(h.panel.modelPreview.textContent,/최대|40 m\/s/);
  assert.match(h.panel.modelPreview.textContent,/front-tiltrotor-wrench-v3/);
  h.page.querySelector('#plan-visual_asset_id').value='joby_s4';h.panel.showModel();
  assert.match(h.panel.modelPreview.textContent,/틸트 구동기 4개/);
  assert.match(h.panel.modelPreview.textContent,/대표 기체 동역학 적용/);
  assert.doesNotMatch(h.panel.modelPreview.textContent,/최대|55 m\/s/);
  assert.doesNotMatch(h.panel.modelPreview.textContent,/front-tiltrotor-wrench/);
  assert.equal(h.asked.length,0);
});

test('double-clicking generation cannot create duplicate runs, and failure releases the button', async () => {
  const h=harness({fail:true});await h.panel.render(h.body);
  await h.panel.prepare();const first=h.panel.build(),second=h.panel.build();await Promise.all([first,second]);
  assert.equal(h.asked.length,1);assert.equal(h.page.querySelector('#plan-build').disabled,false);
  await h.panel.build();assert.equal(h.asked.length,2);
});

test('flight model selection is separate from the library and rejects stale model loads', async () => {
  let finish, destroyed=0;
  const loading=new Promise(resolve=>{finish=resolve;});
  const cesium={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:()=>loading}};
  const original={uri:'/original.glb',metadata_uri:'/asset.json',flight_visual:{uri:'/flight.glb',rotors:{nodes:[]}}};
  const layer=new FlightLayer(cesium,{entities:new Entities(),scene:{primitives:new Primitives()}},{assets:()=>original});
  layer.show({...PLAN,aircraft:{asset_id:'joby_s4'}});
  assert.equal(layer.asset().uri,'/flight.glb');assert.equal(original.uri,'/original.glb');
  layer.sample=sampleFlight(PLAN,0);
  const pending=layer.loadModel();
  layer.show({...PLAN,aircraft:{asset_id:'kp2a'}});
  finish({destroy:()=>destroyed++});await pending;
  assert.equal(destroyed,1);assert.equal(layer.model,null);assert.equal(layer.modelFailed,false);
});

test('switching plans starts the new 3D model before the old load settles', async () => {
  const requests=[];
  const cesium={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:options=>new Promise(resolve=>{
    requests.push({url:options.url,resolve});
  })}};
  const assets=id=>({uri:`/${id}-library.glb`,flight_visual:{uri:`/${id}-flight.glb`}});
  const layer=new FlightLayer(cesium,{entities:new Entities(),scene:{primitives:new Primitives()}},{assets});
  const first={...PLAN,aircraft:{asset_id:'joby_s4'}};
  const second={...PLAN,aircraft:{asset_id:'kp2a'}};
  layer.show(first);
  layer.sample=sampleFlight(PLAN,0);
  const loadingFirst=layer.loadModel();
  assert.equal(requests.length,1);

  layer.show(second);
  layer.sample=sampleFlight(PLAN,0);
  const loadingSecond=layer.loadModel();
  assert.deepEqual(requests.map(request=>request.url),['/joby_s4-flight.glb','/kp2a-flight.glb'],
    'a paused second plan cannot wait for the old download or its timeout');

  let staleDestroyed=0;
  requests[0].resolve({destroy:()=>{staleDestroyed++;}});
  await loadingFirst;
  assert.equal(staleDestroyed,1);
  assert.equal(layer.modelLoading,true,'the old completion must not release the new load guard');
  const retry=layer.loadModel();
  assert.equal(requests.length,2,'the second model must not be downloaded twice');
  await retry;

  const secondModel={ready:true,errorEvent:{addEventListener:()=>{}},destroy:()=>{}};
  requests[1].resolve(secondModel);
  await loadingSecond;
  assert.equal(layer.model,secondModel);
  assert.equal(layer.modelLoading,false);
  assert.equal(layer.modelFailed,false);
});

test('reopening the panel during generation keeps its guard and releases the new button', async () => {
  const h=harness();let finish;h.panel.api.fly=()=>new Promise(resolve=>{finish=resolve;});
  await h.panel.render(h.body);await h.panel.prepare();const pending=h.panel.build();h.panel.deactivate();await h.panel.render(h.body);
  assert.equal(h.page.querySelector('#plan-build').disabled,true);
  finish({plan:PLAN,run:RUN,states:RECORDED});await pending;
  assert.equal(h.page.querySelector('#plan-build').disabled,false);
});


test('planning and execution are separate actions; preparation never starts flight or replay', async () => {
  const h=harness();await h.panel.render(h.body);
  assert.equal(h.page.querySelector('#plan-build').disabled,true);
  assert.equal(h.page.querySelector('#plan-build').hidden, true);
  await h.panel.build();assert.equal(h.asked.length,0);
  h.page.querySelector('#plan-prepare').click();await h.settle();
  assert.equal(h.preparedAsked.length,1);assert.equal(h.asked.length,0);
  assert.equal(h.plans.length,0);assert.equal(h.samples.length,0);
  assert.match(h.page.querySelector('#plan-review-slot').textContent,/plan-test/);
  assert.equal(h.page.querySelector('#plan-build').hidden, false);
  assert.equal(h.page.querySelector('#plan-build').disabled,false);
  await h.panel.build();assert.deepEqual(h.asked,[{plan_id:'plan-test'}]);
});

test('editing invalidates a prepared plan, including edits without a DOM change event', async () => {
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();
  h.page.querySelector('#plan-passengers').value='1';h.panel.formSlot.oninput();
  assert.equal(h.page.querySelector('#plan-build').disabled,true);
  assert.equal(h.panel.prepared,null);await h.panel.build();assert.equal(h.asked.length,0);
  await h.panel.prepare();h.page.querySelector('#plan-passengers').value='2';
  await h.panel.build();assert.equal(h.asked.length,0);
});

test('late preparation cannot authorize edited inputs and reopening preserves a matching plan', async () => {
  const h=harness();await h.panel.render(h.body);
  let finish,calls=0;h.panel.api.prepare=()=>{calls++;return new Promise(resolve=>{finish=resolve;});};
  const pending=h.panel.prepare();await h.panel.prepare();assert.equal(calls,1);
  h.page.querySelector('#plan-passengers').value='1';
  finish({plan_id:'late',plan:PLAN});await pending;
  assert.equal(h.panel.prepared,null);assert.match(h.panel.error.textContent,/입력 변경/);
  h.panel.api.prepare=async()=>({plan_id:'current',plan:PLAN});await h.panel.prepare();
  h.panel.deactivate();await h.panel.render(h.body);
  assert.equal(h.panel.prepared.plan_id,'current');assert.equal(h.page.querySelector('#plan-build').disabled,false);
});

test('preparation errors release controls without creating a run', async () => {
  const h=harness();await h.panel.render(h.body);
  h.panel.api.prepare=async()=>{throw new Error('offline');};await h.panel.prepare();
  assert.equal(h.page.querySelector('#plan-prepare').disabled,false);
  assert.equal(h.page.querySelector('#plan-build').disabled,true);assert.equal(h.asked.length,0);
  assert.match(h.panel.error.textContent,/계획 저장 실패/);
});

test('only a successfully mounted replay returns focus control to its workspace',async()=>{
  for(const fail of [true,false]){
    const h=harness({fail}),mounted=[];
    h.panel.onReplayReady=controls=>mounted.push([controls.playButton,h.panel.following,h.panel.time]);
    await h.panel.render(h.body);await h.panel.prepare();
    assert.deepEqual(mounted,[]);
    await h.panel.build();
    assert.equal(mounted.length,fail?0:1);
    if(!fail){
      assert.equal(mounted[0][0],h.dock.querySelector('#plan-play'));
      assert.deepEqual(mounted[0].slice(1),[true,0]);
      assert.equal(h.frames(),null);
    }
    h.panel.destroy();
  }
});

test('the replay actions stay together and have English labels when returning to a completed flight',async()=>{
  const h=harness();
  const en=JSON.parse(readFileSync(new URL('language/en/uam_planning.json',web),'utf8'));
  h.panel.api.run=async()=>({run:RUN,plan:PLAN});
  h.panel.setPurpose('single');await h.panel.render(h.body);await h.panel.prepare();await h.panel.build();
  await h.panel.render(h.body);
  const actions=h.body.querySelector('.plan-playback-actions');
  assert.ok(actions);
  assert.equal(en[actions.querySelector('#plan-open-controls').textContent],'Show flight controls');
  assert.equal(en[actions.querySelector('#plan-reopen').textContent],'Reopen last recording');
  assert.equal(actions.querySelector('#plan-build'),null);
  assert.equal(h.asked.length,1);
  h.panel.destroy();
});

test('the floating controls are outside the editor and keep one clock through fold/reopen', async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();await h.panel.build();
  assert.equal(h.body.querySelector('#plan-play'),null);assert.ok(h.dock.querySelector('#plan-play'));
  const bar=h.panel.controls.root;h.panel.play();h.panel.setFollowing(true);
  h.panel.controls.setCollapsed(true);h.panel.deactivate();h.advance(1);
  assert.ok(h.panel.time>0);assert.equal(h.panel.following,true);
  await h.panel.render(h.body);assert.equal(h.panel.controls.root,bar);assert.equal(h.panel.controls.collapsed,true);
  // Where the run is played is the button's own words, with the rest on hover: no sentence above it.
  assert.match(h.page.querySelector('#plan-open-controls').getAttribute('title'),/지도 하단에서 재생/);
  assert.equal(h.page.querySelector('#plan-monitor-slot').textContent,'비행 컨트롤 펼치기');
  h.page.querySelector('#plan-open-controls').click();assert.equal(h.panel.controls.collapsed,false);
  h.page.querySelector('#flight-focus').click();assert.equal(h.focused.at(-1).time_s,h.panel.time);
  const before=h.panel.time;h.page.querySelector('#flight-forward').click();assert.equal(h.panel.time,before+10);
  h.panel.destroy();assert.equal(h.frames(),null);assert.equal(h.dock.children.length,0);
});

test('destroying the panel during generation cannot resurrect a floating bar',async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();
  let finish;h.panel.api.fly=()=>new Promise(resolve=>{finish=resolve;});
  const pending=h.panel.build();h.panel.destroy();finish({plan:PLAN,run:RUN,states:RECORDED});await pending;
  assert.equal(h.plans.length,0);assert.equal(h.dock.children.length,0);assert.equal(h.frames(),null);
});

test('execution auto-follows, manual release persists, the next execution attaches again',async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();
  assert.equal(h.followed.length,0,'saving a plan does not move the camera');
  await h.panel.build();assert.equal(h.panel.following,true);assert.equal(h.followed.at(-1).time_s,0);
  h.page.querySelector('#plan-follow').click();assert.equal(h.followed.at(-1),null);
  const released=h.followed.length;h.panel.play();h.advance(1);h.panel.seek(40);
  h.panel.deactivate();await h.panel.render(h.body);
  assert.equal(h.panel.following,false);assert.equal(h.followed.length,released);
  await h.panel.build();assert.equal(h.panel.following,true);assert.equal(h.followed.at(-1).time_s,0);
});

test('cancel clears selected plan, replay, map and camera but preserves editing values',async()=>{
  const h=harness();await h.panel.render(h.body);assert.equal(h.page.querySelector('#plan-clear').disabled,true);
  await h.panel.prepare();await h.panel.build();h.panel.play();h.advance(1);
  const values=h.panel.values();h.page.querySelector('#plan-clear').click();
  assert.equal(h.frames(),null);assert.equal(h.panel.following,false);assert.equal(h.followed.at(-1),null);
  assert.equal(h.plans.at(-1),null);assert.equal(h.samples.at(-1),null);
  assert.equal(h.panel.plan,null);assert.equal(h.panel.run,null);assert.equal(h.panel.recorded,null);
  assert.equal(h.panel.prepared,null);assert.equal(h.panel.time,0);assert.equal(h.dock.children.length,0);
  assert.equal(h.page.querySelector('#plan-build').disabled,true);
  assert.match(h.page.querySelector('#plan-clear-note').textContent,/저장된 계획과 실행 기록은 유지/);
  h.panel.deactivate();await h.panel.render(h.body);assert.deepEqual(h.panel.values(),values);
  assert.equal(h.dock.children.length,0);await h.panel.prepare();await h.panel.build();
  assert.ok(h.panel.plan);assert.equal(h.panel.following,true);
});

test('cancel is reachable from a folded bar even when the editor is closed',async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();await h.panel.build();
  h.panel.controls.setCollapsed(true);h.panel.deactivate();
  h.page.querySelector('#flight-console-dismiss').click();
  assert.equal(h.dock.children.length,0);assert.equal(h.plans.at(-1),null);assert.equal(h.followed.at(-1),null);
});

test('cancel before execution removes the prepared selection without creating a run',async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();
  h.page.querySelector('#plan-clear').click();await h.panel.build();
  assert.equal(h.asked.length,0);assert.equal(h.panel.prepared,null);
});

test('late save after cancellation cannot overwrite a newly saved selection',async()=>{
  const h=harness();await h.panel.render(h.body);let finish;
  h.panel.api.prepare=()=>new Promise(resolve=>{finish=resolve;});const pending=h.panel.prepare();
  h.panel.clearFlight();h.panel.api.prepare=async()=>({plan_id:'new',plan:PLAN});await h.panel.prepare();
  finish({plan_id:'old',plan:PLAN});await pending;
  assert.equal(h.panel.prepared.plan_id,'new');assert.equal(h.panel.preparing,false);
  assert.doesNotMatch(h.page.querySelector('#plan-clear-note').textContent,/결과 표시 취소/);
});

test('late run success or failure cannot resurrect a cancelled flight or unlock a newer request',async()=>{
  for(const failure of [false,true]){
    const h=harness();await h.panel.render(h.body);await h.panel.prepare();let finish,reject;
    h.panel.api.fly=()=>new Promise((ok,no)=>{finish=ok;reject=no;});const pending=h.panel.build();
    h.panel.clearFlight();assert.match(h.panel.clearNote.textContent,/서버의 저장과 계산은 계속될 수/);
    await h.panel.prepare();let finishNew;h.panel.api.fly=()=>new Promise(ok=>{finishNew=ok;});
    const next=h.panel.build();
    if(failure)reject(new Error('old failure'));else finish({plan:PLAN,run:RUN,states:RECORDED});
    await pending;assert.equal(h.panel.building,true);assert.equal(h.panel.plan,null);
    assert.equal(h.dock.children.length,0);assert.equal(h.panel.error.textContent,'');
    finishNew({plan:PLAN,run:RUN,states:RECORDED});await next;
    assert.ok(h.panel.plan);assert.equal(h.panel.following,true);
  }
});

test('cancellation during terrain resolution does not publish a late plan',async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();let finish;
  h.panel.groundHeights=()=>new Promise(ok=>{finish=ok;});const pending=h.panel.build();await h.settle();
  assert.equal(typeof finish,'function');h.panel.clearFlight();finish(null);await pending;
  assert.equal(h.panel.plan,null);assert.equal(h.dock.children.length,0);
  assert.ok(h.plans.every(p=>p===null));assert.ok(h.followed.every(s=>s===null));
});

test('simulation selection shares current Library portraits and refreshes when catalog arrives late', async()=>{
  const visual_models=['kp2a','joby_s4'].map(id=>({id,name:id,note:'visual only'}));
  const h=harness({options:{...OPTIONS,visual_models}});await h.panel.render(h.body);
  h.page.querySelector('#plan-visual_asset_id').value='kp2a';h.panel.showModel();
  assert.equal(h.panel.modelPreview.querySelector('img'),null,'no old hard-coded portrait while catalog loads');
  h.panel.setAssets({assets:[{asset_id:'kp2a',thumbnail:'/visual-assets/kp2a/thumbnail_flight_new.jpg'},
    {asset_id:'joby_s4',thumbnail:'/visual-assets/joby_s4/thumbnail_flight_new.jpg'}]});
  assert.equal(h.panel.modelPreview.querySelector('img').getAttribute('src'),'/visual-assets/kp2a/thumbnail_flight_new.jpg');
  h.page.querySelector('#plan-visual_asset_id').value='joby_s4';h.panel.showModel();
  assert.equal(h.panel.modelPreview.querySelector('img').getAttribute('src'),'/visual-assets/joby_s4/thumbnail_flight_new.jpg');
  h.panel.setAssets({assets:[{asset_id:'joby_s4',thumbnail:'/visual-assets/joby_s4/thumbnail_flight_v2.jpg'}]});
  assert.equal(h.panel.modelPreview.querySelector('img').getAttribute('src'),'/visual-assets/joby_s4/thumbnail_flight_v2.jpg');
  assert.equal(h.asked.length,0,'photo refresh never executes a flight');
});

test('seeking explicitly resets the camera spring while normal playback does not',async()=>{
 const h=harness();await h.panel.render(h.body);await h.panel.prepare();await h.panel.build();
 const options=[];h.panel.onFollow=(_sample,option)=>options.push(option);
 h.panel.seek(40);assert.equal(options.at(-1).reset,true);
 h.panel.emit();assert.equal(options.at(-1).reset,false);
 h.panel.pause();
});
test('replay passes both immutable actuator packets to the rotor display at its playback fraction',()=>{
  const samples=[1,2].map(t=>({time_s:t,position:{latitude:0,longitude:0,altitude_m:0},
    actuator_observation:{airframe:'vtol-front-tiltrotor',rotors:{FL:{speed_radps:40*t}}}}));
  const frame=sampleRun(samples,1.25);
  assert.equal(frame.actuator_observation,samples[0].actuator_observation);
  assert.equal(frame.next_actuator_observation,samples[1].actuator_observation);
  assert.equal(frame.actuator_fraction,.25);
  assert.equal(sampleRun(samples,2).actuator_observation,samples[1].actuator_observation);
});

test('the first scene gates play, and retrying a model failure never re-flies an already recorded plan',async()=>{
  const h=harness(),frame=Promise.withResolvers(),ready=[];
  await h.panel.render(h.body);await h.panel.prepare();
  h.panel.onReplayReady=()=>ready.push(h.panel.time);
  h.panel.waitForScene=()=>frame.promise;
  const built=h.panel.build();await h.settle();
  assert.match(h.page.querySelector('#plan-progress').textContent,/기체/);
  assert.equal(h.frames(),null);assert.deepEqual(ready,[]);
  h.panel.play();assert.equal(h.frames(),null);
  frame.reject(Error('모델 오류'));await built;
  assert.match(h.page.querySelector('#plan-build').textContent,/장면 다시 열기/);
  assert.equal(h.plans.at(-1),null);
  h.panel.waitForScene=async()=>{};
  await h.panel.build();
  assert.equal(h.asked.length,1);assert.deepEqual(ready,[0]);
  assert.equal(h.page.querySelector('#plan-play').getAttribute('aria-pressed'),'false');
  h.panel.destroy();
});
test('a lost POST response is reconciled by exact plan ID with GET only, and replaying after close uses the recorded run',async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();
  let posts=0,gets=0;
  const run={...RUN,summary:{...RUN.summary,execution:{plan_id:'plan-test'}}};
  h.panel.api.fly=async()=>{posts++;throw new TypeError('lost response');};
  h.panel.api.runs=async()=>({runs:gets++?[{...RUN,run_id:'another'},run]:[]});
  h.panel.api.run=async id=>{assert.equal(id,RUN.run_id);return {run,plan:PLAN};};
  h.panel.api.states=async id=>{assert.equal(id,RUN.run_id);return {run_id:id,states:RECORDED};};
  let waits=0;
  h.panel.waitForRun=async signal=>{assert.equal(signal.aborted,false);waits++;};
  await h.panel.build();
  assert.equal(waits,1);assert.equal(gets,2);
  assert.equal(posts,1);assert.equal(h.panel.run.run_id,RUN.run_id);
  h.panel.clearFlight();assert.equal(h.panel.run,null);
  assert.match(h.page.querySelector('#plan-reopen').textContent,/다시 열기/);
  await h.panel.openRun(RUN.run_id);
  assert.equal(h.panel.time,0);assert.equal(h.frames(),null);assert.equal(posts,1);assert.equal(h.asked.length,0);
  h.panel.destroy();
});
test('a delayed flight can be looked up after automatic checks without submitting another batch',async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();
  let posts=0,waits=0,ready=false;
  const run={...RUN,summary:{...RUN.summary,execution:{plan_id:'plan-test'}}};
  h.panel.api.fly=async()=>{posts++;throw new TypeError('network');};
  h.panel.waitForRun=async()=>{waits++;};
  h.panel.api.runs=async()=>({runs:ready?[run]:[]});
  h.panel.api.run=async()=>({run,plan:PLAN});
  h.panel.api.states=async id=>({run_id:id,states:RECORDED});
  await h.panel.build();assert.ok(waits>0&&waits<60);
  assert.match(h.page.querySelector('#plan-build').textContent,/기록 확인/);
  ready=true;await h.panel.build();assert.equal(posts,1);assert.equal(h.panel.run.run_id,RUN.run_id);
  h.panel.destroy();
});
test('an edited draft, invalid numbers or a cleared scene cannot be accepted by a late response',async()=>{
  const h=harness();await h.panel.render(h.body);
  const count=h.page.querySelector('#plan-passengers');
  count.value='';await h.panel.prepare();assert.equal(h.preparedAsked.length,0);
  count.value='3';await h.panel.prepare();
  const wait=Promise.withResolvers();h.panel.api.fly=()=>wait.promise;
  const built=h.panel.build();count.value='2';h.panel.invalidatePrepared();
  wait.resolve({run:RUN,plan:PLAN,states:RECORDED});await built;
  assert.equal(h.panel.plan,null);assert.equal(h.panel.building,false);assert.equal(h.panel.prepared,null);
  assert.match(h.panel.error.textContent,/입력/);
  await h.panel.prepare();const frame=Promise.withResolvers();
  h.panel.waitForScene=()=>frame.promise;
  const pending=h.panel.build();await h.settle();h.panel.clearFlight();frame.resolve();await pending;
  assert.equal(h.panel.plan,null);assert.equal(h.dock.children.length,0);assert.equal(h.frames(),null);
});


test('a flight scene resolves only on the presented generation, with timeout and abort cleanup',async()=>{
  const callbacks=new Set();
  const layer=Object.assign(Object.create(FlightLayer.prototype),{modelLoadGeneration:1,plan:{},sample:{},asset:()=>({uri:'a.glb'}),
    scene:{postRender:{addEventListener(f){callbacks.add(f);return ()=>callbacks.delete(f);}},requestRender(){}},model:{ready:false}});
  const fire=()=>[...callbacks].forEach(f=>f());
  const first=layer.waitForFrame({timeout:250});
  fire();assert.equal(callbacks.size,1);
  layer.model.ready=true;layer.modelTexturesReady=false;fire();
  assert.equal(callbacks.size,1,'a drawable mesh can still be uploading material textures');
  layer.modelTexturesReady=true;layer.modelPartsPending=true;fire();
  assert.equal(callbacks.size,1);
  layer.modelPartsPending=false;fire();await first;assert.equal(callbacks.size,0);
  const old=layer.waitForFrame({timeout:250});layer.modelLoadGeneration++;fire();await assert.rejects(old,{name:'AbortError'});
  const ctrl=new AbortController();const pending=layer.waitForFrame({signal:ctrl.signal});ctrl.abort();
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(layer.waitForFrame({timeout:1}),/시간/);assert.equal(callbacks.size,0);
});


test('an unknown terrain height cannot unlock playback or submit a duplicate calculation',async()=>{
  const h=harness();await h.panel.render(h.body);await h.panel.prepare();
  h.panel.requireTerrain=true;h.panel.groundHeights=async()=>null;
  await h.panel.build();
  assert.equal(h.asked.length,1);assert.equal(h.panel.plan,null);
  assert.match(h.panel.error.textContent,/높이/);
  // The map that should give the heights could not be opened: the page says so, not that the ground is unknown.
  h.panel.groundHeights=async()=>{throw Error('초기 지도 준비 시간 초과');};
  await h.panel.build();
  assert.equal(h.asked.length,1);assert.equal(h.panel.plan,null);assert.match(h.panel.error.textContent,/지도 준비 시간 초과/);
  h.panel.groundHeights=async pts=>pts.map(()=>12);
  await h.panel.build();
  assert.equal(h.asked.length,1);assert.ok(h.panel.recorded.length);
  h.panel.destroy();
});
test('a replay that is opened while a manual draft is selected follows its recorded sample',async()=>{
  const h=harness();await h.panel.render(h.body);
  h.panel.controlMode='manual';
  h.panel.api.run=async()=>({plan:PLAN,run:RUN});
  h.panel.api.states=async()=>({run_id:RUN.run_id,states:RECORDED});
  await h.panel.openRun(RUN.run_id);
  assert.equal(h.followed.at(-1)?.time_s,0);assert.equal(h.frames(),null);
  h.panel.destroy();
});

test('single flight shows the current step and reverses only connected pairs without saving or starting',async()=>{
  const h=harness({options:{...OPTIONS,reachable:{VP1:['VP2','VP3'],VP2:['VP1']}}});
  const field=id=>h.page.querySelector('#plan-'+id);
  h.panel.setPurpose('single');await h.panel.render(h.body);
  const phase=()=>field('steps').children.map(node=>node.getAttribute('aria-current'));
  assert.deepEqual(phase(),['step',null,null]);
  assert.equal(field('reverse').disabled,false);
  assert.match(field('guidance').textContent,/첫 장면/);
  field('passengers').value='1';field('battery_start_pct').value='72';
  await h.panel.prepare();
  assert.deepEqual(phase(),[null,'step',null]);assert.equal(field('build').disabled,false);
  field('reverse').click();
  assert.deepEqual(h.panel.values(),{from_vertiport:'VP2',to_vertiport:'VP1',passengers:1,battery_start_pct:72});
  assert.equal(h.panel.prepared,null);assert.equal(field('build').disabled,true);
  assert.deepEqual(phase(),['step',null,null]);
  field('reverse').click();field('to_vertiport').value='VP3';h.panel.formSlot.onchange();
  assert.equal(field('reverse').disabled,true);h.panel.reverseRoute();
  assert.equal(field('from_vertiport').value,'VP1');assert.equal(field('to_vertiport').value,'VP3');
  field('control_mode').value='manual';field('control_mode').onchange();
  assert.match(field('steps').textContent,/수동 조종/);assert.match(field('guidance').textContent,/직접 조종/);
  assert.equal(h.preparedAsked.length,1);assert.equal(h.asked.length,0);
});

test('another task leaves replay and the saved draft alone, a failed archive read never retargets its run button',async()=>{
  const h=harness();
  const panel=h.panel;
  panel.setPurpose('single');await panel.render(h.body);await panel.prepare();await panel.build();
  panel.play();h.advance(.6);
  const time=panel.time,count=h.samples.length,frames=h.frames(),control=h.dock.children[0];
  panel.api.runs=async()=>({runs:[]});panel.api.run=async()=>{throw Error('read failed');};
  panel.api.states=async()=>({states:[]});
  panel.setPurpose('multi');await panel.render(h.body);
  assert.equal(h.samples.length,count);assert.equal(panel.time,time);assert.equal(h.frames(),frames);
  assert.equal(h.dock.children[0],control);
  await panel.openRun('old');
  assert.match(panel.error.textContent,/read failed/);
  panel.setPurpose('single');await panel.render(h.body);
  assert.equal(h.page.querySelector('#plan-build').textContent,'비행 계산');
  assert.equal(h.asked.length,1);assert.equal(panel.prepared.plan_id,'plan-test');
});

test('a saved flight has a route sketch and stage times, editing and returning do not submit it twice',async()=>{
  const h=harness();h.panel.setPurpose('single');await h.panel.render(h.body);await h.panel.prepare();
  assert.equal(h.panel.formSlot.getAttribute('data-reviewing'),'true');
  const summary=h.page.querySelector('.plan-review-measures');
  assert.match(summary.textContent,/94\.8/);
  assert.match(summary.textContent,/1\.59 km/);
  assert.equal(h.page.querySelector('.plan-leg-list').querySelectorAll('li').length,PLAN.legs.length);
  assert.ok(h.page.querySelector('.plan-itinerary').querySelector('polyline'));
  assert.equal(h.page.querySelector('#plan-prepare').textContent,'조건 수정');
  h.page.querySelector('#plan-prepare').click();
  assert.equal(h.panel.formSlot.getAttribute('data-reviewing'),'false');
  assert.equal(h.page.querySelector('#plan-build').disabled,true);
  await h.panel.build();assert.deepEqual(h.asked,[]);
  h.page.querySelector('#plan-prepare').click();
  assert.equal(h.panel.formSlot.getAttribute('data-reviewing'),'true');
  assert.equal(h.page.querySelector('#plan-build').disabled,false);
  assert.equal(h.preparedAsked.length,1);
  h.page.querySelector('#plan-prepare').click();
  h.page.querySelector('#plan-passengers').value='1';h.panel.formSlot.oninput();
  assert.equal(h.panel.prepared,null);
  assert.equal(h.page.querySelector('.plan-review-measures'),null);
  assert.equal(h.page.querySelector('#plan-build').disabled,true);
  h.panel.destroy();
});

test('a save finishing on another task cannot write status there or unlock a new editor',async()=>{
  const h=harness(),answer=Promise.withResolvers();
  h.panel.api.prepare=()=>answer.promise;h.panel.api.runs=async()=>({runs:[]});
  h.panel.setPurpose('single');await h.panel.render(h.body);
  const saving=h.panel.prepare();
  h.panel.deactivate();h.panel.setPurpose('multi');await h.panel.render(h.body);
  answer.resolve({plan_id:'late',plan:PLAN});await saving;
  assert.equal(h.page.querySelector('#plan-error')?.textContent||'','');
  h.panel.setPurpose('single');await h.panel.render(h.body);
  assert.equal(h.page.querySelector('#plan-prepare').disabled,false);
  assert.equal(h.page.querySelector('#plan-build').disabled,true);
  h.panel.destroy();
});

test('a completed plan compares the saved estimate with its own run, including ground time and charging',async()=>{
  const run={...RUN,summary:{...RUN.summary,execution:{plan_id:'plan-test'},duration_s:260,flight_duration_s:85},
    totals:{flight_duration_s:190,energy_kwh:8.2,battery_landing_pct:0}};
  const h=harness({run});h.panel.setPurpose('single');await h.panel.render(h.body);await h.panel.prepare();
  assert.equal(h.page.querySelector('.plan-result'),null);
  await h.panel.build();
  const result=h.page.querySelector('.plan-result').textContent;
  assert.match(result,/총 경과 시간3:204:20/);
  assert.match(result,/5\.7 kWh8\.2 kWh/);
  assert.match(result,/94\.8%0\.0%/);
  assert.equal(h.page.querySelector('#plan-build').textContent,'다시 계산');
  assert.equal(h.asked.length,1);
  h.panel.run={...run,run_id:'different',summary:{execution:{plan_id:'other'}}};
  h.panel.showPreparation();
  assert.equal(h.page.querySelector('.plan-result'),null);
  assert.equal(h.page.querySelector('#plan-build').textContent,'비행 계산');
  h.panel.destroy();
});

test('leaving playback for the schedule parks the exact frame and never resumes the clock by itself',async()=>{
  const {panel,body,plans,followed,asked,dock,advance,frames}=harness();
  await panel.render(body);await panel.prepare();await panel.build();
  panel.setSpeed(4);panel.play();advance(.6);
  const at=panel.time,run=panel.run;
  assert.ok(at>0);assert.equal(panel.displayedPlan,panel.plan);
  await panel.setReplayVisible(false);
  assert.equal(panel.displayedPlan,null);
  assert.equal(plans.at(-1),null);assert.equal(followed.at(-1),null);
  assert.equal(dock.querySelector('#flight-console'),null);
  panel.play();advance(2);assert.equal(frames(),null);assert.equal(panel.time,at);
  panel.twinBusy=()=> 'active day';
  await panel.setReplayVisible(true);assert.equal(plans.at(-1),null);
  panel.twinBusy=()=>null;
  await panel.setReplayVisible(true);
  assert.equal(panel.run,run);assert.equal(panel.time,at);
  assert.equal(panel.speed,4);assert.equal(asked.length,1);
  assert.equal(followed.at(-1).time_s,at);assert.equal(plans.at(-1),panel.plan);
  assert.equal(dock.querySelector('#plan-play').getAttribute('aria-pressed'),'false');
  panel.play();advance(.2);assert.ok(panel.time>at);
  panel.destroy();
});

test('a flight started over a recording that was put aside takes its place, also when the map is ready before the plan',async()=>{
  const request={visual_asset_id:'kp2a',from_vertiport:'VP1',to_vertiport:'VP2',passengers:2};
  const {panel,plans,asked}=harness();
  await panel.launch(request);
  await panel.setReplayVisible(false);
  const save=panel.api.prepare,drawn=plans.length;
  let saved;panel.api.prepare=async body=>{await new Promise(done=>{saved=done;});return save(body);};
  const second=panel.launch(request);
  await panel.setReplayVisible(true);
  assert.deepEqual([panel.displayedPlan,plans.slice(drawn).filter(Boolean)],[null,[]],'the recording does not come back');
  saved();await second;
  assert.ok(panel.displayedPlan&&panel.recorded&&plans.at(-1));
  assert.deepEqual([asked.length,panel.preparing,panel.building],[2,false,false],'and the next flight can be started');
  // One that is refused leaves nothing behind that would stand for a flight.
  await panel.setReplayVisible(false);
  panel.api.prepare=async()=>{throw Error('offline');};
  const refused=panel.launch(request);await panel.setReplayVisible(true);
  await assert.rejects(refused,/비행 계획 저장 실패/);
  assert.deepEqual([panel.displayedPlan,panel.recorded,panel.preparing],[null,null,false]);
  panel.destroy();
});

test('a flight computed after changing tasks waits for a return and a ready scene before showing its controls',async()=>{
  const {panel,body,plans,samples,dock,settle}=harness();
  await panel.render(body);await panel.prepare();
  let finish,ready,builds=0;
  panel.api.fly=()=>new Promise(resolve=>{builds++;finish=()=>resolve({run:RUN,plan:PLAN,states:RECORDED});});
  panel.waitForScene=()=>new Promise(resolve=>{ready=resolve;});
  const pending=panel.build();
  await panel.setReplayVisible(false);finish();await pending;
  assert.equal(dock.querySelector('#flight-console'),null);
  assert.equal(plans.filter(Boolean).length,0);
  assert.equal(samples.filter(Boolean).length,0);
  const returning=panel.setReplayVisible(true);await settle();
  assert.equal(dock.querySelector('#flight-console'),null);
  ready();await returning;
  assert.equal(builds,1);assert.ok(dock.querySelector('#flight-console'));
  panel.destroy();
});

test('a weather change invalidates the earlier single plan, never alters a prepared request',async()=>{
 const {panel,body,preparedAsked}=harness();panel.render(body);await panel.ready;
 let sample={flight_weather:{temperature_c:6}};
 panel.departure=()=>sample;
 await panel.prepare();
 assert.equal(preparedAsked[0].flight_weather.temperature_c,6);
 assert.ok(panel.prepared);
 sample={flight_weather:{temperature_c:-3}};
 panel.invalidatePrepared();
 assert.equal(panel.prepared,null);
 assert.equal(preparedAsked[0].flight_weather.temperature_c,6);
});

test('one flight can pick both endpoints on the map without saving or changing passenger data',async()=>{
 const h=harness({options:{...OPTIONS,reachable:{VP1:['VP2','VP3'],VP2:['VP1']}}});
 const {panel,page}=h,field=id=>page.querySelector('#plan-'+id);
 const views=[];let picker;
 panel.onFlightEndpoints=pair=>views.push(pair);
 panel.onPickFlightRoute=state=>{picker=state;return true;};
 panel.setPurpose('single');await panel.render(h.body);
 assert.deepEqual(views.at(-1),{from:'VP1',to:'VP2'});
 field('passengers').value='2';field('battery_start_pct').value='88';
 field('pick-route').click();
 assert.match(picker.title,/출발지/);
 assert.match(picker.pick('VP3'),/출발할 수 없/);
 assert.match(picker.pick('VP2'),/봉천.*도착지/);
 assert.deepEqual(views.at(-1),{from:'VP2',to:null});
 assert.match(picker.pick('VP3'),/연결된 항로가 없/);
 assert.equal(field('from_vertiport').value,'VP1','the first click remains provisional');
 assert.match(picker.pick('VP2'),/출발지/,'clicking the start a second time starts over');
 picker.pick('VP1');
 assert.equal(picker.pick('VP3'),null);picker.finish();
 assert.deepEqual(panel.values(),{from_vertiport:'VP1',to_vertiport:'VP3',passengers:2,battery_start_pct:88});
 assert.deepEqual(views.at(-1),{from:'VP1',to:'VP3'});
 assert.equal(h.asked.length+h.preparedAsked.length,0);
 await panel.prepare();panel.changeReview();
 field('pick-route').click();picker.pick('VP2');
 const stale=picker;picker.finish();
 assert.ok(panel.prepared);assert.equal(field('to_vertiport').value,'VP3');
 assert.deepEqual(views.at(-1),{from:'VP1',to:'VP3'});
 assert.equal(stale.pick('VP1'),null);
 field('pick-route').click();picker.pick('VP2');picker.pick('VP1');picker.finish();
 assert.equal(panel.prepared,null);assert.equal(field('build').disabled,true);
 assert.deepEqual(views.at(-1),{from:'VP2',to:'VP1'});
 field('reverse').click();assert.deepEqual(views.at(-1),{from:'VP1',to:'VP2'});
 assert.equal(h.preparedAsked.length,1);assert.equal(h.asked.length,0);
 panel.deactivate();assert.equal(views.at(-1),null);
});

test('a detached route picker and an unavailable map leave the form and unrelated traffic alone',async()=>{
 const h=harness(),{panel,page}=h;
 const views=[];let picker;
 panel.onFlightEndpoints=pair=>views.push(pair);
 panel.onPickFlightRoute=()=>false;
 panel.setPurpose('single');await panel.render(h.body);
 const original=panel.values();
 page.querySelector('#plan-pick-route').click();
 assert.match(page.querySelector('#plan-error').textContent,/버티포트/);
 assert.deepEqual(panel.values(),original);
 panel.onPickFlightRoute=state=>{picker=state;return true;};
 page.querySelector('#plan-pick-route').click();
 const stale=picker;picker.pick('VP1');
 panel.setPurpose('multi');await panel.render(h.body);
 assert.equal(picker,null);
 assert.equal(views.at(-1),null);
 assert.equal(stale.pick('VP3'),null);stale.finish();
 panel.setPurpose('single');await panel.render(h.body);
 assert.deepEqual(panel.values(),original);
 panel.setPurpose('multi');await panel.render(h.body);assert.equal(views.at(-1),null);
 assert.equal(page.querySelector('#plan-pick-route'),null);
 assert.deepEqual(h.preparedAsked,[]);assert.deepEqual(h.asked,[]);
});
// 계획 비행 from the flight desk (2026-12-17): one call saves the plan, has it flown and stands it on the map, with no
// form drawn and no review asked for.
test('a launch saves, flies and shows a planned flight in one pass and tells each stage in order', async () => {
  const {panel, preparedAsked, asked, plans, dock} = harness();
  const stages = [];
  const request = {visual_asset_id: 'kp2a', from_vertiport: 'VP1', to_vertiport: 'VP2', passengers: 2};
  const shown = await panel.launch(request, {onStage: stage => stages.push(stage)});
  assert.deepEqual(preparedAsked, [request]);
  assert.deepEqual(asked, [{plan_id: 'plan-test'}]);
  assert.deepEqual(stages, ['plan', 'fly', 'terrain', 'scene']);
  assert.equal(shown.run.run_id, RUN.run_id);
  assert.equal(panel.controlMode, 'autopilot');
  assert.ok(panel.recorded && panel.plan && !panel.building && !panel.preparing);
  assert.equal(panel.following, true, 'the camera rides with the flight from the start');
  assert.ok(plans.at(-1), 'the flight is on the map');
  assert.ok(dock.querySelector('#flight-console'), 'with its playback bar');
  assert.equal(panel.stage, null, 'a later run of the form tells nobody of its stages');
  assert.equal(panel.timer, null, 'playing is the page\'s to start');
});

test('a flight started while another is computed waits for its turn behind the same cover', async () => {
  // The calculation of a start that was called off still holds the one place of the server: the next start was refused.
  const {panel, asked, plans} = harness();
  const request = {visual_asset_id: 'kp2a', from_vertiport: 'VP1', to_vertiport: 'VP2', passengers: 2};
  const fly = panel.api.fly, stages = [], waits = [];
  const busy = () => Object.assign(Error('409'), {status: 409, data: {error: 'run_busy', message: '다른 비행 계산 중, 완료 후 재실행 가능'}});
  let refusals = 2;
  panel.later = (run, ms) => {waits.push(ms); if (ms === 600) queueMicrotask(run);};
  panel.api.fly = async body => {if (refusals-- > 0) throw busy(); return fly(body);};
  const shown = await panel.launch(request, {onStage: stage => stages.push(stage)});
  assert.equal(shown.run.run_id, RUN.run_id);
  assert.deepEqual(stages, ['plan', 'fly', 'wait', 'wait', 'terrain', 'scene']);
  assert.deepEqual(waits, [600, 1500, 600, 1500], 'asked again, and said to be computing only when the answer lasts');
  assert.equal(asked.length, 1);
  // Called off while it waits, it stops asking and puts nothing on the map.
  const drawn = plans.length;
  let tries = 0;
  panel.api.fly = async () => {tries++; throw busy();};
  panel.later = (run, ms) => {if (ms === 600) {panel.clearFlight(); queueMicrotask(run);}};
  await assert.rejects(panel.launch(request), error => error.cancelled === true);
  assert.equal(tries, 1);assert.ok(plans.slice(drawn).every(plan => plan === null));
  // Any other refusal is said at once, and so is a place that never becomes free.
  panel.api.fly = async () => {throw Object.assign(Error('409'), {status: 409, data: {error: 'other', message: '계산 불가'}});};
  await assert.rejects(panel.launch(request), /계산 불가/);
  let clock = 0;panel.now = () => clock;
  panel.later = (run, ms) => {clock += 100000; if (ms === 600) queueMicrotask(run);};
  panel.api.fly = async () => {throw busy();};
  await assert.rejects(panel.launch(request), /다른 비행 계산 중/);
});

test('a refused launch says why, leaves nothing on the map and can be asked again', async () => {
  const {panel, plans} = harness({fail: true});
  const request = {visual_asset_id: 'kp2a', from_vertiport: 'VP1', to_vertiport: 'VP2', passengers: 2};
  await assert.rejects(panel.launch(request), /항로가 이어지지 않습니다/);
  assert.equal(panel.recorded, null);
  assert.ok(!panel.building && !panel.preparing);
  assert.ok(plans.every(plan => plan === null) || !plans.length);
  // A day already on the map refuses the launch by name before anything is saved.
  const busy = harness();
  busy.panel.twinBusy = () => '다수 비행 재생을 종료한 뒤 새 비행을 시작하세요.';
  await assert.rejects(busy.panel.launch(request), /다수 비행 재생을 종료/);
  assert.deepEqual(busy.preparedAsked, []);
});

test('a manual launch saves the plan as a manual one and seats the pilot instead of computing a flight', async () => {
  const {panel, preparedAsked, asked} = harness();
  const seated = [];
  panel.onManual = async flight => {seated.push(flight.plan_id); return {run_id: 'manual-1'};};
  const stages = [];
  const shown = await panel.launch({visual_asset_id: 'kp2a', from_vertiport: 'VP1', to_vertiport: 'VP2', passengers: 1,
    control_mode: 'manual'}, {onStage: stage => stages.push(stage)});
  assert.equal(preparedAsked[0].control_mode, 'manual');
  assert.deepEqual(asked, [], 'no batch flight is computed');
  assert.deepEqual(seated, ['plan-test']);
  assert.deepEqual(stages, ['plan', 'terrain', 'scene']);
  assert.equal(shown.run.run_id, 'manual-1');
  assert.equal(panel.recorded, null);
  // Without a cockpit to seat the pilot in, the launch says so.
  const bare = harness();
  await assert.rejects(bare.panel.launch({visual_asset_id: 'kp2a', from_vertiport: 'VP1', to_vertiport: 'VP2', passengers: 1,
    control_mode: 'manual'}), /수동 실행 연결 없음/);
});

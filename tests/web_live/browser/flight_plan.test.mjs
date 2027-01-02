import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement} from './fake_dom.mjs';
import {pageDocument} from './page_dom.mjs';
import {STAGE_COLORS, alongLeg, bearingDeg, clock, distanceM, legAt, legMarks, metres, mixHeading,
  readRun, roundCorners, sampleFlight, sampleRun, speedKph, totalSeconds} from '../../../platform/web/flight_plan.js';
import {FlightLayer, MODEL_HEADING_OFFSET_DEG, VISIBLE_METRES} from '../../../visualization/web/flight_layer.js';
import {PlanPanel, SPEEDS, inWords} from '../../../solutions/aam/integrated_operations/ui/planning/plan_panel.js';

const web = new URL('../../../platform/web/', import.meta.url);
const app = readFileSync(new URL('app.js', web), 'utf8');
const globe = readFileSync(new URL('../../visualization/web/globe.js', web), 'utf8');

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

test('replay passes both immutable actuator packets to the rotor display at its playback fraction',()=>{
  const samples=[1,2].map(t=>({time_s:t,position:{latitude:0,longitude:0,altitude_m:0},
    actuator_observation:{airframe:'vtol-front-tiltrotor',rotors:{FL:{speed_radps:40*t}}}}));
  const frame=sampleRun(samples,1.25);
  assert.equal(frame.actuator_observation,samples[0].actuator_observation);
  assert.equal(frame.next_actuator_observation,samples[1].actuator_observation);
  assert.equal(frame.actuator_fraction,.25);
  assert.equal(sampleRun(samples,2).actuator_observation,samples[1].actuator_observation);
});

test('a flight scene resolves only on the presented generation, with timeout and abort cleanup',async()=>{
  const callbacks=new Set();
  const layer=Object.assign(Object.create(FlightLayer.prototype),{modelLoadGeneration:1,plan:{},sample:{},asset:()=>({uri:'a.glb'}),
    scene:{postRender:{addEventListener(f){callbacks.add(f);return ()=>callbacks.delete(f);}},requestRender(){}},model:{ready:false}});
  const fire=()=>[...callbacks].forEach(f=>f());
  const stages=[],materials=[];
  const first=layer.waitForFrame({timeout:250,onProgress:(step,state)=>{
    stages.push(step);if(state)materials.push(state);
  }});
  fire();assert.equal(callbacks.size,1);
  layer.model.ready=true;layer.modelTexturesReady=false;fire();
  assert.equal(callbacks.size,1,'a drawable mesh can still be uploading material textures');
  layer.modelTexturesReady=true;layer.modelPartsPending=true;fire();
  assert.equal(callbacks.size,1);
  layer.materialProgress={ready:19,total:35};fire();fire();
  assert.deepEqual(materials,[layer.materialProgress]);
  layer.modelPartsPending=false;fire();await first;assert.equal(callbacks.size,0);
  assert.deepEqual(stages,['mesh','materials','materials','aircraft']);
  const old=layer.waitForFrame({timeout:250});layer.modelLoadGeneration++;fire();await assert.rejects(old,{name:'AbortError'});
  const ctrl=new AbortController();const pending=layer.waitForFrame({signal:ctrl.signal});ctrl.abort();
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(layer.waitForFrame({timeout:1}),/시간/);assert.equal(callbacks.size,0);
});

test('the selected flight model can arrive during the calculation, is placed once, and is not retained on cancellation',async()=>{
  const pending=[],disposed=[];
  const cesium={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:({url})=>new Promise(resolve=>{
    pending.push({url,finish:()=>resolve({ready:true,errorEvent:{addEventListener(){}},destroy:()=>disposed.push(url)})});
  })}};
  const assets=id=>({uri:'/'+id+'.glb',flight_visual:{uri:'/'+id+'-rig.glb'}});
  const layer=new FlightLayer(cesium,{entities:new Entities(),scene:{primitives:new Primitives()}},{assets});
  const stop=layer.prepareModel(PLAN);
  assert.deepEqual(pending.map(x=>x.url),['/projectairsim_airtaxi-rig.glb']);
  assert.equal(layer.model,null);
  layer.show(PLAN);
  layer.sample=sampleFlight(PLAN,0);
  const loaded=layer.loadModel();
  pending[0].finish();
  await loaded;
  stop();
  assert.ok(layer.model?.ready);
  assert.equal(pending.length,1);
  assert.equal(disposed.length,0,'the visible model belongs to the scene');
  const abandon=layer.prepareModel({...PLAN,aircraft:{asset_id:'other'}});
  abandon();
  pending[1].finish();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(disposed,['/other-rig.glb']);
  assert.ok(!layer.preparedModel);
});

test('a replacement plan releases the previous model transfer even after the scene adopted it',async()=>{
  const layer=new FlightLayer(C,{entities:new Entities(),scene:{primitives:new Primitives()}},{assets:()=>({uri:'/cabin.glb'})});
  const waits=[];
  layer.readModel=(_,asset,pose,signal)=>new Promise(resolve=>{
    waits.push(signal);
    signal?.addEventListener('abort',()=>resolve(null),{once:true});
  });
  layer.prepareModel(PLAN);
  layer.show(PLAN);
  layer.sample=sampleFlight(PLAN,0);
  const pending=layer.loadModel();
  assert.equal(waits[0].aborted,false);
  layer.clear();
  assert.equal(waits[0].aborted,true);
  await pending;
  assert.equal(waits.length,1,'cancel does not issue an automatic retry');
});

test('the preloaded model waits for its versioned cockpit URL and can be cancelled while it is unknown',async()=>{
  const urls=[],asset={uri:'/a.glb',flight_visual:{uri:'/rig.glb'}};
  const cesium={...C,Axis:{X:0,Y:1},Model:{fromGltfAsync:async({url})=>{
    urls.push(url);
    return {ready:true,errorEvent:{addEventListener(){}},destroy(){}};
  }}};
  const layer=new FlightLayer(cesium,{entities:new Entities(),scene:{primitives:new Primitives()}},{assets:()=>asset});
  const waiting=Promise.resolve().then(()=>{asset.flight_visual.uri='/rig.glb?v=confirmed';});
  const cancel=layer.prepareModel(PLAN,waiting);
  cancel();
  const finish=layer.prepareModel(PLAN,waiting);
  assert.deepEqual(urls,[]);
  await waiting;
  assert.deepEqual(urls,['/rig.glb?v=confirmed']);
  layer.show(PLAN);
  layer.sample=sampleFlight(PLAN,0);
  await layer.loadModel();
  finish();
  assert.equal(urls.length,1);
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

test('the page and the globe carry the flight plan through to the map', () => {
  assert.match(app, /import \{PlanPanel\} from '\.\.\/\.\.\/solutions\/aam\/integrated_operations\/ui\/planning\/plan_panel\.js(?:\?v=[^']+)?'/);
  assert.match(app,/options:planOptions/);
  assert.match(readFileSync(new URL('shell/mission_start.js',web),'utf8'), /\/api\/simulation\/plans\/options/);
  assert.match(app, /fly:definition=>sendJSON\('POST','\/api\/simulation\/runs',definition,\{\},300000\)/,
    'VDT batch flight can outlast the 12-second editor timeout');
  assert.match(app, /\/api\/simulation\/runs\/\$\{encodeURIComponent\(runId\)\}\/states/,
    'and can read a stored run back');
  assert.match(app, /if\(retimed\)liveGlobe\?\.retimeFlight\(plan\);\s*else\{\s*liveGlobe\?\.showFlightPlan\(plan\);if\(!plan\)liveGlobe\?\.clearHover\(\)/);
  assert.match(app, /onSample:sample=>\{showFlightWind\(sample\);liveGlobe\?\.moveFlight\(sample\)/);
  assert.match(globe, /this\.flightLayer=new FlightLayer\(C,v,\{assets:/, 'the layer is given the asset catalogue');
  assert.match(globe, /deckTopOf\(id\)/, 'and the deck heights a plan is resolved against');
  assert.match(globe, /this\.flightLayer\?\.pick\(/, 'a click on the aircraft is answered');
  assert.match(app, /groundHeights:async\(points,\{signal\}=\{\}\)=>\{[\s\S]{0,160}liveGlobe\?liveGlobe\.groundHeights\(points,\{failed:null,signal\}\)/);
  assert.match(app,/waitForScene:[\s\S]{0,120}globe\.waitForFlightView\(/);
  assert.match(app,/prepareModel\(owner\.prepared\.plan,flightProfiles\)/);
  assert.match(app, /deckTop:id=>liveGlobe\?\.deckTopOf\(id\)/);
  assert.match(app, /onFlightPick:/, 'the page hears the click');
  assert.match(globe, /showFlightPlan\(plan\)/);
  assert.match(globe, /moveFlight\(sample\)/);
  assert.match(globe, /this\.flightLayer\?\.destroy\(\)/);
});

// ---- the panel --------------------------------------------------------
const REQUEST = {visual_asset_id: 'kp2a', from_vertiport: 'VP1', to_vertiport: 'VP2', passengers: 2};
function harness({fail = false, run = RUN} = {}) {
  const document = pageDocument(), dock = document.createElement('div');
  document.body.append(dock);
  const asked = [], preparedAsked = [], plans = [], samples = [], followed = [], notices = [];
  let time = 0;
  // A stand-in for requestAnimationFrame: one callback is pending at a time and
  // the player re-books it each frame, which is what a timer cannot model.
  let pending = null, id = 0;
  const panel = new PlanPanel({
    api: {
      prepare: async body => {preparedAsked.push(body); return {plan_id: 'plan-test', plan: PLAN};},
      // The engine flies it and the Data Layer keeps it; the panel is handed
      // the recorded run, not a plan to simulate itself.
      fly: async body => {
        asked.push(body);
        if (fail) throw Object.assign(new Error('no'), {data: {message: '항로가 이어지지 않습니다.'}});
        return {run, plan: PLAN, states: RECORDED};
      },
    },
    document, controlHost: dock, notify: (s, m) => notices.push([s, m]),
    onPlan: plan => plans.push(plan), onSample: sample => samples.push(sample), onFollow: s => followed.push(s),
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
  const press = selector => dock.querySelector(selector).click();
  return {panel, dock, asked, preparedAsked, plans, samples, followed, notices, settle, advance, press,
    word: () => dock.querySelector('.flight-strip__word').textContent, frames: () => pending};
}
const play = '.flight-strip__play button';

test('a wind fades between recorded frames and scrubs back without a compass jump',()=>{
  const [a,b]=readRun(PLAN,RECORDED);
  const frames=[{...a,time_s:0,wind_ned_mps:[-4,4,.2]},{...b,time_s:1,wind_ned_mps:[4,-4,-.2]}];
  assert.deepEqual(sampleRun(frames,.5).wind_ned_mps,[0,0,0]);
  assert.deepEqual(sampleRun(frames,.25).wind_ned_mps,[-2,2,.1]);
  assert.deepEqual(sampleRun(frames,1).wind_ned_mps,[4,-4,-.2]);
});

test('changing a wind reuses the prepared plan and clock, replaces only future edits and recovers from refusal',async()=>{
  const {panel,advance}=harness();
  await panel.launch(REQUEST);
  panel.seek(50);panel.setSpeed(2);panel.play();
  const requests=[];
  panel.api.fly=async body=>{
    requests.push(body);
    return {run:{run_id:'new-run'},plan:{...PLAN,execution:body},
      states:RECORDED.map(s=>({...s,wind_ned_mps:[-4,4,0]}))};
  };
  const wind={north_mps:-4,east_mps:4,profile:'natural'};
  await panel.changeWind(wind);
  assert.equal(panel.time,50);assert.equal(panel.speed,2);
  assert.equal(panel.run.run_id,'new-run');assert.deepEqual(panel.sample.wind_ned_mps,[-4,4,0]);
  advance(1);assert.ok(panel.time>51);
  panel.pause();panel.seek(60);await panel.changeWind(wind);
  assert.deepEqual(requests[1].wind_changes.map(w=>w.time_s),[50,60]);
  panel.seek(55);await panel.changeWind(wind);
  assert.deepEqual(requests[2].wind_changes.map(w=>w.time_s),[50,55]);
  assert.equal(panel.timer,null);
  const still=panel.recorded;
  panel.api.fly=async()=>{throw Error('offline');};
  await assert.rejects(panel.changeWind(wind));
  assert.equal(panel.recorded,still);assert.equal(panel.time,55);assert.equal(panel.timer,null);
  panel.clearFlight();await assert.rejects(panel.changeWind(wind));panel.destroy();
});

test('a launch puts the recorded flight on the map at its first second, and playing advances it to its end', async () => {
  const {panel, samples, plans, press, advance, word, dock} = harness();
  await panel.launch(REQUEST);
  assert.equal(plans.filter(Boolean).length, 1, 'the map is given the plan once');
  assert.equal(panel.recorded.length, RECORDED.length, 'and the panel plays the stored states');
  assert.equal(samples.at(-1).time_s, 0);
  assert.equal(Math.round(samples.at(-1).position.altitude_m), 20, 'the map gets the height');
  assert.equal(word(), '지상 이동, 남은 시간 02:40', 'the 40 s of charging after the flight are not counted');
  press(play); advance(80);
  assert.equal(Math.round(panel.time), 80);
  assert.equal(Math.round(samples.at(-1).speed_mps * 3.6), 162);
  press(play); panel.seek(panel.time); assert.match(word(), /^순항, 남은 시간 01:(19|20)$/);
  const held = panel.time;
  advance(30); assert.equal(panel.time, held, 'a paused flight does not move');
  press(play); advance(200);
  assert.equal(panel.time, 200, 'it ends where the plan ends'); assert.equal(panel.timer, null, 'and stops there rather than looping');
  assert.equal(samples.at(-1).charging, true, 'the flight ends plugged in at the stand');
  assert.match(dock.querySelector('.flight-strip__steps').textContent, /다시 보기/);
  panel.destroy();
});

test('a record whose last state lies a moment behind the planned end is over, and plays again from its start', async () => {
  const {panel, advance, dock} = harness();
  await panel.launch(REQUEST);
  panel.recorded = [...panel.recorded.slice(0, -1), {...panel.recorded.at(-1), time_s: 200.04}];
  panel.seek(199); panel.play(); advance(5);
  assert.equal(panel.timer, null);
  dock.querySelector('.adt-btn--primary').click(); advance(1);
  assert.ok(panel.time > 0 && panel.time < 20, 'from the start again');
  panel.destroy();
});

test('the speed is one of the list, and moving the time resets the camera spring while playing does not', async () => {
  const {panel} = harness();
  await panel.launch(REQUEST);
  assert.deepEqual([...SPEEDS], [1, 2, 4, 8]);
  panel.setSpeed(4); assert.equal(panel.speed, 4); panel.setSpeed(7); assert.equal(panel.speed, 1);
  const options = []; panel.onFollow = (_sample, option) => options.push(option);
  panel.seek(40); assert.equal(options.at(-1).reset, true);
  panel.emit(); assert.equal(options.at(-1).reset, false);
  panel.destroy();
});

test('late run success or failure cannot resurrect a cancelled flight or unlock a newer request', async () => {
  for (const failure of [false, true]) {
    const h = harness(); let finish, reject;
    h.panel.api.fly = () => new Promise((ok, no) => {finish = ok; reject = no;});
    const first = assert.rejects(h.panel.launch(REQUEST), error => error.cancelled === true);
    await h.settle(); h.panel.clearFlight();
    let finishNew; h.panel.api.fly = () => new Promise(ok => {finishNew = ok;});
    const next = h.panel.launch(REQUEST); await h.settle();
    if (failure) reject(new Error('old failure')); else finish({plan: PLAN, run: RUN, states: RECORDED});
    await first; assert.equal(h.panel.building, true); assert.equal(h.panel.plan, null); assert.equal(h.dock.children.length, 0);
    finishNew({plan: PLAN, run: RUN, states: RECORDED}); await next;
    assert.ok(h.panel.plan); assert.equal(h.panel.following, true);
    h.panel.destroy();
  }
});

test('cancellation during terrain resolution does not publish a late plan', async () => {
  const h = harness(); let finish;
  h.panel.groundHeights = () => new Promise(ok => {finish = ok;});
  const pending = assert.rejects(h.panel.launch(REQUEST), error => error.cancelled === true); await h.settle();
  assert.equal(typeof finish, 'function'); h.panel.clearFlight(); finish(null); await pending;
  assert.equal(h.panel.plan, null); assert.equal(h.dock.children.length, 0);
  assert.ok(h.plans.every(p => p === null)); assert.ok(h.followed.every(s => s === null));
});

test('the first scene gates play', async () => {
  const h = harness(), frame = Promise.withResolvers();
  h.panel.waitForScene = () => frame.promise;
  const built = h.panel.launch(REQUEST); await h.settle();
  h.panel.play(); assert.equal(h.frames(), null);
  frame.resolve(); await built;
  h.panel.play(); assert.ok(h.frames());
  h.panel.destroy();
});

test('a model that fails once is stood on the map again without a second calculation', async () => {
  const h = harness(); let tries = 0;
  h.panel.api.run = async () => ({run: RUN, plan: PLAN}); h.panel.api.states = async id => ({run_id: id, states: RECORDED});
  h.panel.waitForScene = async () => {if (!tries++) throw Error('모델 오류');};
  await h.panel.launch(REQUEST);
  assert.equal(tries, 2); assert.equal(h.asked.length, 1); assert.ok(h.panel.recorded);
  h.panel.destroy();
});

test('a lost answer is looked up by the exact plan, with reading only', async () => {
  const h = harness(); let posts = 0, gets = 0, waits = 0;
  const run = {...RUN, summary: {...RUN.summary, execution: {plan_id: 'plan-test'}}};
  h.panel.api.fly = async () => {posts++; throw new TypeError('lost response');};
  h.panel.api.runs = async () => ({runs: gets++ ? [{...RUN, run_id: 'another'}, run] : []});
  h.panel.api.run = async id => {assert.equal(id, RUN.run_id); return {run, plan: PLAN};};
  h.panel.api.states = async id => {assert.equal(id, RUN.run_id); return {run_id: id, states: RECORDED};};
  h.panel.waitForRun = async signal => {assert.equal(signal.aborted, false); waits++;};
  await h.panel.launch(REQUEST);
  assert.deepEqual([waits, gets, posts], [1, 2, 1]); assert.equal(h.panel.run.run_id, RUN.run_id);
  h.panel.destroy();
});

test('a height or a map that is missing is said in words and unlocks nothing', async () => {
  const h = harness();
  h.panel.requireTerrain = true; h.panel.groundHeights = async () => null;
  await assert.rejects(h.panel.launch(REQUEST), /높이/); assert.equal(h.panel.plan, null);
  h.panel.groundHeights = async () => {throw Error('초기 지도 준비 시간 초과');};
  await assert.rejects(h.panel.launch(REQUEST), /지도 준비 시간 초과/); assert.equal(h.panel.plan, null);
  h.panel.groundHeights = async points => points.map(() => 12);
  await h.panel.launch(REQUEST); assert.ok(h.panel.recorded.length);
  h.panel.destroy();
});

test('no number of the line and no English of a browser reaches the page', () => {
  assert.equal(inWords(Error('HTTP 401')), '로그인 필요'); assert.equal(inWords(Object.assign(Error('x'), {status: 404})), '저장된 기록 없음');
  assert.equal(inWords(Error('HTTP 502')), '서버 응답 오류, 잠시 후 다시 시도'); assert.equal(inWords(TypeError('Failed to fetch')), '서버 연결 실패, 연결 확인 후 다시 시도');
  assert.equal(inWords(Error('항로 없음')), '항로 없음'); assert.equal(inWords(Error('oops'), '기록 열기 실패'), '기록 열기 실패');
});

test('a stored record is stood on the map and followed; one that cannot be read says why', async () => {
  const h = harness();
  h.panel.api.run = async () => ({plan: PLAN, run: RUN}); h.panel.api.states = async () => ({run_id: RUN.run_id, states: RECORDED});
  await h.panel.replay(RUN.run_id);
  assert.equal(h.followed.at(-1)?.time_s, 0); assert.equal(h.frames(), null); assert.equal(h.asked.length, 0);
  h.panel.api.run = async () => {throw Object.assign(Error('HTTP 404'), {status: 404});};
  await assert.rejects(h.panel.replay('old'), /저장된 기록 없음/);
  h.panel.destroy();
});

test('leaving playback for the schedule parks the exact frame and never resumes the clock by itself', async () => {
  const {panel, plans, followed, asked, dock, advance, frames} = harness();
  await panel.launch(REQUEST); panel.setSpeed(4); panel.play(); advance(.6);
  const at = panel.time, run = panel.run;
  assert.ok(at > 0); assert.equal(panel.displayedPlan, panel.plan);
  await panel.setReplayVisible(false);
  assert.equal(panel.displayedPlan, null); assert.equal(plans.at(-1), null); assert.equal(followed.at(-1), null);
  assert.equal(dock.children.length, 0);
  panel.play(); advance(2); assert.equal(frames(), null); assert.equal(panel.time, at);
  panel.twinBusy = () => 'active day'; await panel.setReplayVisible(true); assert.equal(plans.at(-1), null);
  panel.twinBusy = () => null; await panel.setReplayVisible(true);
  assert.equal(panel.run, run); assert.equal(panel.time, at); assert.equal(panel.speed, 4); assert.equal(asked.length, 1);
  assert.equal(followed.at(-1).time_s, at); assert.equal(plans.at(-1), panel.plan); assert.equal(frames(), null);
  panel.play(); advance(.2); assert.ok(panel.time > at);
  panel.destroy();
});

test('a flight computed while another page is open waits for the return and a ready scene', async () => {
  const {panel, plans, dock, settle} = harness(); let finish, ready, builds = 0;
  panel.api.fly = () => new Promise(resolve => {builds++; finish = () => resolve({run: RUN, plan: PLAN, states: RECORDED});});
  panel.waitForScene = () => new Promise(resolve => {ready = resolve;});
  const pending = panel.launch(REQUEST).catch(() => {}); await settle();
  await panel.setReplayVisible(false); finish(); await pending;
  assert.equal(dock.children.length, 0); assert.equal(plans.filter(Boolean).length, 0);
  const returning = panel.setReplayVisible(true); await settle(); assert.equal(dock.children.length, 0);
  ready(); await returning; assert.equal(builds, 1); assert.ok(dock.querySelector('#flight-console'));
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
    control_mode: 'manual'}), /직접 조종 연결 없음/);
});

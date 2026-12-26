import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TRACE_CHARTS, TRACE_CONTEXT, TRACE_LAYOUTS, VdtTelemetry, telemetryExport, vdtSolver} from '../../../solutions/aam/flight_simulation/ui/vdt_telemetry.js';
import {boundedTimeRange, tracePixels, zoomTimeRange} from '../../../solutions/aam/flight_simulation/ui/vdt_time_plot.js';

const {state: fixture} = JSON.parse(readFileSync(new URL('vdt_instruments_fixture.json', import.meta.url), 'utf8'));
const at = (time, changes) => Object.assign(structuredClone(fixture), {time_s: time}, changes);

test('every grouped graph refers to captured signals on a common unit axis', () => {
  const history = new VdtTelemetry();
  history.capture(fixture);
  assert.ok(history.signals.size >= 175);
  for (const chart of TRACE_CHARTS) {
    const entries = chart.lines.flatMap(({id, reference}) => reference ? [id, reference] : [id]);
    const specs = entries.map(id => history.signals.get(id));
    assert.equal(new Set(specs.map(signal => signal.unit)).size, 1, chart.id);
  }
  for (const {charts} of TRACE_LAYOUTS) assert.ok(charts.every(id => TRACE_CHARTS.some(chart => chart.id === id)));
});

test('captured history retains original simulator times, replaces repeats and drops only old rows', () => {
  const history = new VdtTelemetry(3);
  for (let i = 0; i < 520; i++) history.capture(at(i, {altitude_m: i}));
  assert.equal(history.length, 3);
  assert.equal(history.firstTime, 517);
  assert.equal(history.lastTime, 519);
  assert.ok(!history.blocks.has(0));
  assert.equal(history.capture(at(518, {altitude_m: 0})), false);
  history.capture(at(519, {altitude_m: 0, paused: true}));
  assert.equal(history.length, 3);
  assert.equal(history.valueAt(history.end - 1, 'altitude_m'), 0);
  assert.equal(history.valueAt(history.nearest(517.7), 'altitude_m'), 518);
});

test('tilt data aligns real angles, transition targets and earth-vertical rotor forces', () => {
  const history = new VdtTelemetry();
  const state = at(10, {roll_deg: 0, pitch_deg: 0, flight_regime: 'cruise'});
  state.vdt.tilt_from_vertical_deg = [0, 90];
  state.vdt.drives.forEach((drive, index) => { drive.thrust_n = [300, 30, 90, 70][index]; });
  state.vdt.aero.force_body_n = [3, -4, -82];
  state.vdt.control.transition = {forward: 'pitch', reverse: 'path', direction: 'reverse', active: 'path',
    stage: 'handover', height_goal_m: 24.3};
  history.capture(state);
  history.capture(at(12, {flight_regime: 'hover'}));
  assert.deepEqual(history.transitions(9, 13), [{start: 10, end: 12, regime: 'transition_to_hover'}]);
  assert.equal(history.contextAt(0)[TRACE_CONTEXT['vdt.control.transition.active']], 'path');
  assert.equal(history.valueAt(0, 'vdt.tilt_from_vertical_deg.0'), 0);
  assert.equal(history.valueAt(0, 'vdt.control.transition.height_goal_m'), 24.3);
  assert.equal(history.valueAt(0, 'derived.aero_vertical_n'), 82);
  assert.ok(Math.abs(history.valueAt(0, 'derived.rotor_vertical_n') - 190) < 1e-8);
  assert.equal(history.valueAt(1, 'vdt.control.transition.height_goal_m'), NaN);
});

test('each hinge has an individual setpoint, measured speed and local shaft inflow',()=>{
  const history = new VdtTelemetry(), state = at(1);
  state.vdt.tilt_target_from_vertical_deg = [41,38];
  state.vdt.tilt_rate_deg_s = [8,-6];
  state.vdt.drives[2].axial_inflow_mps = 12.3;
  history.capture(state);
  const lines = TRACE_CHARTS.find(chart=>chart.id==='tilt').lines;
  for (const i of [0,1]) {
    assert.equal(lines[i].reference, 'vdt.tilt_target_from_vertical_deg.'+i);
    assert.equal(history.valueAt(0,lines[i].reference),[41,38][i]);
    assert.equal(history.valueAt(0,'vdt.tilt_rate_deg_s.'+i),[8,-6][i]);
  }
  assert.equal(history.valueAt(0,'vdt.drives.2.axial_inflow_mps'),12.3);
  assert.ok(TRACE_LAYOUTS.find(layout=>layout.id==='tilt').charts.includes('tilt_rate'));
});

test('zoom and pan respect the captured extent and preserve the anchor until reaching an edge', () => {
  const extent = [3, 100];
  assert.deepEqual(zoomTimeRange([10, 50], extent, 0.5, 20), [15, 35]);
  assert.deepEqual(zoomTimeRange([10, 12], extent, 0.01, 11), [10.5, 11.5]);
  assert.deepEqual(boundedTimeRange([-15, 25], extent), [3, 43]);
  assert.deepEqual(boundedTimeRange([80, 120], extent), [60, 100]);
  assert.deepEqual(zoomTimeRange([3, 100], extent, 2, 51.5), extent);
});

test('plot downsampling keeps transient extrema and breaks on missing values and wraps', () => {
  const history = new VdtTelemetry();
  for (const [time, angle] of [[0, 350], [1, 359], [2, 0], [3, 31], [4, null], [5, 18]]) {
    history.capture(at(time, {heading_deg: angle}));
  }
  const {points, low, high} = tracePixels(history, history.signals.get('heading_deg'), [0, 6], 1);
  assert.deepEqual(points, [[0, 350], [1, 359], null, [2, 0], [3, 31], null, [5, 18]]);
  assert.equal(low, 0);
  assert.equal(high, 359);
  assert.deepEqual(tracePixels(history, history.signals.get('heading_deg'), [1, 3], 20).points, [[1, 359], null, [2, 0], [3, 31]]);
});

test('one plot column can straddle storage blocks and starts at the first retained sample', () => {
  const history = new VdtTelemetry(650);
  for (let time = 0; time < 1100; ++time) {
    const altitude_m = time === 506 ? 20 : time === 518 ? -2 : time === 1024 ? null : 5;
    history.capture({...fixture, time_s: time, altitude_m});
  }
  const signal = history.signals.get('altitude_m');
  assert.deepEqual(tracePixels(history, signal, [0, 1100], 1), {
    points: [[450,5],[506,20],[518,-2],[1023,5],null,[1025,5],[1099,5]],
    low:-2, high:20,
  });
  const watched = history.watch('new');
  assert.deepEqual(tracePixels(history, history.signals.get(watched), [0,1100], 500).points, []);
});

test('range CSV and full JSON keep unrounded rows, raw channels and transition metadata', () => {
  const history = new VdtTelemetry();
  history.reset({model: 'kp2a_v04', run_id: 'validation'});
  history.capture(at(4));
  const path = 'aero/forces/test,x';
  const id = history.watch(path);
  const state = at(5, {altitude_m: 22.12345678});
  state.vdt.raw[path] = 12.3;
  history.capture(state);
  history.capture(at(6));
  const csv = telemetryExport(history, {range: [4.99, 5.0], ids: ['altitude_m', id, 'altitude_m']}).join('');
  const rows = csv.trim().split('\r\n');
  assert.equal(rows.length, 2);
  assert.match(rows[0], /mode,.*vdt.control.transition.stage,altitude_m,"raw:aero\/forces\/test,x"$/);
  assert.match(rows[1], /^5,.*22\.12345678,12\.3$/);
  const json = JSON.parse(telemetryExport(history, {format: 'json'}).join(''));
  assert.equal(json.run_id, 'validation');
  assert.equal(json.source, 'published_vdt_snapshots');
  assert.equal(json.retained_from_s, 4);
  assert.equal(json.samples.length, 3);
  const entry = json.columns.findIndex(column => column.id === id);
  assert.deepEqual(json.samples.map(sample => sample[entry]), [null, 12.3, null]);
  assert.deepEqual(json.columns.find(column => column.id === 'vdt.aero.lift_n'), {id: 'vdt.aero.lift_n', unit: 'N'});
});

test('conversion compares both nacelles and uses the collective only for older records', async () => {
  const {FlightAnalysis, SHEETS} = await import('../../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/flight_analysis.js');
  const ys = id => SHEETS.find(item => item.id === id).plots.flatMap(plot => plot.ys ?? []);
  const analysis = Object.create(FlightAnalysis.prototype);
  analysis.columns = new Map([['tilt_left_deg', {reference:'tilt_left_cmd_deg'}]]);
  assert.equal(analysis.referenceChannel('tilt_left_deg', new Set(['tilt_left_cmd_deg', 'tilt_ref_deg'])), 'tilt_left_cmd_deg');
  assert.equal(analysis.referenceChannel('tilt_left_deg', new Set(['tilt_ref_deg'])), 'tilt_ref_deg');
  assert.equal(analysis.referenceChannel('tilt_left_deg', new Set()), null);
  for (const side of ['left', 'right']) {
    assert.ok(ys('conversion').includes('tilt_' + side + '_deg'));
    assert.ok(ys('conversion').includes('tilt_' + side + '_rate_dps'));
  }
  for (let i = 1; i <= 4; i++) assert.ok(ys('rotors').includes('axial_inflow_' + i + '_mps'));
});

test('a missing selected record must never silently substitute another case',async()=>{
  const {FlightAnalysis}=await import('../../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/flight_analysis.js');
  const analysis=Object.assign(Object.create(FlightAnalysis.prototype),{link:{},paint(){}});
  analysis.render({}, {records:[{id:1},null],cases:[1,6],selected:6,testId:'job'});
  assert.equal(analysis.primary,null);
});


test('the dynamics are named by the engine that flies them, not by the language around it', () => {
  assert.equal(vdtSolver('python', {model: 'KP2A', step_s: .002}), 'JSBSim / KP2A / 2 ms');
  assert.equal(vdtSolver('vdt_dynamic'), 'VDT Dynamic');
});

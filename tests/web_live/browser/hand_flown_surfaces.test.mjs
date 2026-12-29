import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {HandFlownSurfaces, reportedSurfaces, stickOf, surfaceDemand} from '../../../visualization/web/hand_flown_surfaces.js';

// The least of Cesium a panel needs: a turn is kept as its axis and angle.
const C = {Cartesian3: class {static fromArray(a) {return [...a];} static normalize(a) {return a;}},
  Quaternion: class {static fromAxisAngle(axis, angle, q) {q.angle = angle; return q;}},
  Matrix3: class {static fromQuaternion(q, m) {m.angle = q.angle; return m;} static multiply(a, b, out) {out.angle = a.angle; return out;}},
  Matrix4: class {static clone(m) {return m;} static getTranslation() {return [0, 0, 0];} static getMatrix3() {return {};}
    static fromRotationTranslation(r) {return {angle: r.angle};}}};
const aircraft = name => {
  const url = new URL(`../../../models/visual_assets/aircraft/civilian/${name}/asset.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')).flight_visual.rotors.control_surfaces;
};
const modelOf = spec => {
  const nodes = Object.fromEntries(spec.nodes.map(n => [n.name, {matrix: {angle: 0}}]));
  return {nodes, getNode: name => nodes[name]};
};
const degrees = (model, name) => (model.nodes[name].matrix.angle ?? 0) * 180 / Math.PI;
const hover = {grounded: false, roll_deg: 0, pitch_deg: 0, heading_deg: 0, north_mps: 0, east_mps: 0};
const fly = (surfaces, model, state, input, seconds = 1) => {for (let t = 0; t < seconds; t += .04) surfaces.update(model, state, input, .04);};

test('the stick moves the ailerons against each other and lets them back', () => {
  for (const name of ['joby_s4', 'amvlab_evtol']) {
    const spec = aircraft(name), model = modelOf(spec), surfaces = new HandFlownSurfaces(C, spec);
    fly(surfaces, model, hover, {right: 1, forward: 0, climb: 0, yaw: 0});
    const rolling = spec.nodes.filter(n => n.mix.roll);
    assert.ok(rolling.length >= 2);
    for (const n of rolling) assert.ok(Math.abs(degrees(model, n.name) - 20 * n.mix.roll) < .1, n.name);
    fly(surfaces, model, hover, {right: 0, forward: 0, climb: 0, yaw: 0});
    for (const n of spec.nodes) assert.ok(Math.abs(degrees(model, n.name)) < .1, n.name);
  }
});

test('forward lowers the nose on the rotors, climb raises it on the wing', () => {
  assert.equal(stickOf({forward: 1, climb: 0, right: 0, yaw: 0}, false).pitch, -1);
  assert.equal(stickOf({forward: 1, climb: 1, right: 0, yaw: 0}, true).pitch, 1);
  assert.equal(stickOf(undefined, true), null);
});

test('a turn on the wing works the surfaces without the stick, a parked aircraft does not', () => {
  const spec = aircraft('joby_s4'), model = modelOf(spec), surfaces = new HandFlownSurfaces(C, spec);
  const cruise = {...hover, tilt_deg: 90, north_mps: 60, roll_deg: 20};
  fly(surfaces, model, cruise, null);
  assert.ok(spec.nodes.some(n => Math.abs(degrees(model, n.name)) > .5));
  fly(surfaces, model, {...cruise, grounded: true}, {right: 1, forward: 0, climb: 0, yaw: 0});
  for (const n of spec.nodes) assert.ok(Math.abs(degrees(model, n.name)) < .1, n.name);
});

test('on the wing the surfaces are those the flight reports, on the rotors those of the stick', () => {
  const spec = aircraft('amvlab_evtol'), model = modelOf(spec), surfaces = new HandFlownSurfaces(C, spec);
  const roll = spec.nodes.find(n => n.mix.roll), stick = {right: 1, forward: 0, climb: 0, yaw: 0};
  const report = {control_surface_deg: [-4, 4, 0, 0]};
  fly(surfaces, model, {...hover, ...report}, stick);
  assert.ok(Math.abs(degrees(model, roll.name) - 20 * roll.mix.roll) < .1);
  // Half way through the transition it is between the two, afterwards the report alone.
  const wing = {...hover, ...report, tilt_deg: 90, north_mps: 50};
  fly(surfaces, model, wing, stick, .3);
  const between = degrees(model, roll.name) / roll.mix.roll;
  assert.ok(between > 5 && between < 19, String(between));
  fly(surfaces, model, wing, stick);
  assert.ok(Math.abs(degrees(model, roll.name) - 4 * roll.mix.roll) < .01);
  fly(surfaces, model, hover, stick);
  assert.ok(Math.abs(degrees(model, roll.name) - 20 * roll.mix.roll) < .1);
});

test('the three actuators of the KP-2A turn its panels as its own hinges do', () => {
  const spec = aircraft('kp2a'), model = modelOf(spec), surfaces = new HandFlownSurfaces(C, spec);
  surfaces.update(model, {...hover, cruise_requested: true, surface_deg: [3, 5, -2]}, null, .04);
  // vdt_flight.py SURFACE_BINDINGS: which channel turns which panel, and which way.
  for (const [name, angle] of [['0', -3], ['3', 3], ['2', 5], ['1', -2]])
    assert.ok(Math.abs(degrees(model, 'KP2_control_surface_' + name) - angle) < 1e-9, name);
  assert.equal(reportedSurfaces({surface_deg: []}), null);
});

test('no surface moves faster than ninety degrees a second, and a pause holds it', () => {
  const next = surfaceDemand([0, 0, 0, 0], {roll: 1}, .05);
  assert.ok(Math.abs(next[1]) <= 4.5 + 1e-9);
  const spec = aircraft('amvlab_evtol'), model = modelOf(spec), surfaces = new HandFlownSurfaces(C, spec);
  fly(surfaces, model, hover, {right: 1, forward: 0, climb: 0, yaw: 0}, .1);
  const at = spec.nodes.map(n => degrees(model, n.name));
  surfaces.update(model, hover, {right: -1, forward: 0, climb: 0, yaw: 0}, 0);
  assert.deepEqual(spec.nodes.map(n => degrees(model, n.name)), at);
});

// The VoloCity's eighteen rotors on the rigs that turn propellers outside the Library: the operations
// map and flight layer (rotor_spin.js) and the drone runtime (drone_propellers.js). Every node the library
// declares is found, turns about its own upright shaft where it stands, and turns the way its record and
// the shared spec say. Each rotor also dissolves into its own parked sweep (2026-12-16): on the map's
// wide exposure channel set, and in DroneSim from its own reported speed, a stopped one staying whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {RotorSpin, rotorExposure, rotorExposureFunction, rotorExposureShader, WIDE_EXPOSURE_UNIFORM, WIDE_ROTOR_CHANNELS,
  wideRotorExposureShader} from '../../../visualization/web/rotor_spin.js';
import {DronePropellers} from '../../../solutions/aam/flight_simulation/ui/drone_propellers.js';
import {RotorObservationPose} from '../../../visualization/web/rotor_observation_pose.js';

const folder = new URL('../../../models/visual_assets/aircraft/civilian/volocity/', import.meta.url);
const asset = JSON.parse(readFileSync(new URL('asset.json', folder), 'utf8'));
const flight = asset.flight_visual;
// Design directions viewed from above, independent of the flight rig and local run files.
const clockwise = new Set([2, 4, 6, 8, 10, 12, 13, 15, 17]);
const declared = Object.fromEntries(Array.from({length:18}, (_, i) =>
  ['AeroDT_Rotor_' + String(i + 1).padStart(2, '0'), clockwise.has(i + 1) ? 'cw' : 'ccw']));

function glbNodes(name) {
  const raw = readFileSync(new URL(name, folder));
  return JSON.parse(raw.subarray(20, 20 + raw.readUInt32LE(12)).toString('utf8')).nodes;
}

// Just enough Cesium for the matrix arithmetic, column-major as Cesium keeps it.
const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul3 = (a, b) => {
  const out = new Array(9).fill(0);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) out[c * 3 + r] += a[k * 3 + r] * b[c * 3 + k];
  return out;
};
const C = {
  Cartesian2: class {constructor(x = 0, y = 0) {Object.assign(this, {x, y});}},
  Cartesian3: class {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}},
  Cartesian4: class {constructor(x = 0, y = 0, z = 0, w = 0) {Object.assign(this, {x, y, z, w});}},
  UniformType: {VEC2: 'vec2', VEC4: 'vec4', FLOAT: 'float', MAT4: 'mat4'},
  CustomShader: class {constructor({uniforms, fragmentShaderText}) {Object.assign(this, {uniforms, fragmentShaderText});} setUniform() {} destroy() {}},
  CallbackProperty: class {constructor(callback) {this.getValue = callback;}},
  Quaternion: class {
    constructor() {Object.assign(this, {x: 0, y: 0, z: 0, w: 1});}
    static fromAxisAngle(axis, angle, result) {
      const s = Math.sin(angle / 2);
      return Object.assign(result, {x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(angle / 2)});
    }
  },
  Matrix3: class {
    constructor() {return Object.assign([], [1, 0, 0, 0, 1, 0, 0, 0, 1]);}
    static clone(m, out) {return Object.assign(out ?? [], m);}
    static multiply(a, b, out) {return Object.assign(out ?? [], mul3(a, b));}
    static fromRotationX(t, out) {const c = Math.cos(t), s = Math.sin(t); return Object.assign(out ?? [], [1, 0, 0, 0, c, s, 0, -s, c]);}
    static fromRotationY(t, out) {const c = Math.cos(t), s = Math.sin(t); return Object.assign(out ?? [], [c, 0, -s, 0, 1, 0, s, 0, c]);}
    static fromRotationZ(t, out) {const c = Math.cos(t), s = Math.sin(t); return Object.assign(out ?? [], [c, s, 0, -s, c, 0, 0, 0, 1]);}
  },
  Matrix4: class {
    constructor() {return Object.assign([], identity());}
    static clone(m, out) {return Object.assign(out ?? [], m);}
    static getTranslation(m, out) {return Object.assign(out ?? {}, {x: m[12], y: m[13], z: m[14]});}
    static getMatrix3(m, out) {
      const r = out ?? [];
      for (let c = 0; c < 3; c++) for (let w = 0; w < 3; w++) r[c * 3 + w] = m[c * 4 + w];
      return r;
    }
    static fromRotationTranslation(rotation, t, out) {
      const r = Object.assign(out ?? [], identity());
      for (let c = 0; c < 3; c++) for (let w = 0; w < 3; w++) r[c * 4 + w] = rotation[c * 3 + w];
      r[12] = t.x; r[13] = t.y; r[14] = t.z;
      return r;
    }
  },
};

// The flown model's own nodes, each only a name and its authored matrix, which is all the rig uses.
function model(file) {
  const made = new Map(glbNodes(file).filter(node => node.name).map(node => {
    const matrix = identity();
    [matrix[12], matrix[13], matrix[14]] = node.translation ?? [0, 0, 0];
    return [node.name, {name: node.name, matrix: matrix.slice(), originalMatrix: matrix.slice(), show: true}];
  }));
  return {getNode: name => made.get(name)};
}

// The exposure a channel holds, wherever the shader keeps it: the first four in the vector, the rest in the matrix.
const held = (weights, channel) => channel < 4 ? weights[0]['xyzw'[channel]] : weights[1][channel - 4];

// DroneSim's optics for this exterior, from its catalog entry (drone_scene.js sweepOptics).
const optics = {bladeCount: flight.rotors.exposure.blades, shader: wideRotorExposureShader,
  exposure: (speed, blades) => rotorExposure(speed, blades, flight.rotors.exposure.shutter_s),
  wide: {uniform: WIDE_EXPOSURE_UNIFORM, channels: WIDE_ROTOR_CHANNELS}};
const rpmToRadps = rpm => rpm * 2 * Math.PI / 60;

test('the operations rig finds all eighteen rotors of the flown and the far model, and tilts none', () => {
  for (const file of [flight.path, flight.distant_path]) {
    const spin = new RotorSpin(C, flight.rotors);
    assert.equal(spin.attach(model(file)), 18, file);
    assert.deepEqual(spin.missing, []);
    assert.deepEqual(spin.counts, {spinning: 18, tilting: 0, total: 18});
  }
});

test('each rotor turns about its own upright shaft where it stands, the way the spec says', () => {
  const rig = model(flight.path);
  const spin = new RotorSpin(C, flight.rotors);
  spin.attach(rig);
  const hubs = flight.rotors.nodes.map(({name}) => rig.getNode(name).matrix.slice(12, 15));
  spin.advance(1 / 60, 300, 0, true);
  const turned = [];
  flight.rotors.nodes.forEach(({name, turn}, k) => {
    const m = rig.getNode(name).matrix;
    assert.deepEqual(m.slice(12, 15), hubs[k], `${name} stays on its hub`);
    assert.deepEqual([m[4], m[5], m[6]].map(v => Math.round(v * 1e12) / 1e12), [0, 1, 0], `${name} turns about its own Y`);
    assert.ok(Math.abs(m[2]) > 1e-3, `${name} turned`);
    // fromRotationY(t) keeps -sin t in [2]: a right hand about +Y (counter-clockwise from above) makes it negative
    assert.equal(Math.sign(-m[2]), turn, name);
    assert.equal(declared[name], turn > 0 ? 'ccw' : 'cw', name);
    turned.push(Math.abs(m[2]));
  });
  assert.ok(Math.max(...turned) - Math.min(...turned) < 1e-12, 'all at the same speed');
});

test('the drone runtime advances all eighteen shafts, each its own way', () => {
  const propellers = flight.rotors.nodes.map(({name, turn}) => ({node: name, axis: [0, 1, 0], turn}));
  const rig = new DronePropellers(C, propellers);
  for (let frame = 0; frame < 30; frame++) rig.advance(new Array(18).fill(2000), 1 / 30, false);
  rig.parts.forEach((part, k) => {
    assert.ok(Math.abs(part.phase) > .1, part.node);
    assert.equal(Math.sign(part.phase), flight.rotors.nodes[k].turn, part.node);
  });
  assert.equal(Object.keys(rig.transforms).length, 18);
});

test('the operations rig dissolves all eighteen on the wide channel set; a four-rotor record keeps its shader', () => {
  const rig = model(flight.path);
  const spin = new RotorSpin(C, flight.rotors);
  spin.attach(rig);
  assert.deepEqual(spin.blurNodes.map(blur => blur.channel), [...Array(18).keys()]);
  for (const {node, blade} of spin.blurNodes) {
    assert.deepEqual(node.matrix, identity(), 'the parked sweep is restored to full size');
    assert.equal(node.show, false, 'and hidden while the rotor is stopped');
    assert.equal(blade.show, true);
  }
  const hover = rpmToRadps(870);
  spin.advance(1 / 60, hover, 0, true);
  assert.ok(spin.exposure, 'the first turn builds the exterior shader');
  const shader = rig.customShader;
  assert.equal(shader.fragmentShaderText, wideRotorExposureShader);
  assert.equal(shader.uniforms[WIDE_EXPOSURE_UNIFORM].type, 'mat4');
  const weights = [shader.uniforms.u_rotorExposure.value, shader.uniforms[WIDE_EXPOSURE_UNIFORM].value];
  const expected = rotorExposure(hover, 2, flight.rotors.exposure.shutter_s);
  assert.ok(expected > .4 && expected < .6, String(expected));
  for (let k = 0; k < 18; k++) assert.equal(held(weights, k), expected, `channel ${k}`);
  assert.deepEqual([held(weights, 18), held(weights, 19)], [0, 0]);
  for (const {node} of spin.blurNodes) assert.equal(node.show, true);
  // two resolved blades may turn up to 35 rad/s (five: 14)
  assert.ok(Math.abs(spin.angle - 35 * Math.tanh(hover / 35) / 60) < 1e-12);
  // a record of four sweeps compiles the very shader it always did, without the wide uniform
  const four = {...flight.rotors, nodes: flight.rotors.nodes.slice(0, 4)};
  delete four.exposure;
  const small = model(flight.path), kept = new RotorSpin(C, four);
  kept.attach(small);
  kept.advance(1 / 60, hover, 0, true);
  assert.equal(small.customShader.fragmentShaderText, rotorExposureShader);
  assert.equal(small.customShader.uniforms[WIDE_EXPOSURE_UNIFORM], undefined);
  assert.ok(rotorExposureFunction.includes('if (rotor < 0 || rotor > 3) return;\n    float exposure = u_rotorExposure[rotor];'));
  assert.equal(small.customShader.uniforms.u_rotorExposure.value.x, rotorExposure(hover));
  // parked, every sweep of the eighteen is staged for the map's first draw, not only the first four
  const parked = model(flight.path), pose = new RotorObservationPose(C, flight.rotors);
  pose.attach(parked, {prepareExposure: true});
  assert.deepEqual(pose.stagingSweeps().map(node => node.name), flight.rotors.nodes.map(node => node.blur_node));
});

test('in DroneSim each rotor is drawn from its own reading: the blades dissolve through spool-up, a stopped one stays whole', () => {
  const propellers = flight.rotors.nodes.map(({name, turn}) => ({node: name, axis: [0, 1, 0], turn}));
  const rig = new DronePropellers(C, propellers, optics);
  assert.equal(rig.shader.fragmentShaderText, wideRotorExposureShader);
  assert.equal(rig.shader.uniforms[WIDE_EXPOSURE_UNIFORM].type, 'mat4');
  const glb = model(flight.path);
  const sweeps = flight.rotors.nodes.filter(node => node.blur_node);
  assert.equal(rig.attachSweeps(glb, sweeps, identity()), 18);
  for (const node of sweeps) assert.equal(glb.getNode(node.blur_node).show, false, 'a parked rotor shows no sweep');
  // from rest to the hover's 870 rpm in about a second, as the plant reports a takeoff
  const hover = 870;
  let last = new Array(18).fill(0);
  for (let frame = 1; frame <= 90; frame++) {
    rig.advance(new Array(18).fill(Math.min(hover, hover * frame / 60)), 1 / 60, false);
    const now = [...Array(18).keys()].map(k => held(rig.weights, k));
    now.forEach((value, k) => {
      assert.ok(value >= last[k] - 1e-12 && value - last[k] < .05, `no pop on channel ${k}: ${last[k]} to ${value}`);
    });
    last = now;
  }
  // at the hover each blade is smeared over 45 to 90 degrees (the shader's span at this exposure)
  const exposure = held(rig.weights, 0);
  assert.ok(Math.abs(exposure - rotorExposure(rpmToRadps(hover), 2, flight.rotors.exposure.shutter_s)) < .01, String(exposure));
  const smearDeg = (5 + 150 * exposure) * 5 / (2 * Math.PI * 185) * 180;
  assert.ok(smearDeg > 45 && smearDeg < 90, String(smearDeg));
  for (const node of sweeps) assert.equal(glb.getNode(node.blur_node).show, true);
  // the plant fails one rotor: it winds down to a stop, whole and still, while the others run on
  const stopped = 4, failed = () => Object.assign(new Array(18).fill(hover), {[stopped]: 0});
  for (let frame = 0; frame < 120; frame++) rig.advance(failed(), 1 / 60, false);
  const phase = rig.parts[stopped].phase;
  rig.advance(failed(), 1 / 60, false);
  assert.equal(rig.parts[stopped].phase, phase, 'no longer turning');
  assert.equal(held(rig.weights, stopped), 0, 'the whole blade');
  assert.equal(glb.getNode(sweeps[stopped].blur_node).show, false, 'no sweep');
  assert.ok(held(rig.weights, stopped + 1) > .4 && glb.getNode(sweeps[stopped + 1].blur_node).show);
  // the running pattern drifts the way each rotor turns, under a quarter of its two-blade period a frame
  const before = rig.parts.map(part => part.phase);
  rig.advance(failed(), 1 / 60, false);
  rig.parts.forEach((part, k) => {
    if (k === stopped) return;
    const step = part.phase - before[k];
    assert.equal(Math.sign(step), part.turn, part.node);
    assert.ok(Math.abs(step) < Math.PI / 4, part.node);
  });
});

test('listed without its sweeps, the VoloCity keeps solid blades: the field puts no rotor shader on the model', async () => {
  // A server started before the sweeps were published (2026-12-16) lists the aircraft without `rotor_optics`, while
  // the exterior it points at already tags its blades for the wide shader. The small-drone shaft shader reads those
  // tags as its own sweeps and discards every blade (seen on the real screen: spinners and no blades at the hover).
  const scene = readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js', import.meta.url), 'utf8');
  assert.match(scene, /const plain = model\.electric_design \|\| \(model\.aam_practice && !model\.aam_rotors && !model\.rotor_optics\);/);
  assert.match(scene, /this\.aircraftShader = \(plain \? undefined : this\.propellers\.shader\) \?\? /);
  assert.match(scene, /customShader: this\.aircraftShader,/);
  // With a seat it gets the shader of the shell instead: it changes something only while somebody sits inside, and drops no blade,
  // which is lacquered and solid: the back of a pane, and a lamp that shines at its full.
  const {seatGlassShader} = await import('../../../solutions/aam/flight_simulation/ui/seat_glass.js');
  const windows = seatGlassShader({CustomShader: class { constructor(options) { Object.assign(this, options); } }, UniformType: {FLOAT: 'float'}});
  const [, body] = windows.fragmentShaderText.match(/clearSeatGlass\([^)]*\) \{\s*([\s\S]*)/);
  assert.ok(body.startsWith('if (u_seat < .5) return;'));
  assert.deepEqual(body.match(/if \(.*\) discard;/g), ['if (material.alpha < .99 && !gl_FrontFacing) discard;',
    'if (max(material.emissive.r, material.emissive.g) > .99 && eye_m > 1.5 && eye_m < 3.) discard;']);
  assert.ok(body.indexOf('#else') > 0 && body.indexOf('#else') < body.indexOf('eye_m'), 'the second is not even built for lacquered parts');
  // The tags that make the guard necessary: every blade is on a rotor channel at or above the shaft shader's first slot.
  const record = flight.rotors.nodes;
  assert.equal(record.length, 18);
  assert.ok(record.every(part => part.blade_node && part.blur_node && Number.isInteger(part.exposure_channel)));
});

// Turning propellers: what turns, how fast, and — most of all — that a spin
// leaves the propeller where the model put it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ASSUMED_RADPS, FULL_SCALE_RADPS, MAX_STEP_S, RotorSpin, VISIBLE_MAX_RADPS, rateOf, tiltOf,
  visibleRate, FLIGHT_MAX_RADPS, flightSpinOf, prepareRotorExposure, StandingBlades}
  from '../../../visualization/web/rotor_spin.js';
import {linkEndpoints} from '../../../visualization/web/rotor_linkage.js';
import {RotorObservationPose} from '../../../visualization/web/rotor_observation_pose.js';

const library = new URL('../../../models/visual_assets/', import.meta.url);
const asset = name => JSON.parse(readFileSync(new URL(`aircraft/civilian/${name}/asset.json`, library), 'utf8'));
const catalogSource = readFileSync(
  new URL('../../../models/visual_catalog.py', import.meta.url), 'utf8');
const layerSource = readFileSync(
  new URL('../../../visualization/web/flight_layer.js', import.meta.url), 'utf8');

// Just enough Cesium to do the matrix arithmetic, in the same column-major
// layout Cesium uses, so the test exercises the real index maths.
const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul3 = (left, right) => {
  const out = new Array(9).fill(0);
  for (let column = 0; column < 3; column++)
    for (let row = 0; row < 3; row++)
      for (let k = 0; k < 3; k++) out[column * 3 + row] += left[k * 3 + row] * right[column * 3 + k];
  return out;
};
const C = {
  Cartesian4: class {constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}},
  UniformType:{VEC4:'vec4'},
  CustomShader:class {
    constructor({uniforms}){this.uniforms=uniforms;}
    setUniform(name,value){this.uniforms[name].value={...value};}
    destroy(){this.destroyed=true;}
  },
  Cartesian3: class {constructor(x = 0, y = 0, z = 0) {this.x = x; this.y = y; this.z = z;}},
  Matrix3: class {
    constructor() {return Object.assign([], [1, 0, 0, 0, 1, 0, 0, 0, 1]);}
    static clone(matrix, result) {return Object.assign(result ?? [], matrix);}
    static multiply(left, right, result) {return Object.assign(result ?? [], mul3(left, right));}
    static fromRotationX(angle, result) {
      const c = Math.cos(angle), s = Math.sin(angle);
      return Object.assign(result ?? [], [1, 0, 0, 0, c, s, 0, -s, c]);
    }
    static fromRotationY(angle, result) {
      const c = Math.cos(angle), s = Math.sin(angle);
      return Object.assign(result ?? [], [c, 0, -s, 0, 1, 0, s, 0, c]);
    }
    static fromRotationZ(angle, result) {
      const c = Math.cos(angle), s = Math.sin(angle);
      return Object.assign(result ?? [], [c, s, 0, -s, c, 0, 0, 0, 1]);
    }
  },
  Matrix4: class {
    constructor() {return Object.assign([], identity());}
    static clone(matrix, result) {return Object.assign(result ?? [], matrix);}
    static getTranslation(matrix, result) {
      const out = result ?? {};
      out.x = matrix[12]; out.y = matrix[13]; out.z = matrix[14];
      return out;
    }
    static getMatrix3(matrix, result) {
      const out = result ?? [];
      for (let column = 0; column < 3; column++)
        for (let row = 0; row < 3; row++) out[column * 3 + row] = matrix[column * 4 + row];
      return out;
    }
    static fromRotationTranslation(rotation, translation, result) {
      const out = Object.assign(result ?? [], identity());
      for (let column = 0; column < 3; column++)
        for (let row = 0; row < 3; row++) out[column * 4 + row] = rotation[column * 3 + row];
      out[12] = translation.x; out[13] = translation.y; out[14] = translation.z;
      return out;
    }
  },
};

// A model whose nodes are only a name and a matrix, which is all the spin uses.
function fakeModel(nodes) {
  const made = new Map(nodes.map(({name, translation = [0, 0, 0]}) => {
    const matrix = identity();
    matrix[12] = translation[0]; matrix[13] = translation[1]; matrix[14] = translation[2];
    return [name, {name, matrix: matrix.slice(), originalMatrix: matrix.slice()}];
  }));
  return {getNode: name => made.get(name) ?? undefined, nodes: made};
}

const AIRTAXI_ROTORS = {axis: 'y', nodes: [
  {name: 'Prop_FL', turn: -1}, {name: 'Prop_FR', turn: 1},
  {name: 'Prop_RL', turn: 1}, {name: 'Prop_RR', turn: -1}]};

test('startup ramps from zero while flight reaches a much faster presentation', () => {
  assert.equal(visibleRate(0, true), 0);
  assert.equal(visibleRate(300, true), FLIGHT_MAX_RADPS);
  assert.equal(FLIGHT_MAX_RADPS / (2 * Math.PI), 12);
  const rates = [0, 30, 60, 150, 270, 300].map(r => visibleRate(r, true));
  assert.ok(rates.every((rate, i) => !i || rate > rates[i - 1]));
  assert.ok(visibleRate(270, true) > visibleRate(270) * 5);
  assert.equal(flightSpinOf({kind: 'vertical', stage: 'takeoff'}), true);
  assert.equal(flightSpinOf({kind: 'air', stage: 'cruise'}), true);
  assert.equal(flightSpinOf({kind: 'ground', airborne: true}), false);
  assert.equal(flightSpinOf({kind: 'air', motor_state: 'shutdown'}), false);
  assert.equal(flightSpinOf({kind: 'air', stage: 'charge'}), false);
  assert.equal(visibleRate(0, flightSpinOf({kind:'air'})), 0);
});

test('flight rate reaches the node animation, without moving the hub', () => {
  const model = fakeModel([{name:'Prop_FL', translation:[2,3,4]}]);
  const spin = new RotorSpin(C, AIRTAXI_ROTORS);spin.attach(model);
  spin.advance(1 / 60, 300, 0, true);
  assert.ok(Math.abs(spin.angle - FLIGHT_MAX_RADPS / 60) < 1e-12);
  assert.deepEqual(model.getNode('Prop_FL').matrix.slice(12,15), [2,3,4]);
  const before = spin.angle;spin.advance(1 / 60, 0, 0, true);
  assert.equal(spin.angle, before);
});

test('a propeller turns where it stands: the hub does not move', () => {
  const model = fakeModel([{name: 'Prop_FL', translation: [2, 0.65, -2.59]},
    {name: 'Prop_FR', translation: [2, 0.65, 2.59]},
    {name: 'Prop_RL', translation: [-1.5, 2.4, -2.62]},
    {name: 'Prop_RR', translation: [-1.5, 2.4, 2.62]}]);
  const spin = new RotorSpin(C, AIRTAXI_ROTORS);
  assert.equal(spin.attach(model), 4);
  assert.deepEqual(spin.missing, []);
  const hub = node => model.getNode(node).matrix.slice(12, 15);
  const before = ['Prop_FL', 'Prop_FR', 'Prop_RL', 'Prop_RR'].map(hub);
  spin.advance(0.5, 400);
  assert.deepEqual(['Prop_FL', 'Prop_FR', 'Prop_RL', 'Prop_RR'].map(hub), before,
    'a spin must not swing the propeller around the aircraft');
  // And it really did turn.
  const turned = model.getNode('Prop_FL').matrix;
  assert.notEqual(turned[0], 1);
  assert.ok(Math.abs(turned[0] ** 2 + turned[8] ** 2 - 1) < 1e-9, 'still a rotation, not a squash');
});

test('the two directions really are opposite', () => {
  const model = fakeModel([{name: 'Prop_FL'}, {name: 'Prop_FR'}]);
  const spin = new RotorSpin(C, AIRTAXI_ROTORS);
  spin.attach(model);
  spin.advance(0.3, 500);
  const clockwise = model.getNode('Prop_FL').matrix;
  const counter = model.getNode('Prop_FR').matrix;
  assert.ok(Math.abs(clockwise[2]) > 1e-6, 'it turned at all');
  assert.ok(Math.abs(clockwise[2] + counter[2]) < 1e-9, 'and the pair turned opposite ways');
});

test('every frame turns from the model as authored, so the blades never drift off the shaft', () => {
  const model = fakeModel([{name: 'Prop_FL', translation: [2, 0.65, -2.59]}]);
  const spin = new RotorSpin(C, AIRTAXI_ROTORS);
  spin.attach(model);
  for (let frame = 0; frame < 600; frame++) spin.advance(1 / 60, 400);
  const matrix = model.getNode('Prop_FL').matrix;
  assert.deepEqual(matrix.slice(12, 15), [2, 0.65, -2.59]);
  // Ten seconds of spinning is still an exact rotation: compounding matrices
  // frame after frame would have crept away from one by now.
  assert.ok(Math.abs(matrix[0] ** 2 + matrix[8] ** 2 - 1) < 1e-12);
  assert.ok(spin.angle >= 0 && spin.angle < Math.PI * 2, 'the angle is held inside one turn');
});

test('how fast it looks follows how fast it is really turning, and stops when it stops', () => {
  assert.equal(VISIBLE_MAX_RADPS, 8 * Math.PI, 'visual cap is four revolutions per second');
  assert.ok(Math.abs(visibleRate(275) - 4 * Math.PI) < 1e-12, 'half throttle now displays two revolutions per second');
  assert.equal(visibleRate(0), 0, 'a parked aircraft looks parked');
  assert.equal(visibleRate(-5), 0);
  assert.equal(visibleRate(undefined), 0);
  assert.equal(visibleRate(FULL_SCALE_RADPS), VISIBLE_MAX_RADPS);
  assert.equal(visibleRate(FULL_SCALE_RADPS * 4), VISIBLE_MAX_RADPS, 'and is capped where it stops reading');
  assert.ok(visibleRate(270) < visibleRate(500), 'a harder-working rotor looks faster');
  assert.equal(visibleRate(FULL_SCALE_RADPS / 2), VISIBLE_MAX_RADPS / 2);
});

test('a flown state is turned at its own rotor speed; one without rotors is only indicated', () => {
  // The native engine measured it, so that is what is used.
  assert.equal(rateOf({rotor_radps: 412, kind: 'air'}), 412);
  assert.equal(rateOf({rotor_radps: 0, kind: 'air'}), 0, 'a measured zero is a stopped rotor');
  assert.equal(rateOf({rotor_radps: -20, kind: 'air'}), 0, 'invalid measured negative speed may not invent a spin');
  assert.equal(rateOf({rotor_radps: 'bad', kind: 'air'}), 0, 'invalid measured speed may not invent a spin');
  // Nothing measured it: airborne means turning, parked means still.
  assert.equal(rateOf({kind: 'air', speed_mps: 40}), ASSUMED_RADPS);
  assert.equal(rateOf({kind: 'vertical', speed_mps: 3}), ASSUMED_RADPS);
  assert.equal(rateOf({kind: 'ground', stage: 'gate_out', speed_mps: 4}), 0);
  assert.equal(rateOf({kind: 'ground', stage: 'charge', speed_mps: 0}), 0);
  assert.equal(rateOf(null), 0);
});

test('nothing spins when the model has no rotors, rather than something else being turned', () => {
  const spin = new RotorSpin(C, {axis: 'y', nodes: []});
  assert.equal(spin.attach(fakeModel([{name: 'Prop_FL'}])), 0);
  assert.equal(spin.attached, false);
  assert.equal(spin.advance(1, 400), false);
  // A model that never had the nodes says which ones it is missing.
  const other = new RotorSpin(C, AIRTAXI_ROTORS);
  assert.equal(other.attach(fakeModel([{name: 'Prop_FL'}])), 1);
  assert.deepEqual(other.missing, ['Prop_FR', 'Prop_RL', 'Prop_RR']);
  assert.equal(other.attach({}), 0, 'a model with no nodes at all is simply not spun');
});

test('a stalled tab does not fling the blades round when it comes back', () => {
  const model = fakeModel([{name: 'Prop_FL'}]);
  const spin = new RotorSpin(C, AIRTAXI_ROTORS);
  spin.attach(model);
  spin.advance(30, FULL_SCALE_RADPS);          // half a minute in one frame
  const long = spin.angle;
  assert.ok(long >= 0 && long < Math.PI * 2);
  spin.angle = 0;
  spin.advance(MAX_STEP_S, FULL_SCALE_RADPS);
  assert.equal(Math.round(long * 1e6), Math.round(spin.angle * 1e6),
    'a long stall advances by the clamp, not by the whole gap');
  // And the clamp is not a whole turn, so a stall does not resume in exactly
  // the place it stopped and look as though nothing happened.
  assert.ok(Math.abs(long % (Math.PI * 2)) > 0.1, 'the clamped step is not a full revolution');
});

test('a sixty-frame second turns the blades smoothly rather than in one jump', () => {
  const model = fakeModel([{name: 'Prop_FL'}]);
  const spin = new RotorSpin(C, AIRTAXI_ROTORS);
  spin.attach(model);
  const seen = [];
  for (let frame = 0; frame < 12; frame++) {
    spin.advance(1 / 60, 400);
    seen.push(Math.round(spin.angle * 1e4));
  }
  assert.equal(new Set(seen).size, seen.length, 'every frame is a new angle');
  const steps = seen.slice(1).map((angle, at) => angle - seen[at]);
  const expectedStep = visibleRate(400) / 60 * 1e4;
  assert.ok(steps.every(step => Math.abs(step - expectedStep) <= 1), 'each step follows the faster rate evenly');
  assert.ok(expectedStep < Math.PI / 6 * 1e4, 'under 30 degrees per frame at 60 FPS');
});

// ---- the ducts tilt ---------------------------------------------------------

// A canted duct, exactly as the air taxi authors one: yawed thirty degrees in
// plan, so a tilt applied in the wrong frame is visibly wrong.
const CANT = Math.PI / 6;
const yawed = angle => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [c, 0, -s, 0, 1, 0, s, 0, c];
};
function tiltModel() {
  const shroud = C.Matrix4.fromRotationTranslation(yawed(-CANT), {x: 2, y: 0.65, z: -2.59}, []);
  const prop = C.Matrix4.fromRotationTranslation([1, 0, 0, 0, 1, 0, 0, 0, 1], {x: 2, y: 0.65, z: -2.59}, []);
  const made = new Map([
    ['Shroud_FL', {name: 'Shroud_FL', matrix: shroud.slice(), originalMatrix: shroud.slice()}],
    ['Prop_FL', {name: 'Prop_FL', matrix: prop.slice(), originalMatrix: prop.slice()}],
  ]);
  return {getNode: name => made.get(name) ?? undefined};
}
const TILTING = {axis: 'y', nodes: [{name: 'Prop_FL', turn: -1}],
  tilt: {axis: 'z', sign: -1, frame: 'parent', nodes: ['Shroud_FL', 'Prop_FL']}};
// The direction a part's thrust points, which for a rotor disc is its own +Y
// carried by whatever the matrix has done to it.
const thrustOf = matrix => ({x: matrix[4], y: matrix[5], z: matrix[6]});

test('a fully tilted duct points its thrust at the nose, not at the tail', () => {
  const model = tiltModel();
  const spin = new RotorSpin(C, TILTING);
  assert.equal(spin.attach(model), 2);
  assert.deepEqual(spin.counts, {spinning: 1, tilting: 2, total: 2});
  // Rotors up: thrust straight up, which is what a multirotor does.
  spin.advance(0, 0, 0);
  const lifting = thrustOf(model.getNode('Prop_FL').matrix);
  assert.ok(Math.abs(lifting.y - 1) < 1e-9, 'nought tilt lifts');
  // Fully forward: thrust along the model's forward axis, +X.
  spin.advance(0, 0, Math.PI / 2);
  const pulling = thrustOf(model.getNode('Prop_FL').matrix);
  assert.ok(Math.abs(pulling.x - 1) < 1e-9, `ninety degrees pulls forward, not ${JSON.stringify(pulling)}`);
  assert.ok(Math.abs(pulling.y) < 1e-9);
  // Half way there, leaning forward and still partly lifting.
  spin.advance(0, 0, Math.PI / 4);
  const between = thrustOf(model.getNode('Prop_FL').matrix);
  assert.ok(between.x > 0.6 && between.y > 0.6, 'it leans rather than jumping');
});

test('the hinge is the airframe axis, so a canted duct swings the same way as a straight one', () => {
  const model = tiltModel();
  const spin = new RotorSpin(C, TILTING);
  spin.attach(model);
  spin.advance(0, 0, Math.PI / 2);
  const duct = thrustOf(model.getNode('Shroud_FL').matrix);
  const prop = thrustOf(model.getNode('Prop_FL').matrix);
  // The duct is yawed thirty degrees; had the tilt been applied about its own
  // canted axis, its thrust would have ended up thirty degrees off the nose.
  assert.ok(Math.abs(duct.x - 1) < 1e-9, `the duct faces the nose, not ${JSON.stringify(duct)}`);
  assert.ok(Math.abs(duct.z) < 1e-9, 'and is not swung sideways by its own cant');
  assert.ok(Math.abs(duct.x - prop.x) < 1e-9, 'the propeller went with its duct');
});

test('a tilted propeller still turns about its own shaft, wherever the duct has put it', () => {
  const model = tiltModel();
  const spin = new RotorSpin(C, TILTING);
  spin.attach(model);
  spin.advance(0.2, 400, Math.PI / 2);
  const first = thrustOf(model.getNode('Prop_FL').matrix);
  const hub = model.getNode('Prop_FL').matrix.slice(12, 15);
  spin.advance(0.2, 400, Math.PI / 2);
  const second = thrustOf(model.getNode('Prop_FL').matrix);
  // Turning about the shaft cannot move the shaft.
  assert.ok(Math.abs(first.x - second.x) < 1e-9 && Math.abs(first.y - second.y) < 1e-9,
    'the disc still faces the nose after turning');
  assert.deepEqual(model.getNode('Prop_FL').matrix.slice(12, 15), hub, 'and stays on its hub');
  // It really did turn: the blade direction across the disc changed.
  const before = spin.angle;
  spin.advance(0.2, 400, Math.PI / 2);
  assert.notEqual(spin.angle, before);
});

test('the tilt is the angle the simulation reached, and a state without one lifts', () => {
  assert.equal(tiltOf({tilt_deg: 0}), 0);
  assert.ok(Math.abs(tiltOf({tilt_deg: 90}) - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(tiltOf({tilt_deg: 45}) - Math.PI / 4) < 1e-12);
  assert.equal(tiltOf({}), 0, 'nothing measured it, so the rotors are lifting');
  assert.equal(tiltOf(null), 0);
});

test('a model with no tilt declared is not tilted', () => {
  const model = fakeModel([{name: 'Prop_FL'}]);
  const spin = new RotorSpin(C, AIRTAXI_ROTORS);          // no tilt block
  spin.attach(model);
  const before = model.getNode('Prop_FL').matrix.slice();
  spin.advance(0, 0, Math.PI / 2);
  assert.deepEqual(model.getNode('Prop_FL').matrix.slice(), before,
    'a Joby whose nacelles could not be separated stays as it is');
});

// ---- what the library says each airframe has -------------------------------

test('every UAM airframe in the library declares the propellers it has', () => {
  for (const [name, count] of [['projectairsim_airtaxi', 4], ['kp2a', 4], ['joby_s4', 6]]) {
    const rotors = asset(name).rotors;
    assert.ok(rotors, `${name} declares its rotors`);
    assert.equal(rotors.nodes.length, count, `${name} has ${count} propellers`);
    assert.equal(rotors.axis, 'y', `${name} spins about the axis its discs are thin along`);
    assert.ok(rotors.note?.length > 40, `${name} says where those figures came from`);
    // Turning every rotor the same way would leave the airframe unbalanced;
    // every one of these is an even number of counter-rotating pairs.
    const turns = rotors.nodes.map(node => node.turn);
    assert.deepEqual(turns.filter(t => t > 0).length, turns.filter(t => t < 0).length,
      `${name} turns as many one way as the other`);
    assert.ok(new Set(rotors.nodes.map(node => node.name)).size === count, 'no node named twice');
  }
});

test('a declared direction says whether it was read or inferred', () => {
  // The air taxi's directions come from the vehicle model package it was
  // exported from; the Joby carries none, and says so rather than implying one.
  for (const node of asset('projectairsim_airtaxi').rotors.nodes) {
    assert.match(node.declared, /clock-wise/);
  }
  assert.match(asset('joby_s4').rotors.direction_basis, /Inferred/);
  assert.match(asset('projectairsim_airtaxi').rotors.note, /model\.jsonc/);
});

test('the catalogue carries the rotors to the browser, and the layer turns them', () => {
  assert.match(catalogSource, /rotors=meta\.get\('rotors'\)/, 'the library projects its rotor record');
  assert.match(catalogSource, /'turn':node\.get\('turn',1\)/);
  assert.match(layerSource, /import \{rateOf, tiltOf, flightSpinOf\}/);
  assert.match(layerSource, /import \{RotorObservationPose as RotorSpin\}/);
  assert.match(layerSource, /if \(!this\.model\?\.ready\) return 0;/,
    'the propellers are looked up once the model can answer for its nodes');
  assert.match(layerSource, /this\.rotors\.advance\(elapsed, rateOf\(sample\), tiltOf\(sample\), flightSpinOf\(sample\),\s*sample\.actuator_observation, sample\.next_actuator_observation, sample\.actuator_fraction\)/);
  // Real seconds, not simulated ones: playing at sixteen times speed must not
  // spin the blades sixteen times faster.
  assert.match(layerSource, /performance\?\.now/);
});

test('five single-flight rigs have complete nodes and model-specific shaft directions', () => {
  const mul4=(a,b)=>{const o=Array(16).fill(0);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)o[c*4+r]+=a[k*4+r]*b[c*4+k];return o;};
  const matrixOf=n=>{
    if(n.matrix)return n.matrix.slice();
    const [x,y,z,w]=n.rotation??[0,0,0,1],s=n.scale??[1,1,1],t=n.translation??[0,0,0];
    return [(1-2*y*y-2*z*z)*s[0],(2*x*y+2*z*w)*s[0],(2*x*z-2*y*w)*s[0],0,
      (2*x*y-2*z*w)*s[1],(1-2*x*x-2*z*z)*s[1],(2*y*z+2*x*w)*s[1],0,
      (2*x*z+2*y*w)*s[2],(2*y*z-2*x*w)*s[2],(1-2*x*x-2*y*y)*s[2],0,...t,1];
  };
  for(const id of ['projectairsim_airtaxi','joby_s4','kp2a','x_57','amvlab_evtol']){
    const meta=asset(id), spec=meta.flight_visual?.rotors??meta.rotors;
    const bytes=readFileSync(new URL(`aircraft/civilian/${id}/${meta.flight_visual?.path??meta.model.path}`,library));
    const doc=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)).toString());
    const nodes=doc.nodes.map(n=>({name:n.name,originalMatrix:matrixOf(n),matrix:matrixOf(n)}));
    const parents=new Map();doc.nodes.forEach((n,i)=>(n.children??[]).forEach(c=>parents.set(c,i)));
    const model={getNode:name=>nodes.find(n=>n.name===name)};
    const spin=new RotorSpin(C,spec);spin.attach(model);assert.deepEqual(spin.missing,[],id);
    const world=i=>parents.has(i)?mul4(world(parents.get(i)),nodes[i].matrix):nodes[i].matrix;
    const zero=nodes.map(n=>n.matrix.slice());
    for(const tilt of [0,45,90,45,0]){
      spin.advance(0,0,tilt*Math.PI/180);
      for(const [j,s] of spec.nodes.entries()){
        const i=nodes.findIndex(n=>n.name===s.name),m=world(i),a={x:0,y:1,z:2}[s.axis??spec.axis??'y'];
        const vector=[m[a*4],m[a*4+1],m[a*4+2]],length=Math.hypot(...vector),v=vector.map(x=>x/length);
        const aft=id==='kp2a'&&j>=2;
        // Duct cants are intrinsic to AirTaxi. Other shaft axes are orthogonal.
        if(id!=='projectairsim_airtaxi'){
          const expected=(id==='x_57'&&s.start_at_tilt_deg!=null?90:aft?0:tilt)*Math.PI/180;
          assert.ok(Math.abs(Math.abs(v[1])-Math.cos(expected))<.002,`${id} rotor ${j} up at ${tilt}: ${v}`);
          assert.ok(Math.abs(Math.abs(v[0])-Math.sin(expected))<.002,`${id} rotor ${j} forward at ${tilt}: ${v}`);
          if(id==='joby_s4'&&tilt===90)assert.ok(v[0]>.99,'all six Joby shafts point forward in cruise, as the flight model thrusts');
        }
      }
    }
    nodes.forEach((n,i)=>n.matrix.forEach((v,j)=>assert.ok(Math.abs(v-zero[i][j])<1e-8,`${id} reversible ${n.name}`)));
  }
});
for (const variant of ['original', 'flight']) {
  test(`KP2 ${variant}: only rear lift props stop in fixed-wing and resume from held phase`, () => {
    const meta = asset('kp2a');
    const spec = variant === 'flight' ? meta.flight_visual.rotors : meta.rotors;
    const model = fakeModel(spec.nodes.map(n => ({...n, translation:[1,2,3]})));
    const spin = new RotorSpin(C, spec); spin.attach(model);
    const rear = spec.nodes.filter(n => n.stop_at_tilt_deg === 85);
    assert.equal(rear.length, 2);
    assert.ok(rear.every(n => n.name.includes('PropellerB_')));
    const snapshot = n => model.getNode(n.name).matrix.slice();
    const initial = rear.map(snapshot);
    spin.advance(1/60, 300, 0, true);
    rear.forEach((n,i) => assert.notDeepEqual(snapshot(n), initial[i]));
    for (const tilt of [85,90]) {
      spin.advance(0, 0, tilt*Math.PI/180, true);
      const held = spec.nodes.map(snapshot);
      for (let i=0;i<17;i++) spin.advance(1/60,300,tilt*Math.PI/180,true);
      spec.nodes.forEach((n,i) => {
        if(n.stop_at_tilt_deg) assert.deepEqual(snapshot(n),held[i]);
        else assert.notDeepEqual(snapshot(n),held[i]);
        assert.deepEqual(snapshot(n).slice(12,15),[1,2,3]);
      });
    }
    const part = spin.parts.find(p=>p.node.name===rear[0].name), phase=part.angle;
    spin.advance(0,300,84*Math.PI/180,true);
    assert.equal(part.angle,phase,'no phase jump when leaving fixed-wing');
    spin.advance(1/60,300,84*Math.PI/180,true);
    assert.ok(Math.abs(part.angle-(phase+FLIGHT_MAX_RADPS/60)%(2*Math.PI))<1e-12);
  });
}

test('other aircraft retain all propeller rotation at fixed-wing tilt', () => {
  for (const id of ['projectairsim_airtaxi','joby_s4','x_57','amvlab_evtol']) {
    const meta=asset(id),spec=meta.flight_visual?.rotors??meta.rotors;
    assert.ok(spec.nodes.every(n=>n.stop_at_tilt_deg==null));
    const model=fakeModel(spec.nodes),spin=new RotorSpin(C,spec);spin.attach(model);
    spin.advance(0,0,Math.PI/2,true);
    const before=spec.nodes.map(n=>model.getNode(n.name).matrix.slice());
    spin.advance(1/60,300,Math.PI/2,true);
    spec.nodes.forEach((n,i)=>assert.notDeepEqual(model.getNode(n.name).matrix,before[i],id));
  }
});

test('KP2A actuator bodies and rods stay mated to their pins throughout the full tilt range', () => {
  const rotors=asset('kp2a').flight_visual.rotors;
  assert.equal(rotors.tilt.links.length, 4, 'a main and a standby actuator on each front nacelle');
  const names=[...rotors.nodes.map(n=>n.name),...rotors.tilt.nodes.map(n=>n.name),
    ...rotors.tilt.links.flatMap(link=>[link.barrel_node,link.piston_node])];
  const model=fakeModel(names.map(name=>({name})));
  const spin=new RotorSpin(C,rotors);spin.attach(model);
  const at=(name,y)=>{const m=model.getNode(name).matrix;return [m[12]+m[4]*y,m[13]+m[5]*y,m[14]+m[6]*y];};
  const apart=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
  for(let degree=0;degree<=90;degree++) {
    spin.advance(0,0,degree*Math.PI/180,false);
    for(const link of rotors.tilt.links) {
      assert.equal(link.style,'ema');
      const ends=linkEndpoints(link,degree*Math.PI/180);
      assert.ok(apart(at(link.piston_node,0),ends.moving)<1e-9,'the eye sits on the horn pin');
      assert.ok(Math.abs(apart(at(link.piston_node,1),ends.moving)-1)<1e-9,'the rod is rigid, never stretched');
      assert.ok(apart(at(link.barrel_node,0),ends.fixed)<1e-9,'the body turns on its trunnion');
      assert.ok(Math.abs(apart(at(link.barrel_node,1),ends.fixed)-1)<1e-9,'the body is rigid, never stretched');
      assert.ok(ends.length>link.rod_length,'the eye never reaches the trunnion');
      assert.ok(ends.rodInner>=link.tube[0]-1e-9&&ends.rodInner<=link.tube[1]+1e-9,'the rod stays inside the screw tube');
    }
  }
});

test('KP2A visual link responds to tilt but stopped RPM leaves blade phase and blur stopped', () => {
  const rotors=asset('kp2a').flight_visual.rotors;
  const nodeNames=[...rotors.nodes.map(n=>n.name),...rotors.tilt.nodes.map(n=>n.name),
    ...rotors.tilt.links.flatMap(link=>[link.barrel_node,link.piston_node]),
    ...rotors.nodes.map(n=>n.blur_node).filter(Boolean)];
  const model=fakeModel(nodeNames.map(name=>({name})));
  const spin=new RotorSpin(C,rotors);
  spin.attach(model);
  const phase=spin.angle;
  spin.advance(0,0,Math.PI/4,false);
  assert.equal(spin.angle,phase);
  assert.equal(model.getNode(rotors.nodes[0].blur_node).show,false);
  const link=rotors.tilt.links[0];
  const expected=linkEndpoints(link,Math.PI/4);
  const piston=model.getNode(link.piston_node).matrix;
  assert.ok(Math.abs(Math.hypot(piston[4],piston[5],piston[6])-1)<1e-9,'the rod is a rigid part, never stretched');
  assert.ok(Math.hypot(piston[12]-expected.moving[0],piston[13]-expected.moving[1],piston[14]-expected.moving[2])<1e-9,
    'the rod hangs from the horn pin');
  spin.advance(1/60,300,Math.PI/4,true);
  assert.equal(model.getNode(rotors.nodes[0].blur_node).show,true);
  spin.advance(1/60,0,Math.PI/4,true);
  assert.equal(model.getNode(rotors.nodes[0].blur_node).show,false);
});

test('a blade child yields to its own blur disc and returns at low speed, held tilt, or detach', () => {
  const nodes = [
    {name:'shaft', blade_node:'blade', blur_node:'blur', stop_at_tilt_deg:85},
    {name:'bare_shaft', blade_node:'bare_blade', blur_node:'absent_disc'},
  ];
  const model = fakeModel(['shaft','blade','blur','bare_shaft','bare_blade'].map(name=>({name})));
  for (const node of model.nodes.values()) node.show = true;
  const spin = new RotorSpin(C, {nodes});
  spin.attach(model);
  const check = (active) => {
    assert.equal(model.getNode('blur').show, active);
    assert.equal(model.getNode('blade').show, !active);
    for (const name of ['shaft','bare_shaft','bare_blade']) assert.equal(model.getNode(name).show, true, name);
  };
  check(false);
  for (const [speed, tilt, active] of [[91,0,true],[90,0,false],[300,0,true],[300,85,false],[0,0,false],[300,0,true]]) {
    spin.advance(0, speed, tilt*Math.PI/180, true);
    check(active);
  }
  spin.detach();
  check(false);
});

test('measured KP2A shafts show individual blades and release visibility on model replacement', () => {
  const spec = {nodes:asset('kp2a').flight_visual.rotors.nodes.map((node,i)=>({
    ...node, blade_node:'blade_'+i, blur_node:'disc_'+i,
  }))};
  const make = () => {
    const model = fakeModel(spec.nodes.flatMap(node=>[node.name,node.blade_node,node.blur_node]).map(name=>({name})));
    for (const node of model.nodes.values()) node.show = true;
    return model;
  };
  const rig = new RotorObservationPose(C,spec);
  const first = make(), second = make();
  const records = [0,300,300,20].map((speed_radps,i)=>({
    id:['Prop_FL_actuator','Prop_FR_actuator','Prop_RL_actuator','Prop_RR_actuator'][i],
    speed_radps, tilt_actual_rad:Math.PI/2,
  }));
  const observation = {airframe:'vtol-front-tiltrotor', rotors:records};
  const check = (model, active) => spec.nodes.forEach((node,i)=>{
    assert.equal(model.getNode(node.name).show, true, node.name);
    assert.equal(model.getNode(node.blur_node).show, active[i], node.blur_node);
    assert.equal(model.getNode(node.blade_node).show, true, node.blade_node);
  });
  rig.attach(first);
  rig.advance(0,300,0,true);
  check(first,[true,true,true,true]);
  rig.advance(0,0,0,true,observation);
  check(first,[false,true,true,true]);
  rig.attach(second);
  check(first,[false,false,false,false]);
  rig.advance(0,0,0,true,observation);
  check(second,[false,true,true,true]);
  rig.detach();
  check(second,[false,false,false,false]);
});

test('Joby six signed observations drive their own hinges and rotor speeds', () => {
  const spec = asset('joby_s4').flight_visual.rotors;
  const model = fakeModel([...spec.tilt.nodes,...spec.nodes]);
  const rig = new RotorObservationPose(C,spec);
  assert.equal(rig.attach(model),12);
  const hinges = Object.fromEntries(spec.tilt.nodes.map(node=>[node.name,model.getNode(node.name)]));
  const hingeAngle = name => Math.atan2(hinges[name].matrix[6],hinges[name].matrix[5]);

  // Saved four-rotor records had only one useful scalar angle for the Joby rig.
  rig.advance(0,0,.3,true,{airframe:'vtol-quad-tiltrotor',rotors:[]});
  assert.ok(Math.abs(hingeAngle('Joby_hinge_1')+.3)<1e-12);
  assert.ok(Math.abs(hingeAngle('Joby_hinge_6')+.3)<1e-12,'the tail pods swing forward with the others');

  // The tail hinges are read negative: their pods still swing the same way as the front four.
  const angles = [.24,.29,.37,.44,-.52,-.65];
  const forward = angles.map(Math.abs);
  const speeds = [160,0,120,145,135,195];
  const records = angles.map((tilt_actual_rad,index)=>({
    id:`Prop_${index+1}_actuator`,tilt_actual_rad,speed_radps:speeds[index],
  }));
  const observation = {airframe:'vtol-joby-tiltrotor',rotors:[...records].reverse()};
  const elapsed = 1/60;
  assert.equal(rig.advance(elapsed,0,0,true,observation),true);
  spec.tilt.nodes.forEach((node,index)=>{
    assert.ok(Math.abs(hingeAngle(node.name)+forward[index])<1e-12,node.name);
    const prop = spec.nodes[index], matrix = model.getNode(prop.name).matrix;
    const phase = Math.atan2(matrix[8],matrix[0]);
    assert.ok(Math.abs(phase-visibleRate(speeds[index],true)*elapsed*prop.turn)<1e-12,prop.name);
  });

  const later = {...observation,rotors:records.map((record,index)=>({
    ...record,tilt_actual_rad:angles[index]*1.25,
  }))};
  assert.equal(rig.advance(0,0,0,true,observation,later,.4),true);
  spec.tilt.nodes.forEach((node,index)=>assert.ok(Math.abs(hingeAngle(node.name)+forward[index]*1.1)<1e-12));

  // Missing telemetry preserves the most recent measured pose.
  assert.equal(rig.advance(elapsed,600,.9,true,null),false);
  spec.tilt.nodes.forEach((node,index)=>assert.ok(Math.abs(hingeAngle(node.name)+forward[index]*1.1)<1e-12));
});

test('the measured Joby cruise points every shaft forward, exactly where the scalar tilt puts it', () => {
  const spec = asset('joby_s4').flight_visual.rotors, quarter = Math.PI/2;
  const shafts = rig => spec.tilt.nodes.map(node=>[...rig.getNode(node.name).matrix].slice(4,7));
  const measured = fakeModel([...spec.tilt.nodes,...spec.nodes]), scalar = fakeModel([...spec.tilt.nodes,...spec.nodes]);
  const flown = new RotorObservationPose(C,spec), planned = new RotorObservationPose(C,spec);
  flown.attach(measured);planned.attach(scalar);
  for (const share of [0,.5,1]) {
    // joby_tiltrotor_config.hpp: angle_sign +1 on the first four hinges, -1 on the tail pair.
    flown.advance(0,0,0,true,{airframe:'vtol-joby-tiltrotor',rotors:spec.nodes.map((_,index)=>({
      id:`Prop_${index+1}_actuator`,tilt_actual_rad:(index<4?1:-1)*quarter*share,speed_radps:0}))});
    planned.advance(0,0,quarter*share,true);
    shafts(measured).forEach((shaft,index)=>shaft.forEach((value,axis)=>
      assert.ok(Math.abs(value-shafts(scalar)[index][axis])<1e-12,`hinge ${index+1} at ${share}`)));
  }
});

test('Joby inboard heads keep their actuator on the crank pin, by scalar and by measured tilt', () => {
  const spec = asset('joby_s4').flight_visual.rotors, links = spec.tilt.links;
  assert.deepEqual(links.map(link=>link.side),['1','2']);
  const parts = links.flatMap(link=>[{name:link.barrel_node},{name:link.piston_node}]);
  const make = () => {
    const model = fakeModel([...spec.tilt.nodes,...spec.nodes,...parts]), rig = new RotorObservationPose(C,spec);
    rig.attach(model);return {model,rig};
  };
  const seated = (model,tilt) => links.forEach((link,index) => {
    const ends = linkEndpoints(link,tilt[index]);
    for (const [name,end] of [[link.barrel_node,ends.fixed],[link.piston_node,ends.moving]]) {
      const at = [...model.getNode(name).matrix].slice(12,15);
      at.forEach((value,axis)=>assert.ok(Math.abs(value-end[axis])<1e-9,`${name} at ${tilt[index]}`));
    }
    // the rod stays inside the body's tube and never comes out of it
    assert.ok(ends.rodInner>link.tube[0]&&ends.rodInner<link.tube[1],`${link.id} rod at ${tilt[index]}: ${ends.rodInner}`);
  });
  const scalar = make(), measured = make();
  for (const degrees of [0,20,45,70,90]) {
    const tilt = degrees*Math.PI/180, apart = [tilt,tilt*.8];
    scalar.rig.advance(0,0,tilt,true);seated(scalar.model,[tilt,tilt]);
    measured.rig.advance(0,0,0,true,{airframe:'vtol-joby-tiltrotor',rotors:spec.nodes.map((_,index)=>({
      id:`Prop_${index+1}_actuator`,tilt_actual_rad:index<4?(apart[index]??tilt):-tilt,speed_radps:0}))});
    seated(measured.model,apart);
  }
});

test('AMVLab eight measured tilt angles rotate their numbered hinges from the authored cruise pose', () => {
  const spec = asset('amvlab_evtol').flight_visual.rotors;
  const model = fakeModel([...spec.tilt.nodes,...spec.nodes]);
  const rig = new RotorObservationPose(C,spec);
  assert.equal(rig.attach(model),16);
  const rotors = Object.fromEntries(spec.nodes.map((_,index)=>[
    `Prop_${index+1}_actuator`,{tilt_actual_rad:index*.15,speed_radps:index*20},
  ]));
  const dt = 1/60;
  rig.advance(dt,0,0,true,{airframe:'vtol-octo-tiltrotor',rotors});
  for (let index=0;index<8;index++) {
    const hinge=model.getNode(spec.tilt.nodes[index].name).matrix;
    assert.ok(Math.abs(Math.atan2(hinge[6],hinge[5])-(Math.PI/2-index*.15))<1e-12);
    const prop=spec.nodes[index], matrix=model.getNode(prop.name).matrix;
    assert.ok(Math.abs(Math.atan2(matrix[8],matrix[0])-visibleRate(index*20,true)*dt*prop.turn)<1e-12);
  }
});

test('AMVLab tilt actuators stay on their horn pins under measured tilt, each at its own angle', () => {
  const spec = asset('amvlab_evtol').flight_visual.rotors, links = spec.tilt.links;
  assert.equal(links.length,8);
  const parts = links.flatMap(link=>[{name:link.barrel_node},{name:link.piston_node}]);
  const at = (model,name) => {const m=model.getNode(name).matrix;return [m[12],m[13],m[14]];};
  const seated = (model,tilts) => links.forEach((link,index) => {
    const ends = linkEndpoints(link,tilts[index]);
    const body = at(model,link.barrel_node), rod = at(model,link.piston_node);
    for (let k=0;k<3;k++) {
      assert.ok(Math.abs(body[k]-ends.fixed[k])<1e-9,`${link.id} trunnion`);
      assert.ok(Math.abs(rod[k]-ends.moving[k])<1e-9,`${link.id} rod eye`);
    }
  });
  const observed = tilts => ({airframe:'vtol-octo-tiltrotor',rotors:Object.fromEntries(tilts.map((tilt,index)=>[
    `Prop_${index+1}_actuator`,{tilt_actual_rad:tilt,speed_radps:0}]))});
  const model = fakeModel([...spec.tilt.nodes,...spec.nodes,...parts]);
  const rig = new RotorObservationPose(C,spec);
  rig.attach(model);
  for (const degrees of [0,45,90]) {
    const tilts = links.map((_,index)=>Math.max(0,degrees-index)*Math.PI/180);
    rig.advance(0,0,0,true,observed(tilts));
    seated(model,tilts);
  }
  // A paused replay that opens in cruise moves nothing on its first frame.
  const paused = fakeModel([...spec.tilt.nodes,...spec.nodes,...parts]), held = new RotorObservationPose(C,spec);
  held.attach(paused);held.tilt=Math.PI/2;
  held.advance(0,0,Math.PI/2,true,observed(links.map(()=>Math.PI/2)));
  seated(paused,links.map(()=>Math.PI/2));
});

test('a staged flight rig keeps one material from parked to full speed, while scenery stays lazy',()=>{
  const spec={nodes:[{name:'shaft',turn:-1,blade_node:'blade',blur_node:'disc',exposure_channel:0}]};
  for(const prepareExposure of [true,false]){
    const model=fakeModel(['shaft','blade','disc'].map(name=>({name})));
    const spin=new RotorObservationPose(C,spec);
    spin.attach(model,{prepareExposure});
    const cold=model.customShader;
    assert.equal(Boolean(cold),prepareExposure);
    if(cold)assert.equal(cold.uniforms.u_rotorExposure.value.x,0);
    assert.deepEqual(spin.stagingSweeps(),cold?[model.getNode('disc')]:[]);
    assert.equal(model.getNode('disc').show,false);
    spin.advance(0,220,0,true);
    const hot=model.customShader;
    if(prepareExposure)assert.equal(hot,cold);
    assert.deepEqual(spin.stagingSweeps(),[]);
    assert.equal(hot.uniforms.u_rotorExposure.value.x,1);
    spin.advance(.03,0,0,false);
    assert.equal(hot,model.customShader);
    assert.equal(hot.uniforms.u_rotorExposure.value.x,0);
    spin.detach();
    assert.equal(model.customShader,undefined);assert.ok(hot.destroyed);
  }
});

test('a rig given its shader before its first draw keeps that one shader when its rotors attach',()=>{
  const names=['shaft','blade','disc'],spec={nodes:[{name:'shaft',turn:-1,blade_node:'blade',blur_node:'disc',exposure_channel:0}]};
  const model=fakeModel(names.map(name=>({name})));
  let shader,given=0;
  Object.defineProperty(model,'customShader',{get:()=>shader,set(value){shader=value;given++;}});
  assert.equal(prepareRotorExposure(C,model,spec,new Set(['shaft','disc'])),false,'without the blade node there is no sweep to blend');
  assert.equal(prepareRotorExposure(C,model,spec,new Set(names)),true);
  assert.equal(prepareRotorExposure(C,model,spec,new Set(names)),false);
  assert.equal(given,1);
  const first=shader,spin=new RotorObservationPose(C,spec);
  spin.attach(model,{prepareExposure:true});spin.advance(0,220,0,true);
  assert.equal(given,1,'every further shader would build all draw commands again');
  assert.equal(first.uniforms.u_rotorExposure.value.x,1,'the rotors turn the uniforms of the shader the model came with');
  spin.detach();assert.equal(shader,undefined);assert.ok(first.destroyed);
  spin.attach(model,{prepareExposure:true});
  assert.ok(shader&&shader!==first&&!shader.destroyed,'attached again it is not left with the destroyed one');
});

test('KP2A transfers exposure continuously between blades and sweep across spool-up, slowdown and restart',()=>{
  const spec={nodes:[{name:'shaft',turn:-1,blade_node:'blade',blur_node:'disc',exposure_channel:0}]};
  const model=fakeModel(['shaft','blade','disc'].map(name=>({name})));
  const spin=new RotorSpin(C,spec);
  spin.attach(model);
  function appearance(speed,flying=true){
    spin.advance(0,speed,0,flying);
    const blade=model.getNode('blade').show,disc=model.getNode('disc').show;
    assert.ok(blade||disc,'a measured shaft must never lose both surfaces');
    const exposure=model.customShader?.uniforms.u_rotorExposure.value.x??Number(disc);
    assert.equal(blade,true,'pitched blade geometry survives full exposure when the disc is edge-on');
    assert.equal(disc,exposure>0);
    return exposure;
  }
  const ramp=Array.from({length:201},(_,speed)=>appearance(speed));
  assert.equal(ramp[0],0);assert.equal(ramp.at(-1),1);
  for(let i=1;i<ramp.length;i++){
    assert.ok(ramp[i]>=ramp[i-1]&&ramp[i]-ramp[i-1]<.025,`discontinuous at ${i} rad/s`);
  }
  assert.ok(ramp[30]>0&&ramp[60]>ramp[30]&&ramp[90]>ramp[60]&&ramp[125]>ramp[90]);
  for(const speed of [162,110,89,40,0,20,100])assert.equal(appearance(speed,false),ramp[speed]);
  assert.equal(appearance(NaN),0);
  const shader=model.customShader;spin.detach();
  assert.equal(model.getNode('blade').show,true);assert.equal(model.getNode('disc').show,false);
  assert.ok(shader.destroyed);assert.equal(model.customShader,undefined);
});

test('legacy scalar KP2A lift rotors coast into their authored stop angle',()=>{
  const spec={nodes:[{name:'rear',blade_node:'blade',blur_node:'disc',exposure_channel:0,stop_at_tilt_deg:85}]};
  const model=fakeModel(['rear','blade','disc'].map(name=>({name}))),spin=new RotorSpin(C,spec);
  spin.attach(model);
  const exposures=[72,80,82,84,85,90].map(angle=>{
    spin.advance(1/60,160,angle*Math.PI/180,true);
    return model.customShader.uniforms.u_rotorExposure.value.x;
  });
  assert.ok(exposures[0]>exposures[1]&&exposures[1]>exposures[2]&&exposures[2]>exposures[3]);
  assert.deepEqual(exposures.slice(-2),[0,0]);
});

test('native observations share one shader but keep independent optical exposure, including replay between samples',()=>{
  const nodes=asset('kp2a').flight_visual.rotors.nodes.map((n,i)=>({...n,exposure_channel:i}));
  const model=fakeModel(nodes.flatMap(n=>[n.name,n.blur_node,n.blade_node]).map(name=>({name})));
  const rig=new RotorObservationPose(C,{nodes});rig.attach(model);
  const ids=['Prop_FL_actuator','Prop_FR_actuator','Prop_RL_actuator','Prop_RR_actuator'];
  const make=speeds=>({airframe:'vtol-front-tiltrotor',rotors:Object.fromEntries(ids.map((id,i)=>[id,
    {speed_radps:speeds[i],tilt_actual_rad:i<2?1.4:0}]))});
  const from=make([0,20,60,80]),to=make([40,60,100,200]);
  rig.advance(0,0,0,true,from,to,.5);
  const shader=model.customShader;
  const weights=Object.values(shader?.uniforms.u_rotorExposure.value??{});
  assert.equal(weights.length,4);
  assert.ok(weights.every((v,i)=>v>0&&(!i||v>weights[i-1])));
  rig.advance(0,0,0,true,make([20,40,80,140]));
  assert.deepEqual(Object.values(shader.uniforms.u_rotorExposure.value),weights);
  rig.detach();assert.ok(shader.destroyed);
});

test('taxi-in and charge wind down a previously measured KP2A while missing airborne telemetry holds its pose',async()=>{
  const {FlightLayer}=await import('../../../visualization/web/flight_layer.js');
  const nodes=asset('kp2a').flight_visual.rotors.nodes;
  const model=fakeModel(nodes.flatMap(n=>[n.name,n.blur_node,n.blade_node]).map(name=>({name})));
  const rig=new RotorObservationPose(C,{nodes});rig.attach(model);
  const time={clock:()=>1016,spunAt:1000,rotors:rig};
  const ids=['Prop_FL_actuator','Prop_FR_actuator','Prop_RL_actuator','Prop_RR_actuator'];
  const native={kind:'air',actuator_observation:{airframe:'vtol-front-tiltrotor',
    rotors:ids.map((id,i)=>({id,speed_radps:110+i*10,tilt_actual_rad:i<2?.3:0}))}};
  const paint=sample=>FlightLayer.prototype.spinRotors.call(time,sample);
  paint(native);
  const weights=()=>Object.values(model.customShader.uniforms.u_rotorExposure.value);
  const landing=weights();paint({kind:'air',rotor_radps:0});assert.deepEqual(weights(),landing);
  paint({kind:'ground',stage:'gate_in',rotor_visual_radps:50,rotor_source:'ground-visual-indication'});
  assert.ok(weights().every((w,i)=>w>0&&w<landing[i]));
  paint({kind:'ground',stage:'charge',motor_state:'off',rotor_visual_radps:0});
  assert.deepEqual(weights(),[0,0,0,0]);
  assert.deepEqual(rig.groups.map(g=>g.pose.tilt),[.3,.3,0,0]);
  paint(native);assert.deepEqual(weights(),landing);
});

test('steady tilt uploads only turning props, not stationary ducts or held lift props',()=>{
  const spec={axis:'y',nodes:[{name:'active'},{name:'held',stop_at_tilt_deg:85}],
    tilt:{axis:'z',nodes:['active','held','duct']}};
  const model=fakeModel([{name:'active'},{name:'held'},{name:'duct'}]);
  const writes={active:0,held:0,duct:0};
  for(const [name,node] of model.nodes){let matrix=node.matrix;
    Object.defineProperty(node,'matrix',{get:()=>matrix,set(value){matrix=value;writes[name]++;}});}
  const spin=new RotorSpin(C,spec);spin.tilt=Math.PI/2;spin.attach(model);
  Object.keys(writes).forEach(name=>writes[name]=0);
  for(let frame=0;frame<120;frame++)spin.advance(1/60,300,Math.PI/2,true);
  assert.deepEqual(writes,{active:120,held:0,duct:0},'240 redundant hierarchy invalidations eliminated over 120 frames');
  spin.advance(0,0,Math.PI/4,true);
  assert.deepEqual(writes,{active:121,held:1,duct:1},'every part still follows measured tilt immediately');
});

test('a rig whose only propeller is held reports no changed GPU transform',()=>{
  const model=fakeModel([{name:'held'}]);
  const spin=new RotorSpin(C,{axis:'y',nodes:[{name:'held',stop_at_tilt_deg:85}]});
  spin.tilt=Math.PI/2;spin.attach(model);
  assert.equal(spin.advance(1/60,300,Math.PI/2,true),false);
  assert.equal(spin.advance(1/60,300,Math.PI/4,true),true);
});

test('X57 twelve inboard props start in fixed-wing and hold phase in VTOL',()=>{
 const spec=asset('x_57').flight_visual.rotors,small=spec.nodes.filter(n=>n.start_at_tilt_deg===85);
 assert.equal(small.length,12);assert.equal(spec.nodes.length,14);
 const model=fakeModel(spec.nodes),spin=new RotorSpin(C,spec);spin.attach(model);
 const snapshot=()=>small.map(n=>model.getNode(n.name).matrix.slice());const initial=snapshot();
 spin.advance(1/60,300,0,true);assert.deepEqual(snapshot(),initial);
 spin.advance(1/60,300,Math.PI/2,true);const cruise=snapshot();
 cruise.forEach((m,i)=>assert.notDeepEqual(m,initial[i]));
 spin.advance(1/60,300,0,true);assert.deepEqual(snapshot(),cruise);
 spin.advance(0,0,Math.PI/2,true);assert.deepEqual(snapshot(),cruise);
});

test('paused initial render attaches all flight rigs at VTOL without spinning; late load preserves seek tilt', async()=>{
  const {FlightLayer}=await import('../../../visualization/web/flight_layer.js');
  for(const id of ['kp2a','amvlab_evtol','joby_s4','x_57','projectairsim_airtaxi']){
    for(const tilt of [undefined,0,90]){
      let frame,requested=0;
      const mockC={...C,Cartesian2:class {constructor(x,y){this.x=x;this.y=y;}},PrimitiveCollection:class {}};
      const scene={primitives:{add:v=>v},preRender:{addEventListener:fn=>{frame=fn;return ()=>{};}},requestRender:()=>requested++};
      const layer=new FlightLayer(mockC,{entities:{},scene});
      layer.updateLabelLayout=()=>{};layer.updateControlSurfaces=()=>{};
      const meta=asset(id),spec=meta.flight_visual?.rotors??meta.rotors;
      const names=[...spec.nodes,...(spec.tilt?.nodes??[]).map(n=>typeof n==='string'?{name:n}:n)];
      const model=fakeModel(names);model.ready=false;
      layer.model=model;layer.rotorSpec=spec;layer.sample=tilt===undefined?null:{tilt_deg:tilt};
      frame();assert.equal(layer.rotors,null,'wait for model nodes');
      model.ready=true;frame();
      assert.ok(layer.rotors?.attached,id);
      assert.equal(layer.rotors.tilt,(tilt??0)*Math.PI/180);
      assert.equal(layer.rotors.angle,0,'no playback, no rotation');
      assert.equal(requested,1,'one follow-up frame flushes node transforms');
      const expectedModel=fakeModel(names),expected=new RotorSpin(C,spec);
      expected.tilt=(tilt??0)*Math.PI/180;expected.attach(expectedModel);
      for(const n of names)assert.deepEqual(model.getNode(n.name).matrix,expectedModel.getNode(n.name).matrix);
      for(let i=0;i<20;i++)frame();
      assert.equal(requested,1);assert.equal(layer.rotors.angle,0);
    }
  }
});

test('paused Joby replay loads its individual recorded hinge angles even before a playback frame', async()=>{
  const {FlightLayer}=await import('../../../visualization/web/flight_layer.js');
  const spec=asset('joby_s4').flight_visual.rotors;
  const model=fakeModel([...spec.nodes,...spec.tilt.nodes]);
  const angles=[.45,.50,.55,.60,-.67,-.73];
  const layer=Object.create(FlightLayer.prototype);
  Object.assign(layer,{C,model,rotorSpec:spec,onWarning:assert.fail,sample:{tilt_deg:10,actuator_observation:{
    airframe:'vtol-joby-tiltrotor',
    rotors:Object.fromEntries(angles.map((tilt_actual_rad,index)=>[
      `Prop_${index+1}_actuator`,{tilt_actual_rad,speed_radps:200},
    ])),
  }}});
  model.ready=true;
  assert.equal(layer.attachRotors(),12);
  for(const [i,part] of spec.tilt.nodes.entries()) {
    const matrix=model.getNode(part.name).matrix;
    assert.ok(Math.abs(Math.atan2(matrix[6],matrix[5])+Math.abs(angles[i]))<1e-12,`${part.name} swings forward`);
  }
  assert.equal(layer.rotors.angle,0);
});

test('a change of exterior carries every measured shaft through a paused frame',()=>{
 const spec=asset('kp2a').flight_visual.rotors;
 const observation={airframe:'vtol-front-tiltrotor',rotors:['FL','FR','RL','RR'].map((code,i)=>({
   id:'Prop_'+code+'_actuator',speed_radps:[90,160,80,220][i],tilt_actual_rad:.5+i*.1}))};
 const make=()=>{
   const s=new RotorObservationPose(C,spec);
   s.attach(fakeModel([...spec.nodes,...spec.tilt.nodes]));
   return s;
 };
 const old=make();old.advance(.035,0,0,true,observation);
 const target=old.groups.map(g=>[g.id,g.pose.angle,g.pose.tilt]);
 assert.equal(new Set(target.map(g=>g[1])).size,4);
 const previous=old.displayAngles();old.detach();
 const next=make();next.resumeAngles(previous);next.advance(0,0,0,true,observation);
 assert.deepEqual(next.groups.map(g=>[g.id,g.pose.angle,g.pose.tilt]),target);
 assert.ok(next.groups.every(g=>g.pose.parts.some(p=>p.turn && p.angle===g.pose.angle)));
});

test('optical rotors follow low-speed telemetry and cannot alias backwards after a stall',async()=>{
  const {rotorExposure,shutterCoverage}=await import('../../../visualization/web/rotor_spin.js');
  const spec={nodes:[{name:'shaft',turn:1,blade_node:'blade',blur_node:'disc',exposure_channel:0}]};
  const model=fakeModel(['shaft','blade','disc','KP2A_cabin_precision_trim'].map(name=>({name})));
  const spin=new RotorObservationPose(C,spec);
  spin.attach(model,{prepareExposure:true,scene:{}});
  assert.ok(model.customShader.uniforms.u_kp2Panel);
  spin.advance(1/60,1,0,false);
  assert.ok(Math.abs(spin.angle-1/60)<.0004);
  const start=spin.angle;
  spin.advance(1,600,0,false);
  assert.ok(spin.angle>start && spin.angle-start<Math.PI/5);
  assert.equal(rotorExposure(NaN),0);
  for(const aperture of [.03,.12,.28]){
    for(const speed of [10,40,85,110,145,380]){
      const e=rotorExposure(speed);
      let sum=0;
      for(let i=0;i<2048;i++){
        const a=shutterCoverage(i/2048,aperture,e);
        assert.ok(a>=0 && a<=1);
        sum+=a;
      }
      assert.ok(Math.abs(sum/2048-aperture)<1.e-4,'blur must preserve the mean optical coverage');
    }
  }
  const e=rotorExposure(48);
  assert.ok(shutterCoverage(.13,.1,e)>shutterCoverage(-.13,.1,e),'the sweep trails the real direction');
  spin.detach();
});

test('seeking a KP2A from cruise to a recorded zero-tilt departure cannot leave the nacelles in cruise',async()=>{
  const {FlightLayer}=await import('../../../visualization/web/flight_layer.js');
  const spec=asset('kp2a').flight_visual.rotors;
  const model=fakeModel(spec.nodes.flatMap(n=>[n.name,n.blur_node,n.blade_node]).map(name=>({name})));
  const rig=new RotorObservationPose(C,spec);rig.attach(model);
  const ids=['Prop_FL_actuator','Prop_FR_actuator','Prop_RL_actuator','Prop_RR_actuator'];
  const state={rotors:rig,clock:()=>1600,spunAt:1500};
  const paint=sample=>FlightLayer.prototype.spinRotors.call(state,sample);
  paint({kind:'air',stage:'cruise',actuator_observation:{airframe:'vtol-front-tiltrotor',
    rotors:ids.map((id,i)=>({id,speed_radps:i<2?180:0,tilt_actual_rad:i<2?Math.PI/2:0}))}});
  const tilt=()=>rig.groups.map(g=>g.pose.tilt);
  assert.deepEqual(tilt(),[Math.PI/2,Math.PI/2,0,0]);
  const angle=rig.groups[0].pose.angle;
  paint({kind:'ground',stage:'gate_out',tilt_deg:0,rotor_visual_radps:0});
  assert.deepEqual(tilt(),[0,0,0,0]);
  assert.equal(rig.groups[0].pose.angle,angle);
  assert.deepEqual(Object.values(model.customShader.uniforms.u_rotorExposure.value),[0,0,0,0]);
});

test('KP-2 shadow depth uses transmissive glass and measured blade coverage without shading rain twice',async()=>{
 const {detailedRotorShader}=await import('../../../visualization/web/rotor_spin.js');
 const mask=detailedRotorShader.split('#ifdef SHADOW_MAP')[1]?.split('#else')[0];
 assert.ok(mask);
 assert.match(mask,/gl_FragCoord\.xy/);
 assert.match(mask,/u_rotorExposure\[rotor\]/);
 assert.match(mask,/material\.alpha/);
 assert.match(mask,/tag\.y\s*<\s*0\./);
 assert.doesNotMatch(mask,/applyKp2Finish|kp2Environment|u_kp2Sky|czm_viewerPositionWC/);
 assert.match(detailedRotorShader.split('#else')[1],/applyKp2Finish/);
});

test('a full running disc retains the handed shutter trail and the area of each narrow chord',async()=>{
 const {rotorExposure,shutterCoverage}=await import('../../../visualization/web/rotor_spin.js');
 for(const blades of [2,5]){
  for(const speed of [133*5/blades,410*5/blades]){
   const exposure=rotorExposure(speed,blades);
   const f=x=>shutterCoverage(x,.086,exposure);
   const a=Array.from({length:2048},(_,j)=>f(j/2048));
   assert.ok(Math.max(...a)-Math.min(...a)>.06,'the sweep must not turn into an invisible flat disc');
   assert.ok(f(.27)>f(-.27)+.03);
   assert.ok(Math.abs(a.reduce((s,x)=>s+x,0)/a.length-.086)<1.e-5);
   assert.ok(Math.abs(f(.00001)-f(.99999))<.002);
  }
 }
});

test('every translated three by three shadow filter sees the same amount of tinted glass or running blade',async()=>{
 const {detailedRotorShader}=await import('../../../visualization/web/rotor_spin.js');
 const mask=detailedRotorShader.split('#ifdef SHADOW_MAP')[1]?.split('#else')[0];
 const order=mask?.match(/kp2MaskOrder\s*=\s*mat3\(([^)]+)\)/)?.[1].split(',').map(Number);
 assert.equal(order?.length,9);
 assert.match(mask,/mod\(floor\(gl_FragCoord\.xy\),3\.\)/);
 assert.match(mask,/kp2MaskOrder\[cell\.x\]\[cell\.y\]\+\.5\)\/9\./);
 for(let n=0;n<=100;n++){
   const coverage=n/100;
   for(let x=0;x<3;x++)for(let y=0;y<3;y++){
     let count=0;
     for(let i=x;i<x+3;i++)for(let j=y;j<y+3;j++){
       count+=Number(coverage >= (order[(i%3)*3+(j%3)]+.5)/9);
     }
     assert.equal(count,Math.round(9*coverage));
   }
 }
});

test('blades that stand are drawn once with the airframe, and as before when they turn, cast a shadow, fade or carry their sweep', () => {
  const Pass = {OPAQUE: 3, TRANSLUCENT: 9}, cache = new Map();
  const engine = {Pass, clone: state => structuredClone(state), RenderState: {fromCache: state => {
    const key = JSON.stringify(state); if (!cache.has(key)) cache.set(key, state); return cache.get(key);}}};
  const swept = {depthMask: false, blending: {enabled: true}, cull: {enabled: false}};
  const drawn = (shadows = 0) => ({_shadows: shadows, _command: {pass: Pass.TRANSLUCENT, renderState: swept}});
  const node = draw => ({_runtimeNode: {runtimePrimitives: draw ? [{drawCommand: draw}] : []}});
  const model = {}, draw = drawn(), blade = node(draw), blades = new StandingBlades(engine, model, blade, node(drawn()));
  assert.equal(blades.set(true), true); assert.equal(blades.set(true), false, 'once');
  assert.equal(draw._command.pass, Pass.OPAQUE);
  assert.deepEqual(draw._command.renderState, {depthMask: true, blending: {enabled: false}, cull: {enabled: false}});
  assert.equal(swept.depthMask, false, 'the state other parts share stays as it is');
  assert.equal(blades.set(false), true); assert.equal(draw._command.pass, Pass.TRANSLUCENT); assert.equal(draw._command.renderState, swept);
  // Built anew by Cesium while it stood.
  blades.set(true); const anew = blade._runtimeNode.runtimePrimitives[0].drawCommand = drawn();
  assert.equal(blades.set(true), true); assert.equal(anew._command.pass, Pass.OPAQUE);
  model.color = {alpha: .4}; blades.set(true); assert.equal(anew._command.pass, Pass.TRANSLUCENT, 'fading');
  model.color = undefined; anew._shadows = 1; blades.set(true); assert.equal(anew._command.pass, Pass.TRANSLUCENT, 'its own shadow');
  const own = drawn(); assert.equal(new StandingBlades(engine, {}, node(own), node(null)).set(true), false, 'the sweep is in the same mesh');
  assert.equal(own._command.pass, Pass.TRANSLUCENT);
  assert.equal(new StandingBlades({}, {}, node(drawn()), node(drawn())).set(true), false, 'another engine');
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RotorWash, sceneAir, diskWash, drawnWash, updateRotorWash, washPoint, windNed} from '../../../visualization/web/rotor_wash.js';

const rotor = {hub_body_m:[.45, .4, -.05], hub_agl_m:.45, radius_m:.2, thrust_n:30, ground_gain:1.01};
const sample = {time_s:4, heading_deg:90, roll_deg:0, pitch_deg:0, north_mps:0, east_mps:0,
  vdt:{drives:[rotor], wind:{ned_mps:[0, 5, 0], from_deg:270, speed_mps:5},
       aero:{rho_kg_m3:1.225}, tilt_from_vertical_deg:[0,0]}};

test('actual wind and simulation time drive the scene even in pause and fast replay', () => {
  const calm = {speed_mps:0, from_deg:0};
  assert.deepEqual(sceneAir(sample, calm, 8000), {seconds:4, wind:sample.vdt.wind});
  assert.deepEqual(sceneAir({...sample,paused:true}, calm, 12000), sceneAir(sample, calm, 8000));
  assert.deepEqual(sceneAir({}, calm, 2000), {seconds:2, wind:calm});
});

test('a rotor projects its own footprint and the gust advects the wake downwind', () => {
  const disk = diskWash(sample, 0);
  assert.ok(Math.abs(disk.north + .4) < 1e-8 && disk.east > .45);
  const a = washPoint(disk, 0, .1), b = washPoint(disk, 0, .8);
  assert.ok(b[0] > a[0] && b[1] > a[1]);
  assert.ok(disk.speed > 0);
  assert.equal(diskWash({...sample,vdt:{...sample.vdt, tilt_from_vertical_deg:[0,90]}}, 0), null);
  for (const changes of [{hub_agl_m:7}, {thrust_n:0}, {thrust_n:NaN}, {radius_m:0}, {hub_body_m:null}]) {
    assert.equal(diskWash({...sample, vdt:{...sample.vdt,drives:[{...rotor,...changes}]}},0),null);
  }
  assert.equal(diskWash({}, 0), null);
});

// A drawn aircraft standing with its nose north on a world whose x is east, y north and z up.
function drawn(count, {radius = 1, high = 3, smear = 1, down = false} = {}) {
  const names = Array.from({length: count}, (_, i) => 'Prop_' + (i + 1));
  const at = i => [1,0,0,0, ...(down ? [0,0,-1,0, 0,1,0,0] : [0,0,1,0, 0,-1,0,0]), i % 2 ? 2 : -2, 1 - i, high, 1];   // shaft (+Y of the node) up
  const value = {x: smear, y: smear, z: smear, w: smear}, more = Array(16).fill(smear);
  const model = {ready: true, show: true, sceneGraph: {computedModelMatrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]},
    customShader: {uniforms: {u_rotorExposure: {value}, u_rotorExposureWide: {value: more}}},
    getNode: name => name.startsWith('Sweep_') ? {_runtimeNode: {runtimePrimitives: [{boundingSphere: {radius: radius * Math.SQRT2}}]}}
      : {_runtimeNode: {computedTransform: at(names.indexOf(name))}}};
  const nodes = names.map((name, i) => ({name, axis: 'y', blur_node: 'Sweep_' + (i + 1), exposure_channel: i}));
  return {model, record: {nodes}, rotors: {spinning: nodes}, position: {x: 0, y: 0, z: 0},
    east: {x: 1, y: 0, z: 0}, north: {x: 0, y: 1, z: 0}, up: {x: 0, y: 0, z: 1}, height: 0, wind: [0, 0, 0]};
}
const C = {
  Matrix4: class {
    static multiply(a, b, r) {
      const out = [];
      for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) out[c*4+i] = [0, 1, 2, 3].reduce((sum, k) => sum + a[k*4+i]*b[c*4+k], 0);
      return Object.assign(r, out);
    }
  },
  Color: class {constructor(r, g, b, alpha) {this.alpha = alpha;}},
  Material: {fromType: (_, {color}) => ({uniforms: {color}, destroy() {}})},
  PolylineCollection: class {add(line) {return line;}},
};

test('every rotor of a drawn aircraft blows at the pad under it, whatever their number', () => {
  for (const count of [2, 6, 8, 18]) {
    const disks = drawnWash(C, drawn(count));
    assert.equal(disks.length, count);
    assert.ok(disks.every(disk => disk.visibility > .3 && disk.r > .99 && disk.r < 1.01));
    assert.ok(Math.abs(disks[0].east + 2) < 1e-9 && Math.abs(disks[0].north - 1) < 1e-9);
  }
  assert.deepEqual(drawnWash(C, drawn(4, {down: true})), drawnWash(C, drawn(4)), 'a shaft drawn pointing down its pylon blows down too');
  assert.ok(drawnWash(C, drawn(4, {smear: 0})).every(disk => disk === null), 'a stopped rotor moves no air');
  assert.ok(drawnWash(C, drawn(4, {high: 9})).every(disk => disk === null), 'nor does one far above the pad');
  const carried = drawnWash(C, {...drawn(4), carried: name => name === 'Prop_2' ? 4000 : 0});
  assert.deepEqual(carried.map(Boolean), [false, true, false, false], 'the load the flight gives is used, rotor by rotor');
});

test('the wash costs the same few lines for four rotors and for eighteen, and stands still with the flight', () => {
  const scene = {primitives: {add: item => item, remove() {}}};
  const place = (n, e, z) => [n, e, z];
  const seen = count => {
    const wash = new RotorWash(C, scene), disks = drawnWash(C, drawn(count));
    wash.update(disks, 100000, place);
    return {wash, disks, shown: wash.lines.filter(line => line.show !== false).length};
  };
  assert.equal(seen(4).shown, 48);
  assert.ok(seen(18).shown <= 48 && seen(18).shown >= 36);
  const {wash, disks} = seen(4), first = JSON.stringify(wash.lines[0].positions);
  wash.update(disks, 100000, place);
  assert.equal(JSON.stringify(wash.lines[0].positions), first, 'paused');
  wash.update(disks, 100000.1, place);
  assert.notEqual(JSON.stringify(wash.lines[0].positions), first);
  wash.update(null, 100000.2, place);
  assert.ok(wash.lines.every(line => !line.show));
});

test('the ground plume sees the speed of the corresponding physical shaft, even in a reordered record',()=>{
  const rig=drawn(2);
  rig.record.electric=true;
  const observation={rotors:[{id:'Prop_2',thrust_n:1600,speed_radps:89},{id:'Prop_1',thrust_n:600,speed_radps:57}]};
  const disks=drawnWash(C,{...rig,observation});
  assert.deepEqual(disks.map(d=>d.radps),[57,89]);
  assert.ok(disks[0].speed<disks[1].speed);
});

test('the wind is read from every screen as the way the air goes', () => {
  assert.deepEqual(windNed([3, -2]), [-2, 3, 0]);
  assert.ok(windNed({speed_mps: 5, from_deg: 270}).every((v, i) => Math.abs(v - [0, 5, 0][i]) < 1e-9));
  assert.deepEqual(windNed({ned_mps: [1, 2, 3], speed_mps: 9, from_deg: 0}), [1, 2, 3]);
  assert.deepEqual(windNed(undefined), [0, 0, 0]);
});

test('the realistic plume replaces most streamline geometry and leaves subdued highlights',()=>{
  const scene={primitives:{add:item=>item},aerodtAtmosphere:{active:true}};
  const wash=new RotorWash(C,scene),disks=drawnWash(C,drawn(4)),place=(n,e,z)=>[n,e,z];
  wash.update(disks,100,place);
  assert.equal(wash.lines.length,16);
  assert.ok(wash.lines.every(line=>line.material.uniforms.color.alpha<.07));
  scene.aerodtAtmosphere.active=false;
  wash.update(disks,100.1,place);
  assert.equal(wash.lines.length,48);
  assert.ok(wash.lines.some(line=>line.material.uniforms.color.alpha>.10));
});

test('the map draws the wash only by a detailed deck, never from the seat, in space or without a deck', () => {
  let said;
  const wash = {update(disks) {said = disks;}, travel: () => ({north_mps: 0, east_mps: 0})};
  const craft = drawn(4), rig = {model: Object.assign(craft.model, {modelMatrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]}), rotors: craft.rotors, sample: {time_s: 5}};
  const at = class {constructor() {Object.assign(this, {x: 0, y: 0, z: 0});}};
  const C3 = {...C, Cartesian3: at, Matrix4: Object.assign(C.Matrix4, {getTranslation: (m, p) => Object.assign(p, {x: m[12], y: m[13], z: m[14]}),
    multiplyByPoint: (m, p, r) => Object.assign(r, p)}), Transforms: {eastNorthUpToFixedFrame: () => [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]}};
  const ready = new Map([['a', {deck: {ready: true}, worldToDeck: [], turn: {cos: 1, sin: 0}, painted: {origin_m: [-40, -40], width_m: 80, depth_m: 80}}]]);
  const globe = {C: C3, rotorWash: wash, vertiportLayer: {pilotDetail: {ready}}, cockpit: {}, spaceScene: {}, is2D: () => false};
  updateRotorWash(globe, rig);
  assert.equal(said.filter(Boolean).length, 4);
  for (const change of [{cockpit: {active: true}}, {spaceScene: {active: true}}, {is2D: () => true}, {vertiportLayer: {pilotDetail: {ready: new Map()}}}]) {
    updateRotorWash({...globe, ...change}, rig);
    assert.equal(said, null);
  }
  updateRotorWash(globe, {rotors: craft.rotors});
  assert.equal(said, null);
  updateRotorWash({...globe, rotorWash: null}, rig);
});

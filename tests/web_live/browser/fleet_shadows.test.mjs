import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deckSides, FleetShadows, mapShare, OUTLINES, rayShare, writeEdges} from '../../../visualization/web/fleet_shadows.js';
import {DECK_EDGES} from '../../../visualization/web/drone_shadow.js';
import {VertiportPilotDetail} from '../../../visualization/web/vertiport_pilot_detail.js';

// What the aircraft nobody follows put on their deck: the outline in the sun and the dark under the airframe.

const square = [[-30, -20], [30, -20], [30, 20], [-30, 20]];
class M {constructor() {this.fill();} fill() {for (let i = 0; i < 16; i++) this[i] = i % 5 ? 0 : 1;}}
const C = {
  Cartesian3: class {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});} static distance(a, b) {return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);}},
  Matrix4: Object.assign(M, {
    getTranslation: (m, out) => Object.assign(out, {x: m[12], y: m[13], z: m[14]}),
    inverseTransformation: (m, out) => {out[12] = -m[12]; out[13] = -m[13]; out[14] = -m[14]; return out;},
    multiplyByPoint: (m, p, out) => Object.assign(out, {x: p.x + m[12], y: p.y + m[13], z: p.z + m[14]}),
    multiplyTransformation: (a, b, out) => {for (let i = 0; i < 16; i++) out[i] = b[i]; for (const k of [12, 13, 14]) out[k] = a[k] + b[k]; return out;},
  }),
  Transforms: {eastNorthUpToFixedFrame: at => Object.assign(new M(), {12: at.x, 13: at.y, 14: at.z})},
};
C.Matrix4.UNIT = null;
const mask = {size: 4, pixels: null, extentM: 1.4, centreM: [0, 0], heightM: .1, softerM: [.02, .06]};
const parked = (id, x, y, z = 0) => {
  const modelMatrix = Object.assign(new M(), {12: x, 13: y, 14: z});
  return {entity: {entity_id: id, kind: 'uam'}, lod: 'model', assetId: 'kp2a', rotorSpec: {axis: 'y', nodes: [{name: 'R1'}]}, model: {show: true, ready: true, scale: 14, modelMatrix}};
};
const noon = {light: {vector: [.3, -.3, .9], direct: 1}, tones: {daylight: 1}};
function stage(limit = OUTLINES) {
  const made = [], asked = [];
  const viewer = {camera: {positionWC: {x: 0, y: -80, z: 40}}, scene: {primitives: {add() {}}, shadowMap: {enabled: false}, requestRender() {}}};
  const make = () => {const one = {shown: null, masks: 0, setMask() {this.masks++;}, place(m, level, dark) {this.shown = {m: [...Array(16).keys()].map(i => m[i]), level, dark};}, hide() {this.shown = null;}, destroy() {this.gone = true;}}; made.push(one); return one;};
  const shadows = new FleetShadows(C, viewer, {limit, make, prepare: request => {asked.push(request); return mask;}});
  const centre = new C.Cartesian3(0, 0, 0);
  const contacts = [], detail = {ready: new Map([['vp', {}]]), contacts: list => contacts.push(list), records: new Map([['vp', {top: 0, centre, record: {layout: {platform: {corners_m: square}}}}]])};
  const draw = async (items, now, more = {}) => {
    const step = {items, detail, air: noon, assets: () => ({flight_visual: {distant_uri: '/far.glb'}}), sizeOf: () => 14, now, ...more};
    shadows.update(step); await new Promise(setImmediate); shadows.update(step);
  };
  return {shadows, made, asked, contacts, detail, viewer, draw, dark: () => made.filter(one => one.shown)};
}

test('a parked aircraft near the camera casts its outline onto its deck, from one read of its light exterior', async () => {
  const s = stage();
  await s.draw([parked('a', 5, 5), parked('b', -12, 0)], 1000);
  assert.equal(s.asked.length, 1); assert.equal(s.asked[0].url, '/far.glb');
  assert.deepEqual(s.asked[0].propellers, [{node: 'R1', axis: [0, 1, 0]}]);
  assert.equal(s.dark().length, 2);
  assert.ok(s.dark().every(one => one.shown.dark > .4 && Math.abs(Math.hypot(...one.shown.m.slice(0, 2)) - 1.4 * 14) < .5));
});

test('a tilting rotor is in the outline as it stands in the hover', async () => {
  const s = stage(), one = parked('a', 0, 0);
  one.rotorSpec.tilt = {axis: 'z', nodes: ['R0', {name: 'R1', offset_deg: 90}, {name: 'R2', axis: 'x', offset_deg: 0}]};
  await s.draw([one], 1000);
  assert.deepEqual(s.asked[0].turns, {R1: {axis: [0, 0, 1], deg: 90}});
});

test('the outline lies as the aircraft stands: up the picture is its nose, across it is its right', async () => {
  const s = stage(), one = parked('a', 0, 0);   // nose along +x, as the files of the map have it; +z of the file is its right
  await s.draw([one], 1000);
  const {m} = s.dark()[0].shown, side = 1.4 * 14;
  assert.ok(Math.abs(m[0]) < 1e-9 && Math.abs(m[1] + side) < 1e-6, 'across the picture');
  assert.ok(Math.abs(m[4] - side) < 1e-6 && Math.abs(m[5]) < 1e-9, 'up the picture');
});

test('the number is bounded, the nearest win, and a shadow object keeps the picture of its type', async () => {
  const s = stage(), all = Array.from({length: 11}, (_, i) => parked('p' + i, 0, -19 + i * 3.5));
  await s.draw(all, 1000);
  assert.equal(s.dark().length, OUTLINES);
  assert.ok(Math.max(...s.dark().map(one => one.shown.m[13])) < 5, 'those on the camera side');
  for (let k = 1; k < 20; k++) await s.draw(all, 1000 + k * 300);
  assert.ok(s.made.length === OUTLINES && s.made.every(one => one.masks === 1), 'no picture is made twice');
});

test('never a second shade: none for an aircraft the shadow map covers, and the outline takes over as the map fades', async () => {
  const s = stage();
  s.viewer.scene.shadowMap = {enabled: true, maximumDistance: 126, darkness: .68};
  await s.draw([parked('a', 0, 0)], 1000);
  assert.equal(s.dark().length, 0);
  s.viewer.scene.shadowMap.darkness = .84;
  await s.draw([parked('a', 0, 0)], 2000);
  assert.ok(Math.abs(s.dark()[0].shown.dark - .24) < .03, 'half and half');
  assert.equal(mapShare({enabled: true, maximumDistance: 126, darkness: .68}, 200, 14, 1), 0, 'past its reach');
  assert.equal(mapShare({enabled: false, darkness: 0}, 10, 14, 1), 0);
});

test('where the city pass casts its short rays the outline gives way, once, while they are faint', async () => {
  const sun = {...noon, sunDisc: 1};
  assert.equal(rayShare(sun, 30), 0); assert.equal(rayShare(sun, 42), 0); assert.ok(rayShare(sun, 49) > .4 && rayShare(sun, 49) < .6); assert.equal(rayShare(sun, 56), 1);
  assert.equal(rayShare({...sun, light: {vector: [0, 0, .05]}}, 200), 0, 'none with the sun on the horizon');
  assert.equal(rayShare({...sun, sunDisc: 0}, 200), 0, 'none under cloud and at night');
  const shader = readFileSync(new URL('../../../visualization/web/night_street_shader.js', import.meta.url), 'utf8');
  assert.match(shader, /smoothstep\(\.09,\.48,facing\)\*u_sun\.x\*smoothstep\(32\.,92\.,d\)\*\(1\.-smoothstep\(760\.,1920\.,d\)\)/);
  const s = stage();
  await s.draw([parked('a', 0, 40)], 1000, {air: sun, rays: true});
  assert.equal(s.dark().length, 0, '126 m off');
  await s.draw([parked('a', 0, 40)], 2000, {air: sun});
  assert.equal(s.dark().length, 1, 'whole where the pass does not draw');
  const eye = s.viewer.camera.positionWC, [y, z] = [eye.y, eye.z];
  const from = async (away, now) => {eye.y = -away * .8; eye.z = away * .6; await s.draw([parked('a', 0, 0)], now, {air: sun, rays: true}); return s.dark()[0]?.shown.dark ?? 0;};
  const [near, between, far] = [await from(35, 3000), await from(49, 4000), await from(60, 5000)];
  assert.ok(near > between && between > .1 && far === 0, 'whole near by, in part between, none beyond');
  Object.assign(eye, {y, z});
});

test('nothing in the air above the deck, beside it, with no sun in the picture, or on a handheld page', async () => {
  const s = stage();
  await s.draw([parked('high', 0, 0, 90), parked('beside', 200, 0)], 1000);
  assert.equal(s.dark().length, 0);
  await s.draw([parked('a', 0, 0)], 2000, {air: null});
  assert.equal(s.dark().length, 0);
  assert.equal(s.contacts.at(-1).length, 1, 'the dark under the wheels needs no sun');
  const phone = stage(0);
  await phone.draw([parked('a', 0, 0)], 1000);
  assert.equal(phone.made.length, 0); assert.equal(phone.asked.length, 0);
});

test('hidden with the map, and gone with it', async () => {
  const s = stage();
  await s.draw([parked('a', 0, 0)], 1000);
  assert.equal(s.dark().length, 1);
  s.shadows.update({items: [], detail: s.detail, shown: false});
  assert.equal(s.dark().length, 0); assert.deepEqual(s.contacts.at(-1), []);
  s.shadows.destroy(); assert.ok(s.made.every(one => one.gone));
});

test('the outline ends at the deck\'s edge: metres to every side, in the picture\'s own coordinates', () => {
  const sides = deckSides([...square, [0, 20]]);
  assert.equal(sides.length, 4, 'a corner on a straight side is none');
  const u = Object.fromEntries(DECK_EDGES.map(key => [key, {}])), a = DECK_EDGES.map(key => u[key]), m = Object.assign(new M(), {0: 10, 5: 10, 12: 25, 13: 0});
  writeEdges(sides, m, u);
  const inside = (s, t) => Math.min(...[0, 1, 2, 3].map(k => a[k].x * (s - .5) + a[k].y * (t - .5) + a[k].z));
  assert.ok(Math.abs(inside(.5, .5) - 5) < 1e-6, 'five metres from the east side');
  assert.ok(Math.abs(inside(1, .5)) < 1e-6);
  assert.deepEqual(a.map(edge => edge.w), [1, 1, 1, 1, 0, 0, 0, 0]);
  const round = Array.from({length: 24}, (_, i) => [Math.cos(i * Math.PI / 12) * 30, Math.sin(i * Math.PI / 12) * 30]);
  assert.equal(deckSides(round).length, 8);
});

test('the dark under up to eight standing aircraft is part of the deck\'s drawing', () => {
  const parked = Array.from({length: 8}, () => ({x: 0, y: 0, z: 0, w: 0})), uniforms = Object.fromEntries(parked.map((v, i) => ['parked' + i, v])), pose = (x, z = 0) => ({x, y: 0, z});
  const K = {Cartesian3: {UNIT_X: {}}, Matrix4: {getTranslation: (p, out) => Object.assign(out, p), multiplyByPoint: (_m, p, out) => Object.assign(out, p),
    multiplyByPointAsVector: (_m, p, out) => Object.assign(out, p === K.Cartesian3.UNIT_X ? {x: 0, y: 1, z: 0} : p)}};
  const d = new VertiportPilotDetail(K, {}, () => {});
  d.ready.set('vp', {deck: {appearance: {material: {uniforms}}}, painted: {origin_m: [-60, -40], width_m: 120, depth_m: 80}, local: {}, forward: {}, turn: {sin: 0, cos: 1}});
  const one = (x, z) => ({span: 12, model: {modelMatrix: pose(x, z), ready: true, show: true}});
  d.contacts([one(500), one(0, 9), ...Array.from({length: 10}, (_, i) => one(i * 5))]);
  const w = parked.map(v => v.w);
  assert.equal(w.filter(v => v > 0).length, 8);
  assert.ok(w.every(v => Math.floor(v) === 120 && Math.abs(v % 1 - .9) < 1e-9), 'span and strength in one number');
  assert.equal(parked[0].x, 60); assert.equal(parked[0].z, Math.PI / 2);
  d.contacts([]);
  assert.ok(parked.every(v => v.w === 0));
});

// Rendering stopped on the second shadow when these were lists (2026-12-30): Cesium merges the fabric of a type it has
// seen with a plain-object copy, and an array comes back as an object it has no GLSL type for.
test('no uniform of the two fabrics is a list', () => {
  for (const name of ['drone_shadow', 'vertiport_pilot_detail']) {
    const source = readFileSync(new URL(`../../../visualization/web/${name}.js`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /uniforms:\s*\{[^;]*new Array\(16\)/);
  }
});

test('the map feeds it once a frame, after the camera of the frame is settled', () => {
  const globe = readFileSync(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');
  assert.equal(globe.match(/updateFleetShadows\(this,now\)/g).length, 1);
  assert.ok(globe.indexOf('updateFleetShadows(this,now)') > globe.indexOf('this.glideCamera(now);'));
  assert.match(globe, /new FleetShadows\(C,v,\{limit:this\.handheld\?0:OUTLINES\}\)/);
});

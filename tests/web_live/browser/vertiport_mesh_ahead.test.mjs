import test from 'node:test';
import assert from 'node:assert/strict';
import {MeshAhead} from '../../../visualization/web/vertiport_mesh_ahead.js';
import {CORNER_BYTES, SolidMesh, packCorners} from '../../../visualization/web/vertiport_solid.js';
import {baseSource, deckKitOf} from '../../../visualization/web/vertiport_building.js';
import {BaseStructures, packTiers} from '../../../visualization/web/vertiport_base.js';
import {packKit} from '../../../visualization/web/vertiport_deck_kit.js';
import {awaitSigns, keepSigns, signsAwaited, signsOf} from '../../../visualization/web/vertiport_signs.js';

// The meshes of a vertiport, made beside the frame and put on the graphics card as they come (vertiport_solid.js).
const layout = {schema_version: 2, pattern: 'row', frame: {latitude: 37.5, longitude: 127, altitude_m: null, heading_deg: 20},
  dimensions: {vehicle_d_m: 12, fato_radius_m: 9, gate_radius_m: 7.2, taxiway_width_m: 8.4, charger_size_m: 2.4, charger_height_m: 2.6},
  platform: {corners_m: [[-60, -40], [60, -40], [60, 40], [-60, 40]], height_m: 20, size_m: [120, 80]},
  fatos: [{id: 'F1', role: 'arrival', center_m: [-35, 0], radius_m: 9}], gates: [{id: 'G1', center_m: [20, 0], radius_m: 7.2}],
  chargers: [{id: 'C1', center_m: [20, 14]}], edges: [], boarding_points: []};
class Hand {
  constructor() {this.asked = [];}
  postMessage(job) {this.asked.push(job);}
  terminate() {this.stopped = true;}
  gives(made) {this.onmessage({data: {made}});}
}
const shop = (extra = {}) => {const hands = []; return {hands, ahead: new MeshAhead({able: true, create: () => {const one = new Hand(); hands.push(one); return one;}, setTimer: () => 0, clearTimer: () => {}, ...extra})};};

test('one mesh at a time, the sooner one before those that wait, and none for a wish that was dropped', () => {
  const {hands, ahead} = shop(), got = [];
  ahead.ask('a', made => got.push(['a', made])); const b = ahead.ask('b', made => got.push(['b', made]));
  ahead.ask('c', made => got.push(['c', made])); ahead.ask('d', made => got.push(['d', made]), {sooner: true});
  assert.deepEqual([hands.length, hands[0].asked, ahead.busy], [1, ['a'], 4]);
  b.drop(); hands[0].gives(1); hands[0].gives(2); hands[0].gives(3);
  assert.deepEqual(got, [['a', 1], ['d', 2], ['c', 3]]);
  assert.equal(ahead.busy, 0);
  ahead.destroy(); assert.equal(hands[0].stopped, true);
});

test('where the worker fails, everything asked for is handed back to be made in the page', t => {
  t.mock.method(console, 'warn', () => {});
  const {hands, ahead} = shop(), got = [];
  ahead.ask('a', made => got.push(made)); ahead.ask('b', made => got.push(made));
  hands[0].onmessage({data: {error: 'no memory'}});
  assert.deepEqual([got, ahead.able, hands[0].stopped], [[undefined, undefined], false, true]);
  ahead.ask('c', made => got.push(made));
  assert.equal(got.length, 3, 'and later ones at once');
});

test('a job goes to the worker as plain data and comes back as the mesh the page would have made', () => {
  const ground = {drop: 6, rim: null, taken: null, lean: false}, source = baseSource(layout, false, ground), job = structuredClone(source.build.job);
  assert.equal(job.part, 'building');
  const there = packTiers(baseSource(job.layout, job.open, job.ground).build()), here = packTiers(source.build());
  assert.deepEqual(Object.keys(there).sort(), ['detail', 'mass', 'near', 'sheer'].filter(tier => here[tier]).sort());
  for (const tier of Object.keys(here)) assert.ok(Buffer.from(there[tier].corners).equals(Buffer.from(here[tier].corners)), tier);
  const kit = deckKitOf(layout, 'vertiport:x:'), packed = packKit(kit);
  assert.ok(packed.names.length > 0 && packed.names.every(name => packed.solid.parts.some(part => part.id === name)));
});

test('what goes to the card is the mesh: places, light and colour of every corner, and its faces', () => {
  const mesh = baseSource(layout, false, {drop: 4}).build(), packed = packTiers(mesh);
  for (const [tier, {corners, indices, count, radius, centre, parts}] of Object.entries(packed)) {
    const groups = mesh.groups.filter(group => (group.tier ?? 'mass') === tier), place = new Float32Array(corners), way = new Int16Array(corners);
    assert.equal(count, groups.reduce((sum, group) => sum + group.indices.length, 0));
    assert.equal(corners.byteLength, CORNER_BYTES * groups.reduce((sum, group) => sum + group.positions.length / 3, 0));
    assert.equal(parts.length, groups.length);
    groups.forEach((group, k) => {
      const {first, from} = parts[k], last = group.positions.length / 3 - 1;
      for (const at of [0, last]) for (let axis = 0; axis < 3; axis++) {
        assert.ok(Math.abs(place[(first + at) * 6 + axis] - group.positions[at * 3 + axis]) < 1e-4);
        assert.ok(Math.abs(way[(first + at) * 12 + 6 + axis] / 32767 * 2 - group.normals[at * 3 + axis]) < 1e-3, `${group.name} keeps how much light it stands in`);
      }
      assert.equal(indices[from], first + group.indices[0]);
    });
    for (let i = 0; i < place.length; i += 6) assert.ok(Math.hypot(place[i] - centre[0], place[i + 1] - centre[1], place[i + 2] - centre[2]) <= radius + 1e-3);
  }
});

test('one part of a mesh is taken away and put back in the buffer on the card', () => {
  const square = z => ({positions: [0, 0, z, 1, 0, z, 1, 1, z, 0, 1, z], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2, 0, 2, 3], colour: [1, 2, 3, 255]});
  const packed = packCorners([{id: 'a', ...square(0)}, {id: 'b', ...square(1)}]), wrote = [];
  const mesh = new SolidMesh({}, {}, {packed, matrix: null, appearance: {}});
  mesh.faces = {copyFromArrayView: (data, at) => wrote.push([[...data], at])};
  mesh.parts = new Map(packed.parts.map(part => [part.id, {from: part.from, kept: {array: packed.indices.slice(part.from, part.from + part.count), TypeArray: Uint16Array}}]));
  assert.equal(mesh.showPart('b', false), true); assert.equal(mesh.showPart('b', true), true); assert.equal(mesh.showPart('c', true), false);
  assert.deepEqual(wrote, [[[0, 0, 0, 0, 0, 0], 12], [[4, 5, 6, 4, 6, 7], 12]]);
});

test('a building that is built anew stands until the new one is there', () => {
  const {hands, ahead} = shop(), primitives = [];
  const scene = {primitives: {add: one => (primitives.push(one), one), remove: one => {primitives.splice(primitives.indexOf(one), 1);}}, camera: {}, requestRender() {}};
  const bases = Object.assign(Object.create(BaseStructures.prototype), {C: {Matrix4: {getTranslation: () => null}, Cartesian3: class {}}, scene, byId: new Map(), waiting: new Map(), visible: true, paced: true, ahead, direct: true,
    appearance: () => ({})});
  const first = Object.assign(() => null, {job: 1}), second = Object.assign(() => null, {job: 2});
  bases.set('p', {mesh: first, matrix: {}, made: {packed: {mass: {}}}});
  const old = bases.byId.get('p').primitive;
  assert.equal(bases.set('p', {mesh: second, matrix: {}}), old);
  assert.ok(primitives.includes(old), 'nothing blinks');
  bases.buildNext(null);
  assert.deepEqual(hands[0].asked, [2]);
  assert.equal(bases.pending, 1, 'the first view waits for it');
  hands[0].gives({packed: {mass: {}}});
  bases.buildNext(null);
  assert.equal(primitives.includes(old), false);
  assert.equal(bases.pending, 0);
});

test('the places of the signs are waited for while the worker has them, and worked out here once it does not', () => {
  const own = {...layout}, held = {wish: true};
  assert.equal(signsAwaited(own), false);
  awaitSigns(own, () => Boolean(held.wish));
  assert.equal(signsAwaited(own), true);
  held.wish = null;
  assert.equal(signsAwaited(own), false, 'a kit that was given up keeps nobody waiting');
  held.wish = true;
  const signs = [];
  keepSigns(own, signs);
  assert.equal(signsAwaited(own), false);
  assert.equal(signsOf(own), signs);
});

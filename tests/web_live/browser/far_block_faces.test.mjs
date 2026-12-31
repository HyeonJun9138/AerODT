import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FACE, FACE_SPAN_M, BLANK, dressFarBlocks, frameAt, kindOf, readFarBlocks, splitBlocks} from '../../../visualization/web/far_block_faces.js';

const align = n => (n + 3) & ~3;
// A tile as the relay writes its plain stand-ins (communication/external/vworld_far.py): prisms one after the other, four
// corners a wall and then the ring of the roof, one colour a surface.
function farTile(blocks, {extra = {}} = {}) {
  const center = [-3044000, 4045000, 3866000], {east, north, up} = frameAt(center), points = [], colours = [], indices = [];
  const corner = (e, n, z, c) => { for (let k = 0; k < 3; k++) points.push(e * east[k] + n * north[k] + z * up[k]); colours.push(...c.map(v => Math.round(v * 255)), 255); };
  for (const {ring, base = 0, height, walls, roof = [.2, .2, .2]} of blocks) {
    let first = points.length / 3;
    ring.forEach(([e, n], i) => {
      const [f, m] = ring[(i + 1) % ring.length], c = walls[i % walls.length], v = points.length / 3;
      corner(e, n, base, c); corner(f, m, base, c); corner(f, m, base + height, c); corner(e, n, base + height, c);
      indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
    });
    first = points.length / 3;
    for (const [e, n] of ring) corner(e, n, base + height, roof);
    for (let i = 1; i < ring.length - 1; i++) indices.push(first, first + i, first + i + 1);
  }
  const parts = [new Uint16Array(indices), new Float32Array(points), new Uint8Array(colours)], views = []; let length = 0;
  for (const p of parts) { views.push({buffer: 0, byteOffset: length, byteLength: p.byteLength}); length = align(length + p.byteLength); }
  const doc = {asset: {version: '2.0'}, extensionsUsed: ['CESIUM_RTC'], extensions: {CESIUM_RTC: {center}}, scene: 0, scenes: [{nodes: [0]}], nodes: [{mesh: 0}], materials: [{}],
    meshes: [{primitives: [{attributes: {POSITION: 1, COLOR_0: 2}, indices: 0, material: 0}]}], buffers: [{byteLength: length}], bufferViews: views,
    accessors: [{bufferView: 0, componentType: 5123, count: indices.length, type: 'SCALAR'}, {bufferView: 1, componentType: 5126, count: points.length / 3, type: 'VEC3'},
      {bufferView: 2, componentType: 5121, normalized: true, count: points.length / 3, type: 'VEC4'}], ...extra};
  const text = new TextEncoder().encode(JSON.stringify(doc)), feature = new TextEncoder().encode('{"BATCH_LENGTH":0}  '), json = align(text.length), head = 28 + feature.length;
  const bytes = new Uint8Array(head + 28 + json + length), view = new DataView(bytes.buffer);
  view.setUint32(0, 0x6d643362, true); view.setUint32(4, 1, true); view.setUint32(8, bytes.length, true); view.setUint32(12, feature.length, true);
  bytes.set(feature, 28); view.setUint32(head, 0x46546c67, true); view.setUint32(head + 4, 2, true); view.setUint32(head + 8, 28 + json + length, true);
  view.setUint32(head + 12, json, true); view.setUint32(head + 16, 0x4e4f534a, true); bytes.fill(32, head + 20, head + 20 + json); bytes.set(text, head + 20);
  view.setUint32(head + 20 + json, length, true); view.setUint32(head + 24 + json, 0x004e4942, true);
  parts.forEach((p, i) => bytes.set(new Uint8Array(p.buffer), head + 28 + json + views[i].byteOffset));
  return bytes.buffer;
}
function open(buffer) {
  const view = new DataView(buffer), head = 28 + view.getUint32(12, true), json = view.getUint32(head + 12, true), doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, head + 20, json)));
  const bin = head + 28 + json, primitive = doc.meshes[0].primitives[0];
  const read = (index, type, size) => { const a = doc.accessors[index], v = doc.bufferViews[a.bufferView], stride = (v.byteStride ?? size * type.BYTES_PER_ELEMENT) / type.BYTES_PER_ELEMENT,
    all = new type(buffer.slice(bin + v.byteOffset, bin + v.byteOffset + v.byteLength)); return Array.from({length: a.count}, (_, i) => Array.from(all.subarray(i * stride, i * stride + size))); };
  const matrix = doc.accessors[primitive.attributes.POSITION].extensions.WEB3D_quantized_attributes.decodeMatrix;
  const told = read(primitive.attributes.COLOR_0, Uint16Array, 4);
  return {doc, view, indices: read(primitive.indices, Uint16Array, 1).flat(), at: read(primitive.attributes.TEXCOORD_0, Uint16Array, 2), size: told.map(([, , x, y]) => [x, y]),
    colours: told.map(([a, b]) => [a >> 8, a & 255, b >> 8, b & 255]), points: read(primitive.attributes.POSITION, Uint16Array, 3).map(p => p.map((v, k) => v / 65535 * matrix[5 * k] + matrix[12 + k]))};
}
const box = (w, d, e = 0, n = 0) => [[e - w / 2, n - d / 2], [e + w / 2, n - d / 2], [e + w / 2, n + d / 2], [e - w / 2, n + d / 2]];
const slab = {ring: box(60, 12), height: 42, walls: [[.30, .29, .27], [.10, .10, .11], [.08, .08, .09], [.2, .2, .2]]};
const house = {ring: box(9, 8, 90, 20), height: 7, walls: [[.25, .11, .08]]};

test('a stand-in is told where a wall begins, how long and high it is and what it is, without a triangle more', () => {
  const buffer = farTile([slab, house]), before = readFarBlocks(buffer), after = open(dressFarBlocks(buffer));
  assert.deepEqual(after.indices, Array.from(before.indices));
  after.points.forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - before.positions[3 * i + k]) < .004)));
  const face = i => after.colours[i][3] >> 4, metres = v => v / 65535 * FACE_SPAN_M;
  assert.deepEqual([0, 4, 8, 12, 16].map(face), [FACE.front, FACE.end, FACE.rear, FACE.end, FACE.flatRoof], 'the long wall that looks south has the balconies');
  assert.deepEqual([20, 36].map(face), [FACE.low, FACE.flatRoof]);
  assert.ok(Math.abs(metres(after.at[1][0]) - 60) < .02 && after.at[0][0] === 0 && Math.abs(metres(after.at[2][1]) - 42) < .02);
  assert.deepEqual([after.size[0][0] >> 4, after.size[0][1] >> 4, after.size[4][0] >> 4], [600, 420, 120]);
  assert.equal(after.doc.extensions.CESIUM_RTC.center.length, 3);
  assert.equal(after.view.getUint32(8, true), after.view.byteLength);
  assert.equal(after.view.byteLength % 8, 0);
  assert.deepEqual(new Uint8Array(dressFarBlocks(farTile([slab, house]))), new Uint8Array(dressFarBlocks(buffer)), 'the same tile always gets the same faces');
});
test('a reversed ring beside two different roofs retains every wall endpoint, tint and packed dimension', () => {
  const blocks = [house, {...slab, ring: slab.ring.slice().reverse(), base: 8.5, walls: [BLANK, [.05, .11, .12]], roof: BLANK},
    {ring: [[125, 1], [141, 1], [142, 7], [141, 15], [125, 15]], walls: [[0, 0, 0], [.6, .16, .1], BLANK], height: 15.25}];
  const tint = [1.04, .92, 1.12], combined = open(dressFarBlocks(farTile(blocks), tint));
  const metre = value => value / 65535 * FACE_SPAN_M;
  let offset = 0;
  for (const [index, block] of blocks.entries()) {
    const {ring, height} = block, item = open(dressFarBlocks(farTile([block]), tint));
    for (const attr of ['at', 'colours', 'size']) {
      assert.deepEqual(combined[attr].slice(offset, offset + 5 * ring.length), item[attr]);
    }
    for (let wall = 0; wall < ring.length; wall++) {
      const [x, y] = ring[wall], [u, v] = ring[(wall + 1) % ring.length];
      const length = Math.hypot(u - x, v - y), start = offset + wall * 4;
      for (const [corner, top] of [false, false, true, true].entries()) {
        const [across, up] = combined.at[start + corner];
        const right = (corner === 1 || corner === 2) !== (index === 1);
        assert.ok(Math.abs(metre(across) - (right ? length : 0)) < .02);
        assert.ok(Math.abs(metre(up) - (top ? height : 0)) < .02);
        for (const attr of ['colours', 'size']) assert.deepEqual(combined[attr][start + corner], combined[attr][start]);
      }
    }
    const roof = offset + 4 * ring.length;
    for (const attr of ['colours', 'size']) for (let i = 1; i < ring.length; i++) {
      assert.deepEqual(combined[attr][roof + i], combined[attr][roof]);
    }
    assert.equal(new Set(combined.at.slice(roof, roof + ring.length).map(pair => pair.join(','))).size, ring.length);
    offset += 5 * ring.length;
  }
  assert.equal(combined.at.length, offset);
});
test('a painted wall keeps to the photograph, and a wall without one is not left in the grey of the atlas', () => {
  const luma = c => (.2126 * c[0] + .7152 * c[1] + .0722 * c[2]) / 255, red = open(dressFarBlocks(farTile([house]))).colours[0];
  assert.ok(red[0] > 1.6 * red[2], 'a brick house stays brick');
  const bright = open(dressFarBlocks(farTile([{...slab, walls: [[.42, .41, .39]]}]))).colours[0], dark = open(dressFarBlocks(farTile([{...slab, walls: [[.05, .05, .055]]}]))).colours[0];
  assert.ok(luma(bright) > 3 * luma(dark));
  const blank = open(dressFarBlocks(farTile([{...slab, walls: [BLANK], roof: BLANK}]))).colours;
  assert.ok(luma(blank[0]) > .3, 'pale plaster');
});
test('what is not a stand-in as the relay writes them passes untouched', () => {
  for (const buffer of [new ArrayBuffer(10), new TextEncoder().encode('{"error":"no tile here, and long enough to look at twice, is it not?"}').buffer, farTile([slab], {extra: {meshes: [{primitives: []}]}})])
    assert.equal(dressFarBlocks(buffer), buffer);
  const odd = farTile([slab]), view = new DataView(odd), json = 28 + view.getUint32(12, true) + 20;
  view.setUint16(json + view.getUint32(json - 8, true) + 8 + 2 * 3, 7, true);
  const tile = readFarBlocks(odd);
  assert.equal(tile.indices[3], 7);
  assert.equal(splitBlocks(tile, frameAt(tile.center)), null, 'a wall whose triangles are in another order');
  assert.equal(dressFarBlocks(odd), odd);
});
test('a strip of wall over a ridge does not stand there as a screen a hundred metres high', () => {
  const strip = {ring: [[0, 0], [40, 0], [40, 4], [0, 4]], height: 119, walls: [[.4, .4, .4]]}, slab = {ring: [[100, 0], [160, 0], [160, 11], [100, 11]], height: 42, walls: [[.5, .5, .5]]};
  const {points, indices} = open(dressFarBlocks(farTile([strip, slab]))), high = blocks => Math.max(...blocks.map(i => points[i][2])) - Math.min(...blocks.map(i => points[i][2]));
  const mine = indices.filter(i => i < 20), others = indices.filter(i => i >= 20);
  assert.ok(new Set(mine.map(i => points[i].join())).size === 1, 'nothing of it is left to draw');
  assert.ok(others.length > 0 && new Set(others.map(i => points[i].join())).size === 8, 'the slab beside it stands');
  assert.ok(high(others) > 0);
  // A broader piece of the same wall goes too, a slender tower and a low terrace stay.
  const drawn = (...blocks) => {
    const {points, indices} = open(dressFarBlocks(farTile(blocks.map(block => ({walls: [[.5, .5, .5]], ...block})))));
    return new Set(indices.slice(0, 18).map(i => points[i].join())).size > 1;
  };
  const box = (w, d, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
  assert.equal(drawn({ring: box(40, 7.4), height: 119}), false);
  assert.equal(drawn({ring: box(15, 14), height: 110}), true);
  assert.equal(drawn({ring: box(36, 7.4), height: 9}), true);
  assert.equal(drawn({ring: box(6, 6), height: 65}), true, 'the lift room of a tower reaches from the ground to its own roof');
  // The same strip against the body of a tower is a limb of that tower. Houses at its foot do not make it one.
  const limb = {ring: box(40, 4.2), height: 90};
  assert.equal(drawn(limb), false);
  assert.equal(drawn(limb, {ring: box(18, 24, 9, 4.4), height: 100}), true);
  assert.equal(drawn(limb, {ring: box(18, 24, 9, 30), height: 100}), false, 'a tower across the road');
  assert.equal(drawn(limb, {ring: box(18, 24, 9, 4.4), height: 9}), false);
  assert.equal(drawn(limb, {ring: box(40, 4.2, 40, 0), height: 90}), false, 'the next piece of the same wall');
  assert.equal(drawn(limb, {ring: box(40, 8, 40, 0), height: 119}), false, 'a broader piece of the same wall');
});
test('kinds of buildings follow from their measures', () => {
  const kind = (height, length, depth, more = {}) => kindOf({height, length, depth, area: length * depth, sunny: .4, blue: 1, ...more});
  assert.deepEqual([kind(42, 60, 12), kind(90, 30, 28), kind(6, 10, 8), kind(9, 80, 40), kind(40, 50, 40), kind(60, 40, 35, {sunny: .08})], ['slab', 'tower', 'low', 'hall', 'office', 'glass']);
});
test('the worker dresses the plain tiles it fetches and nothing else, and a fault leaves the tile as it came', () => {
  const worker = readFileSync(new URL('../../../visualization/web/tile_fetch_worker.js', import.meta.url), 'utf8');
  assert.match(worker, /texture=far/); assert.match(worker, /import\('\.\/far_block_faces\.js'\)/); assert.match(worker, /catch/);
});

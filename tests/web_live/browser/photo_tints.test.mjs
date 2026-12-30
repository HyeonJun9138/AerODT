import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DISTRICT_TINTS, TINT_GLSL, packTint, tintOf, tintedTile, isBridgePhoto} from '../../../visualization/web/photo_tints.js';

const unpack = code => { const word = Math.floor(code - 1.5); return [word % 128, Math.floor(word / 128) % 128, Math.floor(word / 16384)].map(v => .75 + v / 250); };
function tile(materials) {
  const pad = (bytes, size, fill) => { const out = new Uint8Array(size).fill(fill); out.set(bytes); return out; };
  const text = new TextEncoder().encode(JSON.stringify({asset: {version: '2.0'}, materials})), json = pad(text, Math.ceil(text.length / 4) * 4, 32);
  const bin = Uint8Array.from({length: 12}, (_, i) => i), glb = 20 + json.length + 8 + bin.length, total = 28 + 4 + glb;
  const out = new Uint8Array(total), v = new DataView(out.buffer);
  v.setUint32(0, 0x6d643362, true); v.setUint32(4, 1, true); v.setUint32(8, total, true); v.setUint32(12, 4, true);
  const g = 32; v.setUint32(g, 0x46546c67, true); v.setUint32(g + 4, 2, true); v.setUint32(g + 8, glb, true); v.setUint32(g + 12, json.length, true); v.setUint32(g + 16, 0x4e4f534a, true);
  out.set(json, g + 20); v.setUint32(g + 20 + json.length, bin.length, true); v.setUint32(g + 24 + json.length, 0x004e4942, true); out.set(bin, g + 28 + json.length);
  return out.buffer;
}
test('only the districts whose pictures lie under a veil are touched', () => {
  assert.equal(tintOf('/map/x/Gwangmyeong-si-202107/B_1_2.b3dm?texture=far'), DISTRICT_TINTS['Gwangmyeong-si']);
  assert.equal(tintOf('/map/x/Ulsan-202112/B_1_2.b3dm'), DISTRICT_TINTS.Ulsan);
  assert.equal(tintOf('/map/x/Guro-gu-202107/B_1_2.b3dm'), null);
  assert.equal(tintOf('/map/x/Gwangmyeong-si-202107/tileset.json'), null);
});
test('three gains go through one number and come back', () => {
  for (const gain of [...Object.values(DISTRICT_TINTS), [.8, 1.2, 1]]) {
    const code = packTint(gain);
    assert.equal(Math.fround(code), code); assert.ok(code > 1.5, 'never taken for an ordinary alpha');
    unpack(code).forEach((v, i) => assert.ok(Math.abs(v - gain[i]) < .0021));
  }
  assert.match(TINT_GLSL, /mod\(word, 128\.0\)/);
});
test('a tile keeps every byte beside its materials, and its parts begin where they must', () => {
  const plain = tile([{pbrMetallicRoughness: {baseColorTexture: {index: 0}}}]), out = tintedTile(plain, [1.06, .95, 1.04]), v = new DataView(out);
  assert.equal((32 + 28 + v.getUint32(32 + 12, true)) % 8, 0); assert.equal(v.getUint32(8, true), out.byteLength); assert.equal(v.getUint32(32 + 8, true), out.byteLength - 32);
  const length = v.getUint32(32 + 12, true), doc = JSON.parse(new TextDecoder().decode(new Uint8Array(out, 52, length)));
  assert.equal(length % 4, 0); assert.deepEqual(doc.materials[0].pbrMetallicRoughness.baseColorFactor, [1, 1, 1, packTint([1.06, .95, 1.04])]);
  assert.deepEqual([...new Uint8Array(out).slice(-12)], [...Array(12).keys()]);
  assert.equal(tintedTile(plain, null), plain);
  assert.equal(tintedTile(tile([{alphaMode: 'BLEND', pbrMetallicRoughness: {baseColorTexture: {index: 0}}}]), [1, 1, 1]).byteLength, tile([{alphaMode: 'BLEND', pbrMetallicRoughness: {baseColorTexture: {index: 0}}}]).byteLength);
  const other = new ArrayBuffer(80); assert.equal(tintedTile(other, [1, 1, 1]), other);
});
test('the photograph is compared with the plain grey before the gain, and gets its alpha back', () => {
  const source = readFileSync(new URL('../../../visualization/web/building_streaming.js', import.meta.url), 'utf8');
  assert.match(source, /cityTint = unpackTint\(material\.alpha\); material\.alpha = 1\.0;/);
});

test('only opaque textured bridge surfaces carry the extra flag, independently of district colour', () => {
  assert.equal(isBridgePhoto('/3d/Seoul/Songpa-gu-bridge/B_4_3.b3dm?texture=full'), true);
  for (const url of ['/3d/Seoul/Songpa-gu-202411/B.b3dm?name=-bridge/B.b3dm', '/Seoul/x-bridge/tileset.json',
    '/road_bridges/vp001/bridges.glb', '/Seoul/x-bridge-building/B.b3dm']) assert.equal(isBridgePhoto(url), false);
  const paint = {baseColorFactor: [.7, .8, .9, 1], baseColorTexture: {index: 0}};
  const materials = [{pbrMetallicRoughness: paint}, {alphaMode: 'MASK', pbrMetallicRoughness: paint},
    {alphaMode: 'BLEND', pbrMetallicRoughness: paint}, {pbrMetallicRoughness: {roughnessFactor: .6}}];
  const original = tile(materials);
  for (const gain of [null, DISTRICT_TINTS.Ulsan, [1.25, 1.25, 1.25]]) {
    const data = tintedTile(original, gain, true), n = new DataView(data).getUint32(44, true);
    const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 52, n)));
    assert.deepEqual(doc.materials.slice(1), materials.slice(1));
    const factor = doc.materials[0].pbrMetallicRoughness.baseColorFactor;
    assert.deepEqual(factor.slice(0, 3), paint.baseColorFactor.slice(0, 3));
    assert.equal(Math.fround(factor[3]) - (1 << 21), gain ? packTint(gain) : 1);
    assert.deepEqual([...new Uint8Array(data).slice(-12)], [...new Uint8Array(original).slice(-12)]);
  }
});

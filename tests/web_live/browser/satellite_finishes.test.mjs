// The satellite surface rewrite (satellite_finishes.mjs): which finish a part gets, and the texture
// space it is given. Runs with plain node:test; the glTF library comes from the visual_assets environment.
//   node --test tests/web_live/browser/satellite_finishes.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {classify, namesWord, tokens, cellLike, layTextureCoordinates} from '../../../tools/visual_assets/satellite_finishes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const rules = JSON.parse(fs.readFileSync(path.join(here, '../../../tools/visual_assets/satellite_finishes.json'), 'utf8'));
const finish = (name, colour = [0.5, 0.5, 0.5], options) => classify(name, colour, rules, undefined, options).finish;

test('a word is a token or the start or end of one, never letters inside a short one', () => {
  assert.equal(namesWord(tokens('lambert3SG.001'), 'amber'), false);
  assert.equal(namesWord(tokens('RBSP-goldfoil'), 'gold'), true);
  assert.equal(namesWord(tokens('LandsatSolarPanelSolar'), 'solar'), true);
  assert.equal(finish('lambert3SG.001', [0.4, 0.4, 0.4]), 'grey_paint');
});

test('the material a part is made of outranks the array it belongs to', () => {
  assert.equal(finish('SolarB-Gold-sm', [0.9, 0.6, 0.1]), 'gold_foil');           // Hinode's mission name
  assert.equal(finish('Parasol-SolarBak', [0.05, 0.05, 0.05]), 'array_back');     // not the mission name
  assert.equal(finish('RBSP-Black-foil-sm.002', [0.02, 0.02, 0.02]), 'black_kapton');
  assert.equal(finish('EO1-SolarPanelAttachBox', [0.8, 0.6, 0.2]), 'gold_foil');  // a bracket painted gold
});

test('cells are dark or blue; a light or gold part named after the array is its frame', () => {
  assert.equal(finish('GPMcore-SolarFaces4', [0.35, 0.3, 0.9]), 'solar_cells');
  assert.equal(finish('Solar Panels_Rim', [1, 1, 1]), 'white_paint');
  assert.equal(finish('LandsatSolarPanelSolar', [1, 1, 1], {plainWhite: true}), 'solar_cells');  // no colour authored
  assert.equal(finish('ICESAT2-Solar-hardware', [0.3, 0.3, 0.3]), 'grey_paint');
  assert.equal(cellLike([0.02, 0.03, 0.08], rules.cell_colour), true);
  assert.equal(cellLike([0.8, 0.55, 0.1], rules.cell_colour), false);
});

test('a silver-named blanket the author coloured gold stays gold', () => {
  assert.equal(finish('foil_silver', [0.62, 0.46, 0.06]), 'gold_foil');
  assert.equal(finish('foil_silver', [0.8, 0.8, 0.8]), 'silver_foil');
});

test('an asset override wins and is reported as such', () => {
  const result = classify('lambert7SG.001', [0.4, 0.4, 0.4], rules, 'solar_cells');
  assert.deepEqual([result.finish, result.byName], ['solar_cells', true]);
  assert.equal(rules.assets.iss.materials['lambert7SG.001'], 'solar_cells');
});

// The package of the model tools, which a computer that only runs the program does not have.
const modelTools = path.resolve(here, '../../../data/workspace/environment/visual_assets/package.json');
test('box projection gives every face coordinates and a tangent across its normal', {
  skip: fs.existsSync(modelTools) ? false : 'the visual_assets environment is not installed',
}, async () => {
  const require = createRequire(modelTools);
  const {Document} = await import(pathToFileURL(require.resolve('@gltf-transform/core')).href);
  const doc = new Document();
  const buffer = doc.createBuffer();
  // A unit cube, 24 vertices (4 per face), with outward normals.
  const faces = [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]];
  const P = [], N = [], I = [];
  for (const [axis, sign] of faces) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3, base = P.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 0, 0], n = [0, 0, 0];
      p[axis] = sign * 0.5; p[u] = a * 0.5; p[v] = b * 0.5; n[axis] = sign;
      P.push(...p); N.push(...n);
    }
    I.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const accessor = (array, type) => doc.createAccessor().setArray(array).setType(type).setBuffer(buffer);
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', accessor(new Float32Array(P), 'VEC3'))
    .setAttribute('NORMAL', accessor(new Float32Array(N), 'VEC3'))
    .setIndices(accessor(new Uint16Array(I), 'SCALAR'));
  doc.createMesh().addPrimitive(prim);
  const laid = layTextureCoordinates(doc, prim, 'box', 0.25, true);
  assert.ok(laid);
  const count = prim.getAttribute('POSITION').getCount();
  const uv = prim.getAttribute('TEXCOORD_0').getArray(), tangent = prim.getAttribute('TANGENT').getArray();
  const normal = prim.getAttribute('NORMAL').getArray();
  assert.equal(uv.length, count * 2);
  for (let i = 0; i < count; i++) {
    const t = tangent.slice(4 * i, 4 * i + 3), n = normal.slice(3 * i, 3 * i + 3);
    assert.ok(Math.abs(t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) < 1e-5);
    assert.ok(Math.abs(Math.hypot(...t) - 1) < 1e-5);
    assert.equal(Math.abs(tangent[4 * i + 3]), 1);
  }
  // A 1 m face with a 0.25 m repeat spans four repeats.
  const span = Math.max(...uv.filter((_, k) => k % 2 === 0)) - Math.min(...uv.filter((_, k) => k % 2 === 0));
  assert.ok(Math.abs(span - 4) < 1e-4, `span ${span}`);
});

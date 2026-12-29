// The plant kit (models/visual_assets/environment/tree_kit): what a page may rely on when it reads it.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync, statSync} from 'node:fs';

const folder = new URL('../../../models/visual_assets/environment/tree_kit/', import.meta.url);
const kit = JSON.parse(readFileSync(new URL('kit.json', folder), 'utf8'));
const read = name => readFileSync(new URL(name, folder));
const lines = kit.size[1] / kit.cell_px;

// Width, height and whether there is an alpha channel, out of the head of a webp file.
function picture(name) {
  const b = read(name);
  assert.equal(b.toString('latin1', 0, 4) + b.toString('latin1', 8, 12), 'RIFFWEBP', name);
  assert.equal(b.toString('latin1', 12, 16), 'VP8X', `${name} has an extended head`);
  return {width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3), alpha: Boolean(b[20] & 16)};
}

test('the pictures have the sizes the list gives, for computers and for phones', () => {
  assert.equal(kit.version, 1);
  for (const sheet of [kit, kit.half]) {
    for (const name of [sheet.color, sheet.normal]) assert.deepEqual(picture(name), {width: sheet.size[0], height: sheet.size[1], alpha: true}, name);
    for (const name of [sheet.foliage_color, sheet.foliage_normal]) assert.deepEqual(picture(name), {width: sheet.foliage_size, height: sheet.foliage_size, alpha: true}, name);
    assert.equal(sheet.size[0], 2 * kit.azimuths * sheet.cell_px);
    assert.equal(sheet.size[1] / sheet.cell_px, lines);
  }
  assert.ok(kit.size[0] <= 2048 && kit.size[1] <= 4096 && kit.foliage_size <= 2048);
  assert.equal(kit.half.cell_px * 2, kit.cell_px);
});

test('the far pictures stay light: a page loads them before any tree can be seen', () => {
  const size = name => statSync(new URL(name, folder)).size;
  assert.ok(size(kit.color) + size(kit.normal) < 5.5e6, 'computer');
  assert.ok(size(kit.half.color) + size(kit.half.normal) < 1.7e6, 'phone');
});

test('every look of every plant has rows of its own on the sheet', () => {
  assert.ok(kit.plants.length <= 16, 'the shader keeps room for sixteen kinds');
  assert.equal(new Set(kit.plants.map(p => p.id)).size, kit.plants.length);
  const used = new Map();
  for (const p of kit.plants) {
    assert.ok(p.looks.leaf, `${p.id} has leaves`);
    if (p.kind === 'tree') assert.equal(Boolean(p.evergreen), !p.looks.bare, `${p.id} is bare in winter unless it is evergreen`);
    for (const {row} of Object.values(p.looks)) {
      assert.ok(row >= 0 && row + kit.elevations.length <= 2 * lines, p.id);
      for (let e = 0; e < kit.elevations.length; e++) {
        const other = used.get(row + e);
        assert.ok(!other || other.from === row, `${p.id} shares row ${row + e} only as a whole look`);
        used.set(row + e, {from: row});
      }
    }
    assert.ok(p.span_m >= p.height_m && p.centre_m > 0 && p.centre_m < p.span_m, p.id);
    assert.ok(['broadleaf', 'pine', 'reed', 'meadow', 'lawn'].includes(p.tint), p.id);
    assert.ok(p.where.length && p.weight > 0, p.id);
  }
});

test('near and middle plants lie inside their files, their budgets and their far pictures', () => {
  for (const [level, most, least] of [['near', 6000, 3000], ['mid', 900, 400]]) {
    const mesh = kit.meshes[level], data = read(mesh.file), indices = new Uint16Array(data.buffer.slice(data.byteOffset + mesh.index_offset, data.byteOffset + data.length));
    assert.equal(data.length, mesh.bytes);
    assert.equal(mesh.index_offset, mesh.vertices * mesh.stride);
    assert.equal(indices.length, mesh.indices);
    for (const p of kit.plants) for (const [look, part] of Object.entries(p[level])) {
      const name = `${p.id} ${look} ${level}`;
      assert.ok(p.looks[look], name);
      assert.ok(part.count / 3 <= most, `${name}: ${part.count / 3} triangles`);
      if (p.kind === 'tree') assert.ok(part.count / 3 >= least, `${name}: ${part.count / 3} triangles`);
      assert.ok(part.first + part.count <= mesh.indices && part.base + part.vertices <= mesh.vertices && part.wood <= part.count, name);
      let top = 0, wide = 0, highest = 0;
      for (let i = part.first; i < part.first + part.count; i++) highest = Math.max(highest, indices[i]);
      assert.ok(highest < part.vertices, name);
      for (let v = part.base; v < part.base + part.vertices; v++) {
        const at = v * mesh.stride, x = data.readFloatLE(at), y = data.readFloatLE(at + 4), z = data.readFloatLE(at + 8);
        top = Math.max(top, z); wide = Math.max(wide, Math.hypot(x, y));
      }
      // The far picture shows a square of span_m round the point at centre_m: the plant must fit into it.
      assert.ok(top < p.centre_m + p.span_m * .53, `${name} is ${top.toFixed(1)} m tall`);
      assert.ok(wide < p.span_m * (p.kind === 'tree' ? .54 : .68), `${name} reaches ${wide.toFixed(2)} m of ${p.span_m}`);
      assert.ok(top > p.height_m * .8, `${name} is only ${top.toFixed(1)} m tall`);
    }
  }
});

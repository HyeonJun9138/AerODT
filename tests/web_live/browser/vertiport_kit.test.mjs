import test from 'node:test';
import assert from 'node:assert/strict';
import {KIT} from '../../../visualization/web/vertiport_kit_data.js';
import {STREET} from '../../../visualization/web/vertiport_street_data.js';
import {NEAR, offer, kitTriangles, madeOf, place, stretch} from '../../../visualization/web/vertiport_kit.js';

// The modelled parts on the outside of a building, copied into its colour groups.

offer(STREET);
const copy = (name, shape = {}) => {
  const groups = new Map();
  place(group => {if (!groups.has(group)) groups.set(group, {positions: [], normals: [], indices: []}); return groups.get(group);}, name,
    {at: [0, 0, 0], out: [0, -1], ...shape});
  return groups;
};
const point = (mesh, k) => mesh.positions.slice(k * 3, k * 3 + 3);

test('every part is finite, wound the way its normals face, and shaded between a quarter and full light', () => {
  for (const name of [...Object.keys(KIT), ...Object.keys(STREET)]) {
    let wrong = 0, all = 0;
    for (const [group, mesh] of copy(name)) {
      assert.equal(mesh.positions.length, mesh.normals.length);
      for (let k = 0; k < mesh.normals.length; k += 3) {
        const long = Math.hypot(...mesh.normals.slice(k, k + 3));
        assert.ok(long > .22 && long < 1.02, `${name} ${group} normal ${long}`);
      }
      for (let k = 0; k < mesh.indices.length; k += 3) {
        const [a, b, c] = [0, 1, 2].map(i => point(mesh, mesh.indices[k + i]));
        const u = b.map((v, i) => v - a[i]), v = c.map((w, i) => w - a[i]);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const m = mesh.normals.slice(mesh.indices[k] * 3, mesh.indices[k] * 3 + 3);
        if (Math.hypot(...n) < 2e-5) continue;
        all++;
        if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < 0) wrong++;
      }
    }
    assert.ok(all > 0 && (wrong / all < .02 || wrong < 6), `${name}: ${wrong} of ${all} triangles face the wrong way`);
    assert.ok(kitTriangles(name) < 2200, `${name} is light enough to repeat`);
  }
});

test('round posts face outward, so a wall of the far side is never what is seen', () => {
  for (const [name, group, low, high] of [['porch_column', 'support', .6, 2], ['bollard_out', 'bollard', .01, .67], ['antenna', 'mast', 2.5, 2.92]]) {
    const mesh = copy(name).get(group);
    let out = 0, inward = 0;
    for (let k = 0; k < mesh.positions.length; k += 3) {
      const [x, y, z] = mesh.positions.slice(k, k + 3), [nx, ny] = mesh.normals.slice(k, k + 2);
      if (z < low - .01 || z > high + .01 || Math.hypot(x, y) > .2 || Math.hypot(x, y) < .03) continue;
      if (x * nx + y * ny > 0) out++; else inward++;
    }
    assert.ok(out > 8 && inward <= out * .1, `${name}: ${out} out, ${inward} in`);
  }
});

test('a part stands where it is put, turned the way it faces', () => {
  const [mesh] = copy('letters', {at: [10, 20, 5], out: [1, 0]}).values();
  const xs = mesh.positions.filter((_, i) => i % 3 === 0), ys = mesh.positions.filter((_, i) => i % 3 === 1), zs = mesh.positions.filter((_, i) => i % 3 === 2);
  assert.ok(Math.min(...xs) >= 10 - .01 && Math.max(...xs) < 10.4, 'off the wall it faces away from');
  assert.ok(Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - 20) < .1, 'centred');
  assert.ok(Math.min(...zs) >= 4.95);
});

test('stretching keeps the ends and renaming keeps the parts', () => {
  const grow = stretch(.5, 1.5, 2);
  assert.deepEqual([0, .5, 1, 1.5, 2].map(grow), [0, .5, 2, 3.5, 4]);
  const near = copy('porch_column', {rename: name => name + NEAR});
  assert.ok([...near.keys()].every(name => name.endsWith(NEAR) && !madeOf(name).includes(':')));
  assert.equal(copy('porch_column', {rename: () => null}).size, 0);
  assert.throws(() => copy('no such part'), /No vertiport part/);
});

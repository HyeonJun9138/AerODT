import test from 'node:test';
import assert from 'node:assert/strict';
import {baseMesh, basePlan, pushRing} from '../../../visualization/web/vertiport_base.js';
import {FORECOURT_COLOURS, Frontage, PLOT_OUT_M, RAISED_FROM_M} from '../../../visualization/web/vertiport_forecourt.js';
import {cornerRadius, roundedOutline} from '../../../visualization/web/vertiport_shell.js';

// The ground before a vertiport's doors, on a square plot and on a round one, on level ground and where it falls away.
const corners = [[-60, -45], [60, -45], [60, 45], [-60, 45]];
const outlines = {square: roundedOutline(corners, cornerRadius(120, 90)),
  round: Array.from({length: 96}, (_, i) => [58 * Math.cos(i * Math.PI / 48), 58 * Math.sin(i * Math.PI / 48)])};
const built = (kind, drop, more = {}) => {
  const outline = outlines[kind], face = pushRing(outline, -4);
  return {outline, face, mesh: baseMesh(face, basePlan(30, face), {headingDeg: 0, profile: 'terminal', plot: {outline, drop, towers: [], ...more}})};
};
// Metres a point lies outside a ring; less than nothing within it.
const outside = (ring, x, y) => {
  let yes = false, near = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j], dx = bx - ax, dy = by - ay;
    if ((ay > y) !== (by > y) && x < dx * (y - ay) / dy + ax) yes = !yes;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    near = Math.min(near, Math.hypot(ax + dx * t - x, ay + dy * t - y));
  }
  return yes ? -near : near;
};

test('the forecourt stays inside the ground the map clears for the building, whatever its shape', () => {
  for (const kind of Object.keys(outlines)) for (const drop of [0, 4, 12]) {
    const {outline, mesh} = built(kind, drop);
    assert.ok(mesh.forecourt && PLOT_OUT_M < 3, 'the map clears three metres round the deck (globe.js clipTilesets)');
    for (const {name, positions} of mesh.groups) for (let i = 0; i < positions.length; i += 3) {
      const out = outside(outline, positions[i], positions[i + 1]);
      assert.ok(out < 3, `${kind} ${drop} ${name} reaches ${out.toFixed(2)} m past the deck`);
    }
  }
});

test('level ground gets a lane with cars, people and marks; a fall gets a wall down to the ground, a guard and a ramp', () => {
  for (const kind of Object.keys(outlines)) {
    const level = built(kind, 0).mesh, raised = built(kind, 4).mesh;
    const names = mesh => new Set(mesh.groups.map(group => group.name.split(':')[0]));
    const low = mesh => mesh.groups.reduce((least, {positions}) => positions.reduce((z, v, i) => (i % 3 === 2 && v < z ? v : z), least), 0);
    assert.equal(level.forecourt.lane, true);
    assert.equal(level.forecourt.raised, false);
    for (const part of ['plaza', 'asphalt', 'marking', 'tactile', 'tyre', 'clothLeg1', 'signBoard']) assert.ok(names(level).has(part), `${kind} ${part}`);
    assert.ok(!names(level).has('guard'), 'nothing to fall off');
    assert.ok(4 > RAISED_FROM_M && raised.forecourt.raised);
    assert.ok(names(raised).has('plinthWall') && names(raised).has('guard'));
    assert.ok(raised.forecourt.lane === false || raised.forecourt.ramps > 0, 'a lane up there has its way down');
    assert.ok(low(raised) <= -4, 'the wall reaches the ground at its lowest');
  }
});

test('a phone gets the ground, the lane and its cars without the people, the street furniture and the trees', () => {
  const full = built('square', 0).mesh, lean = built('square', 0, {lean: true}).mesh;
  assert.equal(lean.forecourt.lane, true);
  assert.ok(lean.triangles < full.triangles * .8, `${lean.triangles} of ${full.triangles}`);
  assert.ok(!lean.groups.some(group => group.name.startsWith('cloth')));
});

test('every colour is a colour, every normal is lit, and the frontage finds its way round the wall', () => {
  for (const [name, value] of Object.entries(FORECOURT_COLOURS)) assert.match(value, /^#[0-9a-f]{6}$/, name);
  for (const {name, normals, color} of built('round', 4).mesh.groups) {
    assert.ok(color, name);
    for (let i = 0; i < normals.length; i += 3) assert.ok(Math.hypot(normals[i], normals[i + 1], normals[i + 2]) > .15, name);
  }
  const path = new Frontage(outlines.round, {centre: [0, -58]}, pushRing);
  for (const s of [-40, -5, 0, 12, 60]) assert.ok(Math.abs(path.locate(path.at(s, 0)) - s) < .05, `${s}`);
});

// The ground along the edge of the plot, as the map measures it: metres below the doors at places on it.
const rimOf = (outline, below) => {
  const ring = pushRing(outline, PLOT_OUT_M);
  return ring.flatMap(([x, y], i) => {
    const [bx, by] = ring[(i + 1) % ring.length], n = Math.max(1, Math.ceil(Math.hypot(bx - x, by - y) / 6));
    return Array.from({length: n}, (_, k) => [x + (bx - x) * k / n, y + (by - y) * k / n]);
  }).map(([x, y]) => [x, y, below(x, y)]);
};
const lowest = mesh => mesh.groups.reduce((least, {positions}) => {for (let i = 2; i < positions.length; i += 3) least = Math.min(least, positions[i]); return least;}, 0);

test('the wall is as high as the ground is low at each place, not as the lowest corner of the plot', () => {
  const {outline} = built('square', 0), slope = rimOf(outline, x => Math.max(0, x / 60) * 6);
  const {mesh} = built('square', 6, {rim: slope});
  for (const {name, positions} of mesh.groups.filter(group => group.name === 'plinthWall')) for (let i = 0; i < positions.length; i += 3) {
    if (positions[i] < -20) assert.ok(positions[i + 2] > -3.6, `${name} goes down ${positions[i + 2]} where the ground is level`);
  }
  assert.ok(lowest(mesh) <= -6);
  assert.ok(mesh.triangles < built('square', 6).mesh.triangles, 'and has fewer terraces to build');
});

test('a high wall is stepped into planted terraces, and a stair with a lift goes down it where no lane can', () => {
  const {outline} = built('square', 0), {mesh} = built('square', 8, {rim: rimOf(outline, () => 8), towers: [[-27, -45], [27, -45]]}), names = new Set(mesh.groups.map(group => group.name.split(':')[0]));
  assert.ok(mesh.forecourt.terraces > 0);
  for (const part of ['plinthWall', 'plinthCap', 'lawn', 'foliage']) assert.ok(names.has(part), part);
  assert.ok(mesh.forecourt.stair, 'a way down on foot');
  assert.ok(mesh.forecourt.stair.steps * .165 >= 8 - .3, 'down to the ground');
  for (const part of ['tread', 'liftGlass', 'rail']) assert.ok(names.has(part), part);
});

test('a lane opens onto the street where the ground comes up to it', () => {
  const {outline} = built('square', 0);
  assert.equal(built('square', 0, {rim: rimOf(outline, () => 0)}).mesh.forecourt.streets, 2);
  const one = built('square', 5, {rim: rimOf(outline, x => (x > 20 ? 5 : 0))}).mesh.forecourt;
  assert.ok(one.streets === 1 && one.lane, JSON.stringify(one));
});

test('nothing is laid where a neighbouring building stands on the plot', () => {
  const shed = [[-20, -47], [-8, -47], [-8, -56], [-20, -56]], {mesh} = built('square', 0, {taken: [shed]});
  assert.ok(mesh.forecourt.beside > 0);
  for (const {name, positions} of mesh.groups) for (let i = 0; i < positions.length; i += 3) {
    const [x, y] = [positions[i], positions[i + 1]];
    assert.ok(!(x > -19.8 && x < -8.2 && y < -47.2 && y > -55.8), `${name} at ${x.toFixed(1)}, ${y.toFixed(1)}`);
  }
});

test('every face of terraces, stair, lift and planting looks the way it is lit', () => {
  const {outline} = built('square', 0), {mesh} = built('square', 8, {rim: rimOf(outline, () => 8), towers: [[-27, -45], [27, -45]]});
  for (const name of ['plinthWall', 'plinthCap', 'tread', 'liftGlass', 'lawn', 'sedge', 'heath']) for (const {positions: p, normals: n, indices} of mesh.groups.filter(group => group.name.split(':')[0] === name)) {
    let wrong = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => p.slice(indices[i + k] * 3, indices[i + k] * 3 + 3)), u = b.map((v, k) => v - a[k]), v = c.map((w, k) => w - a[k]);
      const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], lit = [0, 1, 2].map(k => n[indices[i] * 3 + k] + n[indices[i + 1] * 3 + k] + n[indices[i + 2] * 3 + k]);
      if (face[0] * lit[0] + face[1] * lit[1] + face[2] * lit[2] < 0) wrong++;
    }
    // An overhanging leaf is lit from above all the same; a part wound the wrong way round would be all of it.
    assert.ok(wrong < indices.length / 3 * .05, `${name}: ${wrong} of ${indices.length / 3} faces look inwards`);
  }
});

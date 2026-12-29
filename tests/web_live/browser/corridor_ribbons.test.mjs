import test from 'node:test';
import assert from 'node:assert/strict';
import {corridorRibbons, middleLines} from '../../../visualization/web/corridor_ribbons.js';
import {localVector, toDegrees} from '../../../visualization/web/route_geometry.js';

const CENTRE = {longitude: 127, latitude: 37.5};
const at = ([east, north, height = 300]) => {const [longitude, latitude] = toDegrees(CENTRE, east, north, height); return {longitude, latitude, height};};
// Roads between named places, {name: [east, north, height]}, as [from, to, width]; a place whose name begins with "end" is none.
const network = (places, roads) => roads.map(([from, to, width = 300]) => ({from: at(places[from]), to: at(places[to]), places: [from, to].map(name => (name.startsWith('end') ? null : name)), width}));
const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);

// How far a point lies from a middle line, and half the corridor's width there.
function away(line, x, y) {
  const wx = x - line.x, wy = y - line.y;
  if (!line.sweep) {const t = Math.max(line.from, Math.min(line.to, wx * line.ux + wy * line.uy)); return [Math.hypot(wx - t * line.ux, wy - t * line.uy), line.half(t)];}
  const r = Math.hypot(wx, wy), [a, b] = line.ends.map(([ex, ey]) => Math.hypot(x - ex, y - ey));
  if (wx * line.mx + wy * line.my < r * line.reach) return a < b ? [a, line.half(line.from)] : [b, line.half(line.to)];
  const turned = Math.atan2(Math.sin(Math.atan2(wy, wx) - line.begin), Math.cos(Math.atan2(wy, wx) - line.begin));
  return [Math.abs(r - line.radius), line.half(Math.abs(turned) * line.radius)];
}
// Every point of a fine grid lies under as many triangles as there are corridors that do not make room for each other:
// one on all the ground within half a width of a middle line, none elsewhere. `slack` metres beside an edge are left out.
function covered(roads, {step = 23, slack = 2} = {}) {
  const {origin, lines} = middleLines(roads), meshes = corridorRibbons(roads), triangles = [];
  for (const [road, mesh] of meshes.entries()) for (let k = 0; k < (mesh?.indices.length ?? 0); k += 3) {
    triangles.push({road, corners: [0, 1, 2].map(n => {const [longitude, latitude] = mesh.positions[mesh.indices[k + n]], v = localVector(origin, {longitude, latitude}); return [v.east, v.north];})});
  }
  const inside = ({corners: [a, b, c]}, x, y) => {
    const side = (p, q) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]), [u, v, w] = [side(a, b), side(b, c), side(c, a)];
    return (u > 0 && v > 0 && w > 0) || (u < 0 && v < 0 && w < 0);
  };
  const all = triangles.flatMap(({corners}) => corners), range = axis => [Math.min(...all.map(p => p[axis])) - 60, Math.max(...all.map(p => p[axis])) + 60];
  const [[x0, x1], [y0, y1]] = [range(0), range(1)], wrong = [];
  let points = 0;
  for (let x = x0; x < x1; x += step) for (let y = y0; y < y1; y += step) {
    const near = lines.map(line => {const [metres, half] = away(line, x, y); return metres - half;});
    if (near.some(gap => Math.abs(gap) < slack)) continue;
    const left = new Set(lines.filter((_, index) => near[index] < 0));
    let layers = 0;
    while (left.size) {
      const reached = [[...left][0]]; left.delete(reached[0]); layers++;
      while (reached.length) {const line = reached.pop(); for (const other of [...left]) if (line.near.includes(other)) {left.delete(other); reached.push(other);}}
    }
    const hits = triangles.filter(triangle => inside(triangle, x, y)).length;
    points++;
    if (hits !== layers) wrong.push(`${Math.round(x)}, ${Math.round(y)}: ${hits} for ${layers}`);
  }
  return {points, wrong, meshes, lines, triangles};
}

test('a lone corridor is as wide as asked, climbs level at both ends and is round where nothing goes on', () => {
  const [mesh] = corridorRibbons(network({a: [0, 0, 300], b: [3000, 0, 600]}, [['a', 'b', 300]]));
  close(mesh.length, 3000, .01); close(mesh.middle[2], 450);
  assert.equal(mesh.positions.length, mesh.edge.length); assert.equal(mesh.positions.length, mesh.along.length);
  assert.ok(mesh.indices.every(index => index >= 0 && index < mesh.positions.length));
  const local = mesh.positions.map(([longitude, latitude, height]) => {const {east, north} = localVector(CENTRE, {longitude, latitude}); return [east, north, height];});
  close(Math.min(...local.map(p => p[0])), -150, .05); close(Math.max(...local.map(p => p[0])), 3150, .05);
  close(Math.max(...local.map(p => p[1])), 150, .05); close(Math.min(...local.map(p => p[1])), -150, .05);
  for (const [index, [x, y, height]] of local.entries()) {
    const past = Math.max(0, -x, x - 3000);
    close(Math.abs(mesh.edge[index]), Math.hypot(past, y) / 150, .002);
    if (past > 1) close(height, x < 0 ? 300 : 600, 1e-6);
  }
  const middle = local.filter(([x]) => Math.abs(x - 1500) < 200);
  assert.ok(middle.length, 'a climb has rows along the way'); for (const [x, , height] of middle) close(height, 300 + 300 * (3 * (x / 3000) ** 2 - 2 * (x / 3000) ** 3), .01);
});

test('a bend is one band along the curve that is flown, half of it with each link', () => {
  const bend = network({a: [-3000, 0], n: [0, 0], b: [2598, 1500]}, [['a', 'n'], ['n', 'b']]);
  const {points, wrong, meshes, lines} = covered(bend);
  assert.ok(points > 3000); assert.deepEqual(wrong, []);
  const curve = lines.find(line => line.sweep);
  close(curve.radius, 2000, 1); close(Math.abs(curve.sweep), Math.PI / 6, 1e-3);
  assert.equal(lines.length, 3);
  // The edge runs through without a step: the last row of one link is the first of the other.
  const rows = meshes.map(mesh => new Set(mesh.positions.map(p => p.map(v => v.toFixed(7)).join())));
  assert.ok([...rows[0]].filter(row => rows[1].has(row)).length >= 2);
  assert.ok(meshes.every(mesh => mesh.edge.includes(1) && mesh.edge.includes(-1)));
});

test('where corridors meet every spot belongs to one of them', () => {
  const places = {west: [-4000, 0], n: [0, 0], east: [4000, 300], north: [1200, 3800], south: [2600, -3000]};
  const cases = {
    fork: [['west', 'n'], ['n', 'east'], ['n', 'south']],
    crossing: [['west', 'n'], ['n', 'east'], ['n', 'north'], ['n', 'south']],
    'of three widths': [['west', 'n', 400], ['n', 'east', 300], ['n', 'south', 160]],
    'without any curve': [['n', 'north'], ['n', 'south']],
    'beside each other': [['n', 'east'], ['n', 'south'], ['east', 'south']],
  };
  for (const [name, roads] of Object.entries(cases)) {
    const {points, wrong} = covered(network(places, roads), {step: 31});
    assert.ok(points > 3000, name);
    assert.ok(wrong.length <= points * 1e-3, `${name}: ${wrong.length} of ${points}, ${wrong.slice(0, 5)}`);
  }
});

test('the corridor to a vertiport ends at its last climb and parts from the cruise corridor like any other', () => {
  const places = {west: [-4000, 0], n: [0, 0], east: [4000, 300], 'end 1': [1700, -900], 'end 2': [-500, 1400]};
  const {points, wrong, meshes} = covered(network(places, [['west', 'n'], ['n', 'east'], ['n', 'end 1'], ['n', 'end 2']]), {step: 19});
  assert.ok(wrong.length <= points * 1e-3, `${wrong.length} of ${points}, ${wrong.slice(0, 5)}`);
  // Its far end is round: there are corners beyond the end, none farther than half the width.
  const far = meshes[2].positions.map(([longitude, latitude]) => {const {east, north} = localVector(CENTRE, {longitude, latitude}); return Math.hypot(east, north);});
  close(Math.max(...far), Math.hypot(1700, 900) + 150, 1.5);
});

test('corridors that share no place pass over each other', () => {
  const crossing = network({a: [-2000, 0], b: [2000, 0], c: [0, -2000, 500], d: [0, 2000, 500]}, [['a', 'b'], ['c', 'd']]);
  const {wrong, meshes} = covered(crossing);
  assert.deepEqual(wrong, [], 'both are whole where they cross');
  assert.ok(meshes.every(mesh => mesh.edge.every(value => Math.abs(value) <= 1)) && meshes[1].positions.every(p => p[2] === 500));
});

test('an edge is drawn where a corridor ends and not where two part', () => {
  const {meshes, lines, triangles} = covered(network({west: [-4000, 0], n: [0, 0], east: [4000, 900], south: [4000, -900]}, [['west', 'n'], ['n', 'east'], ['n', 'south']]), {step: 97});
  const origin = middleLines(network({west: [-4000, 0], n: [0, 0], east: [4000, 900], south: [4000, -900]}, [['west', 'n'], ['n', 'east'], ['n', 'south']])).origin;
  let ends = 0, seams = 0;
  for (const mesh of meshes) for (const [index, [longitude, latitude]] of mesh.positions.entries()) {
    const {east, north} = localVector(origin, {longitude, latitude}), nearest = Math.min(...lines.map(line => away(line, east, north)[0]));
    if (Math.abs(mesh.edge[index]) === 1) {ends++; close(nearest, 150, .6);} else if (Math.abs(mesh.edge[index]) > .02) {seams++; assert.ok(nearest < 150 + .6);}
  }
  assert.ok(ends > 20 && seams > 5 && triangles.length > 20);
});

test('nothing to draw answers nothing, and a road without length is left out', () => {
  assert.deepEqual(corridorRibbons([]), []);
  const [mesh, none] = corridorRibbons(network({a: [0, 0], b: [2000, 0], c: [2000, 0]}, [['a', 'b'], ['b', 'c']]));
  assert.equal(none, null); assert.ok(mesh.indices.length > 0 && mesh.positions.flat().every(Number.isFinite));
});

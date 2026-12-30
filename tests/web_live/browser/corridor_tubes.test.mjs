import test from 'node:test';
import assert from 'node:assert/strict';
import {TUBE_RISE_M, corridorTubes, middleLines, tubeSide} from '../../../visualization/web/corridor_tubes.js';
import {localVector, toDegrees} from '../../../visualization/web/route_geometry.js';

const CENTRE = {longitude: 127, latitude: 37.5};
const at = ([east, north, height = 300]) => {const [longitude, latitude] = toDegrees(CENTRE, east, north, height); return {longitude, latitude, height};};
// Roads between named places, {name: [east, north, height]}, as [from, to, width]; a place whose name begins with "end" is none.
const network = (places, roads) => roads.map(([from, to, width = 300]) => ({from: at(places[from]), to: at(places[to]), places: [from, to].map(name => (name.startsWith('end') ? null : name)), width}));
const local = positions => positions.map(([longitude, latitude, height]) => {const {east, north} = localVector(CENTRE, {longitude, latitude}); return [east, north, height];});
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
// Every point of a fine grid lies under as many triangles of a top, and over as many of an underside, as there are corridors that do not make room for each other:
// one on all the ground within half a width of a middle line, none elsewhere. `slack` metres beside an edge are left out.
function covered(roads, {step = 23, slack = 2} = {}) {
  const {origin, lines} = middleLines(roads), meshes = corridorTubes(roads), triangles = [];
  for (const [road, mesh] of meshes.entries()) for (let k = 0; k < (mesh?.indices.length ?? 0); k += 3) {
    const corners = [0, 1, 2].map(n => {const [longitude, latitude] = mesh.positions[mesh.indices[k + n]], v = localVector(origin, {longitude, latitude}); return [v.east, v.north];});
    const [[ax, ay], [bx, by], [cx, cy]] = corners, turned = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    // Corners run counter-clockwise as seen from outside: from above on the top, the other way round below.
    if (Math.abs(turned) > 1e-6) triangles.push({road, corners, top: turned > 0});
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
    const hits = triangles.filter(triangle => inside(triangle, x, y)), tops = hits.filter(({top}) => top).length;
    points++;
    if (tops !== layers || hits.length !== 2 * layers) wrong.push(`${Math.round(x)}, ${Math.round(y)}: ${tops} of ${hits.length} for ${layers}`);
  }
  return {points, wrong, meshes, lines, triangles};
}

// Every edge of a closed body belongs to two triangles, once each way. Corners in one place are one. At a round end the row
// across has one edge where the round has two, on one straight line: three above and three below.
const ROUND_END = 6;
function open(meshes) {
  const edges = new Map(), name = ([longitude, latitude, height]) => `${longitude.toFixed(8)},${latitude.toFixed(8)},${height.toFixed(3)}`;
  for (const mesh of meshes) for (let k = 0; k < mesh.indices.length; k += 3) {
    const [a, b, c] = [0, 1, 2].map(n => name(mesh.positions[mesh.indices[k + n]]));
    if (a === b || b === c || c === a) continue;
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      if (edges.get(`${to} ${from}`)) edges.set(`${to} ${from}`, edges.get(`${to} ${from}`) - 1);
      else edges.set(`${from} ${to}`, (edges.get(`${from} ${to}`) ?? 0) + 1);
    }
  }
  return [...edges.values()].reduce((sum, left) => sum + left, 0);
}

test('the side of a tube is level on top and a quarter of a circle down to its edge', () => {
  const side = tubeSide(150, 38, 150);
  assert.deepEqual(side[0].slice(0, 4), [112, 38, 0, 1]); close(side.at(-1)[0], 150); close(side.at(-1)[1], 0);
  for (const [out, up, beyond, high] of side) {close(Math.hypot(out - 112, up), 38); close(Math.hypot(beyond, high), 1);}
  // What a neighbour takes over ends there, at the height the whole one has.
  const taken = tubeSide(150, 38, 130);
  assert.ok(taken.every(([out]) => out <= 130)); close(Math.hypot(taken.at(-1)[0] - 112, taken.at(-1)[1]), 38);
  assert.ok(tubeSide(150, 38, 60).every(([out, up]) => out === 60 && up === 38));
  // The light goes down over the whole width, and what it does at a spot depends on nothing but how far out that is.
  const leans = [...[0, 30, 60, 90, 112].map(far => tubeSide(150, 38, far)[0][4]), ...side.slice(1).map(corner => corner[4])];
  assert.ok(leans[0] === 0 && leans.every((lean, k) => !k || lean > leans[k - 1])); close(leans.at(-1), 1); close(leans[2], 60 / 112 * leans[4]);
});

test('a lone corridor is a closed tube as wide as asked, climbs level at both ends and is round where nothing goes on', () => {
  const [mesh] = corridorTubes(network({a: [0, 0, 300], b: [3000, 0, 600]}, [['a', 'b', 300]]));
  close(mesh.length, 3000, .01); close(mesh.middle[2], 450);
  assert.equal(mesh.positions.length, mesh.normals.length); assert.equal(mesh.positions.length, mesh.leans.length);
  assert.ok(Math.min(...mesh.leans) === -1 && Math.max(...mesh.leans) === 1, 'to the right of the middle less than nothing'); assert.equal(mesh.strength, undefined, 'all of it is there');
  assert.ok(mesh.indices.every(index => index >= 0 && index < mesh.positions.length));
  assert.equal(open([mesh]), 2 * ROUND_END, 'no gap anywhere in it');
  const corners = local(mesh.positions);
  close(Math.min(...corners.map(p => p[0])), -150, .05); close(Math.max(...corners.map(p => p[0])), 3150, .05);
  close(Math.max(...corners.map(p => p[1])), 150, .05); close(Math.min(...corners.map(p => p[1])), -150, .05);
  close(Math.max(...corners.map(p => p[2])), 600 + TUBE_RISE_M); close(Math.min(...corners.map(p => p[2])), 300 - TUBE_RISE_M);
  for (const [index, [x, y, height]] of corners.entries()) {
    const past = Math.max(0, -x, x - 3000), out = Math.hypot(past, y), [east, north, up] = mesh.normals[index], along = Math.min(1, Math.max(0, x / 3000));
    close(Math.hypot(east, north, up), 1, 1e-6);
    assert.ok(east * (x < 0 ? x : past) + north * y > -1e-6, 'it faces outwards');
    const stands = height - 300 - 300 * (3 * along ** 2 - 2 * along ** 3), level = 150 - TUBE_RISE_M;
    assert.ok(Math.abs(stands) < .01 || Math.sign(stands) === Math.sign(up));
    close(Math.abs(stands), Math.sqrt(TUBE_RISE_M ** 2 - Math.max(0, out - level) ** 2) || 0, .6);
  }
});

test('a bend is one tube along the curve that is flown, half of it with each link', () => {
  const bend = network({a: [-3000, 0], n: [0, 0], b: [2598, 1500]}, [['a', 'n'], ['n', 'b']]);
  const {points, wrong, meshes, lines} = covered(bend);
  assert.ok(points > 3000); assert.deepEqual(wrong, []);
  const curve = lines.find(line => line.sweep);
  close(curve.radius, 2000, 1); close(Math.abs(curve.sweep), Math.PI / 6, 1e-3);
  assert.equal(lines.length, 3);
  // The edge runs through without a step: the last row of one link is the first of the other.
  const rows = meshes.map(mesh => new Set(mesh.positions.map(p => p.map(v => v.toFixed(7)).join())));
  assert.ok([...rows[0]].filter(row => rows[1].has(row)).length >= 8);
  assert.equal(open(meshes), 2 * ROUND_END, 'and no wall stands where the next goes on');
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
  close(Math.min(...meshes[1].positions.map(p => p[2])), 500 - TUBE_RISE_M); close(Math.max(...meshes[0].positions.map(p => p[2])), 300 + TUBE_RISE_M);
});

test('where corridors part both have the same height, and none has a side inside the other', () => {
  const {meshes, lines} = covered(network({west: [-4000, 0], n: [0, 0], east: [4000, 900], south: [4000, -900]}, [['west', 'n'], ['n', 'east'], ['n', 'south']]), {step: 97});
  let sides = 0, seams = 0;
  for (const mesh of meshes) for (const [index, [longitude, latitude, height]] of mesh.positions.entries()) {
    const {east, north} = localVector(middleLines(network({west: [-4000, 0], n: [0, 0], east: [4000, 900], south: [4000, -900]}, [['west', 'n'], ['n', 'east'], ['n', 'south']])).origin, {longitude, latitude});
    const nearest = Math.min(...lines.map(line => away(line, east, north)[0]));
    assert.ok(nearest < 150 + .6);
    if (nearest > 112.6) {sides++; close(Math.hypot(nearest - 112, height - 300), TUBE_RISE_M, 1.2);} else {seams++; close(Math.abs(height - 300), TUBE_RISE_M, .1); close(Math.abs(mesh.normals[index][2]), 1, .02);}
  }
  assert.ok(sides > 50 && seams > 50);
});

test('the corridor to a vertiport grows narrow once it is clear of the others and comes out of nothing at its end', () => {
  const nose = {half: 40, rise: 13, melt: 260};
  const roads = network({west: [-4000, 0], n: [0, 0], east: [4000, 300], 'end 1': [1300, -2600]}, [['west', 'n'], ['n', 'east'], ['n', 'end 1']]);
  roads[2].nose = nose;
  const meshes = corridorTubes(roads), [, , mesh] = meshes, corners = local(mesh.positions), long = Math.hypot(1300, 2600);
  assert.equal(meshes[0].strength, undefined); assert.equal(mesh.strength.length, mesh.positions.length);
  const spots = corners.map(([x, y, height], index) => ({along: (x * 1300 - y * 2600) / long, aside: Math.abs(x * 2600 + y * 1300) / long, height, strength: mesh.strength[index]}));
  const end = spots.filter(({along}) => along > long - 1 && along < long + 1);
  close(Math.max(...end.map(({aside}) => aside)), nose.half, .1); close(Math.max(...end.map(({height}) => height)), 300 + nose.rise, .01);
  assert.ok(end.every(({strength}) => strength === 0) && spots.filter(({along}) => along > 0 && along < long - nose.melt - 1).every(({strength}) => strength > .999));
  // Beside the others it is as wide as they are, so what they share has no step.
  const beside = spots.filter(({along}) => along > long - 1700 && along < long - 900);
  assert.ok(beside.length && beside.every(({aside}) => aside < 151)); close(Math.max(...spots.map(({height}) => height)), 300 + TUBE_RISE_M);
  const wide = [2000, 2400, 2800].map(from => Math.max(...spots.filter(({along}) => along >= from && along < from + 200).map(({aside}) => aside)));
  assert.ok(wide[0] >= wide[1] && wide[1] > wide[2], `${wide}`);
});

test('a city junction omits collapsed faces without allocating a Set per triangle',()=>{
  const roads=network({w:[-2100,-220],j:[0,0],e:[2100,220],s:[380,-1500]},[['w','j'],['j','e'],['j','s']]);
  const NativeSet=globalThis.Set;
  let sets=0,meshes;
  try{
    globalThis.Set=class extends NativeSet {
      constructor(values){
        super(values);
        if(values?.length===3&&typeof values[0]==='number')sets++;
      }
    };
    meshes=corridorTubes(roads);
  }finally{globalThis.Set=NativeSet;}
  for(const {indices,positions} of meshes){
    assert.ok(indices.length>300&&indices.length%3===0);
    for(let i=0;i<indices.length;i+=3){
      const [a,b,c]=indices.slice(i,i+3);
      assert.ok(a!==b&&b!==c&&a!==c&&Math.max(a,b,c)<positions.length);
    }
  }
  assert.equal(sets,0);
});

test('nothing to draw answers nothing, and a road without length is left out', () => {
  assert.deepEqual(corridorTubes([]), []);
  const [mesh, none] = corridorTubes(network({a: [0, 0], b: [2000, 0], c: [2000, 0]}, [['a', 'b'], ['b', 'c']]));
  assert.equal(none, null); assert.ok(mesh.indices.length > 0 && mesh.positions.flat().every(Number.isFinite));
});

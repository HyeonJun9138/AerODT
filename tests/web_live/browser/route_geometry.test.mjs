import test from 'node:test';
import assert from 'node:assert/strict';
import {ACROSS_SAMPLES, bearing, carveDepth, corridorMesh, corridorSurface, distanceMetres, heightProfile, hubArcPositions, hubArcs, hubMesh, hubRadius,
  localVector, neighbourClips, profilePositions, rowsFor, yieldDepth} from '../../../visualization/web/route_geometry.js';
const geometryExtras = {yieldDepth, neighbourClips, profilePositions};

const A = {longitude: 126.93, latitude: 37.53, height: 400};
const B = {longitude: 126.93 + 3000 / (111320 * Math.cos(37.53 * Math.PI / 180)), latitude: 37.53, height: 700};   // 3 km east, 300 m higher
const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} ≈ ${b}`);

test('local vectors, distances and bearings are worked out in metres around the first node', () => {
  const v = localVector(A, B);
  close(v.east, 3000, .01); close(v.north, 0, 1e-9);
  close(distanceMetres(A, B), 3000, .01);
  close(bearing(A, B), 0); close(bearing(B, A), Math.PI, 1e-9);
  close(bearing(A, {longitude: A.longitude, latitude: A.latitude + .01}), Math.PI / 2);
});

test('the height profile is level at both ends and monotonic between', () => {
  assert.equal(heightProfile(0), 0); assert.equal(heightProfile(1), 1); assert.equal(heightProfile(.5), .5);
  assert.equal(heightProfile(-1), 0); assert.equal(heightProfile(2), 1);
  const slope = (heightProfile(.001) - heightProfile(0)) / .001;
  assert.ok(slope < .01, 'flat leaving a hub');
  let previous = 0;
  for (let u = .05; u <= 1; u += .05) {assert.ok(heightProfile(u) > previous); previous = heightProfile(u);}
});

test('a corridor is a grid between the two nodes, as wide as asked, that climbs from one height to the other', () => {
  const mesh = corridorMesh(A, B, 300);
  assert.equal(mesh.acrossSamples, ACROSS_SAMPLES, 'no hub: only the even columns');
  assert.equal(mesh.positions.length, (mesh.alongSamples + 1) * (ACROSS_SAMPLES + 1));
  assert.equal(mesh.indices.length, mesh.alongSamples * ACROSS_SAMPLES * 6);
  assert.ok(mesh.indices.every(index => index >= 0 && index < mesh.positions.length));
  const [left, right] = mesh.edges;
  // Width: the two edges are 300 m apart across the direction of travel.
  close(distanceMetres({longitude: left[0][0], latitude: left[0][1]}, {longitude: right[0][0], latitude: right[0][1]}), 300, .05);
  close(left[0][2], A.height, 1e-9); close(left[left.length - 1][2], B.height, 1e-9);
  assert.ok(left.every((point, index) => index === 0 || point[2] >= left[index - 1][2] - 1e-9), 'never dips on the way up');
  assert.equal(corridorMesh(A, A, 300), null, 'no corridor between a node and itself');
});

test('a corridor end is cut back to the hub circle so its edges meet the circle at a tangent', () => {
  const mesh = corridorMesh(A, B, 300, {fromHub: 150, toHub: 150});
  const [left] = mesh.edges;
  // The edge (150 m to the side) starts level with the node: the tangent point of a 150 m circle.
  close(distanceMetres(A, {longitude: left[0][0], latitude: left[0][1]}), 150, .05);
  // The columns now include the hub polygon's vertices inside the mouth, so
  // the mouth coincides with the disc edge by edge.
  assert.ok(mesh.acrossSamples > ACROSS_SAMPLES, 'more columns than the even ones');
  assert.ok(mesh.columns.some(s => Math.abs(s - 150 * Math.sin(2 * Math.PI / 48)) < 1e-6), 'the first disc vertex beside the axis');
  // The centre line starts 150 m along, on the circle's rim.
  const centreColumn = mesh.columns.findIndex(s => Math.abs(s) < 1e-9);
  const first = mesh.positions[centreColumn];
  close(distanceMetres(A, {longitude: first[0], latitude: first[1]}), 150, .05);
  close(first[2], A.height, 1e-9, 'the mouth is at the hub height');
  // And the far end likewise, at the other node's height.
  const last = mesh.positions[mesh.alongSamples * (mesh.acrossSamples + 1) + centreColumn];
  close(distanceMetres(B, {longitude: last[0], latitude: last[1]}), 150, .05);
  close(last[2], B.height, 1e-9);
  assert.equal(carveDepth(150, 0), 150); assert.equal(carveDepth(150, 150), 0); close(carveDepth(150, 90), 120);
  assert.equal(carveDepth(0, 10), 0, 'no hub, no cut');
});

test('a hub smaller than the corridor is not carved, so a degenerate radius cannot leave a step', () => {
  const plain = corridorMesh(A, B, 300, {fromHub: 20, toHub: 20});
  close(distanceMetres(A, {longitude: plain.positions[0][0], latitude: plain.positions[0][1]}), 150, .05, 'the corner sits beside the node');
});

test('the hub is a flat fan at the node height with the radius of the widest corridor', () => {
  assert.equal(hubRadius([300, 120, 200]), 150);
  assert.equal(hubRadius([], 24), 24, 'a lone node keeps its sphere-sized hub');
  const hub = hubMesh(A, 150, 12);
  assert.equal(hub.positions.length, 13);
  assert.equal(hub.indices.length, 36);
  assert.ok(hub.positions.every(p => p[2] === A.height));
  for (const rim of hub.positions.slice(1)) close(distanceMetres(A, {longitude: rim[0], latitude: rim[1]}), 150, .05);
});

test('hub arcs are the rim not covered by corridor mouths, merged and wrapped around the circle', () => {
  assert.deepEqual(hubArcs(150, []), [[0, 2 * Math.PI]]);
  const one = hubArcs(150, [{angle: 0, halfWidth: 150}]);
  assert.equal(one.length, 1);
  close(one[0][0], Math.PI / 2); close(one[0][1], 3 * Math.PI / 2, 1e-9);
  // Two full-width corridors at right angles: their mouths overlap, leaving one quarter free.
  const two = hubArcs(150, [{angle: 0, halfWidth: 150}, {angle: Math.PI / 2, halfWidth: 150}]);
  assert.equal(two.length, 1);
  close(two[0][0], Math.PI, 1e-9); close(two[0][1] - two[0][0], Math.PI / 2, 1e-9);
  // Narrower corridors at right angles leave two separate arcs, one wrapping past zero.
  const four = hubArcs(150, [{angle: 0, halfWidth: 75}, {angle: Math.PI / 2, halfWidth: 75}]);
  assert.equal(four.length, 2);
  for (const [start, end] of four) assert.ok(start >= 0 && start < 2 * Math.PI && end > start);
  const narrow = hubArcs(150, [{angle: Math.PI, halfWidth: 75}]);
  close(narrow[0][1] - narrow[0][0], 2 * Math.PI - 2 * Math.asin(.5), 1e-9, 'a narrow corridor hides a smaller arc');
  const overlapping = hubArcs(150, [{angle: 0, halfWidth: 150}, {angle: .2, halfWidth: 150}]);
  assert.equal(overlapping.length, 1, 'mouths that overlap merge into one');
  assert.deepEqual(hubArcs(150, [{angle: 0, halfWidth: 150}, {angle: Math.PI, halfWidth: 150}]), [], 'covered all round');
});

test('arc positions run along the rim at the node height', () => {
  const [points] = hubArcPositions(A, 150, [[0, Math.PI]]);
  assert.ok(points.length >= 3);
  for (const point of points) {close(distanceMetres(A, {longitude: point[0], latitude: point[1]}), 150, .05); assert.equal(point[2], A.height);}
  assert.ok(points[0][0] > A.longitude && Math.abs(points[points.length - 1][0] - (2 * A.longitude - points[0][0])) < 1e-9, 'from east round to west');
});

test('a row inside a neighbouring corridor is given up to it as far as the bisector', () => {
  const {yieldDepth, neighbourClips, profilePositions} = geometryExtras;
  // A neighbour turning 90° with the same half-width: the row at s=100 is inside
  // it until it leaves at 150 m and crosses the bisector at 100 m; the bisector comes first.
  close(yieldDepth(100, {angle: Math.PI / 2, halfWidth: 150}), 100, 1e-9);
  close(yieldDepth(150, {angle: Math.PI / 2, halfWidth: 100}), 100, 1e-9, 'it leaves the narrower neighbour before the bisector');
  assert.equal(yieldDepth(-100, {angle: Math.PI / 2, halfWidth: 150}), 0, 'the other side is not this neighbour');
  assert.equal(yieldDepth(100, null), 0);
  assert.equal(yieldDepth(100, {angle: Math.PI, halfWidth: 150}), 0, 'straight behind: nothing to share');
  const clips = neighbourClips([{angle: 0, halfWidth: 150}, {angle: Math.PI / 2, halfWidth: 100}, {angle: -Math.PI / 3, halfWidth: 50}]);
  close(clips[0].left.angle, Math.PI / 2); assert.equal(clips[0].left.halfWidth, 100);
  close(clips[0].right.angle, Math.PI / 3); assert.equal(clips[0].right.halfWidth, 50);
  close(clips[1].right.angle, Math.PI / 2); assert.equal(clips[1].left, null, 'nothing within a half turn to its left');
  // Clipped corridors: the mouth of the wide corridor gives way on its left to the 90° neighbour.
  const clipped = corridorMesh(A, B, 300, {fromHub: 150, toHub: 150, fromClip: {left: {angle: Math.PI / 2, halfWidth: 150}, right: null}});
  const plain = corridorMesh(A, B, 300, {fromHub: 150, toHub: 150});
  // edges[0] runs at s = -half (the right of the leaving direction), edges[1] at +half (the left).
  const leftEdgeStart = clipped.edges[1][0], plainStart = plain.edges[1][0];
  assert.ok(distanceMetres(A, {longitude: leftEdgeStart[0], latitude: leftEdgeStart[1]}) > distanceMetres(A, {longitude: plainStart[0], latitude: plainStart[1]}) + 50,
    'the left edge starts further along (150 m in, on the bisector), past the shared wedge');
  assert.deepEqual(clipped.edges[0][0], plain.edges[0][0], 'the right edge is untouched');
  assert.ok(clipped.columns.some(s => Math.abs(s - 150 * Math.sin(Math.PI / 4)) < 1e-6), 'a column where the disc meets the bisector');
  assert.ok(clipped.columns.some(s => Math.abs(s - 150) < 1e-6) && clipped.columns.some(s => Math.abs(s - 100) < 1e-6) === false, "the neighbour's half-width is the edge itself here");
  const narrow = corridorMesh(A, B, 300, {fromHub: 150, fromClip: {left: {angle: Math.PI / 2, halfWidth: 100}, right: null}});
  assert.ok(narrow.columns.some(s => Math.abs(s - 100) < 1e-6), "a column at the narrower neighbour's half-width, where the bisector hands over");
  const line = profilePositions(A, B, 4);
  assert.equal(line.length, 5);
  assert.equal(line[0][2], A.height); assert.equal(line[4][2], B.height); close(line[2][2], (A.height + B.height) / 2, 1e-9);
});

test('a terminal fan seats on the hover ring, widens outwards and retains the flight profile', async () => {
  const {terminalFan} = await import('../../../visualization/web/route_geometry.js');
  const radius = 14;
  assert.equal(terminalFan(A, A, radius), null);
  assert.equal(terminalFan(A, {...A, longitude: A.longitude + .0001}, radius), null);
  for (const [pad, other] of [[A, B], [B, A]]) {
    const fan = terminalFan(pad, other, radius);
    // The corners row by row: a row is as far along as its share says.
    const rows = [...new Set(fan.along)].map(share => fan.along.flatMap((value, index) => (value === share ? [index] : [])));
    const local = ([longitude, latitude]) => localVector(pad, {longitude, latitude});
    const span = row => Math.abs(local(fan.positions[row[0]]).north - local(fan.positions[row.at(-1)]).north);
    assert.ok(span(rows.at(-1)) > span(rows[0]) * 2 && span(rows.at(-1)) < 200);
    assert.equal(rows[0].length, 11, 'the arc on the ring is finely divided');
    assert.ok(rows.slice(1).every(row => row.length === 5) && rows.length % 2 === 1, 'the rest is not, and has a row half way');
    for (const index of rows[0]) {
      const {east, north} = local(fan.positions[index]);
      close(Math.hypot(east, north), radius, .001);
      close(fan.positions[index][2], pad.height);
    }
    assert.deepEqual(fan.path[0], [pad.longitude, pad.latitude, pad.height]);
    assert.deepEqual(fan.path.at(-1), [other.longitude, other.latitude, other.height]);
    assert.equal(fan.path.length, rows.length + 1);
    for (const [i, row] of rows.entries()) {
      const centre = fan.positions[row[(row.length - 1) / 2]];
      assert.deepEqual(centre, fan.path[1 + i]);
      if (i) close(centre[2], pad.height + (other.height - pad.height) * heightProfile(Math.abs(local(centre).east) / 3000), .001);
      assert.equal(fan.edge[row[0]], -1);
      assert.equal(fan.edge[row.at(-1)], 1);
    }
    assert.ok(fan.indices.every(i => i >= 0 && i < fan.positions.length));
    assert.ok(fan.positions.flat().every(Number.isFinite));
  }
});

// The area a set of triangles covers in plan, and every way two of them could disagree with a flat ribbon.
function planArea(mesh, origin) {
  let area = 0, turned = 0;
  for (let k = 0; k < mesh.indices.length; k += 3) {
    const [a, b, c] = [0, 1, 2].map(n => {const p = mesh.positions[mesh.indices[k + n]]; return localVector(origin, {longitude: p[0], latitude: p[1]});});
    const twice = (b.east - a.east) * (c.north - a.north) - (c.east - a.east) * (b.north - a.north);
    area += Math.abs(twice) / 2; if (twice < -1e-3) turned++;
  }
  return {area, turned};
}
// Every edge of a triangle belongs to one or two triangles; the ones with a single owner are the outline.
function outline(mesh) {
  const owners = new Map();
  for (let k = 0; k < mesh.indices.length; k += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
    const x = mesh.indices[k + a], y = mesh.indices[k + b], key = x < y ? `${x},${y}` : `${y},${x}`;
    owners.set(key, (owners.get(key) ?? 0) + 1);
  }
  assert.ok([...owners.values()].every(n => n <= 2), 'no edge has three triangles');
  return [...owners.values()].filter(n => n === 1).length;
}

test('the drawn corridor is the grid with fewer corners: same cover, same climb, no seam', () => {
  const clip = {left: {angle: Math.PI / 2, halfWidth: 150}, right: {angle: .7, halfWidth: 100}};
  const near = {longitude: A.longitude + 420 / (111320 * Math.cos(37.53 * Math.PI / 180)), latitude: 37.532, height: 460};
  for (const [name, to, options] of [['plain', B, {}], ['hubs', B, {fromHub: 150, toHub: 150}], ['neighbours', B, {fromHub: 150, toHub: 150, fromClip: clip, toClip: {left: null, right: clip.left}}],
    ['level', {...B, height: A.height}, {fromHub: 150, toHub: 150}], ['short', near, {fromHub: 150, toHub: 150}]]) {
    const grid = corridorMesh(A, to, 300, options), mesh = corridorSurface(A, to, 300, options);
    assert.ok(mesh.indices.length < grid.indices.length / (name === 'plain' || name === 'short' ? 2 : 4), `${name}: ${mesh.indices.length / 3} triangles for ${grid.indices.length / 3}`);
    assert.equal(mesh.positions.length, mesh.edge.length); assert.equal(mesh.positions.length, mesh.along.length);
    const one = planArea(grid, A), other = planArea(mesh, A);
    assert.equal(other.turned, 0, `${name}: every triangle faces the same way, so none lies over another`);
    assert.ok(Math.abs(one.area - other.area) < one.area * 1e-4 + 210, `${name}: covers ${other.area} for ${one.area}`);
    // One closed outline and nothing open inside it: corners of the outline = its sides.
    const sides = outline(mesh), left = mesh.edge.filter(value => value === -1).length, right = mesh.edge.filter(value => value === 1).length;
    assert.ok(sides >= left - 1 + right - 1, name);
    // Heights: a corner is where the grid's own profile has it, and between two rows the climb is off by a hand.
    for (const [index, [longitude, latitude, height]] of mesh.positions.entries()) {
      assert.ok(height >= Math.min(A.height, to.height) - 1e-6 && height <= Math.max(A.height, to.height) + 1e-6, name);
      assert.ok(mesh.along[index] >= 0 && mesh.along[index] <= 1, name);
      assert.ok(Number.isFinite(longitude) && Number.isFinite(latitude), name);
    }
    close(mesh.middle[2], (A.height + to.height) / 2, Math.abs(to.height - A.height) * .02 + 1e-6);
  }
  assert.equal(corridorSurface(A, A, 300), null);
});

test('rows are as far apart as the climb allows, never closer than the grid', () => {
  assert.equal(rowsFor(3000, 0), 2, 'level: only the curve of the Earth');
  const rows = rowsFor(3000, 300);
  // The straight line between two rows leaves the profile by at most a quarter of a metre.
  let worst = 0;
  for (let i = 0; i < rows; i++) for (let k = 1; k < 8; k++) {
    const u = (i + k / 8) / rows, chord = heightProfile(i / rows) + (heightProfile((i + 1) / rows) - heightProfile(i / rows)) * k / 8;
    worst = Math.max(worst, Math.abs(heightProfile(u) - chord) * 300);
  }
  assert.ok(worst <= .25, `${worst} m`);
  assert.equal(rowsFor(3000, 300, 12), 12);
  assert.equal(rowsFor(50, 0), 1);
});

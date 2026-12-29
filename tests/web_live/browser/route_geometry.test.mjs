import test from 'node:test';
import assert from 'node:assert/strict';
import {cruiseEnd, distanceMetres, flownPath, flownTrack, heightProfile, localVector, profilePositions, rowsFor, spotsOn, terminalFan}
  from '../../../visualization/web/route_geometry.js';

const A = {longitude: 126.93, latitude: 37.53, height: 400};
const B = {longitude: 126.93 + 3000 / (111320 * Math.cos(37.53 * Math.PI / 180)), latitude: 37.53, height: 700};   // 3 km east, 300 m higher
const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} ≈ ${b}`);

test('local vectors and distances are worked out in metres around the first node', () => {
  const v = localVector(A, B);
  close(v.east, 3000, .01); close(v.north, 0, 1e-9);
  close(distanceMetres(A, B), 3000, .01);
});

test('the height profile is level at both ends and monotonic between', () => {
  assert.equal(heightProfile(0), 0); assert.equal(heightProfile(1), 1); assert.equal(heightProfile(.5), .5);
  assert.equal(heightProfile(-1), 0); assert.equal(heightProfile(2), 1);
  const slope = (heightProfile(.001) - heightProfile(0)) / .001;
  assert.ok(slope < .01, 'flat leaving a waypoint');
  let previous = 0;
  for (let u = .05; u <= 1; u += .05) {assert.ok(heightProfile(u) > previous); previous = heightProfile(u);}
});

test('a line along a link follows the profile from one height to the other', () => {
  const line = profilePositions(A, B, 4);
  assert.equal(line.length, 5);
  assert.equal(line[0][2], A.height); assert.equal(line[4][2], B.height); close(line[2][2], (A.height + B.height) / 2, 1e-9);
});

test('a climb ends on the way to the waypoint, at the waypoint\'s height, or at the waypoint itself', () => {
  const end = cruiseEnd(A, B, 800);
  close(distanceMetres(A, end), 800, .01); close(distanceMetres(end, B), 2200, .01);
  assert.equal(end.latitude, A.latitude); assert.equal(end.height, B.height);
  assert.deepEqual(cruiseEnd(A, B, 5000), B);
});

test('a planned way is drawn with its corners flown as curves', () => {
  const corner = {longitude: B.longitude, latitude: B.latitude + 3000 / 111320};
  const way = [[A.longitude, A.latitude, 400], [B.longitude, B.latitude, 400], [corner.longitude, corner.latitude, 700]], flown = flownPath(way);
  assert.deepEqual(flown[0], way[0]); for (const axis of [0, 1, 2]) close(flown.at(-1)[axis], way[2][axis], 1e-9);
  const local = flown.map(([longitude, latitude]) => localVector(A, {longitude, latitude}));
  for (const {east, north} of local.slice(1, -1)) close(Math.hypot(east - 1000, north - 2000), 2000, .1);
  assert.ok(Math.min(...local.map(({east, north}) => Math.hypot(east - 3000, north))) > 800, 'nobody flies over a corner of ninety degrees');
  assert.equal(flownPath(way.slice(0, 2)).length, 2);
});

test('a flight goes along the curves of its way from place to place, and to a place itself where it waits', () => {
  const corner = {longitude: B.longitude, latitude: B.latitude + 6000 / 111320}, places = [A, B, corner].map(({longitude, latitude}) => ({longitude, latitude}));
  const at = flownTrack(places), local = place => localVector(A, place), turned = Math.PI * 2000 / 4;   // half of the curve of ninety degrees
  const start = at(0, 0); close(start.longitude, A.longitude, 1e-12); close(start.heading, 90, .01);
  // Over the first place it is in the middle of the curve, half turned, on both legs alike.
  for (const over of [at(0, 1), at(1, 0)]) {
    const {east, north} = local(over);
    close(Math.hypot(east - 1000, north - 2000), 2000, .1); close(east - 1000, 2000 - north, .1); close(over.heading, 45, 3);
  }
  // Distances along the way: the straight of 1,000 m and half the curve make the first leg.
  close(local(at(0, .3)).east, .3 * (1000 + turned), 1); close(local(at(1, 1)).north, 6000, .01); close(at(1, .9).heading, 0, .01);
  let previous = at(1, 0).heading;
  for (let share = .02; share <= 1; share += .02) {const {heading} = at(1, share); assert.ok(heading <= previous + 1e-9, 'it turns one way'); previous = heading;}
  const waiting = flownTrack(places, [1]);
  for (const over of [waiting(0, 1), waiting(1, 0)]) {close(over.longitude, B.longitude, 1e-9); close(over.latitude, B.latitude, 1e-9);}
  close(waiting(0, .5).heading, 90, .01); close(waiting(1, .5).heading, 0, .01);
  assert.deepEqual(spotsOn([[0, 0, 0], [0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 2]]), [0, 2, 4]); assert.deepEqual(spotsOn([]), []);
});

test('a terminal fan seats on the hover ring, widens outwards and retains the flight profile', () => {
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

test('rows are as far apart as the climb allows', () => {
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

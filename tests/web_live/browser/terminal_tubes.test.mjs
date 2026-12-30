import {covers} from './owned_files.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CLIMB_TUBE_M, PAD_TUBE_M, terminalTubes} from '../../../visualization/web/terminal_tubes.js';
import {heightProfile, localVector, toDegrees} from '../../../visualization/web/route_geometry.js';

const PAD = {longitude: 127, latitude: 37.5, base: 40, height: 70};
const top = (east, north, height = 345) => {const [longitude, latitude] = toDegrees(PAD, east, north, height); return {longitude, latitude, height};};
const way = (id, east, north, more = {}) => ({id, height: PAD.height, top: top(east, north), melt: 260, ...more});
const local = mesh => mesh.positions.map(([longitude, latitude, height]) => {const {east, north} = localVector(PAD, {longitude, latitude}); return [east, north, height];});
const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);

test('over the pad stands an upright tube with a round top', () => {
  const {upright, ways} = terminalTubes(PAD, []);
  assert.equal(ways.size, 0);
  const corners = local(upright);
  close(Math.min(...corners.map(p => p[2])), 40); close(Math.max(...corners.map(p => p[2])), 70 + PAD_TUBE_M);
  for (const [index, [x, y, z]] of corners.entries()) {
    close(Math.hypot(x, y, Math.max(0, z - 70)), PAD_TUBE_M, 1e-3);
    const [east, north, up] = upright.normals[index];
    close(Math.hypot(east, north, up), 1); close(east * x + north * y + up * Math.max(0, z - 70), PAD_TUBE_M, 1e-3);
  }
  assert.ok(upright.indices.every(index => index < corners.length) && upright.strength.every(value => value === 1));
});

test('a climb is a round tube along the height that is flown, a little thicker where it ends, and thins out beyond', () => {
  const mesh = terminalTubes(PAD, [way('up', 800, 0)]).ways.get('up'), corners = local(mesh);
  assert.deepEqual(mesh.path[0], [PAD.longitude, PAD.latitude, 70]); close(localVector(PAD, {longitude: mesh.path.at(-1)[0], latitude: mesh.path.at(-1)[1]}).east, 800, .01); close(mesh.path.at(-1)[2], 345);
  assert.equal(mesh.path.length % 2, 1, 'it has a middle');
  for (const [longitude, latitude, height] of mesh.path) close(height, 70 + 275 * heightProfile(localVector(PAD, {longitude, latitude}).east / 800), .01);
  close(Math.max(...corners.filter(([x]) => x > 799).map(p => p[1])), CLIMB_TUBE_M, .01); close(Math.max(...corners.map(p => p[0])), 1060, .1);
  for (const [index, [x]] of corners.entries()) {
    close(Math.hypot(...mesh.normals[index]), 1);
    if (x < 800 - CLIMB_TUBE_M) assert.equal(mesh.strength[index], 1); else if (x > 1059) close(mesh.strength[index], 0);
  }
  const still = terminalTubes(PAD, [way('up', 800, 0, {melt: 0})]).ways.get('up');
  assert.ok(still.strength.every(value => value === 1), 'nothing goes on where there is no room');
});

test('tubes that leave one pad divide the room between them, and none has an end inside another', () => {
  const list = [way('a', 800, 0), way('b', 0, 800), way('c', -560, -560)], {upright, ways} = terminalTubes(PAD, list);
  const angle = ({top: at}) => {const {east, north} = localVector(PAD, at); return Math.atan2(north, east);};
  const along = (x, y, way) => x * Math.cos(angle(way)) + y * Math.sin(angle(way));
  for (const own of list) for (const [x, y] of local(ways.get(own.id))) {
    if (Math.hypot(x, y) > 40) continue;
    // Along its own way each corner is at least as far as along any other.
    for (const other of list) assert.ok(along(x, y, own) >= along(x, y, other) - .4, `${own.id} at ${x}, ${y}`);
  }
  assert.ok(Math.max(...local(upright).map(p => p[2])) <= 70 + PAD_TUBE_M + 1e-6);
  const beneath = local(upright).filter(([x, y]) => Math.abs(y) < 1e-3 && x > PAD_TUBE_M - 1e-3).map(p => p[2]);
  close(Math.max(...beneath), 70 - PAD_TUBE_M, 1e-3);
});

test('one that is flown from a lower height leaves the side of the upright tube, and one without length is none', () => {
  const {ways} = terminalTubes(PAD, [way('up', 800, 0), {...way('in', 0, 700), height: 55}, way('none', 5, 0)]);
  assert.deepEqual([...ways.keys()], ['up', 'in']);
  for (const [x, y] of local(ways.get('in')).slice(0, 12)) close(Math.hypot(x, y), PAD_TUBE_M, 1.2);
  assert.equal(ways.get('in').path[0][2], 55);
});

test('the bodies of the network belong to the map module', () => {
  const spec = JSON.parse(readFileSync(new URL('../../../platform/modules/visualization.module.json', import.meta.url), 'utf8'));
  for (const file of ['visualization/web/terminal_tubes.js', 'visualization/web/corridor_tubes.js']) assert.ok(covers(spec.owns, file), file);
});

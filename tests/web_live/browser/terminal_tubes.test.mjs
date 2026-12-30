import {covers} from './owned_files.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DECK_FADE_M, DECK_HALF_M, DECK_RISE_M, PAD_TUBE_M, TOP_HALF_M, TOP_RISE_M, padTube, wayTube} from '../../../visualization/web/terminal_tubes.js';
import {heightProfile, localVector, toDegrees} from '../../../visualization/web/route_geometry.js';

const DECK = {longitude: 127, latitude: 37.5, height: 70};
const at = (east, north, height = 345) => {const [longitude, latitude] = toDegrees(DECK, east, north, height); return {longitude, latitude, height};};
const local = mesh => mesh.positions.map(([longitude, latitude, height]) => {const {east, north} = localVector(DECK, {longitude, latitude}); return [east, north, height];});
const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);
// The corners of a body row by row, each with what is told of it.
const rowsOf = mesh => {
  const corners = local(mesh).map((place, index) => ({place, normal: mesh.normals[index], lean: mesh.leans?.[index], strength: mesh.strength[index]}));
  const across = mesh.indices[1] - mesh.indices[0];
  return Array.from({length: corners.length / across}, (_, row) => corners.slice(row * across, (row + 1) * across));
};

test('over the pad stands an upright tube, strongest on the deck and gone at the hover point', () => {
  const mesh = padTube({...DECK, base: 40}), corners = local(mesh);
  close(Math.min(...corners.map(p => p[2])), 40); close(Math.max(...corners.map(p => p[2])), 70);
  for (const [index, [x, y, z]] of corners.entries()) {
    close(Math.hypot(x, y), PAD_TUBE_M, 1e-3); close(mesh.strength[index], 1 - heightProfile((z - 40) / 30), 1e-6);
    close(mesh.normals[index][0] * x + mesh.normals[index][1] * y, PAD_TUBE_M, 1e-3);
  }
  assert.ok(mesh.indices.every(index => index < corners.length));
  assert.equal(padTube({...DECK, base: 70}).positions.length, 0, 'none without a height');
});

test('a way is one flat tube along the height that is flown, narrow over the deck and as wide as the corridor where it ends', () => {
  const mesh = wayTube({pads: [at(0, 0, 70)], end: at(1000, 0), melt: 260}), rows = rowsOf(mesh);
  assert.equal(mesh.positions.length, mesh.leans.length); assert.equal(mesh.positions.length, mesh.strength.length);
  const wide = row => Math.max(...row.map(({place}) => place[1])), middle = row => (Math.max(...row.map(({place}) => place[2])) + Math.min(...row.map(({place}) => place[2]))) / 2;
  close(wide(rows[0]), DECK_HALF_M, .01);
  for (const [index, row] of rows.entries()) {
    close(wide(row), -Math.min(...row.map(({place}) => place[1])), .01);   // as far to the right as to the left
    assert.ok(!index || wide(row) >= wide(rows[index - 1]) - .01, 'never narrower on the way up');
    const along = row.reduce((sum, {place}) => sum + place[0], 0) / row.length;
    close(middle(row), 70 + 275 * heightProfile(along / 1000), .5);
    for (const {normal, lean} of row) {close(Math.hypot(...normal), 1); assert.ok(Math.abs(lean) <= 1);}
  }
  const last = rows.at(-1);
  close(wide(last), TOP_HALF_M, .01); close(Math.max(...last.map(({place}) => place[2])) - 345, TOP_RISE_M, .01); close(Math.max(...last.map(({place}) => place[0])), 1260, .1);
  close(Math.max(...rows[0].map(({place}) => place[2])) - 70, DECK_RISE_M, .01);
  // The left side leans to the left, the right one to the right, and what faces up lies on top.
  for (const {place, normal, lean} of last) {assert.ok(Math.sign(lean) === Math.sign(place[1])); assert.ok(normal[2] * (place[2] - 345) >= -1e-9);}
  assert.deepEqual(mesh.middle.map(value => Number(value.toFixed(6))), toDegrees(DECK, 500, 0, 207.5).map(value => Number(value.toFixed(6))));
});

test('neither of its ends shows', () => {
  const strengths = rowsOf(wayTube({pads: [at(0, 0, 70)], end: at(1000, 0), melt: 260})).map(row => [row.reduce((sum, {place}) => sum + place[0], 0) / row.length, row[0].strength]);
  assert.equal(strengths[0][1], 0); assert.equal(strengths.at(-1)[1], 0);
  for (const [along, strength] of strengths) if (along > DECK_FADE_M + 5 && along < 999) assert.equal(strength, 1, `${along}`);
  const still = rowsOf(wayTube({pads: [at(0, 0, 70)], end: at(1000, 0)}));
  assert.ok(Math.max(...still.at(-1).map(({place}) => place[0])) < 1001, 'nothing goes on where there is no room');
});

test('all pads of a deck share it, from the middle between them', () => {
  const mesh = wayTube({pads: [at(-30, 40, 60), at(30, 40, 80), at(-30, -40, 60), at(30, -40, 80)], end: at(0, 900), melt: 100});
  const first = rowsOf(mesh)[0].map(({place}) => place);
  close(first.reduce((sum, [x]) => sum + x, 0) / first.length, 0, .01); close(first.reduce((sum, [, , z]) => sum + z, 0) / first.length, 70, .01);
  assert.equal(wayTube({pads: [at(0, 0, 70)], end: at(20, 0)}), null, 'one without length is none');
});

test('the triangles of a way face outwards', () => {
  const mesh = wayTube({pads: [at(0, 0, 70)], end: at(600, 500), melt: 200}), corners = local(mesh);
  let wrong = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = mesh.indices.slice(i, i + 3), [p, q, r] = [corners[a], corners[b], corners[c]];
    const [u, v] = [q.map((value, k) => value - p[k]), r.map((value, k) => value - p[k])];
    const across = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (Math.hypot(...across) > 1e-6 && across.reduce((sum, value, k) => sum + value * (mesh.normals[a][k] + mesh.normals[b][k] + mesh.normals[c][k]), 0) < 0) wrong++;
  }
  assert.equal(wrong, 0);
});

test('the bodies of the network belong to the map module', () => {
  const spec = JSON.parse(readFileSync(new URL('../../../platform/modules/visualization.module.json', import.meta.url), 'utf8'));
  for (const file of ['visualization/web/terminal_tubes.js', 'visualization/web/corridor_tubes.js']) assert.ok(covers(spec.owns, file), file);
});

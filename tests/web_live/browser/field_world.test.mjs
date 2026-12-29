import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CLEAR, fieldClearings, ownField} from '../../../visualization/web/field_world.js';
import {OWN_LANDMARKS} from '../../../visualization/web/city_infill.js';

const field = JSON.parse(readFileSync(new URL('../../../data/simulation/drone/gwangnaru_runway.json', import.meta.url), 'utf8')).field;
const metres = (a, b) => Math.hypot((a.latitude - b[0]) * 111320, (a.longitude - b[1]) * 111320 * Math.cos(b[0] * Math.PI / 180));
const inside = (ring, [lat, lon]) => {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a.latitude > lat !== b.latitude > lat && lon < (b.longitude - a.longitude) * (lat - a.latitude) / (b.latitude - a.latitude) + a.longitude) odd = !odd;
  }
  return odd;
};

test('nothing is planted on a pad, on a strip or before its ends', () => {
  const [pad, strip] = fieldClearings(field), {start, end, width_m: width} = field.runway;
  for (const p of pad) assert.ok(Math.abs(metres(p, field.pads[0].at) - CLEAR.pad) < .1);
  assert.equal(strip.length, 4);
  const north = (end[0] - start[0]) * 111320, east = (end[1] - start[1]) * 111320 * Math.cos(start[0] * Math.PI / 180), long = Math.hypot(north, east);
  const at = (along, off) => [start[0] + (north * along - east * off) / long / 111320,
    start[1] + (east * along + north * off) / long / 111320 / Math.cos(start[0] * Math.PI / 180)];
  for (const along of [-20, 0, long / 2, long, long + 20]) for (const off of [-width / 2, 0, width / 2]) assert.ok(inside(strip, at(along, off)), along + ' ' + off);
  assert.ok(!inside(strip, at(long / 2, width / 2 + 40)));
  assert.deepEqual(fieldClearings({}), []);
  assert.deepEqual(fieldClearings(null), []);
});

test('the houses of the register leave the landmarks the program models itself', () => {
  const root = new URL('../../../models/visual_assets/environment/ground_structures/', import.meta.url);
  const {places} = JSON.parse(readFileSync(new URL('index.json', root), 'utf8'));
  let seen = 0;
  for (const [place, {center: [lon, lat]}] of Object.entries(places))
    for (const item of JSON.parse(readFileSync(new URL(place + '/structures.json', root), 'utf8')).items) {
      if (item.kind !== 'landmark' || !(item.height_m > 5)) continue;
      const at = [lat + item.north_m / 111320, lon + item.east_m / 111320 / Math.cos(lat * Math.PI / 180)];
      assert.ok(OWN_LANDMARKS.some(([x, y]) => metres({longitude: x, latitude: y}, at) < 3), item.name);
      seen++;
    }
  assert.equal(seen, OWN_LANDMARKS.length);
});

test('the runway and the pad are kept clear of the roads of the map in one rectangle', () => {
  const C = {Cartesian3: class {constructor(x, y, z) {Object.assign(this, {x, y, z});} static fromDegrees(x, y) {return {x, y};}},
    Cartesian4: class {constructor(x, y, z, w) {Object.assign(this, {x, y, z, w});}}, Transforms: {eastNorthUpToFixedFrame: at => at},
    Matrix4: {multiplyByPointAsVector: (m, v) => v, multiplyByPoint: (m, v) => v}};
  const {along, side, middle} = ownField(C, field), lat = (field.runway.start[0] + field.runway.end[0]) / 2, lon = (field.runway.start[1] + field.runway.end[1]) / 2;
  const holds = ([a, b]) => {
    const x = (b - lon) * 111320 * Math.cos(lat * Math.PI / 180) - middle.x, y = (a - lat) * 111320 - middle.y;
    return Math.abs(x * along.x + y * along.y) < along.w && Math.abs(x * side.x + y * side.y) < side.w;
  };
  for (const at of [field.runway.start, field.runway.end, field.pads[0].at]) assert.ok(holds(at));
  assert.ok(side.w > 15 && side.w < 30 && Math.abs(along.x * side.x + along.y * side.y) < 1e-9);
  assert.equal(ownField(C, {pads: field.pads}), null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {AircraftTrails, TRAIL_PIXELS, TRAIL_S, TrailPlaces} from '../../../visualization/web/aircraft_trails.js';

const place = x => ({x, y: 0, z: 0});

test('a trail is the way of the last minute or so, a place every few seconds', () => {
  const places = new TrailPlaces();
  for (let t = 0; t <= 200; t += .5) places.note(place(55 * t), t);
  const ages = places.at.map(([time]) => 200 - time);
  assert.ok(Math.max(...ages) <= TRAIL_S + 4 && Math.max(...ages) > TRAIL_S - 4);
  assert.ok(places.at.length < 40, `${places.at.length} places`);
  assert.ok(places.at.every(([time], i) => !i || time > places.at[i - 1][0]), 'the oldest first');
});

test('who plays a recorded day says where it was: the trail is there at once', () => {
  const places = new TrailPlaces(), earlier = Array.from({length: 100}, (_, ago) => [ago, 5000 - 55 * ago, 0, 0]);
  let asked = 0;
  places.note(place(5000), 700, () => {asked++; return earlier;});
  places.note(place(5055), 701, () => {asked++; return earlier;});
  assert.equal(asked, 1, 'asked once');
  assert.ok(places.at.length > 20 && places.at.length < 30);
  assert.ok(700 - places.at[0][0] <= TRAIL_S);
  assert.deepEqual(places.at.find(([time]) => time === 697), [697, 5000 - 165, 0, 0]);
});

test('who cannot say yet where it was is asked again a little later, and what is told goes before what is known', () => {
  const places = new TrailPlaces();
  let asked = 0;
  for (let t = 700; t <= 712; t++) places.note(place(55 * t), t, () => {asked++; return t < 709 ? [] : Array.from({length: 100}, (_, ago) => [ago, 55 * (t - ago), 0, 0]);});
  assert.equal(asked, 4, 'every three seconds until there is an answer');
  assert.ok(712 - places.at[0][0] > TRAIL_S - 4);
  assert.ok(places.at.every(([time, x], i) => Math.abs(x - 55 * time) < 1e-6 && (!i || time > places.at[i - 1][0])), 'in order, each at its place');
});

test('a jump in place or time begins a new trail instead of drawing a line across the city', () => {
  for (const [to, time] of [[90000, 12], [600, 9000], [600, 2]]) {
    const places = new TrailPlaces();
    for (let t = 0; t <= 11; t++) places.note(place(55 * t), t);
    const before = places.at.length;
    places.note(place(to), time);
    assert.ok(before > 2 && places.at.length === 1, `${to} m at ${time} s`);
  }
});

test('one that hovers keeps its trail until it is old, and does not pile up places', () => {
  const places = new TrailPlaces();
  for (let t = 0; t < 40; t++) places.note(place(55 * t), t);
  const flown = places.at.length;
  for (let t = 40; t < 70; t++) places.note(place(55 * 39), t);
  assert.ok(places.at.length <= flown + 1);
  for (let t = 70; t < 200; t++) places.note(place(55 * 39), t);
  assert.ok(places.at.length <= 1, 'then nothing is left of it');
});

test('a trail thins out from the aircraft to its end and is no longer than it should be on the screen', () => {
  const trails = Object.assign(Object.create(AircraftTrails.prototype), {values: new Float32Array(12 * 1024), count: 0, far: 0, batch: null, longest: TRAIL_PIXELS});
  // Looking down from 14 km: a metre is a metre to the side.
  const eye = {flat: false, constant: false, pixel: .0012}, view = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const at = Array.from({length: 27}, (_, i) => [700 - 3 * (27 - i), 5000 - 165 * (27 - i), 0, -14000]);
  trails.lay({position: {x: 5000, y: 0, z: -14000}, time: 700, hue: [1, .8, .5]}, at, 1, eye, view, {x: 0, y: 0, z: 0}, 1);
  const row = k => trails.values.subarray(12 * k, 12 * k + 12), shares = Array.from({length: trails.count}, (_, k) => row(k)[3]);
  assert.equal(shares[0], 0); assert.equal(shares.at(-1), 1);
  assert.ok(shares.every((share, i) => !i || share >= shares[i - 1]));
  const metres = row(0)[0] - row(trails.count - 1)[0];
  assert.ok(metres <= TRAIL_PIXELS * .0012 * 15000 + 200, `${metres.toFixed(0)} m`);
  assert.ok(row(3)[4] > .99, 'every place knows where the way goes on');
});

test('a trail that is known only for a while thins out all the same', () => {
  const trails = Object.assign(Object.create(AircraftTrails.prototype), {values: new Float32Array(12 * 1024), count: 0, far: 0, batch: null, longest: TRAIL_PIXELS});
  const at = Array.from({length: 7}, (_, i) => [700 - 3 * (7 - i), 5000 - 165 * (7 - i), 0, -14000]);
  trails.lay({position: {x: 5000, y: 0, z: -14000}, time: 700, hue: [1, .8, .5]}, at, 1, {flat: false, constant: false, pixel: .0012}, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], {x: 0, y: 0, z: 0}, 1);
  assert.equal(trails.count, 8);
  assert.equal(trails.values[12 * 7 + 3], 1, 'nothing is left of it where it is first known');
  assert.ok(Math.abs(trails.values[12 * 3 + 3] - 3 / 7) < .01);
});

test('a single place draws nothing', () => {
  const trails = Object.assign(Object.create(AircraftTrails.prototype), {values: new Float32Array(12 * 16), count: 0, far: 0});
  trails.lay({position: {x: 0, y: 0, z: -100}, time: 0, hue: [1, 1, 1]}, [], 1, {pixel: .001}, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], {x: 0, y: 0, z: 0}, 1);
  assert.equal(trails.count, 0);
});

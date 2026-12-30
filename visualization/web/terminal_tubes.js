// Takeoff and landing as bodies, in numbers only: for each way that leads out of a vertiport one tube, whatever number of
// climbs and approaches of its pads it is flown by, and over every pad an upright one from the deck to the hover point.
// Answers longitude/latitude/height triples and the way each corner faces, like corridor_tubes.js.
//
// The tube of a way is the corridor going on down to the deck: the same flat shape with round sides, narrower and lower the
// closer it comes. Over the deck, where the ways of all directions come together, it goes out like the upright ones do at
// their top, so that none of them has an end to be seen or stands in another. At its other end it goes on level inside the
// corridor and thins out while that comes out of nothing.
//
// A drawing aid: how wide they are is never used for clearance, route planning or obstacle tests.
import {tubeSide} from './corridor_tubes.js';
import {distanceMetres, heightProfile, localVector, toDegrees} from './route_geometry.js';

export const PAD_TUBE_M = 5;                          // how thick the upright tube is, from its middle
export const DECK_HALF_M = 16, DECK_RISE_M = 6;       // the tube of a way over the deck, from its middle to the side and up
export const TOP_HALF_M = 60, TOP_RISE_M = 16;        // and where the corridor begins
export const DECK_FADE_M = 200;                       // how far from the deck all of it is there
const UPRIGHT = 24, UPRIGHT_ROWS = 6, MELT_ROWS = 4;  // corners around the upright tube, its rows and those of the end of a way
const HEIGHT_ERROR_M = .6, ROW_M = 40;

const mean = (points, field) => points.reduce((sum, point) => sum + point[field], 0) / points.length;

// The tube of one way. `pads` are the hover points it is flown from and to, `end` the point where it comes to the corridor,
// each {longitude, latitude, height}; `half` and `rise` are what the corridor begins with there, `melt` the metres it goes on
// from there. Answers {positions, normals, leans, strength, indices, middle}, or null where there is no way to go.
export function wayTube({pads, end, half = TOP_HALF_M, rise = TOP_RISE_M, melt = 0}) {
  const deck = {longitude: mean(pads, 'longitude'), latitude: mean(pads, 'latitude'), height: mean(pads, 'height')};
  const length = distanceMetres(deck, end);
  if (length < 4 * DECK_HALF_M) return null;
  const {east, north} = localVector(deck, end), ux = east / Math.hypot(east, north), uy = north / Math.hypot(east, north);
  const climbs = end.height - deck.height, fade = Math.min(DECK_FADE_M, length / 2);
  const rows = 2 * Math.ceil(Math.max(length / ROW_M, Math.sqrt(.75 * Math.abs(climbs) / HEIGHT_ERROR_M)) / 2);   // even: a row half way along
  const mesh = {positions: [], normals: [], leans: [], strength: [], indices: [], middle: toDegrees(deck, east / 2, north / 2, deck.height + climbs / 2)};
  for (let row = 0; row <= rows + (melt > 0 ? MELT_ROWS : 0); row++) {
    const x = row > rows ? length + melt * (row - rows) / MELT_ROWS : length * row / rows, u = Math.min(1, x / length), open = heightProfile(u);
    const slope = climbs * 6 * u * (1 - u) / length, tilt = Math.hypot(1, slope);
    const side = tubeSide(DECK_HALF_M + (half - DECK_HALF_M) * open, DECK_RISE_M + (rise - DECK_RISE_M) * open, Infinity);
    const there = heightProfile(x / fade) * (x > length ? 1 - heightProfile((x - length) / melt) : 1);
    // Round it once: from the top over the left edge to the underside and over the right one back.
    const below = side.slice(0, -1).reverse(), ring = [...side.map(corner => [1, 1, corner]), ...below.map(corner => [1, -1, corner]),
      ...side.map(corner => [-1, -1, corner]), ...below.map(corner => [-1, 1, corner])];
    const now = mesh.positions.length, then = now - ring.length;
    ring.forEach(([left, over, [out, up, beyond, high, leans]], k) => {
      const on = x - over * up * slope / tilt, aside = left * out, ahead = -over * high * slope / tilt, outwards = left * beyond;
      mesh.positions.push(toDegrees(deck, ux * on - uy * aside, uy * on + ux * aside, deck.height + climbs * open + over * up / tilt));
      mesh.normals.push([ux * ahead - uy * outwards, uy * ahead + ux * outwards, over * high / tilt]);
      mesh.leans.push(left * leans); mesh.strength.push(there);
      const next = (k + 1) % ring.length;
      if (row) mesh.indices.push(then + k, now + k, then + next, then + next, now + k, now + next);
    });
  }
  return mesh;
}

// The upright tube over a pad, {longitude, latitude, base, height}: strongest on the deck, gone at the hover point.
export function padTube(pad) {
  const mesh = {positions: [], normals: [], strength: [], indices: []}, tall = pad.height - pad.base;
  if (!(tall > 0)) return mesh;
  for (let row = 0; row <= UPRIGHT_ROWS; row++) for (let k = 0; k < UPRIGHT; k++) {
    const x = Math.cos(2 * Math.PI * k / UPRIGHT), y = Math.sin(2 * Math.PI * k / UPRIGHT), up = row / UPRIGHT_ROWS;
    mesh.positions.push(toDegrees(pad, PAD_TUBE_M * x, PAD_TUBE_M * y, pad.base + tall * up));
    mesh.normals.push([x, y, 0]); mesh.strength.push(1 - heightProfile(up));
    if (!row) continue;
    const now = row * UPRIGHT, then = now - UPRIGHT, next = (k + 1) % UPRIGHT;
    mesh.indices.push(then + k, then + next, now + k, now + k, then + next, now + next);
  }
  return mesh;
}

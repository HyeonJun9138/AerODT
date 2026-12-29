// The shapes a route is drawn with, in numbers only: the ease of its climb, the line down the middle of a link, the widening
// climb or approach over a pad, and a planned way with its corners flown as curves. Everything is worked out in local
// metres around a point and answered as longitude/latitude/height triples, so the map converts with one call and the shapes
// can be tested without it. The surface of the cruise corridors is in corridor_ribbons.js.
//
// The height between two points follows an ease curve that is level at both ends, so a corridor leaves a waypoint flat and
// arrives flat.
import {curvedWay} from './route_curves.js';

const METRES_PER_DEGREE = 111320;
const MIN_ALONG_SAMPLES = 6, MAX_ALONG_SAMPLES = 96, ALONG_STEP_M = 120;

export function degreesPerMetre(latitude) {
  const cosLat = Math.cos(latitude * Math.PI / 180) || 1e-9;
  return {east: 1 / (METRES_PER_DEGREE * cosLat), north: 1 / METRES_PER_DEGREE};
}

// Local east/north metres of `to` seen from `from`.
export function localVector(from, to) {
  const scale = degreesPerMetre(from.latitude);
  return {east: (to.longitude - from.longitude) / scale.east, north: (to.latitude - from.latitude) / scale.north};
}

export function distanceMetres(from, to) {const v = localVector(from, to); return Math.hypot(v.east, v.north);}

// The ease that carries the height between two levels: zero slope at both ends.
export function heightProfile(u) {const t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t);}

export function toDegrees(origin, east, north, height) {
  const scale = degreesPerMetre(origin.latitude);
  return [origin.longitude + east * scale.east, origin.latitude + north * scale.north, height];
}

// How many rows a surface needs along a stretch: how far it may leave the climb (the profile bends at most
// 6 x rise / length^2), and how far apart rows may be on the level: a 1,500 m chord lies 4 cm under the curve of the Earth.
const CLIMB_ERROR_M = 0.25, LEVEL_STEP_M = 1500;
export function rowsFor(length, rise, most = MAX_ALONG_SAMPLES) {
  return Math.max(1, Math.min(most, Math.ceil(Math.max(length / LEVEL_STEP_M, Math.sqrt(0.75 * Math.abs(rise) / CLIMB_ERROR_M)))));
}
// Two neighbouring rows of a ribbon joined up. Each is its corners' numbers and how far across each lies; the
// shorter side of the two next steps is taken each time.
function joinRows(indices, a, across, b, acrossB) {
  let i = 0, j = 0;
  while (i < a.length - 1 || j < b.length - 1) {
    const stepA = i < a.length - 1 ? across[i + 1] : Infinity, stepB = j < b.length - 1 ? acrossB[j + 1] : Infinity;
    if (stepA < stepB) {indices.push(a[i], b[j], a[i + 1]); i++;}
    else {indices.push(a[i], b[j], b[j + 1]); j++;}
  }
}

// Where on a flown way its places lie, each in the middle of its curve. Every point carries the number of its place last.
export function spotsOn(way) {
  const spots = [];
  for (let first = 0, last = 0; first < way.length; first = ++last) {
    while (way[last + 1]?.at(-1) === way[first].at(-1)) last++;
    spots.push((first + last) / 2);
  }
  return spots;
}

// The way of a flight over its places on a flat map, with its corners flown as curves: `places` are {longitude, latitude} in
// order, `stops` the numbers of those it waits at, which it flies to itself. Answers where the flight is a share of the way from
// place `leg` to the next one, and where it is headed.
export function flownTrack(places, stops = []) {
  const at = places.map(({longitude, latitude}, i) => [longitude, latitude, 0, i]), way = [], cuts = [0, ...stops.filter(i => i > 0 && i < at.length - 1), at.length - 1];
  for (let k = 1; k < cuts.length; k++) way.push(...flownPath(at.slice(cuts[k - 1], cuts[k] + 1)).slice(k > 1 ? 1 : 0));
  const spots = spotsOn(way), legs = [];
  return (leg, share) => {
    legs[leg] ??= way.slice(spots[leg], spots[leg + 1] + 1).reduce((rows, [longitude, latitude]) => {
      const before = rows.at(-1), step = before ? localVector(before, {longitude, latitude}) : {east: 0, north: 0};
      rows.push({longitude, latitude, ...step, metres: (before?.metres ?? 0) + Math.hypot(step.east, step.north)});
      return rows;
    }, []);
    const rows = legs[leg], metres = Math.max(0, Math.min(1, share)) * rows.at(-1).metres;
    const next = rows.findIndex((row, i) => i && row.metres >= metres), to = rows[next < 0 ? rows.length - 1 : next], from = rows[(next < 0 ? rows.length - 1 : next) - 1] ?? to;
    const part = to.metres > from.metres ? (metres - from.metres) / (to.metres - from.metres) : 0;
    return {longitude: from.longitude + (to.longitude - from.longitude) * part, latitude: from.latitude + (to.latitude - from.latitude) * part,
      heading: (Math.atan2(to.east, to.north) * 180 / Math.PI + 360) % 360};
  };
}

// The centre line of a link as positions along the ease profile, for a link drawn as a line rather than a corridor.
export function profilePositions(from, to, samples = null) {
  const length = distanceMetres(from, to);
  const count = samples ?? Math.max(MIN_ALONG_SAMPLES, Math.min(MAX_ALONG_SAMPLES, Math.ceil(length / ALONG_STEP_M)));
  const positions = [];
  for (let i = 0; i <= count; i++) {
    const u = i / count;
    positions.push([from.longitude + (to.longitude - from.longitude) * u, from.latitude + (to.latitude - from.latitude) * u,
      from.height + (to.height - from.height) * heightProfile(u)]);
  }
  return positions;
}

// The point of a pad's link at which its climb ends, or its approach begins: `metres` from the pad, at the height of the
// waypoint. From there to the waypoint the link is flown level.
export function cruiseEnd(pad, place, metres) {
  const share = Math.min(1, metres / distanceMetres(pad, place));
  return {longitude: pad.longitude + (place.longitude - pad.longitude) * share, latitude: pad.latitude + (place.latitude - pad.latitude) * share,
    height: place.height};
}

// A drawing aid for the sloping part of a terminal link. Widths are chosen
// for the map, never used for clearance, route planning or obstacle tests.
// Build from the pad outwards even on arrival. The first row seats on an
// arc of the column's crown, so multiple bearings can share the same rim: it
// has a corner every tenth of the way across, and the rows after it, which are
// all but straight, one every quarter.
export function terminalFan(pad, other, rimRadius) {
  const {east, north} = localVector(pad, other);
  const length = Math.hypot(east, north);
  if (!(rimRadius > 0 && length > 2 * rimRadius)) return null;
  const ux = east / length, uy = north / length;
  const throat = rimRadius * .78, mouth = Math.min(76, throat + length * .037);
  const rows = 2 * Math.ceil(Math.max(8, rowsFor(length, other.height - pad.height)) / 2);   // even: a row half way along
  const sides = across => Array.from({length: across + 1}, (_, j) => 2 * j / across - 1), arc = sides(10), after = sides(4);
  const positions = [], edge = [], along = [], indices = [], path = [[pad.longitude, pad.latitude, pad.height]];
  let previous = null;
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const half = throat + (mouth - throat) * t;
    const numbers = (i ? after : arc).map(side => {
      const lateral = side * half;
      const start = Math.sqrt(rimRadius ** 2 - (side * throat) ** 2);   // where this row leaves the rim
      const metres = start + (length - start) * t;
      const height = i === 0 ? pad.height : pad.height + (other.height - pad.height) * heightProfile(metres / length);
      const point = i === rows && side === 0 ? [other.longitude, other.latitude, other.height] :
        toDegrees(pad, ux * metres - uy * lateral, uy * metres + ux * lateral, height);
      if (side === 0) path.push(point);
      positions.push(point); edge.push(side); along.push(t);
      return positions.length - 1;
    });
    if (previous) joinRows(indices, previous, i > 1 ? after : arc, numbers, after);
    previous = numbers;
  }
  return {positions, indices, edge, along, path, length, middle: positions[(positions.length + arc.length - after.length) >> 1]};
}

// A planned way, [longitude, latitude, height] from place to place, as it is flown: with its corners rounded off.
export function flownPath(points) {
  if (points.length < 3) return points;
  const origin = {longitude: points[0][0], latitude: points[0][1]};
  const local = points.map(([longitude, latitude, height, ...rest]) => {const {east, north} = localVector(origin, {longitude, latitude}); return [east, north, height, ...rest];});
  return curvedWay(local).map(([east, north, height, ...rest]) => [...toDegrees(origin, east, north, height), ...rest]);
}

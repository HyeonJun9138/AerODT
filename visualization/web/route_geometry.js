// The shapes a route is drawn with, in numbers only: the ease of its climb, the line down the middle of a link, and a planned
// way with its corners flown as curves. Everything is worked out in local metres around a point and answered as
// longitude/latitude/height triples, so the map converts with one call and the shapes can be tested without it. The bodies
// of the cruise corridors are in corridor_tubes.js, those of the climbs and approaches in terminal_tubes.js.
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

// A planned way, [longitude, latitude, height] from place to place, as it is flown: with its corners rounded off.
export function flownPath(points) {
  if (points.length < 3) return points;
  const origin = {longitude: points[0][0], latitude: points[0][1]};
  const local = points.map(([longitude, latitude, height, ...rest]) => {const {east, north} = localVector(origin, {longitude, latitude}); return [east, north, height, ...rest];});
  return curvedWay(local).map(([east, north, height, ...rest]) => [...toDegrees(origin, east, north, height), ...rest]);
}

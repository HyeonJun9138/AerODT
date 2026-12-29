// Who is where in a gate lounge: its passengers on the seats and at the door, the stand's crew out on the deck.
//
// Sitting down in a gate lounge. A party comes up minutes before its flight is called, and the plan says where each of
// them stands in the queue at the door (deck_service.cpp LoungeQueueM). Those who wait long enough take a seat by the
// head of the stair until then. Display only: when anybody boards, and from which place in the queue, stays the plan's;
// they are back in it well before the door opens.
import {pathHeading} from './boarding_motion.js';

const EARTH_M = 111320;
// The room's own measures, metres (a along the front from the core, d from the front in): the first place of the queue,
// the four seats every lounge has, nearest the door first, and where one stands to sit down.
const QUEUE = [6.2, 1.0], SEAT_D = 4.58, STAND_D = 4.02;
const SEATS = [4.76, 4.14, 3.52, 2.9];
const SEAT_TOP_M = .45;
const LIFT_EXIT_S = 3, SIT_S = 2.4, CALL_S = 50, APART_S = 2.2, SHORTEST_S = 40, NO_CALL_S = 1e5;
// The agent stands beside the desk, turned to the queue; from the first place of the stand's crew.
const CREW = [7.95, 1.35], AGENT = [4.66, 1.32], AGENT_TURN_DEG = 118;

export const LOUNGE_AGENT = 'aerodt_staff_01';
const ease = t => (t = Math.min(1, Math.max(0, t)), t * t * (3 - 2 * t));
const metres = (a, b) => Math.hypot((b[0] - a[0]) * EARTH_M * Math.cos(a[1] * Math.PI / 180), (b[1] - a[1]) * EARTH_M);
// A point of the room from one that is known, with the way its front looks.
function placed([lon, lat], frontDeg, [a0, d0], [a, d]) {
  const h = frontDeg * Math.PI / 180, right = a - a0, back = d - d0;
  const east = Math.cos(h) * right - Math.sin(h) * back, north = -Math.sin(h) * right - Math.cos(h) * back;
  return [lon + east / (EARTH_M * Math.cos(lat * Math.PI / 180)), lat + north / EARTH_M];
}
function line(points) {
  const marks = [0];
  for (let i = 1; i < points.length; i++) marks.push(marks[i - 1] + metres(points[i - 1], points[i]));
  return {points, marks, length: marks.at(-1)};
}
function walkOn({points, marks, length}, at, speed, from, to) {
  let i = 1;
  while (i < marks.length - 1 && marks[i] < at) i++;
  const a = points[i - 1], b = points[i], span = marks[i] - marks[i - 1], f = span > 0 ? Math.max(0, Math.min(1, (at - marks[i - 1]) / span)) : 0;
  return {longitude: a[0] + (b[0] - a[0]) * f, latitude: a[1] + (b[1] - a[1]) * f, heading: pathHeading(points, marks, at, speed, from, to),
    height_offset_m: 0, walking: true, waiting: false, stride_m: at, stride_s: at / speed, stop_m: length - at};
}

const plans = new WeakMap();
function planOf(b, index, seatNo) {
  const known = plans.get(b) ?? plans.set(b, []).get(b);
  if (known[index]?.seatNo === seatNo) return known[index].plan;
  const lounge = b.lounge, gather = lounge?.gather?.[index], speed = b.walk_mps, calls = b.release_s;
  known[index] = {seatNo, plan: null};
  if (b.alighting || !(speed > 0) || !(gather?.path?.length >= 4) || !(seatNo < SEATS.length) || !lounge.queue?.[index] || !calls?.length) return null;
  const front = Number(lounge.queue_bearing_deg), first = lounge.queue[0];
  if (!Number.isFinite(front)) return null;
  const at = (a, d) => placed(first, front, QUEUE, [a, d]), seat = at(SEATS[seatNo], SEAT_D), stand = at(SEATS[seatNo], STAND_D);
  const way = gather.path;
  const there = line([...way.slice(0, -2), stand]), back = line([stand, way.at(-2), lounge.queue[index]]);
  const leaves = there.marks.at(-2);        // up to here they come as the plan has them come
  const start = Number(gather.appear_s) + (lounge.lift && lounge.height_offsets_m?.at(-1) < 0 ? LIFT_EXIT_S : 0), down = start + there.length / speed;
  // Those nearest the door get up first, and each has a moment to themselves.
  // While a party only gathers, its plan has no call yet (release_s far off) and the boarding begins at zero.
  const call = Math.min(...calls), up = (call < NO_CALL_S ? call : 0) - CALL_S + index * APART_S;
  if (!(up - down - SIT_S > SHORTEST_S)) return null;
  return known[index].plan = {front, seat, stand, there, back, start, down, up, leaves, speed, walk: up + SIT_S, end: up + SIT_S + back.length / speed};
}

/** Where somebody of a waiting party is while they are not in the queue, or null when the plan's own place holds.
 * `seatNo`: which of the seats is theirs. `luggage` is where a case they pulled stands until they take it up again. */
export function restingAt(b, index, elapsed, seatNo = index) {
  const p = b && planOf(b, index, seatNo);
  if (!p || elapsed >= p.end || elapsed < p.start + p.leaves / p.speed) return null;
  if (elapsed < p.down) return walkOn(p.there, (elapsed - p.start) * p.speed, p.speed, undefined, p.front + 180);
  if (elapsed >= p.walk) return walkOn(p.back, (elapsed - p.walk) * p.speed, p.speed, p.front + 180, p.front);
  // Turn round, sit, and the same the other way about: up again they face their case.
  const rising = elapsed >= p.up, t = rising ? 1 - (elapsed - p.up) / SIT_S : Math.min(1, (elapsed - p.down) / SIT_S);
  const turn = ease(t / .5), sit = ease((t - .42) / .58), weight = ease(t / .2);
  return {longitude: p.stand[0] + (p.seat[0] - p.stand[0]) * sit, latitude: p.stand[1] + (p.seat[1] - p.stand[1]) * sit,
    heading: p.front + 180 * (1 - turn), height_offset_m: 0, walking: false, waiting: true, stride_s: 0, stride_m: rising ? 0 : p.there.length,
    seated: sit > .99, luggage: {longitude: p.stand[0], latitude: p.stand[1], heading: p.front + 180},
    pose: {step: .5, rise: 0, run: .1, treads: 1, weight, inside: 0, sit, turn, seat_m: SEAT_TOP_M, seatHeight: SEAT_TOP_M, down: false, side: 1, duck: 0,
      distance: rising ? 0 : p.there.length}};
}

/** The gate agent's place in a stand's lounge, from where its crew stand (crew_stations of the day's answer). */
export function agentPlace([longitude, latitude, , , front]) {
  const [lon, lat] = placed([longitude, latitude], front, CREW, AGENT);
  return {longitude: lon, latitude: lat, heading: front + AGENT_TURN_DEG, elapsed: 0, stride_s: 0};
}

// The plan has a stand's crew wait inside, at the end of the queue (deck_service.hpp kLoungeCrewM), and in their vests
// and ear defenders they were taken for the passengers. They are drawn in front of the room instead, along the glass
// past the door, looking at the stand. That end is clear on every deck: no cabinet, sign or walkway of the passengers.
const CREW_APART = .8, OUT_FROM = 7.58, OUT_APART = .72, OUT_D = -.56, ROOM = [9.6, 5.2], DOOR_SIDE = 6.75;
const outside = k => [OUT_FROM + k * OUT_APART, OUT_D];

/** Where the `k`th of a stand's crew waits, [longitude, latitude], from their first place in the plan. */
export const crewOutside = ([longitude, latitude, , , front], k) => placed([longitude, latitude], front, CREW, outside(k));

const outRows = new WeakMap();
/** A crew member's day (ground_crew.cpp) as it is drawn: their place, and the ways from and to it, before the room and
 * not through it. The jobs keep their times and their places; a shorter way is walked at the same pace, so it begins
 * a moment later or ends a moment sooner. */
export function outsideRow(row, k) {
  if (outRows.has(row)) return outRows.get(row);
  const front = Number(row.heading), from = [CREW[0], CREW[1] + CREW_APART * k];
  if (!(k >= 0) || !Number.isFinite(front)) return row;
  const h = front * Math.PI / 180, sin = Math.sin(h), cos = Math.cos(h), [lon, lat] = row.spot, wide = EARTH_M * Math.cos(lat * Math.PI / 180);
  const spot = placed(row.spot, front, from, outside(k)), home = p => metres(p, row.spot) < .02;
  const move = p => {
    if (home(p)) return spot;
    const e = (p[0] - lon) * wide, n = (p[1] - lat) * EARTH_M, a = from[0] + cos * e - sin * n, d = from[1] - sin * e - cos * n;
    return a > 0 && a < ROOM[0] && d > OUT_D && d < ROOM[1] ? placed(row.spot, front, from, [Math.max(a, DOOR_SIDE), OUT_D]) : p;
  };
  const segments = row.segments.map(s => {
    const path = s.path.map(move);
    if (path.every((p, i) => p === s.path[i])) return s;
    if (path.length < 2 || !(s.d?.at(-1) > 0)) return {...s, path};
    const way = line(path), took = s.t1 - s.t0, takes = Math.min(took, took * way.length / s.d.at(-1));
    return {...s, path, d: way.marks, ...(home(s.path[0]) ? {t0: s.t1 - takes} : home(s.path.at(-1)) ? {t1: s.t0 + takes} : {})};
  });
  const out = {...row, spot, segments};
  outRows.set(row, out);
  return out;
}

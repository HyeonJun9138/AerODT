// The network from high up as paths of light, in numbers only (route_light.js draws them): the line down the middle of every
// corridor, from one into the next along the curve that is flown there, and down to the deck at its end; how strong each is
// for the flights that use it; and where on it the waves of light run.
//
// Waves. In the direction of travel one runs for every flight of the hour, as far apart as the flights themselves are, at a
// pace that is quickened for the eye. The distances are halves of one another, so that a wave leaves a path where the next
// one takes it up: every path has a place in one common way, and all that moves is one number, how far that way has been run.
import {middleLines} from './corridor_ribbons.js';
import {distanceMetres, heightProfile, toDegrees} from './route_geometry.js';

export const WAVE_LOOP_M = 48000;                        // after so many metres everything repeats
export const CRUISE_KMH = 200;                           // what the flights of the hour are spread over
const LEAST_FLOW = .75, MOST_HALVES = 4;                 // flights an hour below which nothing runs; 48 km down to 3 km
const DECK_ROWS = 10;
const BEND_M = 1100, BEND_SHARE = .42, BEND_ROWS = 10;     // a corner without a flown curve: how much of either road it may take
const TAU = 2 * Math.PI;
const mod = (value, by) => ((value % by) + by) % by;

// How far apart waves run for so many flights an hour: 48 km and its halves; 0 where nothing flies.
export function waveSpacing(perHour) {
  if (!(perHour >= LEAST_FLOW)) return 0;
  const halves = Math.round(Math.log2(WAVE_LOOP_M / (CRUISE_KMH * 1000 / perHour)));
  return WAVE_LOOP_M / 2 ** Math.max(0, Math.min(MOST_HALVES, halves));
}
// How strong a path is drawn, 0 to 1, for all flights an hour over it now and for those it has as a rule: a busy way keeps
// something of its strength in the small hours. `null`: nobody has said how many there are.
export function pathWeight(perHour, usual = 0) {
  return perHour == null ? .3 : Math.min(1, Math.sqrt(Math.max(0, perHour, .6 * (usual || 0)) / 36));
}
// The flights an hour over every road from what is known of its links: `towards(link, road)` answers whether a link runs from the
// road's first end to its second. A link nobody spoke of has none. `usual` is what it has as a rule, both ways together.
export function roadFlows(roads, traffic, towards) {
  return roads.map(road => {
    const flow = {forward: 0, back: 0, usual: 0};
    for (const id of road.links) {
      const said = traffic?.get(id);
      if (!said) continue;
      const along = towards(id, road), [there, home] = [Number(said.forward) || 0, Number(said.back) || 0];
      flow.forward += along ? there : home; flow.back += along ? home : there; flow.usual += Number(said.usual) || 0;
    }
    return flow;
  });
}

const rowsOf = line => [...new Set(line.stations.map(([t]) => t))].sort((a, b) => a - b);
function pointOn(line, t) {
  if (!line.sweep) return [line.x + line.ux * t, line.y + line.uy * t];
  const angle = line.begin + line.sweep * t / line.to;
  return [line.x + line.radius * Math.cos(angle), line.y + line.radius * Math.sin(angle)];
}

// `roads` as corridor_ribbons.js has them ({from, to, places, width}), with `deck` ({longitude, latitude, height}) where the
// second end goes down to one. Answers {paths, joins, farthest}: a path is {road, joint, length, rows} with rows of
// {place: [longitude, latitude, height], along, port}, `along` in metres from its beginning and `port` the metres over the
// network to the nearest deck. A path with a `joint` ({from: [road, side], to: [road, side]}) is the curve between two roads.
export function lightPaths(roads) {
  if (!roads.length) return {paths: [], joins: [], farthest: 0};
  const {origin, shapes, lines} = middleLines(roads), paths = [], joins = [];
  const heightOn = (index, share) => {const {from, to} = roads[index]; return from.height + (to.height - from.height) * heightProfile(Math.max(0, Math.min(1, share)));};
  const meeting = new Map();
  shapes.forEach((shape, index) => [0, 1].forEach(side => {
    const place = roads[index].places[side];
    if (place == null || !(shape.length > 1)) return;
    if (!meeting.has(place)) meeting.set(place, []);
    meeting.get(place).push([index, side]);
  }));
  const turnOf = ([a, sideA], [b, sideB]) => Math.abs(mod(shapes[a].angles[sideA] - shapes[b].angles[sideB], TAU) - Math.PI);
  const pairOf = (a, b) => [a.join(), b.join()].sort().join(' '), flown = new Set();
  // Which ends of its two roads a curve goes round: in its middle it stands at them, however far out along them it begins.
  const sidesOf = ([a, b]) => [a.share(a.to) < .5 ? 0 : 1, b.share(b.from) < .5 ? 0 : 1];
  for (const {sweep, parts} of lines) if (sweep) {const sides = sidesOf(parts); flown.add(pairOf(...parts.map(({index}, i) => [index, sides[i]])));}
  // Two roads that bend into one another too sharply for a curve to be flown: the light goes round the corner all the same.
  const bends = [], short = shapes.map(() => [0, 0]), room = shapes.map(() => 0);
  for (const {sweep, parts: [{index}], from, to} of lines) if (!sweep) room[index] = to - from;
  for (const at of meeting.values()) {
    if (at.length !== 2 || flown.has(pairOf(...at)) || turnOf(...at) < .06 || turnOf(...at) > 2.8) continue;
    const tangent = Math.min(BEND_M, ...at.map(([index]) => room[index] * BEND_SHARE));
    if (tangent < 20) continue;
    for (const [index, side] of at) short[index][side] = tangent;
    bends.push({at, tangent});
  }
  for (const line of lines) {
    const rows = [];
    if (!line.sweep) {
      const {index, share} = line.parts[0], {length} = shapes[index], [from, to] = [Math.max(line.from, short[index][0]), Math.min(line.to, length - short[index][1])];
      for (const t of [from, ...rowsOf(line).filter(t => t > from + 1 && t < to - 1), to]) {const [x, y] = pointOn(line, t); rows.push({place: toDegrees(origin, x, y, heightOn(index, share(t))), along: t});}
      paths.push({road: index, joint: null, length, rows});
      continue;
    }
    const [a, b] = line.parts, sides = sidesOf(line.parts);
    for (const t of rowsOf(line)) {
      const part = t <= a.to ? a : b, [x, y] = pointOn(line, t);
      rows.push({place: toDegrees(origin, x, y, heightOn(part.index, part.share(t))), along: t});
    }
    const tangent = [a, b].map((part, i) => {const share = part.share(i ? part.to : part.from); return shapes[part.index].length * (sides[i] ? 1 - share : share);});
    const joint = {from: [a.index, sides[0]], to: [b.index, sides[1]], length: line.to, tangent};
    joins.push(joint);
    paths.push({road: a.index, joint, length: line.to, rows});
  }
  for (const {at: [a, b], tangent} of bends) {
    const [[ax, ay], [bx, by]] = [a, b].map(([index, side]) => {const {ends, angles} = shapes[index]; return [ends[side][0] + tangent * Math.cos(angles[side]), ends[side][1] + tangent * Math.sin(angles[side])];});
    const [cx, cy] = shapes[a[0]].ends[a[1]], rows = [];
    let along = 0, before = null;
    for (let k = 0; k <= BEND_ROWS; k++) {
      const s = k / BEND_ROWS, [p, q, r] = [(1 - s) ** 2, 2 * s * (1 - s), s * s], x = p * ax + q * cx + r * bx, y = p * ay + q * cy + r * by;
      const [index, side] = s < .5 ? a : b, off = tangent * Math.abs(1 - 2 * s) / shapes[index].length;
      if (before) along += Math.hypot(x - before[0], y - before[1]);
      before = [x, y];
      rows.push({place: toDegrees(origin, x, y, heightOn(index, side ? 1 - off : off)), along});
    }
    const joint = {from: a, to: b, length: along, tangent: [tangent, tangent]};
    joins.push(joint); paths.push({road: a[0], joint, length: along, rows});
  }
  // Roads that meet in line have no curve between them, and still one goes on into the other.
  const joined = new Set(joins.map(({from, to}) => pairOf(from, to)));
  for (const at of meeting.values()) for (let i = 0; i < at.length; i++) for (let k = i + 1; k < at.length; k++) {
    const [a, b] = [at[i], at[k]];
    if (joined.has(pairOf(a, b)) || at.length > 2 && turnOf(a, b) > .06) continue;
    joins.push({from: a, to: b, length: 0, tangent: [0, 0]});
  }
  // Down to the deck, from where the corridor ends.
  const downs = roads.map(({deck, to}, index) => (deck && shapes[index].length > 1 ? Math.max(1, distanceMetres(to, deck)) : 0));
  roads.forEach(({deck, to}, index) => {
    if (!downs[index]) return;
    const {length} = shapes[index], down = downs[index], rows = [];
    for (let k = 0; k <= DECK_ROWS; k++) {
      const share = k / DECK_ROWS;
      rows.push({place: [to.longitude + (deck.longitude - to.longitude) * share, to.latitude + (deck.latitude - to.latitude) * share,
        to.height + (deck.height - to.height) * heightProfile(share)], along: length + down * share});
    }
    paths.push({road: index, joint: null, length: length + down, rows, deck: true});
  });
  return {paths, joins, farthest: fromDecks(shapes, downs, joins, paths), lengths: shapes.map(({length}) => length)};
}
// How far every row is from the nearest deck, along the network: the light runs out from the decks when the map opens. What
// no deck is joined to begins at its own first place.
function fromDecks(shapes, downs, joins, paths) {
  const away = downs.map(down => [Infinity, down || Infinity]);
  const settle = () => {
    for (let changed = true, round = 0; changed && round < 400; round++) {
      changed = false;
      const take = (index, side, value) => {if (value < away[index][side] - .5) {away[index][side] = value; changed = true;}};
      shapes.forEach(({length}, index) => {take(index, 0, away[index][1] + length); take(index, 1, away[index][0] + length);});
      for (const {from: [a, sideA], to: [b, sideB]} of joins) {take(b, sideB, away[a][sideA]); take(a, sideA, away[b][sideB]);}
    }
  };
  settle();
  for (let index = 0; index < shapes.length; index++) if (!Number.isFinite(away[index][0])) {away[index][0] = 0; settle();}
  // `metres` along a road from its end `side`.
  const on = ([road, side], metres) => Math.min(away[road][side] + metres, away[road][1 - side] + shapes[road].length - metres);
  let farthest = 0;
  for (const {road, joint, deck, length, rows} of paths) {
    const [one, two] = joint ? [on(joint.from, joint.tangent[0]), on(joint.to, joint.tangent[1])] : [0, 0];
    for (const row of rows) {
      row.port = joint ? one + (two - one) * row.along / length : deck ? Math.max(0, length - row.along) : on([road, 0], row.along);
      farthest = Math.max(farthest, row.port);
    }
  }
  return farthest;
}

// What runs on every path: {forward, back} (metres between two waves, 0 for none), `begin` and `end` (where in the common
// way a flight along the path is at its beginning, and one against it), `perHour` and `usual`. `flows` are the roads' own.
export function pathWaves({paths, joins, lengths}, flows) {
  const key = (road, back) => 2 * road + Number(back), into = new Map(), out = new Map();
  const say = (map, at, item) => {if (!map.has(at)) map.set(at, []); map.get(at).push(item);};
  const given = (road, back) => (back ? flows[road].back : flows[road].forward);
  // Leaving road `a` over its end `sideA` and going on along `b` from its end `sideB`.
  const passes = [];
  for (const joint of joins) for (const [[a, sideA], [b, sideB], [one, two]] of [[joint.from, joint.to, joint.tangent], [joint.to, joint.from, [...joint.tangent].reverse()]]) {
    const pass = {a, b, leave: key(a, sideA === 0), enter: key(b, sideB === 1), way: joint.length - one - two, joint, flow: 0, usual: 0};
    passes.push(pass); say(out, pass.leave, pass); say(into, pass.enter, pass);
  }
  for (const pass of passes) {
    const wanted = out.get(pass.leave).reduce((sum, {enter}) => sum + given(enter >> 1, enter & 1), 0), here = given(pass.b, pass.enter & 1);
    pass.flow = wanted > 0 ? Math.min(here, given(pass.a, pass.leave & 1) * here / wanted) : 0;
    const usual = road => flows[road].usual ?? 0, all = out.get(pass.leave).reduce((sum, {b}) => sum + usual(b), 0);
    pass.usual = all > 0 ? Math.min(usual(pass.b), usual(pass.a) * usual(pass.b) / all) : 0;
  }
  // One road after the other along the busiest ways, so that a wave that leaves one is the wave that enters the next.
  const place = new Map(), lengthOf = at => lengths[at >> 1] ?? 0;
  const order = flows.flatMap(({forward, back}, road) => [[key(road, false), forward], [key(road, true), back]]).sort((a, b) => b[1] - a[1]);
  for (const [start] of order) {
    if (place.has(start)) continue;
    place.set(start, 0);
    const open = [start];
    while (open.length) {
      const at = open.shift();
      for (const pass of [...out.get(at) ?? []].sort((a, b) => b.flow - a.flow)) if (!place.has(pass.enter)) {
        place.set(pass.enter, mod(place.get(at) + lengthOf(at) + pass.way, WAVE_LOOP_M)); open.push(pass.enter);
      }
      for (const pass of [...into.get(at) ?? []].sort((a, b) => b.flow - a.flow)) if (!place.has(pass.leave)) {
        place.set(pass.leave, mod(place.get(at) - pass.way - lengthOf(pass.leave), WAVE_LOOP_M)); open.push(pass.leave);
      }
    }
  }
  const passOf = (joint, turned) => {const [road, side] = turned ? joint.to : joint.from; return passes.find(pass => pass.joint === joint && pass.leave === key(road, side === 0));};
  return paths.map(path => {
    if (!path.joint) {
      const {forward, back} = flows[path.road], length = lengths[path.road];
      return {forward: waveSpacing(forward), back: waveSpacing(back), begin: place.get(key(path.road, false)) ?? 0,
        end: mod((place.get(key(path.road, true)) ?? 0) + length, WAVE_LOOP_M), perHour: forward + back, usual: flows[path.road].usual ?? 0};
    }
    // A curve is entered where the first road is left; the wave comes out of it where the second one has it.
    const run = turned => {
      const pass = passOf(path.joint, turned), {tangent} = path.joint, one = turned ? tangent[1] : tangent[0], two = turned ? tangent[0] : tangent[1];
      const start = (place.get(pass.leave) ?? 0) + lengthOf(pass.leave) - one, last = (place.get(pass.enter) ?? 0) + two;
      const step = waveSpacing(given(pass.b, pass.enter & 1)) || WAVE_LOOP_M, off = last - start - path.length;
      return {start, stretch: (path.length + off - step * Math.round(off / step)) / path.length, flow: pass.flow, usual: pass.usual};
    };
    const there = run(false), home = run(true);
    return {forward: waveSpacing(there.flow), back: waveSpacing(home.flow), begin: mod(there.start, WAVE_LOOP_M), end: mod(home.start, WAVE_LOOP_M) + path.length * home.stretch,
      stretch: [there.stretch, home.stretch], perHour: there.flow + home.flow, usual: Math.max(there.usual, home.usual)};
  });
}

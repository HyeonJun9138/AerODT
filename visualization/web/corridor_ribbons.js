// The surface of the cruise corridors, in numbers only: a ribbon as wide as its corridor along every link, and from one
// link into the next along the curve that is flown there (route_curves.js). Answers longitude/latitude/height triples, so
// the map converts with one call and the shapes can be tested without it.
//
// A corridor is everything within half its width of the line down its middle. A see-through surface must not be drawn twice
// over the same ground, and where links meet their corridors lie over each other, so every point belongs to the line that
// is nearest to it. Seen from one line that is one stretch to either side: a ribbon is therefore a strip of rows, each of
// which ends at the corridor's own edge or half way to the next line. `edge` says how far across the corridor a corner lies,
// so the shader draws an edge only where the surface really ends, and two lanes part the way two roads do. Neighbours have
// their corners in the same places, so no ground shows through between them. Only links that share a place, and the curves
// at their ends, make room for each other: two that merely cross are at heights of their own, one passing over the other.
//
// Two links that share a curve have half of it each. Heights follow the ease of route_geometry.js along the link, and on a
// curve the way still to go to the place: a link leaves a place level and arrives level.
import {curveAt, joinLinks} from './route_curves.js';
import {heightProfile, localVector, rowsFor, toDegrees} from './route_geometry.js';

const ROW_TURN = 3 * Math.PI / 180;   // between two rows of a curve
const CAP_TURN = 9 * Math.PI / 180;   // between two rows of the round end of a link that nothing goes on from
const PROBE_M = 2;                    // where two lines touch, what is nearest is asked this far beside it
const APART_M = 1;                    // rows nearer than this are one
const NEAR_M = .01;
const TAU = 2 * Math.PI;
const wrap = angle => ((angle % TAU) + TAU) % TAU;

// How far (x, y) is from a line.
function distance(line, x, y) {
  const wx = x - line.x, wy = y - line.y;
  if (!line.sweep) {
    const t = Math.max(line.from, Math.min(line.to, wx * line.ux + wy * line.uy)), dx = wx - t * line.ux, dy = wy - t * line.uy;
    return Math.sqrt(dx * dx + dy * dy);
  }
  const r = Math.sqrt(wx * wx + wy * wy);
  if (wx * line.mx + wy * line.my >= r * line.reach) return Math.abs(r - line.radius);
  const a = line.ends[0], b = line.ends[1], ax = x - a[0], ay = y - a[1], bx = x - b[0], by = y - b[1];
  return Math.sqrt(Math.min(ax * ax + ay * ay, bx * bx + by * by));
}
// Where along a line the point nearest to (x, y) lies.
function along(line, x, y) {
  const wx = x - line.x, wy = y - line.y;
  if (!line.sweep) return Math.max(line.from, Math.min(line.to, wx * line.ux + wy * line.uy));
  if (wx * line.mx + wy * line.my >= Math.hypot(wx, wy) * line.reach) {
    const round = wrap((Math.atan2(wy, wx) - line.begin) * Math.sign(line.sweep));
    return Math.min(line.to, (round > TAU - 1e-3 ? 0 : round) * line.radius);
  }
  const [a, b] = line.ends;
  return Math.hypot(x - a[0], y - a[1]) <= Math.hypot(x - b[0], y - b[1]) ? line.from : line.to;
}
// Where `t` metres along a line lies, and which way is left of it there. On a round end `t` runs along its rim, and left is
// outwards.
function placeOn(line, t) {
  if (line.end) {const angle = line.begin + t / line.half(); return {x: line.x, y: line.y, nx: Math.cos(angle), ny: Math.sin(angle)};}
  if (!line.sweep) return {x: line.x + line.ux * t, y: line.y + line.uy * t, nx: -line.uy, ny: line.ux};
  const angle = line.begin + line.sweep * t / line.to, side = -Math.sign(line.sweep), cos = Math.cos(angle), sin = Math.sin(angle);
  return {x: line.x + line.radius * cos, y: line.y + line.radius * sin, nx: side * cos, ny: side * sin};
}
// How far one can go from (x, y) in direction (nx, ny), less than `most` metres, until `line` is no farther than the start.
// The way to a line shrinks by no more than one goes, so of all the places where both are equal the first is the one.
function untilNearer(line, x, y, nx, ny, most) {
  const wx = x - line.x, wy = y - line.y;
  let first = most;
  const take = s => {if (s >= 0 && s < first && Math.abs(distance(line, x + s * nx, y + s * ny) - s) < 1e-4) first = s;};
  if (line.sweep) {
    const room = line.radius * line.radius - wx * wx - wy * wy, out = nx * wx + ny * wy;
    take(room / (2 * (out - line.radius))); take(room / (2 * (out + line.radius)));
  } else {
    const beside = wy * line.ux - wx * line.uy, across = ny * line.ux - nx * line.uy;
    take(beside / (1 - across)); take(-beside / (1 + across));
  }
  for (let end = 0; end < 2; end++) {
    const px = x - line.ends[end][0], py = y - line.ends[end][1], away = nx * px + ny * py;
    if (away < 0) take(-(px * px + py * py) / (2 * away));
  }
  return first;
}
// How far a corridor reaches from (x, y) on its line in direction (nx, ny), and the neighbour it ends at (null: none).
function reach(near, x, y, nx, ny, half) {
  let far = half, by = null;
  for (const other of near) {
    const {box} = other, room = 2 * far;
    if (x < box[0] - room || y < box[1] - room || x > box[2] + room || y > box[3] + room || distance(other, x, y) >= room) continue;
    let s = untilNearer(other, x, y, nx, ny, far);
    // A narrower corridor takes over at its own edge, not half way to its middle.
    if (other.narrow < half) for (let step = 0; step < 40 && s < far; step++) {
      const px = x + s * nx, py = y + s * ny, left = distance(other, px, py) - other.half(along(other, px, py));
      if (left < NEAR_M) break;
      s += left;
    }
    if (s < far) {far = s; by = other;}
  }
  return {far, by};
}
// The row of `line` at `t`: how far it reaches to the left and to the right. `toward` is given where another line begins at
// that very point: what is nearest there is then read off a little further on (1), or before (-1).
function rowAt(line, t, toward = 0) {
  const place = placeOn(line, t), half = line.half(t);
  const [left, right] = [1, -1].map(sign => {
    if (line.end && sign < 0) return {far: 0, by: null};
    const most = line.sweep * sign > 0 ? Math.min(half, line.radius * .98) : half;
    const ask = at => {const p = placeOn(line, at); return reach(line.near, p.x, p.y, sign * p.nx, sign * p.ny, most);};
    if (!toward) return ask(t);
    const [one, two] = [1, 2].map(n => ask(Math.max(line.from, Math.min(line.to, t + toward * n * PROBE_M))));
    return one.by ? {far: Math.max(0, 2 * one.far - two.far), by: one.by} : {far: most, by: null};
  });
  return {t, toward, half, ...place, left, right};
}
// The neighbour a row ends at, and where along it that corner lies.
function opposite(row, side) {
  const {far, by} = row[side], sign = side === 'left' ? 1 : -1, x = row.x + sign * far * row.nx, y = row.y + sign * far * row.ny, t = along(by, x, y);
  const foot = placeOn(by, t), round = by.round.find(end => Math.hypot(end.x - foot.x, end.y - foot.y) < NEAR_M);
  if (!round) return [by, t];
  const angle = wrap(Math.atan2(y - round.y, x - round.x) - round.begin);
  return [round, angle > round.to / round.half() + .1 ? -1 : angle * round.half()];
}
// All rows of all lines, in order. First those a line needs for its own shape, then those where one neighbour gives way to
// the next or the edge begins, then one opposite every corner of a neighbour.
function layRows(lines) {
  const order = (a, b) => a.t - b.t || a.toward - b.toward;
  const add = (line, t) => {
    if (t < line.from || t > line.to || line.rows.some(row => Math.abs(row.t - t) < APART_M)) return false;
    line.rows.push(rowAt(line, t)); return true;
  };
  for (const line of lines) line.rows = line.stations.map(([t, toward]) => rowAt(line, t, toward)).sort(order);
  for (const line of lines) {
    if (!line.end) for (const other of line.near) for (const t of crossings(line, other)) add(line, t);
    const own = [...line.rows].sort(order);
    for (const side of ['left', 'right']) for (let k = 1; k < own.length; k++) for (let from = own[k - 1], n = 0; n < 4; n++) {
      let a = from, b = own[k];
      if (a[side].by === b[side].by || b.t - a.t < NEAR_M) break;
      while (b.t - a.t > NEAR_M) {
        const middle = rowAt(line, (a.t + b.t) / 2);
        if (middle[side].by === a[side].by) a = middle; else b = middle;
      }
      add(line, b.t);
      for (const row of [a, b]) if (row[side].by) add(...opposite(row, side));
      from = b;
    }
  }
  for (let round = 0; round < 2; round++) {
    const wanted = lines.flatMap(line => line.rows.flatMap(row => ['left', 'right'].filter(side => row[side].by).map(side => opposite(row, side))));
    if (!wanted.map(([line, t]) => add(line, t)).some(Boolean)) break;
  }
  for (const line of lines) line.rows.sort(order);
}
// Where two lines run through each other, metres along the first.
function crossings(a, b) {
  const points = [];
  if (a.sweep && b.sweep) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), middle = (d * d + a.radius ** 2 - b.radius ** 2) / (2 * d), up = a.radius ** 2 - middle ** 2;
    if (d > 1e-6 && up > 0) for (const h of [Math.sqrt(up), -Math.sqrt(up)]) points.push([a.x + (middle * dx - h * dy) / d, a.y + (middle * dy + h * dx) / d]);
  } else if (a.sweep || b.sweep) {
    const [arc, line] = a.sweep ? [a, b] : [b, a], wx = arc.x - line.x, wy = arc.y - line.y;
    const middle = wx * line.ux + wy * line.uy, up = arc.radius ** 2 - (wy * line.ux - wx * line.uy) ** 2;
    if (up > 0) for (const h of [Math.sqrt(up), -Math.sqrt(up)]) points.push([line.x + (middle + h) * line.ux, line.y + (middle + h) * line.uy]);
  }
  return points.filter(([x, y]) => distance(a, x, y) < 1e-3 && distance(b, x, y) < 1e-3).map(([x, y]) => along(a, x, y));
}

// The lines down the middle of `roads`, straight and curved, in metres on one flat map around the roads' middle: a city's
// network is true to a third of a per cent on it, and every place is where it is. Each line knows its neighbours and which
// stretch of it belongs to which road.
export function middleLines(roads) {
  const mean = key => roads.reduce((sum, road) => sum + road.from[key] + road.to[key], 0) / (2 * roads.length);
  const origin = {longitude: mean('longitude'), latitude: mean('latitude')}, lines = [], atPlace = new Map();
  const shapes = roads.map((road, index) => {
    const [a, b] = [road.from, road.to].map(end => {const {east, north} = localVector(origin, end); return [east, north];});
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]), out = Math.atan2(b[1] - a[1], b[0] - a[0]);
    // An end that is no place of the network is one of its own.
    const shape = {index, length, ends: [a, b], angles: [out, out + Math.PI], places: road.places.map(place => place ?? {}), tangents: [[], []], lines: []};
    if (length > APART_M) for (const place of shape.places) atPlace.set(place, [...atPlace.get(place) ?? [], shape]);
    return shape;
  });
  const drawn = shapes.filter(({length}) => length > APART_M);
  const joins = joinLinks(drawn.map(({places, length, angles}) => ({from: places[0], to: places[1], length, out: angles[0], back: angles[1]})));
  for (const {ends, tangent} of joins) for (const [link, side] of ends) drawn[link].tangents[side].push(tangent);
  const add = (line, owners) => {lines.push(line); line.shapes = owners; line.round = []; for (const shape of owners) shape.lines.push(line);};
  for (const shape of drawn) {
    const {index, length, tangents, angles: [out], ends: [[x, y]]} = shape, road = roads[index];
    const least = side => (tangents[side].length ? Math.min(...tangents[side]) : 0), from = least(0), to = length - least(1);
    if (to - from < APART_M) continue;
    const touched = [...new Set([...tangents[0], ...tangents[1].map(t => length - t)])].filter(t => t > from + APART_M && t < to - APART_M);
    const stations = [[from, 1], ...touched.flatMap(t => [[t, -1], [t, 1]]), [to, -1]], step = length / rowsFor(length, road.to.height - road.from.height);
    for (let t = step; t < to; t += step) if (t > from && !stations.some(([other]) => Math.abs(other - t) < APART_M)) stations.push([t, 0]);
    const ux = Math.cos(out), uy = Math.sin(out);
    add({x, y, ux, uy, from, to, stations, half: () => road.width / 2, ends: [[x + ux * from, y + uy * from], [x + ux * to, y + uy * to]],
      parts: [{index, from, to, share: t => t / length}]}, [shape]);
  }
  for (const {ends, turn, tangent} of joins) {
    if (!(tangent > 0)) continue;
    const [[a, sideA], [b, sideB]] = ends.map(([link, side]) => [drawn[link], side]), [px, py] = a.ends[sideA];
    const curve = curveAt(a.angles[sideA], b.angles[sideB], turn, tangent), length = curve.radius * turn, middle = length / 2;
    if (length < APART_M) continue;
    const x = px + curve.x, y = py + curve.y, rows = 2 * Math.max(1, Math.ceil(turn / 2 / ROW_TURN)), centre = curve.begin + curve.sweep / 2;
    const wide = [a, b].map(({index}) => roads[index].width / 2);
    // The way along each of the two links, to which the curve is drawn half and half.
    const part = ({index, length: whole}, side, from, to) => ({index, from, to,
      share: t => {const left = tangent * Math.abs(1 - t / middle); return (side ? whole - left : left) / whole;}});
    add({...curve, x, y, from: 0, to: length, mx: Math.cos(centre), my: Math.sin(centre), reach: Math.cos(turn / 2),
      ends: [curve.begin, curve.begin + curve.sweep].map(angle => [x + curve.radius * Math.cos(angle), y + curve.radius * Math.sin(angle)]),
      stations: Array.from({length: rows + 1}, (_, k) => [length * k / rows, k ? (k === rows ? -1 : 0) : 1]),
      half: t => wide[0] + (wide[1] - wide[0]) * heightProfile(t / length),
      parts: [part(a, sideA, 0, middle), part(b, sideB, middle, length)]}, [a, b]);
  }
  for (const line of lines) {
    const xs = line.ends.map(([x]) => x), ys = line.ends.map(([, y]) => y), bulge = line.sweep ? line.radius * (1 - line.reach) : 0;
    const widths = line.shapes.map(({index}) => roads[index].width / 2);
    line.widest = Math.max(...widths); line.narrow = Math.min(...widths);
    line.box = [Math.min(...xs) - bulge, Math.min(...ys) - bulge, Math.max(...xs) + bulge, Math.max(...ys) + bulge];
  }
  // Who has to make room for whom: the lines of links that share a place, where they are near each other at all.
  for (const line of lines) {
    const around = new Set(line.shapes.flatMap(shape => shape.places.flatMap(place => atPlace.get(place))).flatMap(shape => shape.lines));
    around.delete(line);
    line.near = [...around].filter(other => {
      const room = line.widest + other.widest, [x0, y0, x1, y1] = line.box, [u0, v0, u1, v1] = other.box;
      return x0 - room < u1 && u0 - room < x1 && y0 - room < v1 && v0 - room < y1;
    });
  }
  // Links that run into a place, all of them from one side: what lies behind them is rounded off.
  const rounds = [];
  for (const [place, at] of atPlace) {
    const arms = at.map(shape => {const side = shape.places.indexOf(place); return {shape, side, angle: wrap(shape.angles[side])};})
      .filter(({shape, side}) => !shape.tangents[side].length || Math.min(...shape.tangents[side]) === 0).sort((a, b) => a.angle - b.angle);
    const into = [...new Set(arms.flatMap(({shape: {ends, lines: own}, side}) => own.filter(line => line.ends.some(([x, y]) => Math.hypot(x - ends[side][0], y - ends[side][1]) < NEAR_M))))];
    arms.forEach(({shape: {index, ends}, side, angle}, k) => {
      const beyond = (arms.length === 1 ? TAU : wrap(arms[(k + 1) % arms.length].angle - angle)) - Math.PI;
      if (beyond < 1e-3) return;
      const [x, y] = ends[side], half = roads[index].width / 2, rays = Math.ceil(beyond / CAP_TURN), to = beyond * half;
      const round = {end: true, x, y, begin: angle + Math.PI / 2, from: 0, to, half: () => half, round: [], stations: Array.from({length: rays + 1}, (_, ray) => [to * ray / rays, 0]),
        near: [...new Set(into.flatMap(line => line.near))].filter(line => !into.includes(line)), parts: [{index, from: 0, to, share: () => side}]};
      for (const line of into) line.round.push(round);
      rounds.push(round);
    });
  }
  return {origin, shapes, lines, rounds};
}

// `roads` are {from, to, places, width}: the two ends as {longitude, latitude, height}, the places they stand for (null for
// an end that is none: the corridor just ends there), and the width in metres. Answers one mesh per road, {positions,
// indices, edge (-1 to 1 across), along (0 to 1 from the first end), length, middle}, or null for one without length.
export function corridorRibbons(roads) {
  if (!roads.length) return [];
  const {origin, shapes, lines, rounds} = middleLines(roads), all = [...lines, ...rounds];
  const meshes = shapes.map(({length, ends: [[ax, ay], [bx, by]]}, index) => (length > APART_M ? {positions: [], indices: [], edge: [], along: [], length,
    middle: toDegrees(origin, (ax + bx) / 2, (ay + by) / 2, (roads[index].from.height + roads[index].to.height) / 2)} : null));
  const corner = (index, x, y, edge, way) => {
    const mesh = meshes[index], {from, to} = roads[index], share = Math.min(1, Math.max(0, way));
    mesh.positions.push(toDegrees(origin, x, y, from.height + (to.height - from.height) * heightProfile(share)));
    mesh.edge.push(edge); mesh.along.push(share);
    return mesh.positions.length - 1;
  };
  layRows(all);
  for (const line of all) for (const {index, from, to, share} of line.parts) {
    const {indices} = meshes[index];
    let before = null;
    for (const {t, x, y, nx, ny, half, left, right} of line.rows) {
      if (t < from - NEAR_M || t > to + NEAR_M) continue;
      const [a, b] = [-right.far, left.far].map(s => corner(index, x + s * nx, y + s * ny, s / half, share(t)));
      if (before) indices.push(before[0], a, before[1], before[1], a, b);
      before = [a, b];
    }
  }
  return meshes;
}

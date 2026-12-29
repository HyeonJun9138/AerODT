// The curves an aircraft flies where its route turns, for every picture of a route: the corridors on the map
// (corridor_ribbons.js), the way of a planned flight (platform/web/flight_plan.js) and the design screen
// (route_studio/network_model.js).
//
// An aircraft turns on its wing along a circle and never over a corner, so a route is not drawn with one either. The rule
// and its numbers are those of the flight plan (models/include/aerodt/models/route_criteria.hpp);
// tests/web_live/test_route_criteria.py compares the two. Numbers only: metres and radians in, metres and radians out.

export const CLIMB_END_M = 800;         // from the takeoff pad: the climb is over
export const CRUISE_END_M = 800;        // before the landing pad: the descent begins
export const SHORTEST_REST_M = 200;     // of a link that is cut there; a shorter one is climbed to its end
export const TURN_RADIUS_M = 2000;
export const CORNER_DEG = 40;           // so much the pilot rounds off by itself, whatever room there is
export const SHARPEST_TURN_DEG = 120;   // of one curve
const TOLERANCE_DEG = 1;                // the pads of one deck lie in slightly different directions
const STRAIGHT_DEG = .5;                // so little is flown without a curve
const ALTERNATIVES_DEG = 20;            // how much sharper than the best way on another one may be and still be meant

const RAD = Math.PI / 180;
const TAU = 2 * Math.PI;
export const tangentM = (turn, radius = TURN_RADIUS_M) => radius * Math.tan(turn / 2);

// How far a flight turns that comes in along one link and goes on along another. Both directions lead away from the place.
export function turnBetween(a, b) {
  const between = Math.abs((((a - b) % TAU) + TAU + Math.PI) % TAU - Math.PI);
  return Math.PI - between;
}

// How much of a pad's link is flown as climb or descent.
export const terminalPartM = (length, end = CLIMB_END_M) => (length >= end + SHORTEST_REST_M ? end : length);

// Which links are flown into each other, and along which curve. A link is {from, to, length, out, back}: the places at its
// two ends (null for an end that lies nowhere), metres, and the directions it leaves them in. Answers {place, ends, turn,
// tangent, radius}, `ends` being two [link, side] with side 0 at `from` and 1 at `to`.
//
// Every two links that meet nearly in line are one way. A link that nothing goes on from in line is flown round to the
// straightest there is, when the whole curve has room; where it has none the aircraft leaves its wing and goes over the
// place itself, and the two links meet there in a corner. Where links cross, nothing but the flights themselves tells which
// of them turn there: `flown(place, a, b)`, when it is given, answers whether one goes from link `a` over the place to `b`.
export function joinLinks(links, flown = null) {
  const places = new Map(), taken = links.map(() => [0, 0]), joins = [];
  links.forEach((link, index) => [link.from, link.to].forEach((place, side) => {
    if (place == null) return;
    if (!places.has(place)) places.set(place, []);
    places.get(place).push({link: index, side, angle: side ? link.back : link.out, met: false});
  }));
  // What a link still has for the curves at one of its ends, beside those at the other.
  const room = ({link, side}) => {
    const {length} = links[link], mine = taken[link][side], other = taken[link][1 - side];
    return mine + other > length ? length * mine / (mine + other) : length - other;
  };
  const take = ({link, side}, tangent) => {taken[link][side] = Math.max(taken[link][side], tangent);};
  const join = (place, a, b, turn, tangent) => {
    a.met = b.met = true;
    joins.push({place, ends: [[a.link, a.side], [b.link, b.side]], turn, tangent, radius: turn > 0 ? tangent / Math.tan(turn / 2) : Infinity});
  };
  const pairs = ends => ends.flatMap((a, i) => ends.slice(i + 1).map(b => ({a, b, turn: turnBetween(a.angle, b.angle)})));
  const inLine = [];
  for (const [place, ends] of places) for (const pair of pairs(ends)) {
    if (pair.turn > (CORNER_DEG + TOLERANCE_DEG) * RAD) continue;
    inLine.push({place, ...pair});
    take(pair.a, tangentM(pair.turn)); take(pair.b, tangentM(pair.turn));
  }
  for (const {place, a, b, turn} of inLine) {
    if (turn < STRAIGHT_DEG * RAD) join(place, a, b, 0, 0);
    else join(place, a, b, turn, Math.min(tangentM(turn), room(a), room(b)));
  }
  for (const [place, ends] of places) {
    if (!flown && ends.every(end => end.met)) continue;
    const curves = pairs(ends).filter(({turn}) => turn > (CORNER_DEG + TOLERANCE_DEG) * RAD && turn <= SHARPEST_TURN_DEG * RAD);
    const chosen = new Set(flown ? curves.filter(({a, b}) => flown(place, a.link, b.link)) : []);
    for (const {a, b} of chosen) a.met = b.met = true;
    for (const end of ends.filter(({met}) => !met)) {
      const own = curves.filter(({a, b}) => a === end || b === end), least = Math.min(...own.map(pair => pair.turn));
      for (const pair of own) if (pair.turn <= least + ALTERNATIVES_DEG * RAD) chosen.add(pair);
    }
    for (const {a, b, turn} of [...chosen].sort((one, other) => one.turn - other.turn)) {
      const tangent = tangentM(turn);
      if (tangent > room(a) || tangent > room(b)) continue;
      take(a, tangent); take(b, tangent);
      join(place, a, b, turn, tangent);
    }
  }
  return joins;
}

// The curve from the link that leaves a place in direction `a` to the one that leaves it in direction `b`, in metres around
// the place: its centre, where on the circle it begins, and how far round it goes (counter-clockwise above zero).
export function curveAt(a, b, turn, tangent) {
  const radius = tangent / Math.tan(turn / 2), away = radius / Math.cos(turn / 2);
  const [mx, my] = [Math.cos(a) + Math.cos(b), Math.sin(a) + Math.sin(b)], long = Math.hypot(mx, my);
  const x = mx / long * away, y = my / long * away;
  const begin = Math.atan2(tangent * Math.sin(a) - y, tangent * Math.cos(a) - x), end = Math.atan2(tangent * Math.sin(b) - y, tangent * Math.cos(b) - x);
  const round = ((end - begin) % TAU + TAU + Math.PI) % TAU - Math.PI;
  return {x, y, radius, begin, sweep: Math.sign(round) * turn};
}

// The links of a stored network as they are drawn on a flat map: straight from where the curves at one end leave off to where
// those at the other begin, and along the near half of every curve. `placed` answers where an end lies as [x, y] in metres
// with y to the north, or nothing. Answers {straight: [[x, y], [x, y]] or null, arcs: [{x, y, radius, begin, sweep}]} by the
// link's id, an arc running from the link towards the next one. `ways` are the places flights go over, in order, where that
// is known.
const isPad = id => String(id).startsWith('fato:');   // the climb or the descent there is flown straight
export function drawnLinks(network, placed, ways = null) {
  const links = network.map(({id, from, to}) => ({id, from, to, a: placed(from), b: placed(to)})).filter(({a, b}) => a && b);
  const shapes = links.map(({from, to, a, b}) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return {length, out: Math.atan2(b[1] - a[1], b[0] - a[0]), free: isPad(from) || isPad(to) ? length - terminalPartM(length) : length, tangents: [[], []], arcs: []};
  });
  const over = new Set([...ways ?? []].flatMap(way => way.slice(2).map((next, i) => [way[i], way[i + 1], next].join('\n'))));
  const far = (link, place) => (links[link].from === place ? links[link].to : links[link].from);
  const flown = (place, a, b) => [[a, b], [b, a]].some(([one, other]) => over.has([far(one, place), place, far(other, place)].join('\n')));
  const joins = joinLinks(links.map(({from, to}, i) => ({from: isPad(from) ? null : from, to: isPad(to) ? null : to,
    length: shapes[i].free, out: shapes[i].out, back: shapes[i].out + Math.PI})), over.size ? flown : null);
  for (const {ends, turn, tangent} of joins) {
    for (const [link, side] of ends) shapes[link].tangents[side].push(tangent);
    if (!(tangent > 0)) continue;
    const [[one, sideA], [other, sideB]] = ends, [px, py] = sideA ? links[one].b : links[one].a;
    const {x, y, radius, begin, sweep} = curveAt(shapes[one].out + sideA * Math.PI, shapes[other].out + sideB * Math.PI, turn, tangent);
    shapes[one].arcs.push({x: px + x, y: py + y, radius, begin, sweep: sweep / 2});
    shapes[other].arcs.push({x: px + x, y: py + y, radius, begin: begin + sweep, sweep: -sweep / 2});
  }
  return new Map(shapes.map(({length, out, tangents, arcs}, i) => {
    const [x, y] = links[i].a, [from, left] = tangents.map(list => (list.length ? Math.min(...list) : 0)), to = length - left;
    const at = t => [x + t * Math.cos(out), y + t * Math.sin(out)];
    return [links[i].id, {straight: to > from ? [at(from), at(to)] : null, arcs}];
  }));
}
// One of them as the data of an SVG path: `put` places [x, y] on the drawing, `scale` is the drawing's units for a metre.
export function linkPath({straight, arcs}, put, scale, digits = 4) {
  const at = point => put(point).map(value => value.toFixed(digits)).join(' ');
  const on = ({x, y, radius}, angle) => at([x + radius * Math.cos(angle), y + radius * Math.sin(angle)]);
  return (straight ? `M${at(straight[0])}L${at(straight[1])}` : '') + arcs.map(arc => {
    const radius = (arc.radius * scale).toFixed(digits);
    return `M${on(arc, arc.begin)}A${radius} ${radius} 0 0 ${arc.sweep > 0 ? 0 : 1} ${on(arc, arc.begin + arc.sweep)}`;
  }).join('');
}
// How far a point of the map lies from one of them.
export function awayFromLink({straight, arcs}, x, y) {
  const to = (px, py) => Math.hypot(x - px, y - py);
  let least = Infinity;
  if (straight) {
    const [[ax, ay], [bx, by]] = straight, dx = bx - ax, dy = by - ay, share = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    least = to(ax + share * dx, ay + share * dy);
  }
  for (const {x: cx, y: cy, radius, begin, sweep} of arcs) {
    const round = ((Math.atan2(y - cy, x - cx) - begin) * Math.sign(sweep) % TAU + TAU) % TAU;
    const end = angle => to(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle));
    least = Math.min(least, round <= Math.abs(sweep) ? Math.abs(to(cx, cy) - radius) : Math.min(end(begin), end(begin + sweep)));
  }
  return least;
}

// A way from place to place with its corners flown as curves: points of [x, y, height] in metres. Whatever else a point
// carries stays with it, and with every point of its curve, the middle one of which is the nearest to the place.
export function curvedWay(points, step = 5 * RAD) {
  const length = [], direction = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i][0] - points[i - 1][0], dy = points[i][1] - points[i - 1][1];
    length.push(Math.hypot(dx, dy)); direction.push(Math.atan2(dy, dx));
  }
  const last = points.length - 1, turns = points.map((_, i) => (i && i < last && length[i - 1] > 1 && length[i] > 1
    ? turnBetween(direction[i - 1] + Math.PI, direction[i]) : 0));
  const wanted = turns.map(turn => (turn >= STRAIGHT_DEG * RAD && turn <= (SHARPEST_TURN_DEG + TOLERANCE_DEG) * RAD ? tangentM(turn) : 0));
  const share = leg => {const both = wanted[leg] + wanted[leg + 1]; return both > length[leg] ? length[leg] / both : 1;};
  const way = [];
  points.forEach((point, i) => {
    if (!wanted[i]) {way.push(point); return;}
    const tangent = wanted[i] * Math.min(share(i - 1), share(i)), turn = turns[i];
    const curve = curveAt(direction[i - 1] + Math.PI, direction[i], turn, tangent), rows = 2 * Math.max(1, Math.ceil(turn / 2 / step));
    // The height goes on evenly from where the curve leaves one leg to where it meets the next.
    const height = (other, leg) => point[2] + (points[other][2] - point[2]) * tangent / length[leg];
    const from = height(i - 1, i - 1), to = height(i + 1, i);
    for (let k = 0; k <= rows; k++) {
      const angle = curve.begin + curve.sweep * k / rows;
      way.push([point[0] + curve.x + curve.radius * Math.cos(angle), point[1] + curve.y + curve.radius * Math.sin(angle), from + (to - from) * k / rows, ...point.slice(3)]);
    }
  });
  return way;
}

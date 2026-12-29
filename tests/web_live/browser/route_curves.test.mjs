import test from 'node:test';
import assert from 'node:assert/strict';
import {CLIMB_END_M, SHORTEST_REST_M, TURN_RADIUS_M, awayFromLink, curveAt, curvedWay, drawnLinks, joinLinks, linkPath, tangentM, terminalPartM, turnBetween}
  from '../../../visualization/web/route_curves.js';

const RAD = Math.PI / 180;
const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);
// Links around a place N at (0, 0), {name: [direction in degrees it leaves N in, metres]}.
const around = arms => Object.entries(arms).map(([name, [degrees, length]]) => ({from: 'N', to: name, length, out: degrees * RAD, back: (degrees + 180) * RAD}));
const found = arms => {
  const names = Object.keys(arms);
  return joinLinks(around(arms)).map(({ends, turn, tangent, radius}) => ({pair: ends.map(([link]) => names[link]).sort().join(' '), turn: Math.round(turn / RAD), tangent: Math.round(tangent), radius: Math.round(radius)}));
};

test('a turn is what is missing to a straight way through', () => {
  close(turnBetween(180 * RAD, 0), 0); close(turnBetween(180 * RAD, 40 * RAD), 40 * RAD); close(turnBetween(180 * RAD, -40 * RAD), 40 * RAD);
  close(turnBetween(350 * RAD, 10 * RAD), 160 * RAD, 1e-9);
  close(tangentM(40 * RAD), 727.94, .01); close(tangentM(90 * RAD), TURN_RADIUS_M, 1e-6);
});

test('a climb takes the first stretch of a link and leaves a rest worth the name', () => {
  assert.equal(terminalPartM(3000), CLIMB_END_M);
  assert.equal(terminalPartM(CLIMB_END_M + SHORTEST_REST_M), CLIMB_END_M);
  assert.equal(terminalPartM(990), 990, 'too short to be cut: climbed to its end');
});

test('a curve touches both links where it begins and ends, and lies on the inside of the corner', () => {
  for (const [a, b, turn] of [[180, 40, 40], [180, -90, 90], [30, 160, 50]]) {
    const tangent = tangentM(turn * RAD), {x, y, radius, begin, sweep} = curveAt(a * RAD, b * RAD, turn * RAD, tangent);
    close(radius, TURN_RADIUS_M, 1e-6); close(Math.abs(sweep), turn * RAD);
    for (const [angle, degrees] of [[begin, a], [begin + sweep, b]]) {
      const px = x + radius * Math.cos(angle), py = y + radius * Math.sin(angle);
      close(px, tangent * Math.cos(degrees * RAD), 1e-6); close(py, tangent * Math.sin(degrees * RAD), 1e-6);
      close((px - x) * Math.cos(degrees * RAD) + (py - y) * Math.sin(degrees * RAD), 0, 1e-6);   // at right angles to the radius
    }
    // Half way round it passes the corner at the distance the curve cuts it off by.
    close(Math.hypot(x + radius * Math.cos(begin + sweep / 2), y + radius * Math.sin(begin + sweep / 2)), radius * (1 / Math.cos(turn * RAD / 2) - 1), 1e-6);
  }
});

test('links that go on nearly in line are one way, along the full curve where there is room', () => {
  assert.deepEqual(found({west: [180, 3000], east: [30, 3000]}), [{pair: 'east west', turn: 30, tangent: 536, radius: 2000}]);
  assert.deepEqual(found({west: [180, 3000], east: [0, 3000]}).map(({turn, tangent}) => [turn, tangent]), [[0, 0]], 'straight on');
  // Three links: the two that would mean turning back on oneself are not joined.
  assert.deepEqual(found({west: [180, 3000], up: [25, 3000], down: [-25, 3000]}).map(({pair}) => pair).sort(), ['down west', 'up west']);
});

test('two turns share the link between them, and their curves become tighter than flown at most by what is missing', () => {
  // A 1,000 m link between two turns of forty degrees: 500 m for each curve instead of 728 m.
  const links = [{from: 'a', to: 'm', length: 3000, out: 0, back: Math.PI}, {from: 'm', to: 'n', length: 1000, out: 40 * RAD, back: 220 * RAD}, {from: 'n', to: 'b', length: 3000, out: 80 * RAD, back: 260 * RAD}];
  const joins = joinLinks(links);
  assert.equal(joins.length, 2);
  for (const {tangent, radius} of joins) {close(tangent, 500, 1e-6); close(radius, 500 / Math.tan(20 * RAD), 1e-6);}
});

test('a link nothing goes on from in line is flown round where the whole curve has room, and is a corner where it has none', () => {
  assert.deepEqual(found({west: [180, 5000], north: [90, 5000]}), [{pair: 'north west', turn: 90, tangent: 2000, radius: 2000}]);
  assert.deepEqual(found({west: [180, 5000], north: [90, 1500]}), [], 'no room for two kilometres');
  assert.deepEqual(found({west: [180, 50000], back: [130, 50000]}), [], 'nobody turns back by 130 degrees along a curve');
  // The straightest way on, and another one nearly as good; not the one much sharper than that.
  assert.deepEqual(found({west: [180, 9000], a: [60, 9000], b: [-70, 9000]}).map(({pair, turn}) => `${pair} ${turn}`), ['a west 60', 'a b 50', 'b west 70'].sort((x, y) => Number(x.split(' ')[2]) - Number(y.split(' ')[2])));
  assert.deepEqual(found({west: [180, 9000], east: [0, 9000], north: [89, 9000]}).map(({pair, turn}) => `${pair} ${turn}`), ['east west 0', 'north west 89', 'east north 91']);
});

test('an end that lies nowhere is joined to nothing', () => {
  assert.deepEqual(joinLinks([{from: 'a', to: null, length: 3000, out: 0, back: Math.PI}, {from: 'b', to: null, length: 3000, out: 0, back: Math.PI}]), []);
});

// West to the corner and on to the north, with a pad at the end of it.
const places = {west: [-6000, 0], corner: [0, 0], north: [0, 6000], 'fato:P:F1': [0, 9000]};
const network = [{id: 'in', from: 'west', to: 'corner'}, {id: 'on', from: 'corner', to: 'north'}, {id: 'down', from: 'north', to: 'fato:P:F1'}, {id: 'loose', from: 'corner', to: 'nowhere'}];

test('a stored network is drawn straight between its curves, every link with the near half of each', () => {
  const shapes = drawnLinks(network, id => places[id]);
  assert.deepEqual([...shapes.keys()], ['in', 'on', 'down'], 'a link to nowhere is not drawn');
  const {straight, arcs: [arc]} = shapes.get('in');
  close(straight[0][0], -6000); close(straight[1][0], -2000, 1e-6);
  close(arc.x, -2000, 1e-6); close(arc.y, 2000, 1e-6); close(arc.radius, 2000, 1e-6); close(Math.abs(arc.sweep), 45 * RAD);
  const end = ({x, y, radius, begin, sweep}) => [x + radius * Math.cos(begin + sweep), y + radius * Math.sin(begin + sweep)];
  const [onward] = shapes.get('on').arcs;
  end(arc).forEach((value, axis) => close(value, end(onward)[axis], 1e-6));   // the two halves meet in the middle
  assert.deepEqual([shapes.get('down').arcs.length, shapes.get('down').straight.map(point => point.map(Math.round))], [0, [[0, 6000], [0, 9000]]]);
  // A climb is flown straight: there is no curve over the first 800 m from a pad.
  const near = drawnLinks([{id: 'up', from: 'fato:P:F1', to: 'a'}, {id: 'off', from: 'a', to: 'b'}], id => ({'fato:P:F1': [0, 0], a: [1400, 0], b: [1400, 9000]})[id]);
  assert.equal(near.get('up').arcs.length, 0, 'no room for the whole curve: a corner');
  const far = drawnLinks([{id: 'up', from: 'fato:P:F1', to: 'a'}, {id: 'off', from: 'a', to: 'b'}], id => ({'fato:P:F1': [0, 0], a: [2900, 0], b: [2900, 9000]})[id]);
  close(far.get('up').straight[1][0], 900, 1e-6);
});

test('where routes cross, the flights tell which of the links turn into each other', () => {
  // Four arms, each a link in and one out: straight across nobody needs to be told, round the corner only who flies there.
  const arms = {w: [-6000, 0], e: [6000, 0], n: [0, 6000], s: [0, -6000], X: [0, 0]};
  const cross = Object.keys(arms).filter(id => id !== 'X').flatMap(id => [{id: `${id}X`, from: id, to: 'X'}, {id: `X${id}`, from: 'X', to: id}]);
  const curved = ways => [...drawnLinks(cross, id => arms[id], ways)].filter(([, {arcs}]) => arcs.length).map(([id]) => id);
  assert.deepEqual(curved(null), []); assert.deepEqual(curved([]), []);
  assert.deepEqual(curved([['w', 'X', 'e'], ['w', 'X', 'n'], ['w', 'X', 'n']]), ['wX', 'Xw', 'nX', 'Xn'], 'there and back are one line');
  const shapes = drawnLinks(cross, id => arms[id], [['w', 'X', 'n']]);
  assert.deepEqual(shapes.get('wX').straight.map(point => point.map(Math.round)), [[-6000, 0], [0, 0]], 'straight on as well');
  // What nobody flies is still drawn by its directions.
  assert.equal(drawnLinks(network, id => places[id], [['west', 'corner', 'nowhere']]).get('in').arcs.length, 1);
});

test('a drawn link is the data of a path and is found under the pointer along its curve', () => {
  const shape = drawnLinks(network, id => places[id]).get('in');
  // A drawing of 1 px for 10 m with y downwards.
  const path = linkPath(shape, ([x, y]) => [x / 10, -y / 10], .1, 1);
  assert.match(path, /^M-600\.0 -?0\.0L-200\.0 -?0\.0M-200\.0 -?0\.0A200\.0 200\.0 0 0 0 -58\.6 -58\.6$/);
  close(awayFromLink(shape, -4000, 120), 120, 1e-6); close(awayFromLink(shape, -6300, 400), 500, 1e-6);
  // Half way round the first half of the curve, and the corner itself, which nobody flies over.
  close(awayFromLink(shape, -2000 + 1950 * Math.sin(22.5 * RAD), 2000 - 1950 * Math.cos(22.5 * RAD)), 50, 1e-6);
  close(awayFromLink(shape, 0, 0), 2000 * (Math.SQRT2 - 1), 1e-6);
  close(awayFromLink({straight: null, arcs: shape.arcs}, -2300, 0), 300, 1e-6);
});

test('a planned way is drawn along its curves, keeps its ends and climbs evenly through a turn', () => {
  const way = curvedWay([[0, 0, 300], [3000, 0, 300], [3000, 3000, 400]]);
  assert.deepEqual(way[0], [0, 0, 300]); assert.deepEqual(way.at(-1), [3000, 3000, 400]);
  assert.ok(way.length > 15, 'a point every five degrees');
  const curve = way.slice(1, -1);
  for (const [x, y] of curve) close(Math.hypot(x - 1000, y - 2000), 2000, 1e-6);
  close(curve[0][0], 1000, 1e-6); close(curve[0][2], 300, 1e-6); close(curve.at(-1)[1], 2000, 1e-6); close(curve.at(-1)[2], 300 + 100 * 2 / 3, 1e-6);
  curve.reduce((before, point) => {assert.ok(point[2] >= before[2]); return point;});
  // What a place carries besides goes with every point of its curve, the middle one of which is the nearest to it.
  const named = curvedWay([[0, 0, 0, 'msl', 0], [3000, 0, 0, 'agl', 1], [3000, 3000, 0, 'msl', 2]]);
  const middle = named.filter(point => point[4] === 1), nearest = [...middle].sort((a, b) => Math.hypot(a[0] - 3000, a[1]) - Math.hypot(b[0] - 3000, b[1]))[0];
  assert.ok(middle.length % 2 && middle.every(point => point[3] === 'agl')); assert.equal(middle[(middle.length - 1) / 2], nearest);
  assert.deepEqual([named[0].slice(3), named.at(-1).slice(3)], [['msl', 0], ['msl', 2]]);
  // Nothing to round off: on the straight, back the way it came, and where two places lie on each other.
  const straight = [[0, 0, 300], [1000, 0, 300], [2000, 0, 300]], back = [[0, 0, 0], [1000, 0, 0], [100, 10, 0]], twice = [[0, 0, 0], [0, 0, 90], [500, 500, 90]];
  for (const points of [straight, back, twice]) assert.deepEqual(curvedWay(points), points);
  // Two turns with little room between them: the curves meet, they do not overlap.
  const close_ = curvedWay([[0, 0, 0], [3000, 0, 0], [3600, 600, 0], [3600, 3600, 0]]);
  close_.reduce((before, point) => {assert.ok(point[0] >= before[0] - 1e-6 && point[1] >= before[1] - 1e-6, `${before} to ${point}`); return point;});
});

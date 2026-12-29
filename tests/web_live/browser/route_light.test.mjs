import test from 'node:test';
import assert from 'node:assert/strict';
import {WAVE_LOOP_M, lightPaths, pathWaves, pathWeight, roadFlows, waveSpacing} from '../../../visualization/web/route_light_paths.js';
import {RouteLight, wavePace} from '../../../visualization/web/route_light.js';
import {distanceMetres, toDegrees} from '../../../visualization/web/route_geometry.js';

const CENTRE = {longitude: 127, latitude: 37.5};
const at = ([east, north, height = 300]) => {const [longitude, latitude] = toDegrees(CENTRE, east, north, height); return {longitude, latitude, height};};
// Roads between named places, {name: [east, north, height]}, as [from, to, deck].
const network = (places, roads) => roads.map(([from, to, deck], i) => ({id: `link:${from}${to}`, links: [`${from}${to}`], from: at(places[from]), to: at(places[to]),
  places: [from, to], width: 300, ...(deck && {deck: at(places[deck])}), index: i}));
const close = (a, b, tolerance) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);
const point = ({place: [longitude, latitude, height]}) => ({longitude, latitude, height});
const mod = (value, by) => ((value % by) + by) % by;
const apart = (a, b, by) => {const gap = mod(a - b, by); return Math.min(gap, by - gap);};

test('a corridor is one line of its own length, and goes down to its deck', () => {
  const net = lightPaths(network({a: [0, 0], b: [6000, 0], d: [6900, 0, 40]}, [['a', 'b', 'd']]));
  assert.equal(net.paths.length, 2);
  const [line, down] = net.paths;
  close(line.length, 6000, 25);
  assert.equal(down.deck, true);
  close(point(down.rows.at(-1)).height, 40, .5); close(distanceMetres(point(down.rows[0]), point(line.rows.at(-1))), 0, 1);
  // The light runs out from the deck when the map opens.
  assert.ok(down.rows.at(-1).port < 1 && line.rows[0].port > line.rows.at(-1).port && net.farthest >= line.rows[0].port);
});

test('one corridor goes on into the next along the curve that is flown there', () => {
  const {paths, joins} = lightPaths(network({a: [-8000, 0], m: [0, 0], b: [5000, 6000]}, [['a', 'm'], ['m', 'b']]));
  const curve = paths.find(({joint}) => joint), [first, second] = paths.filter(({joint}) => !joint);
  assert.ok(curve && joins.length === 1 && curve.rows.length > 4);
  close(distanceMetres(point(first.rows.at(-1)), point(curve.rows[0])), 0, 2);
  close(distanceMetres(point(curve.rows.at(-1)), point(second.rows[0])), 0, 2);
});

test('a corner too sharp for a flown curve is rounded all the same, and nothing is left open', () => {
  const roads = network({a: [-3000, 0], m: [0, 0], b: [-2600, 1500]}, [['a', 'm'], ['m', 'b']]), {paths} = lightPaths(roads);
  const bend = paths.find(({joint}) => joint), straights = paths.filter(({joint}) => !joint);
  assert.ok(bend, 'the corner has a path of its own');
  for (const row of [bend.rows[0], bend.rows.at(-1)]) {
    assert.ok(Math.min(...straights.flatMap(({rows}) => [rows[0], rows.at(-1)]).map(end => distanceMetres(point(end), point(row)))) < 2);
  }
  assert.ok(bend.rows.every((row, i) => !i || row.along > bend.rows[i - 1].along));
});

test('a curve leaves a road over the end it stands at, however short that road is', () => {
  // The turn at m takes more than half of the short road for itself.
  const roads = network({a: [-8000, 0], m: [0, 0], n: [750, 1300], b: [900, 9000]}, [['a', 'm'], ['m', 'n'], ['n', 'b']]), {paths} = lightPaths(roads);
  const plane = ({longitude, latitude}) => [(longitude - CENTRE.longitude) * 88000, (latitude - CENTRE.latitude) * 111000];
  const way = (from, to) => {const [a, b] = [plane(from), plane(to)], n = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / n, (b[1] - a[1]) / n];};
  const curves = paths.filter(({joint}) => joint);
  assert.equal(curves.length, 2);
  for (const {rows, joint} of curves) for (const [[road, side], first, next] of [[joint.from, 0, 1], [joint.to, rows.length - 1, rows.length - 2]]) {
    const {from, to} = roads[road], out = side ? way(from, to) : way(to, from), on = way(point(rows[first]), point(rows[next]));
    assert.ok(out[0] * on[0] + out[1] * on[1] > .9, `road ${road} over its end ${side}`);
  }
});

test('waves run as far apart as the flights of the hour, in halves of one distance', () => {
  assert.equal(waveSpacing(0), 0); assert.equal(waveSpacing(.5), 0); assert.equal(waveSpacing(undefined), 0);
  assert.equal(waveSpacing(4), WAVE_LOOP_M);
  for (const perHour of [1, 6, 17, 40, 90]) assert.equal(WAVE_LOOP_M % waveSpacing(perHour), 0);
  assert.ok(waveSpacing(40) < waveSpacing(17) && waveSpacing(17) < waveSpacing(6));
  assert.ok(waveSpacing(1000) >= 3000, 'and never so close that they are one line');
});

test('a wave that leaves a corridor is the wave that comes in on the next', () => {
  const net = lightPaths(network({a: [-9000, 0], m: [0, 0], b: [7000, 5000], c: [15000, 5000]}, [['a', 'm'], ['m', 'b'], ['b', 'c']]));
  const flows = net.lengths.map(() => ({forward: 17, back: 6})), waves = pathWaves(net, flows);
  const straight = road => net.paths.findIndex(path => !path.joint && path.road === road);
  for (const [i, path] of net.paths.entries()) {
    if (!path.joint) continue;
    const {from: [a], to: [b]} = path.joint, [one, two] = [a, b].map(straight), wave = waves[i], step = wave.forward;
    const out = waves[one].begin + net.paths[one].rows.at(-1).along, into = waves[two].begin + net.paths[two].rows[0].along;
    assert.ok(apart(out, wave.begin, step) < 5 && apart(wave.begin + path.length * wave.stretch[0], into, step) < 5, 'there');
    const home = waves[two].end - net.paths[two].rows[0].along, off = waves[one].end - net.paths[one].rows.at(-1).along;
    assert.ok(apart(home, wave.end - path.length * wave.stretch[1], wave.back) < 5 && apart(wave.end, off, wave.back) < 5, 'and back');
  }
});

test('the flights of parallel links are added up the way the road runs', () => {
  const roads = network({a: [0, 0], b: [5000, 0]}, [['a', 'b']]);
  roads[0].links = ['there', 'home'];
  const traffic = new Map([['there', {forward: 5, back: 1, usual: 4}], ['home', {forward: 3, back: 2, usual: 2}]]);
  assert.deepEqual(roadFlows(roads, traffic, id => id === 'there'), [{forward: 7, back: 4, usual: 6}]);
  assert.deepEqual(roadFlows(roads, new Map(), () => true), [{forward: 0, back: 0, usual: 0}]);
});

test('a path is stronger the more is flown on it, and a busy one stays so in the small hours', () => {
  assert.ok(pathWeight(2) < pathWeight(9) && pathWeight(9) < pathWeight(30));
  assert.equal(pathWeight(500), 1); assert.equal(pathWeight(0), 0);
  assert.ok(pathWeight(0, 20) > pathWeight(0, 2) && pathWeight(0, 20) < pathWeight(20));
  assert.ok(pathWeight(null) > 0 && pathWeight(null) < .5, 'nobody has said anything yet');
});

test('waves go at a pace the eye follows from every height', () => {
  for (const height of [2500, 7000, 14000, 24000, 120000]) {
    // Metres of ground a CSS pixel shows in the middle of a picture of 900 with the map's field of view.
    const pixel = 2 * Math.tan(Math.PI / 6) * height / 900, onScreen = wavePace(height) / pixel;
    assert.ok(onScreen > 12 && onScreen < 170, `${height} m: ${onScreen.toFixed(0)} px/s`);
  }
});

test('new flights an hour wait until the old waves have gone down', () => {
  const light = Object.assign(Object.create(RouteLight.prototype), {flows: [{forward: 4, back: 0}], command: {}, swell: 1, waiting: null, stale: null});
  light.setFlows([{forward: 4, back: 0}]);
  assert.equal(light.waiting, null, 'nothing new');
  const more = [{forward: 9, back: 0}];
  light.setFlows(more);
  assert.equal(light.waiting.flows, more); assert.equal(light.stale, null);
  Object.assign(light, {swell: 0, waiting: null}); light.setFlows(more);
  assert.equal(light.flows, more); assert.equal(light.stale, 'waves');
});

test('until its first picture is there nothing is shown for it, and after a while the corridors are', () => {
  let time = 1000;
  const light = Object.assign(Object.create(RouteLight.prototype), {roads: [{}], command: null, linked: false, broken: false, closed: false, shownAt: 1000, now: () => time});
  assert.equal(light.ready, false); assert.equal(light.coming, true);
  time = 20000;
  assert.equal(light.coming, false, 'it takes too long');
  time = 2000; light.broken = true;
  assert.equal(light.coming, false, 'it will not come');
  Object.assign(light, {broken: false, command: {}, linked: true});
  assert.equal(light.ready, true); assert.equal(light.coming, false);
});

test('without the graphics it needs there is no light, and the corridors stay as they are', () => {
  assert.equal(RouteLight.fits({}, {primitives: {add() {}}}), false);
  assert.equal(RouteLight.fits({}, {context: {webgl2: true}, primitives: {add() {}}}), false);
});

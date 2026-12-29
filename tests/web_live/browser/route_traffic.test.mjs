import test from 'node:test';
import assert from 'node:assert/strict';
import {RouteTraffic, RouteWays, SeenTraffic} from '../../../visualization/web/route_traffic.js';
import {toDegrees} from '../../../visualization/web/route_geometry.js';

const CENTRE = {longitude: 127, latitude: 37.5};
const at = (east, north) => {const [longitude, latitude] = toDegrees(CENTRE, east, north, 300); return {longitude, latitude, altitude_m: 300};};
// Two vertiports with a pad each, a straight way over m and a longer one over n.
const network = {
  nodes: [{id: 'm', kind: 'waypoint', ...at(3000, 0)}, {id: 'n', kind: 'waypoint', ...at(3000, 4000)}, {id: 'k', kind: 'waypoint', ...at(6000, 0)}],
  fatos: [{id: 'fato:A:F1', kind: 'fato', vertiport: 'A', ...at(0, 0)}, {id: 'fato:B:F1', kind: 'fato', vertiport: 'B', ...at(9000, 0)}],
  links: [
    {id: 'up A', from: 'fato:A:F1', to: 'm'}, {id: 'down A', from: 'm', to: 'fato:A:F1'}, {id: 'up B', from: 'fato:B:F1', to: 'k'}, {id: 'down B', from: 'k', to: 'fato:B:F1'},
    {id: 'mk', from: 'm', to: 'k'}, {id: 'mn', from: 'm', to: 'n'}, {id: 'nk', from: 'n', to: 'k'},
  ],
};
const flight = (origin, destination, takeoff) => ({origin, departure_fato: 'F1', destination, arrival_fato: 'F1', departure: takeoff - 60, takeoff, arrival: takeoff + 600});

test('a flight goes the shortest way, and a corridor is flown both ways', () => {
  const ways = new RouteWays(network), ids = way => way.map(({id, back}) => (back ? `${id} back` : id));
  assert.deepEqual(ids(ways.way('A', 'F1', 'B', 'F1')), ['up A', 'mk', 'down B']);
  assert.deepEqual(ids(ways.way('B', 'F1', 'A', 'F1')), ['up B', 'mk back', 'down A']);
  assert.deepEqual(ways.way('A', 'F1', 'C', 'F1'), [], 'and none where there is no such place');
  assert.deepEqual(ids(ways.way('A', 'gone', 'B', 'gone')), ['up A', 'mk', 'down B'], 'a pad that is not there means any of its vertiport');
});

test('a corridor for one direction is not flown against it', () => {
  const single = {...network, links: network.links.map(link => (link.id === 'mk' ? {...link, direction: 'forward'} : link))};
  assert.deepEqual(new RouteWays(single).way('B', 'F1', 'A', 'F1').map(({id}) => id), ['up B', 'nk', 'mn', 'down A']);
});

test('the flights an hour are those of the half hour before and after', () => {
  const ways = new RouteWays(network), day = [0, 600, 1200, 9000].map(t => flight('A', 'B', 36000 + t)).concat(flight('B', 'A', 36300));
  const now = ways.around(day, 36600);
  assert.deepEqual(now.get('mk'), {forward: 3, back: 1}); assert.deepEqual(now.get('up B'), {forward: 1, back: 0});
  assert.equal(now.has('mn'), false);
  assert.equal(ways.around(day, 3600).size, 0, 'nothing in the small hours');
  const usual = ways.usual(day);
  assert.ok(usual.get('mk') > usual.get('up B') && !usual.has('mn'));
});

test('the map is told once in five minutes of the day, and that nothing flies any more', () => {
  const told = [], layer = {network, setTraffic: traffic => told.push(traffic)}, traffic = new RouteTraffic(layer), day = [flight('A', 'B', 36000)];
  assert.equal(traffic.show(day, 36300), true); assert.equal(traffic.show(day, 36310), false);
  assert.equal(told.length, 1); assert.ok(told[0].get('mk').forward === 1 && told[0].get('mk').usual > 0);
  assert.equal(traffic.show(day, 80000), true);
  assert.ok(told[1].get('mk').forward === 0 && told[1].get('mk').usual > 0, 'the way it is used as a rule stays known');
  layer.network = {...network}; assert.equal(traffic.show(day, 80000), true, 'a network drawn anew is told too');
  traffic.clear(); traffic.clear();
  assert.deepEqual(told.slice(3), [null]);
});

test('without a timetable the aircraft are counted as they pass, each road once', () => {
  const roads = [{links: ['mk'], from: at(0, 0), to: at(6000, 0)}, {links: ['cross'], from: at(3000, -4000), to: at(3000, 4000)}];
  let flows = null;
  const layer = {lightRoads: roads, light: {setFlows: value => {flows = value;}}}, seen = new SeenTraffic(layer);
  for (let k = 0; k <= 60; k++) {
    const east = at(100 + 90 * k, 60), west = at(5900 - 90 * k, -60);
    seen.look([['one', east.longitude, east.latitude], ['two', west.longitude, west.latitude]], 1000 + 2 * k, 2000 * k);
  }
  assert.ok(flows, 'told after a while');
  assert.ok(flows[0].forward > 0 && flows[0].forward === flows[0].back, 'one flight each way');
  assert.deepEqual(flows[1], {forward: 0, back: 0}, 'who only crosses a road does not fly along it');
  seen.look([], 500, 200000);
  assert.equal(seen.passed.length, 0, 'another day begins anew');
});

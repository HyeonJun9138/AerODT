// One module for the vertiports of both pages (visualization/web/vertiport_world.js): what a name says, how much of a deck
// is drawn, what is cleared from under it, and that neither page keeps something of it to itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';

const repo = new URL('../../../', import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('/visualization/') ? new URL('visualization/web/' + specifier.slice(15), repo).href : specifier, context);
  },
});
const {LAMP_BEAT_MS, VertiportWorld, nearestDeck, paintNames, portsPending, vertiportRecords, routeNetwork, groundUnder} =
  await import(new URL('visualization/web/vertiport_world.js', repo).href);
const {VertiportLayer} = await import(new URL('visualization/web/vertiport_layer.js', repo).href);
const {carrierReach} = await import(new URL('visualization/web/skid_carrier.js', repo).href);
const {DETAIL, HAND_DETAIL} = await import(new URL('visualization/web/detail_grades.js', repo).href);
const read = path => readFileSync(new URL(path, repo), 'utf8');

class Point {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}
  static fromDegrees(lon, lat, h = 0, _ellipsoid, result = new Point()) {return Object.assign(result, {x: lon * 1000, y: lat * 1000, z: h});}
  static distance(a, b) {return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);}}
const C = {Cartesian3: Point};
const layout = (longitude, latitude) => ({frame: {longitude, latitude}, platform: {corners_m: [[-20, -20], [20, -20], [20, 20], [-20, 20]], outline_radius_m: 30}});
// A world whose layer is the real one's words over plain entities.
function world(records, options = {}) {
  const layer = Object.assign(Object.create(VertiportLayer.prototype), {C, records: new Map(records.map(record => [record.id, record])),
    owned: new Map(), annotations: new Map(), scopeMarkers: new Set(), selected: null, hovered: null, dimmed: new Set(), flightEndpoints: null,
    tops: new Map(), deckTop(id) {return this.tops.get(id) ?? null;}});
  for (const {id, name} of records) {
    const entities = ['name', 'marker'].map(part => ({id: `vertiport:${id}:${part}`, label: {text: name}}));
    layer.owned.set(id, entities); layer.annotations.set(id, entities); layer.tops.set(id, 0);
  }
  const made = Object.assign(Object.create(VertiportWorld.prototype), {C, scene: {}, viewer: {}, layer, routes: null, far: new Map(), marks: true, closed: false,
    display: {all: true, ports: true, routes: true, portLabels: true, routeLabels: true, lights: true}, ...options});
  layer.titleOf = (id, name, pair) => made.titled(id, name, pair);
  layer.noteOf = id => made.far.get(id) ?? '';
  made.said = id => layer.annotations.get(id).map(entity => entity.label.text);
  return made;
}

test('a name is written in the language of the page, with how far it is from the aircraft where there is one', () => {
  const ports = world([{id: 'a', name: '수서', layout: layout(0, 0)}, {id: 'b', name: '잠실', layout: layout(12, 0)}],
    {translate: name => ({'수서': 'Suseo', '잠실': 'Jamsil'})[name] ?? name});
  assert.equal(ports.setDistances(new Point(4230, 0, 0), 1000), true);
  assert.deepEqual(ports.said('a'), ['Suseo  4.2 km', 'Suseo  4.2 km']);
  assert.deepEqual(ports.said('b'), ['Jamsil  7.8 km', 'Jamsil  7.8 km']);
  // Lit up or rebuilt, it keeps what stands behind it; a name drawn as a picture of its own gets the two apart.
  const told = []; ports.layer.names = {say: (...words) => told.push(words)};
  ports.layer.retitle('a');
  delete ports.layer.names;
  assert.deepEqual(told, [['a', 'Suseo', '4.2 km']]);
  assert.equal(ports.layer.title('a', '수서', null), 'Suseo');
  ports.layer.color = () => null;
  ports.layer.applyHighlight('a');
  assert.deepEqual(ports.said('a'), ['Suseo  4.2 km', 'Suseo  4.2 km']);
  assert.match(read('visualization/web/vertiport_world.js'), /this\.layer\.noteOf = id => this\.far\.get\(id\)/);
  // About once a second, and only what reads differently.
  assert.equal(ports.setDistances(new Point(6000, 0, 0), 1500), false);
  assert.equal(ports.setDistances(new Point(4236, 0, 0), 2000), false, 'the words are the same');
  assert.equal(ports.setDistances(new Point(-11600, 0, 0), 3000), true);
  assert.deepEqual([ports.said('a')[0], ports.said('b')[0]], ['Suseo  12 km', 'Jamsil  24 km']);
  assert.equal(ports.setDistances(new Point(120, 0, 0), 4000), true);
  assert.equal(ports.said('a')[0], 'Suseo', 'on the deck itself nothing is said');
});

test('the names from afar that read the depth of the ground stay on the map: a flight room, which has none by then, keeps the layer\'s own', () => {
  // Drawn there, they stopped the whole picture (2026-12-30).
  assert.match(read('solutions/aam/flight_simulation/ui/site_vertiports.js'), /plates: false/);
  assert.match(read('visualization/web/vertiport_world.js'), /if \(!plates\) \{this\.layer\.names\?\.destroy\(\); this\.layer\.names = null;\}/);
  assert.doesNotMatch(read('visualization/web/globe.js'), /plates:/);
});

test('the ends of a flight carry their role before the name and the distance behind it', () => {
  const ports = world([{id: 'a', name: '수서', layout: layout(0, 0)}]);
  ports.layer.flightEndpoints = {to: 'a', arrival: '도착'};
  ports.setDistances(new Point(2000, 0, 0), 1000);
  assert.equal(ports.said('a')[0], '도착  수서  2.0 km');
});

test('the names follow the language of the page, one that is picked out with its mark', () => {
  const ports = world([{id: 'a', name: '수서', layout: layout(0, 0)}, {id: 'b', name: '잠실', layout: layout(1, 0)}]), lit = [];
  ports.layer.selected = 'b';
  ports.layer.applyHighlight = id => lit.push(id);
  ports.setTranslate(name => ({'잠실': 'Jamsil', '수서': 'Suseo'})[name] ?? name);
  assert.equal(ports.said('a')[0], 'Suseo');
  assert.deepEqual(lit, ['b']);
  ports.setTranslate(null);
  assert.equal(ports.said('a')[0], '수서');
});

// What the owner saw on 2026-12-30: 'the two are supposed to be linked'. Either page may add where its eye is and what it
// watches; whatever a vertiport is, on the ground, lit and named, comes from the one module.
test('neither page builds, lights, names or clears a vertiport of its own', () => {
  const read = path => readFileSync(new URL(path, repo), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const map = read('visualization/web/globe.js'), flight = read('solutions/aam/flight_simulation/ui/site_vertiports.js'),
    room = read('solutions/aam/flight_simulation/ui/drone_scene.js');
  for (const [name, page] of Object.entries({map, flight, room})) {
    for (const own of ['VertiportLayer', 'RouteLayer', 'HostBuildings', 'InfrastructureLabelFade', 'RouteGeometryFade', 'ClippingPolygonCollection'])
      assert.doesNotMatch(page, new RegExp('new (this\\.)?(C\\.)?' + own + '\\('), `${name}: ${own}`);
    assert.doesNotMatch(page, /footprintsOf\(|tickLights\(|tickFacilityDetail\(|setFlightEndpoints\((?!pair)|cutTileset\(/, name);
  }
  for (const page of [map, flight]) {
    assert.match(page, /new VertiportWorld\(/);
    for (const step of ['show', 'showRoutes', 'setDisplay', 'setLabelScale', 'setEnds', 'cover', 'frame', 'nearest', 'destroy'])
      assert.match(page, new RegExp(`\\.${step}\\(`), step);
  }
  // The kept models, the distances of the row of detail and the names' language reach both.
  assert.match(map, /this\.vertiports\?\.keepKinds\(\)/); assert.match(flight, /keepKinds\(\)/);
  assert.match(map, /setVertiportWords\(translate\) \{this\.vertiports\.setTranslate\(translate\);\}/); assert.match(flight, /translate: interiorText/);
  assert.match(read('platform/web/app.js'), /globe\.setVertiportWords\(interiorText\)/);
});

test('how much of a vertiport is drawn comes from the row of the table, its parked carriers too', () => {
  const given = [], scene = {}, ports = world([], {scene});
  ports.layer.setPerformanceOptions = options => given.push(options);
  ports.setDetail(DETAIL.auto.decks, DETAIL.auto.picture);
  assert.equal(ports.rate, DETAIL.auto.picture.marks);
  assert.deepEqual(given.at(-1), {detailDistance: 8000, lifeDistance: 3000, structureDistance: 12000});
  assert.equal(carrierReach(scene), 900);
  ports.setDetail(DETAIL.low.decks);
  assert.deepEqual(given.at(-1), {detailDistance: 3000, lifeDistance: 220, structureDistance: 6000});
  assert.equal(carrierReach(scene), 120);
  ports.setDetail(HAND_DETAIL.auto.decks);
  assert.deepEqual(given.at(-1), {detailDistance: 1500, lifeDistance: 120, structureDistance: 2500});
});

test('the ground is cleared once for a list, and anew when a deck comes, goes or is moved', () => {
  const cut = [], cleared = [], ports = world([], {C, rings: null, tilesets: () => [], onCut: rings => cut.push(rings), onCleared: rings => cleared.push(rings.length)});
  const one = [{layout: layout(127, 37.5)}], two = [...one, {layout: layout(127.1, 37.5)}];
  assert.equal(ports.clearGround(one), false, 'the first list moves nothing');
  assert.equal(cut.length, 1);
  assert.equal(ports.clearGround([{layout: layout(127, 37.5)}]), false);
  assert.equal(cut.length, 1, 'the same decks are cut once');
  assert.equal(ports.clearGround(two), true);
  assert.equal(ports.rings.length, 2);
  assert.deepEqual(cleared, [1, 1, 2], 'the extruded city hears every list');
});

test('the nearest deck is told with its distance, and one that stands nowhere is taken where it was designed', () => {
  const layer = {records: new Map([['a', {layout: {frame: {longitude: 1, latitude: 0, altitude_m: 30}}}], ['b', {layout: layout(3, 0)}], ['c', {layout: {}}]]),
    deckTop: id => id === 'b' ? 40 : null};
  assert.deepEqual(nearestDeck(C, layer, new Point(1000, 0, 130)), {id: 'a', distance: 100});
  assert.deepEqual(nearestDeck(C, layer, new Point(3000, 30, 80)), {id: 'b', distance: 50});
  assert.equal(nearestDeck(C, {records: new Map()}, new Point()), null);
  assert.equal(nearestDeck(C, layer, null), null);
});

test('what is still on its way counts: ground, walls and decks, furniture, the fine deck', () => {
  assert.equal(portsPending(null), false);
  assert.equal(portsPending({placements: new Map(), decksPending: 0}), false);
  for (const part of [{placements: new Map([['a', 1]])}, {decksPending: 1}, {facilityDetail: {pendingVisible: true}}, {pilotDetail: {pendingVisible: true}}])
    assert.equal(portsPending(part), true);
  assert.equal(portsPending({placements: new Map([['a', 1]])}, {wholeList: false}), false);
});

test('the lamps have one beat, the close-up deck is brought up to date in every picture', () => {
  const lamps = [], cover = [], contact = [], ports = world([], {lampsAt: -Infinity, frames: 0, scene: {aerodtAtmosphere: {active: true, parameters: 'light'}}});
  Object.assign(ports.layer, {tickLights: (seconds, light) => lamps.push([seconds, light]), tickFacilityDetail() {},
    pilotDetail: {ready: new Map([['a', 1]]), updateCoverage: () => cover.push(1), contact: (model, size) => contact.push([model, size])}});
  for (let now = 0; now < 330; now += 33) ports.frame(now);
  assert.equal(LAMP_BEAT_MS, 45);
  assert.equal(lamps.length, 5, 'every second picture at thirty a second');
  assert.deepEqual(lamps[1], [.066, 'light']);
  assert.equal(cover.length, 10);
  ports.frame(400, {aircraft: {model: 'm', size: 12}}); ports.frame(433, {aircraft: null});
  assert.deepEqual(contact, [['m', 12], [null, undefined]]);
});

test('one pass writes the names of either page, and a map that opens step by step has the marks before the names', () => {
  const said = [], fade = {started: 0, update: (entities, _viewer, now, shown) => said.push(...[...entities].map(entity => [now, entity.id, shown]))};
  const lines = {started: 0, ground: {read: () => 1}, update: (_route, _viewer, now, _ms, shown) => said.push([now, 'lines', shown])};
  const host = {infrastructureLabelFade: fade, routeGeometryFade: lines, annotationStamp: null, lastAnnotation: -Infinity};
  const viewer = {camera: {positionWC: {x: 1, y: 2, z: 3}, directionWC: {x: 1, y: 0, z: 0}}, canvas: {}, scene: {}};
  const ports = {visible: true, revision: 1, annotations: new Map([['a', [{id: 'vertiport:a:marker'}, {id: 'vertiport:a:name'}]]])};
  const route = {visible: true, revision: 1, owned: [{id: 'pad'}]};
  const paint = (now, up) => {said.length = 0; paintNames(host, now, {viewer, route, ports, ...(up ? {comes: part => up.includes(part)} : {})}); return Object.fromEntries(said.map(([, id, shown]) => [id, shown]));};
  assert.deepEqual(paint(0, []), {lines: false, pad: false, 'vertiport:a:marker': false, 'vertiport:a:name': false});
  assert.deepEqual(paint(100, ['routes', 'ports']), {lines: true, pad: false, 'vertiport:a:marker': true, 'vertiport:a:name': false});
  assert.deepEqual(paint(200, ['routes', 'ports', 'names']), {lines: true, pad: true, 'vertiport:a:marker': true, 'vertiport:a:name': true});
  assert.deepEqual(paint(300), {}, 'nothing moved: nothing is written again');
  viewer.camera.positionWC.x = 5;
  assert.equal(paint(400)['vertiport:a:name'], true);
  for (const page of ['visualization/web/globe.js', 'visualization/web/vertiport_world.js']) assert.match(read(page), /paintNames\(this, ?now, ?\{/, page);
});

test('the lists are asked for where the map asks, and a server that does not answer changes nothing', async () => {
  const asked = [], answer = body => ({ok: true, json: async () => body});
  const fetch = async path => {asked.push(path); return answer(path.endsWith('/vertiports') ? {vertiports: [{id: 'a', layout: layout(1, 2)}, {id: 'b'}]}
    : path.endsWith('/options') ? {segments: [{id: 'C', color: '#fff'}]} : {nodes: [], links: []});};
  assert.deepEqual((await vertiportRecords({fetch})).map(record => record.id), ['a']);
  assert.deepEqual(await routeNetwork({fetch}), {network: {nodes: [], links: []}, segments: [{id: 'C', color: '#fff'}]});
  assert.deepEqual(asked, ['/api/simulation/vertiports', '/api/simulation/routes', '/api/simulation/routes/options']);
  const down = async () => ({ok: false});
  assert.equal(await vertiportRecords({fetch: down}), null);
  assert.equal(await routeNetwork({fetch: down}), null);
});

test('a height is asked of the finest ground, and what cannot be measured is unknown, never sea level', async () => {
  const at = {Cartographic: {fromDegrees: (longitude, latitude) => ({longitude, latitude})},
    sampleTerrainMostDetailed: async (_provider, places) => places.map((place, index) => ({...place, height: index ? undefined : 31}))};
  const points = [{longitude: 1, latitude: 2}, {longitude: 3, latitude: 4}], scene = {terrainProvider: {availability: {}}, globe: {getHeight: () => 12}};
  assert.deepEqual(await groundUnder(at, scene, points), [31, null]);
  scene.terrainProvider.samplePointHeights = async places => places.map(place => ({...place, height: 7}));
  assert.deepEqual(await groundUnder(at, scene, points), [7, 7]);
  scene.terrainProvider.samplePointHeights = async () => {throw new Error('gone');};
  assert.deepEqual(await groundUnder(at, scene, points), [12, 12], 'the drawn ground answers');
});

test('the course of a test flight wears the colours of its stages, as a calculated flight does on the map', async () => {
  const {PATH_WIDTH, STAGE_COLORS, flightStages} = await import(new URL('visualization/web/flight_stages.js', repo).href);
  const layer = await import(new URL('visualization/web/flight_layer.js', repo).href), plan = await import(new URL('platform/web/flight_plan.js', repo).href);
  assert.equal(layer.STAGE_COLORS, STAGE_COLORS);
  assert.equal(layer.PATH_WIDTH, PATH_WIDTH);
  assert.deepEqual(plan.STAGE_COLORS, STAGE_COLORS, 'the bar under the map counts the same stages');
  const stages = track => flightStages(track).map(({stage, points}) => [stage, points.length]);
  assert.deepEqual(stages([[0, 0, .25], [0, 0, 100], [400, 0, 100], [900, 0, 300], [2000, 0, 300], [2600, 0, 301], [3400, 0, 100], [3800, 0, 100], [3800, 0, .2]]),
    [['takeoff', 2], ['climb', 3], ['cruise', 3], ['descent', 3], ['landing', 2]]);
  // Flown at the height it lifts to: nothing between the take-off and the cruise.
  assert.deepEqual(stages([[0, 0, 0], [0, 0, 60], [0, 900, 60], [0, 900, 0]]), [['takeoff', 2], ['cruise', 2], ['landing', 2]]);
  assert.deepEqual(flightStages([[0, 0, 0]]), []);
});

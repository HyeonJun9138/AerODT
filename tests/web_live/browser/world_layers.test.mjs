import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {ROLES, WorldLayers} from '../../../visualization/web/world_layers.js';
import {detailFor, settleGrade} from '../../../visualization/web/detail_grades.js';
import {sceneLook} from '../../../visualization/web/scene_look.js';
import {LiveGlobe, mapWorld} from '../../../visualization/web/globe.js';
import {DroneGround} from '../../../visualization/web/drone_sky.js';

// A flight room imports from the served /visualization/ folder; here it is that of the repository.
const repo = new URL('../../../', import.meta.url), read = path => readFileSync(new URL(path, repo), 'utf8');
registerHooks({resolve: (specifier, context, next) =>
  next(specifier.startsWith('/visualization/') ? new URL('visualization/web/' + specifier.slice(15), repo).href : specifier, context)});
const {DroneScene} = await import(new URL('solutions/aam/flight_simulation/ui/drone_scene.js', repo).href);

const GROUND = {metadata: {version: 'v', bounds: [0, 0, 1, 1]}};
// A layer that writes down what it is told. `made` lists the layers in the order they were built, `gone` those put away.
function parts(log = {made: [], gone: [], told: []}) {
  const make = (name, more = {}) => class {
    constructor(...given) {
      Object.assign(this, {name, options: given.at(-1)}, more);
      log.made.push(name);
      return new Proxy(this, {get: (at, key) => key in at || typeof key === 'symbol' || key === 'then' ? at[key] :
        (...values) => {log.told.push([name, key, ...values]); return undefined;}});
    }
    destroy() {log.gone.push(name);}
  };
  return {log, streets: make('streets', {realistic: true, level: 0, uniforms: {streetField: {z: 1}, streetEye: {z: 1}}}), traffic: make('traffic'), skyline: make('skyline', {districts: 'far', region: null}),
    infill: make('infill'), air: make('air', {active: true, shown: null, stage: {ready: true, enabled: true}, water: {reach: 500}, lowClouds: {told: [], follow(...at) {this.told.push(at);}},
      apply(look) {this.parameters = {look, tones: {daylight: 1}}; return this.parameters;}, fog: () => null}),
    steady: make('steady'), exposure: make('exposure'), survey: make('survey'), groves: make('groves', {serves: () => true}), places: make('places'),
    buses: make('buses', {cleared: rings => rings}), photos: make('photos', {source: 'vworld_satellite'}), water: make('water', {enabled: true, surface: {setWaterPass(...at) {this.last = at;}}}),
    names: make('names')};
}
function scene({ground = GROUND, height = 300} = {}) {
  const primitives = {held: [], add(part) {this.held.push(part); return part;}, remove(part) {this.held = this.held.filter(one => one !== part); part.destroy();}};
  return {scene: {terrainProvider: ground, primitives, fog: {}, globe: {}}, camera: {positionCartographic: {height}}, imageryLayers: {}};
}
const world = (options = {}, at = {}) => {
  const set = parts(), viewer = scene(at);
  return {world: new WorldLayers({}, viewer, {...options, parts: set}), viewer, ...set.log};
};
const HOLDS = ['traffic', 'skyline', 'infill', 'groves', 'places', 'buses'];

test('opening prepares tree and river draws without requesting desktop images on a small budget', () => {
  for(const handheld of [false,true])for(const preload of [false,true]){
    const logs=[], shade={};
    const world={handheld, groves:{prepareOverview(s){assert.equal(s,shade);logs.push('tree');}, preloadAtlas(){logs.push('atlas');}},
      buses:{prepareOverview(){logs.push('river');}}, water:{surface:{preloadGrain(){logs.push('grain');}}}};
    WorldLayers.prototype.prepareOverview.call(world,shade,preload);
    assert.deepEqual(logs,['tree','river',...(preload?['atlas']:[]),...(preload&&!handheld?['grain']:[])]);
  }
});

test('a scene has the layers of its role and names every one of them', () => {
  for (const [role, names] of Object.entries(ROLES)) {
    const {world: one, made} = world({role});
    assert.deepEqual([...made].sort(), [...names].sort(), role);
    assert.deepEqual(one.report().waiting, [], role);
    one.destroy();
  }
});

test('everything that was made is put away once', () => {
  for (const role of Object.keys(ROLES)) {
    const {world: one, made, gone, told} = world({role});
    one.destroy(); one.destroy(); one.update(1);
    // The water has no destroy of its own to call twice: switched off it lets go of all it holds.
    assert.deepEqual([...gone].sort(), made.filter(name => name !== 'water').sort(), role);
    assert.equal(told.some(([name, key, value]) => name === 'water' && key === 'setEnabled' && value === false), made.includes('water'));
  }
});

test('a scene without the packaged ground keeps the ground it has', () => {
  const {world: one, made} = world({lazy: true, handheld: true}, {ground: {}});
  one.setLook({style: 'realistic'});
  one.update(0, {shown: true});
  assert.ok(!one.started && !made.includes('groves'));
  assert.equal(one.serves(), false);
  assert.ok(one.wantsSurvey(true));
  one.destroy();
  one.update(1);
});

test('the woods and the houses stand on the bare ground they were made for, on no other of the same shape', () => {
  assert.deepEqual(world().world.ground, {source: 'bare_earth', version: 'v'});
  assert.equal(world({}, {ground: {...GROUND, source: 'high_resolution'}}).world.ground, null);
  assert.equal(world({}, {ground: null}).world.ground, null);
});

test('a camera nobody looks through loads nothing', () => {
  const {world: one, made} = world({lazy: true, handheld: true});
  one.update(0, {shown: false});
  one.update(9000, {shown: false});
  assert.ok(!one.started && !made.some(name => HOLDS.includes(name)));
});

test('a handheld gives up the world of a view it has left, a desktop keeps it, and both have it again', () => {
  for (const handheld of [true, false]) {
    const {world: one, gone, made} = world({lazy: true, handheld});
    one.update(0, {shown: true});
    assert.ok(one.started);
    one.update(1000, {shown: false});
    assert.deepEqual(gone, []);
    one.update(4000, {shown: false});
    assert.deepEqual([...gone].sort(), handheld ? [...HOLDS].sort() : []);
    made.length = 0;
    one.update(5000, {shown: true});
    assert.deepEqual([...made].sort(), handheld ? [...HOLDS].sort() : []);
    assert.deepEqual(one.report().waiting, []);
  }
});

test('the ground comes before what stands on it, and not for ever', () => {
  const {world: one} = world({lazy: true, handheld: true, beside: true});
  assert.ok(one.wantsSurvey(true));
  one.update(0, {laid: false});
  one.update(4000, {laid: false});
  assert.ok(!one.started);
  assert.equal(one.wantsSurvey(false), false, 'what this ground will have woods for is not planted twice');
  one.update(8100, {laid: false});
  assert.ok(one.started);
  one.release();
  one.update(9000, {shown: false});
  assert.ok(one.wantsSurvey(true) && !one.wantsSurvey(false), 'the small picture has the surveyed trees');
  one.update(9100, {laid: true});
  assert.ok(one.started);
});

test('one line tells the clouds about the aircraft that is followed from outside', () => {
  const {world: one} = world(), told = one.air.lowClouds.told, at = {x: 1};
  one.update(1, {centre: at});
  one.update(2, {flown: true});
  one.update(3, {});
  one.rest(4);
  assert.deepEqual(told, [[at, 1, true], [null, 2, true], [null, 3, false], [null, 4, false]]);
});

test('the actual deck and field clearings protect designed beds even after the photo cut expands', () => {
  const {world: one} = world();
  one.clearings = ['field'];
  const rings = ['stadium', 'old building'], deckFootprints = ['terminal'];
  one.setDecks({rings, deckFootprints});
  assert.deepEqual(one.groves.options.rings(), [...rings, 'field']);
  assert.deepEqual(one.groves.options.bedRings(), ['terminal', 'field']);
  one.setDecks({rings: ['another deck']});
  assert.deepEqual(one.groves.options.bedRings(), ['another deck', 'field']);
});

test('a picture is drawn with the numbers of the row it was given', () => {
  const {world: one, told} = world(), row = detailFor('low', null, {hand: false});
  one.setDetail(row);
  one.setLook({style: 'realistic'}, 'low');
  told.length = 0;
  one.setDecks({rings: ['deck']});
  one.update(10, {seconds: 7, flight: {centre: null}});
  const of = (name, key) => told.find(row => row[0] === name && row[1] === key);
  assert.equal(of('traffic', 'update')[6].efficient, row.lean);
  assert.equal(of('infill', 'sync')[4].size, row.city.infill);
  assert.equal(of('exposure', 'step')[3].lean, !row.trails);
  assert.equal(of('steady', 'step')[3].lean, !row.steady);
  assert.equal(one.report().numbers.trees, row.plants.trees);
  assert.equal(of('buses', 'update')[3], 7, 'the river runs on the clock of the flight');
  // What is followed is known by its size and its attitude when nothing flies as well: an airliner, a paused day, a film.
  told.length = 0;
  one.update(20, {centre: 'there', body: 'matrix', span: 60, others: add => add('other', 'place', 8, -1e3)});
  const {movers, ...asked} = of('steady', 'step')[3], named = [];
  assert.deepEqual([asked.centre, asked.body, asked.radius], ['there', 'matrix', 48]);
  const boat = {shown: true, position: 'river', sphere: {radius: 20}};
  one.traffic.shown = [{id: 'c', kind: 'bus', position: 'road'}, {id: 'x', kind: 'unknown', position: 'road'}];
  one.buses.ships = [{shown: false}, boat];
  movers((...what) => named.push(what));
  assert.deepEqual(named.map(([key, place]) => [key, place]), [['c', 'road'], [boat, 'river'], ['other', 'place']], 'the road, the river and the air');
});

test('the national photograph lies on the one of the whole earth, which says when it is not there', () => {
  const {world: one, told} = world(), dressed = [], layer = {};
  one.restoreImagery = at => dressed.push(at);
  one.air.styleLayer = at => dressed.push(at);
  one.open({base: layer, whole: false, photo: 'vworld_satellite', overview: true, home: 'here'});
  assert.deepEqual([layer.aerodtRole, layer.aerodtGlobalPhoto, one.home], ['world_imagery', false, 'here']);
  assert.deepEqual(dressed, [layer]);
  assert.deepEqual(told.filter(([name]) => name === 'photos').map(row => row.slice(1)),
    [['apply', 'vworld_satellite', {force: true}], ['apply', 'vworld_satellite', {overview: true}]]);
});

test('the haze decides what is worth loading and is never drawn twice', () => {
  const {world: one, viewer} = world();
  one.update(0, {haze: {range: 0, following: false}});
  const first = {...viewer.scene.fog};
  assert.ok(first.density > 0 && first.screenSpaceErrorFactor > 0);
  one.air.fog = () => ({density: .01, visualDensity: 0, fogError: 9});
  one.update(100, {haze: {range: 0, following: false}});
  assert.deepEqual(viewer.scene.fog, first, 'five times a second is enough');
  one.update(300, {haze: {range: 0, following: false}});
  assert.deepEqual({...viewer.scene.fog}, {density: .01, visualDensityScalar: 0, screenSpaceErrorFactor: 9});
});

test('water and streets follow the visible weather through a change and stop when it settles', () => {
  const {world: one, told} = world();
  const target = one.setLook({style: 'realistic'});
  const reflected = [];
  one.water.surface.setLight = p => reflected.push(p);
  const current = one.air.shown = {...target, tones: {daylight: .5}};
  one.update(0);
  one.air.shown = target;
  one.update(100);
  one.update(200);
  assert.deepEqual(reflected, [current, target]);
  assert.deepEqual(told.filter(([name, key]) => name === 'streets' && key === 'setLight').slice(-2).map(row => row[2]), reflected);
  one.destroy();
});

test('ground that has not come yet is ground by day, and dark by night and in the plain look', () => {
  const {world: one, viewer} = world();
  class Color {
    constructor(r = 0) {this.r = r;}
    static fromCssColorString(css) {return new Color(parseInt(css.slice(1, 3), 16));}
    static lerp(a, b, t, to) {to.r = a.r + (b.r - a.r) * t; return to;}
  }
  one.C.Color = Color;
  one.setLook({style: 'realistic'});
  const day = viewer.scene.globe.baseColor.r;
  one.air.apply = look => ({look, tones: {daylight: 0}});
  one.setLook({style: 'realistic', time: 'night'});
  const night = viewer.scene.globe.baseColor.r;
  one.air.active = false;
  one.air.apply = look => ({look, tones: {daylight: 1}});
  one.setLook({style: 'classic'});
  assert.ok(day > 90 && night < 20 && viewer.scene.globe.baseColor.r === night);
});

test('a small picture has the numbers of the lightest row, and one that is opened keeps its trees until the woods stand', () => {
  assert.equal(world({role: 'window'}).world.report().numbers.trees, detailFor('low').plants.trees);
  const {world: one} = world({role: 'lens', lazy: true, beside: true});
  one.update(0, {shown: false});
  assert.ok(one.wantsSurvey());
  one.update(100, {shown: true, laid: false});
  assert.ok(one.wantsSurvey(), 'opened to full size, the ground still on its way');
  one.update(200, {shown: true, laid: true});
  assert.ok(one.started && !one.wantsSurvey());
});

// The two pages, each with its own code, following one aircraft from the same eye. Only the layers are stand-ins.
const AIRCRAFT = {x: 0, y: 0, z: 0}, EYE = {x: 80, y: 0, z: 0}, RINGS = [[[127, 37.5]]], PORTS = {name: 'ports'};
const C = {Cartesian3: {distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)}};
const walls = () => ({name: 'walls', solid: true, surface: 'surface'});
const eye = () => Object.assign(scene(), {isDestroyed: () => false});
function onTheMap({look, display, hand, still}) {
  const set = parts(), viewer = eye();
  Object.assign(viewer.camera, {positionWC: EYE});
  viewer.scene.requestRender = () => {};
  const globe = Object.assign(Object.create(LiveGlobe.prototype), {C, viewer, handheld: hand, displayResolution: display, buildingsEnabled: true,
    buildingProvider: 'vworld_3d', vworld3d: {tileset: {show: true}}, vworld3dFocus: walls(), terrain: {ready: true}, vertiportLayer: PORTS, vertiports: {rings: RINGS},
    tracking: true, selected: 'one', items: new Map([['one', {position: AIRCRAFT, assetId: 'a', entity: {entity_id: 'one', kind: 'uam'}}]]),
    entityScene: {samples: {clockRate: 1, renderTime: () => 5, hasClockRate: true, clockTime: () => 5}, sizeOf: () => 15}, airflow: {present() {}, rest() {}},
    timing: {recentMs: 33}, holdLook() {}, is2D: () => false, viewHeight: () => 300, groundStands: () => true, range: () => 80});
  globe.world = new WorldLayers(C, viewer, {...mapWorld(globe, {still}), parts: set});
  globe.setSceneLook(look, settleGrade('auto', display));
  globe.setTerrainWater(true);
  const {told} = set.log;
  told.length = 0;
  globe.flightAir(5000, false);
  globe.world.update(5000, globe.worldView(5000, 5000, 1000 / 30));
  globe.world.photograph(5000, viewer.camera, true);
  return {world: globe.world, told};
}
function inTheRoom({look, display, hand, still}) {
  const set = parts(), viewers = [eye(), eye()];
  for (const viewer of viewers) viewer.camera.positionWC = EYE;
  const city = {enabled: true, shown: true, cityFocus: walls(), surface: 'surface', deckFootprints: RINGS};
  const room = Object.assign(Object.create(DroneScene.prototype), {C, map: viewers[0], feed: viewers[1], city: true, view: 'chase', pose: {time_s: 5},
    dronePosition: AIRCRAFT, model: {span_m: 15}, chaseOrbit: {}, buildings: [city, city], vertiports: {layers: [PORTS, PORTS]}});
  room.sky = new DroneGround(C, viewers, {city: true, still, handheld: hand, page: index => room.worldPage(index), parts: set});
  room.sky.elapsed = 5;
  const row = detailFor(look.quality, display, {hand, scenes: 2, turns: true}), [first] = room.sky.worlds;
  first.begin();
  room.sky.setDetail(row);
  room.sky.setLook(look, settleGrade('auto', display), {efficient: row.lean});
  const {told} = set.log;
  told.length = 0;
  first.update(5000, room.worldView(0));
  return {world: first, second: room.sky.worlds[1], told, room};
}
// What the clouds and the ground's own sheet of water were left with, which are not layers of their own.
const left = ({air, water}) => [air.lowClouds.told.at(-1), water.surface.last];
// What was said to a layer, in words that can be compared.
const plain = (value, deep = 0) => value === null || typeof value !== 'object' ? typeof value === 'function' ? 'function' : value :
  typeof value.name === 'string' ? value.name : Array.isArray(value) ? value.map(one => plain(one, deep + 1)) : deep > 2 ? 'more' :
    Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, plain(value[key], deep + 1)]));
const DISPLAYS = [{mode: 'auto', tier: 'balanced'}, {mode: 'auto', tier: 'constrained', lean: true}, {mode: 'sharp', tier: 'fast'}, {mode: 'efficient', tier: 'balanced', lean: true}];

test('the operations map and a flight room have the same world, in every quality, on a computer and on a phone', () => {
  for (const hand of [false, true]) for (const still of [false, true]) for (const quality of ['auto', 'high', 'medium', 'low']) for (const display of DISPLAYS)
    for (const at of [{time: 'noon', weather: 'fair'}, {time: 'night', weather: 'rain'}, {time: 'sunset', weather: 'snow', season: 'spring'}]) {
      const look = sceneLook({style: 'realistic', quality, ...at}), said = JSON.stringify({hand, still, quality, tier: display.tier, ...at});
      const map = onTheMap({look, display, hand, still}), room = inTheRoom({look, display, hand, still});
      // The same layers with the same numbers, all of them there.
      assert.deepEqual(room.world.report(), map.world.report(), said);
      assert.deepEqual(map.world.report().waiting, [], said);
      // And in one picture every layer is told the same, in the same order.
      assert.deepEqual(room.told.map(call => plain(call)), map.told.map(call => plain(call)), said);
      assert.ok(map.told.length >= 11, said);
      assert.deepEqual(plain(left(room.world)), plain(left(map.world)), said);
      assert.deepEqual(left(map.world)[0], [AIRCRAFT, 5000, true], 'no cloud in front of the aircraft that is followed');
    }
});

test('a flight room tells its world of the other pilots, each as far as its aircraft reaches', () => {
  const {room} = inTheRoom({look: sceneLook({style: 'realistic'}), display: DISPLAYS[0], hand: false, still: false}), named = [];
  const pilot = (name, grounded, show = true) => ({name, position: 'there', model: {span_m: 10}, pose: {grounded}, body_m: 1.5, entity: {show}});
  room.peers = {peers: new Map([pilot('up', false), pilot('down', true), pilot('gone', false, false)].map(one => [one.name, one]))};
  room.worldInput.others((one, ...rest) => named.push([one.name, ...rest]));
  assert.deepEqual(named, [['up', 'there', 8, -1e3], ['down', 'there', 8, -1.4]], 'one that stands begins above the deck');
  room.peers = null;
  room.worldInput.others(() => assert.fail('nobody else is here'));
});

test('the camera on the aircraft has the world of the map but for the lettering, with its raw edges, and nobody else makes a layer', () => {
  const {second} = inTheRoom({look: sceneLook({style: 'realistic'}), display: DISPLAYS[0], hand: false, still: false});
  second.begin();
  const {layers, numbers} = second.report(), map = onTheMap({look: sceneLook({style: 'realistic'}), display: DISPLAYS[0], hand: false, still: false}).world.report();
  assert.deepEqual(map.layers.filter(name => !layers.includes(name)), ['steady', 'names']);
  assert.deepEqual(numbers, map.numbers);
  const made = /new (NightRoads|StreetTraffic|CitySkyline|CityInfill|SceneAtmosphere|SteadyPicture|FlightExposure|GroundPlaces|Groves|Places|RiverBuses|VWorldImagery|TerrainWater|PlaceLabels)\(/;
  for (const file of ['visualization/web/globe.js', 'visualization/web/drone_sky.js', 'visualization/web/twinning_monitor_map.js',
    'solutions/aam/flight_simulation/ui/drone_scene.js', 'solutions/aam/flight_simulation/ui/drone_buildings.js']) assert.doesNotMatch(read(file), made, file);
  // Both pages take their numbers from the one table, by the same question.
  assert.match(read('visualization/web/globe.js'), /detailFor\(this\.quality,this\.displayResolution,\{hand:this\.handheld\}\)/);
  assert.match(read('solutions/aam/flight_simulation/ui/drone_scene.js'), /detailFor\(this\.quality, this\.displays\?\.\[0\], \{hand: HAND, scenes: 2, turns: true\}\)/);
});

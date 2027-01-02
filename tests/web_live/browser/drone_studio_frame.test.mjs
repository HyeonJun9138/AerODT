// DroneSim in the studio frame (DESIGN.md "바깥과 안", 2026-11-23): the flight fills the page, where it is and which
// view stand in the frame's one bar with the view's own tools at its end, the flight, the onboard camera and the
// naked-eye sight float as panels, and the credits leave the field for the frame's 출처.
import test from 'node:test';
import assert from 'node:assert/strict';
import {detailFor} from '../../../visualization/web/detail_grades.js';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {FakeElement} from './fake_dom.mjs';
import {PilotHead, SEAT} from '../../../visualization/web/cockpit_camera.js';
import {ChaseOrbit} from '../../../visualization/web/drone_view_angle.js';
import {uncoveredBelow} from '../../../visualization/web/chase_follow.js';
import {overHeight, overLimits} from '../../../visualization/web/watch_view.js';

// The studio imports the served /visualization/ mount; here it is the repository folder. Its 3D scene needs Cesium
// and a GPU, so it is a stand-in that records what the studio asks of it.
const repo = new URL('../../../', import.meta.url);
const scenes = [];
globalThis.__droneScenes = scenes;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('/visualization/')) return next(new URL('visualization/web/' + specifier.slice(15), repo).href, context);
    if (specifier === './drone_scene.js' && context.parentURL?.endsWith('/solutions/aam/flight_simulation/ui/drone_studio.js')) {
      return {url: 'data:text/javascript,' + encodeURIComponent(`export class DroneScene {
        constructor(C, options) {this.options = options; this.map = {canvas:new EventTarget()}; this.feed = {canvas:new EventTarget()}; this.views = []; this.reducedMotion = true; this.sight = null; this.destroyed = 0; globalThis.__droneScenes.push(this);}
        selectModel() {} setScenario() {} setWaypoint() {} setLook() {} setWind() {} setGroundFov() {} setBuildings(city) {this.city = city;} setMarks(marks, scale) {this.marks = marks; this.nameScale = scale;} clearFlight() {}
        setView(view) {this.views.push(view);} render() {} destroy() {this.destroyed++;}
      }`), shortCircuit: true};
    }
    return next(specifier, context);
  },
});
const {DroneStudio} = await import(new URL('solutions/aam/flight_simulation/ui/drone_studio.js', repo).href);
const {DroneScene,readyForPad,fieldProgress} = await import(new URL('solutions/aam/flight_simulation/ui/drone_scene.js', repo).href);
const {DroneBuildings} = await import(new URL('solutions/aam/flight_simulation/ui/drone_buildings.js', repo).href);
const {SiteVertiports} = await import(new URL('solutions/aam/flight_simulation/ui/site_vertiports.js', repo).href);
const {VertiportWorld} = await import(new URL('visualization/web/vertiport_world.js', repo).href);
const {insideFootprint} = await import(new URL('visualization/web/vertiport_layer.js', repo).href);
const {InfrastructureLabelFade} = await import(new URL('visualization/web/infrastructure_label_fade.js', repo).href);
const {HOST_RETRY_MS} = await import(new URL('visualization/web/deck_host_buildings.js', repo).href);
const {choiceWord} = await import(new URL('platform/web/scene_look_settings.js', repo).href);
const {SCENE_WEATHER} = await import(new URL('visualization/web/scene_look.js', repo).href);
const {viewSettingsOf} = await import(new URL('platform/web/view_settings.js', repo).href);

test('the city renders with scene AA, preserving onboard capture and ground sight depth independently', () => {
  const C = {
    Color: {fromCssColorString: x => x}, JulianDate: {fromIso8601: x => x},
    Viewer: class {
      constructor(host, options) {
        this.settings = options.contextOptions.webgl;
        this.scene = {globe: {tileLoadProgressEvent: {addEventListener() {}}}, preUpdate: {addEventListener() {}},
          fog: {}, frameState: {}, postProcessStages: {fxaa: {}}, screenSpaceCameraController: {},
          useDepthPicking: true, msaaSamples: 4};
        this.camera = {frustum: {}};
        this.clock = {};
      }
    },
  };
  const scene = Object.assign(Object.create(DroneScene.prototype), {C, city: true, groundDetails: []});
  for (const view of ['chase', 'ground', 'pilot', 'fpv']) {
    scene.view = view;
    for (const capture of [false, true]) {
      const viewer = scene.createViewer({}, {}, capture);
      assert.equal(viewer.settings.antialias, false);
      assert.equal(viewer.settings.preserveDrawingBuffer, capture);
      assert.equal(viewer.scene.msaaSamples, 4);
      assert.equal(viewer.scene.postProcessStages.fxaa.enabled, true);
      assert.equal(viewer.scene.useDepthPicking, view === 'ground' && !capture);
    }
  }
  scene.city = false;
  scene.fullResolutionFeed = true;
  const feed = scene.createViewer({}, {}, true);
  assert.equal(feed.settings.antialias, true);
  assert.equal(feed.scene.useDepthPicking, true);
  assert.equal(feed.resolutionScale, 1.5);
});

test('a flight advances the vertiports only for the views that are drawn and waits for what is in sight of them', () => {
  const calls = [], port = index => ({tickLights() {}, tickFacilityDetail: (now, frame) => calls.push([index, now, frame]),
    placements: new Map(), decksPending: 0, facilityDetail: {pendingVisible: 1}});
  const worlds = [0, 1].map(index => Object.assign(Object.create(VertiportWorld.prototype), {layer: port(index), scene: {}, lampsAt: 0, frames: 0}));
  const ports = Object.assign(Object.create(SiteVertiports.prototype), {worlds, layers: worlds.map(world => world.layer), listedAt: -Infinity});
  ports.drawFacilities(0, 45);
  assert.deepEqual(calls, [[0, 45, 1]]);
  assert.equal(ports.facilitiesReady(false), false);
  ports.layers[0].facilityDetail.pendingVisible = 0;
  assert.equal(ports.facilitiesReady(false), true);
  assert.equal(ports.facilitiesReady(true), false);
  ports.drawFacilities(1, 60);
  ports.layers[1].facilityDetail.pendingVisible = 0;
  assert.equal(ports.facilitiesReady(true), true);
  assert.deepEqual(calls.at(-1), [1, 60, 1]);
  // A deck in reach that has not come up yet, one whose ground is being measured, and the list itself are waited for too.
  ports.layers[0].decksPending = 2;
  assert.equal(ports.facilitiesReady(false), false);
  ports.layers[0].decksPending = 0; ports.layers[0].placements.set('VP017', {});
  assert.equal(ports.facilitiesReady(false), false);
  ports.layers[0].placements.clear(); ports.listedAt = performance.now();
  assert.equal(ports.facilitiesReady(false), false);
  ports.listedAt = performance.now() - 7000;
  assert.equal(ports.facilitiesReady(false), true, 'a list that does not come holds nobody up');
});

test('the scene of the onboard camera is drawn unseen until all of it is in, then now and then', () => {
  const drawn = [], ground = {tilesLoaded: true, _surface: {_tileLoadQueueHigh: [], _tileLoadQueueMedium: [], _tileLoadQueueLow: []}};
  const city = {settled: false, ready: false, enabled: true}, feed = {canvas: {clientWidth: 800}, scene: {globe: ground}, resize() {}, render: () => drawn.push(now)};
  let now = 0;
  const scene = Object.assign(Object.create(DroneScene.prototype), {city: true, buildings: [{settled: true}, city], map: {scene: {globe: ground}}, feed,
    detail: [null, {update() {}}], wind: null, feedCamera() {}, showShadow() {}});
  const look = seconds => {const before = drawn.length; for (const end = now + seconds * 1000; now < end; now += 33) scene.readyFeed({}, now); return drawn.length - before;};
  assert.ok(look(2) > 12, 'looked at often while its buildings are on the way');
  Object.assign(city, {settled: true, ready: true});
  look(2);
  const later = look(10);
  assert.ok(later >= 4 && later <= 6, `every two seconds once all is in: ${later}`);
  for (const rest of [{preparing: true}, {transition: {}}, {terrainPressure: true}]) {
    const busy = Object.assign(Object.create(scene), rest);
    now += 5000; busy.readyFeed({}, now);
  }
  scene.readyFeed({paused: true}, now += 5000);
  feed.canvas.clientWidth = 0;
  scene.readyFeed({}, now += 5000);
  assert.equal(drawn.at(-1) < now - 15000, true, 'not while the room is prepared, short of time or paused, nor without a place on the page');
});

test('the vertiports of a room are really made, with what this browser last chose to see', async () => {
  // A name its constructor did not know kept the room shut while every other test passed (2026-12-30).
  const asked = [], refused = async address => {asked.push(String(address)); throw new Error('no server here');};
  const ports = new SiteVertiports({}, [], {vertiports: []}, {fetch: refused, storage: {getItem: () => null, setItem() {}}});
  await ports.listed;
  assert.deepEqual([ports.worlds, ports.layers, ports.records], [[], [], []]);
  assert.ok(asked.length, 'the list of the vertiports was asked for');
});

test('what is switched off on the map is off round a flight too, but for the decks: it stands on one of them', () => {
  const told = [], world = {setDisplay: shown => told.push(shown), setLabelScale: scale => told.push(scale)};
  const ports = Object.assign(Object.create(SiteVertiports.prototype), {worlds: [world]});
  ports.setMarks({all: true, ports: false, portLabels: false, routes: true, lights: true}, 1.2);
  assert.deepEqual(told.splice(0), [{all: true, ports: true, routes: true, portLabels: false, routeLabels: true, lights: true}, 1.2]);
  ports.setMarks({all: false, portLabels: true, routes: true});
  assert.deepEqual(told, [{all: true, ports: true, routes: false, portLabels: false, routeLabels: false, lights: false}, 1]);
});

test('round a drone\'s place the vertiports of the city stand beyond the ground it flies over, in a flight from a deck all of them', () => {
  class Point {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}
    static fromDegrees(lon, lat, h = 0) {return new Point(lon * 1000, lat * 1000, h);}
    static distance(a, b) {return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);}}
  const port = (id, longitude) => ({id, layout: {frame: {longitude, latitude: 0}, platform: {outline_radius_m: 60}}});
  const near = port('near', .85), next = port('next', .87), far = port('far', 90), other = port('other region', 300);
  const round = (site, own, scenery) => Object.assign(Object.create(SiteVertiports.prototype), {C: {Cartesian3: Point}, own, scenery,
    site: {origin: {longitude: 0, latitude: 0}, ...site}}).inRegion([near, next, far, other]).map(record => record.id);
  assert.deepEqual(round({range_m: 800}, [], true), ['next', 'far'], 'none whose edge the drone reaches');
  assert.deepEqual(round({range_m: 800}, [near], false), ['near', 'next', 'far'], 'the flight\'s own first');
  const sceneSource = readFileSync(new URL('solutions/aam/flight_simulation/ui/drone_scene.js', repo), 'utf8');
  // They are a part of the city there: `decks` stays what the flight is flown on.
  assert.match(sceneSource, /const scenery = !site\.vertiports\?\.length && this\.flyingField;/);
  assert.match(sceneSource, /this\.decks = site\.deck \?/);
});

test('a failed building cell is retried and leaving the flight cancels the outstanding lookup', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const signals = [], late = Promise.withResolvers(), applied = [];
  t.mock.method(globalThis, 'fetch', async (_url, {signal}) => {
    signals.push(signal);
    if (signals.length === 1) throw new Error('cell unavailable');
    await late.promise;
    const outer = [[127.074,37.514],[127.076,37.514],[127.076,37.516],[127.074,37.516],[127.074,37.514]];
    return {ok: true, json: async () => ({buildings: [{id:'arena', rings:[{outer}]}]})};
  });
  const world = Object.assign(Object.create(VertiportWorld.prototype), {
    C: {ClippingPolygon: class {}, ClippingPolygonCollection: {isSupported: () => true}},
    scene: {}, viewer: {}, tilesets: () => [], onCleared() {}, onCut: rings => applied.push(rings.length), rings: null, layer: {destroy() {}}, followers: [], closed: false,
  });
  const ports = Object.assign(Object.create(SiteVertiports.prototype), {worlds: [world], layers: [world.layer], buildings: [], asking: new AbortController()});
  world.clearGround([{layout: {frame: {longitude:127.075, latitude:37.515}, platform: {corners_m:[[-20,-20],[20,-20],[20,20],[-20,20]]}}}]);
  await new Promise(setImmediate);
  assert.deepEqual(applied, [1], 'the deck is clear during the outage');
  t.mock.timers.tick(HOST_RETRY_MS);
  assert.equal(signals.length, 2);
  ports.destroy();
  assert(signals[1].aborted);
  late.resolve();
  await new Promise(setImmediate);
  t.mock.timers.tick(HOST_RETRY_MS);
  assert.equal(signals.length, 2);
  assert.deepEqual(applied, [1], 'the late answer cannot touch a closed viewer');
});

test('ground zoom preloads the closest field angle first and skips a new 360° sweep past the field limits', () => {
  const rounds = [], scene = Object.assign(Object.create(DroneScene.prototype), {
    vdt: true, surround: {restart: (first, others) => rounds.push([first, others])},
  });
  for (const angle of [90,75,60,40,20,130,150,145]) scene.setGroundFov(angle);
  assert.equal(scene.groundFov,145);
  assert.deepEqual(rounds.map(([first])=>first),[90,75,60,130,140]);
  for (const [first,others] of rounds) {
    const gaps = others.map(angle=>Math.abs(angle-first));
    assert.deepEqual(gaps, [...gaps].sort((a,b)=>a-b));
    assert.ok(others.every(angle=>angle>=60 && angle<=140));
  }
});

test('a phone keeps far less of the ground and the city for its two views than a computer, whatever is chosen', () => {
  for(const quality of ['auto','high','medium','low']){
    const at=hand=>detailFor(quality,null,{hand,scenes:2,turns:true}),phone=at(true),computer=at(false);
    assert.ok(phone.ground.tiles+phone.ground.tilesBeside<=320 && phone.city.memoryMB+phone.city.memoryBesideMB<=136,quality);
    assert.ok(computer.ground.tiles>=1200 && computer.ground.tilesBeside>=800 && computer.ground.tiles>computer.ground.tilesBeside,quality);
    assert.ok(computer.city.memoryMB>=900 && computer.city.memoryMB<=1280 && computer.city.memoryBesideMB>=512,quality);
  }
});

test('the separate onboard viewer preserves a parked pilot sweep and a travelling map starts a new one', () => {
  const calls = [];
  const scene = Object.assign(Object.create(DroneScene.prototype), {
    view: 'ground', renderedAt: null, lookRound: () => calls.push('restart'),
    map:{scene:{screenSpaceCameraController:{enableCollisionDetection:true}}},
    surround: {suspend: () => calls.push('suspend'), stop: () => calls.push('stop')},
  });
  scene.setView('fpv', 10);
  scene.setView('ground', 20);
  assert.deepEqual(calls, ['suspend']);
  scene.setView('chase', 30);
  assert.equal(scene.map.scene.screenSpaceCameraController.enableCollisionDetection, false);
  scene.setView('fpv', 40);
  assert.equal(scene.map.scene.screenSpaceCameraController.enableCollisionDetection, true);
  scene.setView('ground', 50);
  assert.deepEqual(calls, ['suspend', 'stop', 'stop', 'restart']);
});

test('the minimap reuses its background until its scale, field, departure path or theme changes', () => {
  let backgrounds = 0, rings = 0, pictures = 0;
  const context = functions => new Proxy(functions, {get: (obj, name) => obj[name] ?? (() => {})});
  const foreground = context({drawImage() {pictures++;}});
  const strokes = [];
  const background = context({arc() {rings++;}, stroke() {strokes.push(this.strokeStyle);}});
  const studio = Object.assign(Object.create(DroneStudio.prototype), {
    modelId: 'test', scenarioId: 'route', config: {site: {}, scenarios: [{id: 'route', waypoints: [], departure_paths: {}}]},
    panel: {minimap: {width: 172, getContext: () => foreground}},
    document: {documentElement: {dataset: {theme: 'dark'}}, createElement() {backgrounds++; return {getContext: () => background};}},
  });
  const draw = distance => studio.paintMinimap({distance_m: distance, north_m: distance, east_m: 0, heading_deg: 90});
  draw(0); draw(1);
  assert.deepEqual([backgrounds, rings, pictures], [1, 2, 2]);
  draw(160);
  studio.scenario.departure_paths.test = [[0, 0], [12, 20]];
  draw(160);
  studio.config.site = {};
  draw(160);
  assert.deepEqual([backgrounds, rings, pictures], [1, 8, 5]);
  // Its glass follows the theme, so its lines do too: dark lines on the light glass.
  const darkRing = strokes.at(-1);
  studio.document.documentElement.dataset.theme = 'light';
  draw(160); draw(160);
  assert.deepEqual([backgrounds, rings, pictures], [1, 10, 7]);
  assert.notEqual(strokes.at(-1), darkRing);
});

test('passing a waypoint reuses the flight path, labels and vertical guides', () => {
  const color = {withAlpha: alpha => alpha};
  const C = {Color:{fromCssColorString:()=>color, BLACK:color, WHITE:color}, ArcType:{NONE:0},
    LabelStyle:{FILL_AND_OUTLINE:1}, Cartesian2:class {}, DistanceDisplayCondition:class {},
    PolylineDashMaterialProperty:class {}};
  const entities = new Set();
  const scene = Object.assign(Object.create(DroneScene.prototype), {C, site:{runway:true}, markers:[],
    toWorld:(...position)=>position, map:{entities:{add:entity=>{entities.add(entity);return entity;}, remove:entity=>entities.delete(entity)}}});
  const waypoints = [1, 2].map(i=>({north_m:100*i, east_m:20*i, altitude_m:60}));
  scene.setScenario({id:'route', waypoints});
  const objects = [...entities];
  const [first, second] = scene.waypoints;
  assert.deepEqual([first.polyline.show, second.polyline.show], [true, false]);
  scene.setWaypoint(1);
  assert.deepEqual([first.polyline.show, first.point.pixelSize, second.polyline.show, second.point.pixelSize], [false,7,true,12]);
  scene.setWaypoint(2);
  assert.equal(second.polyline.show, false, 'the last guide clears at the end of the route');
  assert.ok(objects.every(entity=>entities.has(entity)) && entities.size === objects.length);
  scene.setScenario({id:'free', waypoints:[]});
  assert.equal(entities.size, 0, 'a new course removes its predecessor');
});

// A deck site (VehicleTwin) draws every height above the surface under it. The frame here is flat (east, north, up)
// with its plane 100 m up; the map's ground climbs a whole metre every 3 m northward.
const surfaceScene = getHeight => {
  const C = {
    Cartesian3: class {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}},
    Matrix4: {multiplyByPoint: (frame, point, out) => Object.assign(out, {x: point.x, y: point.y, z: point.z})},
    Cartographic: {fromCartesian: point => ({east: point.x, north: point.y, height: 100 + point.z})},
  };
  return Object.assign(Object.create(DroneScene.prototype), {C, frame: {}, frameHeight: 100, groundHeight: 90,
    decks: [], surfaceCache: new Map(), map: {scene: {globe: {getHeight}}}});
};

test('a deck site\'s ground is taken between the corners it is read at: an aircraft flown over it has no steps', t => {
  let clock = 0, finer = 0;
  t.mock.method(performance, 'now', () => clock);
  const scene = surfaceScene(where => 90 + Math.floor(where.north / 3) + finer);
  // At the corners, the ground the map draws there; between them, in proportion (it was one height a whole 6 m
  // square, so at 59 m/s the aircraft jumped about ten times a second and its trail drew stairs: 2026-12-03).
  for (const north of [0, 6, 12, 54]) assert.equal(scene.surfaceOffset(north, 0), 90 + north / 3 - 100);
  let before = scene.surfaceOffset(0, 0), most = 0;
  for (let north = .05; north <= 60; north += .05) {
    const now = scene.surfaceOffset(north, 1.7);
    most = Math.max(most, Math.abs(now - before));
    before = now;
  }
  assert.ok(most < .02, `${most} m in 5 cm of flight`);
  // Finer ground arrives (the map now draws it 3 m higher): read again, it is gone over to, not jumped to.
  const at = scene.surfaceOffset(12, 0);
  finer = 3;
  clock = 1501;
  assert.equal(scene.surfaceOffset(12, 0), at);
  clock = 1801; assert.ok(Math.abs(scene.surfaceOffset(12, 0) - (at + 1.5)) < 1e-9);
  clock = 2101; assert.equal(scene.surfaceOffset(12, 0), at + 3);
  // Only the longest unread corners make way when many are kept, not all of them at once.
  for (let k = 0; k < 4100; k++) scene.surfaceOffset(6 * k, 600);
  assert.ok(scene.surfaceCache.size < 4000 && scene.surfaceCache.size > 3000);
});

test('the first chase view discards terrain sampled before both pad views resolve, then keeps normal smoothing', async t => {
  let time=0,height=36,feedHeight=36,render;
  t.mock.method(performance,'now',()=>time);
  const scene=surfaceScene(()=>height);
  Object.assign(scene,{terrain:true,groundHeight:100,site:{terrain:true},view:'chase',feedAt:0,
    aircraftReady:()=>true,buildings:[{settled:true},{settled:true}],campuses:[{ready:true},{ready:true}],
    feed:{scene:{globe:{getHeight:()=>feedHeight,tilesLoaded:true}}},chaseOrbit:{groundHeight:70}});
  Object.assign(scene.map.scene,{requestRender(){},postRender:{addEventListener(fn){render=fn;return ()=>{};}},
    renderError:{addEventListener(){return ()=>{};}}});
  scene.map.scene.globe.tilesLoaded=true;
  const state=Object.freeze({north_m:0,east_m:0,altitude_m:0});
  const ready=scene.prepare({feed:true});
  await Promise.resolve();
  const coarse=scene.shownOn(state).altitude_m;
  height=100;
  render();
  const waiting=scene.warmingField;
  feedHeight=100;
  render();
  const first=scene.shownOn(state).altitude_m;
  const floor=scene.chaseOrbit.groundHeight;
  for(time=50;time<=200;time+=50)render();
  await ready;
  assert.equal(coarse,-64);
  assert.equal(waiting,true);
  assert.equal(first,0);
  assert.equal(floor,0);
  height=101;
  assert.equal(scene.shownOn(state),state);
  time=1800;
  assert.equal(scene.shownOn(state),state);
  time+=300;
  assert.equal(scene.shownOn(state).altitude_m,.5);
});

test('a covered desktop starts with more terrain time, dual viewers keep their flight budget on entry',async()=>{
  for(const [touch,field,feed,expected,deck=false] of [[false,true,false,3],[false,false,false,1],[false,true,true,1],
    [false,false,false,3,true],[false,false,true,1,true],[true,false,false,1,true]]){
    const scene=surfaceScene(()=>100),controller=new AbortController();
    Object.assign(scene,{terrain:true,city:true,site:{deck},flyingField:field,displays:[{profile:{touch}}],campuses:[]});
    scene.C.VERSION='1.143.0';
    const surface=scene.map.scene.globe._surface={_loadQueueTimeSlice:1};
    const event={addEventListener(){return ()=>{};}};
    Object.assign(scene.map.scene,{requestRender(){},postRender:event,renderError:event});
    const pending=scene.prepare({feed,signal:controller.signal});
    await Promise.resolve();
    const slice=surface._loadQueueTimeSlice;
    controller.abort();
    await assert.rejects(pending,/취소/);
    assert.equal(slice,expected);
    assert.equal(surface._loadQueueTimeSlice,1);
  }
});

test('only repeated slow field frames raise the terrain allowance where it is not raised from the start, with cleanup on cancellation',async t=>{
  let now=0,render,finished=0;
  globalThis.aerodtSoftware=true;t.after(()=>{delete globalThis.aerodtSoftware;});
  const slow=[];
  t.mock.method(performance,'now',()=>now);
  const scene=surfaceScene(()=>100),controller=new AbortController();
  Object.assign(scene,{terrain:true,groundHeight:100,flyingField:true,view:'chase',displays:[{profile:{}}],
    campuses:[{ready:true}],buildings:[{settled:false}],aircraftReady:()=>true,sky:{finishOpening(){finished++;}}});
  scene.C.VERSION='1.143.0';
  const surface=scene.map.scene.globe._surface={_loadQueueTimeSlice:1};
  Object.assign(scene.map.scene,{requestRender(){},postRender:{addEventListener(fn){render=fn;return ()=>{};}},
    renderError:{addEventListener(){return ()=>{};}}});
  const pending=scene.prepare({feed:false,signal:controller.signal,onProgress:(_,state)=>{
    if(state.slowFrames)slow.push(now);
  }});
  await Promise.resolve();
  const draw=gap=>{now+=gap;render();return surface._loadQueueTimeSlice;};
  const history=[33,500,33,500,500,5000,500,500,500].map(draw);
  controller.abort();
  await assert.rejects(pending,/취소/);
  assert.deepEqual(history,[1,1,1,1,1,1,1,1,6]);
  assert.deepEqual(slow,[now],'the cover learns of a stall even at unchanged loading progress');
  assert.equal(surface._loadQueueTimeSlice,1);
  assert.equal(finished,1);
});

test('the chase eye and its centre ride on the aircraft\'s own lift; the ground under the eye only keeps it above', () => {
  const looks = [];
  const state = {north_m: 20, east_m: 0, altitude_m: 50, heading_deg: 0};
  const scene = Object.assign(Object.create(DroneScene.prototype), {view: 'chase', site: {}, map: {camera: {}}, C: {},
    model: {span_m: 2}, fitAngle() {}, groundDrop: () => 0, chaseOrbit: new ChaseOrbit({span_m: 2, clearance_m: .35}),
    aircraftLift: 7, liftAt: north => north < 18 ? 2 : 7,     // the eye, behind, is over ground 5 m lower
    flatWorld: (north, east, up) => [north, east, up], lookAt: (camera, eye, target) => looks.push([eye, target])});
  scene.monitorCamera(state, 0);
  const [[eye, target]] = looks, own = scene.chaseOrbit.eye(state);
  assert.deepEqual(target, [20, 0, 50 + .35 + 7]);
  assert.deepEqual(eye, [own.north_m, own.east_m, own.up_m + 7], 'on the aircraft\'s lift, not its own ground\'s');
  assert.equal(scene.chaseOrbit.groundHeight, 2 - 7);
  scene.chaseOrbit.movePivot(0, .2); scene.chaseOrbit.advance(0, true);
  scene.monitorCamera(state, 1);
  assert.ok(Math.abs(looks[1][1][2] - target[2] - .2 * scene.chaseOrbit.range) < 1e-9, 'the raised centre is looked at');
});

// A deck site's frame stands on the origin deck's top, 100 m up, with the ground at 64 m all round. The earth falls
// away below the flat frame by d²/2R. The destination deck is 10 km off, 6 m high.
const EARTH_M = 6371000;
const deckScene = () => {
  const C = {
    Cartesian3: class {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}},
    Matrix4: {multiplyByPoint: (frame, point, out) => Object.assign(out, {x: point.x, y: point.y, z: point.z})},
    Cartographic: {fromCartesian: p => ({height: 100 + p.z + (p.x ** 2 + p.y ** 2) / (2 * EARTH_M)})},
  };
  const scene = Object.assign(Object.create(DroneScene.prototype), {C, frame: {}, frameHeight: 100, groundHeight: 64, terrain: true,
    site: {deck: {vertiport: 'A', destination: 'B', destination_height_m: 6}}, surfaceCache: new Map(),
    decks: [{id: 'A', north: 0, east: 0, radius: 20, top: null}, {id: 'B', north: 8000, east: 6000, radius: 20, top: null}],
    map: {scene: {globe: {getHeight: () => 64}}}});
  // As the constructor makes them for a deck site.
  scene.flatWorld = (north, east, up) => C.Matrix4.multiplyByPoint(scene.frame, new C.Cartesian3(east, north, up), new C.Cartesian3());
  scene.liftAt = (north, east) => scene.deckDatum(north, east);
  scene.toWorld = (north, east, up) => scene.flatWorld(north, east, up + scene.liftAt(north, east));
  return scene;
};

test('a deck site flies above the level of the deck it left: no sinking off its edge, eased onto the destination deck', t => {
  t.mock.method(performance, 'now', () => 0);
  const scene = deckScene(), drawn = (north, east, up) => scene.C.Cartographic.fromCartesian(scene.toWorld(north, east, up)).height;
  // Level flight at 25 m: drawn at 125 m on the deck and 150 m off it (it sank to 89 m above the ground there before).
  assert.equal(drawn(0, 0, 25), 125);
  assert.ok(Math.abs(drawn(150 * .6, 150 * .8, 25) - 125) < .02, String(drawn(90, 120, 25)));
  // On the destination deck a height of zero is its top: the ground there and the deck's height until it is drawn,
  // then where it was drawn. Along the way the level goes over to it a few millimetres a metre at most.
  assert.ok(Math.abs(drawn(8000, 6000, 0) - 70) < 1e-6);
  let most = 0, before = drawn(0, 0, 25);
  for (let s = 1; s <= 10000; s++) {
    const now = drawn(s * .8, s * .6, 25);
    most = Math.max(most, Math.abs(now - before));
    before = now;
  }
  assert.ok(most < .005, `${most} m in a metre`);
  scene.decks[1].top = 71.5;
  assert.ok(Math.abs(drawn(8000, 6000, 0) - 71.5) < 1e-6);
  // Off the deck the ground lies its height below the flight's level (the chase camera keeps above it).
  assert.ok(Math.abs(scene.groundDrop(scene.map, 120, 90) - 36) < .02);
  assert.ok(Math.abs(scene.groundDrop(scene.map, 0, 0)) < 1e-9, 'on the deck, none');
});

test('near its own ground away from the deck the aircraft comes down onto the surface under it, not into the air beside the deck', t => {
  t.mock.method(performance, 'now', () => 0);
  const scene = deckScene(), at = (north, east, altitude_m) => {
    const lift = scene.aircraftLiftAt({north_m: north, east_m: east, altitude_m});
    return scene.C.Cartographic.fromCartesian(scene.flatWorld(north, east, altitude_m + lift)).height;
  };
  // On the deck: its top at every height.
  assert.equal(at(0, 0, 0), 100); assert.ok(Math.abs(at(5, 5, 25) - 125) < 1e-3);
  // 150 m off, 36 m above the ground the flight's own ground is: level flight above the 18 m band, on the ground at 0.
  assert.ok(Math.abs(at(120, 90, 25) - 125) < .05);
  assert.ok(Math.abs(at(120, 90, 18) - 118) < .05);
  assert.ok(Math.abs(at(120, 90, 0) - 64) < 1e-6);
  assert.ok(Math.abs(at(120, 90, 9) - (109 - 18)) < .05, 'half way down the band, half way over');
  // No step on the way down: every 5 cm of the flight's descent is a little of the drawn one.
  let most = 0, before = at(120, 90, 25);
  for (let h = 24.95; h >= 0; h -= .05) {const now = at(120, 90, h); most = Math.max(most, before - now); before = now;}
  assert.ok(most < .2, `${most} m for 5 cm`);
  // Past the deck's edge (20 m) the ground is reached within 12 m.
  assert.ok(Math.abs(at(0, 20 + 12, 0) - 64) < 1e-3, String(at(0, 32, 0)));
  assert.ok(Math.abs(at(0, 19, 0) - 100) < 1e-3, String(at(0, 19, 0)));
});

test('the wheels are where the flight model has them: on the surface while it touches, its parked compression lower in the air', () => {
  const scene = Object.assign(Object.create(DroneScene.prototype), {gearSpec: {kind: 'wheels'}});
  const report = (grounded, altitude_m, pressed, load) => ({grounded, altitude_m, vdt: {gear_compression_m: pressed, gear_load: load}});
  assert.equal(scene.wheelHeight(report(true, 0, [.067, .067, .0672, .0672], [1, 1, 1, 1])), 0);
  assert.ok(Math.abs(scene.gearRest - .0671) < 1e-9);
  assert.equal(scene.wheelHeight(report(true, .05, [.013, .013, .013, .013], [.2, .2, .2, .2])), 0, 'light on the wheels: still on them');
  assert.ok(Math.abs(scene.wheelHeight(report(false, .5, [0, 0, 0, 0], [0, 0, 0, 0])) - (.5 - .0671)) < 1e-9);
  assert.equal(scene.wheelHeight(report(false, .03, [0, 0, 0, 0], [0, 0, 0, 0])), 0, 'just off: the wheels at the ground');
  // A flight model that does not report its gear, or a model without a jointed gear: the height as reported.
  assert.equal(Object.assign(Object.create(DroneScene.prototype), {gearSpec: null}).wheelHeight(report(false, .5, null, null)), .5);
  assert.equal(Object.assign(Object.create(DroneScene.prototype), {gearSpec: {kind: 'wheels'}}).wheelHeight({grounded: false, altitude_m: .5}), .5);
});

test('the gear is driven by the flight model\'s four contacts: the nose by the front pair, each main by its side\'s rear one', () => {
  const inputs = [], model = {};
  const scene = Object.assign(Object.create(DroneScene.prototype), {gearSpec: {legs: [{name: 'nose'}, {name: 'main_R'}, {name: 'main_L'}]},
    model: {visual_scale: 2}, gear: {model, update: (dt, input) => {inputs.push(input); return .01;}}, gearMemory: {}});
  scene.droneModel = () => model;
  const on = {grounded: true, phase: 'ready', north_mps: 3, east_mps: 4, climb_mps: 0, vdt: {gear_load: [.2, .4, .9, 1.1], rates_deg_s: [0, 0, 10]}};
  assert.equal(scene.updateGear(on, .02), .02, 'model units times the drawn scale');
  const [first] = inputs;
  assert.ok(Math.abs(first.loads.nose - .3) < 1e-12 && first.loads.main_R === .9 && first.loads.main_L === 1.1);
  assert.equal(first.touchdown, false, 'a flight that starts parked does not touch down');
  assert.ok(first.speed_mps === 5 && first.light && Math.abs(first.yaw_rate_rad_s - 10 * Math.PI / 180) < 1e-12);
  scene.updateGear({grounded: false, phase: 'landing', climb_mps: -.8, vdt: {gear_load: [0, 0, 0, 0]}}, .02);
  assert.ok(inputs[1].light && inputs[1].speed_mps === 0 && !inputs[1].wow);
  scene.updateGear({...on, north_mps: 0, east_mps: 0}, .02);
  assert.ok(inputs[2].touchdown && inputs[2].sink_mps === .8 && !inputs[2].light);
  // Without the report a leg carries its static share (gear_pose.js), and a touchdown presses it by the sink.
  scene.updateGear({grounded: true, phase: 'ready'}, .02);
  assert.equal(inputs[3].loads, null);
  // Nor its turn rate: the nose wheel is steered by how the heading goes, over north as anywhere.
  for (let i = 0; i < 100; i++) scene.updateGear({grounded: true, phase: 'ready', north_mps: 2, heading_deg: (359 + i * .4) % 360}, .02);
  assert.ok(Math.abs(inputs.at(-1).yaw_rate_rad_s * 180 / Math.PI - 20) < .2);
  // Backing up its speed is negative, whichever way it stands, and the taxi light stays on.
  scene.updateGear({grounded: true, phase: 'ready', north_mps: -1.5, east_mps: 0, heading_deg: 20}, .02);
  assert.ok(inputs.at(-1).speed_mps === -1.5 && inputs.at(-1).light);
  scene.updateGear({grounded: true, phase: 'ready', north_mps: -1.5, east_mps: 0, heading_deg: 160}, .02);
  assert.equal(inputs.at(-1).speed_mps, 1.5);
  // With the step drawn since the last frame, along the nose, and the turn made in it.
  const drive = (north_m, east_m, heading_deg, dt) => scene.updateGear({grounded: true, phase: 'ready', north_m, east_m, heading_deg}, dt);
  drive(10, 5, 359, .02);drive(10.03, 5, 1, .02);
  assert.ok(Math.abs(inputs.at(-1).drawn.ahead_m - .03) < 1e-9 && Math.abs(inputs.at(-1).drawn.turn_rad * 180 / Math.PI - 2) < 1e-9);
  drive(10.03, 5, 1, 0);
  assert.ok(!inputs.at(-1).drawn, 'a pause draws no step');
  drive(10, 5, 1, .02);
  assert.ok(inputs.at(-1).drawn.ahead_m < -.029);
});

// The parts of an element the studio and the panels use beyond what the shared fake has: tags with a digit (h2),
// several classes at once, an attribute present.
class Element extends FakeElement {
  matches(selector) {
    const match = selector.match(/^([a-z][a-z0-9]*)?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:=(.+))?\])?$/i);
    if (!match || selector.startsWith('#')) return super.matches(selector);
    const [, tag, classes, attribute, value] = match;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    const own = (this.attributes.class ?? '').split(/\s+/);
    if (classes && !classes.split('.').filter(Boolean).every(name => own.includes(name))) return false;
    if (attribute) return value === undefined ? attribute in this.attributes : this.attributes[attribute] === value.replace(/^"|"$/g, '');
    return Boolean(tag || classes);
  }
  addEventListener() {}
  removeEventListener() {}
  prepend(...nodes) {
    const fresh = nodes.filter(node => node && typeof node !== 'string');
    for (const node of fresh) {node.remove(); node.parent = this;}
    this.children.unshift(...fresh);
  }
  contains(node) {for (let at = node; at; at = at.parent) if (at === this) return true; return false;}
  focus() {}
  showModal() {this.open = true;}
  close() {this.open = false;}
}
function page() {
  const events = [], store = new Map();
  const document = {createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), head: new Element('head'), body: new Element('body'), hidden: false, activeElement: null,
    defaultView: {CustomEvent: globalThis.CustomEvent, setTimeout: () => 0, clearTimeout() {}, matchMedia: () => ({matches: false}), addEventListener() {}, removeEventListener() {}}, querySelector: () => null,
    addEventListener() {}, removeEventListener() {}, dispatchEvent: event => {events.push(event.detail); return true;}};
  const window = {localStorage: {getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key)},
    AbortController, URL, WebSocket: {OPEN: 1}, Cesium: undefined, performance: {now: () => 0},
    setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    addEventListener() {}, removeEventListener() {}, matchMedia: () => ({matches: false}), getComputedStyle: () => ({overflowY: 'visible'})};
  return {document, window, events};
}

const config = (family = 'multirotor') => ({
  site: {name: '광나루 한강드론장', name_en: 'Gwangnaru Hangang Drone Park', wind: {from_deg: 270}, pilot: {height_m: 1.6}, heading_deg: 286,
    attribution: [{label: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/way/531421907'},
      {label: 'USGS/NASA SRTM 30 m elevation', url: 'https://doi.org/10.5066/F7PR7TFT'}]},
  models: [{id: family === 'conventional' ? 'kp2_mini' : 'camera', name: '촬영용 쿼드', purpose: '촬영', preview_url: '/x.webp', mass_kg: 1,
    camera_hfov_deg: 76, rotor_span_m: .5, wingspan_m: family === 'conventional' ? 1.2 : undefined, speed_mps: 12, rotation_speed_mps: 11}],
  modes: {normal: {name: '일반', horizontal: 1}},
  scenarios: [{id: family === 'conventional' ? 'departure' : 'free', name: '자유 비행', description: '자유롭게', waypoints: []}],
});
function studio({frame = true, family = 'multirotor', practice = false, touch = false, onConfigure} = {}) {
  const {document, window, events} = page();
  if (touch) window.matchMedia = query => ({matches: query==='(pointer: coarse)'});
  const host = new Element('div'), views = new Element('div'), tools = new Element('div');
  let scene = 0;
  if (frame) host.studioFrame = {views, tools, key: family === 'conventional' ? 'drone_conventional' : 'drone_flight', scene: () => {scene++;}};
  const s = new DroneStudio({document, window, host, family, onConfigure});
  s.config = config(family);
  if (practice) for (const id of ['projectairsim_airtaxi', 'joby_s4']) {
    s.config.models.push({...s.config.models[0], id, name:id, aam_practice:true, cockpit:true, mass_kg:1600, span_m:12});
  }
  if (family === 'vdt') Object.assign(s.config.models[0], {id:s.modelId, cruise_supported:true});
  s.build();
  return {s, host, views, tools, events, asked: () => scene};
}
test('the field message distinguishes a fixed camera from an exercise limit on desktop and touch',()=>{
  for(const touch of [false,true]){
    const {s}=studio({touch});
    s.config.site.range_m=220;
    const state={distance_m:250,phase:'flying'};
    s.view='ground';
    assert.match(s.fieldNotice(state),/추적/);
    assert.equal(s.fieldNotice({...state,distance_m:219}), '');
    s.view='chase';
    assert.match(s.fieldNotice(state),/충돌 판정/);
    s.scenarioId='course';
    assert.match(s.fieldNotice({...state,distance_m:217}),/훈련 반경 220 m/);
    assert.equal(s.fieldNotice({...state,phase:'collision'}),'');
    s.family='vdt';
    assert.equal(s.fieldNotice(state),'');
  }
});

test('the level launch pad blends to the surrounding terrain',()=>{
  const scene=Object.assign(Object.create(DroneScene.prototype),{flyingField:true,site:{range_m:220},groundRise:()=>20});
  const at=north_m=>scene.shownOn({north_m,east_m:0,altitude_m:1}).altitude_m;
  assert.deepEqual([at(0),at(220),at(235),at(250)],[1,1,10,20]);
});

test('mobile building work yields only during a slow turn and never while recording',()=>{
  const tileset={aerodtTileWindow:24},directionWC={x:1,y:0,z:0};
  const layer=Object.assign(Object.create(DroneBuildings.prototype),{
    enabled:true,tileset,ready:true,visible:true,viewer:{camera:{directionWC}},
  });
  layer.update(10,false,true);assert.equal(tileset.aerodtBusyTurn,false);
  directionWC.y=.025;layer.update(60,false,true);assert.equal(tileset.aerodtBusyTurn,true);
  layer.update(120,false,true);assert.equal(tileset.aerodtBusyTurn,false);
  directionWC.y=.05;layer.update(160,true,true);assert.equal(tileset.aerodtBusyTurn,false);
  directionWC.y=.08;layer.update(200,false,false);assert.equal(tileset.aerodtBusyTurn,false);
});

test('every kind of flight lays the city of the operations map round its view, by the same class and the same row',()=>{
  const laid=[],env=[];
  const layer=Object.assign(Object.create(DroneBuildings.prototype),{city:true,enabled:true,ready:true,visible:true,direct:.8,
    C:{Cartesian3:{distance:(a,b)=>Math.abs(a.x-b.x)}},focus:()=>({x:0}),
    viewer:{camera:{positionWC:{x:40},directionWC:{x:1,y:0,z:0},positionCartographic:{height:330}}},tileset:{},
    environment:{update(options,now){env.push(options);return {range:1500,focusFraction:.35,now};}},
    views:{read:(viewer,options)=>options},
    cityFocus:{detail:null,setDetail(city){this.detail=city;},update(camera,options){laid.push({...options,override:this.rangeOverride});}}});
  const row=detailFor('auto',null,{scenes:2,turns:true});
  layer.setDetail(row.city);
  let outside=true;layer.outside=()=>outside;
  layer.update(0,false,false,33);
  assert.equal(env[0].following,true);assert.equal(env[0].range,40);assert.equal(env[0].behind,row.city.behind);
  assert.equal(laid[0].detail,row.city);assert.equal(laid[0].direct,.8);assert.equal(laid[0].override,null);
  layer.update(100);assert.equal(laid.length,1,'five times a second, as on the map');
  layer.update(200);assert.equal(laid.length,2);
  outside=false;layer.standing=()=>true;layer.update(400);
  assert.equal(env.at(-1).following,false,'from the seat and the field it goes by the height');
  assert.equal(laid.at(-1).view.environment.focusFraction,0,'round an eye that stands and turns, not ahead of it');
  // The small monitor has photo houses near it and nothing behind them, at once.
  layer.releaseFlightView=layer.dropSkyline=()=>{};
  layer.asMonitor(true);layer.update(410);
  assert.equal(laid.at(-1).override,row.city.beside);
  layer.asMonitor(false);layer.update(420);
  assert.equal(laid.at(-1).override,null);
  // Another row is laid at once.
  layer.setDetail(detailFor('high',null,{scenes:2,turns:true}).city);layer.update(430);
  assert.equal(laid.at(-1).detail.behind,detailFor('high').city.behind);
});

test('how strongly the city is drawn reaches the walls of a room, of the city and of a fixed box alike',()=>{
  const asked=[],shaders=[];
  const C={UniformType:{FLOAT:'float'},CustomShaderTranslucencyMode:{TRANSLUCENT:'blend'},
    CustomShader:class{constructor(options){Object.assign(this,options);this.set=[];shaders.push(this);}setUniform(...x){this.set.push(x);}destroy(){this.gone=true;}}};
  const own=over=>Object.assign(Object.create(DroneBuildings.prototype),{C,enabled:true,viewer:{scene:{requestRender(){}}},tileset:{},...over});
  const city=own({city:true,cityFocus:{setAppearance(options){asked.push(options);}},setEnabled(on){asked.push(on);this.enabled=on;}});
  city.setAppearance({shown:true,opacity:.6});city.setAppearance({shown:false,opacity:1});
  assert.deepEqual(asked,[{opacity:.6},{opacity:1},false]);
  const box=own({});
  box.dressBox(null);assert.equal(box.exposure.translucencyMode,undefined);assert.doesNotMatch(box.exposure.fragmentShaderText,/u_buildingOpacity/);
  box.setAppearance({opacity:.6});
  assert.equal(shaders.length,2);assert.equal(shaders[0].gone,true);
  assert.equal(box.tileset.customShader.translucencyMode,'blend');assert.match(box.tileset.customShader.fragmentShaderText,/material\.alpha \*= u_buildingOpacity;/);
  box.setAppearance({opacity:.7});assert.equal(shaders.length,2,'the same program goes on');assert.equal(shaders[1].set[0][0],'u_buildingOpacity');
});

test('a moving chase view prepares the next blocks, leaves the real camera alone and releases its pass',()=>{
  const V=class{
    constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static cross(a,b,out){Object.assign(out,{x:1,y:0,z:0});}
  };
  const C={Cartesian3:V,Matrix4:class{
    static multiplyByPoint(frame,p,out){Object.assign(out,{x:frame.x+p.x,y:frame.y+p.y,z:frame.z+p.z});}
    static multiplyByPointAsVector(frame,p,out){Object.assign(out,p);}
  },Transforms:{eastNorthUpToFixedFrame:p=>p}};
  const real=new V(20,30,100),pre={position:new V(),up:new V(),direction:new V(),right:new V(),
    frustum:{computeCullingVolume:()=>({test:true})}};
  const viewer={camera:{positionWC:real,canPreloadFlight(){return false;},frustum:{clone(){}}},
    scene:{preloadFlightCamera:pre,preloadFlightCullingVolume:undefined}};
  const normal=viewer.camera.canPreloadFlight;
  const layer=Object.assign(Object.create(DroneBuildings.prototype),{C,viewer,limit:1600,enabled:true,city:true,
    cacheMiB:1280,tileset:{cacheBytes:1e9,totalMemoryUsageInBytes:0}});
  const state={east_mps:-15,north_mps:4};
  layer.preloadFlight(state,true,100);
  assert.equal(viewer.camera.canPreloadFlight(),true);
  assert.deepEqual(real,new V(20,30,100));
  assert.ok(pre.position.x<0&&pre.position.y>30&&pre.position.z>100);
  assert.equal(layer.tileset.aerodtOverviewCamera,pre);
  const first=layer.warm.volume;
  layer.tileset.tilesLoaded=false;
  layer.preloadFlight(state,true,130);
  assert.equal(viewer.camera.canPreloadFlight(),true,'a pending load is asked for on every frame');
  layer.tileset.tilesLoaded=true;
  layer.preloadFlight(state,true,165);
  assert.equal(viewer.camera.canPreloadFlight(),false,'the same settled frustum rests');
  assert.equal(viewer.scene.preloadFlightCullingVolume,first);
  layer.tileset.tilesLoaded=false;
  layer.preloadFlight(state,true,195);
  assert.equal(viewer.camera.canPreloadFlight(),true,'new work wakes it');
  layer.tileset.tilesLoaded=true;
  layer.preloadFlight(state,true,449);
  assert.equal(viewer.camera.canPreloadFlight(),false);
  layer.preloadFlight(state,true,450);
  assert.equal(viewer.camera.canPreloadFlight(),true,'next lead is checked at 350 ms');
  assert.notEqual(viewer.scene.preloadFlightCullingVolume,first);
  const previousLead=viewer.camera.canPreloadFlight;
  layer.preloadFlight(state,false,480);
  assert.equal(previousLead(),false,'an old callback cannot revive a released look ahead');
  assert.equal(viewer.camera.canPreloadFlight,normal);
  assert.equal(viewer.scene.preloadFlightCullingVolume,undefined);
  assert.equal(layer.tileset.aerodtOverviewCamera,null);
  const occupied=viewer.scene.preloadFlightCullingVolume={pilot:true};
  layer.preloadFlight(state,true,500);
  assert.equal(viewer.scene.preloadFlightCullingVolume,occupied);
  viewer.scene.preloadFlightCullingVolume=undefined; layer.asMonitor(true);
  layer.preloadFlight(state,true,600);
  assert.equal(viewer.camera.canPreloadFlight,normal);
});

test('a feed opened 3 km out becomes ready on local buildings, not distant or empty tiles',()=>{
  const C={Cartesian3:{distance:(a,b)=>Math.abs(a.x-b.x)}};
  const layer=Object.assign(Object.create(DroneBuildings.prototype),{C,viewer:{camera:{positionWC:{x:3000}}},
    site:{ground:'terrain'},center:{x:0},tileset:{},enabled:true,small:true,limit:1600,city:true,
    status:'fallback',ready:false,onStatus(){},campus:{showBuildings(){}}});
  layer.asMonitor(false);
  assert.equal(layer.status,'loading');
  const tile=(x,n)=>({content:{trianglesLength:n},boundingSphere:{center:{x},radius:90}});
  layer.observeBuilding(tile(3000,0));
  layer.observeBuilding(tile(100,20));
  assert.equal(layer.ready,false);
  layer.observeBuilding(tile(3250,20));
  layer.update(performance.now());
  assert.equal(layer.status,'photo');
});

test('flight terrain preloading uses the spare frustum and restores the rendered pass even on failure',()=>{
  const flight=Object.create(DroneScene.prototype);
  const eye={},real={},warm={},pre={},commands=[];
  const passes={render:false,pick:true};
  const frameState={camera:eye,cullingVolume:real,commandList:commands,passes};
  const globe={maximumScreenSpaceError:2,tilesLoaded:true,beginFrame(){},update(){},endFrame(){},
    render(frame){commands.push(frame.camera,frame.cullingVolume,this.maximumScreenSpaceError,frame.passes.render);}};
  const seen=[];
  globe.endFrame=()=>seen.push(...commands);
  const scene={frameState,globe,preloadFlightCullingVolume:warm,drawingBufferHeight:1050,updateFrameState(){}};
  assert.equal(flight.queueGround(scene,pre),true);
  assert.deepEqual(seen,[pre,warm,5,true]);
  assert.equal(seen[0],pre);assert.equal(seen[1],warm);
  globe.render=()=>{throw Error('terrain pass unavailable');};
  flight.queueGround(scene,pre);
  assert.equal(flight.groundLooksOff,true);
  assert.equal(frameState.camera,eye);assert.equal(frameState.cullingVolume,real);
  assert.deepEqual(passes,{render:false,pick:true});
  assert.equal(globe.maximumScreenSpaceError,2);assert.deepEqual(commands,[]);
});

test('the floating panel follows the saved quality and live changes to Low on a touch display',()=>{
  const {s} = studio({touch:true});
  assert.equal(s.root.dataset.quality, s.look.quality);
  const changes=[];
  s.window.aerodtFrameProbe={qualityChanged:(scene,quality)=>changes.push([scene,quality])};
  for (const quality of ['low','high','auto']) {
    s.chooseLook({...s.look, quality});
    assert.equal(s.root.dataset.quality, quality);
  }
  s.chooseLook({...s.look,weather:'rain'});
  assert.deepEqual(changes.slice(-2),[['drone','high'],['drone','auto']]);
});

test('a flight room is drawn by the row of the one table: a choice, a display that steps down, nothing twice',()=>{
 const modes=[],displays=[0,1].map(()=>({mode:'auto',tier:'fast',lean:false,setMode(mode){this.mode=mode;modes.push(mode);}}));
 const groundDetails=displays.map(()=>({globe:{},detail:{resets:0,reset(){this.resets++;return this.base;}}}));
 const buildings=displays.map(()=>({rows:[],setDetail(city){this.rows.push(city);}})),skies=[],decks=[],looks=[];
 const scene=Object.assign(Object.create(DroneScene.prototype),{displays,groundDetails,buildings,detail:[],shadowLight:null,
   lightModels(){},vertiports:{setDetail:row=>decks.push(row)},
   sky:{setDetail:row=>skies.push(row),setLook(look,tier,options){this.look=look;looks.push([look.quality,tier,options.efficient]);return {light:{}};}}});
 const as=(quality,display)=>detailFor(quality,display,{scenes:2,turns:true});
 for(const quality of ['auto','high','medium','low']){
   scene.setLook({quality});
   const row=as(quality,displays[0]);
   assert.equal(scene.detailRow,row,'the map asks the same question (globe.js detailRow)');
   assert.equal(displays[0].mode,row.picture.mode);assert.equal(displays[1].mode,row.picture.mode);
   assert.ok(groundDetails.every(x=>x.globe.maximumScreenSpaceError===row.ground.error),quality);
   assert.ok(buildings.every(x=>x.rows.at(-1)===row.city));
   assert.equal(skies.at(-1),row);assert.equal(decks.at(-1),row.decks);
   assert.equal(looks.at(-1)[2],row.lean);
 }
 // The same look again asks nothing of the layers.
 const asked=buildings[0].rows.length;scene.setLook({quality:'low'});assert.equal(buildings[0].rows.length,asked);
 // A display found too slow in 자동 has its own row, and a sky of that grade.
 scene.setLook({quality:'auto'});
 Object.assign(displays[0],{tier:'constrained',lean:true});scene.setLook({quality:'auto'});
 assert.equal(buildings[0].rows.at(-1),as('auto',displays[0]).city);assert.deepEqual(looks.at(-1),['auto','low',true]);
});

// 2026-12-17: every device and quality hands its live frames to the display (it was touch pages in auto only), which
// regrades in auto and holds the twenty-frame floor in any mode (display_resolution.js); the camera view follows both.
// 2026-12-30: with the readings of the operations map (view_pace.js).
test('live frames reach the display on every device and quality, not while preparing, and the camera view follows',()=>{
  const seen=[];
  const main={tier:'balanced',oneSample:false,floor:{scale:1},profile:{touch:true}};
  let refreshes=0;
  const feed={tier:'balanced',oneSample:false,floor:{scale:1},refresh(){refreshes++;}};
  const scene=Object.assign(Object.create(DroneScene.prototype),{displays:[main,feed],quality:'auto',view:'chase',
    chaseOrbit:{azimuth:10,elevation:15,range:40,pivotUp:0,pivotSide:0},buildings:[{tileset:null}],groundDetails:[{pending:7}],cpuMs:12,
    viewPace:{frame(now,given){seen.push([now,given]);main.floor.scale=.8;main.tier='constrained';}}});
  scene.preparing=true;scene.adaptDisplay(200,false);
  assert.equal(seen.length,0);
  scene.preparing=false;scene.quality='high';main.profile.touch=false;scene.adaptDisplay(300,false);scene.adaptDisplay(320,false);
  assert.deepEqual(seen.map(([now])=>now),[300,320]);
  const [,given]=seen[0];
  assert.deepEqual([given.cpuMs,given.seat,given.scripted,given.arrivals[0]],[12,false,false,7]);
  assert.deepEqual(given.pose.slice(0,3),[10,15,40],'only the hand on the view is a move of it, not the flight');
  assert.equal(feed.tier,'constrained');assert.equal(feed.floor.scale,.8);assert.equal(refreshes,1);
  scene.view='pilot';scene.adaptDisplay(340,true);
  assert.deepEqual([seen[2][1].seat,seen[2][1].scripted],[true,true],'the seat keeps its pixels, a recording is no picture to go by');
});

test('a small exterior view on a display that has to save sheds the cabin and gets it back near by, from the seat and in a recording',()=>{
  const cabin={show:true},panel={show:true},wing={show:true},nodes={AeroDT_Cabin:cabin,Cockpit_KP2A:panel};
  let range=40;
  const rig={getNode:name=>nodes[name]??wing};
  const scene=Object.assign(Object.create(DroneScene.prototype),{
    C:{Cartesian3:{distance:()=>range}},map:{canvas:{clientHeight:600},camera:{frustum:{fovy:Math.PI/2}}},
    view:'chase',hasCabin:true,quality:'low',droneModel:()=>rig,displays:[{mode:'efficient',tier:'balanced',lean:true}],
  });
  const frame=(show,recording=false)=>{
    scene.fitCabinDetail(recording);
    assert.equal(cabin.show,show);assert.equal(panel.show,show);assert.equal(wing.show,true);
  };
  frame(false);
  range=10;frame(false);
  range=5;frame(true);
  range=10;frame(true);
  range=40;frame(false);
  scene.view='pilot';frame(true);
  scene.view='ground';frame(false);frame(true,true);
  scene.quality='high';scene.displays[0]={mode:'sharp',tier:'balanced',lean:false};frame(true);
  scene.quality='auto';scene.displays[0]={mode:'auto',tier:'constrained',lean:true};frame(false);
  scene.displays[0]={mode:'auto',tier:'balanced',lean:false};frame(true);
});

const titles = node => node.querySelectorAll('button').map(button => button.title);

test('runway telemetry shows measured surfaces and tire loads, with no invented reading on a legacy flight', () => {
  const {s} = studio({family:'conventional'});
  const values = s.panel.sensorValues;
  s.paintSensors({runway_loads:{aileron_deg:-2, elevator_deg:6.4, rudder_deg:1.3, thrust_n:10,
    longitudinal_n:-3, lateral_n:4, normal_n:15, grip_n:10}});
  assert.equal(values.surfaces.textContent, '-2.0  /  6.4  /  1.3°');
  assert.match(values.wheels.textContent, /5\.0  \/  10\.0 N/);
  assert.equal(values.forces.textContent, '10.0  /  15.0 N');
  s.paintSensors({});
  for (const id of ['wheels', 'surfaces', 'forces']) assert.equal(values[id].textContent, '—');
  assert.equal(studio().s.panel.sensorValues.wheels, undefined);
});

test('the view menu lists the places of the cabin that is drawn, and Home comes back from each', () => {
  const {s} = studio({family:'vdt'}), p = s.panel, seats = [], homes = [];
  const head = new PilotHead(10, -20);
  const profile = {eye:[2,1,0], forward:[1,0,0], up:[0,1,0], viewpoints:[{id:'seat_01', label:'승객석 1', eye:[1,1,.5]}, {id:'seat_02', label:'승객석 2', eye:[0,1,-.5]}]};
  s.scene = {reducedMotion:true, setView() {}, pilotHead:head, cockpitSeat:{profile},
    chaseOrbit:Object.assign(new ChaseOrbit({span_m:10}), {settleBehind:() => homes.push('chase')}), setSeat:id => {seats.push(id); head.take(id, profile);}};
  s.view = 'pilot'; s.cabinDisplays = ['pfd'];
  const adjust = s.viewAdjust();
  assert.deepEqual([adjust.read().looks, adjust.read().at], [['pilot','cabin','seat'], 'pilot']);
  // The instruments are looked at from the pilot's seat, and 승객석 pressed again is the next one, as on the map.
  assert.deepEqual([adjust.read().panels, Boolean(adjust.read().eye)], [['pfd'], true]);
  adjust.look('seat'); assert.deepEqual([adjust.read().at, adjust.read().panels, adjust.read().eye], ['seat', [], null]);
  adjust.look('seat'); adjust.look('seat'); adjust.look('cabin'); assert.equal(adjust.read().at, 'cabin');
  assert.deepEqual(seats, ['seat_01','seat_02','seat_01','cabin']);
  const key = code => s.keydown({code, target:p.map, preventDefault(){}, stopPropagation(){}});
  const rest = head.pitch; head.drag(200, 60); key('Home'); assert.deepEqual([head.yaw, head.pitch, head.place], [0, rest, 'cabin']);
  adjust.look('pilot'); assert.deepEqual([seats.at(-1), head.entry], ['pilot', true]);
  head.drag(200, 0); adjust.look('pilot'); assert.deepEqual([seats.length, head.entry, head.yaw], [5, true, 0]);
  assert.deepEqual(homes, []); key('Digit2'); key('Home'); assert.deepEqual(homes, ['chase']);
});

test('only the chase field captures drags, wheel and two-finger zoom, and releases them when leaving', () => {
  const {s} = studio(), surface = s.panel.map = new EventTarget(), captures = new Set();
  surface.focus = () => {};
  surface.setPointerCapture = id => captures.add(id);
  surface.releasePointerCapture = id => captures.delete(id);
  surface.hasPointerCapture = id => captures.has(id);
  surface.clientHeight = 500;
  const drags = [], wheels = [], pans = [], hands = [];
  s.scene = {reducedMotion: true, setView() {}, map: {camera: {frustum: {fovy: Math.PI / 5}}}, chaseOrbit: {
    minimumElevation: () => -85, targetElevation: 15, drag: (x, y, _altitude, hand) => {drags.push([x,y]);hands.push(hand);}, wheel: (...turn) => wheels.push(turn), pan: (x, y, share) => pans.push([x, y, share]),
  }};
  const events = new AbortController();
  s.bindViewInput(events.signal);
  const emit = (type, data) => {
    const event = Object.assign(new Event(type, {cancelable:true}), data);
    surface.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const pointer = (type, id, x, y, pointerType = 'mouse', button = 0) =>
    emit(type, {pointerId:id, clientX:x, clientY:y, pointerType, button});
  s.chooseView('ground');
  assert.equal(pointer('pointerdown', 1, 0, 0), false);
  assert.equal(emit('wheel', {deltaY:100}), false);
  s.chooseView('chase');
  // The right button, and Shift with the left, move the orbit's centre (2026-12-03): the picture follows the
  // pointer, a pixel of its height being 2 tan(fovy / 2) / height of the camera's distance. No context menu.
  assert.equal(emit('contextmenu', {}), true);
  assert.equal(pointer('pointerdown', 1, 0, 0, 'mouse', 2), true);
  pointer('pointermove', 1, 4, -6, 'mouse', 2);
  pointer('pointerup', 1, 4, -6, 'mouse', 2);
  assert.equal(emit('pointerdown', {pointerId:7, clientX:0, clientY:0, pointerType:'mouse', button:0, shiftKey:true}), true);
  pointer('pointermove', 7, 0, 3);
  pointer('pointerup', 7, 0, 3);
  assert.deepEqual(pans.map(([x, y]) => [x, y]), [[4, -6], [0, 3]]);
  assert.ok(Math.abs(pans[0][2] - 2 * Math.tan(Math.PI / 10) / 500) < 1e-15);
  assert.deepEqual(drags, [], 'a pan is not an orbit');
  assert.equal(pointer('pointerdown', 1, 10, 14), true);
  pointer('pointermove', 2, 99, 99);
  pointer('pointermove', 1, 35, 12);
  s.chooseView('top');
  assert.equal(captures.size, 0);
  pointer('pointermove', 1, 80, 90);
  s.chooseView('chase');
  pointer('pointermove', 1, 40, 12);
  assert.deepEqual(drags, [[25,-2]]);
  assert.equal(emit('wheel', {deltaY:-100, ctrlKey:true}), false);
  assert.equal(emit('wheel', {deltaY:-3, deltaMode:1}), true);
  assert.deepEqual(wheels, [[-3, 1, 500]]);
  pointer('pointerdown', 5, 25, 30, 'touch');
  pointer('pointerdown', 6, 45, 30, 'touch');
  pointer('pointermove', 6, 65, 30, 'touch');
  assert.ok(s.fingers.zooming && s.fingers.take(0) < 1, 'two fingers zoom by the hand of the map (touch_hand.js)');
  assert.deepEqual(pans.at(-1).slice(0, 2), [10, 0], 'two fingers move the centre by their midpoint');
  pointer('pointercancel', 6, 65, 30, 'touch');
  pointer('pointermove', 5, 27, 34, 'touch');
  assert.deepEqual(drags.at(-1), [2,4]);
  assert.deepEqual(hands.map(hand => hand.touch), [false, true]);
  events.abort();
  assert.equal(captures.size, 0);
  assert.equal(emit('wheel', {deltaY:100}), false);
});

test('the seat has one set of switches, the cockpit\'s own, and the room only frames the panel and shares its units',()=>{
  const {s}=studio({family:'vdt'});
  for(const gone of ['paintPanelKeys','tapInstrument','instrumentAction'])assert.equal(typeof s[gone],'undefined',gone);
  assert.equal(typeof s.framePanel,'function');
  const set=[];
  s.scene={cockpit:{panel:{units:'si',setUnits:value=>set.push(value)}}};
  s.instrumentUnits='aviation';
  s.syncPanelUnits();
  assert.equal(s.instrumentUnits,'si','the cockpit\'s units key is followed');
  assert.equal(s.scene.instrumentUnits,'si');
  s.viewAdjust().units('aviation');
  assert.deepEqual(set,['aviation'],'and the units of the menu 시점 set the cockpit');
});

test('VDT clears held keys on land and T takes manual hover back during descent', () => {
  const {document, window} = page();
  const s = new DroneStudio({document, window, host:new Element('div'), family:'vdt'});
  s.config = {models:[{id:s.modelId, cruise_supported:true}]};
  s.socket = {readyState:window.WebSocket.OPEN};
  s.panel.cruise = {disabled:false};
  const sent = [];
  s.send = message => sent.push(message);
  s.state = {phase:'flying', cruise_requested:true};
  s.keyboard.press('ArrowUp');
  s.takeoffOrLand();
  assert.deepEqual(sent.map(m => m.action ?? m.input.forward), [1, 0, 'land']);
  s.state = {phase:'landing', battery_pct:90, grounded:false, altitude_m:2, cruise_requested:false};
  s.takeoffOrLand();
  assert.equal(sent.length, 3);
  const keyT = () => s.keydown({code:'KeyT',preventDefault(){},stopPropagation(){}});
  keyT();
  assert.equal(sent.at(-1).action, 'cancel_assist');
  for (const guard of [{battery_pct:4}, {grounded:true}, {paused:true}]) {
    const previous = s.state;
    s.state = {...previous, ...guard};
    keyT();
    s.state = previous;
  }
  assert.equal(sent.length, 4);
  s.state = {phase:'flying', cruise_requested:true};
  keyT();
  assert.deepEqual(sent.at(-1), {type:'action', action:'cruise', value:false});
});

test('the credits leave the field: listed in the frame\'s 출처 while the page is in sight, with the site\'s sources and Cesium ion', () => {
  const {s, events} = studio();
  assert.equal(events.length, 0, 'built, not yet shown: nothing is credited');
  const made = scenes.length;
  s.activate();
  assert.equal(scenes.length, made + 1);
  const scene = scenes.at(-1);
  assert.deepEqual([scene.options.credits, scene.options.feedCredits], [s.panel.mapCredits, s.panel.feedCredits], 'Cesium writes into boxes the page owns');
  const shown = events.at(-1);
  assert.deepEqual([shown.owner, shown.shown, shown.ion], ['drone_flight', true, true]);
  assert.deepEqual(shown.nodes, [s.panel.mapCredits]);
  assert.deepEqual(shown.lines, [{label: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/way/531421907'},
    {label: 'USGS/NASA SRTM 30 m elevation', url: 'https://doi.org/10.5066/F7PR7TFT'}]);
  s.chooseView('fpv');
  assert.deepEqual(events.at(-1).nodes, [s.panel.feedCredits], 'the onboard view credits its own picture');
  // Nothing of it stands on the field.
  for (const selector of ['.adt-sources', '.drs-footnote', '.drs-ion', '.drs-cesium-credit']) assert.equal(s.root.querySelector(selector), null, selector);
  s.deactivate();
  assert.deepEqual(events.at(-1), {owner: 'drone_flight', shown: false});
  assert.equal(scene.destroyed, 1);
  s.destroy();
});

test('VDT geometry readiness excludes optional background work and never admits an unplaced deck',()=>{
  const ready={aircraft:true,ground:true,deck:true,features:true};
  assert.equal(readyForPad(ready),true);
  for(const field in ready)assert.equal(readyForPad({...ready,[field]:false}),false);
});

test('a visual VDT case follows the flying vehicle without changing the manual preference',()=>{
  const {window,document}=page();
  const studio=new DroneStudio({document,window,host:new Element('div'),family:'vdt',
    prepared:{setup:{model:'kp2a_v04'},test:{id:'one',cases:[]}}});
  assert.equal(studio.view,'chase');
});

test('VDT monitor mounts on the exact presented body frame including roll, gear and deck correction',()=>{
  class Point {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}}
  const pose={vdt:{},altitude_m:0,heading_deg:0,pitch_deg:0,roll_deg:90,gimbal_deg:-30};
  const frame={x:8,y:21,z:73.25};
  const rotate=({x,y,z})=>({x,y:-z,z:y});
  let actual;
  const rig=Object.assign(Object.create(DroneScene.prototype),{C:{Math:{toRadians:d=>Math.PI*d/180},Cartesian3:Point,
    Matrix4:{multiplyByPointAsVector:(m,p)=>{assert.equal(m,frame);return rotate(p);},
      multiplyByPoint:(m,p)=>{assert.equal(m,frame);const q=rotate(p);return {x:m.x+q.x,y:m.y+q.y,z:m.z+q.z};}}},
    pilotMatrix:frame,pose,vdt:true,site:{},model:{camera_hfov_deg:92,camera_offset_m:[2,.3]},
    toWorld(){assert.fail('must not resample the ground under the lens');},
    feed:{camera:{frustum:{},setView:value=>actual=value}}});
  rig.feedCamera(pose);
  assert.deepEqual(actual.destination,{x:10,y:20.7,z:73.25});
  assert.ok(Math.abs(actual.orientation.direction.y-.5)<1e-6);
  assert.ok(Math.abs(actual.orientation.up.x-.5)<1e-6);
  assert.equal(actual.orientation.direction.z,0);
});

test('the name of a vertiport gives way to the aircraft, the instruments and the edge, also that of the destination',()=>{
  class Point{constructor(x,y){this.x=x;this.y=y;}}
  const C={Cartesian2:Point,Cartesian3:{distance:()=>1000},SceneMode:{SCENE2D:2},NearFarScalar:class{constructor(...n){this.n=n;}}};
  const viewer={camera:{positionWC:new Point(0,0),positionCartographic:{longitude:0,latitude:0,height:100}},scene:{globe:{getHeight:()=>0},canvas:{clientWidth:800,clientHeight:500},cartesianToCanvasCoordinates:p=>p}};
  const fade=new InfrastructureLabelFade(C),taken=[{left:330,top:200,right:465,bottom:300},{left:700,top:300,right:800,bottom:400}];
  const place=(id,x,y)=>({id:`vertiport:${id}:name`,position:new Point(x,y),label:{text:'수서  4.2 km',font:'bold 13px sans-serif',
    pixelOffset:new Point(0,-34),distanceDisplayCondition:{near:0,far:8000}}});
  const shown=ports=>{
    fade.states=new WeakMap();
    fade.beginLayout(viewer,null,{flightEndpoints:{to:'goal'}},false,taken);
    for(const now of [0,1000]){if(now)fade.beginLayout(viewer,null,{flightEndpoints:{to:'goal'}},false,taken);fade.update(ports,viewer,now,true,0,100);fade.finishLayout();}
    return ports.map(port=>port.label.translucencyByDistance.n[1]>.5&&port.label.pixelOffset.y);
  };
  assert.deepEqual(shown([place('goal',560,260)]),[-34]);
  assert(shown([place('goal',400,300)])[0]<-34-60,'over the aircraft it stands clear above it');
  taken[0].top=60;
  assert.deepEqual(shown([place('goal',400,300)]),[false],'and is not written on it where there is no room above');
  assert.deepEqual(shown([place('a',750,450)]),[false],'an instrument');
  assert.deepEqual(shown([place('a',21,100)]),[false],'the edge');
  const [goal,other]=shown([place('goal',560,260),place('a',570,266)]);
  assert.equal(goal,-34,'the destination comes first');
  assert(other<-34,'and the next one makes room');
});

test('an aircraft with a cockpit has its flight frame in every view: its lamps and the air on the ground stand on it',()=>{
  const source=readFileSync(new URL('solutions/aam/flight_simulation/ui/drone_scene.js',repo),'utf8');
  const place=source.lastIndexOf('if (',source.indexOf('this.dronePosition, this.pilotMatrix)'));
  const condition=source.slice(place,source.indexOf('{',place));
  assert.match(condition,/model\.cockpit/);assert.doesNotMatch(condition,/this\.view/,'not from the cockpit alone');
});

test('VDT reserves the projected airframe and the operating waypoint, not an enclosing sphere or deck centre',()=>{
  class Point{constructor(x,y,z){Object.assign(this,{x,y,z});}}
  const C={Cartesian3:Point,Cartesian2:class{},Matrix4:{multiplyByPoint:(_m,p)=>p},
    SceneTransforms:{worldToWindowCoordinates:(_scene,p)=>({x:400+p.y*20,y:300-p.z*20-p.x})}};
  const reserved=[];
  const rig=Object.assign(Object.create(DroneScene.prototype),{C,map:{scene:{canvas:{clientHeight:600}},camera:{frustum:{fovy:1}}},
    pilotMatrix:{},view:'chase',model:{span_m:10},dronePosition:new Point(0,0,0),
    arrivalPoint:new Point(0,8,1)});
  rig.setBodyBounds({x:8,y:4,z:10});
  rig.overlayBounds=[{left:0,right:100,top:0,bottom:40}];
  reserved.push(...rig.takenByFlight());
  assert.deepEqual(reserved[0],{left:294,right:506,top:210,bottom:310});
  assert.equal((reserved[1].left+reserved[1].right)/2,560);
  assert.equal((reserved[1].top+reserved[1].bottom)/2,280);
  assert.deepEqual(reserved[2],{left:0,right:100,top:0,bottom:40},'the instruments');
});

test('the chase view keeps its lens and sits low in what the bars leave open, as on the map',()=>{
  const frustum={near:1,aspectRatio:.46,get fovy(){return this.fov;}};
  const scene=Object.assign(Object.create(DroneScene.prototype),{view:'chase',reducedMotion:true,vdt:true,
    C:{Math:{toRadians:a=>a*Math.PI/180}},chaseCover:{width:390,height:720,top:60,bottom:300},
    map:{camera:{frustum}},fovAt:null});
  scene.fitAngle(0);
  assert.ok(Math.abs(frustum.fov-Math.PI/3)<1e-12,'no wide lens on a phone');
  const orbit=new ChaseOrbit({span_m:10});
  orbit.frame(frustum.fovy,720,scene.chaseCover);
  assert.equal(orbit.below,uncoveredBelow(720,60,300));
});

test('from above every page stands as high over the aircraft, and the same wheel moves it',()=>{
  const scene=Object.assign(Object.create(DroneScene.prototype),{site:{},model:{span_m:10}});
  scene.overview();
  assert.equal(scene.overAt.asked,overHeight(10));
  scene.overview(.5);
  assert.equal(scene.overAt.asked,overHeight(10)*.5);
  scene.overview(1e-6);
  assert.equal(scene.overAt.asked,overLimits(10).low);
  scene.overview();
  assert.equal(scene.overAt.asked,90);
  assert.ok(overHeight(.6)<6,'a small drone is no dot');
});

test('rain and snow have names on the English observer without changing flight parameters',()=>{
 for(const [key,ko,name] of [['rain','비','Rain'],['snow','눈','Snow']])
   assert.deepEqual([choiceWord(SCENE_WEATHER[key]),choiceWord(SCENE_WEATHER[key],'en')],[ko,name]);
});

test('the flight entry reports actual ground, aircraft and scenery readiness, including a partial look around',()=>{
  const state={aircraft:false,ground:false,features:false,deck:true,feed:true,picture:false,round:false,surround:0};
  const open=fieldProgress(state);
  assert.equal(open.aircraft,false); assert.equal(open.site,false); assert.equal(open.map,false);
  assert.ok(open.share<.4);
  state.ground=true;
  const ground=fieldProgress(state);assert.ok(ground.share>open.share);assert.equal(ground.site,false);
  state.features=true;
  const pad=fieldProgress(state);assert.equal(pad.site,true);assert.equal(pad.aircraft,false);
  state.aircraft=true;
  const plane=fieldProgress(state);assert.ok(plane.share>pad.share&&plane.share<1);
  state.surround=.5;assert.ok(fieldProgress(state).share>plane.share);
  state.round=true;assert.equal(fieldProgress(state).map,false);
  state.picture=true;
  const done=fieldProgress(state);assert.equal(done.map,true);assert.equal(done.share,1);
  for(const key of ['feed','ground','deck','features']){
    const waiting=fieldProgress({...state,[key]:false});assert.ok(!waiting.site&&waiting.share<1,key);
  }
});

test('the final field view counts the terminal, buildings, terrain and camera separately',()=>{
  const frame={aircraft:true,ground:true,deck:true,features:true,feed:true,picture:false,round:true};
  const detail={facilities:false,buildings:false,terrain:false};
  let last=fieldProgress({...frame,detail});
  for(const part of ['facilities','buildings','terrain']){
    assert.equal(last.pending,part);
    assert.equal(last.site,true);
    assert.equal(last.map,false);
    detail[part]=true;
    const next=fieldProgress({...frame,detail,picture:part==='terrain'});
    assert.ok(next.share>last.share,part);
    last=next;
  }
  assert.equal(last.share,1);
  assert.equal(last.map,true);
  const partial=fieldProgress({...frame,detail,picture:true,round:false,surround:.4});
  assert.equal(partial.pending,'surround');
  assert.ok(partial.share<1);
});

test('ready terrain and the first local buildings move the bar even while finer city tiles are still streaming',()=>{
  const frame={aircraft:true,ground:true,deck:true,features:true,feed:true,picture:false,round:true};
  const detail={facilities:true,buildings:false,terrain:false,firstBuildings:false};
  const a=fieldProgress({...frame,detail});
  detail.firstBuildings=true;
  const b=fieldProgress({...frame,detail});
  detail.terrain=true;
  const c=fieldProgress({...frame,detail});
  assert.ok(a.share<b.share&&b.share<c.share&&c.share<1);
  assert.equal(c.pending,'buildings');
  assert.equal(c.map,false);
});

test('daylight lifts shaded aircraft surfaces only in the realistic exterior view', () => {
  const scene = Object.assign(Object.create(DroneScene.prototype), {
    C: {Cartesian2: class { constructor(x, y) { Object.assign(this, {x, y}); } }},
    buildings: [], drone: {model: {}},
  });
  const light = (daylight, style = 'realistic') => {
    scene.lightModels({look: {style}, light: {fill: 1 + .55 * daylight}, tones: {daylight}});
    return scene.drone.model.imageBasedLightingFactor;
  };
  const day = light(1);
  assert.ok(day.x > 1.55 && day.x <= 4 && day.y === 1);
  assert.ok(light(.5).x < day.x);
  assert.equal(light(0).x, 1);
  assert.equal(light(1, 'map').x, 1);
});

test('automatic external framing follows the carrier, releases on drag and does not mutate the orbit',async()=>{
  const {GateScene}=await import(new URL('solutions/aam/flight_simulation/ui/vdt_gate_scene.js',repo));
  const orbit=new ChaseOrbit({span_m:10},{vdt:true,onStand:true,style:'heading'});
  const gate=Object.create(GateScene.prototype);
  gate.view={chaseOrbit:orbit,map:{camera:{frustum:{fovy:1,aspectRatio:1.6}}},reducedMotion:true};
  const state={north_m:0,east_m:0,altitude_m:0,heading_deg:0,ground_service:{carrier:{phase:'approach',north_m:20,east_m:30}}};
  const eye=orbit.eye(state,0);
  const range=orbit.range;
  gate.frameCarrier(eye,state,10);
  assert.deepEqual([eye.pivot.north_m,eye.pivot.east_m],[10,15]);
  assert.equal(orbit.range,range);
  state.ground_service.stage='departure';
  state.ground_service.carrier.phase='clear';
  const ready=orbit.eye(state,20);
  gate.frameCarrier(ready,state,20);
  assert.deepEqual(ready,orbit.eye(state,20));
  state.ground_service.stage='carrier';
  orbit.drag(20,0,0);
  const manual=orbit.eye(state,40);
  gate.frameCarrier(manual,state,40);
  assert.deepEqual(manual,orbit.eye(state,40));
});

test('VDT stands both wheel sets and the skid on the painted deck',()=>{
  const scene=deckScene();
  scene.anchor=()=>{scene.frameHeight=scene.deckTop;};
  scene.deckPlaced('A',100);
  assert.equal(scene.deckTop,100.03);
  assert.equal(scene.frameHeight,100.03);
  assert.equal(scene.decks[0].top,100.03);
  scene.deckPlaced('A',100);
  assert.equal(scene.frameHeight,100.03,'measuring twice must never raise it twice');
  scene.deckPlaced('B',71.5);
  assert.equal(scene.decks[1].top,71.53);
  for(const [x,y] of [[0,0],[8000,6000]]){
    const lift=scene.shadowLiftAt(x,y);
    assert.ok(lift>0&&lift<=.004,'separate from the paint without raising the shade through a 70 mm wheel');
  }
  assert.equal(scene.shadowLiftAt(20,120),.065);
  scene.terrain=false;
  assert.equal(scene.shadowLiftAt(20,120),.029);
  scene.decks=null;
  assert.equal(scene.shadowLiftAt(0,0),.029);
});

test('a failed aircraft list releases subscriptions even before the page was mounted',async()=>{
  const studio=Object.create(DroneStudio.prototype);
  let released=0;
  const ready={ready:Promise.resolve()};
  Object.assign(studio,{family:'multirotor',document:{head:{querySelector:()=>ready}},
    window:{AbortSignal,fetch:async()=>({ok:false})},stopSoundWatch(){released++;},media:{destroy(){released++;}}});
  await assert.rejects(studio.start(),error=>error.uiHint?.includes('기체 목록'));
  assert.equal(released,2);
});
test('an interrupted catalog request and a bad response both explain how to recover',async()=>{
  const catalog=async fetch=>{
    const studio=Object.assign(Object.create(DroneStudio.prototype),{family:'multirotor',language:'en',
      document:{head:{querySelector:()=>({ready:Promise.resolve()})}},window:{AbortSignal,fetch}});
    await studio.loadSetup();
  };
  await assert.rejects(catalog(async()=>{throw new DOMException('timeout','TimeoutError');}),
    error=>/timed out/.test(error.uiHint));
  await assert.rejects(catalog(async()=>({ok:true,json:async()=>({models:[]})})),
    error=>/aircraft list/.test(error.uiHint));
  await assert.rejects(catalog(async()=>{throw new TypeError('internal credential');}),
    error=>/connection/.test(error.uiHint)&&!error.uiHint.includes('internal'));
});
test('start with the chosen aircraft and never substitute another if that model disappeared',async()=>{
  const {document,window}=page();
  const s=new DroneStudio({document,window,host:new Element('div'),initialModel:'joby_s4'});
  try{
    assert.equal(s.modelId,'joby_s4');
    s.document={head:{querySelector:()=>({ready:Promise.resolve()})}};
    s.loadCatalog=async()=>config();
    await assert.rejects(s.loadSetup(),error=>/기체|aircraft/i.test(error.uiHint));
    s.loadCatalog=async()=>({...config(),models:[...config().models,{...config().models[0],id:'joby_s4'}]});
    await s.loadSetup();assert.equal(s.model.id,'joby_s4');
  }finally{s.document=document;s.destroy();}
});

test('the view chosen over the first case of a test stays for the next ones, a flight by hand begins with its own',()=>{
  const {s}=studio({practice:true}),sockets=[];
  s.window.location={href:'http://127.0.0.1:8766/'};
  s.window.WebSocket=class{static OPEN=1;constructor(){this.readyState=1;sockets.push(this);}send(){}close(){}};
  s.scene={clearFlight(){},setScenario(){},setWaypoint(){},setWind(){},setView(){},reducedMotion:true};
  const ready=ticket=>{s.socket=null;s.connect(ticket);sockets.at(-1).onmessage({data:JSON.stringify({type:'ready',run_id:'r'+sockets.length})});return s.view;};
  s.caseIndex=0;s.chooseView('ground');
  assert.equal(ready({id:'job',case:0}),'chase');
  s.chooseView('top');
  for(const index of [1,2]){s.caseIndex=index;assert.equal(ready({id:'job',case:index}),'top','case '+(index+1));}
  assert.equal(ready(),'chase','by hand each flight begins with its first view');
  s.destroy();
});

test('in English the server\'s refusals of a flight by hand are said in English',async()=>{
  const {Phrasebook}=await import(new URL('platform/web/shell/interior_language.js',repo).href);
  const book=new Phrasebook(JSON.parse(readFileSync(new URL('platform/web/language/en/aam_room.json',repo),'utf8')));
  const words=/invalid_argument\((?:landmark\.shape->Name\(\) \+ )?"([^"]*[가-힣][^"]*)"(?: \+ std::to_string\([^"]*\) \+ "([^"]*)")?/g;
  let counted=0;
  for(const file of ['drone_flight.cpp','wing_guidance.cpp']){
    const source=readFileSync(new URL('solutions/aam/flight_simulation/mission/src/'+file,repo),'utf8');
    for(const [whole,text,rest] of source.matchAll(words)){
      if(text.startsWith('알 수 없는'))continue;  // no button sends it
      const said=(whole.includes('Name()')?'잠실대교':'')+text+(rest===undefined?'':'30'+rest);
      const english=book.translate(said);
      assert.ok(english!==said&&!/[가-힣]/.test(english.replace('잠실대교','')),said+' -> '+english);
      counted+=1;
    }
  }
  assert.ok(counted>=9,String(counted));
});

test('no text caret stands on the scene: the stage hands down a transparent one, and fields keep theirs', () => {
  // 2026-12-16: with the browser's caret browsing on (F7) a caret stood in the sight ring, the scene's next sibling,
  // and rode across the picture with the aircraft.
  const css = readFileSync(new URL('solutions/aam/flight_simulation/ui/drone_studio.css', repo), 'utf8');
  const rule = name => {
    const at = css.indexOf('\n.' + name + ' {');
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at) + 1);
  };
  assert.match(rule('drs-stage'), /caret-color: transparent;/);
  assert.match(css, /\.drs-stage :is\(input, textarea, select, \[contenteditable\]:not\(\[contenteditable="false"\]\)\) \{ caret-color: auto; \}/);
  assert.ok(rule('drs-sight-ring').includes('border-radius: 50%'), 'the rule of the ring was read');
  assert.doesNotMatch(rule('drs-sight-ring'), /caret-color/, 'the ring takes the colour of the stage');
});

test('a changed aircraft and its shadow come whole: nothing is shown until every part can draw, and nobody waits for ever', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let linked = false;
  const commands = ['fuselage', 'wing'].map(() => ({pass: 8, shaderProgram: {}}));
  class DrawCommand {}
  DrawCommand.prototype.aerodtParallelCompile = {warm: () => linked};
  const C = {DrawCommand, Pass: {OPAQUE: 8, TRANSLUCENT: 9}};
  const aircraft = {show: true}, placed = [];
  const scene = Object.create(DroneScene.prototype), shadow = {place: () => placed.push('shadow'), hide: () => placed.push('none')};
  const primitives = {list: [], get length() {return this.list.length;}, get(index) {return this.list[index];}};
  Object.assign(scene, {C, drone: aircraft, probing: null, preparing: false, shadowShown: true, shadows: [shadow],
    map: {scene: {context: {_gl: {getExtension: () => ({})}}, updateDerivedCommands() {}, requestRender() {}, primitives}}});
  class Model {
    id = aircraft; ready = true;
    update(frame) {frame.commandList.push(...commands);}
  }
  const arrive = () => {
    const model = new Model();
    primitives.list = [model];
    scene.stageAircraft(model);
    return () => {const frame = {passes: {render: true}, commandList: [], frameNumber: 1}; model.update(frame); return frame.commandList.length;};
  };
  const drawn = arrive();
  assert.equal(drawn(), 0, 'no part alone');
  assert.equal(scene.aircraftReady(), false);
  scene.showShadow(0);
  assert.deepEqual(placed, ['none'], 'and no shadow before its aircraft');
  linked = true;
  assert.equal(drawn(), 2);
  assert.equal(scene.aircraftReady(), true);
  scene.showShadow(0);
  assert.deepEqual(placed, ['none', 'shadow']);

  linked = false;
  const late = arrive();
  assert.equal(late(), 0);
  t.mock.timers.tick(8000);
  assert.equal(late(), 2, 'a driver that never ends its work: shown as far as it can draw');
  assert.equal(scene.aircraftReady(), true);

  arrive();
  aircraft.show = false;
  assert.equal(scene.aircraftReady(), true, 'out of the seat it is not drawn: nobody waits for its parts');
});

test('a photo with the camera window closed waits for the size of the window it opens', async () => {
  const kept = globalThis.requestAnimationFrame, sizes = [];
  const canvas = {clientWidth: 0, width: 0, height: 0, toBlob: done => done(canvas.width ? {size: canvas.width} : null)};
  const scene = Object.create(DroneScene.prototype);
  let frames = 0;
  globalThis.requestAnimationFrame = next => {if (++frames === 2) canvas.clientWidth = 260; queueMicrotask(next);};
  Object.assign(scene, {closed: false, displays: [null, {setCapture: width => sizes.push(width)}],
    feed: {canvas, resolutionScale: 1, forceResize() {}},
    cameraCanvas() {canvas.width = canvas.clientWidth * 5; canvas.height = 720; return canvas;}});
  try {
    assert.deepEqual(await scene.photograph({}, false), {blob: {size: 1300}, width: 1300, height: 720});
    assert.equal(frames, 2);
    assert.deepEqual(sizes, [1280, undefined], 'the picture of the window is small again');
  } finally {
    globalThis.requestAnimationFrame = kept;
  }
});

// ---- the room of 2026-12-30: one bar, one strip, one weather card, one panel (docs of the strip: shell/flight_strip.js)
const flying = {phase: 'flying', altitude_m: 60, grounded: false, heading_deg: 35, battery_pct: 90, north_mps: 0, east_mps: 0, north_m: 0, east_m: 0, time_s: 20, gimbal_deg: 0, paused: false, mission: {index: 0}};
const online = (s, state) => {
  const sent = [];
  s.socket = {readyState: s.window.WebSocket.OPEN, send: text => sent.push(JSON.parse(text)), close() {}};
  s.padReady = true; s.state = state; s.paintMinimap = () => {};
  return sent;
};
const press = (s, code, more = {}) => {let taken = false; s.keydown({code, key: '', target: s.panel.map, preventDefault() {taken = true;}, stopPropagation() {}, ...more}); return taken;};
const stripOf = s => {s.paintStrip(); return s.stripView;};
const words = s => stripOf(s).word?.text ?? null;
// A flight server that says what it is told to.
function server(s) {
  const sockets = [];
  s.window.location = {href: 'http://127.0.0.1:8766/'};
  s.window.WebSocket = class {static OPEN = 1; constructor(url) {this.url = String(url); this.readyState = 1; this.sent = []; sockets.push(this);} send(text) {this.sent.push(JSON.parse(text));} close() {}};
  s.events ??= new AbortController();
  s.scene = {selectModel() {}, clearFlight() {}, setScenario() {}, setWaypoint() {}, setWind() {}, setView() {}, setMarks() {}, beginGate() {}, reducedMotion: true};
  s.padReady = true; s.active = true; s.paintMinimap = () => {};
  return {sockets, told: message => sockets.at(-1).onmessage({data: JSON.stringify(message)})};
}
const wind = {speed_mps: 0, from_deg: 0}, sample = more => ({type: 'state', frame: 1, state: {...flying, phase: 'ready', grounded: true, altitude_m: 0, time_s: 1, wind, wind_target: wind, ...more}});

test('the strip reads height, speed, heading and battery: over the ground, never over the take-off point alone', () => {
  const {s} = studio({touch: true});
  s.config.site.range_m = 220;
  const state = {...flying, altitude_m: 63.3, distance_m: 1800};
  const height = more => {s.state = {...state, ...more}; const {reads} = stripOf(s); return [reads.list[0].label, reads.values.height.text, reads.values.height.level ?? null];};
  assert.deepEqual(height({terrain_rise_m: 58}), ['지면 근접', '5.3', 'critical']);
  assert.deepEqual(height({terrain_rise_m: 20}), ['고도', '43.3', null]);
  assert.equal(height({terrain_rise_m: null})[1], '63.3');
  assert.equal(Number(height({terrain_rise_m: -18, grounded: true})[1]), 0);
  assert.deepEqual(s.stripView.reads.list.map(item => item.label), ['고도', '속도', '방향', '배터리']);
  s.state = {...state, battery_pct: 8};
  assert.equal(stripOf(s).reads.values.battery.level, 'critical');
  s.destroy();
});

test('the bar names the page, the way back and the tools once, and the strip has one blue step', () => {
  for (const family of ['multirotor', 'conventional', 'vdt']) {
    const said = {}, {s, tools} = studio({family});
    assert.equal(s.root.querySelector('.drs-bar'), null, family);
    const names = tools.querySelectorAll('button').map(node => node.getAttribute('aria-label') ?? node.textContent);
    for (const [index, name] of ['시점', '표시', '촬영', '비행 정보'].entries()) assert.match(names[index], new RegExp(name), family);
    assert.equal(names.length, 5, names.join());
    online(s, flying);
    const {next, steps, end} = stripOf(s);
    assert.ok(end);
    assert.deepEqual([next?.label ?? null, steps.length <= 2], [{conventional: null, multirotor: '착륙', vdt: '순항 전환'}[family], true]);
    s.destroy();
    assert.equal(tools.querySelectorAll('button').length, 0, 'leaving takes its tools out of the bar');
  }
});

test('Home rests an idle flight preview and wakes the same scene on the first refresh', () => {
  let covered = true, next;
  const events = [];
  const s = Object.assign(Object.create(DroneStudio.prototype), {
    active: true, padReady: true, frame: {coveredByHome: () => covered}, document: {hidden: false},
    keyboard: {flushDueSticks: () => events.push('input')}, sound: {setHidden: hidden => events.push(hidden)},
    window: {requestAnimationFrame: callback => { next = callback; }},
    pace: {due() { events.push('tick'); return false; }, restart: () => events.push('wake')},
    scene: {monitor: {due: time => events.push(time)}}, sight: {}, media: {}
  });
  s.draw(1200);
  next(1233);
  next(1266);
  assert.deepEqual(events, [true], 'one audio suspension and no preview work');
  covered = false;
  next(4500);
  assert.deepEqual(events, [true,false,'wake',4500,'input','tick']);
  covered = true;
  s.document.hidden = true;
  next(4700);
  covered = false;
  next(5000);
  assert.deepEqual(events.slice(-6), [true,true,'wake',5000,'input','tick'], 'the hidden tab stays silent');
});

test('a live flight behind Home continues input and timeline sampling without rendering', () => {
  const events = [], state = {paused: false}, socket = {};
  const s = Object.assign(Object.create(DroneStudio.prototype), {
    active: true, padReady: true, frame: {coveredByHome: () => true}, state, socket, media: {}, sight: {}, scene: {},
    keyboard: {flushDueSticks: () => events.push('input')}, timeline: {sample(t) { events.push(t); return state; }},
    pace: {due: t => t !== 25}, window: {requestAnimationFrame: () => events.push('next')},
    sound: {setHidden: hidden => events.push(hidden)}
  });
  for (const t of [10,25,44]) s.draw(t);
  assert.deepEqual(events, [true,'input',10,'next','input','next','input',44,'next']);
  assert.equal(s.socket, socket);
  assert.equal(s.state, state);
});

test('Home cannot interrupt opening a flight, its loading or a recording', () => {
  for (const extra of [{padReady: false}, {prepared: {test: {}}}, {togetherLink: {}}, {socket: {}},
    {capturing: true}, {scene: {preparing: true}}, {scene: {transition: {}}}, {swap: {}},
    {startAwaited: true}, {enteringTerminal: true}, {media: {recorder: {}}}, {sight: {recorder: {}}},
    {frame: null}, {scene: {displays: [{result: {status: 'sampling'}}]}}]) {
    const events = [];
    const s = Object.assign(Object.create(DroneStudio.prototype), {
      active: true, padReady: true, frame: {coveredByHome: () => true}, media: {}, sight: {}, scene: {},
      keyboard: {flushDueSticks: () => events.push('input')}, window: {requestAnimationFrame: () => events.push('next')},
      pace: {due() { events.push('tick'); return false; }}, ...extra
    });
    s.draw(1234);
    assert.deepEqual(events, ['input','tick','next'], JSON.stringify(extra));
  }
});

test('a paused handheld redraws at most ten times per second and responds on the next input frame', () => {
  const cadence = [], side = {isOpen: false};
  const s = Object.assign(Object.create(DroneStudio.prototype), {state: {paused: true}, lastViewInput: 0, side, small: {kind: null},
    view: 'chase', scene: {monitor: {due: t => cadence.push(t)}, displays: [{profile: {touch: true}}]}});
  const draw = t => s.pausedViewDue(t, s.state, false);
  assert.ok(draw(1190));
  assert.equal(draw(1230), false); assert.equal(draw(1280), false); assert.ok(draw(1290));
  s.lastViewInput = 1295; assert.ok(draw(1300)); assert.equal(s.restingView, false);
  assert.ok(draw(3000)); assert.ok(s.pausedViewDue(3010, s.state, true));
  s.state.paused = false; assert.ok(draw(7000)); assert.ok(draw(7010));
  s.scene.displays[0].profile.touch = false; s.state.paused = true; assert.ok(draw(9000)); assert.ok(draw(9010));
});

test('the touch circles yield to the panel, to an automatic mission and to a pause, then wait for a fresh touch', () => {
  const {s} = studio({family: 'vdt', touch: true});
  assert.equal(s.sticks, undefined);
  online(s, {...flying, altitude_m: 25, mission: {test_phase: 'manual'}});
  const sent = [];
  s.send = packet => packet.input && sent.push(packet.input);
  s.syncPilot();
  const push = () => {
    const {disc} = s.sticks.pads[0];
    disc.getBoundingClientRect = () => ({left: 0, top: 0, width: 100, height: 100});
    disc.setPointerCapture = () => {};
    disc.onpointerdown({button: 0, pointerId: 3, clientX: 50, clientY: 10, preventDefault() {}, stopPropagation() {}});
    assert.equal(sent.at(-1).climb, 1);
  };
  push();
  for (const mode of [{paused: true}, {mission: {test_phase: 'route_cruise'}}]) {
    const manual = s.state;
    s.state = {...manual, ...mode}; s.syncPilot();
    assert.equal(s.sticks.enabled, false);
    assert.equal(sent.at(-1).climb, 0);
    s.state = manual; s.syncPilot();
    assert.equal(sent.at(-1).climb, 0);
    push();
  }
  s.toggleTouch();
  assert.ok(s.panel.touchFlight.hidden);
  assert.equal(sent.at(-1).climb, 0);
  s.destroy();
});

test('the number keys take the views, Escape leaves the seat, and each view has a lens of its own', () => {
  const {s} = studio({family: 'vdt'}), lens = [];
  s.scene = {reducedMotion: true, setView() {}, setMarks() {}, setGroundFov: value => lens.push(value), pilotHead: new PilotHead(10), chaseOrbit: new ChaseOrbit({span_m: 10}, {vdt: true})};
  press(s, 'Digit1'); assert.equal(s.view, 'pilot');
  press(s, 'Escape'); assert.equal(s.view, 'chase');
  press(s, 'Digit1');
  const wheel = (deltaY, ctrlKey = false, target = s.panel.map) => {let taken = false; s.wheel({deltaY, ctrlKey, target, preventDefault() {taken = true;}}); return taken;};
  assert.ok(wheel(-100)); assert.equal(s.scene.pilotFov, 98);
  press(s, 'Digit4');
  assert.equal(wheel(-100, true), false);
  assert.ok(wheel(-100)); assert.equal(lens.at(-1), 85);
  press(s, 'Digit2'); assert.equal(wheel(100), false);
  const labels = s.viewList().filter(row => row.checked !== undefined).slice(0, 5).map(row => row.label);
  assert.deepEqual(labels, ['조종석', '추적', '기체 카메라', '지상', '상공']);
  const drone = studio().s;
  press(drone, 'Digit1'); assert.equal(drone.view, 'chase', 'a drone has no seat, and the others keep their numbers');
  press(drone, 'Digit5'); assert.equal(drone.view, 'top');
  s.scene = drone.scene = null; s.destroy(); drone.destroy();
});

test('keys fly at a focused button, Space is always the next step, and editors keep their own keys', () => {
  const {s} = studio({family: 'vdt'});
  online(s, flying);
  const sent = [], button = {closest: () => null, matches: selector => selector === 'button'};
  s.send = packet => packet.input && sent.push(packet.input);
  s.syncPilot();
  for (const [code, climb] of [['KeyW', 1], ['KeyS', -1], ['KeyZ', 1], ['KeyX', -1]]) {
    assert.ok(press(s, code, {target: button}), code); assert.equal(sent.at(-1).climb, climb, code);
    s.releaseKeys(); assert.equal(sent.at(-1).climb, 0);
  }
  assert.ok(press(s, 'ArrowDown', {target: button})); assert.equal(sent.at(-1).forward, -1); s.releaseKeys();
  const asked = []; s.action = (...args) => asked.push(args); s.paintStrip();
  assert.ok(press(s, 'Space', {target: button}));
  assert.deepEqual(asked, [['cruise', true]]);
  assert.equal(press(s, 'KeyW', {target: button, ctrlKey: true}), false);
  assert.equal(press(s, 'KeyW', {target: {closest: () => true}}), false);
  s.document.querySelector = selector => selector.startsWith('dialog') ? {open: true} : null;
  assert.equal(press(s, 'KeyW', {target: button}), false);
  s.socket = s.state = null; s.destroy();
});

test('A and Q, D and E turn every aircraft; on the wing W and S are the speed', () => {
  for (const family of ['conventional', 'multirotor', 'vdt']) {
    const {s} = studio({family}), inputs = [];
    online(s, {...flying, cruise_requested: family !== 'conventional'});
    s.send = packet => packet.input && inputs.push(packet.input);
    s.syncPilot();
    for (const [code, sign] of [['KeyA', -1], ['KeyQ', -1], ['KeyD', 1], ['KeyE', 1]]) {
      s.keyboard.press(code); assert.deepEqual(inputs.at(-1), {forward: 0, right: 0, climb: 0, yaw: sign}, family + code);
      s.releaseKeys(); assert.deepEqual(inputs.at(-1), {forward: 0, right: 0, climb: 0, yaw: 0});
    }
    s.keyboard.press('KeyW'); assert.equal(inputs.at(-1).forward, 1, family);
    s.socket = s.state = null; s.destroy();
  }
});

test('a held key follows a change to cruise and back before the server has answered', () => {
  const {s} = studio({family: 'vdt'}), sent = [];
  online(s, {...flying, altitude_m: 15, cruise_requested: false, mission: {test_phase: 'idle'}});
  s.send = message => sent.push(message);
  s.syncPilot();
  s.keyboard.press('KeyW', 41);
  s.toggleCruise();
  assert.deepEqual(sent.slice(-2), [{type: 'action', action: 'cruise', value: true}, {type: 'input', input: {forward: 1, right: 0, climb: 0, yaw: 0}}]);
  s.syncPilot();
  s.toggleCruise();
  s.state = {...s.state, cruise_requested: true}; s.syncPilot();
  assert.deepEqual(sent.slice(-2), [{type: 'action', action: 'cruise', value: false}, {type: 'input', input: {forward: 0, right: 0, climb: 1, yaw: 0}}]);
  s.state = {...s.state, cruise_requested: false}; s.syncPilot();
  assert.equal(s.pendingCruise, undefined);
  s.socket = s.state = null; s.destroy();
});

test('the step T names what it does and why it cannot be pressed yet', () => {
  const {s} = studio({family: 'vdt'});
  const cruise = more => {online(s, {...flying, flight_regime: 'hover', vdt: {tilt_from_vertical_deg: [0, 0]}, ...more}); s.syncPilot(); const {next, steps} = stripOf(s); return [next, ...steps].find(step => step.id === 'cruise');};
  assert.deepEqual([cruise({altitude_m: 2}).disabled, cruise({altitude_m: 2}).reason], [true, '고도 4 m부터']);
  assert.deepEqual([cruise({altitude_m: 8}).label, cruise({altitude_m: 8}).disabled], ['순항 전환', undefined]);
  // Blue goes the way of the flight: 이륙, 순항 전환, 착륙 전환, 착륙.
  const blue = more => {cruise(more); return stripOf(s).next.label;};
  assert.deepEqual([blue({altitude_m: 2}), blue({altitude_m: 8}), blue({altitude_m: 8, cruise_requested: true})], ['착륙', '순항 전환', '착륙 전환']);
  s.trip = {airborne: true, wing: true}; assert.equal(blue({altitude_m: 8}), '착륙'); s.trip = null;
  assert.equal(cruise({altitude_m: 8, cruise_requested: true}).label, '착륙 전환');
  assert.equal(cruise({grounded: true, phase: 'ready'}).reason, '이륙 뒤 가능');
  s.state = {...flying, flight_regime: 'transition_to_cruise', vdt: {tilt_from_vertical_deg: [40, 40]}};
  assert.match(words(s), /40°/);
  s.socket = s.state = null; s.destroy();
});

test('an automatic mission is taken back by hand with the step beside it', () => {
  const {s} = studio({family: 'vdt'}), sent = online(s, {...flying, altitude_m: 30, mission: {test_phase: 'route_cruise'}, cruise_requested: true});
  s.syncPilot();
  assert.equal(s.canPilot, false);
  s.toggleCruise();
  assert.equal(sent.length, 0);
  assert.equal(stripOf(s).steps.find(step => step.id === 'return').label, '수동 전환');
  s.returnOrManual();
  assert.equal(sent.at(-1).action, 'cancel_assist');
  s.state = {...s.state, mission: {test_phase: 'manual'}};
  assert.equal(s.canPilot, true);
  s.socket = s.state = null; s.destroy();
});

test('the runway step says why the roll may not begin and is never sent while it may not', () => {
  const {s} = studio({family: 'conventional'}), sent = [];
  s.config.site.runway = {length_m: 160};
  s.action = id => sent.push(id);
  const show = changes => {online(s, {...flying, phase: 'ready', grounded: true, on_runway: true, along_runway_m: 137.43, altitude_m: 0, ...changes}); s.syncPilot(); return stripOf(s).next;};
  for (const [block, why] of [['short_runway', /활주로 부족/], ['battery', /배터리/], ['heading', /활주로 방향/], ['off_runway', /활주로 밖/]]) {
    const step = show({departure_assist_block: block});
    assert.ok(step.disabled && why.test(step.reason), block);
    s.takeoffOrLand(); press(s, 'Space');
    assert.equal(sent.length, 0);
  }
  assert.deepEqual([show({along_runway_m: 0}).label, s.stripView.next.disabled], ['활주', false]);
  press(s, 'Space');
  assert.equal(show({grounded: false, phase: 'flying', departure_assist: true}).label, '직접 조종');
  press(s, 'Space');
  assert.deepEqual(sent, ['takeoff', 'cancel_assist']);
  s.socket = s.state = null; s.destroy();
});

test('from its stand the one next step goes through the whole procedure, and Space lifts off only on the FATO', () => {
  const {s} = studio({family: 'vdt'}), sent = [];
  s.manualVdt = true; s.passengers = 2;
  s.config.site.manual_gate = {gate: 'G5', fato: 'F1', seats: 4, north_m: 17, east_m: -41, heading_deg: 113};
  s.model.passenger_seats = 4;
  assert.equal(s.pose(0).east_m, -41);
  s.passengers = 0;
  assert.equal(s.pose(0).east_m, 0, 'without passengers it stands on the FATO');
  s.passengers = 2;
  s.action = (...args) => sent.push(args);
  const at = (stage, more = {}) => {
    const {drive, carrier, ...rest} = more;
    online(s, {...flying, phase: 'ready', grounded: true, altitude_m: 0, time_s: 0, heading_deg: 113, ...rest,
      ground_service: {stage, gate: 'G5', fato: 'F1', charger: 'C5', passengers: 2, on_board: 0, start_s: 0, duration_s: 0, ...(drive ? {drive} : {}), ...(carrier ? {carrier} : {})}});
    return stripOf(s);
  };
  let view = at('gate');
  assert.deepEqual([view.word.text, view.next.label], ['주기장 G5 대기', '승객 탑승']);
  s.takeoffOrLand(); assert.deepEqual(sent, []);
  press(s, 'Space'); assert.deepEqual(sent.pop(), ['ground', 'board']);
  assert.equal(at('boarded', {paused: true}).next.disabled, true);
  const drive = {bearing_deg: 113, remaining_m: 34.5, speed_mps: 1.2, can_dock: false};
  view = at('taxi_out', {drive});
  assert.match(view.word.text, /F1까지 3[45] m/);
  assert.ok(s.canPilot && s.pilotGuide === 'taxi' && view.next.disabled);
  assert.match(at('taxi_out', {drive: {...drive, remaining_m: 4.5, dock_radius_m: 6.64}}).word.text, /조종 놓고 정지/);
  press(s, 'Space'); assert.deepEqual(sent, []);
  assert.equal(at('taxi_out', {drive: {...drive, remaining_m: 4.5, dock_radius_m: 6.64, speed_mps: 0, can_dock: true}}).next.label, '이륙');
  press(s, 'Space'); assert.deepEqual(sent.pop(), ['takeoff']);
  assert.equal(at('taxi_out', {drive: {...drive, speed_mps: 0, can_dock: true}}).next.label, '위치 확정', 'an older server needs the parking first');
  for (const [stage, action] of [['arrival', 'taxi_in'], ['unload', 'alight'], ['service', 'charge']]) {
    assert.equal(at(stage).next.disabled, false, stage);
    press(s, 'Space'); assert.deepEqual(sent.pop(), ['ground', action]);
  }
  s.socket = s.state = null; s.destroy();
});

test('the flight begins by itself once the picture stands, and only then', () => {
  const {s} = studio({practice: true}), {sockets} = server(s);
  s.selectModel('joby_s4');
  s.padReady = false;
  s.begin({modelId: 'joby_s4', name: 'Joby S4', passengers: 0});
  assert.equal(sockets.length, 0);
  assert.equal(stripOf(s).next.disabled, true);
  s.padReady = true;
  s.begin({modelId: 'joby_s4', name: 'Joby S4', passengers: 0});
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'ws://127.0.0.1:8766/api/v1/drone/flight');
  s.begin(); assert.equal(sockets.length, 1, 'once');
  assert.equal(s.craftName, 'Joby S4');
  s.scene = null; s.destroy();
});

test('an end, a landing and a collision each show the result, and the flight is kept once for the records', () => {
  for (const end of ['landed', 'crashed', 'left']) {
    const {s} = studio(), {told} = server(s);
    s.begin({modelId: 'camera', name: '촬영용 쿼드', site: 'field'});
    told({type: 'ready', run_id: 'one'});
    told(sample({}));
    told(sample({phase: 'flying', grounded: false, altitude_m: 9, time_s: 10}));
    told(sample({phase: 'flying', grounded: false, altitude_m: 9, time_s: 40, north_m: 300, battery_pct: 71}));
    if (end === 'landed') told(sample({time_s: 45, battery_pct: 70, north_m: 300}));
    else if (end === 'crashed') told(sample({phase: 'collision', time_s: 45, grounded: false, altitude_m: 8, north_m: 300}));
    else s.finish();
    const view = stripOf(s);
    assert.ok(view.result, end);
    assert.deepEqual(view.reads.list.map(item => item.label), ['비행 시간', '비행 거리', '남은 배터리']);
    assert.equal(view.next.label, '다시 비행');
    assert.ok(view.steps.some(step => step.label === '비행 기록'));
    if (end === 'crashed') assert.match(view.word.text, /충돌/);
    if (end === 'landed') assert.match(view.word.text, /착륙 완료/);
    s.finish();
    const kept = JSON.parse(s.window.localStorage.getItem('aerodt.flights.v1'));
    assert.deepEqual([kept.length, kept[0].end, kept[0].modelId, kept[0].from, kept[0].way], [1, end, 'camera', 'field', 'free'], end);
    assert.ok(kept[0].seconds >= 25 && kept[0].metres > 200);
    s.scene = null; s.destroy();
  }
});

test('losing the flight map or aircraft camera during a flight releases the pilot and pauses only once', () => {
  for (const layer of ['map','feed']) {
    const {s} = studio();
    s.activate();
    const sent = online(s, {...flying, paused:false});
    const a = s.scene[layer].canvas, b = s.scene[layer === 'map' ? 'feed' : 'map'].canvas;
    const loss = new Event('webglcontextlost', {cancelable:true});
    a.dispatchEvent(loss);
    assert.ok(loss.defaultPrevented);
    b.dispatchEvent(new Event('webglcontextlost'));
    assert.equal(s.canPilot, false);
    assert.equal(s.panel.stage.hidden, true);
    assert.equal(s.graphicsNotice.getAttribute('role'), 'alert');
    assert.equal(sent.filter(packet => packet.action === 'pause').length, 1);
    const count = sent.length;
    a.dispatchEvent(new Event('webglcontextrestored'));
    s.state = {...flying,paused:true};
    press(s,'KeyP');
    s.togglePause();
    s.action('takeoff');
    s.send({type:'keys'});
    s.draw(1234);
    assert.equal(sent.length, count);
    s.deactivate();
    assert.equal(s.panel.stage.hidden, false);
    s.activate();
    a.dispatchEvent(new Event('webglcontextlost'));
    assert.ok(!s.graphicsLost, 'an old canvas cannot stop a new flight');
    s.destroy();
  }
});

test('the last queued draw checks each WebGL context and reports unrelated errors unchanged', () => {
  for (const cause of ['map', 'feed', 'during', 'unrelated']) {
    const {s} = studio();
    s.activate();
    const sent = online(s, {...flying,paused:false});
    let count = 0, failed = false;
    s.lastHud = 1234;
    s.pace.due = () => true;
    s.pose = () => s.state;
    s.placePicture = () => {};
    const error = Error('render failure');
    for (const layer of ['map','feed']) {
      const gl = {isContextLost: () => cause === layer || failed};
      s.scene[layer].scene = {context:{_gl:gl}};
      s.scene[layer].canvas.getContext = () => gl;
    }
    s.scene.mapGate = {observe() {}};
    s.scene.render = () => {count++; failed = cause === 'during'; throw error;};
    if (cause === 'unrelated') {
      assert.throws(() => s.draw(1234), err => err === error);
      assert.ok(!s.graphicsLost);
    } else {
      s.draw(1234);
      assert.equal(count, cause === 'during' ? 1 : 0);
      assert.equal(sent.filter(q => q.action === 'pause').length, 1);
      assert.ok(s.graphicsLost);
    }
    s.destroy();
  }
});

test('a graphics loss cancels a connecting flight before its first state', () => {
  const {s} = studio();
  s.activate();
  let closed = 0;
  s.socket = {readyState: 0, close() {closed++;}};
  s.state = null;
  s.scene.map.canvas.dispatchEvent(new Event('webglcontextlost'));
  assert.equal(s.socket, null);
  assert.equal(closed, 1);
  assert.equal(s.canPilot, false);
  s.destroy();
  assert.equal(closed, 1);
});

test('a lost picture does not toggle an existing or pending pause back to flight', () => {
  for (const paused of [true,false]) {
    const {s} = studio();
    s.activate();
    const sent = online(s, {...flying,paused});
    if (!paused) s.togglePause();
    s.scene.map.canvas.dispatchEvent(new Event('webglcontextlost'));
    assert.ok(s.graphicsLost);
    assert.equal(sent.filter(q=>q.action==='pause').length, paused ? 0 : 1);
    s.destroy();
  }
});

test('a lost picture while preparing cannot arm the room or begin a flight', async () => {
  const {s} = studio();
  s.activate(); s.padReady = false;
  let begin = 0;
  s.begin = () => {begin++;};
  s.startAwaited = true;
  s.scene.prepare = async () => s.scene.map.canvas.dispatchEvent(new Event('webglcontextlost'));
  await assert.rejects(s.prepare(), error => /3D/.test(error.uiHint));
  assert.equal(begin, 0);
  assert.equal(s.padReady, false);
  s.destroy();
});

test('leaving a flight by hand in the air pauses it and asks; staying lets it go on', () => {
  const {s} = studio(), sent = online(s, flying);
  s.active = true; s.events = new AbortController();
  assert.equal(s.leaveQuestion(), null, 'nothing has flown yet');
  s.trip = {airborne: true, time_s: 9, distance_m: 5};
  const question = s.leaveQuestion();
  assert.deepEqual([question.action, question.cancel, sent.at(-1).action], ['비행 종료', '취소', 'pause']);
  s.state = {...flying, paused: true};
  question.stay();
  assert.equal(sent.filter(message => message.action === 'pause').length, 2);
  s.state = {...flying, grounded: true};
  assert.equal(s.leaveQuestion(), null, 'on the ground nobody is asked');
  s.socket = s.state = s.trip = null; s.destroy();
});

test('a flight opens behind the aircraft, and a view chosen in flight is the first of the next one', () => {
  const {s} = studio({practice: true});
  s.selectModel('joby_s4');
  s.scene = {setView() {}, setMarks() {}, reducedMotion: true, hasCabin: true};
  online(s, {...flying, phase: 'ready', grounded: true});
  s.showFirstView(); assert.equal(s.view, 'chase');
  s.chooseView('pilot'); s.chooseView('chase'); s.chooseView('pilot');
  s.view = 'chase';
  s.scene.hasCabin = false;
  s.showFirstView(); assert.equal(s.view, 'chase', 'the cabin is on its way');
  s.cabinReady(); assert.equal(s.view, 'pilot');
  s.selectModel('camera');
  s.showFirstView(); assert.equal(s.view, 'chase', 'a drone has no seat');
  s.socket = s.state = s.scene = null; s.destroy();
});

test('the weather card says the wind that is flown in, and a wind chosen in flight is sent at once and once', () => {
  const {s} = studio({family: 'multirotor'}); s.openWeather();
  const card = s.panel.conditions, start = {speed_mps: 3, from_deg: 270};
  s.paintWeather(null);
  assert.match(card.textContent, /비행에 적용.*서풍 3\.0 m\/s/);
  s.paintWeather({wind: {speed_mps: 7.42, from_deg: 45, ned_mps: [-5, -5, -1.5]}});
  assert.match(card.textContent, /북동풍 7\.4 m\/s.*1\.5/);
  s.paintWeather({wind: {speed_mps: 0, from_deg: 0}});
  assert.match(card.textContent, /무풍/);
  assert.equal(s.windSetting().speed_mps, 3);
  const sent = online(s, {...flying, live_wind: true, wind: start});
  s.paintWeather(s.state);
  const timers = []; s.window.setTimeout = run => {timers.push(run); return timers.length;};
  s.windEditor.strengths[2].click();
  timers.splice(0).forEach(run => run());
  assert.deepEqual(sent.filter(message => message.action === 'wind').map(message => message.value.speed_mps), [6]);
  assert.match(card.textContent, /서풍 3\.0/, 'only a reading changes the card');
  s.socket = s.state = null; s.destroy();
});

test('an air taxi that waits of its own accord says why, once; a take-off pressed twice is asked for once', () => {
  const {s} = studio({practice: true}), {sockets, told} = server(s);
  s.begin({modelId: 'camera'});
  told({type: 'ready', run_id: 'one'}); told(sample({}));
  const actions = () => sockets[0].sent.filter(message => message.type === 'action').map(message => message.action);
  s.takeoffOrLand(); told(sample({time_s: 1.1})); s.takeoffOrLand();
  assert.deepEqual(actions(), ['takeoff']);
  told(sample({time_s: 2.2})); s.takeoffOrLand();
  assert.deepEqual(actions(), ['takeoff', 'takeoff'], 'it still stands: asked again');
  for (const [why, said] of [['high_ground', /높은 지면, 착륙 불가/], ['way_home', /직선 복귀 고도/], ['closed_ahead', /전방 지형/]]) {
    told(sample({phase: 'flying', grounded: false, time_s: 60})); s.notice = null;
    told(sample({phase: 'flying', grounded: false, time_s: 61, stays_for: why}));
    assert.match(s.notice?.text ?? '', said); s.notice = null;
    told(sample({phase: 'flying', grounded: false, time_s: 62, stays_for: why}));
    assert.equal(s.notice, null, why + ': said once');
  }
  told({type: 'notice', message: "'NoneType' object is not subscriptable"});
  assert.equal(s.notice.text, '조종 요청 처리 실패', 'a raw exception is one short line');
  s.scene = null; s.destroy();
});

test('the keys of a first flight go as they are used and stay away once closed', async () => {
  const {KeyHints} = await import(new URL('solutions/aam/flight_simulation/ui/key_hints.js', repo).href);
  const {document, window} = page(), stage = new Element('div'), storage = window.localStorage, marks = [['up', 'down', 'turn-left', 'turn-right'], ['up', 'down', 'left', 'right']];
  const make = () => new KeyHints(document, stage, {say: ko => ko, storage});
  const hints = make();
  hints.show(true, marks);
  assert.deepEqual(stage.querySelectorAll('kbd').map(node => node.textContent), ['W', 'S', 'A', 'D', '↑', '↓', '←', '→']);
  for (const code of ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft']) hints.used(code);
  assert.equal(stage.children.length, 1);
  hints.used('ArrowRight');
  assert.equal(stage.children.length, 0);
  make(); assert.equal(stage.children.length, 0, 'known from now on');
});

test('the credits stand in the frame\'s 출처 while the page is in sight, and nothing of them on the field', () => {
  const {s, events} = studio(), made = scenes.length;
  s.activate();
  assert.equal(scenes.length, made + 1);
  const shown = events.at(-1);
  assert.deepEqual([shown.owner, shown.shown, shown.ion, shown.lines.length], ['drone_flight', true, true, 2]);
  assert.deepEqual(shown.nodes, [s.panel.mapCredits]);
  s.chooseView('fpv');
  assert.deepEqual(events.at(-1).nodes, [s.panel.feedCredits], 'the onboard view credits its own picture');
  s.deactivate();
  assert.deepEqual(events.at(-1), {owner: 'drone_flight', shown: false});
  assert.equal(scenes.at(-1).destroyed, 1);
  s.destroy();
});

test('what a collision ended stays ended while the aircraft hangs where it struck', () => {
  const room = Object.assign(Object.create(DroneStudio.prototype), {trip: null, result: null});
  const at = (time_s, north_m, phase = 'flying') => ({time_s, north_m, east_m: 0, altitude_m: 5, battery_pct: 90, grounded: false, phase});
  room.followTrip(at(1, 0), null); room.followTrip(at(2, 10), at(1, 0));
  const result = room.result = {word: 'struck'};
  room.followTrip(at(3, 12, 'collision'), at(2, 10));
  assert.equal(room.result, result);
  assert.equal(room.trip.distance_m, 10, 'nothing is flown after it');
});

// DroneSim in the studio frame (DESIGN.md "바깥과 안", 2026-11-23): the flight fills the page, where it is and which
// view stand in the frame's one bar with the view's own tools at its end, the flight, the onboard camera and the
// naked-eye sight float as panels, and the credits leave the field for the frame's 출처.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import {FakeElement} from './fake_dom.mjs';
import {PilotHead} from '../../../visualization/web/cockpit_camera.js';
import {ChaseOrbit} from '../../../visualization/web/drone_view_angle.js';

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
        constructor(C, options) {this.options = options; this.views = []; this.reducedMotion = true; this.sight = null; this.destroyed = 0; globalThis.__droneScenes.push(this);}
        selectModel() {} setScenario() {} setWaypoint() {} setLook() {} setWind() {} setGroundFov() {} useTexturedBuildings() {} clearFlight() {}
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
const {insideFootprint} = await import(new URL('visualization/web/vertiport_layer.js', repo).href);
const {HOST_RETRY_MS} = await import(new URL('visualization/web/deck_host_buildings.js', repo).href);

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

test('VDT advances facility loading only for the rendered views and waits for their visible textures', () => {
  const calls = [];
  const ports = Object.assign(Object.create(SiteVertiports.prototype), {layers:[0,1].map(index => ({
    tickFacilityDetail:(now, frame) => calls.push([index, now, frame]),
    facilityDetail:{pendingVisible:1},
  }))});
  ports.drawFacilities(0, 45);
  assert.deepEqual(calls, [[0,45,45]]);
  assert.equal(ports.facilitiesReady(false), false);
  ports.layers[0].facilityDetail.pendingVisible = 0;
  assert.equal(ports.facilitiesReady(false), true);
  assert.equal(ports.facilitiesReady(true), false);
  ports.drawFacilities(1, 60);
  ports.layers[1].facilityDetail.pendingVisible = 0;
  assert.equal(ports.facilitiesReady(true), true);
  assert.deepEqual(calls.at(-1), [1,60,60]);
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

test('VDT removes host buildings from both photo views, including a tileset that arrives after the outlines', async t => {
  const latitude = 37.515, origin = 127.075, destination = 127.025, marker = 127.045;
  const layout = longitude => ({frame: {longitude, latitude}, platform: {corners_m: [[-20,-20],[20,-20],[20,20],[-20,20]]}});
  const building = (id, lon, half) => ({id, height_m: 20, rings: [{outer: [
    [lon-half,latitude-half], [lon+half,latitude-half], [lon+half,latitude+half], [lon-half,latitude+half], [lon-half,latitude-half],
  ]}]});
  const cells = [], release = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async url => {
    cells.push(url);
    await release.promise;
    const buildings = url.includes('/12707/') ? [building('stadium', origin, .0007), building('neighbour', origin+.002, .0002)] : [];
    return {ok: true, json: async () => ({buildings})};
  });
  const C = {
    Cartesian3: {fromDegrees: (x, y) => ({x, y})},
    ClippingPolygon: class {constructor({positions}) {this.positions = positions;}},
    ClippingPolygonCollection: class {static isSupported() {return true;} constructor({polygons}) {this.polygons = polygons;}},
  };
  const ports = Object.assign(Object.create(SiteVertiports.prototype), {C, entities: [], layers: [], site: {vertiports: [
    {record: {layout: layout(origin)}}, {longitude: marker, latitude}, {record: {layout: layout(destination)}},
  ]}});
  t.after(() => ports.destroy());
  const tile = () => ({clippingPlanes: {length: 4}});
  const [map, feed] = [tile(), undefined].map(tileset => Object.assign(Object.create(DroneBuildings.prototype), {
    C, tileset, viewer: {scene: {requestRender() {}}}, setEnabled() {},
  }));
  const scene = Object.assign(Object.create(DroneScene.prototype), {vertiports: ports, buildings: [map, feed], lookRound() {}});
  scene.vdt = false;
  scene.useTexturedBuildings(true);
  scene.vdt = true;
  scene.useTexturedBuildings(false);
  assert.equal(cells.length, 0);
  scene.useTexturedBuildings(true);
  assert.equal(map.tileset.clippingPolygons.polygons.length, 2, 'both deck outlines apply before the building lookup finishes');
  assert.deepEqual(cells.sort(), ['/api/visualization/vworld/buildings/12702/3751','/api/visualization/vworld/buildings/12707/3751']);
  release.resolve();
  await new Promise(setImmediate);
  const rings = feed.deckFootprints;
  assert.equal(rings, map.tileset.aerodtClippedRings);
  assert.equal(rings.length, 3);
  assert(insideFootprint(rings, origin+.00068, latitude), 'stadium wall beyond the deck');
  assert(insideFootprint(rings, destination, latitude), 'destination deck on open ground');
  assert(!insideFootprint(rings, origin+.002, latitude), 'neighbouring building');
  assert(!insideFootprint(rings, marker, latitude), 'a site marked only by a pin');
  feed.tileset = tile();
  feed.setDeckFootprints(rings);
  assert.notEqual(feed.tileset.clippingPolygons, map.tileset.clippingPolygons);
  assert.equal(feed.tileset.clippingPlanes.length, 4);
  const collection = map.tileset.clippingPolygons;
  scene.useTexturedBuildings(false);
  scene.useTexturedBuildings(true);
  assert.equal(cells.length, 2);
  assert.equal(map.tileset.clippingPolygons, collection);
});

test('a failed building cell is retried and leaving VDT cancels the outstanding lookup', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const signals = [], late = Promise.withResolvers(), applied = [];
  t.mock.method(globalThis, 'fetch', async (_url, {signal}) => {
    signals.push(signal);
    if (signals.length === 1) throw new Error('cell unavailable');
    await late.promise;
    const outer = [[127.074,37.514],[127.076,37.514],[127.076,37.516],[127.074,37.516],[127.074,37.514]];
    return {ok: true, json: async () => ({buildings: [{id:'arena', rings:[{outer}]}]})};
  });
  const ports = Object.assign(Object.create(SiteVertiports.prototype), {
    C: {ClippingPolygon: class {}, ClippingPolygonCollection: {isSupported: () => true}},
    site: {vertiports: [{record: {layout: {frame: {longitude:127.075, latitude:37.515},
      platform: {corners_m:[[-20,-20],[20,-20],[20,20],[-20,20]]}}}}]},
    layers: [], entities: [],
  });
  ports.clearBuildings([{viewer: {scene: {}}, setDeckFootprints: rings => applied.push(rings.length)}]);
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

test('touch flight retains the current field sweep without filling both views with speculative zoom levels', () => {
  const gl=[{},{}], layers=gl.map(()=>Object.assign(Object.create(DroneBuildings.prototype),{tileset:{}}));
  const rounds=[];
  const scene=Object.assign(Object.create(DroneScene.prototype),{
    groundDetails:gl.map(globe=>({globe})),buildings:layers,groundFov:90,quality:'auto',
    displays:[{profile:{touch:true}}],surround:{restart:(angle,extra)=>rounds.push([angle,extra])},
  });
  scene.fitTileCaches();
  scene.lookRound();
  assert.deepEqual(rounds,[[90,[]]]);
  const small=layers.map(x=>x.cacheMiB);
  assert.ok(small[0]>small[1] && small[0]+small[1]<=512);
  assert.ok(gl[0].tileCacheSize>=600 && gl[0].tileCacheSize<1600 && gl[1].tileCacheSize<1000);
  for(const layer of layers) {
    assert.equal(layer.tileset.cacheBytes,layer.cacheMiB*1024**2);
    assert.equal(layer.tileset.maximumCacheOverflowBytes,layer.tileset.cacheBytes/4);
  }
  scene.quality='high';
  scene.fitTileCaches();
  assert.deepEqual(layers.map(x=>x.cacheMiB),[1280,640]);
  assert.deepEqual(gl.map(x=>x.tileCacheSize),[1600,1000]);
  scene.quality='auto';
  scene.displays[0].profile.touch=false;
  scene.fitTileCaches();
  assert.deepEqual(layers.map(x=>x.cacheMiB),[1280,640]);
  scene.displays[0].profile.touch=true;
  layers[1].tileset=null;
  scene.fitTileCaches();
  assert.equal(layers[1].cacheMiB,small[1], 'budget also applies before the async tileset arrives');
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

test('a covered desktop starts with more terrain time, touch and dual viewers keep their flight budget on entry',async()=>{
  for(const [touch,field,feed,expected] of [[false,true,false,3],[true,true,false,1],[false,false,false,1],[false,true,true,1]]){
    const scene=surfaceScene(()=>100),controller=new AbortController();
    Object.assign(scene,{terrain:true,flyingField:field,displays:[{profile:{touch}}],campuses:[]});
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

test('only repeated slow field frames raise the terrain allowance on a phone, with cleanup on cancellation',async t=>{
  let now=0,render,finished=0;
  const slow=[];
  t.mock.method(performance,'now',()=>now);
  const scene=surfaceScene(()=>100),controller=new AbortController();
  Object.assign(scene,{terrain:true,groundHeight:100,flyingField:true,view:'chase',displays:[{profile:{touch:true}}],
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
  const document = {createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), head: new Element('head'), hidden: false, activeElement: null,
    defaultView: {CustomEvent: globalThis.CustomEvent}, querySelector: () => null,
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
test('the drone HUD distinguishes ground clearance from takeoff height without editing the flight',()=>{
  const {s}=studio({touch:true});
  s.config.site.range_m=220;
  const moving=Object.freeze({phase:'flying',altitude_m:63.3,distance_m:1800,terrain_rise_m:58});
  s.paintFieldHeight(moving);
  assert.equal(s.panel.values.altitude.textContent,'5.3');
  assert.equal(s.panel.altitudeLabel.textContent,'지면 근접');
  assert.equal(s.panel.values.altitude.dataset.low,'true');
  s.paintFieldHeight({...moving,terrain_rise_m:20});
  assert.equal(s.panel.values.altitude.textContent,'43.3');
  assert.equal(s.panel.altitudeLabel.textContent,'지상고');
  s.paintFieldHeight({...moving,terrain_rise_m:null});
  assert.equal(s.panel.values.altitude.textContent,'63.3');
  assert.equal(s.panel.altitudeLabel.textContent,'상대 고도');
  s.paintFieldHeight({...moving,terrain_rise_m:-18,grounded:true});
  assert.equal(Number(s.panel.values.altitude.textContent),0);
});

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

test('the level launch pad blends to the surrounding terrain and each drone view has its own bounded city',()=>{
  const scene=Object.assign(Object.create(DroneScene.prototype),{flyingField:true,site:{range_m:220},groundRise:()=>20});
  const at=north_m=>scene.shownOn({north_m,east_m:0,altitude_m:1}).altitude_m;
  assert.deepEqual([at(0),at(220),at(235),at(250)],[1,1,10,20]);
  const eye={x:0,y:0,z:0},craft={x:12000,y:0,z:0};
  const Cartesian3=class {
    static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}
    static clone(a,b){return Object.assign(b,a);}
    static midpoint(a,b,c){c.x=(a.x+b.x)/2;}
  };
  const Matrix4=class {
    static inverseTransformation(){}
    static multiplyByPoint(_,p){return {x:p.x-eye.x,y:p.y-eye.y};}
    static multiply(){}
  };
  const planes={get:i=>planes[i]??={}};
  const buildings=Object.assign(Object.create(DroneBuildings.prototype),{C:{Cartesian3,Matrix4,Transforms:{eastNorthUpToFixedFrame(){}}},
    viewer:{camera:{positionWC:eye}},tileset:{clippingPlanes:planes},focus:()=>craft,center:{...eye},circle:{center:{}},
    followView:true,limit:1600,follow:1600,far:9000});
  for(const x of [0,5000,12000]){
    eye.x=x;buildings.followAircraft();
    assert.equal(buildings.circle.center.x,x);
    assert.equal(buildings.circle.range,1600);
    assert.deepEqual([0,1,2,3].map(i=>planes[i].distance),[9000,9000,9000,9000]);
  }
  buildings.photoBudgetM=850;
  buildings.followAircraft();assert.equal(buildings.circle.range,850);
  buildings.followAircraft(true);assert.equal(buildings.circle.range,1600,'recording keeps full detail');
  buildings.photoBudgetM=1100;
  buildings.followAircraft();assert.equal(buildings.circle.range,1100);
  assert.equal(planes[0].distance,9000,'the far skyline does not shrink');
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

test('a public drone field still draws the city at low quality, never on the small monitor',()=>{
  const layer=Object.assign(Object.create(DroneBuildings.prototype),{limit:1600,farMost:9000,followView:true});
  layer.setFarShare(0);
  assert.ok(layer.farNow()>3000&&layer.farNow()<4700);
  layer.asMonitor(true);assert.equal(layer.farNow(),0);
  layer.asMonitor(false);layer.setFarShare(1);assert.equal(layer.farNow(),9000);
  layer.followView=false;layer.setFarShare(0);assert.equal(layer.farNow(),0);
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
  const layer=Object.assign(Object.create(DroneBuildings.prototype),{C,viewer,limit:1600,enabled:true,followView:true,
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
    site:{ground:'terrain'},center:{x:0},tileset:{},enabled:true,small:true,limit:1600,followView:true,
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

test('a paused handheld redraws at most ten times per second and responds on the next input frame',()=>{
 const cadence=[];
 const s=Object.assign(Object.create(DroneStudio.prototype),{state:{paused:true},lastViewInput:0,panels:{isOpen:()=>false},
   view:'chase',scene:{monitor:{due:t=>cadence.push(t)},displays:[{profile:{touch:true}}]}});
 const draw=t=>s.pausedViewDue(t,s.state,false);
 assert.ok(draw(1190));
 assert.equal(draw(1230),false);assert.equal(draw(1280),false);assert.ok(draw(1290));
 assert.deepEqual(cadence,[1230,1280]);
 s.lastViewInput=1295;assert.ok(draw(1300));assert.equal(s.restingView,false);
 assert.ok(draw(3000));assert.ok(s.pausedViewDue(3010,s.state,true));
 s.panels.isOpen=()=>true;assert.ok(draw(5000));assert.ok(draw(5010));
 s.panels.isOpen=()=>false;assert.ok(draw(7000));s.state.paused=false;assert.ok(draw(7010));
 s.scene.displays[0].profile.touch=false;s.state.paused=true;assert.ok(draw(9000));assert.ok(draw(9010));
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

test('touch flight budgets both cameras and restores the original quality outside Low',()=>{
 const displays=[0,1].map(()=>({profile:{touch:true},setMode(mode,limit){this.limit=limit;}}));
 const groundDetails=displays.map(()=>({globe:{},detail:{reset(){return this.base;}}}));
 const buildings=displays.map(()=>({tileset:{},setFarShare(x){this.share=x;}}));
 const scene=Object.assign(Object.create(DroneScene.prototype),{displays,groundDetails,buildings});
 for(const [quality,terrain,error,share] of [['auto',3.5,16,.6],['low',5,22,0],['high',2,7,1]]){
   scene.setQuality(quality);
   for(const display of displays)assert.deepEqual(display.limit,quality==='low'?{pixelRatio:1,pixels:921600}:undefined);
   assert.ok(groundDetails.every(x=>x.globe.maximumScreenSpaceError===terrain));
   assert.ok(buildings.every(x=>x.tileset.maximumScreenSpaceError===error&&x.share===share));
 }
 displays[0].profile.touch=false;scene.setQuality('auto');
 assert.equal(buildings[0].screenSpaceError,10);
 assert.equal(groundDetails[0].detail.base,2);
 scene.setQuality('low');
 assert.ok(displays.every(x=>x.limit===undefined));
 assert.equal(buildings[0].screenSpaceError,14);
});

// 2026-12-17: every device and quality hands its live frames to the display (it was touch pages in auto only), which
// regrades in auto and holds the twenty-frame floor in any mode (display_resolution.js); the camera view follows both.
test('live cadence reaches the display on every device and quality, not while preparing or recording, and the camera view follows',()=>{
  const samples=[];
  const main={tier:'balanced',floor:{scale:1},profile:{touch:true},observe(timing){samples.push(timing);this.floor.scale=.8;return this.tier='constrained';}};
  let refreshes=0;
  const feed={tier:'balanced',floor:{scale:1},refresh(){refreshes++;}};
  const scene=Object.assign(Object.create(DroneScene.prototype),{displays:[main,feed],quality:'auto',
    monitor:{measurement:{samples:31,p50Ms:50,p75Ms:66}}});
  scene.adaptDisplay(100,true);
  scene.preparing=true;scene.adaptDisplay(200,false);
  assert.equal(samples.length,0);
  scene.preparing=false;scene.quality='high';main.profile.touch=false;scene.adaptDisplay(300,false);scene.adaptDisplay(320,false);
  assert.deepEqual(samples,[{now:300,samples:31,p50Ms:50,p75Ms:66}]);
  assert.equal(feed.tier,'constrained');assert.equal(feed.floor.scale,.8);assert.equal(refreshes,1);
});

test('mobile KP2A exterior sheds small cabin details and restores them for zoom, seat, capture and sharp modes',()=>{
  const cabin={show:true},panel={show:true},wing={show:true},nodes={AeroDT_Cabin:cabin,Cockpit_KP2A:panel};
  let range=40;
  const rig={getNode:name=>nodes[name]??wing};
  const scene=Object.assign(Object.create(DroneScene.prototype),{
    C:{Cartesian3:{distance:()=>range}},map:{canvas:{clientHeight:600},camera:{frustum:{fovy:Math.PI/2}}},
    view:'chase',hasCabin:true,quality:'auto',droneModel:()=>rig,
    displays:[{profile:{touch:true},tier:'balanced'}],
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
  scene.quality='high';frame(true);
  scene.quality='auto';scene.displays[0].tier='fast';frame(true);
  scene.displays[0].tier='balanced';frame(false);
  scene.displays[0].profile.touch=false;frame(true);
});

const titles = node => node.querySelectorAll('button').map(button => button.title);

test('touch flight keeps the clock at top centre and reserves its width beside the weather when the scene narrows',()=>{
  const css=readFileSync(new URL('solutions/aam/flight_simulation/ui/drone_studio.css',repo),'utf8');
  const offsets=[...css.matchAll(/\.drs-touch-state\s*\{[^{}]*?\btop:\s*(\d+)px/g)].map(match=>Number(match[1]));
  assert.ok(offsets.length && offsets.every(top=>top<=12), 'a narrow scene cannot push the clock into a second row');
  assert.match(css,/\.drs-touch-state\s*\{[^}]*left:\s*50%[^}]*translateX\(-50%\)/);
  assert.match(css,/\.drs-touch-state\s*\{[^}]*max-width:\s*var\(--drs-status-width\)/);
  assert.match(css,/\[data-sticks="true"\] \.drs-stage \.drs-conditions\s*\{[^}]*max-width:[^;]*var\(--drs-status-width\)/);
});

test('touch flight yields both hands to panels, automatic VDT and paused states, then waits for a fresh touch',()=>{
  const {s}=studio({family:'vdt',touch:true});
  assert.equal(s.panel.touchToggle.getAttribute('aria-pressed'),'true');
  assert.equal(s.sticks,undefined);
  s.socket={readyState:s.window.WebSocket.OPEN,close(){}};
  s.state={phase:'flying',altitude_m:25,grounded:false,mission:{test_phase:'manual'}};
  s.root.dataset.flight='active';
  const sent=[];
  s.send=packet=>sent.push(packet.input);
  s.panels.set('flight',false,{save:false});
  s.syncPilot();
  const press=()=>{
    const {disc}=s.sticks.pads[0];
    disc.getBoundingClientRect=()=>({left:0,top:0,width:100,height:100});
    disc.setPointerCapture=()=>{};
    disc.onpointerdown({button:0,pointerId:3,clientX:50,clientY:10,preventDefault(){},stopPropagation(){}});
    assert.equal(sent.at(-1).climb,1);
  };
  press();
  s.panels.set('flight',true,{save:false});
  assert.ok(s.panel.touchFlight.hidden);
  assert.equal(sent.at(-1).climb,0);
  s.panels.set('flight',false,{save:false});
  for(const mode of [{paused:true},{mission:{test_phase:'route_cruise'}}]){
    press();
    const manual=s.state;
    s.state={...manual,...mode};
    s.syncPilot();
    assert.equal(s.sticks.enabled,false);
    assert.equal(sent.at(-1).climb,0);
    s.state=manual;
    s.syncPilot();
    assert.equal(sent.at(-1).climb,0);
  }
  press();
  s.toggleTouch();
  assert.ok(s.panel.touchFlight.hidden);
  assert.equal(sent.at(-1).climb,0);
  s.destroy();
});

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

test('VDT pilot button and shortcut use a separate zoom from the observer, gimbal and chase', () => {
  const {s} = studio({family:'vdt'}), p = s.panel;
  const groundUpdates = [];
  s.scene = {reducedMotion:true, setView() {}, setGroundFov: value => groundUpdates.push(value)};
  assert.equal(p.pilotControls.hidden, true);
  assert.deepEqual([...p.views].map(([id, button]) => [id, button.getAttribute('aria-keyshortcuts')]),
    [['pilot', '1'], ['chase', '2'], ['fpv', '3'], ['ground', '4'], ['top', '5']]);
  s.keydown({code:'Digit1', target:p.map, preventDefault(){}, stopPropagation(){}});
  assert.equal(s.view, 'pilot');
  s.keydown({code:'Escape', target:p.map, preventDefault(){}, stopPropagation(){}});
  assert.equal(s.view, 'chase', 'Esc leaves the seat');
  s.keydown({code:'Digit1', target:p.map, preventDefault(){}, stopPropagation(){}});
  assert.equal(p.pilotControls.hidden, false);
  assert.equal(p.views.get('pilot').getAttribute('aria-pressed'), 'true');
  const wheel = (deltaY, ctrlKey = false, target = p.map) => {
    let consumed = false;
    s.wheel({deltaY, ctrlKey, target, preventDefault(){consumed = true;}});
    return consumed;
  };
  assert.ok(wheel(-100)); assert.equal(s.scene.pilotFov, 75);
  p.zoomIn.click(); assert.equal(p.pilotReadout.textContent, '70°');
  p.pilotAngle.value = 150; p.pilotAngle.oninput(); assert.ok(p.zoomOut.disabled);
  p.views.get('ground').click();
  assert.deepEqual([Number(p.fov.min),Number(p.fov.max),s.fov], [20,150,90]);
  assert.equal(wheel(-100, true), false);
  assert.equal(wheel(-100, false, {localName:'dialog'}), false);
  assert.ok(wheel(-100)); assert.equal(groundUpdates.at(-1), 85);
  p.views.get('chase').click();
  assert.equal(wheel(100), false); assert.equal(p.chaseHeight.hidden, false);
  p.views.get('fpv').click();
  assert.equal(wheel(-100), false); assert.ok(p.pilotControls.hidden && p.chaseHeight.hidden);
  const again = new DroneStudio({document:s.document,window:s.window,host:new Element('div'),family:'vdt'});
  assert.deepEqual([again.pilotFov, again.fov], [150,85]);
  const drone = new DroneStudio({document:s.document,window:s.window,host:new Element('div')});
  assert.equal(drone.fov, 90);
  const regular = studio().s;
  assert.equal(regular.panel.views.get('pilot').hidden, true, 'a drone leaves the seat out and the others keep their numbers');
  regular.keydown({code:'Digit1', target:regular.panel.map, preventDefault(){}, stopPropagation(){}});
  assert.equal(regular.view, 'chase');
  regular.keydown({code:'Digit5', target:regular.panel.map, preventDefault(){}, stopPropagation(){}});
  assert.equal(regular.view, 'top');
  assert.deepEqual([Number(regular.panel.fov.min),Number(regular.panel.fov.max)], [60,140]);
});

test('VDT accepts both sticks at a focused speed button while editors and dialogs keep their keys', () => {
  const {document, window} = page();
  const s = new DroneStudio({document, window, host:new Element('div'), family:'vdt'});
  s.state = {phase:'flying'};
  s.socket = {readyState:window.WebSocket.OPEN};
  const sent = [];
  s.send = packet => sent.push(packet.input);
  const playback = {closest:() => null, matches:selector => selector === 'button'};
  const key = (code, target, fields = {}) => {
    let consumed = false;
    s.keydown({code, target, preventDefault:() => {consumed = true;}, stopPropagation() {}, ...fields});
    return consumed;
  };
  for (const [code, climb] of [['KeyR', 1], ['KeyF', -1]]) {
    assert.equal(key(code, playback), true);
    assert.equal(sent.at(-1).climb, climb);
    s.releaseKeys();
    assert.equal(sent.at(-1).climb, 0);
  }
  assert.equal(key('ArrowDown', playback), true);
  assert.equal(sent.at(-1).forward, -1);
  s.releaseKeys();
  assert.equal(key('Space', playback), false);
  assert.equal(key('KeyF', playback, {ctrlKey:true}), false);
  assert.equal(key('KeyR', {closest:() => true}), false);
  document.querySelector = () => ({open:true});
  assert.equal(key('KeyR', playback), false);
  assert.equal(sent.at(-1).climb, 0);
});

test('DroneSim buttons send the same axes as keys and release each pointer independently, including cancellation', () => {
  for (const family of ['multirotor', 'conventional', 'vdt']) {
    const {s} = studio({family});
    s.state = {phase:'flying'};
    s.socket = {readyState:s.window.WebSocket.OPEN};
    const sent = [];
    s.send = packet => sent.push(packet.input);
    const buttons = s.panel.pilotButtons;
    assert.equal(buttons.size, 8);
    const power = buttons.get('KeyW'), yawLeft = buttons.get('KeyA');
    for (const b of [power,yawLeft]) b.setPointerCapture = () => {};
    const finger = pointerId => ({pointerId, button:0, preventDefault() {}});
    power.onpointerdown(finger(10)); yawLeft.onpointerdown(finger(11));
    assert.deepEqual(sent.at(-1), {forward:family === 'conventional' ? 1 : 0, right:0, climb:family === 'conventional' ? 0 : 1, yaw:-1});
    assert.equal(power.getAttribute('aria-pressed'), 'true');
    // Z climbs however the aircraft flies: W's twin in vertical flight, on the wing that of the hand that pulls.
    s.keyboard.press('KeyZ');
    power.onlostpointercapture(finger(10)); yawLeft.onpointercancel(finger(11));
    assert.equal(buttons.get(family === 'conventional' ? 'ArrowDown' : 'KeyW').getAttribute('aria-pressed'), 'true');
    assert.equal(yawLeft.getAttribute('aria-pressed'), 'false');
    s.releaseKeys();
    assert.equal(power.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(sent.at(-1), {forward:0, right:0, climb:0, yaw:0});
    s.keyboard.press('ArrowUp');
    assert.equal(buttons.get('ArrowUp').getAttribute('aria-pressed'), 'true');
    s.releaseKeys();
    s.state.paused = true;
    power.onpointerdown(finger(12)); power.onclick({detail:0});
    assert.equal(power.getAttribute('aria-pressed'), 'false');
  }
});

test('fixed-wing pedals are visible as yaw and send only yaw, including their alternate keys', () => {
  for (const family of ['conventional', 'multirotor', 'vdt']) {
    const {s} = studio({family});
    s.socket = {readyState:s.window.WebSocket.OPEN};
    s.state = {phase:'flying', grounded:false, cruise_requested:family !== 'conventional'};
    const inputs = [];
    s.send = packet => inputs.push(packet.input);
    s.syncPilot();
    const buttons = s.panel.pilotButtons;
    for (const [code, alias, sign, label] of [['KeyA','KeyQ',-1,'왼쪽 회전'], ['KeyD','KeyE',1,'오른쪽 회전']]) {
      const button = buttons.get(code), keys = [code.slice(3), alias.slice(3)];
      assert.equal(button.querySelector('span').textContent, label);
      assert.equal(button.querySelector('kbd').textContent, keys.join('/'));
      assert.equal(button.getAttribute('aria-keyshortcuts'), keys.join(' '));
      assert.equal(button.getAttribute('aria-label'), keys.join('/') + ' ' + label);
      button.setPointerCapture = () => {};
      button.onpointerdown({button:0, pointerId:7, preventDefault() {}});
      assert.deepEqual(inputs.at(-1), {forward:0, right:0, climb:0, yaw:sign});
      s.keyboard.press(alias);
      button.onpointerup({pointerId:7});
      assert.equal(button.getAttribute('aria-pressed'), 'true');
      s.keyboard.release(alias);
      assert.equal(button.getAttribute('aria-pressed'), 'false');
      s.releaseKeys();
      assert.deepEqual(inputs.at(-1), {forward:0, right:0, climb:0, yaw:0});
    }
    assert.match(s.panel.help.textContent, /왼쪽 회전 \/ 오른쪽 회전/);
    assert.doesNotMatch(buttons.get('ArrowRight').getAttribute('aria-label'), /요/);
    s.keyboard.press('ArrowRight');
    assert.deepEqual(inputs.at(-1), {forward:0, right:1, climb:0, yaw:0});
    if (family === 'conventional') {
      s.state = {...s.state, grounded:true};
      s.syncPilot();
      assert.equal(buttons.get('KeyA').getAttribute('aria-label'), 'A/Q 왼쪽 회전');
      assert.match(s.panel.pilotHint.textContent, /A\/D.*←\/→.*방향/);
    } else if (family === 'vdt') {
      assert.equal(buttons.get('ArrowRight').getAttribute('aria-label'), '→ 우선회');
      assert.match(s.panel.pilotHint.textContent, /Q\/E 기수, ←\/→ 기울기/);
      s.keyboard.press('KeyQ');
      assert.deepEqual(inputs.at(-1), {forward:0, right:1, climb:0, yaw:-1});
      s.keyboard.release('ArrowRight');
      assert.deepEqual(s.keyboard.held, {forward:0, right:0, climb:0, yaw:-1});
      s.state = {...s.state, flight_regime:'transition_to_cruise'};
      s.syncPilot();
      assert.match(s.panel.pilotHint.textContent, /로터에서 V꼬리로/);
      s.state = {...s.state, flight_regime:'cruise', vdt:{control:{roll_ref_deg:0}}};
      s.syncPilot();
      assert.match(s.panel.pilotHint.textContent, /지금은 회전할 때 기체도 함께 기울/);
      assert.equal(buttons.get('ArrowRight').getAttribute('aria-label'), '→ 우선회');
    } else {
      assert.equal(s.panel.pilotHint.textContent, '키를 놓으면 고도와 속도 유지');
      s.state = {...s.state, climbs_over:true};
      s.syncPilot();
      assert.equal(s.panel.pilotHint.textContent, '전방 지형과 건물 위로 상승 중', 'why it climbs without a key');
    }
  }
});

test('a held key and an immediate reversal stay synchronized with T, stale reports and both acknowledgements', () => {
  const {s} = studio({family:'vdt'});
  s.state = {phase:'flying', altitude_m:15, grounded:false, cruise_requested:false, mission:{test_phase:'idle'}};
  s.socket = {readyState:s.window.WebSocket.OPEN};
  const sent = [];
  s.send = message => sent.push(message);
  s.syncPilot();
  const w = s.panel.pilotButtons.get('KeyW');
  s.keyboard.press('KeyW', 41);
  s.toggleCruise();
  assert.deepEqual(sent.slice(-2), [{type:'action',action:'cruise',value:true},
    {type:'input',input:{forward:1,right:0,climb:0,yaw:0}}]);
  assert.equal(w.getAttribute('aria-label'), 'W 가속');
  assert.match(s.panel.help.textContent, /↑ ↓하강 \/ 상승/);
  s.syncPilot(); // last hover frame was already in transit
  assert.equal(w.getAttribute('aria-label'), 'W 가속');
  s.toggleCruise();
  s.state = {...s.state, cruise_requested:true};
  s.syncPilot();
  assert.deepEqual(sent.slice(-2), [{type:'action',action:'cruise',value:false},
    {type:'input',input:{forward:0,right:0,climb:1,yaw:0}}]);
  s.state = {...s.state, cruise_requested:false};
  s.syncPilot();
  assert.equal(s.pendingCruise, undefined);
  assert.equal(s.panel.pilotButtons.get('KeyW'), w);
  assert.equal(w.getAttribute('aria-pressed'), 'true');
  assert.equal(w.getAttribute('aria-label'), 'W 상승');
  s.keyboard.release('KeyW', 41);
  assert.equal(w.getAttribute('aria-pressed'), 'false');
});

test('the manual pitch control reports moving, held and limited nacelles without a spurious return to hover', () => {
  const {s} = studio({family:'vdt'});
  s.state = {phase:'flying', altitude_m:12, flight_regime:'transition_to_hover',
    vdt:{control:{manual_tilt_deg:9, tilt_limit:'none'}, tilt_from_vertical_deg:[9,9], tilt_rate_deg_s:[0,0]}};
  s.paintConversion(s.state);
  assert.match(s.panel.regime.textContent, /수동 틸트 유지.*9°/);
  assert.doesNotMatch(s.panel.regime.textContent, /호버로 전환|수직 비행으로 전환/);
  s.state.vdt.tilt_rate_deg_s = [1.1, .6];
  s.paintConversion(s.state);
  assert.match(s.panel.regime.textContent, /수동 틸트 이동/);
  Object.assign(s.state.vdt.control, {manual_tilt_deg:90, tilt_limit:'airspeed'});
  s.paintConversion(s.state);
  assert.match(s.panel.regime.textContent, /대기속도 제한.*90°.*9°/);
  s.state.vdt.control.tilt_limit = 'wing_lift';
  s.paintConversion(s.state);
  assert.match(s.panel.regime.textContent, /날개 양력 제한.*90°.*9°/);
  s.state.vdt.control.tilt_limit = 'sink_rate';
  s.paintConversion(s.state);
  assert.match(s.panel.regime.textContent, /하강률 제한.*90°.*9°/);
  s.paintConversion({...s.state, vdt:null, nacelles:{tilt_from_vertical_deg:[16,19]}});
  assert.match(s.panel.regime.textContent, /좌 16°.*우 19°/);
});

test('automatic VDT missions explain who is flying and resume manual through the existing assist action', () => {
  const {s} = studio({family:'vdt'});
  s.state = {phase:'flying', altitude_m:30, mission:{test_phase:'route_cruise'}, cruise_requested:true};
  s.socket = {readyState:s.window.WebSocket.OPEN};
  const sent = [];
  s.send = message => sent.push(message);
  s.syncPilot();
  assert.equal(s.panel.pilotPad.disabled, true);
  assert.match(s.panel.pilotHint.textContent, /자동 임무/);
  s.toggleCruise();
  assert.equal(sent.length, 0);
  s.state = {...s.state, phase:'landing', grounded:false, battery_pct:70};
  s.paintConversion(s.state);
  assert.match(s.panel.cruise.textContent, /수동 전환 후/);
  s.state = {...s.state, battery_pct:4};
  s.paintConversion(s.state);
  assert.match(s.panel.cruise.textContent, /자동 착륙 중/);
  assert.match(s.pilotHint(s.state), /배터리/);
  s.state = {...s.state, phase:'flying', battery_pct:70};
  s.returnOrManual();
  assert.equal(sent.at(-1).action, 'cancel_assist');
  s.state = {...s.state, mission:{test_phase:'manual'}};
  s.syncPilot();
  assert.equal(s.panel.pilotPad.disabled, false);
});

test('only the chase field captures drags, wheel and two-finger zoom, and releases them when leaving', () => {
  const {s} = studio(), surface = s.panel.map = new EventTarget(), captures = new Set();
  surface.focus = () => {};
  surface.setPointerCapture = id => captures.add(id);
  surface.releasePointerCapture = id => captures.delete(id);
  surface.hasPointerCapture = id => captures.has(id);
  surface.clientHeight = 500;
  const drags = [], zooms = [], pans = [];
  s.scene = {reducedMotion: true, setView() {}, map: {camera: {frustum: {fovy: Math.PI / 5}}}, chaseOrbit: {
    drag: (x, y) => drags.push([x,y]), zoom: factor => zooms.push(factor), pan: (x, y, share) => pans.push([x, y, share]),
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
  assert.ok(zooms[0] < 1);
  pointer('pointerdown', 5, 25, 30, 'touch');
  pointer('pointerdown', 6, 45, 30, 'touch');
  pointer('pointermove', 6, 65, 30, 'touch');
  assert.equal(zooms[1], .5);
  assert.deepEqual(pans.at(-1).slice(0, 2), [10, 0], 'two fingers move the centre by their midpoint');
  pointer('pointercancel', 6, 65, 30, 'touch');
  pointer('pointermove', 5, 27, 34, 'touch');
  assert.deepEqual(drags.at(-1), [2,4]);
  events.abort();
  assert.equal(captures.size, 0);
  assert.equal(emit('wheel', {deltaY:100}), false);
});

test('practice adds a pilot seat only on crewed aircraft, and keeps the repeater when switching back',()=>{
  const {s}=studio({practice:true});
  const pilot=s.panel.views.get('pilot'), drone=s.modelId;
  assert.ok(pilot.hidden);
  s.selectModel('joby_s4');
  assert.equal(pilot.hidden,false);
  s.keydown({code:'Digit1',target:s.panel.map,preventDefault(){},stopPropagation(){}});
  assert.equal(s.view,'pilot');
  s.selectModel(drone);
  assert.ok(pilot.hidden);
  assert.equal(s.view,'chase');
  s.glassPanel.toggle.click();
  assert.equal(s.panels.isOpen('instruments'),true);
});

test('pilot drag and pinch stay on the flight canvas, and facing forward keeps eye height and zoom', () => {
  const {s} = studio({family:'vdt'}), p = s.panel, head = new PilotHead(2), held = new Set();
  const surface = p.map = new EventTarget();
  surface.focus = () => {};
  surface.setPointerCapture = id => held.add(id);
  surface.hasPointerCapture = id => held.has(id);
  surface.releasePointerCapture = id => held.delete(id);
  s.scene = {setView() {}, reducedMotion:true, pilotHead:head};
  const flightPackets = [];
  s.send = packet => flightPackets.push(packet);
  const events = new AbortController();
  s.bindViewInput(events.signal);
  const pointer = (type,id,x,y,kind='mouse') => {
    const e=Object.assign(new Event(type,{cancelable:true}),{pointerId:id,clientX:x,clientY:y,pointerType:kind,button:0});
    surface.dispatchEvent(e); return e.defaultPrevented;
  };
  s.chooseView('pilot');
  // The seat's switches are the cockpit's own; a tap on the flight picture works none of them.
  const hits=[];
  s.scene.cockpit={pick:()=> 'hdg',select:key=>hits.push(key)};
  pointer('pointerdown',7,20,40,'touch');pointer('pointermove',7,23,41,'touch');pointer('pointerup',7,23,41,'touch');
  pointer('pointerdown',8,20,40);pointer('pointercancel',8,20,40);
  pointer('pointerdown',9,20,40);pointer('pointermove',9,50,40);pointer('pointerup',9,20,40);
  assert.deepEqual(hits,[]);
  head.faceForward();
  p.eyeUp.click(); assert.equal(p.eyeHeight.textContent,'+1 cm');
  pointer('pointerdown',1,20,40); pointer('pointermove',1,60,10);
  assert.ok(head.yaw>0 && head.pitch>0);
  s.chooseView('chase'); assert.equal(held.size,0);
  const away=head.yaw; pointer('pointermove',1,80,85); assert.equal(head.yaw,away);
  s.chooseView('pilot');
  pointer('pointerdown',2,20,40,'touch'); pointer('pointerdown',3,60,40,'touch');
  pointer('pointermove',3,100,40,'touch'); assert.equal(head.yaw,away);
  assert.ok(s.pilotFov<80);
  const zoom=s.pilotFov;
  pointer('pointercancel',3,100,40,'touch'); pointer('pointerup',2,20,40,'touch');
  assert.deepEqual(hits,[]);
  p.faceForward.click(); assert.deepEqual([head.yaw,head.pitch,head.heightCm,s.pilotFov],[0,0,1,zoom]);
  for(let i=0;i<4;i++)p.eyeDown.click();
  p.eyeDown.click(); assert.equal(p.eyeDown.disabled,true); assert.equal(p.eyeHeight.textContent,'-4 cm');
  pointer('pointerdown',4,80,50); pointer('pointermove',4,25,75);
  assert.ok(head.yaw<0 && head.pitch<0);
  s.keydown({code:'Home',target:surface,preventDefault(){},stopPropagation(){}});
  assert.deepEqual([head.yaw,head.pitch,head.heightCm,s.pilotFov],[0,0,-4,zoom]);
  events.abort(); assert.equal(held.size,0); assert.deepEqual(flightPackets,[]);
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
  s.panel.panelUnits.click();
  assert.deepEqual(set,['aviation'],'and the room\'s units button sets the cockpit');
});

test('VDT uses the aircraft handling limits and shows the fixed-wing pitch keys', () => {
  const {document, window} = page();
  const s = new DroneStudio({document, window, host:new Element('div'), family:'vdt'});
  s.config = {
    modes:{normal:{name:'일반'}, sport:{name:'스포츠'}},
    models:[{id:s.modelId, handling:{
      normal:{climb_angle_deg:7, descent_angle_deg:5, tilt_rate_factor:.9},
      sport:{climb_angle_deg:14, descent_angle_deg:8, tilt_rate_factor:1.4},
    }}],
  };
  s.root = s.modeGroup();
  const buttons = s.root.querySelectorAll('button');
  // FakeElement stores dataset in a plain object instead of reflecting it into attributes.
  for (const b of buttons) b.setAttribute('data-flight-mode', b.dataset.flightMode);
  s.paintModes('sport');
  assert.deepEqual(buttons.map(b => b.getAttribute('aria-pressed')), ['false','true']);
  assert.match(buttons[0].title, /상승 7°.*하강 5°.*0\.90×/);
  assert.match(buttons[1].title, /상승 14°.*하강 8°.*1\.40×/);
  assert.match(s.buildHelp().textContent, /W S상승 \/ 하강/);
  s.state = {cruise_requested:true};
  assert.match(s.buildHelp().textContent, /↑ ↓하강 \/ 상승/);
});

test('VDT wind setup sends the selected profile and displays its peak speed', () => {
  const {document, window} = page();
  const s = new DroneStudio({document, window, host:new Element('div'), family:'vdt'});
  s.config = config();
  s.buildWind();
  s.useWind({speed_mps:15, from_deg:270});
  s.panel.windProfile.value = 'veer';
  s.panel.windProfile.onchange();
  assert.deepEqual(s.windSetting(), {speed_mps:15, from_deg:270, profile:'veer'});
  assert.match(s.panel.windNote.textContent, /15–22\.5 m\/s/);
  const ordinary = new DroneStudio({document, window, host:new Element('div')});
  ordinary.config = config();
  ordinary.buildWind();
  assert.equal(ordinary.panel.windProfile, undefined);
  assert.deepEqual(ordinary.windSetting(), {speed_mps:3, from_deg:270});
  // One row of winds at every place; the number is in its tooltip.
  for (const room of [s, ordinary]) {
    assert.deepEqual(room.panel.windSpeeds.map(b => b.textContent), ['무풍', '약함', '보통', '강함']);
    assert.deepEqual(room.panel.windSpeeds.map(b => b.getAttribute('aria-label').match(/[\d.]+ m\/s/)[0]), ['0 m/s', '3 m/s', '6 m/s', '9 m/s']);
  }
});

test('the VDT takeoff action follows flight readiness when a gust unloads a wheel', () => {
  const {document, window} = page();
  const studio = new DroneStudio({document, window, host:new Element('div'), family:'vdt'});
  studio.socket = {readyState:window.WebSocket.OPEN};
  const commands = [];
  studio.action = action => commands.push(action);
  studio.state = {phase:'ready', grounded:false};
  studio.takeoffOrLand();
  studio.state = {phase:'takeoff', grounded:false};
  studio.takeoffOrLand();
  studio.state = {phase:'flying', grounded:false};
  studio.takeoffOrLand();
  assert.deepEqual(commands, ['takeoff','land']);
  studio.scenarioId = 'seoul_route';
  studio.endFlight = () => commands.push('setup');
  studio.state = {phase:'ready', grounded:true, mission:{test_phase:'complete'}};
  studio.takeoffOrLand();
  assert.equal(commands.at(-1), 'setup');
  const large = {id:'seoul_turn_90', procedure:'seoul_route', waypoints:[{north_m:2832}]};
  const small = {...large, waypoints:[{north_m:1056}]};
  studio.config = {scenarios:[{id:large.id, aircraft_routes:{kp2a_v04:large, kp2c_v21:small}}]};
  studio.scenarioId = large.id;
  studio.modelId = 'kp2a_v04';
  assert.equal(studio.scenario, large);
  studio.modelId = 'kp2c_v21';
  assert.equal(studio.scenario, small);
  assert.equal(studio.seoulFlightEnded(studio.state), true);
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

test('the aircraft menu shows the selected model and waits for an explicit setup action', () => {
  let changes=0;
  const {s,views}=studio({family:'vdt',onConfigure:()=>changes++});
  const m=s.flightMenus, aircraft=m.aircraft;
  assert.ok(views.contains(aircraft.button));
  assert.equal(aircraft.value.textContent, s.model.name);
  assert.ok(aircraft.button.getAttribute('aria-label').includes(s.model.name));
  s.config.models[0].exteriors=[{exterior:'skid',name:'KP2A-SKID',preview_url:'/skid.webp'}];
  s.updateSetup();
  assert.equal(aircraft.value.textContent,'KP2A-SKID');
  assert.equal(aircraft.preview.getAttribute('src'),'/skid.webp');
  aircraft.button.click();
  assert.equal(m.current,aircraft);
  assert.equal(aircraft.button.getAttribute('aria-expanded'),'true');
  m.view.button.click();
  assert.ok(aircraft.body.hidden);
  aircraft.button.click();
  m.handles({key:'Escape',preventDefault(){},stopPropagation(){}});
  assert.equal(changes,0);
  aircraft.button.click();
  aircraft.body.querySelector('.drs-setup-action').click();
  assert.equal(changes,1);
  assert.equal(m.current,null);
  s.destroy();
});

test('the flight bar opens the actual six tools and restores them after actions, back and Escape', () => {
  const {s,tools}=studio({touch:true});
  const m=s.flightMenus, original=[...tools.children], controls=m.controls;
  controls.button.click();
  assert.equal(m.current,controls);
  assert.equal(controls.button.getAttribute('aria-expanded'),'true');
  for (const item of [s.flightPanel.toggle,m.capture.button,m.data.button,s.panel.skyButton,m.environment.button,s.panel.helpButton]) {
    assert.ok(controls.body.contains(item));
    assert.ok(!tools.contains(item));
  }
  m.data.button.click();
  assert.equal(m.current,m.data);
  assert.ok(m.data.body.contains(m.back));
  assert.ok(controls.body.hidden);
  assert.deepEqual(tools.children,original);
  m.back.click();
  assert.equal(m.current,controls);
  m.handles({key:'Escape',preventDefault(){},stopPropagation(){}});
  assert.equal(m.current,null);
  assert.deepEqual(tools.children,original);
  assert.equal(controls.button.getAttribute('aria-expanded'),'false');
  controls.button.click();
  s.destroy();
  assert.equal(tools.children.length,0);
});

test('the flight room gives focus back to the visible Controls launcher before opening weather or help', () => {
  const {s}=studio();
  const menus=s.flightMenus,button=menus.controls.button;
  const sequence=[];
  button.focus=()=>sequence.push('controls');
  s.weatherPanel.open=()=>sequence.push('weather');
  s.openDialog=()=>sequence.push('help');
  for(const opener of [s.panel.skyButton,s.panel.helpButton]){
    button.click();opener.click();
    assert.equal(menus.current,null);
  }
  assert.deepEqual(sequence,['controls','weather','controls','help']);
  assert.equal(s.cameraPanel.returnFocus,button);
  assert.equal(s.flightPanel.returnFocus,s.panel.openFlight);
  s.destroy();
});

test('a closed flight panel always leaves a local, keyboard accessible yoke in the scene',()=>{
  for (const family of ['multirotor','conventional','vdt']) for (const touch of [false,true]) {
    const {s}=studio({family,touch}), p=s.panel;
    assert.equal(p.openFlight.getAttribute('aria-controls'),s.flightPanel.panel.id);
    assert.equal(p.openFlight.getAttribute('aria-label'),'조종 창 열기');
    assert.equal(p.openFlight.hidden,true);
    s.flightPanel.head.querySelector('.adt-float__close').click();
    assert.equal(p.openFlight.hidden,false);
    p.openFlight.click();
    assert.equal(s.panels.isOpen('flight'),true);
    assert.equal(p.openFlight.hidden,true);
    s.flightPanel.toggle.click();
    assert.equal(p.openFlight.hidden,false);
    s.destroy();
  }
});

test('the steady readout has height, speed and battery and Data owns the other live readings', () => {
  for(const family of ['multirotor','vdt','conventional']){
    const {s}=studio({family});
    const {metrics,values}=s.panel;
    const visible=Object.keys(values).filter(key=>metrics.contains(values[key]));
    assert.deepEqual(visible,['altitude',family==='conventional'?'airspeed':'speed','battery']);
    for(const [key,value] of Object.entries(values)){
      assert.equal(s.flightMenus.data.body.contains(value),!visible.includes(key),key);
    }
    s.destroy();
  }
});

test('in the studio frame the field fills the page: where and which view beside the title, the tools at the end, no bar of its own', () => {
  const {s, views, tools, asked} = studio();
  assert.equal(asked(), 1, 'the page asks for the whole place under the bar');
  assert.equal(s.root.querySelector('.drs-bar'), null, 'no second bar inside the page');
  assert.equal(s.root.getAttribute('aria-label'), '비행 시뮬레이션', 'read aloud under the name it has in the side bar');
  assert.deepEqual(views.children.map(node => node.className), ['drs-bar-views']);
  assert.deepEqual(views.querySelectorAll('.drs-location').map(node => node.textContent), [s.label(s.model), '광나루 한강드론장'],
    'what flies, and where');
  assert.ok(views.contains(s.flightMenus.view.button));
  const shown = s.flightMenus.view.body.querySelector('.flight-views').children;
  assert.deepEqual(shown.map(button => [button.textContent, button.getAttribute('aria-pressed')]),
    [['조종석', 'false'], ['추적', 'true'], ['기체 카메라', 'false'], ['육안', 'false'], ['상공', 'false']]);
  assert.deepEqual(shown.map(button => Boolean(button.hidden)),
    [true, false, false, false, false], 'a drone has no seat');
  // The panels' buttons first (the flight's leading), a divider, then the view's own tools and the help.
  assert.deepEqual(tools.children.slice(0,3).map(node => node.className), ['adt-float-toggles', 'adt-bar-divider drs-bar-divider', 'drs-bar-tools']);
  assert.equal(tools.children[3], s.flightMenus.controls.button);
  assert.deepEqual(titles(tools.children[0]), ['조종']);
  const {skyButton:sky, soundButton:sound, buildings, sensorsToggle:sensors, gallery, helpButton:help} = s.panel;
  assert.ok(s.flightMenus.capture.body.contains(s.cameraPanel.toggle));
  assert.ok(s.flightMenus.view.body.contains(s.sightPanel.toggle));
  assert.match(sky.title, /^날씨와 시간: \S+, .+$/);
  assert.match(sound.title, /^소리 설정: 소리 (켬|끔)$/);
  assert.equal(buildings.title, '기본 3D 건물');
  assert.deepEqual([sensors.title, gallery.title, help.title], ['기체 센서', '촬영함', '조종 도움말']);
  // Each says what it is on hover, for the narrow bar that shows the icon alone; the words are its own.
  assert.deepEqual([buildings, sensors, gallery].map(button => button.querySelector('.drs-bar-tool__label').textContent), ['기본 3D', '센서', '촬영함 0']);
  for (const button of [sky, sound, buildings, sensors, gallery, help]) assert.match(button.className, /adt-btn--quiet/);
  s.destroy();
  assert.deepEqual([views.children.length, tools.children.length], [0, 0], 'leaving takes its parts out of the bar');
});

test('the flight opens with controls and an unobstructed chase view, camera available in Capture', () => {
  const {s, tools} = studio();
  assert.deepEqual(['flight', 'camera', 'sight'].map(id => s.panels.isOpen(id)), [true, false, false]);
  assert.equal(s.flightPanel.panel.parent.dataset.dock, 'left');
  assert.deepEqual([s.cameraPanel, s.sightPanel].map(entry => entry.panel.parent.dataset.dock), ['right', 'right']);
  // The panel's head names it: the body does not say it again.
  assert.equal(s.flightPanel.head.querySelector('.adt-float__title').textContent, '조종');
  assert.equal(s.flightPanel.body.querySelectorAll('h2').length, 0);
  assert.equal(s.sightPanel.body.textContent.includes('육안 시야'), false);
  assert.equal(s.cameraPanel.meta.textContent, '화각 76°');
  assert.match(s.cameraPanel.meta.title,/가로/);
  assert.equal(s.panel.pitch.getAttribute('aria-label'),'카메라 상하 각도');
  assert.match(s.panel.pitch.title,/아래/);
  s.panel.pitch.value=-45;
  s.panel.pitch.oninput();
  assert.equal(s.panel.gimbalReadout.textContent,'-45°');
  assert.equal(s.panel.pitch.getAttribute('aria-valuetext'),'-45°');
  assert.equal(s.previewPitch,-45);
  // The readouts and the minimap stay: under the field and in its corner, with no button of their own.
  assert.equal(s.panel.metrics.parent.dataset.dock, 'bottom');
  assert.ok(s.panel.stage.querySelector('.drs-minimap'));
  assert.equal(titles(tools).some(title => /계기|지도/.test(title)), false);
  // The camera's monitor is drawn while its panel is open.
  assert.equal(s.feedOpen, false);
  s.cameraPanel.toggle.click();
  assert.equal(s.feedOpen, true);
  s.cameraPanel.toggle.click();
  assert.deepEqual([s.panels.isOpen('camera'), s.feedOpen, s.cameraPanel.panel.hidden], [false, false, true]);
  s.cameraPanel.toggle.click();
  assert.equal(s.feedOpen, true);
  s.destroy();
});

test('in the onboard view the camera\'s picture is the scene, its panel keeps the controls, and the sight waits for the pilot view', () => {
  const {s} = studio();
  assert.equal(s.panel.viewport.parent, s.panel.monitor);
  s.chooseView('fpv');
  assert.equal(s.root.dataset.view, 'fpv');
  assert.equal(s.panel.viewport.parent, s.panel.picture, 'the picture fills the scene');
  assert.equal(s.panel.monitor.children.length, 0);
  assert.ok(s.cameraPanel.body.querySelector('.drs-camera-actions'), 'the gimbal, photo and recording stay in the panel');
  assert.equal(s.sightPanel.toggle.disabled, true);
  assert.match(s.sightPanel.toggle.title, /육안 시점에서만/);
  s.chooseView('ground');
  assert.equal(s.panel.viewport.parent, s.panel.monitor);
  assert.equal(s.sightPanel.toggle.disabled, false);
  s.destroy();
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

test('without the frame (a bare host) the same bar stands at the top of the page', () => {
  const {s, host} = studio({frame: false, family: 'conventional'});
  const bar = s.root.children[0];
  assert.equal(host.children[0], s.root);
  assert.equal(bar.className, 'drs-bar');
  assert.ok(bar.querySelector('.drs-bar-views').contains(s.flightMenus.view.button));
  const end = bar.querySelector('.drs-bar__end');
  assert.deepEqual(end.children.map(node => node.className), ['adt-float-toggles', 'adt-bar-divider drs-bar-divider', 'drs-bar-tools']);
  assert.equal(s.pageKey, 'drone_conventional');
  assert.equal(s.flightPanel.toggle.title, '조종');
  s.destroy();
});

test('the page keeps nothing of the old in-scene bar, credit plate or monitor switch, and draws from the shared scale', () => {
  const source = readFileSync(new URL('solutions/aam/flight_simulation/ui/drone_studio.js', repo), 'utf8');
  const css = readFileSync(new URL('solutions/aam/flight_simulation/ui/drone_studio.css', repo), 'utf8');
  assert.match(source, /import \{ScenePanels\} from '\.\.\/\.\.\/\.\.\/\.\.\/platform\/web\/shell\/scene_panels\.js';/);
  assert.match(source, /import \{hideCredits, showCredits\} from '\.\.\/\.\.\/\.\.\/\.\.\/platform\/web\/shell\/scene_credits\.js';/);
  assert.doesNotMatch(source, /drs-top|drs-footnote|cameraToggle|buildSources|'모니터'/);
  assert.doesNotMatch(css, /\.drs-top\b|\.drs-footnote|\.drs-ion\b|\.drs-dock\b|\.drs-hud\b/);
  // The panels over the field follow the theme (2026-12-04): the glass is the frame's own, and in the dark theme the
  // floating glass takes the flight set.
  assert.match(css, /\.drs-studio \{[^}]*--drs-glass: var\(--adt-color-surface-float\);/);
  const dark = css.slice(css.indexOf(':root:not([data-theme="light"]) .drs-studio {'));
  assert.match(dark.slice(0, dark.indexOf('}')), /--adt-color-surface-float: var\(--adt-flight-surface\);/);
  assert.match(css, /:root\[data-theme="light"\] \.drs-studio \{ color-scheme: light; \}/);
  // What stands in the frame's bar follows the theme: no flight-set colour there.
  const bar = css.slice(css.indexOf('/* ---- in the frame\'s bar'), css.indexOf('/* Without the frame'));
  assert.ok(bar.length > 100);
  assert.doesNotMatch(bar, /--drs-/);
  // Nothing under 11 px.
  assert.doesNotMatch(css, /font-size:\s*(?:[0-9]|10)(?:\.\d+)?px/);
});

test('words on the page are Korean and short: the keys that are words, the sound button\'s state, and what the flight server says', () => {
  const {s} = studio();
  // The help names its word keys in Korean (the letters and digits stay the key caps).
  const keys = s.panel.help.querySelectorAll('kbd').map(node => node.textContent);
  assert.ok(keys.includes('스페이스') && keys.includes('휠') && keys.includes('W S') && keys.includes('↑ ↓'), keys.join());
  assert.equal(keys.some(key => /Space|Wheel/.test(key)), false);
  // The sensors by their Korean names; IMU and GNSS are acronyms.
  assert.deepEqual(s.panel.sensorsDialog.querySelectorAll('strong').map(node => node.textContent), ['IMU', 'GNSS', '기압계', '자력계', '거리계', '모터']);
  // The sound button opens its dialog, so it is no toggle: its state is drawn (data-on) and in its name.
  const sound = s.panel.soundButton;
  assert.equal(sound.getAttribute('aria-pressed'), null);
  assert.equal(sound.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(sound.dataset.on, String(s.sound.settings.enabled));
  assert.match(sound.title, /^소리 설정: 소리 (켬|끔)$/);
  // The flight server's own Korean words are said as they are; a raw exception is one short line, its text on hover.
  const sockets = [];
  s.window.location = {href: 'http://127.0.0.1:8766/'};
  s.window.WebSocket = class {static OPEN = 1; constructor(url) {this.url = String(url); sockets.push(this);} send() {} close() {}};
  s.connect();
  const [socket] = sockets;
  assert.equal(socket.url, 'ws://127.0.0.1:8766/api/v1/drone/flight');
  const notice = s.panel.notice, told = message => socket.onmessage({data: JSON.stringify(message)});
  told({type: 'notice', message: "'NoneType' object is not subscriptable"});
  assert.deepEqual([notice.hidden, notice.textContent, notice.title, notice.dataset.error], [false, '조종 요청 처리 실패', "'NoneType' object is not subscriptable", 'true']);
  told({type: 'notice', message: '촬영 시각이 지나서 기록을 연결할 수 없습니다.'});
  assert.deepEqual([notice.textContent, notice.title], ['촬영 시각이 지나서 기록을 연결할 수 없습니다.', '']);
  told({type: 'error', message: 'RuntimeError: native step failed'});
  assert.deepEqual([notice.textContent, notice.title], ['비행 서버 오류', 'RuntimeError: native step failed']);
  s.destroy();
  // The dialogs' switch keeps a solid knob on the dark set, and Cesium's glow stays off the credits in the 출처 list.
  const css = readFileSync(new URL('solutions/aam/flight_simulation/ui/drone_studio.css', repo), 'utf8');
  assert.match(css, /\.drs-studio \.adt-switch:is\(\[aria-checked="true"\], \[aria-pressed="true"\]\) i::after \{ background: var\(--drs-on-accent\); \}/);
  assert.match(css, /\.drs-cesium-credit \.cesium-widget-credits \{ text-shadow: none; \}/);
  assert.match(css, /\.drs-bar-tool:is\(\[aria-pressed="true"\], \[data-on="true"\]\)/);
});

test('manual VDT cannot connect via a stale button during preparation, nor take off through a shadow input',async()=>{
  const {window,document}=page();
  const studio=new DroneStudio({document,window,host:new Element('div'),family:'vdt',prepared:{setup:{model:'kp2a_v04'}}});
  studio.panel={connect:{},takeoff:{}};
  studio.events=new AbortController();
  studio.active=true;
  const wait=Promise.withResolvers();
  studio.scene={prepare:()=>wait.promise};
  let usable=0;
  const opening=studio.prepare(()=>{},()=>usable++);
  assert.equal(usable,0,'never expose a bare scene to a manual pilot');
  assert.equal(studio.panel.connect.disabled,true);
  studio.connect();
  assert.ok(!studio.socket);
  const sent=[];
  studio.action=a=>sent.push(a);
  studio.socket={readyState:window.WebSocket.OPEN};
  studio.state={phase:'ready',grounded:true};
  studio.takeoffOrLand();
  assert.deepEqual(sent,[]);
  studio.socket=null;
  wait.resolve();await opening;
  assert.equal(studio.panel.connect.disabled,false);
  studio.socket={readyState:window.WebSocket.OPEN};
  studio.keydown({target:{},composedPath:()=>[{matches:s=>s==='input',type:'number'}],
    code:'Space',preventDefault(){},stopPropagation(){}});
  assert.deepEqual(sent,[]);
  studio.takeoffOrLand();
  assert.deepEqual(sent,['takeoff']);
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

test('VDT pins yield to aircraft, target, instruments and edges, with destination priority and re-entry margin',()=>{
  const make=(x,y,goal=false)=>({position:{x,y},entity:{show:true},width:60,height:28,goal});
  const goal=make(560,260,true),duplicate=make(596,254);
  const pins=[goal,duplicate,make(400,270),make(760,350),make(21,100),make(370,480),make(150,450)];
  const C={SceneTransforms:{worldToWindowCoordinates:(_s,p)=>p},Cartesian2:class{}};
  const layer=Object.assign(Object.create(SiteVertiports.prototype),{pins,C,viewer:{scene:{
    canvas:{clientWidth:800,clientHeight:500}}}});
  const boxes=[{left:330,top:200,right:465,bottom:300},{left:700,top:300,right:800,bottom:400},
    {left:220,right:580,top:405,bottom:500}];
  layer.layoutPins(boxes);
  assert.deepEqual(pins.map(p=>p.entity.show),[true,false,false,false,false,false,true]);
  pins[2].position.x=500;
  layer.layoutPins(boxes);
  assert.equal(pins[2].entity.show,false);
  pins[2].position.y=126;
  layer.layoutPins(boxes);
  assert.equal(pins[2].entity.show,true);
});

test('VDT reserves the projected airframe and the operating waypoint, not an enclosing sphere or deck centre',()=>{
  class Point{constructor(x,y,z){Object.assign(this,{x,y,z});}}
  const C={Cartesian3:Point,Cartesian2:class{},Matrix4:{multiplyByPoint:(_m,p)=>p},
    SceneTransforms:{worldToWindowCoordinates:(_scene,p)=>({x:400+p.y*20,y:300-p.z*20-p.x})}};
  const reserved=[];
  const rig=Object.assign(Object.create(DroneScene.prototype),{C,map:{scene:{canvas:{clientHeight:600}},camera:{frustum:{fovy:1}}},
    pilotMatrix:{},view:'chase',model:{span_m:10},dronePosition:new Point(0,0,0),
    vertiports:{pins:[{}],layoutPins:boxes=>reserved.push(...boxes)},
    arrivalPoint:new Point(0,8,1)});
  rig.setBodyBounds({x:8,y:4,z:10});
  rig.layoutPins();
  assert.deepEqual(reserved[0],{left:294,right:506,top:210,bottom:310});
  assert.equal((reserved[1].left+reserved[1].right)/2,560);
  assert.equal((reserved[1].top+reserved[1].bottom)/2,280);
});

for (const vdt of [true,false]) test('narrow chase frames the aircraft above the controls and resets for other views, vdt='+vdt,()=>{
  const frustum={near:1,aspectRatio:.75,get fovy(){return this.fov;},yOffset:0};
  const scene=Object.assign(Object.create(DroneScene.prototype),{view:'chase',reducedMotion:true,vdt,
    C:{Math:{toRadians:a=>a*Math.PI/180}},chaseWindow:{height:720,top:172,bottom:380},
    map:{camera:{frustum}},fovAt:null});
  scene.fitAngle(0);
  assert.ok(scene.chasePitch>0);
  assert.ok(frustum.fov>Math.PI/3);
  const projected=360-Math.tan(scene.chasePitch)*360/Math.tan(frustum.fovy/2);
  assert.ok(Math.abs(projected-276)<1);
  frustum.aspectRatio=.42;
  scene.chaseWindow={height:720,top:0,bottom:380};scene.fitAngle(15);
  assert.ok(scene.chaseScale>1.18,'a portrait chase leaves room for both wing tips');
  scene.chaseWindow=null;
  scene.fitAngle(20);
  assert.ok(Math.abs(scene.chasePitch)<1e-8);
  scene.chaseWindow={height:720,top:0,bottom:270};scene.fitAngle(30);
  assert.ok(scene.chasePitch>0);
  scene.view=vdt?'pilot':'top';
  scene.fitAngle(50);
  assert.equal(scene.chasePitch,0);
  assert.equal(frustum.yOffset,0,'offset projection is discarded by Cesium split frusta');
});

test('only one flight tool group opens at a time and it never passes a key to the aircraft',()=>{
  for(const family of ['vdt','multirotor','conventional']){
    const {s,tools}=studio({family}), p=s.panel;
    let released=0;
    s.releaseKeys=()=>released++;
    assert.deepEqual(titles(tools.children[0]),['조종']);
    const top=tools.children[2].children;
    assert.deepEqual(top.filter(b=>b.dataset.flightMenu).map(b=>b.dataset.flightMenu),['capture','data','environment']);
    assert.equal(top[2],p.skyButton,'weather opens directly beside settings');
    assert.equal(p.skyButton.getAttribute('aria-label'),'날씨와 시간');
    // The weather window holds the time of day and the weather; the quality choice is in the graphics window.
    assert.deepEqual(p.skyDialog.querySelectorAll('div.scene-row').map(row=>row.getAttribute('data-scene-row')),['time','weather']);
    assert.deepEqual(p.graphicsDialog.querySelectorAll('div.scene-row').map(row=>row.getAttribute('data-scene-row')),['quality']);
    assert.ok(p.graphicsDialog.contains(p.buildings),'the buildings switch sits with the other graphics choices');
    assert.deepEqual(p.lookButtons.filter(b=>['auto','high','medium','low'].includes(b.getAttribute('data-choice'))).map(b=>b.textContent),
      ['자동','고화질','균형','경량'],'the same four words in the same order as on the map');
    assert.equal(p.lookButtons.filter(b=>['auto','high','medium','low'].includes(b.getAttribute('data-choice'))).length,4);
    const menus=s.flightMenus;
    menus.view.button.click();
    assert.equal(menus.view.body.hidden,false);
    assert.equal(menus.view.button.getAttribute('aria-expanded'),'true');
    s.chooseView('chase');
    s.keydown({code:'Digit1',target:p.map,preventDefault(){},stopPropagation(){}});
    assert.equal(s.view,'chase');
    menus.data.button.click();
    assert.equal(menus.view.body.hidden,true);
    assert.equal(menus.data.body.hidden,false);
    assert.ok(released>=2);
    assert.ok(menus.data.body.contains(p.sensorsToggle));
    assert.ok(menus.capture.body.contains(s.cameraPanel.toggle));
    assert.ok(menus.view.body.contains(s.sightPanel.toggle));
    assert.ok(menus.environment.body.contains(p.soundButton));
    if(family==='vdt'){
      assert.ok(menus.data.body.contains(p.instruments));
      assert.ok(menus.view.body.contains(p.chaseHeight));
      assert.equal(p.stage.contains(p.chaseHeight),false);
      assert.equal(p.stage.contains(p.pilotControls),false);
    }
    s.keydown({key:'Escape',code:'Escape',target:p.sensorsToggle,preventDefault(){},stopPropagation(){}});
    assert.equal(menus.data.body.hidden,true);
    assert.equal(menus.data.button.getAttribute('aria-expanded'),'false');
    s.destroy();
  }
});

test('minimal setup keeps the field clear, useful readouts arrive with the flight and can be folded independently',()=>{
  const {s}=studio({family:'vdt'}),p=s.panel;
  assert.ok(p.detailMetrics.hidden);
  assert.ok(p.metrics.hidden&&p.mapInset.hidden);
  s.root.dataset.flight='active';
  s.paintFlightDisplays();
  assert.ok(!p.detailMetrics.hidden);
  assert.ok(!p.metrics.hidden&&!p.mapInset.hidden);
  p.showMetrics.click();
  assert.ok(!p.detailMetrics.hidden,'Data remains available when the bottom strip is folded');
  assert.ok(p.metrics.hidden&&!p.mapInset.hidden);
  p.showMap.click();
  assert.ok(p.mapInset.hidden);
  s.chooseView('fpv');
  assert.equal(p.showMap.hidden,true);
  s.chooseView('chase');
  assert.equal(p.showMap.hidden,false);
  assert.ok(p.metrics.hidden&&p.mapInset.hidden);
  s.destroy();
});

test('aircraft groups remember the last choice and only practice flights suppress wind and sensors', () => {
  const {s} = studio({practice:true}), p = s.panel;
  assert.equal(p.modelGroups.length, 2);
  const [practice, drone] = p.modelGroups;
  assert.equal(p.models.get('joby_s4').hidden, true);
  assert.equal(p.models.get('camera').hidden, false);
  s.windSpeed = 'light';
  const original = s.windSetting();
  practice.onclick();
  assert.equal(s.modelId, 'projectairsim_airtaxi');
  assert.equal(p.models.get('camera').hidden, true);
  assert.equal(p.models.get('joby_s4').hidden, false);
  assert.equal(p.sensorsToggle.hidden, true);
  assert.equal(p.weather.hidden, true);
  assert.equal(s.windSetting().speed_mps, 0);
  p.models.get('joby_s4').onclick();
  assert.equal(s.modelId, 'joby_s4');
  s.lockSetup(true);
  assert.equal(drone.disabled, true);
  s.lockSetup(false);
  drone.onclick();
  assert.equal(s.modelId, 'camera');
  assert.equal(p.sensorsToggle.hidden, false);
  assert.equal(p.weather.hidden, false);
  assert.deepEqual(s.windSetting(), original);
  practice.onclick();
  assert.equal(s.modelId, 'joby_s4');
  assert.equal(practice.getAttribute('aria-pressed'), 'true');
  assert.equal(drone.getAttribute('aria-pressed'), 'false');
  for (const family of ['multirotor', 'conventional', 'vdt']) {
    const plain = studio({family}).s;
    assert.equal(plain.panel.modelGroups?.length ?? 0, 0);
    assert.equal(plain.panel.models.size, 1);
  }
});

test('switching an exterior keeps start disabled until the selected model is visible, even out of order', async () => {
  const {s} = studio({practice:true}), p = s.panel;
  const loads = [];
  s.scene = {
    selectModel(){}, setScenario(){}, setWind(){},
    waitForAircraft(signal) {return new Promise((resolve, reject) => loads.push({resolve, reject, signal}));},
  };
  p.modelGroups[0].onclick();
  assert.equal(p.connect.disabled, true);
  assert.equal(p.swap.hidden, false);
  p.models.get('joby_s4').onclick();
  assert.equal(loads[0].signal.aborted, true);
  loads[0].resolve(); await Promise.resolve();
  assert.equal(p.connect.disabled, true);
  loads[1].resolve(); await Promise.resolve();
  assert.equal(p.connect.disabled, false);
  assert.equal(p.swap.hidden, true);
  p.modelGroups[1].onclick();
  loads[2].reject(new Error('unavailable')); await Promise.resolve();
  assert.equal(p.connect.disabled, true);
  assert.equal(p.connectionError.hidden, false);
  assert.equal(p.swap.hidden, true);
  p.models.get('camera').onclick();
  assert.equal(p.swap.hidden, false);
  loads[3].resolve(); await Promise.resolve();
  assert.equal(p.connect.disabled, false);
  assert.equal(p.connectionError.hidden, true);
});

test('both flight rooms show wind from the active aircraft and keep the weather display independent of instruments',()=>{
  for(const family of ['multirotor','conventional','vdt']){
    const {s}=studio({family}),p=s.panel;
    s.paintWeather(null);
    assert.match(p.conditions.textContent,/서풍.*270°.*3\.0/);
    assert.equal(p.conditions.hidden,false);
    p.showWeather.click();assert.equal(p.conditions.hidden,true);
    p.showWeather.click();assert.equal(p.conditions.hidden,false);
    s.paintWeather({vdt:{wind:{speed_mps:7.42,from_deg:45,ned_mps:[-5,-5,-1.5]}}});
    assert.match(p.conditions.textContent,/북동풍.*045°.*7\.4/);
    assert.match(p.conditions.textContent,/1\.5/);
    s.paintWeather({vdt:{wind:{speed_mps:0,from_deg:0}}});
    assert.match(p.conditions.textContent,/무풍/);
    assert.doesNotMatch(p.conditions.textContent,/045°|7\.4/);
    assert.equal(s.windSetting().speed_mps,3);
    s.destroy();
  }
});

test('practice keeps the edited wind distinct from the current gust and accepts server confirmation',()=>{
  const {s}=studio({practice:true}),p=s.panel,sent=[];
  const model=s.config.models.find(m=>m.id==='joby_s4');
  s.selectModel(model.id);
  assert.equal(p.windControls.hidden,true);
  model.wind_profiles=['steady','gust','veer'];
  s.updateSetup();s.paintWind();
  assert.equal(p.windControls.hidden,false);
  s.socket={readyState:s.window.WebSocket.OPEN,send:msg=>sent.push(JSON.parse(msg)),close(){}};
  s.state={live_wind:true,wind:{speed_mps:3,from_deg:270,kind:'steady'}};
  s.windProfile='gust';s.windFrom=90;p.windEditor.windSpeeds[2].click();
  p.windEditor.apply.click();
  assert.deepEqual(sent,[{type:'action',action:'wind',value:{speed_mps:6,from_deg:90,profile:'gust'}}]);
  s.paintWeather({live_wind:true,wind_target:{speed_mps:6,from_deg:90,kind:'gust'},
    wind:{speed_mps:9,from_deg:90,kind:'gust'}});
  assert.equal(s.windPending,null);
  assert.ok(p.windEditor.apply.disabled);
  assert.match(p.conditions.textContent,/9\.0/);
  s.socket=s.state=null;s.destroy();
});

test('a live wind edit is committed once, and only a server reading changes the air in the scene',()=>{
  for(const family of ['multirotor','conventional','vdt']){
    const {s}=studio({family}),p=s.panel,editor=p.windEditor,sent=[];
    const vdt=family==='vdt', start={speed_mps:3,from_deg:270};
    s.socket={readyState:s.window.WebSocket.OPEN,send:msg=>sent.push(JSON.parse(msg)),close(){}};
    s.state={live_wind:true,...(vdt?{vdt:{wind:start},wind_target:{...start,kind:'steady'}}:{wind:start})};
    s.paintWeather(s.state);
    assert.equal(p.windControls.hidden,false);
    editor.windSpeeds[2].click();editor.wind.value='45';editor.wind.onchange();
    assert.equal(sent.length,0);
    assert.match(p.conditions.textContent,/270°.*3\.0/);
    editor.apply.click();
    assert.deepEqual(sent,[{type:'action',action:'wind',value:{speed_mps:6,from_deg:45,...(vdt?{profile:'steady'}:{})}}]);
    const applied={speed_mps:6,from_deg:45};
    s.paintWeather({live_wind:true,...(vdt?{vdt:{wind:applied},wind_target:{...applied,kind:'steady'}}:{wind:applied})});
    assert.match(p.conditions.textContent,/045°.*6\.0/);
    s.state={live_wind:true,...(vdt?{vdt:{wind:applied},wind_target:{...applied,kind:'steady'}}:{wind:applied})};
    editor.windSpeeds[1].click();
    s.discardWindEdit();
    assert.equal(s.windSetting().speed_mps,6);
    assert.equal(sent.length,1);
    s.socket=s.state=null;s.destroy();
  }
});

test('the shared flight display applies quality and precipitation, never a stored station or a new wind on its own',()=>{
  const {s}=studio({practice:true}),p=s.panel;
  const choose=id=>p.lookButtons.find(b=>b.getAttribute('data-choice')===id).click();
  const wind=s.windSetting();
  choose('night');choose('rain');choose('high');
  assert.equal(s.look.quality,'high');
  assert.match(p.conditions.textContent,/밤.*비/);
  const amount=p.skyDialog.querySelector('.drs-rain-rate');
  amount.value='36';amount.onchange();
  assert.equal(s.look.station.rain_mm_h,36);
  assert.ok(s.look.station.snow_water_mm_h===0);
  assert.match(p.conditions.textContent,/36/);
  assert.equal(JSON.parse(s.window.localStorage.getItem('aerodt.drone.look')).station,undefined);
  assert.deepEqual(s.windSetting(),wind);
  choose('snow');
  assert.equal(s.look.station.rain_mm_h,0);
  assert.ok(s.look.station.snow_water_mm_h>0);
  choose('clear');assert.equal(s.look.station,undefined);
  s.selectModel('joby_s4');
  assert.match(p.conditions.textContent,/무풍/);
  s.destroy();
});

test('rain and snow have names on the English observer without changing flight parameters',()=>{
 const english={text:(_ko,en)=>en};
 for(const [key,ko,name] of [['rain','비','Rain'],['snow','눈','Snow']]){
   assert.equal(DroneStudio.prototype.lookWord.call(english,key,{label:ko}),name);
 }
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

test('manual preflight keeps server diagnostics inside the advanced disclosure and errors by the start button', () => {
  const {s} = studio({family:'vdt'});
  s.manualVdt = true;
  const setup = s.buildSetup();
  const details = setup.querySelector('details');
  assert.equal(Boolean(details.open), false);
  assert.ok(details.contains(s.panel.checks.at(-1)));
  assert.equal(details.contains(s.panel.connect), false);
  assert.equal(details.contains(s.panel.connectionError), false);
  s.paintReadiness();
  assert.equal(s.panel.checks[1].textContent, '준비');
  assert.equal(s.panel.connectionError.getAttribute('role'), 'alert');
});

test('manual gate uses the same ground action on touch and desktop and keeps Space for the FATO',async()=>{
  const {paintGate}=await import(new URL('solutions/aam/flight_simulation/ui/vdt_gate_controls.js',repo));
  const {s}=studio({family:'vdt'}),p=s.panel;
  s.manualVdt=true;
  s.config.site.manual_gate={gate:'G5',fato:'F1',seats:4,north_m:17,east_m:-41,heading_deg:113};
  s.buildSetup();
  assert.equal(p.passengers.value,'2');
  assert.equal(s.pose(0).east_m,-41);
  s.buildFlight();
  s.buildTouch();
  p.touchFlight.hidden=false;
  s.socket={readyState:s.window.WebSocket.OPEN};
  const sent=[];
  s.action=(...args)=>sent.push(args);
  function stage(stage,paused=false) {
    const ground_service={stage,gate:'G5',fato:'F1',charger:'C5',passengers:2,on_board:0,start_s:0,duration_s:0};
    s.state={phase:'ready',time_s:0,grounded:true,paused,battery_pct:91,ground_service};
    paintGate(s,s.state);
    s.paintTouch(s.state);
  }
  stage('gate');
  assert.equal(p.touchTakeoff.hidden,true);
  assert.equal(p.touchGround.textContent,'승객 탑승');
  s.takeoffOrLand();
  assert.deepEqual(sent,[]);
  p.touchGround.click();
  assert.deepEqual(sent.pop(),['ground','board']);
  stage('boarded',true);
  assert.ok(p.touchGround.disabled);
  s.legacyTow=true;
  stage('boarded');
  assert.ok(p.gate.main.hidden && p.touchGround.hidden);
  assert.match(p.gate.detail.textContent,/서버 갱신/);
  s.legacyTow=false;
  stage('taxi_out');
  assert.ok(p.touchGround.hidden);
  s.state.heading_deg=113;
  const drive=s.state.ground_service.drive={bearing_deg:113,remaining_m:34.5,speed_mps:1.2,can_dock:false};
  paintGate(s,s.state);
  s.paintTouch(s.state);
  assert.equal(s.canPilot,true);
  assert.equal(s.pilotGuide,'taxi');
  assert.equal(p.touchFlight.dataset.ground,'false');
  assert.equal(p.pilotPad.hidden,false);
  assert.match(p.touchState.textContent,/F1.*34.5 m/);
  assert.ok(p.touchGround.hidden);
  s.takeoffOrLand();
  assert.deepEqual(sent,[]);
  Object.assign(drive,{remaining_m:4.5,dock_radius_m:6.64,speed_mps:1.2,can_dock:false});
  paintGate(s,s.state);
  s.paintTouch(s.state);
  assert.match(p.touchState.textContent,/멈추|정지|놓으/);
  s.takeoffOrLand();
  assert.deepEqual(sent,[]);
  Object.assign(drive,{speed_mps:0,can_dock:true});
  paintGate(s,s.state);
  s.paintTouch(s.state);
  assert.equal(p.takeoff.hidden,false);
  assert.equal(p.mainActions.hidden,false);
  assert.equal(p.touchTakeoff.hidden,false);
  assert.match(p.touchState.textContent,/이륙 가능/);
  p.touchTakeoff.click();
  s.state.time_s=2;
  s.takeoffOrLand();
  assert.deepEqual(sent.splice(0),[['takeoff'],['takeoff']]);
  delete drive.dock_radius_m;
  paintGate(s,s.state);
  assert.equal(p.takeoff.hidden,true,'older servers still require the parking command');
  Object.assign(drive,{dock_radius_m:6.64});
  s.state.ground_service.carrier={phase:'loaded'};
  Object.assign(drive,{remaining_m:.8,speed_mps:0,can_dock:true});
  paintGate(s,s.state);
  s.paintTouch(s.state);
  assert.equal(p.touchGround.hidden,false);
  assert.equal(p.touchGround.textContent,'장비 분리');
  assert.equal(p.touchTakeoff.hidden,true);
  s.takeoffOrLand();
  assert.deepEqual(sent,[]);
  assert.match(p.touchState.textContent,/기수 113°/);
  p.touchGround.click();
  assert.deepEqual(sent.pop(),['ground','dock']);
  s.state.paused=true;
  assert.equal(s.canPilot,false);
  stage('departure');
  s.state.ground_service.carrier={phase:'clear'};
  paintGate(s,s.state);
  s.paintTouch(s.state);
  assert.equal(p.takeoff.hidden,false);
  assert.equal(p.touchTakeoff.hidden,false);
  assert.ok(p.gate.second.hidden && p.touchSecondary.hidden);
  assert.match(p.gate.detail.textContent,/이륙 가능/);
  s.state.ground_service.carrier.phase='parked';
  paintGate(s,s.state);
  assert.equal(p.gate.second.hidden,false);
  s.takeoffOrLand();
  assert.deepEqual(sent.pop(),['takeoff']);
  for (const [where,action] of [['arrival','taxi_in'],['unload','alight'],['service','charge'],['charging','disconnect']]) {
    stage(where);
    p.gate.main.click();
    assert.deepEqual(sent.pop(),['ground',action]);
    assert.ok(p.touchTakeoff.hidden);
  }
  s.state.phase='flying';
  paintGate(s,s.state);
  assert.ok(p.gate.root.hidden && !p.pilotPad.hidden && !p.takeoff.hidden && !p.return.hidden);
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

test('one prepared aircraft offers landing gear appearances as one mass and one flight model', () => {
  const {s} = studio({family:'vdt'});
  s.manualVdt = true;
  const base = s.config.models[0];
  Object.assign(base, {name:'KP-2A', name_en:'KP-2A', mass_kg:2192.8, exteriors:[
    {exterior:'wheels', name:'KP-2A', name_en:'KP-2A', purpose:'바퀴 착륙장치'},
    {exterior:'skid', name:'KP2A-SKID', name_en:'KP2A-SKID', purpose:'스키드 착륙장치'},
  ]});
  for (const [language, label, wheel, skid] of [
    ['ko', 'KP-2A 외형 선택', '바퀴형', '스키드형'],
    ['en', 'KP-2A appearance', 'Wheels', 'Skids'],
  ]) {
    s.language = language;
    const root = s.buildSetup();
    const looks = root.querySelector('.drs-models');
    assert.equal(looks.getAttribute('aria-label'), label);
    assert.equal(root.querySelectorAll('.drs-model-mass').length, 1);
    assert.equal(looks.querySelectorAll('strong')[0].textContent, wheel);
    assert.equal(looks.querySelectorAll('strong')[1].textContent, skid);
    assert.equal(s.panel.models.size, 2);
    const picks = [];
    s.selectModel = (...args)=>picks.push(args);
    for (const option of s.panel.models.values()) option.onclick();
    assert.deepEqual(picks, [[base.id, 'wheels'], [base.id, 'skid']]);
  }
});

test('a steady flight does not dirty the hidden controls and flight indicators every HUD tick',()=>{
  const {s}=studio({touch:true}),p=s.panel;
  s.paintMinimap=()=>{};
  s.socket={readyState:s.window.WebSocket.OPEN,close(){}};
  s.state={phase:'flying',grounded:false,heading_deg:35,altitude_m:6,battery_pct:90,north_mps:0,east_mps:0,
    distance_m:0,time_s:5,gimbal_deg:0,paused:false,mission:{index:0,complete:false}};
  s.paintHud(s.state);
  const fields=[[p.sightRing,'hidden'],[p.takeoff,'disabled'],[p.return,'disabled'],[p.phase.dataset,'phase'],
    [p.values.battery.dataset,'low'],[p.mission.dataset,'complete'],[p.progress,'hidden'],[p.missionTask,'hidden']];
  let writes=0;
  for(const [node,key] of fields){
    let value=node[key];
    Object.defineProperty(node,key,{configurable:true,get:()=>value,set:v=>{value=v;writes++;}});
  }
  s.paintHud(s.state);assert.equal(writes,0);
  s.paintHud({...s.state,paused:true,battery_pct:8});
  assert.equal(p.values.battery.dataset.low,'true');
  assert.equal(p.takeoff.disabled,true);
  s.destroy();
});

test('in turbulence the wind numbers hold long enough to be read while the arrow follows every repaint',()=>{
  const {s}=studio({family:'vdt'}),p=s.panel,line=p.conditions.querySelector('.drs-air-line'),arrow=p.conditions.querySelector('.drs-wind-arrow');
  s.paintMinimap=()=>{};
  s.socket={readyState:s.window.WebSocket.OPEN,close(){}};
  const flying=k=>({phase:'flying',grounded:false,heading_deg:35,altitude_m:60,battery_pct:90,north_mps:0,east_mps:0,distance_m:0,
    time_s:20+k*.09,gimbal_deg:0,paused:false,mission:{index:0,complete:false},live_wind:true,wind_turbulence:true,
    vdt:{wind:{profile:'turbulence',speed_mps:6+k/10,from_deg:200+k,ned_mps:[5,3,-.3]}}});
  const words=[],turns=[];
  for(let k=0;k<24;k++){
    s.state=flying(k);s.lastHud=1000+k*90;s.paintHud(s.state);
    words.push(line.textContent);turns.push(arrow.style.transform);
  }
  assert.equal(new Set(turns).size,24);
  assert.ok(new Set(words).size<=9,'the numbers changed '+new Set(words).size+' times in two seconds');
  assert.ok(new Set(words).size>=6,'the numbers stopped');
  // A new setting or weather shows at once, whenever it is chosen.
  s.state=flying(60);s.paintWeather(s.state);
  assert.match(line.textContent,/12\.0 m\/s/);
  s.socket=s.state=null;s.destroy();
});

test('runway controls explain the exact block and never send a disabled takeoff on Space', () => {
  const {s}=studio({family:'conventional'}), p=s.panel, sent=[];
  s.socket={readyState:s.window.WebSocket.OPEN};
  s.action=id=>sent.push(id);
  s.paintMinimap=()=>{};
  s.config.site.runway={length_m:160};
  const show=changes=>{
    s.state={phase:'ready',grounded:true,on_runway:true,along_runway_m:137.43,heading_deg:16,north_mps:0,east_mps:0,altitude_m:0,time_s:0,...changes};
    s.syncPilot();s.paintHud(s.state);
  };
  for(const [block,explanation] of [['short_runway',/활주로 부족/],['battery',/배터리/],['heading',/활주로 방향/],['off_runway',/활주로 안/]]){
    show({departure_assist_block:block});
    assert.equal(p.takeoff.disabled,true);
    assert.match(p.pilotHint.textContent,explanation);
    s.takeoffOrLand();
    assert.equal(sent.length,0);
  }
  assert.match(p.runwayRemaining.textContent,/23 m/);
  show({on_runway:false});
  assert.equal(p.runwayRemaining.hidden,true);
  assert.equal(p.takeoff.disabled,true);
  show({along_runway_m:0});
  assert.equal(p.takeoff.disabled,false);
  s.takeoffOrLand();
  show({grounded:false,phase:'flying',departure_assist:true,departure_assist_block:'short_runway'});
  assert.equal(p.takeoff.disabled,false);
  s.takeoffOrLand();
  assert.deepEqual(sent,['takeoff','cancel_assist']);
  show({grounded:false,phase:'flying'});
  assert.ok(p.runwayRemaining.hidden&&p.takeoff.hidden);
  assert.match(p.pilotHint.textContent,/A\/D.*←\/→/);
  assert.doesNotMatch(p.pilotHint.textContent,/에일러론|뱅크|방향타/);
});

test('the only pause button stays beside the flight timer outside the scrolling controls', () => {
  for(const family of ['multirotor','conventional','vdt']){
    const {s}=studio({family}), p=s.panel;
    assert.ok(s.flightPanel.head.contains(p.pause),family);
    assert.equal(s.root.querySelectorAll('button').filter(b=>b===p.pause).length,1);
    assert.equal(p.pause.getAttribute('aria-keyshortcuts'),'P');
    assert.equal(p.pilot.contains(p.pause),false);
    if(family!=='conventional')assert.ok(p.pilot.contains(p.return)&&p.pilot.contains(p.takeoff));
  }
});

test('the active mode, tilt angle and next conversion read separately in the pilot panel',()=>{
  const {s}=studio({family:'vdt'});
  const state={phase:'flying',altitude_m:2,flight_regime:'hover',vdt:{tilt_from_vertical_deg:[0,0]}};
  s.paintConversion(state);
  assert.match(s.panel.regime.textContent,/수직 비행.*틸트.*0°/);
  assert.match(s.panel.regime.title,/수직.*0°.*90°/);
  assert.equal(s.panel.cruise.textContent,'고도 4 m부터');
  s.paintConversion({...state,altitude_m:8,vdt:null});
  assert.equal(s.panel.cruise.textContent,'순항으로 전환');
  assert.equal(s.panel.cruise.dataset.shortcut,'T');
  s.paintConversion({...state,altitude_m:8,cruise_requested:true});
  assert.match(s.panel.cruise.textContent,/수직 비행으로/);
  s.paintConversion({...state,altitude_m:8,flight_regime:'cruise',vdt:{tilt_from_vertical_deg:[89,88]}});
  assert.match(s.panel.regime.textContent,/^순항.*틸트.*좌 89°.*우 88°/);
  s.paintConversion({...state,altitude_m:8,flight_regime:'transition_to_cruise',vdt:{tilt_from_vertical_deg:[40,40]}});
  assert.equal(s.panel.regime.textContent,'천이 중, 틸트 40°');
  assert.equal(s.panel.wingLine.hidden,true);
});

test('an air taxi says the height its own flight gives, what it holds on the wing and how far it needs to stop',()=>{
  const {s}=studio({practice:true});
  s.selectModel('joby_s4');
  Object.assign(s.model,{cruise_supported:true,cruise_height_m:3,hand_cruise:{lowest_m:30}});
  s.updateSetup();
  s.socket={readyState:s.window.WebSocket.OPEN};s.send=()=>{};
  s.state={phase:'flying',altitude_m:2,flight_regime:'hover',tilt_deg:0,mission:{}};
  s.paintConversion(s.state);
  assert.equal(s.panel.cruise.textContent,'고도 3 m부터');
  assert.equal(s.canConvert,false);
  s.state={...s.state,altitude_m:2.98};
  s.paintConversion(s.state);
  assert.equal(s.canConvert,true,'the height a take-off ends at is kept to a hand\'s breadth, not to the millimetre');
  s.state={...s.state,altitude_m:3.1};
  s.paintConversion(s.state);
  assert.equal(s.panel.cruise.textContent,'순항으로 전환');
  assert.equal(s.canConvert,true);
  s.state={...s.state,altitude_m:40,flight_regime:'cruise',cruise_requested:true,speed_goal_mps:46,stopping_way_m:743.2};
  s.paintConversion(s.state);
  assert.equal(s.panel.wingLine.hidden,false);
  assert.equal(s.panel.wingLine.textContent,'유지 속도 46 m/s, 정지 거리 740 m');
  s.scenarioId='waypoints';
  s.paintConversion({...s.state,cruise_requested:false});
  assert.equal(s.panel.cruise.textContent,'자유 비행 전용');
  s.scenarioId='free';
  delete s.model.cruise_supported;delete s.model.hand_cruise;
  s.updateSetup();
  assert.equal(s.panel.vtolControls.hidden,true,'an aircraft without a wing to fly on has no such button');
});

test('the KP-2 room flies the set-up chosen in it: the start waits for the server, a refusal keeps the one before',async()=>{
  const {window,document}=page();
  const s=new DroneStudio({document,window,host:new Element('div'),family:'vdt',prepared:{setup:{model:'kp2a_v04'}}});
  const asked=[],answers=[];
  const kept={version:1,model:'kp2a_v04',values:{mass:2300}};
  s.prepared={setup:{model:'kp2a_v04'},receipt:{aero_name:'기본 DB',revision:'a',mass_kg:2192.76},
    setups:[{name:'',setup:{model:'kp2a_v04'}},{name:'무거운 기체',setup:kept}],
    preview:setup=>{asked.push(setup);const answer=Promise.withResolvers();answers.push(answer);return answer.promise;}};
  s.config={models:[{id:'kp2a_v04',mass_kg:2192.76}]};
  s.panel={connect:{},connectionError:{},aeroData:{},aeroName:document.createElement('strong'),mass:document.createElement('span')};
  s.padReady=true;s.cue=()=>{};
  const row=s.buildSetupChoice(),select=s.panel.setupSelect;
  assert.equal(row.children[0].textContent,'설정');
  Object.assign(s.panel,{wind:{},windSpeeds:[],scenarioSelect:{},modelGroups:[],models:new Map(),launchButtons:[],setup:{querySelectorAll:()=>[]}});
  s.lockSetup(true);
  assert.equal(select.disabled,true,'the flight being made ready flies what stands there');
  s.lockSetup(false);
  assert.equal(select.disabled,false);
  assert.deepEqual(select.children.map(option=>[option.value,option.textContent]),[['','기본'],['무거운 기체','무거운 기체']]);
  select.value='무거운 기체';
  const change=s.chooseSetup(select.value);
  assert.equal(s.panel.connect.disabled,true,'not with values the server has not read');
  assert.deepEqual(asked,[kept]);
  answers[0].resolve({aero_name:'시험 DB',revision:'b',mass_kg:2300});
  await change;
  assert.equal(s.panel.connect.disabled,false);
  assert.deepEqual([s.prepared.setup,s.prepared.setupName,s.config.models[0].mass_kg],[kept,'무거운 기체',2300]);
  assert.deepEqual([s.panel.aeroName.textContent,s.panel.mass.textContent],['시험 DB','2,300 kg']);
  select.value='';
  const refused=s.chooseSetup('');
  answers[1].reject(new Error('구성 데이터 불러오기 실패'));
  await refused;
  assert.deepEqual([s.prepared.setupName,select.value,s.panel.connect.disabled],['무거운 기체','무거운 기체',false]);
  assert.deepEqual([s.panel.connectionError.hidden,s.panel.connectionError.textContent],[false,'구성 데이터 불러오기 실패']);
});

test('an air taxi that waits of its own accord says why, once; a take-off pressed twice is asked for once',()=>{
  const {s}=studio({practice:true});
  const sockets=[],sent=[],cues=[];
  s.window.location={href:'http://127.0.0.1:8766/'};
  s.window.WebSocket=class{static OPEN=1;constructor(){this.readyState=1;sockets.push(this);}send(text){sent.push(JSON.parse(text));}close(){}};
  s.connect();
  const [socket]=sockets,told=message=>socket.onmessage({data:JSON.stringify(message)});
  const wind={speed_mps:0,from_deg:0};
  const sample=more=>({type:'state',frame:1,state:{time_s:1,phase:'ready',grounded:true,mission:{index:0},wind,wind_target:wind,...more}});
  s.cue=name=>cues.push(name);
  s.scene={clearFlight(){},setScenario(){},setWaypoint(){},setWind(){},setView(){},reducedMotion:true};
  told({type:'ready',run_id:'one'});
  told(sample());
  const actions=()=>sent.filter(message=>message.type==='action').map(message=>message.action);
  s.takeoffOrLand();
  told(sample({time_s:1.1}));
  s.takeoffOrLand();
  assert.deepEqual(actions(),['takeoff'],'the server would refuse the second');
  told(sample({time_s:2.2}));
  s.takeoffOrLand();
  assert.deepEqual(actions(),['takeoff','takeoff'],'it still stands: asked again');
  told({type:'ready',run_id:'two'});
  told(sample({time_s:2.4}));
  s.takeoffOrLand();
  assert.equal(actions().length,3,'the next flight counts anew');

  const notice=s.panel.notice,air={phase:'flying',grounded:false};
  for(const [why,words] of [['high_ground',/높은 지면, 착륙 불가/],['way_home',/직선 복귀 고도/],['closed_ahead',/전방 지형/]]){
    told(sample({...air,time_s:60}));
    notice.textContent='';cues.length=0;
    told(sample({...air,time_s:61,stays_for:why}));
    assert.match(notice.textContent,words);
    assert.ok(cues.includes('ntf.error'));
    notice.textContent='';
    told(sample({...air,time_s:62,stays_for:why}));
    assert.equal(notice.textContent,'',why+': said once');
  }
  s.destroy();
});

test('what a mission asks is said in short noun phrases, with the radius it is flown in',()=>{
  const {s}=studio();
  s.config.site.range_m=220;
  s.config.scenarios.push({id:'waypoints',name:'경유점',description:'공중 경유점을 번호 순서대로 통과',waypoints:[]});
  const says=(id,language)=>{s.scenarioId=id;s.language=language;s.updateSetup();return s.panel.scenarioSelect.title;};
  assert.match(says('free','ko'),/^자유롭게, 비행장 밖 비행 가능, /);
  assert.match(says('waypoints','ko'),/통과, 이륙점에서 훈련 반경 220 m, /);
  for(const id of ['free','waypoints'])assert.doesNotMatch(says(id,'ko'),/니다|세요|\./);
  assert.match(says('waypoints','en'),/Training radius 220 m/);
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

test('a flight by hand begins in the seat, as soon as its cabin has come; a drone\'s begins behind it',()=>{
  const {s}=studio({practice:true});
  s.scene={setView(){},reducedMotion:true,hasCabin:false};
  s.socket={readyState:s.window.WebSocket.OPEN};s.state={phase:'ready',grounded:true,mission:{}};
  s.chooseView('top');
  s.showFirstView();
  assert.equal(s.view,'chase','a drone');
  s.selectModel('joby_s4');
  s.model.cockpit=true;
  s.showFirstView();
  assert.equal(s.view,'chase','the cabin is on its way');
  s.cabinReady();
  assert.equal(s.view,'pilot');
  s.scene.hasCabin=true;
  s.chooseView('chase');
  s.cabinReady();
  assert.equal(s.view,'chase','a view chosen since then stays');
  s.showFirstView();
  assert.equal(s.view,'pilot');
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

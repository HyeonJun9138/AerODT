import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {AHEAD, ViewAhead, groundAhead} from '../../../visualization/web/view_ahead.js';
import {TRAVEL, parting} from '../../../visualization/web/approach_path.js';
import {rideWorld, size, minus} from './ride_world.mjs';

// A globe whose pieces are chosen by which camera looks, as Cesium's: `needs(camera)` are the pieces, loaded or not.
function ground(needs, {slice = 1} = {}) {
  const log = [], provider = {initialize() {log.push('initialize');}, endUpdate() {log.push('drawn');}};
  const surface = {_tileProvider: provider, _tilesToRender: [], _tileLoadQueueHigh: [], _tileLoadQueueMedium: [], _tileLoadQueueLow: [],
    _loadQueueTimeSlice: slice, _lastSelectionFrameNumber: 7};
  const globe = {_surface: surface, maximumScreenSpaceError: 6, loadingDescendantLimit: 20, tileCacheSize: 400,
    beginFrame() {provider.initialize(); surface._tileLoadQueueHigh.length = 0;}, update() {},
    render(frame) {
      surface._tilesToRender.length = 0;
      for (const tile of needs(frame.camera)) {
        tile._lastSelectionResult = 'looked at'; tile._lastSelectionResultFrame = frame.frameNumber;
        surface._tilesToRender.push(tile); if (!tile.loaded) surface._tileLoadQueueHigh.push(tile);
      }
      surface._lastSelectionFrameNumber = frame.frameNumber; frame.commandList.push('a draw'); provider.endUpdate(frame);
    },
    endFrame() {log.push(['loaded for', surface._loadQueueTimeSlice, globe.maximumScreenSpaceError, globe.loadingDescendantLimit]);}};
  const own = {name: 'own'}, ahead = {name: 'ahead', timeSinceMoved: 0};
  const frameState = {camera: own, cullingVolume: 'own', passes: {render: false, pick: true}, commandList: ['kept'], frameNumber: 8};
  const scene = {globe, frameState, preloadFlightCamera: ahead, preloadFlightCullingVolume: 'there',
    updateFrameState() {frameState.camera = own; frameState.cullingVolume = 'own';}};
  return {scene, globe, surface, provider, frameState, log, ahead};
}

test('a look ahead loads the ground of another view and leaves the picture as it was', () => {
  const parent = {_lastSelectionResult: 'refined', _lastSelectionResultFrame: 7}, here = {parent, loaded: true, _lastSelectionResult: 'rendered', _lastSelectionResultFrame: 7};
  const there = {parent, loaded: false};
  const g = ground(camera => (camera.name === 'ahead' ? [there] : [here]));
  g.surface._tilesToRender.push(here);
  const {initialize, endUpdate} = g.provider, kept = {active: true};
  assert.equal(groundAhead(g.scene, g.ahead, 'there', {error: 2, ms: 4, kept}), 1, 'a piece is missing');
  assert.deepEqual(g.log, [['loaded for', 4, 2, 1000]], 'nothing drawn, and nothing taken from the picture that follows');
  assert.deepEqual(g.surface._tilesToRender, [here]);
  assert.deepEqual([here._lastSelectionResult, here._lastSelectionResultFrame, parent._lastSelectionResult, parent._lastSelectionResultFrame, there._lastSelectionResultFrame], ['rendered', 7, 'refined', 7, undefined]);
  assert.deepEqual([g.globe.maximumScreenSpaceError, g.globe.loadingDescendantLimit, g.surface._loadQueueTimeSlice, g.surface._lastSelectionFrameNumber, kept.active], [6, 20, 1, 7, true]);
  assert.deepEqual(g.frameState.commandList, ['kept']);assert.deepEqual(g.frameState.passes, {render: false, pick: true});
  assert.equal(g.provider.initialize, initialize);assert.equal(g.provider.endUpdate, endUpdate);
  there.loaded = true;assert.equal(groundAhead(g.scene, g.ahead, 'there'), 0);
  there.loaded = false;there.data = {terrainState: 0};assert.equal(groundAhead(g.scene, g.ahead, 'there'), 0, 'a piece the provider does not have is not waited for');
});

test('an engine without those parts, or one that fails, is left alone', () => {
  assert.equal(groundAhead({globe: {}, frameState: {passes: {}, commandList: []}, updateFrameState() {}}, {}, 'there'), null);
  const g = ground(() => {throw Error('no');}), {endUpdate} = g.provider;
  assert.equal(groundAhead(g.scene, g.ahead, 'there'), null);
  assert.equal(g.provider.endUpdate, endUpdate);assert.equal(g.globe.maximumScreenSpaceError, 6);
  const ahead = new ViewAhead(g.scene);ahead.step(0, {error: 2, waiting: true});ahead.step(33, {error: 2, waiting: true});
  assert.equal(ahead.off, true);assert.equal(ahead.stands, true, 'the way is not held up for it');
});

test('the end of a way stands when its ground and its city have come; the city and the room are given back', () => {
  const piece = {loaded: false}, g = ground(() => [piece]), tile = {_contentState: 0}, late = {_contentState: 0};
  const city = {preloadFlightDestinations: false, cullRequestsWhileMoving: false, _requestedTiles: [{_contentState: 0}], totalMemoryUsageInBytes: 10, cacheBytes: 100};
  const ahead = new ViewAhead(g.scene, {city: () => city}), step = (now, waiting = true) => ahead.step(now, {error: 2, waiting});
  step(0);
  assert.deepEqual([city.preloadFlightDestinations, city.cullRequestsWhileMoving, g.globe.tileCacheSize, g.ahead.timeSinceMoved], [true, false, 400 + AHEAD.room, 60]);
  assert.equal(ahead.wanted.size, 0, 'what the last picture asked for is not the end of the way');
  city._requestedTiles = [tile];step(33);assert.equal(ahead.stands, false);
  tile._contentState = 1;city._requestedTiles = [];piece.loaded = true;step(66);step(99);step(132);step(165);assert.equal(ahead.stands, false, 'still on its way');
  tile._contentState = 3;step(198);city._requestedTiles = [late];step(231);assert.equal(ahead.stands, false, 'it named another one');
  late._contentState = 3;city._requestedTiles = [];for (let k = 0; k < AHEAD.still; k += 1) step(264 + 33 * k);
  assert.equal(ahead.stands, true);
  step(400, false);assert.equal(city.cullRequestsWhileMoving, true, 'on the way, what is rushed past is not asked for');
  ahead.rest(433);assert.deepEqual([city.preloadFlightDestinations, city.cullRequestsWhileMoving, ahead.stands], [false, false, false]);
  ahead.rest(433 + AHEAD.keptMs - 1);assert.equal(g.globe.tileCacheSize, 400 + AHEAD.room);
  ahead.rest(433 + AHEAD.keptMs);assert.equal(g.globe.tileCacheSize, 400);
  city.totalMemoryUsageInBytes = 95;step(9000);assert.equal(city.preloadFlightDestinations, false, 'no second place where the first fills the memory');
});

test('while a view waits its ground is taken further between two pictures, until the next one is due', () => {
  const piece = {loaded: false}, g = ground(() => [piece]), turns = [], asked = () => g.log.filter(Array.isArray);let at = 0, out = 0;
  const ahead = new ViewAhead(g.scene, {clock: () => at, later: run => turns.push(run), requests: {update() {out += 1;}}});
  const turn = ms => {at += ms;turns.shift()();};
  ahead.step(0, {error: 2, waiting: true});assert.equal(asked().length, 1);assert.equal(turns.length, 1);
  turn(8);turn(8);assert.equal(asked().length, 3);assert.equal(out, 2);assert.equal(asked()[1][1], AHEAD.betweenMs);
  turn(AHEAD.pictureMs - AHEAD.spareMs);assert.equal(asked().length, 3, 'the next picture is on time');assert.equal(turns.length, 0);
  at = 33;ahead.step(33, {error: 2, waiting: true});piece.loaded = true;turn(4);assert.equal(ahead.missing, 0);assert.equal(turns.length, 0, 'nothing left to do');
  piece.loaded = false;at = 66;ahead.step(66, {error: 2, waiting: false});assert.equal(turns.length, 0, 'on the way the pictures come first');assert.equal(asked().at(-1)[1], AHEAD.goingMs);
  ahead.step(66 + AHEAD.goingEveryMs - 1, {error: 2});assert.equal(asked().length, 6);
});

test('under the still of a cut it is the ground of the picture itself, and the city is left to its own', () => {
  const looked = [], g = ground(camera => {looked.push(camera.name);return [{loaded: false}];}), city = {preloadFlightDestinations: false};
  const ahead = new ViewAhead(g.scene, {city: () => city, clock: () => 0, later() {}});
  ahead.step(0, {error: 2, waiting: true, here: true});
  assert.deepEqual(looked, ['own']);assert.equal(city.preloadFlightDestinations, false);assert.equal(g.globe.tileCacheSize, 400);
  ahead.step(33, {error: 2, waiting: true});assert.equal(looked.at(-1), 'ahead');assert.equal(city.preloadFlightDestinations, true);
  ahead.rest(66);assert.equal(g.frameState.camera.name, 'own');
});

test('a cut stops repeated idle work when the same ground is waiting and revisits it next frame', () => {
  const turns=[];let left=8,passes=0;
  const g=ground(()=>{passes++;return Array.from({length:left},()=>({loaded:false}));});
  const ahead=new ViewAhead(g.scene,{clock:()=>0,later:f=>turns.push(f)});
  const here={error:2,here:true,waiting:true};
  ahead.step(0,here);
  turns.shift()();
  assert.equal(passes,2);assert.equal(turns.length,0);
  ahead.step(34,here);
  for(let j=0;j<AHEAD.extraHere;j++){left--;turns.shift()();}
  assert.equal(turns.length,0);assert.equal(ahead.missing,left);
  ahead.step(68,here);
  assert.equal(turns.length,1);
  ahead.rest(69);turns.shift()();
  assert.equal(passes,4+AHEAD.extraHere);
});

test('a busy handover limits duplicate ground passes but keeps the next destination and city priority', () => {
  const seen=[],later=[],city={cacheBytes:1},g=ground(camera=>{seen.push(camera.name);return [{loaded:false}];});
  const ahead=new ViewAhead(g.scene,{clock:()=>0,city:()=>city,later:fn=>later.push(fn)});
  const here={error:2,waiting:true,here:true,cpuMs:46};
  for(const t of [0,36,80])ahead.step(t,here);
  assert.deepEqual(seen,['own']);
  assert.equal(later.length,0);
  assert.equal(city.aerodtFirst,AHEAD.cityFirst);
  ahead.step(105,here);
  assert.deepEqual(seen,['own','own'],'normal terrain pass still has a bounded head start');
  ahead.step(110,{...here,cpuMs:12});
  ahead.step(111,{...here,here:false});
  ahead.step(115,here);
  later.shift()();
  assert.equal(later.length,0,'an already posted task cannot add work to the next busy frame');
  assert.deepEqual(seen,['own','own','ahead','own']);
  ahead.step(118,{...here,here:false});
  assert.equal(seen.at(-1),'ahead');
  assert.equal(later.length,1);
  ahead.rest(120);
  later.shift()();
  assert.equal(city.aerodtFirst,0);
  assert.equal(seen.length,5);
});

test('the view leaves one aircraft as gently as it comes to the other', () => {
  assert.equal(parting(0), 1);assert.equal(parting(.45), 0);assert.equal(parting(1), 0);
  for (let k = 1; k <= 45; k += 1) assert.ok(parting(k / 100) <= parting((k - 1) / 100));
});

// The map's real frames: an aircraft is followed at 60 m/s eastward and one 1.2 km away, flying westward, is pressed.
function pressed({stands = () => true} = {}) {
  const w = rideWorld({eye: {x: 0, y: -90, z: 330}}), {globe} = w, a = w.add('A', {x: 0, y: 0, z: 300}), b = w.add('B', {x: 900, y: 800, z: 320});
  Object.assign(globe, {operationsView: true, handheld: false});globe.viewer.scene.preloadFlightCamera = {};globe.preloadDestination = pose => {w.ahead = {...pose.position};};
  globe.stepAhead = () => {};globe.viewAhead = {get stands() {return stands();}, rest() {}};
  const fly = () => {a.position.x += 1;b.position.x -= 1;w.frame();};
  w.as(() => globe.select('A', {focus: true}));for (let k = 0; k < 400 && !globe.tracking; k += 1) w.frame();
  for (let k = 0; k < 60; k += 1) fly();
  return {w, globe, a, b, fly};
}
test('from near by the picture goes on until the end of the way is there, then the view travels without a jolt', () => {
  let there = false;const {w, globe, a, b, fly} = pressed({stands: () => there});
  assert.equal(globe.tracking, true);
  const side = minus(w.camera.positionWC, a.position);
  w.as(() => globe.select('B', {focus: true}));
  assert.ok(globe.approach.ahead && globe.approach.prepareUntil);assert.equal(globe.selected, 'B', 'it is marked at once');
  for (let k = 0; k < 20; k += 1) {fly();assert.ok(size(minus(minus(w.camera.positionWC, a.position), side)) < 1.5, 'still beside the first');}
  assert.ok(size(minus(w.ahead, b.position)) < 250 && w.ahead.x < b.position.x, 'the place ahead of where it will be is loaded');
  there = true;let last = {...w.camera.positionWC}, step = null, most = 0;fly();
  for (let k = 0; k < 400 && globe.approach; k += 1) {
    const now = {...w.camera.positionWC}, moved = minus(now, last);
    if (step) most = Math.max(most, size(minus(moved, step)));else assert.ok(Math.abs(moved.x - 1) < .5, 'it sets out with the speed it had');
    step = moved;last = now;fly();
  }
  assert.equal(globe.tracking, true);assert.ok(size(minus(w.camera.positionWC, b.position)) < 200);
  assert.ok(most < 3, `${most} m a picture faster or slower from one picture to the next`);
});
test('the wait has an end, and a hand or another press ends it', () => {
  const {w, globe, fly} = pressed({stands: () => false});
  w.as(() => globe.select('B', {focus: true}));const {prepareUntil, startedAt} = globe.approach;
  assert.equal(prepareUntil - startedAt, TRAVEL.waitMs);
  for (let k = 0; k < 90; k += 1) fly();
  assert.equal(globe.approach.prepareUntil, 0, 'it sets out all the same');
  w.as(() => globe.stopTracking());assert.equal(globe.approach, null);
});
test('from far off nothing is flown over, on the maps of a watched and of a simulated day alike', () => {
  const web = file => readFileSync(new URL('../../../visualization/web/' + file, import.meta.url), 'utf8');
  assert.ok(TRAVEL.handheldMetres < TRAVEL.metres);
  assert.doesNotMatch(web('globe.js'), /monitor_replay&&!this\.heldPicture|monitor&&/, 'one way for both');
});

test('ground and city come side by side: the city is asked for first, and places are left free for it', () => {
  const left = [], city = {_requestedTiles: [{_contentState: 0}], cacheBytes: 1}, g = ground(() => [{loaded: false}]);
  const ahead = new ViewAhead(g.scene, {city: () => city, clock: () => 0, later() {}, gate: {leaving(places, ask) {left.push(places);ask();}}});
  ahead.step(0, {error: 2, waiting: true, here: true});
  assert.equal(city.aerodtFirst, AHEAD.cityFirst);assert.deepEqual(left, [AHEAD.cityFirst]);
  city._requestedTiles[0]._contentState = 1;ahead.step(33, {error: 2, waiting: true, here: true});assert.equal(left.length, 1, 'all of it is on its way');
  ahead.step(66, {error: 2, waiting: false});assert.equal(city.aerodtFirst, 0);
  ahead.step(99, {error: 2, waiting: true});assert.equal(city.aerodtFirst, AHEAD.cityFirst);ahead.rest(132);assert.equal(city.aerodtFirst, 0);
});

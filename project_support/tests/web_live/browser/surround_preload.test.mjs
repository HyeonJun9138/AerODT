// What is round a viewer who stands still is loaded before they turn to it
// (digital_twin/visualization/web/surround_preload.js), and the drone field's pilot view uses it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SURROUND, SurroundPreload, surroundHeadings} from '../../../../digital_twin/visualization/web/surround_preload.js';

const read = path => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
// A look round whose every look is loaded `after(heading, visit)` looks of that heading.
function rig({after = () => 1, settings} = {}) {
  const log = [], visits = new Map();
  let rests = 0, last = null;
  const preload = new SurroundPreload({
    look: (heading, pitch) => {last = heading; visits.set(heading, (visits.get(heading) ?? 0) + 1); log.push([heading, pitch]);},
    loaded: () => visits.get(last) >= after(last),
    rest: () => {rests++;},
    ...(settings ? {settings} : {}),
  });
  const run = frames => {let looked = 0; for (let k = 0; k < frames; k++) if (preload.step()) looked++; return looked;};
  return {preload, log, run, get rests() {return rests;}, visits};
}

test('the looks cover the full circle with overlap, more of them for a narrower picture', () => {
  for (const fov of [60, 75, 90, 110]) {
    const headings = surroundHeadings(fov), step = 360 / headings.length;
    assert.ok(step <= fov * SURROUND.overlap + 1e-9, `${fov}: neighbours overlap`);
    assert.equal(headings[0], 0);
    assert.ok(headings.every((h, i) => Math.abs(h - i * step) < 1e-9 && h < 360));
  }
  assert.equal(surroundHeadings(90).length, 6);
  assert.equal(surroundHeadings(60).length, 8);
  assert.equal(surroundHeadings(SURROUND.fineStepDeg, 1).length, 24, 'the fine round: every 15 degrees');
  assert.equal(surroundHeadings(NaN).length, surroundHeadings(60).length, 'not a number: the camera angle');
  assert.ok(surroundHeadings(1).length <= 72 && surroundHeadings(900).length >= 3, 'never absurdly many or few');
});

test('idle until told where the viewer stands, then one look every few frames', () => {
  const {preload, run, log} = rig();
  assert.equal(preload.done, true);
  assert.equal(run(30), 0, 'nothing to look at yet');
  preload.restart(90);
  assert.equal(preload.done, false);
  assert.equal(run(SURROUND.everyFrames - 1), 0);
  assert.equal(run(1), 1);
  assert.deepEqual(log[0], [0, SURROUND.pitchDeg]);
  assert.equal(run(SURROUND.everyFrames * 2), 2, 'the flight keeps most of its frames');
});

test('everything already loaded: once round wide, once round in small steps, then rest', () => {
  const r = rig();
  r.preload.restart(90);
  const looked = r.run(2000);
  assert.equal(looked, 6 + 24);
  assert.deepEqual(r.log.slice(0, 6).map(([h]) => h), [0, 60, 120, 180, 240, 300]);
  assert.deepEqual(r.log.slice(6, 9).map(([h]) => h), [0, 15, 30]);
  assert.equal(r.preload.done, true);
  assert.equal(r.preload.gaveUp, false);
  assert.equal(r.rests, 1, 'the scene is told once that the look round is over');
  assert.equal(r.run(100), 0);
  assert.equal(r.rests, 1);
});

test('a direction is looked at until what it wants is in', () => {
  const r = rig({after: heading => heading === 120 ? 5 : 1});
  r.preload.restart(90);
  r.run(2000);
  assert.equal(r.preload.done, true);
  // 120 took five looks in the wide round; the fine round found it loaded.
  assert.equal(r.log.slice(0, 11).filter(([h]) => h === 120).length, 5);
  assert.equal(r.visits.get(120), 6);
  assert.equal(r.visits.get(60), 2);
});

test('a direction that will not finish lets the others have their turn, and the look round gives up in the end', () => {
  const r = rig({after: heading => heading === 60 ? Infinity : 1});
  r.preload.restart(90);
  r.run(SURROUND.everyFrames * (SURROUND.patience + 8));
  assert.ok(r.visits.get(180) >= 1, 'the directions after the stuck one were looked at');
  assert.equal(r.preload.done, false);
  r.run(SURROUND.everyFrames * 30 * SURROUND.looksPerHeading + 10);
  assert.equal(r.preload.done, true);
  assert.equal(r.preload.gaveUp, true);
  assert.ok(r.preload.looks <= 30 * SURROUND.looksPerHeading, 'bounded');
  assert.equal(r.rests, 1);
  assert.equal(r.run(100), 0, 'no more looks after giving up');
});

test('stopping tells the scene to rest only when a look round was going on', () => {
  const r = rig();
  r.preload.stop();
  assert.equal(r.rests, 0, 'nothing was going on');
  r.preload.restart(90);
  r.run(SURROUND.everyFrames * 3);
  r.preload.stop();
  assert.equal(r.rests, 1);
  assert.equal(r.preload.done, true);
  r.preload.stop();
  assert.equal(r.rests, 1);
});

test('starting over forgets the round it was in', () => {
  const r = rig();
  r.preload.restart(90);
  r.run(SURROUND.everyFrames * 10);
  r.preload.restart(60);
  assert.equal(r.preload.round, 1);
  assert.equal(r.preload.looks, 0);
  const before = r.log.length;
  r.run(SURROUND.everyFrames);
  assert.deepEqual(r.log[before], [0, SURROUND.pitchDeg]);
  r.run(5000);
  assert.equal(r.log.length - before, 8 + 24);
});

test('the pilot\'s view keeps a full turn of ground and buildings and looks round without drawing', () => {
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  const buildings = read('user_application/web/domains/drone/drone_buildings.js');
  assert.match(scene, /import \{SurroundPreload\} from '\/visualization\/surround_preload\.js';/);
  // Caches: the pilot's view holds the whole circle at its narrowest angle with every level of the
  // buildings (about 900 tiles and 763 MiB measured), the drone camera what it has shown (650 and 430).
  const tiles = scene.match(/PILOT_GROUND_TILES = (\d+), CAMERA_GROUND_TILES = (\d+)/);
  const mib = scene.match(/PILOT_BUILDINGS_MIB = (\d+), CAMERA_BUILDINGS_MIB = (\d+)/);
  assert.ok(Number(tiles[1]) >= 1200 && Number(tiles[2]) >= 800 && Number(tiles[1]) > Number(tiles[2]));
  assert.ok(Number(mib[1]) >= 900 && Number(mib[1]) <= 1280 && Number(mib[2]) >= 512 && Number(mib[2]) < Number(mib[1]));
  // A handheld page keeps its own small budget instead (2026-12-16, visualization/memory_class.js): a phone
  // browser closes a page that keeps a full turn.
  assert.match(scene, /scene\.globe\.tileCacheSize = HAND \? HAND\.droneGroundTiles\[capture \? 1 : 0\] : capture \? CAMERA_GROUND_TILES : PILOT_GROUND_TILES;/);
  assert.match(scene, /HAND \? \{city: this\.city, cacheMiB: HAND\.droneBuildingsMiB\[i\], everyLevel: false, screenSpaceError: HAND\.buildingError\}/);
  assert.match(scene, /cacheMiB: i \? CAMERA_BUILDINGS_MIB : PILOT_BUILDINGS_MIB, everyLevel: i === 0,/);
  assert.match(scene, /screenSpaceError: i && fullResolutionFeed \? 5 : 12/);
  assert.match(buildings, /tileset\.cacheBytes = this\.cacheMiB \* MIB;/);
  assert.match(buildings, /tileset\.preloadFlightDestinations = true;/);
  // The look round: in the pilot's view only, before the frame's own camera and picture.
  assert.match(scene, /const allowSurround = speed<4 && !underPressure;/);
  assert.match(scene, /if \(!allowSurround && this\.surround\.current\) this\.surround\.suspend\(\);/);
  assert.match(scene, /if \(allowSurround && this\.view === 'ground' && !this\.warmingField && !this\.transition\) this\.surround\.step\(this\.preparing\);\s+if \(this\.warmingField\) this\.fieldCamera\(map\.camera\);\s+else this\.monitorCamera\(state, time\);/);
  // It never draws a second picture: buildings through the flight-preload camera, ground through the globe's passes.
  const look = scene.slice(scene.indexOf('surroundLook(headingDeg, pitchDeg, fovDeg = this.surroundFov) {'), scene.indexOf('surroundRest() {'));
  assert.ok(look.length > 400);
  assert.doesNotMatch(look, /\.render\(this|scene\.render\(|map\.render\(/);
  assert.match(look, /scene\.preloadFlightCullingVolume = pre\.frustum\.computeCullingVolume/);
  assert.match(look, /pre\.timeSinceMoved = 60;/);
  assert.match(look, /globe\.beginFrame\(frameState\);\s+globe\.update\(frameState\);\s+globe\.render\(frameState\);\s+globe\.endFrame\(frameState\);/);
  assert.match(look, /catch \{\s+this\.groundLooksOff = true;/);
  assert.match(look, /frameState\.commandList\.length = 0;\s+Object\.assign\(passes, before\);/);
  // It starts again when what is round the pilot changes, and stops away from the pilot's eye.
  // (It is done behind the loading screen now, so showing the studio does not start it over.)
  assert.doesNotMatch(scene, /this\.preparing = false;\s+this\.lookRound\(\);/);
  assert.match(scene, /const parkedAtPilot = view === 'fpv' && this\.view === 'ground';/);
  assert.match(scene, /if \(!this\.pilotViewParked\) this\.lookRound\(\);\s+\} else if \(parkedAtPilot\) this\.surround\.suspend\(\);\s+else this\.surround\.stop\(\);/);
  assert.match(scene, /for \(const layer of this\.buildings\) layer\.setEnabled\(enabled\);\s+this\.lookRound\(\);/);
  assert.match(scene, /this\.closed = true;\s+this\.surround\.stop\(\);/);
  assert.match(scene, /delete camera\.canPreloadFlight;/);
});

test('the line of sight is read from the picture already drawn, never by drawing the scene again', () => {
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  assert.doesNotMatch(scene, /scene\.pickFromRay\(|\.drillPick\(|pickFromRayMostDetailed/);
  assert.match(scene, /const here = scene\.pickPosition\(at\);/);
  assert.match(scene, /if \(!blocked && scene\.pickPositionSupported\)/);
  assert.match(scene, /const ground = scene\.globe\.pick\(ray, scene\);/);
});

// 2026-11-22: the studio was shown with everything round the pilot still to come (12.8 s more of it
// arriving in view), and every change of the angle of view loaded the circle again. The look round
// is now made behind the loading screen, at the narrowest angle the pilot may choose, with rows above
// and below it and once more at each wider angle.
test('behind a loading screen it looks on every frame, and waits as long for a direction as before', () => {
  const r = rig();
  r.preload.restart(90);
  let looked = 0;
  for (let k = 0; k < 10; k++) if (r.preload.step(true)) looked++;
  assert.equal(looked, 10, 'a look a frame');
  // A direction that never comes in is passed over after the same wait, which is three times the looks.
  const stuck = rig({after: heading => (heading === 0 ? Infinity : 1)});
  stuck.preload.restart(90);
  for (let k = 0; k < SURROUND.patience * SURROUND.everyFrames; k++) stuck.preload.step(true);
  assert.deepEqual(stuck.log.at(-1), [0, SURROUND.pitchDeg], 'still on it');
  stuck.preload.step(true);
  assert.deepEqual(stuck.log.at(-1), [60, SURROUND.pitchDeg], 'then the next');
});

test('rows above and below, and a round at each further angle, each handed to the scene with its look', () => {
  const log = [];
  const preload = new SurroundPreload({look: (heading, pitch, fov) => log.push([heading, pitch, fov]), loaded: () => true, rowsDeg: [16, -36]});
  preload.restart(60, [90, 70, 90, 60, 110, NaN]);
  for (let k = 0; k < 5000 && !preload.done; k++) preload.step(true);
  const count = (pitch, fov) => log.filter(([, p, f]) => p === pitch && f === fov).length;
  assert.equal(count(SURROUND.pitchDeg, 60), 8 + 24, 'the wide and the fine round at the look\'s own angle');
  assert.equal(count(16, 60), 8);
  assert.equal(count(-36, 60), 8);
  // The further angles in the order given, each once (the look's own and a repeat are left out).
  assert.deepEqual([...new Set(log.slice(48).map(([, , fov]) => fov))], [90, 70, 110]);
  assert.equal(count(SURROUND.pitchDeg, 90), 6);
  assert.equal(count(SURROUND.pitchDeg, 110), 5);
  assert.equal(log.length, 48 + 6 + 7 + 5);
  assert.equal(preload.gaveUp, false);
});

test('it says how far round it has got', () => {
  const r = rig();
  assert.equal(r.preload.progress, 1, 'nothing to look at');
  r.preload.restart(90);
  assert.equal(r.preload.progress, 0);
  const seen = [];
  for (let k = 0; k < 400 && !r.preload.done; k++) {r.preload.step(true); seen.push(r.preload.progress);}
  assert.ok(seen.every((value, k) => k === 0 || value >= seen[k - 1]), 'it only goes up');
  assert.ok(seen.some(value => value > .4 && value < .6));
  assert.equal(r.preload.progress, 1);
  r.preload.restart(90);
  r.preload.stop();
  assert.equal(r.preload.progress, 1, 'put away: nothing left to wait for');
});

test('flight controls wait for pad readiness even when settings are visible early', () => {
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  const prepare = scene.slice(scene.indexOf('async prepare({signal, feed, onProgress'), scene.indexOf('selectModel(model) {'));
  assert.ok(prepare.length > 800);
  // Water reflections can arrive after the required ground, buildings and look round.
  assert.match(prepare, /const picture = finalView && \(!this\.vertiports \|\| this\.vertiports\.facilitiesReady\(feed\)\) &&\s+viewers\.every\(\(viewer, i\) => groundIn\(viewer\.scene\.globe\) && this\.buildings\[i\]\.settled\);/);
  for (const index of [0,1]) assert.ok(scene.includes('this.vertiports?.drawFacilities(' + index + ', time)'));
  // Of the look round, the part at the angle in use (`ready`); the rest goes on behind the flight.
  assert.match(prepare, /const round = this\.view !== 'ground' \|\| this\.surround\.ready;/);
  assert.doesNotMatch(prepare,/waterTries/);
  assert.match(prepare, /tilesLoaded: \(picture && round\) \|\| performance\.now\(\) - started >= ENTRY_WAIT_MS,/);
  assert.match(prepare,/terrain: pad &&/);
  assert.match(scene,/if \(!this\.warmingField\) this\.findWater\(time\)/);
  // It used to wait two seconds, for the first picture's ground alone.
  assert.doesNotMatch(scene, /FIRST_TILES_MS/);
  const wait = Number(scene.match(/const ENTRY_WAIT_MS = (\d+);/)[1]);
  assert.ok(wait >= 30000 && wait <= 120000);
  assert.match(prepare, /timeoutMs: ENTRY_WAIT_MS \+ 20000,/, 'the wait is not an error');
  // Both temporary loading budgets must be restored before the flight becomes visible.
  assert.match(prepare, /restoreTerrain = warmTerrainQueue\(this\.map\.scene\.globe\);/);
  assert.match(prepare, /budget\?\.allow\?\.\(LOADING_TILE_BUDGET_MS\);/);
  assert.match(prepare, /finally \{\s+restoreTerrain\?\.\(\);\s+budget\?\.allow\?\.\(\);\s+this\.warmingField = false;\s+this\.preparing = false;\s+this\.sky\?\.finishOpening\?\.\(\);\s+\}/);
  // The loading screen is told how far along it is.
  assert.match(prepare, /if \(key !== told\) \{\s*told = key;\s*onProgress\(progress\.share, progress\);/);
  const studio = read('user_application/web/domains/drone/drone_studio.js');
  assert.match(studio,/this\.padReady=false;[\s\S]*?await this\.scene\.prepare\(\{signal, feed: this\.feedOpen \|\| this\.view === 'fpv',[\s\S]*?this\.padReady=true;/);
  assert.doesNotMatch(studio,/available\?\.\(\);/,'the screen is not taken down ahead of terrain');
  assert.match(studio,/if \(this\.socket \|\| !this\.padReady\) return/);
  const app = read('user_application/web/app.js');
  assert.match(app,/await studio\.prepare\(\(share,ready\)=>cover\.flightProgress\(share,ready\)\)/);
});

test('the circle is looked round at the angle in use first and the others after, further out than a picture is drawn, and kept at every level', () => {
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  const buildings = read('user_application/web/domains/drone/drone_buildings.js');
  // Waited for: the wide round, the fine one and the rows at that angle. It stops when the view is nearly full.
  assert.match(scene, /essentialRounds: 2 \+ SURROUND_ROWS_DEG\.length,/);
  assert.match(scene, /full: \(\) => this\.surroundFull\(\),/);
  assert.match(scene, /return Boolean\(tileset && tileset\.totalMemoryUsageInBytes > SURROUND_FULL \* tileset\.cacheBytes\) \|\|\s+\(Number\.isFinite\(held\) && held > SURROUND_FULL \* globe\.tileCacheSize\);/);
  const share = Number(scene.match(/const SURROUND_FULL = ([\d.]+);/)[1]);
  assert.ok(share >= .7 && share <= .9, 'room is left for what the picture itself still asks for');
  // Never on a handheld page: Safari reports no deviceMemory, and an iPhone is not a roomy computer.
  assert.match(scene, /const ROOMY = !HAND && \(globalThis\.navigator\?\.deviceMemory \?\? 8\) >= 8;/);
  assert.match(scene, /rowsDeg: SURROUND_ROWS_DEG,/);
  const look = scene.slice(scene.indexOf('surroundLook(headingDeg, pitchDeg, fovDeg = this.surroundFov) {'), scene.indexOf('lookFrom(headingDeg, pitchDeg) {'));
  assert.match(look, /camera\.frustum\.fov = C\.Math\.toRadians\(fovDeg\);/);
  assert.match(look, /const far = camera\.frustum\.far;\s+camera\.frustum\.far = far \* cornerReach\(\w+, camera\.frustum\.aspectRatio\);\s+try \{\s+this\.lookFrom\(headingDeg, pitchDeg\);\s+\} finally \{\s+camera\.frustum\.far = far;\s+\}/);
  // The pilot's buildings at every level, so a wider angle's coarser tiles are there; and no part of a
  // picture held back for a camera that never rests.
  assert.match(buildings, /if \(this\.everyLevel\) \{\s+tileset\.skipLevelOfDetail = false;\s+tileset\.immediatelyLoadDesiredLevelOfDetail = false;\s+\}/);
  assert.match(buildings, /tileset\.foveatedScreenSpaceError = false;\s+tileset\.cullRequestsWhileMoving = false;/);
});

test('ground that is not coming does not keep the loading screen up', async () => {
  // drone_scene.js imports browser paths; its ground test is read out of the source and run alone.
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  const source = scene.slice(scene.indexOf('const TERRAIN_FAILED = 0;'), scene.indexOf('export class DroneScene {')).replaceAll('export function', 'function');
  const groundIn = new Function(`${source}; return groundIn;`)();
  const tile = terrainState => ({data: {terrainState}});
  const globe = (drawn, finer, ahead = [], tilesLoaded = false) => ({tilesLoaded, _surface: {_tileLoadQueueHigh: drawn, _tileLoadQueueMedium: finer, _tileLoadQueueLow: ahead}});
  assert.equal(groundIn(globe([], [])), true);
  assert.equal(groundIn(globe([tile(2)], [])), false, 'a drawn tile still being received');
  assert.equal(groundIn(globe([], [tile(1)])), false, 'a finer one not asked for yet');
  assert.equal(groundIn(globe([], [{}])), false, 'a tile with nothing known about it is still coming');
  // What the globe loads ahead of need: a tile the provider never sends sat there for ever.
  assert.equal(groundIn(globe([], [], [tile(2)])), true);
  // A tile the provider has nothing for (the drone camera on its pad asks twelve levels too fine).
  assert.equal(groundIn(globe([], [tile(0)])), true);
  assert.equal(groundIn(globe([tile(0)], [tile(0), tile(6)])), false, 'but one beside it that is coming is waited for');
  // Without the queues (another Cesium), the globe's own answer.
  assert.equal(groundIn({tilesLoaded: true}), true);
  assert.equal(groundIn({tilesLoaded: false}), false);
  assert.equal(groundIn(undefined), false);
});

test('the allowance for finishing tiles can be raised for a while and put back', async () => {
  const {budgetTileProcessing} = await import('../../../../digital_twin/visualization/web/tile_processing_budget.js');
  let now = 0;
  class Tile {process() {now += 2;}}
  const C = {Cesium3DTile: Tile};
  const budget = budgetTileProcessing(C, {budgetMs: 3, clock: () => now});
  try {
    // The same ten arrived tiles walked every frame, as a tileset walks its queue.
    const tiles = Array.from({length: 10}, () => new Tile());
    const run = frameNumber => {
      const frameState = {frameNumber, context: C}, before = now;
      for (const tile of tiles) tile.process({}, frameState);
      return (now - before) / 2;
    };
    assert.equal(budget.budgetMs, 3);
    assert.equal(run(1), 2, 'two tiles of 2 ms use a 3 ms allowance');
    budget.allow(14);
    assert.equal(budget.budgetMs, 14);
    assert.equal(run(2), 7, 'seven of them use 14 ms');
    budget.allow();
    assert.equal(budget.budgetMs, 3);
    for (let frame = 3; frame < 8; frame++) assert.ok(run(frame) <= 2, 'the usual allowance again');
    budget.allow(-1);
    assert.equal(budget.budgetMs, 3, 'nonsense is the usual allowance');
  } finally {
    budget.release();
  }
});

// 2026-11-22 user report: "this time the loading takes really long". Waiting for the whole circle at
// every angle was 763 MiB in a 1600 x 900 window and more than the cache held in a larger one, where
// every look pushed out what another had brought in (33 s at 1920 x 1080, the full minute at
// 2560 x 1440). The loading screen now waits for the first part only, and the look round stops when
// there is no room for more.
test('it is ready after the rounds at the viewer\'s own angle, and goes on with the rest', () => {
  const log = [];
  const preload = new SurroundPreload({look: (heading, pitch, fov) => log.push([heading, pitch, fov]), loaded: () => true, rowsDeg: [16, -36], essentialRounds: 4});
  assert.equal(preload.ready, true, 'nothing to look at');
  preload.restart(90, [80, 100, 60]);
  assert.equal(preload.ready, false);
  assert.equal(preload.progress, 0);
  let looksAtReady = null;
  for (let k = 0; k < 5000 && !preload.done; k++) {
    preload.step(true);
    if (preload.ready && looksAtReady === null) looksAtReady = log.length;
  }
  // Wide (6), fine (24) and two rows (6 each) at 90 degrees, then the first look of what follows.
  assert.equal(looksAtReady, 6 + 24 + 6 + 6 + 1);
  assert.ok(log.slice(0, 42).every(([, , fov]) => fov === 90));
  assert.equal(preload.done, true);
  // What follows, in the order given: 100 is wider and goes once round; 80 and 60 are narrower than
  // the viewer's own (they show less up and down), so their rows as well.
  const after = log.slice(42);
  assert.deepEqual([...new Set(after.map(([, , fov]) => fov))], [80, 100, 60]);
  assert.equal(after.filter(([, , fov]) => fov === 80).length, 3 * 6);
  assert.equal(after.filter(([, , fov]) => fov === 100).length, 5);
  assert.deepEqual([...new Set(after.filter(([, , fov]) => fov === 60).map(([, pitch]) => pitch))], [SURROUND.pitchDeg, 16, -36]);
  assert.equal(after.filter(([, , fov]) => fov === 60).length, 3 * 8);
});

test('the progress it reports is of the part that is waited for', () => {
  const preload = new SurroundPreload({look() {}, loaded: () => true, essentialRounds: 2});
  preload.restart(90, [60, 110]);
  const seen = [];
  while (!preload.ready) {preload.step(true); seen.push(preload.progress);}
  assert.ok(seen.includes(.5) || seen.some(value => value > .4 && value < .6));
  assert.equal(preload.progress, 1);
  assert.equal(preload.done, false, 'the further angles are still to come');
  assert.equal(preload.progress, 1, 'and they are not what the loading screen shows');
});

test('with no room for more it stops for good, and says it is ready', () => {
  let room = true, rests = 0;
  const log = [];
  const preload = new SurroundPreload({look: (heading, pitch, fov) => log.push(fov), loaded: () => true, rest: () => {rests++;}, full: () => !room, essentialRounds: 2});
  preload.restart(90, [60]);
  for (let k = 0; k < 10; k++) preload.step(true);
  assert.equal(log.length, 10);
  room = false;
  assert.equal(preload.step(true), false, 'no look is made into a full view');
  assert.equal(preload.done, true);
  assert.equal(preload.ready, true, 'the loading screen is not kept for what will never fit');
  assert.equal(preload.stoppedFull, true);
  assert.equal(preload.gaveUp, false);
  assert.equal(rests, 1);
  room = true;
  for (let k = 0; k < 20; k++) preload.step(true);
  assert.equal(log.length, 10, 'it does not start again by itself');
  preload.restart(90, [60]);
  assert.equal(preload.stoppedFull, false);
  assert.equal(preload.step(true), true, 'the viewer standing somewhere else starts it afresh');
});

test('under sustained load the second view is released, then the interrupted heading is retried', () => {
  const looks = [];
  let rests = 0;
  const preload = new SurroundPreload({look: heading => looks.push(heading), loaded: () => true,
    rest: () => rests++, settings: {...SURROUND, everyFrames: 1}});
  preload.restart(90);
  preload.step();
  const head = preload.current;
  for (let t = 0; t < 400; t += 20) preload.observeFrame(27, 20, t);
  assert.equal(preload.held, true);
  assert.equal(rests, 1);
  assert.equal(preload.current, null);
  assert.equal(preload.finished, 0);
  assert.equal(preload.step(), false);
  for (let t = 400; t < 1200; t += 20) preload.observeFrame(t % 40 ? 10 : 24, 20, t);
  assert.equal(preload.held, true, 'a brief idle frame does not restart streaming');
  for (let t = 1200; t < 2600; t += 20) preload.observeFrame(7, 20, t);
  assert.equal(preload.step(), true);
  assert.equal(preload.current, head);
  assert.equal(preload.finished, 0);
  while (!preload.done) preload.step();
  assert.equal(preload.finished, preload.total);
  assert.equal(looks[0], looks[1]);
});

test('preparation can still complete its sweep while flight preloading is held', () => {
  const preload = new SurroundPreload({look() {}, loaded: () => true});
  preload.restart(90);
  for (let t = 0; t < 200; t += 20) preload.observeFrame(40, 20, t);
  assert.equal(preload.held, true);
  while (!preload.done) preload.step(true);
  assert.equal(preload.finished, preload.total);
});

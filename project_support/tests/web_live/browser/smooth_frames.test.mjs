// 2026-12-17 "느릿느릿, 버벅이지 않게, 적어도 20fps 이상, 최대 fps는 30": one pace for every scene that follows the
// display, a floor that gives up pixels under twenty frames a second, building tiles too small to show left alone,
// and the trees' detail by quality and device. (visualization/frame_pace.js, display_resolution.js,
// far_building_ring.js, ground_trees.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FRAME_RATE, FramePace, refreshesPerFrame, paceWidget, calmResize} from '../../../../digital_twin/visualization/web/frame_pace.js';
import {DisplayResolution, FLOOR_MIN, FLOOR_STEP, FLOOR_SLOW_MS, TOUCH_SHARP} from '../../../../digital_twin/visualization/web/display_resolution.js';
import {shownPixels, smallRestRoom, tallestUnder, RING_KIND, SMALL_FOOT_M} from '../../../../digital_twin/visualization/web/far_building_ring.js';
import {treeDetail, TREE_DETAIL} from '../../../../digital_twin/visualization/web/ground_trees.js';
import {performanceProfile, layerBudgets, DESKTOP_FRAME, HANDHELD_FRAME, LEAN_FRAME} from '../../../../digital_twin/visualization/web/performance_profile.js';

const read = path => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
// Frames a pace lets through on a display of `hz`, after it has measured the display, with a little timer jitter.
function drawn(hz, seconds = 6) {
  const pace = new FramePace(), period = 1000 / hz, times = [];
  for (let k = 0; k < hz * seconds; k++) {
    const t = 1000 + k * period + Math.sin(k * 12.9898) * .15;
    if (pace.due(t)) times.push(t);
  }
  const late = times.filter(t => t > 3000), gaps = late.slice(1).map((t, i) => t - late[i]);
  return {fps: late.length / (seconds - 2), shortest: Math.min(...gaps), longest: Math.max(...gaps)};
}

test('the pace is about thirty a second on every display, even between frames', () => {
  assert.equal(FRAME_RATE, 30);
  for (const [hz, every] of [[30, 1], [32, 1], [60, 2], [75, 3], [90, 3], [120, 4], [144, 5], [240, 8]]) {
    assert.equal(refreshesPerFrame(1000 / hz), every, `${hz} Hz`);
    const {fps, shortest, longest} = drawn(hz);
    assert.ok(fps >= 24 && fps <= 34, `${hz} Hz gives ${fps}`);
    assert.ok(longest - shortest < 1.5, `${hz} Hz is even: ${shortest.toFixed(1)} to ${longest.toFixed(1)} ms`);
  }
  // The remote desktop's 32 Hz: every refresh, not every other one (16 a second) and never a 62 ms frame.
  assert.ok(drawn(32).longest < 33);
});

test('a paced widget draws on its due refreshes only, keeps its own loop, and nothing sets Cesium’s own gate', () => {
  let renders = 0, now = 0;
  const widget = {targetFrameRate: 30, render() {renders++;}, resize() {}, canvas: {}, container: {}};
  const view = {document: {timeline: {get currentTime() {return now;}}}, performance: {now: () => now}};
  const release = paceWidget(widget, {view});
  assert.equal(widget.targetFrameRate, undefined);
  for (let k = 0; k < 120; k++) {now = 1000 + k * 1000 / 60; widget.render();}
  assert.ok(renders >= 58 && renders <= 62, `60 Hz for two seconds drew ${renders}`);
  assert.equal(paceWidget(widget, {view}), release, 'paced once');
  release();
  const before = renders; widget.render(); widget.render();
  assert.equal(renders, before + 2, 'given back');
  for (const file of ['digital_twin/visualization/web/globe.js', 'digital_twin/visualization/web/twinning_map.js',
    'digital_twin/visualization/web/model_preview.js', 'user_application/web/domains/uam/vertiport_studio/deck_scene3d.js',
    'user_application/web/domains/uam/comm_studio/comm_globe.js', 'user_application/web/domains/uam/analysis/front_tiltrotor_review.js']) {
    const source = read(file);
    assert.doesNotMatch(source, /targetFrameRate\s*[:=]\s*\d/, `${file} sets no frame-rate gate`);
    assert.match(source, /paceWidget\(/, `${file} is paced`);
  }
  assert.match(read('user_application/web/domains/drone/drone_studio.js'), /if \(!this\.pace\.due\(time\)\)/);
});

test('no screen offers a frame rate: the settings row and the film export choice are gone', () => {
  assert.doesNotMatch(read('user_application/web/performance_settings.js'), /performance-frame-rate|60 FPS|frameSelect/);
  assert.doesNotMatch(read('user_application/web/library/model_gallery/model_gallery_studio.js'), /seg\('프레임'/);
  assert.equal(performanceProfile({preset: 'quality', targetFps: 60}).targetFps, 30);
});

test('a canvas asked for its size answers from the last layout seen, and the widget resizes only after a change', () => {
  class Element {} let width = 800, height = 600, asked = 0;
  Object.defineProperty(Element.prototype, 'clientWidth', {configurable: true, get() {asked++; return width;}});
  Object.defineProperty(Element.prototype, 'clientHeight', {configurable: true, get() {asked++; return height;}});
  const observers = [];
  const view = {Element, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {},
    ResizeObserver: class {constructor(fn) {this.fn = fn; observers.push(this);} observe() {} disconnect() {}}};
  const canvas = new Element();
  let resized = 0;
  const widget = {canvas, _forceResize: false, _lastDevicePixelRatio: 1, resize() {resized++; this._forceResize = false;}};
  const release = calmResize(widget, {view});
  const first = asked;
  widget.resize(); widget.resize(); widget.resize();
  assert.equal(resized, 1, 'once, then calm');
  assert.equal(canvas.clientWidth, 800); assert.equal(canvas.clientHeight, 600);
  assert.equal(asked, first, 'reading the size does not ask the page');
  width = 1024; for (const o of observers) o.fn();
  assert.equal(canvas.clientWidth, 1024);
  widget.resize(); assert.equal(resized, 2, 'after the observer saw a change');
  widget._forceResize = true; widget.resize(); assert.equal(resized, 3, 'and when the widget asks itself');
  view.devicePixelRatio = 2; widget.resize(); assert.equal(resized, 4, 'and on a new pixel ratio');
  release();
  assert.equal(Object.hasOwn(canvas, 'clientWidth'), false);
});

// `touch`: whether the display's main pointer is a finger (a phone unfolded, 867x669 at 3x) or a mouse.
function display(mode = 'sharp', touch = true) {
  const scene = {msaaSamples: 4, requestRender() {}};
  const viewer = {canvas: {style: {}, clientWidth: 867, clientHeight: 669}, container: {clientWidth: 867, clientHeight: 669}, scene,
    useBrowserRecommendedResolution: true, resolutionScale: 1};
  const environment = {innerWidth: 867, innerHeight: 669, devicePixelRatio: 3, clearTimeout() {}, setTimeout() {return 0;},
    matchMedia: () => ({matches: touch, addEventListener() {}, removeEventListener() {}}), addEventListener() {}, removeEventListener() {}};
  const resolution = new DisplayResolution(viewer, {environment, mode});
  resolution.shown = viewer;
  return resolution;
}

test('under twenty frames a second a view gives up pixels step by step, in any mode, down to half', () => {
  const d = display('sharp', false);
  const full = d.profile.pixelRatio;
  assert.equal(full, 2, 'a dense display asked for its sharpest picture');
  let now = 0;
  // A frame held by its pixels: 26 ms of other work and 60 ms of pixels at the full size.
  const frame = () => 26 + 60 * d.floor.scale ** 2;
  const run = (seconds, ms = frame) => {for (let k = 0; k < seconds * 2; k++) {now += 500; d.observe({samples: 30, p50Ms: ms(), p75Ms: ms() + 10, now});}};
  run(2);
  assert.equal(d.floor.scale, 1, 'not on a moment');
  run(1.5);
  assert.ok(Math.abs(d.floor.scale - FLOOR_STEP) < 1e-9, 'one step after two and a half seconds');
  assert.ok(Math.abs(d.profile.pixelRatio - full * FLOOR_STEP) < 1e-9); assert.equal(d.profile.msaa, 1);
  // Each step that shortened the frame is kept and the next is tried while it is still slow: 86, 64, 51, 42 ms.
  assert.ok(1000 / FLOOR_SLOW_MS > 20 && 1000 / FLOOR_SLOW_MS < 25, 'slow is a little over twenty a second, so the floor holds twenty with room');
  run(30);
  assert.ok(Math.abs(d.floor.scale - FLOOR_STEP ** 3) < 1e-9, `stops where it holds twenty: ${d.floor.scale}`);
  assert.equal(d.floor.stuck, false);
  // A view nothing can save stops at half.
  const hopeless = display('sharp', false);
  now = 0;
  for (let k = 0; k < 120; k++) {now += 500; hopeless.observe({samples: 30, p50Ms: 300 * hopeless.floor.scale, p75Ms: 320, now});}
  assert.ok(hopeless.floor.scale >= FLOOR_MIN && hopeless.floor.scale < .55, `never under half: ${hopeless.floor.scale}`);
  d.setMode('sharp');
  assert.equal(d.floor.scale, 1, 'a change of mode starts again');
});

// 2026-12-17, the owner on an iPhone: the floor had taken its map to 0.56 buffer pixels to a CSS pixel on a screen
// of three, for frames that its own reports show were no shorter for it ("저렇게 나오는건 이용할 가치가 없잖아").
test('a touch display is never drawn under what it is owed: not by the floor, the lowest grade or a moving view', () => {
  const d = display('sharp');
  assert.equal(d.profile.pixelRatio, 2); assert.equal(d.profile.sharpness, TOUCH_SHARP);
  let now = 0;
  // Frames that every step shortens, so nothing but the limit stops the floor.
  for (let k = 0; k < 240; k++) {now += 500; d.observe({samples: 30, p50Ms: 300 * d.floor.scale, p75Ms: 320, now});}
  assert.ok(Math.abs(d.profile.pixelRatio - TOUCH_SHARP) < 1e-9, `stops at what is owed: ${d.profile.pixelRatio}`);
  assert.ok(d.floor.scale >= FLOOR_STEP ** 2 - 1e-9, 'and tries no step that would take nothing');
  assert.equal(d.floorRoom(), false);
  // In auto the lowest grade is already there: the floor has nothing to take and is not tried at all.
  const auto = display('auto');
  now = 0;
  for (let k = 0; k < 120; k++) {now += 500; auto.observe({samples: 30, p50Ms: 120, p75Ms: 140, now});}
  assert.equal(auto.tier, 'constrained'); assert.equal(auto.floor.scale, 1); assert.equal(auto.floor.trial, null);
  assert.ok(auto.profile.pixelRatio >= TOUCH_SHARP - 1e-9);
  auto.applyMotion(.5);
  assert.ok(auto.shown.resolutionScale >= TOUCH_SHARP - 1e-9, `a moving view: ${auto.shown.resolutionScale}`);
  // A mouse display is promised nothing and keeps the floor as it was.
  assert.equal(display('sharp', false).profile.sharpness, 0);
});

test('steps that did not shorten the frame are taken back and no more are tried: the main thread held it', () => {
  const d = display('efficient');
  let now = 0, smallest = 1;
  const slow = ms => {now += 500; d.observe({samples: 30, p50Ms: ms, p75Ms: ms + 10, now}); smallest = Math.min(smallest, d.floor.scale);};
  for (let k = 0; k < 30; k++) slow(80);
  assert.equal(d.floor.scale, 1); assert.equal(d.floor.stuck, true);
  assert.ok(Math.abs(smallest - FLOOR_STEP ** 2) < 1e-9, 'two steps were tried before giving up');
  // Frames come in whole refreshes: at 60 Hz one step can leave a frame at three refreshes where two steps reach two.
  const stepped = display('efficient');
  now = 0;
  const frame = () => stepped.floor.scale <= .65 ? 33.3 : 50;
  for (let k = 0; k < 30; k++) {now += 500; stepped.observe({samples: 30, p50Ms: frame(), p75Ms: frame() + 2, now});}
  assert.ok(Math.abs(stepped.floor.scale - FLOOR_STEP ** 2) < 1e-9, `the second step reached the shorter frame: ${stepped.floor.scale}`);
  assert.equal(stepped.floor.stuck, false);
  // In auto the grade comes down first; the floor starts at the lowest grade.
  const auto = display('auto');
  now = 0;
  const feed = ms => {now += 500; auto.observe({samples: 30, p50Ms: ms, p75Ms: ms + 10, now});};
  for (let k = 0; k < 10; k++) feed(80);
  assert.equal(auto.floor.scale, 1); assert.notEqual(auto.tier, 'constrained');
  for (let k = 0; k < 10; k++) feed(80);
  assert.equal(auto.tier, 'constrained');
});

test('a display keeping the pace keeps its grade; one that misses it is graded down, and the lowest grade is lean', () => {
  const d = display('auto');
  d.tier = 'fast';
  let now = 0;
  const feed = (ms, seconds) => {for (let k = 0; k < seconds * 2; k++) {now += 500; d.observe({samples: 30, p50Ms: ms, p75Ms: ms + 1, now});}};
  feed(33.3, 20);
  assert.equal(d.tier, 'fast', 'a frame every thirtieth of a second is the pace, not a slower display');
  assert.equal(d.lean, false);
  feed(60, 7);
  assert.equal(d.tier, 'constrained', 'a pace missed at the median is the lowest grade, as before the pace');
  // A fast display with a quarter of its frames a refresh late gives its grade back too.
  const uneasy = display('auto');
  uneasy.tier = 'fast';
  let at = 0;
  for (let k = 0; k < 16; k++) {at += 500; uneasy.observe({samples: 30, p50Ms: 33.3, p75Ms: 46, now: at});}
  assert.equal(uneasy.tier, 'balanced');
  for (let k = 0; k < 40; k++) {at += 500; uneasy.observe({samples: 30, p50Ms: 33.3, p75Ms: 46, now: at});}
  assert.equal(uneasy.tier, 'balanced', 'a balanced display is lowered only by a missed pace at the median');
  assert.equal(d.lean, true, 'a display graded down gives up decoration with its pixels');
  feed(20, 30);
  assert.equal(d.tier, 'constrained', 'and is not raised again by a quiet moment');
  assert.equal(display('efficient').lean, true, 'the operator asked for it');
  const sharp = display('sharp');
  now = 0;
  for (let k = 0; k < 40; k++) {now += 500; sharp.observe({samples: 30, p50Ms: 80, p75Ms: 90, now});}
  assert.equal(sharp.lean, false, 'the operator asked for the sharpest picture: only pixels are given up');
  const globe = read('digital_twin/visualization/web/globe.js');
  assert.equal(globe.match(/const efficient=Boolean\(this\.displayResolution\?\.lean\);/g).length, 2, 'the map reads the one word');
  assert.doesNotMatch(globe, /displayResolution\?\.mode==='efficient'/);
});

test('the display is measured with the pace let go, and the pace is taken up again afterwards', async () => {
  const d = display('auto');
  const pace = new FramePace();
  d.pace = pace;
  const seen = [];
  d.sample = async () => {seen.push(pace.free); return {status: 'measured', samples: 30, p50Ms: 16.7, p75Ms: 17};};
  await d.calibrate();
  assert.deepEqual(seen, [true]);
  assert.equal(pace.free, false);
  assert.equal(d.tier, 'fast', 'a display that draws every refresh of 60 Hz is fast');
  // A free pace lets every refresh through.
  const free = new FramePace();
  free.free = true;
  let drawn = 0;
  for (let k = 0; k < 120; k++) if (free.due(1000 + k * 16.7)) drawn++;
  assert.equal(drawn, 120);
  // A map's widget carries its pace; the drone room hands its own to the scene.
  assert.match(read('digital_twin/visualization/web/display_resolution.js'), /const paced=this\.pace\?\?\(this\.viewer\.cesiumWidget\?\?this\.viewer\)\.aerodtPace\?\.pace;/);
  assert.match(read('user_application/web/domains/drone/drone_studio.js'), /framePace: this\.pace,/);
  assert.match(read('user_application/web/domains/drone/drone_scene.js'), /pilot\.pace = this\.framePace \?\? null;/);
});

test('a lean desktop draws the aircraft the person is with in full and the rest lightly, and keeps what it holds', () => {
  const p = performanceProfile(), usual = layerBudgets(p), lean = layerBudgets(p, null, true);
  assert.equal(usual.lean, false); assert.equal(lean.lean, true); assert.equal(lean.frame, null, 'not a handheld page: depth reads and FXAA stay');
  assert.equal(lean.entities.fullRigPixels, LEAN_FRAME.fullRigPixels); assert.equal(lean.entities.watchedRigPixels, LEAN_FRAME.watchedRigPixels);
  assert.ok(LEAN_FRAME.watchedRigPixels > HANDHELD_FRAME.watchedRigPixels, 'a desk’s view is larger: the watched aircraft is drawn in full only from closer');
  assert.ok(lean.entities.maxDetailedModels < usual.entities.maxDetailedModels && lean.entities.maxModels <= LEAN_FRAME.models);
  assert.ok(lean.vertiports.detailDistance <= LEAN_FRAME.deckDetail && lean.vertiports.structureDistance < usual.vertiports.structureDistance);
  assert.equal(lean.vertiports.lifeDistance, 220, 'show detailed facilities on the nearest deck');
  assert.match(read('digital_twin/visualization/web/globe.js'), /leanCarriers\(this\.viewer\?\.scene,lean\);/);
  assert.deepEqual(lean.terrain, usual.terrain); assert.deepEqual(lean.buildings, usual.buildings);
  assert.equal(lean.entities.maxResidentModels, usual.entities.maxResidentModels, 'what is kept in memory is the desktop’s own');
  const hand = {models: 12, terrainTiles: 100, terrainError: 3};
  assert.deepEqual(layerBudgets(p, hand, true), layerBudgets(p, hand, false), 'a handheld page has its own budget already');
  assert.match(read('digital_twin/visualization/web/globe.js'), /if\(efficient!==\(this\.leanBudget\?\?false\)&&this\.performanceOptions\)this\.setPerformanceOptions\(this\.performanceOptions\);/);
});

test('a far building tile whose tallest thing is under the limit in pixels is not drawn, and rests until the camera has come near enough', () => {
  // 900-pixel-high view, 60 degree lens: sseDenominator 2*tan(30 deg).
  const lens = 2 * Math.tan(Math.PI / 6);
  assert.ok(shownPixels(20, 12000, 900, lens) < 2.5, 'a low-rise block at 12 km (counted as a 30 m footprint)');
  assert.equal(shownPixels(20, 12000, 900, lens), shownPixels(SMALL_FOOT_M, 12000, 900, lens));
  assert.ok(shownPixels(200, 48000, 900, lens) > 2.5, 'towers from 48 km stay');
  assert.equal(shownPixels(NaN, 1e6, 900, lens), Infinity, 'unknown height is never dropped');
  assert.equal(smallRestRoom(10000, 2.5, 2.5), 0);
  const room = smallRestRoom(10000, 1.25, 2.5);
  assert.ok(room > 4000 && room < 5000, 'half the limit: the camera may come nearly half way');
  // A folder knows the tallest thing under it, and not at all while one of its folders is unopened.
  const tileset = {_statistics: {numberOfTilesTotal: 5}};
  const leaf = (relief, kind = RING_KIND.far) => ({_tileset: tileset, aerodtRingKind: kind, aerodtRelief: relief, children: []});
  const folder = children => ({_tileset: tileset, aerodtRingKind: RING_KIND.none, children});
  const known = folder([leaf(18), folder([leaf(120), leaf(40, RING_KIND.bare)])]);
  assert.equal(tallestUnder(known), 120);
  const unopened = folder([leaf(18), folder([])]);
  assert.ok(Number.isNaN(tallestUnder(unopened)));
  // When the tree has gained tiles the answer is worked out again.
  unopened.children[1].children.push(leaf(60)); tileset._statistics.numberOfTilesTotal = 6;
  assert.equal(tallestUnder(unopened), 60);
});

test('trees are asked for coarser on a phone and in the light quality, finer in the sharp one', () => {
  assert.equal(treeDetail(), TREE_DETAIL.auto);
  assert.ok(treeDetail('high') < treeDetail('auto') && treeDetail('auto') < treeDetail('low'));
  assert.ok(treeDetail('auto', {handheld: true}) > treeDetail('auto'));
  assert.ok(treeDetail('low', {handheld: true}) > treeDetail('low'));
  assert.equal(treeDetail('high', {handheld: true}), TREE_DETAIL.auto);
  assert.match(read('user_application/web/domains/drone/drone_scene.js'), /this\.sky\?\.setTreeDetail\?\.\(quality, /);
});

test('a desktop page stops drawing what is too small to see: far vertiport faces and parked carriers', () => {
  assert.equal(layerBudgets(performanceProfile()).vertiports.structureDistance, DESKTOP_FRAME.deckStructure);
  const carrier = read('digital_twin/visualization/web/skid_carrier.js');
  assert.match(carrier, /return handheld\(\)\|\|leanScenes\.has\(scene\)\?HANDHELD_FRAME\.deckLife:DESKTOP_FRAME\.deckLife;/);
  assert.match(carrier, /DistanceDisplayCondition\(0,this\.reach=carrierReach\(this\.scene\)\)/);
  assert.match(carrier, /if\(reach!==this\.reach\)\{this\.reach=reach;model\.distanceDisplayCondition=new C\.DistanceDisplayCondition\(0,reach\);\}/, 'a carrier follows a display that turns lean');
});

// 2026-12-17, the first outside visitors' records: 85 stops and 60 jumps a minute in a flight room over a mobile
// line, while the flight was being drawn by its own clock. The record was given the newest report's `time_s`, which
// stands still for every picture drawn past that report (the report is carried on) and leaps when the next arrives.
test('a flight room reports the flight time it draws, so a report carried on is not read as a stop and a jump', async () => {
  const {FlightTimeline} = await import('../../../../user_application/web/domains/drone/flight_timeline.js');
  const {FrameSample} = await import('../../../../user_application/web/shell/frame_probe.js');
  const timeline = new FlightTimeline(), byReport = new FrameSample(0), byDrawn = new FrameSample(0);
  // A report for every 47 ms of flight, arriving up to 70 ms late now and then (the visitor's line: 86 ms between
  // reports at the 95th percentile, 130 to 230 ms at the worst), drawn thirty times a second for a minute.
  const late = [0, 5, 60, 0, 10, 70, 0, 3], reports = [];
  for (let k = 0; k * 47 < 61000; k++) reports.push({at: 100 + k * 47 + late[k % late.length], state: {time_s: k * .047,
    north_m: k * .47, east_m: 0, altitude_m: 30, north_mps: 10, east_mps: 0, climb_mps: 0, heading_deg: 0, roll_deg: 0, pitch_deg: 0}});
  // A line delivers in order: a late report holds the ones behind it back.
  for (let k = 1; k < reports.length; k++) reports[k].at = Math.max(reports[k].at, reports[k - 1].at);
  let next = 0, north = null, still = 0, frames = 0;
  for (let now = 100; now < 60000; now += 1000 / 30) {
    while (next < reports.length && reports[next].at <= now) timeline.push(reports[next].state, reports[next++].at);
    const state = timeline.sample(now);
    if (!state || now < 2000) continue;
    byReport.frame(now, now + 5, state.time_s, 1, now);
    byDrawn.frame(now, now + 5, timeline.drawnTime, 1, now);
    frames++;
    if (north !== null && state.north_m - north < .01) still++;
    north = state.north_m;
  }
  assert.equal(still, 0, 'the aircraft moved in every picture');
  assert.ok(byReport.stops + byReport.jumps > frames * .05, `the newest report's time read as uneven: ${byReport.stops} stops, ${byReport.jumps} jumps in ${frames}`);
  assert.equal(byDrawn.stops + byDrawn.jumps, 0, `the drawn time does not: ${byDrawn.stops} stops, ${byDrawn.jumps} jumps`);
  assert.match(read('user_application/web/domains/drone/drone_studio.js'), /Number\.isFinite\(this\.timeline\.drawnTime\) \? this\.timeline\.drawnTime : state\.time_s;\n\s+probe\.frame\(name,started,shownTime,/);
});

test('a flight room whose display was graded down in auto draws the light quality\'s ground, buildings and trees', () => {
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  const set = scene.slice(scene.indexOf('  setQuality(quality) {'), scene.indexOf('  applyDetail(quality) {'));
  assert.match(set, /this\.leanDetail = false;\n\s+this\.applyDetail\(quality\);/, 'a choice starts from its own detail');
  const detail = scene.slice(scene.indexOf('  applyDetail(quality) {'), scene.indexOf('  async calibrateDisplay() {'));
  for (const part of ['detail.base =', 'layer.screenSpaceError =', 'layer.photoBudgetM =', 'layer.setFarShare(', 'setTreeDetail?.(quality'])
    assert.ok(detail.includes(part), part);
  assert.doesNotMatch(detail, /setMode\(|calibrateDisplay\(/, 'the display\'s own mode is the choice\'s, not the detail\'s');
  assert.match(scene, /const lean=this\.quality==='auto' && pilot\.lean;\n\s+if \(lean!==Boolean\(this\.leanDetail\)\) \{this\.leanDetail=lean;this\.applyDetail\(lean\?'low':this\.quality\);\}/);
});

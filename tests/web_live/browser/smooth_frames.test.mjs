// 2026-12-17 "느릿느릿, 버벅이지 않게, 적어도 20fps 이상, 최대 fps는 30": one pace for every scene that follows the
// display, a floor that gives up pixels under twenty frames a second, building tiles too small to show left alone,
// and the trees' detail by quality and device. (visualization/frame_pace.js, display_resolution.js,
// far_building_ring.js, ground_trees.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FRAME_RATE, FramePace, refreshesPerFrame, paceWidget, calmResize} from '../../../visualization/web/frame_pace.js';
import {DisplayResolution, FLOOR_MIN, FLOOR_STEP, FLOOR_SLOW_MS, TOUCH_SHARP} from '../../../visualization/web/display_resolution.js';
import {shownPixels, smallRestRoom, tallestUnder, RING_KIND, SMALL_FOOT_M} from '../../../visualization/web/far_building_ring.js';
import {treeDetail, TREE_DETAIL} from '../../../visualization/web/ground_trees.js';
import {detailFor} from '../../../visualization/web/detail_grades.js';
import {performanceProfile, layerBudgets, DESKTOP_FRAME, HANDHELD_FRAME, LEAN_FRAME} from '../../../visualization/web/performance_profile.js';

test('a frame already queued when WebGL is lost cannot submit a draw before the lost event arrives',()=>{
  let time=0,missing=false,calls=0;
  const gl={isContextLost(){return missing;}};
  const widget={scene:{context:{_gl:gl}},render(){calls++;}};
  const release=paceWidget(widget,{view:{performance:{now:()=>time}}});
  widget.render();assert.equal(calls,1);
  time=61;missing=true;widget.render();assert.equal(calls,1);
  time=120;missing=false;widget.render();assert.equal(calls,2);
  release();
});

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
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

test('a display is known by its quickest refreshes: neither a slow view nor a slow start changes its pace', () => {
  const refreshes = (pace, ms, seconds) => {for (const end = pace.at + seconds * 1000; pace.at < end;) pace.due(pace.at += ms);};
  const display = hz => {const pace = new FramePace(); pace.at = 1000; if (hz) refreshes(pace, 1000 / hz, 3); return pace;};
  for (const [hz, ms] of [[32, 31.25], [50, 40], [60, 33.3], [75, 40], [90, 33.3], [120, 33.3], [144, 34.7], [165, 36.4], [240, 33.3]]) {
    const pace = display(hz); assert.ok(Math.abs(pace.interval - ms) < .1, `${hz} Hz: ${pace.interval}`);
    // The main thread holds every refresh for 66 ms from here on, and then the tab is put away for a while.
    refreshes(pace, 66, 5); assert.ok(Math.abs(pace.interval - ms) < .1, `${hz} Hz in a slow view: ${pace.interval}`);
    pace.at += 60000; refreshes(pace, 66, 3); assert.ok(Math.abs(pace.interval - ms) < .1);
  }
  assert.equal(display().interval, undefined, 'nothing is known yet');
  const slow = display(); refreshes(slow, 66, 3); assert.equal(slow.interval, 42, 'no display is as slow as this view');
  const loose = display(); refreshes(loose, .1, .1); assert.equal(loose.interval, undefined, 'callbacks of a page that nothing paces');
  // 165 Hz lies between five refreshes and six. A slow start had left it at one, 165 frames a second.
  const late = display(); refreshes(late, 60, 3); assert.equal(late.refreshes, 1);
  refreshes(late, 1000 / 165, 3); assert.equal(late.refreshes, 6);
});

test('a late callback history cannot skip a full budget or produce a burst during recovery', () => {
  for (const rate of [30, 20]) {
    const step = 1000 / rate;
    for (const prior of [step, 3 * step, 4 * step]) {
      const pace = new FramePace(rate);
      let now = 0;
      for (let i = 0; i < 45; i++) pace.due(now += prior);
      assert.equal(pace.refreshes, 1);
      for (let i = 0; i < 6; i++) {
        assert.equal(pace.due(now += step / 2 + .1), false, 'no double-speed burst');
        assert.equal(pace.due(now += step / 2 - .1), true, 'take the first full interval');
      }
      pace.free = true;
      assert.equal(pace.due(now + 1), true, 'calibration remains free');
    }
  }
  for (const hz of [32, 34, 35, 35.9]) {
    const pace = new FramePace();
    for (let i = 0; i < 100; i++) {
      const took = pace.due(i * 1000 / hz);
      if (i >= 35) assert.equal(took, true, `${hz} Hz should not be halved`);
    }
  }
});

test('the map tells both of its rules the pace of its display, and each what the other knows', () => {
  const frame = read('visualization/web/globe.js').replaceAll('\r', '');
  assert.match(frame, /paceMs=\(v\.cesiumWidget\?\?v\)\.aerodtPace\?\.pace\?\.interval;/);
  assert.match(frame, /this\.renderBudget\?\.update\(v\.camera,\{[^}]*graphics,timed,[^}]*paceMs,spare:this\.displayResolution\?\.spare===true/);
  assert.match(frame, /this\.displayResolution\.observe\(\{[^}]*graphics,timed,\s*paceMs,cpuMs:this\.renderBudget\?\.recentCpuMs,wholeMs:this\.renderBudget\?\.wholeMs/);
});

test('a covered widget keeps its clock, returns immediately and releases its cover with the pace', () => {
  let now = 24, covered = false, requested = 0;
  const frames = [], widget = {render: () => frames.push(now), scene: {requestRender() {requested++;}}};
  const view = {performance: {now: () => now}};
  const release = paceWidget(widget, {view, covered: () => covered});
  widget.render();
  covered = true;
  for (let i = 0; i < 12; i++) { now += 16; widget.render(); }
  assert.deepEqual(frames, [24]);
  covered = false;
  widget.render();
  assert.deepEqual(frames, [24, 216]);
  assert.equal(requested, 1);
  now += 40; widget.render();
  assert.equal(requested, 1);
  covered = true; release(); widget.render();
  assert.equal(frames.length, 4);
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
  for (const file of ['visualization/web/globe.js', 'visualization/web/twinning_map.js',
    'visualization/web/model_preview.js', 'solutions/aam/integrated_operations/ui/vertiport_studio/deck_scene3d.js',
    'solutions/aam/integrated_operations/ui/comm_studio/comm_globe.js', 'tools/flight_models/review/front_tiltrotor_review.js']) {
    const source = read(file);
    assert.doesNotMatch(source, /targetFrameRate\s*[:=]\s*\d/, `${file} sets no frame-rate gate`);
    assert.match(source, /paceWidget\(/, `${file} is paced`);
  }
  assert.match(read('solutions/aam/flight_simulation/ui/drone_studio.js'), /if \(!this\.pace\.due\(time\)\)/);
});

test('no screen offers a frame rate: the settings row and the film export choice are gone', () => {
  assert.doesNotMatch(read('platform/web/performance_settings.js'), /performance-frame-rate|60 FPS|frameSelect/);
  assert.doesNotMatch(read('solutions/cinema/studio/ui/model_gallery_studio.js'), /seg\('프레임'/);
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

// A map on a page, as the engine works it: its loop asks for a resize and then a draw on every refresh, a new size
// empties the canvas, and a viewer asks for a resize once more inside every draw. `hz` is the display's.
function mapOnPage({hz = 60, clientWidth = 1000, clientHeight = 500, paced = true, viewer = true} = {}) {
  let now = 1000;
  const css = {width: clientWidth, height: clientHeight}, observers = [], events = [], page = {};
  class Element {}
  Object.defineProperty(Element.prototype, 'clientWidth', {configurable: true, get: () => css.width});
  Object.defineProperty(Element.prototype, 'clientHeight', {configurable: true, get: () => css.height});
  const view = {Element, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, performance: {now: () => now},
    document: {timeline: {get currentTime() {return now;}}},
    ResizeObserver: class {constructor(fn) {this.fn = fn; observers.push(this);} observe() {} disconnect() {this.fn = () => {};}}};
  const event = () => {const list = new Set(); return {list, addEventListener(fn) {list.add(fn); return () => list.delete(fn);}, raise() {for (const fn of [...list]) fn();}};};
  const canvas = Object.assign(new Element(), {width: clientWidth, height: clientHeight});
  const scene = {preUpdate: event(), postUpdate: event(), preRender: event(), camera: {frustum: {aspectRatio: 2}},
    render() {
      scene.preUpdate.raise(); scene.postUpdate.raise(); scene.preRender.raise();
      page.empty = false; page.draws++; events.push(['draw', canvas.width, now]);
    }};
  const widget = {canvas, container: new Element(), scene, resolutionScale: 1, useDefaultRenderLoop: true, _forceResize: false, _lastDevicePixelRatio: 1,
    resize() {
      this._forceResize = false; this._lastDevicePixelRatio = view.devicePixelRatio;
      canvas.width = Math.floor(css.width * this.resolutionScale); canvas.height = Math.floor(css.height * this.resolutionScale);
      this.canRender = canvas.width > 0 && canvas.height > 0;
      if (this.canRender) scene.camera.frustum.aspectRatio = canvas.width / canvas.height;
      page.empty = true; page.resizes++; events.push(['resize', canvas.width, now]);
    },
    canRender: clientWidth > 0 && clientHeight > 0,
    render() {if (this.canRender) scene.render();}};
  class Viewer {resize() {widget.resize();}}
  const target = viewer ? Object.assign(new Viewer(), {cesiumWidget: widget, container: widget.container}) : widget;
  if (viewer) scene.postUpdate.addEventListener(() => Viewer.prototype.resize.call(target));
  Object.assign(page, {canvas, scene, widget, target, view, events, empty: false, draws: 0, resizes: 0, blank: 0, get now() {return now;},
    scale(value) {widget.resolutionScale = value; widget._forceResize = true;},
    window(width, height) {css.width = width; css.height = height; for (const o of observers) o.fn(); target.resize();},
    // One refresh of the display: the loop, then what is on the screen afterwards.
    refresh() {now += 1000 / hz; if (widget.useDefaultRenderLoop) {widget.resize(); widget.render();} if (page.empty) page.blank++;},
    run(seconds, each = () => {}) {for (let k = 0; k < hz * seconds; k++) {each(k); page.refresh();}}});
  page.release = paced ? paceWidget(target, {view}) : calmResize(target, {view});
  page.run(1); page.draws = page.resizes = page.blank = 0; events.length = 0;
  return page;
}

test('a canvas takes a new size only in the refresh that draws it, so none is ever shown empty', () => {
  for (const hz of [32, 60, 120, 144]) for (const viewer of [true, false]) {
    const page = mapOnPage({hz, viewer});
    // The map sets its resolution while a frame is being drawn (preRender), after that frame's own resize.
    const wanted = [.7, 1, .8, 1], steps = [];
    page.scene.preRender.addEventListener(() => {if (page.draws % 5 === 4 && wanted.length) {steps.push(wanted[0]); page.scale(wanted.shift());}});
    page.run(2);
    assert.equal(steps.length, 4); assert.equal(page.resizes, 4, `${hz} Hz: one resize for one change`);
    assert.equal(page.blank, 0, `${hz} Hz`); assert.equal(page.canvas.width, 1000);
    const at = page.events.map(([kind]) => kind);
    for (const [k, kind] of at.entries()) if (kind === 'resize') assert.equal(at[k + 1], 'draw');
    // The frame after the change is drawn at its size, not one later.
    const widths = page.events.filter(([kind]) => kind === 'draw').map(([, width]) => width);
    assert.equal(widths[5], 700); assert.equal(widths[4], 1000);
  }
});

test('a dragged window is followed at the pace of the frames, and never empty between them', () => {
  const page = mapOnPage({hz: 144});
  page.run(1, k => page.window(1000 + k, 500));
  assert.equal(page.blank, 0); assert.ok(page.resizes <= 31, `${page.resizes} resizes in a second`);
  page.run(.1);
  assert.equal(page.canvas.width, 1143, 'and it ends at the size of the window');
  // Asked for by the page itself, the view has its new shape at once: a preview places its camera by it.
  page.window(500, 500);
  assert.equal(page.scene.camera.frustum.aspectRatio, 1); assert.equal(page.canvas.width, 1143); assert.equal(page.empty, false);
  page.run(.1); assert.equal(page.canvas.width, 500);
});

test('a frame asked for through the scene has its own size, and a widget that does not run its loop resizes when asked', () => {
  for (const viewer of [true, false]) {
    const page = mapOnPage({hz: 144, viewer});
    page.scale(2); page.scene.render();
    assert.deepEqual(page.events.at(-1).slice(0, 2), ['draw', 2000], 'a capture at twice the size');
    page.scale(1); page.scene.render(); assert.deepEqual(page.events.at(-1).slice(0, 2), ['draw', 1000]);
    // A map put away: whoever draws it next, the size is right.
    page.widget.useDefaultRenderLoop = false;
    page.window(800, 400); assert.equal(page.canvas.width, 800);
    page.scale(.5); page.target.resize(); assert.equal(page.canvas.width, 400);
    page.widget.useDefaultRenderLoop = true; page.run(.1); assert.equal(page.canvas.width, 400);
    page.release();
    assert.equal(page.scene.preUpdate.list.size, 0, 'nothing is left on the scene');
    page.scale(1); page.widget.resize(); assert.equal(page.canvas.width, 800, 'the engine’s own way again');
  }
  // Calmed only: whoever draws this widget paces it, and resizes it right before a draw.
  const own = mapOnPage({paced: false});
  own.scale(.5); own.target.resize(); assert.equal(own.canvas.width, 500);
});

test('a map that starts without a size is drawn as soon as it has one', () => {
  // The engine draws nothing into a canvas of no size, so the size cannot wait for the scene's own events.
  const page = mapOnPage({clientWidth: 0, clientHeight: 0});
  assert.equal(page.draws, 0);
  page.window(640, 480); page.run(.1);
  assert.equal(page.canvas.width, 640); assert.ok(page.draws > 0); assert.equal(page.blank, 0);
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
  const globe = read('visualization/web/globe.js');
  assert.match(globe, /get detailRow\(\) \{return detailFor\(this\.quality,this\.displayResolution,\{hand:this\.handheld\}\);\}/, 'the map reads the one word');
  assert.doesNotMatch(globe, /displayResolution\?\.mode==='efficient'/);
  // The trails of a flying camera cost half a millisecond: they go only with the picture the operator chose himself.
  assert.equal(detailFor('auto', d).trails, true);
  assert.equal(detailFor('low', display('efficient')).trails, false);
  assert.match(read('visualization/web/world_layers.js'), /this\.exposure\?\.step\(now, \{\.\.\.flight, radius: [^\n]+\n\s+lean: !this\.detail\.trails,/);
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
  assert.match(read('visualization/web/display_resolution.js'), /const paced=this\.pace\?\?\(this\.viewer\.cesiumWidget\?\?this\.viewer\)\.aerodtPace\?\.pace;/);
  assert.match(read('solutions/aam/flight_simulation/ui/drone_studio.js'), /framePace: this\.pace,/);
  assert.match(read('solutions/aam/flight_simulation/ui/drone_scene.js'), /pilot\.pace = this\.framePace \?\? null;/);
});

test('a lean desktop draws the aircraft the person is with in full and the rest lightly, and keeps what it holds', () => {
  const p = performanceProfile(), usual = layerBudgets(p), lean = layerBudgets(p, null, true);
  assert.equal(usual.lean, false); assert.equal(lean.lean, true); assert.equal(lean.frame, null, 'not a handheld page: depth reads and FXAA stay');
  assert.equal(lean.entities.fullRigPixels, LEAN_FRAME.fullRigPixels); assert.equal(lean.entities.watchedRigPixels, LEAN_FRAME.watchedRigPixels);
  assert.ok(LEAN_FRAME.watchedRigPixels > HANDHELD_FRAME.watchedRigPixels, 'a desk’s view is larger: the watched aircraft is drawn in full only from closer');
  assert.ok(lean.entities.maxDetailedModels < usual.entities.maxDetailedModels && lean.entities.maxModels <= LEAN_FRAME.models);
  assert.ok(lean.vertiports.detailDistance <= LEAN_FRAME.deckDetail && lean.vertiports.structureDistance < usual.vertiports.structureDistance);
  assert.equal(lean.vertiports.lifeDistance, 220, 'show detailed facilities on the nearest deck');
  assert.match(read('visualization/web/globe.js'), /leanCarriers\(this\.viewer\?\.scene,lean\);/);
  assert.equal(lean.terrain.cache, usual.terrain.cache); assert.deepEqual(lean.buildings, usual.buildings);
  assert.equal(lean.terrain.error, 4, 'the far ground is asked for coarser');
  assert.equal(lean.entities.maxResidentModels, usual.entities.maxResidentModels, 'what is kept in memory is the desktop’s own');
  const hand = {models: 12, terrainTiles: 100, terrainError: 3};
  const slow = layerBudgets(p, hand, true), kept = layerBudgets(p, hand, false);
  for (const part of ['entities', 'vertiports', 'buildings', 'frame', 'lean']) assert.deepEqual(slow[part], kept[part], `a handheld page has its own budget already: ${part}`);
  assert.deepEqual([kept.terrain.error, slow.terrain.error], [3.5, 4], 'only its ground is asked for a little coarser');
  assert.match(read('visualization/web/globe.js'), /if\(\(efficient!==\(this\.leanBudget\?\?false\)\|\|\(this\.displayResolution\?\.eased\|\|0\)!==\(this\.easedBudget\?\?0\)\)&&this\.performanceOptions\)\s*this\.setPerformanceOptions\(this\.performanceOptions\);/);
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
  assert.ok(treeDetail('low', {handheld: true}) >= treeDetail('low'));
  assert.equal(treeDetail('high', {handheld: true}), TREE_DETAIL.auto);
  assert.match(read('solutions/aam/flight_simulation/ui/drone_scene.js'), /this\.sky\?\.setDetail\?\.\(row\);/);
});

test('a desktop page stops drawing what is too small to see: far vertiport faces and parked carriers', () => {
  assert.equal(layerBudgets(performanceProfile()).vertiports.structureDistance, DESKTOP_FRAME.deckStructure);
  const carrier = read('visualization/web/skid_carrier.js');
  assert.match(carrier, /return handheld\(\)\|\|leanScenes\.has\(scene\)\?HANDHELD_FRAME\.deckLife:DESKTOP_FRAME\.deckLife;/);
  assert.match(carrier, /DistanceDisplayCondition\(0,this\.reach=carrierReach\(this\.scene\)\)/);
  assert.match(carrier, /if\(reach!==this\.reach\)\{this\.reach=reach;model\.distanceDisplayCondition=new C\.DistanceDisplayCondition\(0,reach\);\}/, 'a carrier follows a display that turns lean');
});

// 2026-12-17, the first outside visitors' records: 85 stops and 60 jumps a minute in a flight room over a mobile
// line, while the flight was being drawn by its own clock. The record was given the newest report's `time_s`, which
// stands still for every picture drawn past that report (the report is carried on) and leaps when the next arrives.
test('a flight room reports the flight time it draws, so a report carried on is not read as a stop and a jump', async () => {
  const {FlightTimeline} = await import('../../../solutions/aam/flight_simulation/ui/flight_timeline.js');
  const {FrameSample} = await import('../../../platform/web/shell/frame_probe.js');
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
  assert.match(read('solutions/aam/flight_simulation/ui/drone_studio.js'), /Number\.isFinite\(this\.timeline\.drawnTime\) \? this\.timeline\.drawnTime : state\.time_s;\n\s+probe\.frame\(name,started,shownTime,/);
});

test('a flight room and the map ask the same table, and a display found too slow changes both in the same way', () => {
  const scene = read('solutions/aam/flight_simulation/ui/drone_scene.js'), globe = read('visualization/web/globe.js');
  assert.match(scene, /get detailRow\(\) \{ return detailFor\(this\.quality, this\.displays\?\.\[0\], \{hand: HAND, scenes: 2, turns: true\}\); \}/);
  assert.match(globe, /get detailRow\(\) \{return detailFor\(this\.quality,this\.displayResolution,\{hand:this\.handheld\}\);\}/);
  const detail = scene.slice(scene.indexOf('  applyDetail() {'), scene.indexOf('  async calibrateDisplay() {'));
  for (const part of ['detail.base = row.ground.error', 'layer.setDetail(row.city)', 'this.sky?.setDetail?.(row)', 'this.vertiports?.setDetail(row.decks, row.picture)'])
    assert.ok(detail.includes(part), part);
  assert.doesNotMatch(detail, /setMode\(|calibrateDisplay\(/, 'the display\'s own mode is the choice\'s, not the detail\'s');
  // The display that steps down says so once, and the room takes its new row, sky and leaves with it.
  assert.match(scene, /this\.displays\[0\]\.onChange = \(\) => \{if \(!this\.choosing\) this\.setLook\(this\.look\);\};/);
});

test('releasing an earlier attachment again leaves the new render and resize hooks alone', () => {
  for (const paced of [true, false]) {
    const {target, view, widget, canvas, scene, release} = mapOnPage({paced});
    release();
    const current = (paced ? paceWidget : calmResize)(target, {view});
    const {render, resize} = widget, outer = target.resize;
    release();
    assert.equal(widget.render, render);
    assert.equal(widget.resize, resize);
    assert.equal(target.resize, outer);
    assert.ok(Object.hasOwn(canvas, 'clientWidth'));
    assert.equal(scene.preUpdate.list.size, 1);
    current();
    assert.equal(scene.preUpdate.list.size, 0);
    assert.equal(Object.hasOwn(canvas, 'clientWidth'), false);
  }
});

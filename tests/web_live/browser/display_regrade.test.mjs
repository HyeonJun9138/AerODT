import test from 'node:test';
import assert from 'node:assert/strict';
import {DisplayResolution, LOADING_MS, LOADING_TILES, RISES, RISE_AFTER_MS, RISE_HELD_MS, displayProfile} from '../../../visualization/web/display_resolution.js';
import {FrameTiming} from '../../../visualization/web/frame_timing.js';

// The startup sample grades an almost empty globe. A display that looked quick
// there kept its budget for the whole session however heavy the scene became,
// which is how an ultrawide ends up drawing all 4.95 million of its pixels at
// ten frames a second: the grade is measured once and the work grows after it.

const ULTRAWIDE = {clientWidth: 3440, clientHeight: 1440};

function resolution({tier = 'fast', mode = 'auto'} = {}) {
  const canvas = {style: {}, getContext: () => null};
  const viewer = {canvas, container: ULTRAWIDE, resolutionScale: 1,
    useBrowserRecommendedResolution: true, scene: {requestRender() {}}};
  const environment = {devicePixelRatio: 1, innerWidth: 3440, innerHeight: 1440,
    addEventListener() {}, removeEventListener() {}, setTimeout() {}, clearTimeout() {},
    matchMedia: () => ({addEventListener() {}, removeEventListener() {}}), document: null};
  const display = new DisplayResolution(viewer, {environment, mode, sample: async () => ({status: 'measured', samples: 30, p50Ms: 10, p75Ms: 12})});
  display.tier = tier;
  display.result = {status: 'measured', samples: 30};
  display.refresh({notify: false});
  return {display, viewer};
}

const SLOW = {samples: 40, p50Ms: 95, p75Ms: 110};
const QUICK = {samples: 40, p50Ms: 9, p75Ms: 12};

test('an ultrawide graded fast draws every native pixel, which is the thing to catch', () => {
  const fast = displayProfile({width: 3440, height: 1440, dpr: 1}, {mode: 'auto', tier: 'fast'});
  assert.equal(fast.pixelRatio, 1, '예산이 화면보다 커서 줄이지 않는다');
  assert.equal(fast.renderWidth * fast.renderHeight, 3440 * 1440);
  const cheap = displayProfile({width: 3440, height: 1440, dpr: 1}, {mode: 'auto', tier: 'constrained'});
  assert.ok(cheap.renderWidth * cheap.renderHeight < fast.renderWidth * fast.renderHeight / 2,
    '한 단계 내리면 픽셀이 절반 아래로');
});

test('frames that stay slow lower the grade, and only after they stay slow', () => {
  const {display, viewer} = resolution();
  assert.equal(viewer.resolutionScale, 1);
  // A hitch is not a grade. Six seconds of it is.
  display.observe({...SLOW, now: 0});
  display.observe({...SLOW, now: 3000});
  assert.equal(display.tier, 'fast', '몇 초로는 등급을 바꾸지 않는다');
  display.observe({...SLOW, now: 6500});
  assert.equal(display.tier, 'constrained');
  assert.ok(viewer.resolutionScale < .7, `배율 ${viewer.resolutionScale}`);
});

test('a moment of recovery resets the case against the grade', () => {
  const {display} = resolution();
  display.observe({...SLOW, now: 0});
  display.observe({...QUICK, now: 3000});      // 회복
  display.observe({...SLOW, now: 5000});
  display.observe({...SLOW, now: 8000});       // 회복 뒤 3초뿐
  assert.equal(display.tier, 'fast', '느린 시간이 이어져야 한다');
});

test('the grade is never raised from a quiet moment', () => {
  const {display} = resolution({tier: 'constrained'});
  for (let now = 0; now <= 30000; now += 1000) display.observe({...QUICK, now});
  assert.equal(display.tier, 'constrained', '다시 맞추기로만 올라간다');
});

test('a display the operator graded themselves is not second-guessed', () => {
  for (const mode of ['sharp', 'efficient']) {
    const {display} = resolution({mode});
    for (let now = 0; now <= 20000; now += 1000) display.observe({...SLOW, now});
    assert.equal(display.tier, 'fast', mode);
  }
});

test('a grade is not lowered on a handful of frames, or while one is being taken', () => {
  const {display} = resolution();
  for (let now = 0; now <= 20000; now += 1000) display.observe({samples: 8, p50Ms: 95, p75Ms: 110, now});
  assert.equal(display.tier, 'fast', '표본이 모자라면 판단하지 않는다');

  const sampling = resolution().display;
  sampling.result = {status: 'sampling', samples: 0};
  for (let now = 0; now <= 20000; now += 1000) sampling.observe({...SLOW, now});
  assert.equal(sampling.tier, 'fast', '측정 중에는 끼어들지 않는다');
});

test('the timing the grader reads is the same ring the readout does', () => {
  const timing = new FrameTiming();
  let now = 0;
  for (let i = 0; i < 60; i++) {timing.record(now); now += 100;}
  const summary = timing.summary();
  assert.ok(Number.isFinite(summary.p75Ms), 'p75가 나온다');
  assert.ok(summary.p50Ms <= summary.p75Ms && summary.p75Ms <= summary.p95Ms, '같은 표본에서 정렬된 값');
  assert.equal(summary.samples, 59);
});

// A map gives every frame it draws. `cost(scale)` is what one of this display's frames costs at a buffer scale,
// `lean`, `look` and `samples` note when each part of a change came.
function drawn({mode = 'auto', tier = 'constrained', cost, width = 1118, height = 716}) {
  const log = [], canvas = {style: {}, getContext: () => null};
  let samples = 4, scale = 1, frame = 0;
  const viewer = {canvas, container: {clientWidth: width, clientHeight: height}, useBrowserRecommendedResolution: true,
    get resolutionScale() {return scale;}, set resolutionScale(value) {scale = value; log.push([frame, 'size', value]);},
    scene: {requestRender() {}, get msaaSamples() {return samples;}, set msaaSamples(value) {samples = value; log.push([frame, 'samples', value]);}}};
  const environment = {devicePixelRatio: 1, innerWidth: width, innerHeight: height,
    addEventListener() {}, removeEventListener() {}, setTimeout() {}, clearTimeout() {},
    matchMedia: () => ({addEventListener() {}, removeEventListener() {}}), document: null};
  const display = new DisplayResolution(viewer, {environment, mode, onChange: () => log.push([frame, 'look'])});
  display.tier = tier; display.result = {status: 'measured', samples: 30}; display.refresh({notify: false});
  log.length = 0;
  const timing = new FrameTiming();
  let now = 0, lean = display.lean;
  const run = (seconds, {moving = false, arrived = false, motion = 1} = {}) => {
    for (const end = now + seconds * 1000; now < end;) {
      now += cost(scale, now); frame++; timing.record(now);
      display.observe({...timing.summary(), recentMs: timing.recentMs, lastMs: timing.lastMs, now, moving, arrived});
      if (display.lean !== lean) {lean = display.lean; log.push([frame, 'layers', lean]);}
      display.applyMotion(motion);
    }
  };
  return {display, viewer, log, run, get frame() {return frame;}, get now() {return now;}, sizes: () => log.filter(([, kind]) => kind === 'size').map(([, , value]) => +value.toFixed(3))};
}

test('a floor step that shortens nothing is taken back within seconds and leaves the picture sharp', () => {
  for (const mode of ['auto', 'sharp', 'efficient']) {
    const d = drawn({mode, cost: () => 50});
    d.run(20);
    assert.deepEqual(d.sizes(), [.8, .64, 1], `${mode}: two sizes tried, then the whole buffer again`);
    assert.equal(d.display.floor.stuck, true);
    const [first, , last] = d.log.filter(([, kind]) => kind === 'size').map(([at]) => at);
    assert.ok((last - first) * 50 < 3000, `${(last - first) * 50} ms of softer picture`);
    d.run(120); assert.equal(d.sizes().length, 3, 'and not tried again');
  }
});

test('a step kept is one that helps in both directions, and the steps after it are believed', () => {
  // 20 ms of other work and 60 of pixels: 80 ms at the full size, 58 a step down, 45 two down, 36 three down.
  const d = drawn({mode: 'sharp', cost: scale => 20 + 60 * scale ** 2});
  d.run(30);
  assert.deepEqual(d.sizes(), [.8, 1, .8, .64], 'taken back once to be sure');
  assert.equal(d.display.floor.stuck, false); assert.ok(20 + 60 * d.viewer.resolutionScale ** 2 < 45);
});

test('frames that got shorter by themselves do not keep a step', () => {
  // The machine was busy with something else until just after the step.
  let step = null;
  const d = drawn({cost: (scale, now) => {if (scale < 1) step ??= now; return step === null || now < step + 100 ? 60 : 48;}});
  d.run(30);
  assert.equal(d.viewer.resolutionScale, 1); assert.equal(d.display.floor.stuck, true);
  assert.deepEqual(d.sizes(), [.8, 1]);
});

test('the floor is tried only on a view at rest, and a view that moved away is judged from both sizes', () => {
  const cost = scale => 20 + 40 * scale ** 2;
  const d = drawn({cost});
  d.run(30, {moving: true}); assert.deepEqual(d.sizes(), [], 'a moving view has its own budget');
  d.run(30, {arrived: true}); assert.deepEqual(d.sizes(), [], 'frames long with what arrived are no slow drawing');
  while (!d.display.floor.trial) d.run(.05);
  d.run(2, {moving: true}); assert.deepEqual(d.sizes(), [.8], 'nothing is resized under the hand');
  d.run(5); assert.deepEqual(d.sizes(), [.8, 1, .8]); assert.equal(d.display.floor.proven, true);
  // Moved while it was back at its full size: nothing is owed, and it is tried again from the start.
  const again = drawn({cost});
  while (again.display.floor.trial?.small === undefined) again.run(.05);
  again.run(1, {moving: true});
  assert.equal(again.display.floor.trial, null); assert.equal(again.viewer.resolutionScale, 1);
  again.run(8); assert.equal(again.display.floor.proven, true); assert.equal(+again.viewer.resolutionScale.toFixed(3), .8);
  // A changed motion scale is a changed size: the frames before it are not compared with those after.
  const cut = drawn({cost}); cut.run(3, {motion: .7}); cut.run(.5);
  assert.equal(cut.display.floor.trial, null); assert.equal(cut.display.still.count < 20, true);
  // In a cockpit no hand is on the view when the motion's budget gives back its pixels: a step is not judged across that.
  const seat = drawn({cost: scale => 40 + 60 * scale ** 2});
  while (!seat.display.floor.trial) seat.run(.05, {motion: .7});
  seat.run(.1); assert.equal(seat.display.floor.trial.moved, true);
  while (seat.display.floor.trial?.small === undefined) seat.run(.05);
  seat.run(.1, {motion: .7}); assert.equal(seat.display.floor.trial, null);
});

test('a grade that comes down waits for the view to rest and comes in parts, the size and its samples in one rebuilding', () => {
  const d = drawn({tier: 'fast', cost: () => 60, width: 3440, height: 1440});
  assert.equal(d.viewer.scene.msaaSamples, 4);
  d.run(10, {moving: true}); assert.equal(d.display.tier, 'fast'); assert.deepEqual(d.log, [], 'not under the hand');
  d.run(3);
  assert.equal(d.display.tier, 'constrained');
  const [size, samples, layers, look, ...rest] = d.log;
  assert.deepEqual([size[1], samples[1], layers[1], look[1]], ['size', 'samples', 'layers', 'look']); assert.deepEqual(rest, []);
  assert.equal(samples[0], size[0] + 1, 'the frame drawn at the new size is the first with the new samples');
  assert.ok(layers[0] > samples[0] + 1 && look[0] > layers[0] + 1, 'and the frames they cost are apart');
  assert.equal(samples[2], 1); assert.equal(layers[2], true);
  // A hand on the view again puts off what is left.
  const held = drawn({tier: 'fast', cost: () => 60, width: 3440, height: 1440});
  while (held.display.tier === 'fast') held.run(.05);
  held.run(3, {moving: true}); assert.deepEqual(held.log.map(([, kind]) => kind), ['size', 'samples']);
  held.run(1); assert.deepEqual(held.log.map(([, kind]) => kind), ['size', 'samples', 'layers', 'look']);
  // A view that never rests is not left at a grade it cannot hold.
  const cockpit = drawn({tier: 'fast', cost: () => 60, width: 3440, height: 1440});
  cockpit.run(25, {moving: true}); assert.equal(cockpit.display.tier, 'constrained'); assert.equal(cockpit.display.lean, true);
});

// The card's own clock (graphics_time.js). `ms(display)` is what it takes for the picture in hand, `frames` are the
// intervals a person sees.
function timed({display, ms, seconds, from = 0, frame = 62.5, ...rest}) {
  let now = from; const waiting = [];
  if (from) now += frame;
  for (; now < from + seconds * 1000; now += frame) {
    waiting.push({ms: ms(display), mark: {display: display.mark}});
    display.observe({samples: 40, p50Ms: 40, p75Ms: 41, recentMs: frame, lastMs: frame, now, timed: true,
      graphics: waiting.length > 2 ? waiting.shift() : null, ...rest});
  }
  return now;
}

test('a card that needs longer than a frame has gives up samples, then the grade, one at a time, moving or not', () => {
  for (const moving of [false, true]) {
    const {display} = resolution();
    // Four samples 60 ms, two 40, one 28: the last of these fits. But it has been quick with an empty globe.
    const cost = d => ({4: 60, 2: 40, 1: 28})[d.profile.msaa];
    let now = timed({display, ms: () => 8, seconds: 2, frame: 1000 / 30, moving});
    now = timed({display, ms: cost, seconds: 6, from: now, moving});
    assert.equal(display.tier, 'fast', 'a moment is not a grade');
    now = timed({display, ms: cost, seconds: 1.5, from: now, moving});
    assert.equal(display.tier, 'balanced'); assert.equal(display.profile.msaa, 2);
    now = timed({display, ms: cost, seconds: 3.5, from: now, moving});
    assert.equal(display.profile.msaa, 1); assert.equal(display.viewer.scene.msaaSamples ?? 1, 1);
    const {renderWidth} = display.profile;
    timed({display, ms: cost, seconds: 20, from: now, moving});
    assert.equal(display.tier, 'balanced', 'one sample a pixel was enough: the layers draw what they drew');
    assert.equal(display.lean, false); assert.equal(display.floor.scale, 1); assert.equal(display.profile.renderWidth, renderWidth);
    // A window of another size is graded on, not from the start; asking for it again is.
    display.refresh({notify: false}); assert.equal(display.profile.msaa, 1);
    display.setMode('auto'); assert.equal(display.profile.msaa, 2);
  }
  // A quick card on which something else runs for five seconds (a video being written) keeps what it had, whatever
  // the first view was graded: a remote display shows 32 frames a second and is never called fast.
  for (const tier of ['fast', 'balanced']) {
    const lent = resolution({tier}).display, {msaa} = lent.profile;
    let at = timed({display: lent, ms: () => 6, seconds: 3, frame: 1000 / 30});
    at = timed({display: lent, ms: () => 50, seconds: 5, from: at});
    timed({display: lent, ms: () => 6, seconds: 10, from: at, frame: 1000 / 30});
    assert.equal(lent.tier, tier); assert.equal(lent.profile.msaa, msaa);
  }
  // One that has never been quick is not waited for.
  const never = resolution().display; timed({display: never, ms: () => 60, seconds: 3.5}); assert.equal(never.tier, 'balanced');
  const heavy = resolution({tier: 'balanced'}).display;
  timed({display: heavy, ms: d => d.lean ? 30 : 50 - (d.profile.msaa > 1 ? 0 : 8), seconds: 12});
  assert.equal(heavy.tier, 'constrained'); assert.equal(heavy.lean, true); assert.equal(heavy.floor.scale, 1);
  const {display} = resolution();
  timed({display, ms: () => 30, seconds: 20});
  assert.equal(display.tier, 'fast', 'a card that is done in time keeps its grade');
  timed({display, ms: () => 60, seconds: 20, from: 20000, frame: 1000 / 30});
  assert.equal(display.tier, 'fast', 'and so does one whose clock says otherwise while its frames come in time');
});

test('neither a flight of the camera nor a picture made smaller for a moving view grades the display, unless that is late too', () => {
  const {display} = resolution({tier: 'balanced'});
  let now = timed({display, ms: () => 60, seconds: 10, scripted: true});
  assert.equal(display.moving, true); assert.equal(display.profile.msaa, 2);
  // 47 ms whole, 24 at seven tenths: the budget holds the smaller one, and nothing is known of the whole.
  display.applyMotion(.7);
  now = timed({display, ms: () => 24, seconds: 10, from: now});
  assert.equal(display.profile.msaa, 2);
  // Once the budget has seen what the pixels take it can say what the whole would (render_budget.js wholeMs).
  now = timed({display, ms: () => 24, seconds: 10, from: now, wholeMs: 29});
  assert.equal(display.profile.msaa, 2);
  timed({display, ms: () => 24, seconds: 3, from: now, frame: 1000 / 30, wholeMs: 47});
  assert.equal(display.profile.msaa, 1, 'the frames of the smaller one are in time, and it is behind all the same');
});

test('a hand that nudges the view every second brings the display to its decision as a long turn does', () => {
  const nudged = whole => {
    const {display} = resolution({tier: 'balanced'});
    let now = 0;
    for (let k = 0; k < 6 && display.profile.msaa > 1; k++) {
      display.applyMotion(.7); now = timed({display, ms: () => whole / 2, seconds: 1, from: now, frame: 1000 / 30, wholeMs: whole, moving: true});
      display.applyMotion(1); now = timed({display, ms: () => whole, seconds: 1, from: now, frame: whole});
    }
    return [display.profile.msaa, now];
  };
  const [samples, at] = nudged(47); assert.equal(samples, 1); assert.ok(at <= 4500, `${at} ms`);
  assert.equal(nudged(30)[0], 2);
});

test('what was read before a flight, a hidden tab or a stream of arrivals does not decide after it', () => {
  const dense = (display, from) => timed({display, ms: () => 60, seconds: 1.5, from});
  const between = {
    'a flight of the camera': (display, from) => timed({display, ms: () => 10, seconds: 5, from, scripted: true, moving: true}),
    'a hidden tab': (display, from) => from + 10000,
    'a cut to where tiles arrive in every frame': (display, from) => timed({display, ms: () => 10, seconds: 5, from, arrived: true})
  };
  for (const [name, then] of Object.entries(between)) {
    const {display} = resolution({tier: 'balanced'});
    const now = then(display, dense(display, 0));
    assert.equal(display.profile.msaa, 2, name);
    if (!name.includes('arrive')) dense(display, now);
    else timed({display, ms: () => 10, seconds: 4, from: now, frame: 1000 / 30});
    assert.equal(display.profile.msaa, 2, `${name}: the time before it is not counted either`);
  }
  // Nor do pictures from before a long turn, whose own were smaller.
  const {display} = resolution({tier: 'balanced'});
  let now = dense(display, 0); display.applyMotion(.7);
  now = timed({display, ms: () => 12, seconds: 5, from: now, frame: 1000 / 30, moving: true}); display.applyMotion(1);
  timed({display, ms: () => 25, seconds: 5, from: now}); assert.equal(display.profile.msaa, 2);
});

test('a card is behind by the pace of its own display, and by frames that are late only now and then', () => {
  const samples = (options, seconds = 6) => {const {display} = resolution({tier: 'balanced'}); timed({display, ms: () => 36, seconds, ...options}); return display.profile.msaa;};
  assert.equal(samples({frame: 40}), 1); assert.equal(samples({frame: 40, paceMs: 40}), 2, '75 Hz shows a frame every 40 ms');
  // 33 and 50 ms by turns: the smoothed interval swings about the line.
  const {display} = resolution({tier: 'balanced'}); let now = 0;
  for (let k = 0; k < 14; k++) {
    now = timed({display, ms: () => 36, seconds: .2, from: now, frame: 1000 / 30, recentMs: 34});
    now = timed({display, ms: () => 36, seconds: .1, from: now, frame: 50, recentMs: 38});
  }
  assert.equal(display.profile.msaa, 1);
  assert.equal(samples({frame: 1000 / 30}), 2, 'and never late is not behind');
});

test('where the main thread is what is late the layers draw less for it, and the picture keeps its pixels and samples', () => {
  const late = {p50Ms: 45, p75Ms: 50, frame: 45};
  const {display} = resolution(), {renderWidth} = display.profile;
  let now = timed({display, ms: () => 6, seconds: 5, ...late}); assert.equal(display.lean, false);
  now = timed({display, ms: () => 6, seconds: 60, from: now, ...late});
  assert.equal(display.lean, true); assert.equal(display.tier, 'fast'); assert.equal(display.profile.msaa, 4); assert.equal(display.profile.renderWidth, renderWidth);
  display.setMode('auto'); assert.equal(display.lean, false, 'asked for again, it is graded afresh');
  // Three frames of four in time are no reason for less where the card has time left; without its clock they are.
  const uneven = {p50Ms: 33, p75Ms: 48, frame: 40, seconds: 8};
  for (const [ms, tier] of [[6, 'fast'], [20, 'fast'], [27, 'balanced']]) {
    const other = resolution().display; timed({display: other, ms: () => ms, ...uneven});
    assert.equal(other.tier, tier); assert.equal(other.lean, false);
  }
  // A card that is in time but not by much gives up one thing after another, the decoration first.
  const near = resolution({tier: 'balanced'}).display, seen = [];
  for (now = 0; now < 30000;) {
    now = timed({display: near, ms: () => 28, seconds: .5, from: now, ...late});
    const state = `${near.lean ? 'lean' : 'full'} ${near.profile.msaa} ${near.tier}`; if (seen.at(-1) !== state) seen.push(state);
  }
  assert.deepEqual(seen, ['full 2 balanced', 'lean 2 balanced', 'lean 1 balanced', 'lean 1 constrained']);
});

test('a moving view under twenty frames a second is not kept waiting for less to draw, one above it is', () => {
  const after = (seconds, frame, rest = {}, ms = 6) => {
    const {display} = resolution({tier: 'balanced'});
    timed({display, ms: () => ms, seconds, p50Ms: frame, p75Ms: frame + 6, frame, moving: true, ...rest}); return display;
  };
  assert.equal(after(5, 60).lean, false, 'a hitch is no grade there either');
  const under = after(8, 60);
  assert.equal(under.lean, true); assert.equal(under.tier, 'balanced'); assert.equal(under.profile.msaa, 2);
  assert.equal(after(12, 45).lean, false, 'not under the hand'); assert.equal(after(16, 45).lean, true);
  assert.equal(after(12, 60, {scripted: true}).lean, false, 'a flight of the camera is no picture to be graded by');
  // What rebuilds the framebuffers still waits for the hand to rest.
  assert.equal(after(18, 60, {}, 28).profile.msaa, 2); assert.equal(after(24, 60, {}, 28).profile.msaa, 1);
});

test('what the display can still give before pixels is said to the budget of the moving view', () => {
  for (const [tier, mode, spare] of [['fast', 'auto', true], ['balanced', 'auto', true], ['constrained', 'auto', false], ['balanced', 'sharp', false]])
    assert.equal(resolution({tier, mode}).display.spare, spare, `${tier} ${mode}`);
  const {display} = resolution({tier: 'balanced'}); display.lowerTo('constrained', 0); assert.equal(display.spare, true, 'the decoration is still to come');
  display.pointer = {matches: true}; display.refresh({notify: false}); assert.equal(display.spare, false);
});

test('a touch display, whose pixels are promised, is not graded by the clock of its card', () => {
  const {display} = resolution({tier: 'balanced'});
  display.pointer = {matches: true}; display.refresh({notify: false}); assert.equal(display.profile.touch, true);
  const {renderWidth} = display.profile;
  timed({display, ms: () => 60, seconds: 20, frame: 40});
  assert.equal(display.tier, 'balanced'); assert.equal(display.profile.renderWidth, renderWidth);
});

test('the floor goes by the card where it tells its time: no step for a view that is slow without it, one where it helps', () => {
  const slowMain = resolution({tier: 'constrained'}).display;
  const sizes = new Set();
  timed({display: slowMain, ms: d => {sizes.add(d.floor.scale); return 12;}, seconds: 30, frame: 125});
  assert.deepEqual([...sizes], [1], 'eight frames a second, none of it for pixels');
  // 60 ms at the full size, less with fewer pixels; the frames are two refreshes of 31 ms before and after.
  const weighed = (options, seconds = 16) => {
    const {display} = resolution({tier: 'constrained'}), seen = [];
    timed({display, ms: d => {if (seen.at(-1) !== d.floor.scale) seen.push(d.floor.scale); return 20 + 40 * d.floor.scale ** 2;}, seconds, ...options});
    return [display, seen.map(scale => +scale.toFixed(2))];
  };
  const [display, steps] = weighed();
  assert.deepEqual(steps, [1, .8, 1, .8, .64, .51], 'taken back once to be sure, and on until it is in time');
  assert.equal(display.floor.stuck, false, 'whole refreshes would have hidden it');
  // The main thread takes longer still: the card is quicker for fewer pixels and no frame is shorter.
  const [busy, tried] = weighed({cpuMs: 62});
  assert.equal(busy.floor.scale, 1); assert.equal(busy.floor.stuck, true); assert.ok(tried.length > 1);
  // A view that got lighter by itself just after the step is no proof of it.
  const lighter = resolution({tier: 'constrained'}).display; let since = 0;
  timed({display: lighter, ms: d => {if (d.floor.scale < 1) since++; return since > 2 ? 48 : 60;}, seconds: 16});
  assert.equal(lighter.floor.scale, 1);
  const stubborn = resolution({tier: 'constrained'}).display;
  timed({display: stubborn, ms: () => 60, seconds: 12});
  assert.equal(stubborn.floor.scale, 1);assert.equal(stubborn.floor.stuck, true);
});

test('a change the person makes, or a new window size, settles at once whatever was still to come', () => {
  const d = drawn({tier: 'fast', cost: () => 60, width: 3440, height: 1440});
  while (d.display.tier === 'fast') d.run(.05);
  assert.equal(d.display.lean, false); assert.equal(d.viewer.scene.msaaSamples, 4, 'its samples come with the next frame');
  d.display.refresh();
  assert.equal(d.display.lean, true); assert.equal(d.viewer.scene.msaaSamples, 1); assert.equal(d.log.at(-1)[1], 'look');
  const count = d.log.length; d.run(3); assert.deepEqual(d.log.slice(count).filter(([, kind]) => kind === 'samples' || kind === 'look'), [], 'nothing comes twice');
  d.display.setMode('sharp'); assert.equal(d.display.lean, false); assert.equal(d.viewer.scene.msaaSamples, 4);
});

// Frames at the pace of the display, as a person sees them: thirty a second.
const PACED = {samples: 40, p50Ms: 33, p75Ms: 34, frame: 1000 / 30, cpuMs: 12};

test('what was given up comes back one thing after another once the card has shown room for it, and then the finest grade', () => {
  const {display} = resolution({tier: 'constrained'});
  assert.equal(display.lean, true); const small = display.profile.renderWidth;
  // Six milliseconds for a quarter of the pixels with one sample.
  let now = timed({display, ms: () => 3, seconds: RISE_AFTER_MS / 1000 - 1, ...PACED});
  assert.equal(display.tier, 'constrained', 'a moment is not room');
  now = timed({display, ms: () => 3, seconds: 3, from: now, ...PACED});
  assert.equal(display.tier, 'balanced'); assert.equal(display.profile.msaa, 1); assert.ok(display.profile.renderWidth > small * 1.3);
  now = timed({display, ms: () => 5, seconds: 8, from: now, ...PACED});
  assert.equal(display.tier, 'balanced'); assert.equal(display.profile.msaa, 2); assert.equal(display.lean, false);
  now = timed({display, ms: () => 8, seconds: 8, from: now, ...PACED});
  assert.equal(display.tier, 'fast', 'a start sample cannot tell a display that shows thirty a second how quick it is');
  timed({display, ms: () => 12, seconds: 40, from: now, ...PACED}); assert.equal(display.tier, 'fast');
  // The second sample alone as well.
  const one = resolution({tier: 'balanced'}).display; one.oneSample = true; one.refresh({notify: false}); assert.equal(one.profile.msaa, 1);
  timed({display: one, ms: () => 6, seconds: 7, ...PACED}); assert.equal(one.profile.msaa, 2);
});

test('the pixels and the samples are the card\'s alone: they come back while the main thread is late, the layers do not', () => {
  for (const rest of [{cpuMs: 29}, {p75Ms: 48}, {p50Ms: 45, p75Ms: 52, frame: 45, cpuMs: 40}]) {
    const {display} = resolution({tier: 'constrained'}); timed({display, ms: () => 8, seconds: 30, ...PACED, ...rest});
    assert.equal(display.tier, 'balanced'); assert.equal(display.profile.msaa, 2); assert.equal(display.lean, true, JSON.stringify(rest));
  }
  // The steps of the floor come back first, one judgement for all of them.
  const {display} = resolution({tier: 'constrained'}); display.floor.scale = .64; display.refresh({notify: false});
  const small = display.profile.renderWidth, now = timed({display, ms: () => 5, seconds: 7, ...PACED});
  assert.equal(display.floor.scale, 1); assert.equal(display.tier, 'constrained'); assert.ok(display.profile.renderWidth > small * 1.4);
  timed({display, ms: () => 8, seconds: 14, from: now, ...PACED}); assert.equal(display.profile.msaa, 2);
});

test('nothing comes back without room, without a clock, on a phone, or against the word of the operator', () => {
  const kept = (what, display) => assert.deepEqual([display.tier, display.lean], ['constrained', true], what);
  const after = (rest, {ms = 3, touch = false, mode} = {}) => {
    const {display} = resolution({tier: 'constrained', ...mode && {mode}});
    if (touch) display.profile = {...display.profile, touch: true};
    timed({display, ms: () => ms, seconds: 30, ...PACED, ...rest}); return display;
  };
  kept('a card that needs half of a frame for a quarter of the pixels', after({}, {ms: 16}));
  kept('no clock', after({timed: false}));
  kept('a phone', after({}, {touch: true}));
  kept('a camera that flies on its own', after({scripted: true}));
  assert.equal(after({}, {mode: 'efficient'}).mode, 'efficient');
  // A second without room does not start the count again, three out of every six do.
  const busy = resolution({tier: 'constrained'}).display;
  let now = 0;
  for (let k = 0; k < 4; k++) {now = timed({display: busy, ms: () => 3, seconds: 3, from: now, ...PACED}); now = timed({display: busy, ms: () => 30, seconds: .5, from: now, ...PACED});}
  assert.equal(busy.tier, 'balanced');
  const late = resolution({tier: 'constrained'}).display; now = 0;
  for (let k = 0; k < 6; k++) {now = timed({display: late, ms: () => 3, seconds: 3, from: now, ...PACED}); now = timed({display: late, ms: () => 25, seconds: 3, from: now, ...PACED});}
  kept('without room half of the time', late);
});

test('a display that loses it again soon after does not swing for the rest of the session', () => {
  const {display} = resolution({tier: 'constrained'});
  let now = 0, rose = 0;
  // The layers that come back cost its main thread more than it has, whatever the card says.
  for (let k = 0; k < 12; k++) {
    now = timed({display, ms: () => 3, seconds: 8, from: now, ...PACED});
    if (!display.lean) {rose++; now = timed({display, ms: () => 3, seconds: 25, from: now, samples: 40, p50Ms: 70, p75Ms: 90, frame: 70, cpuMs: 65});}
    assert.equal(display.lean, true);
  }
  assert.ok(rose >= 1 && rose <= RISES, `${rose} times`);
  // One that held it for a minute and then loses it, to a denser view, may have it back as often as before.
  const steady = resolution({tier: 'constrained'}).display;
  now = timed({display: steady, ms: () => 3, seconds: 8, ...PACED}); steady.rises = 1;
  now = timed({display: steady, ms: () => 8, seconds: RISE_HELD_MS / 1000 + 10, from: now, ...PACED});
  timed({display: steady, ms: () => 60, seconds: 12, from: now}); assert.notEqual(steady.tier, 'fast'); assert.equal(steady.rises, RISES);
});

test('the frames of a quarter of a minute in which the city arrives do not grade the display', () => {
  const late = {samples: 40, p50Ms: 95, p75Ms: 160, frame: 95, cpuMs: 90}, grade = (loading, seconds) => {
    const {display} = resolution({tier: 'balanced'});
    timed({display, ms: () => 6, seconds, ...late, loading}); return [display.tier, display.profile.msaa, display.lean];
  };
  assert.deepEqual(grade(LOADING_TILES + 40, LOADING_MS / 1000 - 1), ['balanced', 2, false]);
  assert.notDeepEqual(grade(LOADING_TILES - 1, LOADING_MS / 1000 - 1), ['balanced', 2, false], 'the last few of a view that is there');
  assert.notDeepEqual(grade(LOADING_TILES + 40, LOADING_MS / 1000 + 20), ['balanced', 2, false], 'and not for ever');
  // Without a clock too, the older rule with the six seconds after it.
  const {display} = resolution();
  for (let now = 0; now < LOADING_MS; now += 1000) display.observe({...SLOW, now, loading: 90});
  assert.equal(display.tier, 'fast');
  for (let now = LOADING_MS; now < LOADING_MS + 8000; now += 1000) display.observe({...SLOW, now, loading: 0});
  assert.equal(display.tier, 'constrained');
});

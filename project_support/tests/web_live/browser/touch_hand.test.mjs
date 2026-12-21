// The fingers on a map (touch_hand.js): two of them zoom, on every map, cushioned and no faster than the map can load.
// 2026-12-17, the owner on a phone: "화면 조작(확대, 축소, 이동 등) 그거 때문에 화면이 너무 끊겨보여", and of a first
// version that kept the picture with the fingers: "마우스 처럼 좀 완충 되어 따라오게 해달래도?? 너무 빠르면 오히려
// 로딩하느라 버벅인다고 ... 확대 축소도 마찬가지야".
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TouchHand, TOUCH_HAND, TOUCH_FLICK_INERTIA} from '../../../../digital_twin/visualization/web/touch_hand.js';

const FRAME = 1000 / 30;
// The factors of `count` frames from `from` on, and their product.
function play(hand, count, from = 0, frame = FRAME) {
  const factors = [];
  for (let k = 0; k < count; k += 1) factors.push(hand.take(from + (k + 1) * frame));
  return {factors, product: factors.reduce((a, b) => a * b, 1)};
}
// The fastest the picture may zoom in one 30th of a second: the rate, with all of the bound still owed.
const FASTEST = (TOUCH_HAND.rate + TOUCH_HAND.rate_gain * TOUCH_HAND.most_owed) / 30;

test('one finger owes no zoom, and two that have not moved owe none', () => {
  const hand = new TouchHand();
  hand.down(1, 100, 100);
  assert.equal(hand.move(1, 300, 100), true);
  assert.equal(hand.pinching, false); assert.equal(hand.zooming, false); assert.equal(hand.take(0), 1);
  hand.down(2, 400, 100);
  assert.equal(hand.pinching, true); assert.equal(hand.zooming, false); assert.equal(hand.take(33), 1);
  assert.equal(hand.move(9, 0, 0), false, 'a pointer that is not one of the fingers (a mouse) is not followed');
  assert.deepEqual(hand.mid, {x: 350, y: 100});
});

test('the fingers\' span is the scale of the map: twice the span is half the distance, however the moves arrive', () => {
  const steady = new TouchHand(), bunched = new TouchHand();
  for (const hand of [steady, bunched]) {hand.down(1, 100, 0); hand.down(2, 200, 0);}
  // A steady hand: a little further apart before every frame, for a second.
  let product = 1; const shares = [];
  for (let k = 1; k <= 30; k += 1) {
    steady.move(1, 100 - k * 50 / 30, 0); steady.move(2, 200 + k * 50 / 30, 0);
    const factor = steady.take(k * FRAME); product *= factor; shares.push(factor);
  }
  steady.up(1); steady.up(2);                    // the last of it is given whole once the fingers have lifted
  product *= play(steady, 90, 30 * FRAME).product;
  assert.ok(Math.abs(product - .5) < 1e-9, `closer by ${product}`);
  assert.ok(shares.every(factor => factor <= 1), 'never away while the fingers spread');
  // The same spread arriving in one bunch (a frame that took long) comes out over the frames after it.
  bunched.move(1, 50, 0); bunched.move(2, 250, 0); bunched.up(1); bunched.up(2);
  const {factors, product: all} = play(bunched, 120);
  assert.ok(Math.abs(all - .5) < 1e-9);
  assert.equal(bunched.zooming, false, 'what is owed is given whole at the end');
});

test('the zoom is cushioned: it starts after the fingers, is held to a rate the map can load at, and slows to a stop', () => {
  // A quick pinch: twice the span in a tenth of a second, then the fingers lift.
  const hand = new TouchHand();
  hand.down(1, 100, 0); hand.down(2, 200, 0);
  const steps = [];
  for (let k = 1; k <= 3; k += 1) {
    hand.move(1, 100 - k * 50 / 3, 0); hand.move(2, 200 + k * 50 / 3, 0);
    steps.push(-Math.log(hand.take(k * FRAME)));
  }
  hand.up(1); hand.up(2);
  for (const factor of play(hand, 120, 3 * FRAME).factors) steps.push(-Math.log(factor));
  const total = steps.reduce((a, b) => a + b, 0), whole = Math.log(2);
  assert.ok(Math.abs(total - whole) < 1e-9, 'all of it is shown in the end');
  assert.ok(steps[0] < whole * .04 && steps[0] < steps[1], `the first frame shows little, and less than the second (${steps[0]})`);
  assert.ok(steps.every(step => step >= 0 && step <= FASTEST + 1e-12), `no frame is faster than the rate (${Math.max(...steps)} of ${FASTEST})`);
  // A tenth of a second of fingers is most of a second of zoom.
  let shown = 0; const frames = steps.findIndex(step => (shown += step) >= whole * .9) + 1;
  assert.ok(frames >= 18 && frames <= 40, `nine tenths of it took ${frames} frames`);
  assert.ok(steps.slice(3, frames).every(step => step > whole * .008), 'it keeps a steady pace on the way');
  const tail = steps.slice(frames);
  assert.ok(tail.every((step, i) => i === 0 || step <= tail[i - 1] + 2 * TOUCH_HAND.done), 'and slows to a stop rather than stopping dead');
  assert.deepEqual([TOUCH_HAND.first_s, TOUCH_HAND.second_s, TOUCH_HAND.rate, TOUCH_HAND.rate_gain, TOUCH_HAND.most_owed], [.08, .12, .7, .4, 1.4]);
  // About the wheel's own most: one notch a frame is 3.4 percent, 2.7 times nearer in a second.
  assert.ok(Math.exp(FASTEST * 30) < 4 && Math.exp(TOUCH_HAND.rate) > 1.9);
});

test('pinch after pinch in a hurry leaves only so much still to show', () => {
  const hand = new TouchHand();
  for (let pinch = 0; pinch < 6; pinch += 1) {
    hand.down(1, 100, 0); hand.down(2, 150, 0);
    hand.move(2, 500, 0);                         // eight times the span, at once
    hand.up(1); hand.up(2);
    assert.ok(Math.abs(hand.owed + hand.held) <= TOUCH_HAND.most_owed + 1e-12, `after pinch ${pinch + 1}: ${hand.owed + hand.held}`);
    hand.take(pinch * FRAME);
  }
  const {factors} = play(hand, 200, 6 * FRAME);
  assert.ok(factors.filter(factor => factor !== 1).length < 75, 'the picture is at rest within two and a half seconds');
  // And the other way undoes it at once: what is owed is the sum.
  const back = new TouchHand();
  back.down(1, 100, 0); back.down(2, 200, 0);
  back.move(2, 300, 0); back.move(2, 200, 0);
  assert.ok(Math.abs(back.owed) < 1e-12);
});

test('a slow display is given its frames\' own length, and a stall plays out over the frames after it', () => {
  const hand = new TouchHand();
  hand.down(1, 100, 0); hand.down(2, 200, 0);
  hand.move(2, 300, 0);
  const slow = hand.take(0), next = hand.take(90), stalled = hand.take(90 + 800);
  const share = factor => Math.log(factor) / Math.log(.5);
  assert.ok(share(next) > share(slow) * 2, 'a 90 ms frame shows more of what is left than a 33 ms one');
  const left = 1 - share(slow) - share(next);
  assert.ok(share(stalled) < left * .5, 'a frame after a stall is one long frame\'s worth, not the stall\'s');
});

test('a finger that comes or goes starts the span again: nothing jumps', () => {
  const hand = new TouchHand();
  hand.down(1, 100, 0); hand.down(2, 200, 0);
  hand.move(2, 220, 0);
  const owed = hand.owed;
  hand.down(3, 600, 0);                          // a third finger: the first two still measure the span
  assert.equal(hand.owed, owed);
  hand.up(1);                                    // the span is now between the two that are left
  assert.equal(hand.owed, owed, 'lifting a finger is not a pinch');
  hand.move(3, 610, 0);
  assert.ok(Math.abs(hand.owed - owed - Math.log(380 / 390)) < 1e-12);
  hand.up(2); hand.up(3);
  assert.equal(hand.count, 0); assert.equal(hand.zooming, true, 'what is owed plays out after the fingers lift');
  assert.ok(Math.abs(play(hand, 90).product - Math.exp(owed + Math.log(380 / 390))) < 1e-9);
});

test('fingers pressed together do not divide by nothing, a lost window lifts them all, and a camera somebody else has is owed nothing', () => {
  const hand = new TouchHand();
  hand.down(1, 100, 100); hand.down(2, 101, 100);
  hand.move(2, 100, 100);
  assert.equal(hand.owed, 0, 'inside the least span there is no scale to read');
  hand.move(2, 100 + TOUCH_HAND.least_span * 2, 100);
  assert.ok(Math.abs(hand.owed - Math.log(.5)) < 1e-12);
  hand.clear();
  assert.equal(hand.count, 0); assert.equal(hand.zooming, true);
  hand.forget();
  assert.equal(hand.zooming, false); assert.equal(hand.take(0), 1);
  assert.ok(TOUCH_FLICK_INERTIA > .7 && TOUCH_FLICK_INERTIA < .9, 'a flick coasts for less than the engine\'s own second');
});

test('the map follows the fingers itself: on press, on move and on lift, with the pinch drawn where the wheel is', () => {
  const source = readFileSync(new URL('../../../../digital_twin/visualization/web/globe.js', import.meta.url), 'utf8');
  assert.match(source, /import \{TouchHand,TOUCH_FLICK_INERTIA\} from '\.\/touch_hand\.js';/);
  assert.match(source, /this\.onPointerDown=event=>\{\s+this\.takeTouch\(event\);/, 'before anything decides whether the press may steer');
  assert.match(source, /this\.onCameraDragEnd=event=>\{this\.liftTouch\(event\);this\.endCameraDrag\(event\.pointerId\);\};/);
  assert.match(source, /if\(this\.pendingWheelPixels\)this\.applyWheelZoom\(\);\s+this\.applyTouchZoom\(now\);/);
  assert.match(source, /if\(this\.transitioning\)\{this\.pendingWheelPixels=0;this\.touchHand\?\.forget\(\);/);
  // The engine's own zoom stays off on every map (the monitoring map let its pinch through, in uneven steps).
  assert.ok(!/zoomEventTypes:\[this\.C\.CameraEventType\.PINCH\]/.test(source));
  assert.match(source, /v\.scene\.screenSpaceCameraController\.enableZoom = false;/);
  // A finger on a phone's map holds the ground's refinement until it lifts.
  assert.match(source, /const handFloor=this\.handheld&&\(this\.touchHand\?\.count>0\|\|moving&&this\.fingers\)\?HANDHELD_FRAME\.handError:0;/);
  // And the view under a finger glides, the free monitoring map included.
  assert.match(source, /const enabled=\(!this\.freeWatchMap\(\)\|\|fingers\)&&!this\.cockpit\?\.active&&/);
  assert.match(source, /glide\.apply\(camera,\{anchored,size,steering,rangeMotion,handOrbit,touch:fingers,pixelsPerRadian,now\}\);/);
  // A finger's turn of a followed aircraft is let down gently when it lifts; a mouse's stays where it was drawn.
  assert.match(source, /if\(drag\.touch\)this\.orbitEasing=true;else this\.cameraGlide\.stopAtShown\(\);/);
  assert.match(source, /if\(this\.orbitEasing\)\{this\.orbitEasing=false;this\.cameraGlide\?\.stopAtShown\(\);\}/, 'and a new press takes it where it is');
  assert.match(source, /const handOrbit=anchored && \(this\.cameraDrag\?\.moved===true\|\|this\.orbitEasing===true\) && Boolean\(this\.tracking\|\|this\.flightAnchor\);/);
});

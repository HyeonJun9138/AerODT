// What is drawn glides to where the input has put the camera (camera_glide.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {CameraGlide, GLIDE, TOUCH_ORBIT} from '../../../visualization/web/camera_glide.js';

const FRAME = 1000 / 32;                                       // the display this was made for shows about 32 frames a second
const radians = degrees => degrees * Math.PI / 180;
function freeCamera() {
  return {position: {x: 0, y: 0, z: 1000}, direction: {x: 0, y: 1, z: 0}, up: {x: 0, y: 0, z: 1}, right: {x: 1, y: 0, z: 0}, transform: 'identity'};
}
function face(camera, heading) {                                // level, turned `heading` degrees from +Y toward +X
  const r = radians(heading);
  Object.assign(camera.direction, {x: Math.sin(r), y: Math.cos(r), z: 0});
  Object.assign(camera.up, {x: 0, y: 0, z: 1});
  Object.assign(camera.right, {x: Math.cos(r), y: -Math.sin(r), z: 0});
}
const headingOf = camera => Math.atan2(camera.direction.x, camera.direction.y) * 180 / Math.PI;
// One frame as the map runs it: the camera goes back to the goal, input moves it, and what is drawn is decided.
function frames(glide, camera, count, steer, options = {}) {
  const shown = [];
  for (let k = 0; k < count; k += 1) {
    glide.restore(camera);
    steer(k);
    glide.clock += FRAME;
    glide.apply(camera, {size: 1000, ...options});
    shown.push({heading: headingOf(camera), x: camera.position.x, y: camera.position.y, z: camera.position.z});
  }
  return shown;
}
function make() {
  const glide = new CameraGlide({now: () => glide.clock});
  glide.clock = 0;
  return glide;
}

test('a camera nobody is moving is drawn where it is', () => {
  const glide = make(), camera = freeCamera();
  face(camera, 20);
  for (const state of frames(glide, camera, 5, () => {})) assert.ok(Math.abs(state.heading - 20) < 1e-9);
  assert.equal(glide.gliding, false);
  assert.equal(glide.restore(camera), false, 'and there is nothing to put back');
});

test('a steady turn is followed a little behind and arrived at exactly', () => {
  const glide = make(), camera = freeCamera();
  let goal = 0;
  frames(glide, camera, 2, () => {});
  const turning = frames(glide, camera, 40, () => {goal += .75; face(camera, goal);});    // deliberate turn at 24 degrees a second
  const behind = 30 - turning.at(-1).heading, lag = (GLIDE.first_s + GLIDE.second_s) * 24;
  assert.ok(behind > lag * 0.6 && behind < lag * 1.25, `the two lags behind a steady hand (${lag.toFixed(1)} degrees), was ${behind.toFixed(2)}`);
  const steps = turning.slice(1).map((state, i) => state.heading - turning[i].heading);
  assert.ok(steps[0] < 0.5 && steps[1] < 0.8, 'it starts gradually');
  assert.ok(steps.every(step => step >= -1e-9 && step < 1.3), 'and never turns back or runs ahead');
  assert.ok(steps.slice(30).every(step => Math.abs(step - .75) < 0.06), 'then keeps the hand\'s own pace');
  const after = frames(glide, camera, 120, () => {});
  const settling = after.slice(1).map((state, i) => state.heading - after[i].heading);
  assert.ok(settling.slice(0, 12).every((step, i) => i === 0 || step < settling[i - 1]) && settling[0] > 0.5 && settling[24] < 0.1,
    'it slows to a stop rather than stopping dead');
  assert.ok(Math.abs(after.at(-1).heading - 30) < 1e-9, 'exactly where the hand left it');
  assert.equal(glide.gliding, false);
});

test('a quick flick is spread over the frames, no faster than the rate allows', () => {
  const glide = make(), camera = freeCamera();
  let goal = 0;
  frames(glide, camera, 2, () => {});
  const flick = frames(glide, camera, 3, () => {goal += 12; face(camera, goal);});         // what a fast hand measured: 12 degrees in a frame
  const after = frames(glide, camera, 140, () => {});
  const all = [{heading: 0}, ...flick, ...after];
  const steps = all.slice(1).map((state, i) => state.heading - all[i].heading);
  const fastest = (GLIDE.turn_dps + GLIDE.turn_gain * 36) * FRAME / 1000;
  assert.ok(Math.max(...steps) <= fastest + 1e-6, `no frame turns more than ${fastest.toFixed(2)} degrees, was ${Math.max(...steps).toFixed(2)}`);
  assert.ok(Math.max(...steps) < 12 / 3, 'a third of what the hand did in one');
  assert.ok(steps[0] < 2, 'the first frame is the gentlest of the fast ones');
  const arrived = all.findIndex(state => Math.abs(state.heading - 36) < 0.05);
  assert.ok(arrived > 8 && arrived * FRAME < 2200, `it arrives within a couple of seconds (frame ${arrived})`);
  assert.ok(Math.abs(after.at(-1).heading - 36) < 1e-9);
});

test('stopping a drag keeps both the displayed angle and position from its last frame', () => {
  const glide = make(), camera = freeCamera();
  frames(glide, camera, 3, () => {});
  const turning = frames(glide, camera, 6, () => {
    face(camera, headingOf(camera) + 8);
    camera.position.x += 40;
  }, {steering: true});
  const released = turning.at(-1);
  assert.ok(glide.gliding && released.heading > 0 && released.x > 0);
  glide.stopAtShown();
  assert.equal(glide.gliding, false);
  assert.equal(glide.restore(camera), false);
  for (const state of frames(glide, camera, 60, () => {})) {
    assert.ok(Math.abs(state.heading - released.heading) < 1e-9);
    assert.equal(state.x, released.x);
  }
});

test('a reverse drag before the next frame starts smoothly from the release angle', () => {
  const glide = make(), camera = freeCamera();
  frames(glide, camera, 3, () => {});
  const released = frames(glide, camera, 6, () => face(camera, headingOf(camera) + 8), {steering: true}).at(-1).heading;
  glide.stopAtShown();
  const [next] = frames(glide, camera, 1, () => face(camera, headingOf(camera) - 6), {steering: true});
  assert.ok(next.heading < released && next.heading > released - 1);
});

test('direct zoom finishes in one frame without cutting off a simultaneous smoothed turn', () => {
  const glide = make(), camera = freeCamera();
  camera.moveForward = distance => {camera.position.z -= distance;};
  frames(glide, camera, 3, () => {});
  const turning = frames(glide, camera, 6, () => face(camera, headingOf(camera) + 8), {steering: true});
  const before = turning.at(-1);
  glide.moveRange(camera, 1000, 970);
  assert.equal(camera.position.z, 970);
  assert.equal(headingOf(camera), before.heading);
  assert.ok(glide.gliding);
  assert.equal(glide.restore(camera), true);
  assert.equal(camera.position.z, 970);
  assert.ok(headingOf(camera) > before.heading + 1, 'the raw drag goal survived');
  glide.clock += FRAME;glide.apply(camera, {size: 970});
  assert.ok(headingOf(camera) > before.heading && headingOf(camera) < before.heading + 2);
  glide.stopAtShown();
  for (const state of frames(glide, camera, 30, () => {})) assert.equal(state.z, 970);
});

test('zooming during an aircraft orbit updates the entire arm on the same frame', () => {
  const glide = make();
  const camera = {
    position: {x: 0, y: -300, z: 0},
    lookAtTransform(_, offset) {Object.assign(this.position, offset);},
    moveForward(distance) {
      const range = Math.hypot(this.position.x, this.position.y, this.position.z);
      for (const axis of ['x', 'y', 'z']) this.position[axis] *= (range - distance) / range;
    },
  };
  const advance = () => {glide.clock += FRAME; glide.apply(camera, {anchored: true, steering: true});};
  const range = () => Math.hypot(camera.position.x, camera.position.y, camera.position.z);
  const bearing = () => Math.atan2(camera.position.x, -camera.position.y);
  advance();
  for (let k = 1; k <= 6; k += 1) {
    glide.restore(camera);
    camera.lookAtTransform(null, {x: 300 * Math.sin(k * .1), y: -300 * Math.cos(k * .1), z: 0});
    advance();
  }
  const displayed = bearing();
  glide.restore(camera);
  glide.moveRange(camera, range(), 270);
  advance();
  assert.ok(bearing() > displayed && bearing() < displayed + radians(2));
  assert.ok(Math.abs(range() - 270) < 1e-8);
  glide.stopAtShown();
  const stopped = bearing();
  for (let k = 0; k < 50; k += 1) {
    glide.restore(camera); advance();
    assert.ok(Math.abs(bearing() - stopped) < 1e-9);
    assert.ok(Math.abs(range() - 270) < 1e-8);
  }
});

test('a sustained fast drag keeps turning with the hand even across several revolutions', () => {
  const glide = make(), camera = freeCamera();
  frames(glide, camera, 12, () => {});
  // The controller moves the restored camera by the latest pointer delta.
  const drag = frames(glide, camera, 120, () => face(camera, headingOf(camera) + 12));
  const released = frames(glide, camera, 140, () => {});
  const shown = [{heading: 0}, ...drag, ...released];
  const steps = shown.slice(1).map((pose, i) => (pose.heading - shown[i].heading + 540) % 360 - 180);
  assert.ok(steps.every(step => step >= -1e-6 && step < 1.2),
    `the visible turn keeps its direction and pace at 32 Hz (range ${Math.min(...steps)} … ${Math.max(...steps)})`);
  assert.ok(steps.slice(15, drag.length).every(step => step > .5), 'turning continues while the drag is held');
  assert.ok(steps.slice(drag.length).reduce((sum, step) => sum + step, 0) <= 50, 'release leaves a bounded turn to finish');
  assert.equal(glide.gliding, false);
});

test('the display\'s own pace sets the step, not the moment each frame happened to be timed', () => {
  // Measured on the map: under a display showing a frame every 31 ms the frames were timed 27 and 36 ms apart,
  // turn about. A steady hand must come out as steady as it went in.
  const glide = make(), camera = freeCamera();
  let goal = 0;
  const uneven = (count, steer) => {
    const out = [];
    for (let k = 0; k < count; k += 1) {
      glide.restore(camera); steer();
      glide.clock += k % 2 ? 36 : 27;
      glide.apply(camera, {size: 1000});
      out.push(headingOf(camera));
    }
    return out;
  };
  uneven(30, () => {});
  const shown = uneven(110, () => {goal += .75; face(camera, goal);});
  const steps = shown.slice(71).map((heading, i) => heading - shown[70 + i]);
  assert.ok(Math.max(...steps) - Math.min(...steps) < 0.02, `steps of ${Math.min(...steps).toFixed(3)} to ${Math.max(...steps).toFixed(3)} degrees`);
  assert.ok(Math.abs(steps[0] - .75) < 0.03, `a step of ${steps[0]}`);
  assert.ok(Math.abs(glide.frameMs - 31.5) < 1, `the display's pace read as ${glide.frameMs} ms`);
  // A tile upload may drop a frame. The next image should still take one smooth step.
  glide.restore(camera); goal += 1.5; face(camera, goal); glide.clock += 63; glide.apply(camera, {size: 1000});
  const across = headingOf(camera) - shown.at(-1);
  assert.ok(across > .7 && across < .9, `after a missed frame it turned ${across}: about one visible frame's worth`);
});

test('a display that is steadily slow is followed at its own pace', () => {
  // A phone drawing a heavy view turns out a picture every 90 ms. Stepping a 24th of a second a picture there showed
  // under half of each second's motion: the view fell behind the hand and was still turning long after it stopped
  // (measured 2026-12-17 following an aircraft on a phone-sized page).
  const glide = make(), camera = freeCamera();
  let goal = 0;
  const slow = (count, steer) => {
    const out = [];
    for (let k = 0; k < count; k += 1) {
      glide.restore(camera); steer();
      glide.clock += 90;
      glide.apply(camera, {size: 1000});
      out.push(headingOf(camera));
    }
    return out;
  };
  slow(20, () => {});
  assert.ok(Math.abs(glide.frameMs - 90) < 1, `the display's pace read as ${glide.frameMs} ms`);
  const shown = slow(60, () => {goal += 1.8; face(camera, goal);});       // 20 degrees a second: 1.8 a picture
  const steps = shown.slice(41).map((heading, i) => heading - shown[40 + i]);
  assert.ok(steps.every(step => Math.abs(step - 1.8) < 0.1), `it keeps the hand's pace (${Math.min(...steps)} to ${Math.max(...steps)} degrees a picture)`);
  const behind = goal - shown.at(-1), lag = (GLIDE.first_s + GLIDE.second_s) * 20;
  assert.ok(behind > 2 && behind < lag * 1.2, `and stays the two lags behind (${lag.toFixed(1)} degrees), was ${behind.toFixed(2)}`);
  // One frame that stalls is still one ordinary step.
  glide.restore(camera); glide.clock += 700; glide.apply(camera, {size: 1000});
  assert.ok(headingOf(camera) - shown.at(-1) < 2.2, 'a stall is not a pace');
});

// 2026-12-17, the owner on a phone, of a first version that kept the view close to the finger: "그 손가락으로 이제 비행체
// 고정해놓고 회전하는거, 마우스 처럼 좀 완충 되어 따라오게 해달래도?? 너무 빠르면 오히려 로딩하느라 버벅인다고".
function orbitCamera(range = 300, elevation = 20) {
  const camera = {position: {x: 0, y: 0, z: 0}, lookAtTransform(_, offset) {Object.assign(this.position, offset);}};
  camera.bearing = () => Math.atan2(camera.position.x, -camera.position.y) * 180 / Math.PI;
  camera.aim = bearing => {
    const horizontal = range * Math.cos(radians(elevation));
    Object.assign(camera.position, {x: horizontal * Math.sin(radians(bearing)), y: -horizontal * Math.cos(radians(bearing)),
      z: range * Math.sin(radians(elevation))});
  };
  camera.aim(0);
  return camera;
}
// A sweep round a followed aircraft, then a lift or an immediate stop.
function sweep(touch, {asked = 120, seconds = .4, after = 70, release = false} = {}) {
  const glide = make(), camera = orbitCamera(), shown = [];
  const frame = turn => {
    glide.restore(camera);
    if (turn) camera.aim(camera.bearing() + turn);         // the engine turns from where the glide accepted the goal
    glide.clock += FRAME;
    glide.apply(camera, {anchored: true, steering: Boolean(turn), handOrbit: true, touch});
    shown.push(camera.bearing());
  };
  for (let k = 0; k < 3; k += 1) frame(0);
  const count = Math.round(seconds * 1000 / FRAME);
  for (let k = 0; k < count; k += 1) frame(asked / count);
  const lifted = shown.length;
  if (touch || (release && glide.releaseTurn())) for (let k = 0; k < after; k += 1) frame(0);
  else glide.stopAtShown();
  const steps = shown.map((bearing, i) => i ? bearing - shown[i - 1] : bearing);
  return {shown, steps, lifted, during: steps.slice(3, lifted), tail: steps.slice(lifted), gliding: glide.gliding};
}

test('a finger turning a followed aircraft is cushioned: it starts behind, turns no faster than its rate, and slows to a stop after it lifts', () => {
  const finger = sweep(true), mouse = sweep(false);
  const most = (TOUCH_ORBIT.turn_dps + TOUCH_ORBIT.turn_gain * TOUCH_ORBIT.turn_behind_deg) * FRAME / 1000;
  assert.ok(most <= 2.0 + 1e-9, 'at most 64 degrees a second');
  assert.ok(finger.steps.every(step => step >= -1e-9 && step <= most + 1e-9), `no frame turns more than ${most.toFixed(2)} degrees (${Math.max(...finger.steps).toFixed(2)})`);
  assert.ok(finger.during[0] < most * .5 && finger.during[1] < most * .85, 'it starts gradually');
  // A mouse reaches a faster cruise after a short ramp, including on an aircraft anchor.
  const mousePeak = Math.max(...mouse.steps);
  assert.ok(mousePeak > most * 1.2 && mousePeak < most * 1.72, `mouse peak ${mousePeak}`);
  assert.ok(mouse.during[0] < mousePeak * .55 && mouse.during[1] < mousePeak, `mouse start ${mouse.during.slice(0,2)}`);
  const atLift = finger.shown[finger.lifted - 1];
  assert.ok(atLift < 27 && mouse.shown[mouse.lifted - 1] > atLift * 1.25, `at the lift a finger has shown ${atLift.toFixed(1)} degrees of the 120 asked`);
  // After the lift the view goes on to where the glide had accepted the finger's turn, a bounded way, and slows into it.
  const more = finger.shown.at(-1) - atLift;
  assert.ok(more > 12 && more <= TOUCH_ORBIT.turn_behind_deg + 1e-6, `it turns ${more.toFixed(1)} degrees more`);
  const peak = finger.tail.indexOf(Math.max(...finger.tail));
  assert.ok(finger.tail.slice(peak).every((step, i, all) => i === 0 || step <= all[i - 1] + 1e-3), 'slowing all the way');
  assert.ok(finger.tail.slice(0, 12).every(step => step > 0) && finger.tail.slice(32).every(step => step < .01) &&
    finger.tail.at(-1) === 0 && finger.gliding === false, 'to a stop, within a second');
  // A slow finger is simply followed, a little behind.
  const slow = sweep(true, {asked: 30, seconds: 1.5});
  const steady = slow.during.slice(-10);
  assert.ok(steady.every(step => Math.abs(step - 30 / 48) < .05), 'at the finger\'s own pace');
  const behind = 30 - slow.shown[slow.lifted - 1], lag = (TOUCH_ORBIT.first_s + TOUCH_ORBIT.second_s) * 20;
  assert.ok(behind > lag * .6 && behind < lag * 1.3, `the two lags behind (${lag.toFixed(1)} degrees), was ${behind.toFixed(2)}`);
  assert.ok(Math.abs(slow.shown.at(-1) - 30) < 1e-6, 'and all of its turn is shown');
});

test('a released mouse eases through at most four more degrees and comes to rest without recoil', () => {
  for (const asked of [-120, 120, 12]) {
    const {shown, lifted, tail, gliding} = sweep(false, {asked, release: true});
    const left = (shown.at(-1) - shown[lifted - 1]) * Math.sign(asked);
    assert.ok(left > 0 && left <= 4.0001, `coasted ${left} degrees`);
    assert.ok(tail.every(step => step * Math.sign(asked) >= -1e-8));
    assert.equal(gliding, false);
    assert.equal(tail.at(-1), 0);
  }
});

test('a finger on a map with nothing selected is drawn with the settings a mouse has there', () => {
  const run = touch => {
    const glide = make(), camera = freeCamera();
    let goal = 0;
    frames(glide, camera, 2, () => {}, {touch});
    return frames(glide, camera, 40, () => {goal += .75; face(camera, goal);}, {touch}).map(state => state.heading);
  };
  assert.deepEqual(run(true), run(false));
  assert.deepEqual([TOUCH_ORBIT.first_s, TOUCH_ORBIT.second_s, TOUCH_ORBIT.turn_dps, TOUCH_ORBIT.turn_gain, TOUCH_ORBIT.turn_behind_deg], [.10, .14, 42, 1, 22]);
});

test('a zoom toward a place on the ground is complete on its frame while a drag being shown keeps its smoothing', () => {
  const glide = make(), camera = freeCamera();
  frames(glide, camera, 3, () => {});
  frames(glide, camera, 3, () => {camera.position.x += 100;}, {steering: true, touch: true});
  assert.equal(glide.gliding, true);
  const shownX = camera.position.x;
  glide.restore(camera);                                     // input is read with the camera at its goal
  const goalX = camera.position.x, before = [camera.position.x, camera.position.y, camera.position.z];
  assert.ok(shownX < goalX);
  camera.position.z -= 400;                                  // the zoom: from 1000 to 600 away
  glide.shift(camera, before, .6);
  glide.clock += FRAME;
  glide.apply(camera, {size: 600, steering: true, touch: true});
  assert.equal(camera.position.z, 600, 'the zoom is shown whole');
  assert.ok(camera.position.x > shownX && camera.position.x < goalX, 'and the drag is still catching up');
  // A camera that rides with something has its own zoom (moveRange); a glide that is not running has nothing to shift.
  const idle = make();
  idle.shift(camera, before, .6);
  assert.equal(idle.gliding, false);
});

test('a view that is set in one step is taken at once', () => {
  const glide = make(), camera = freeCamera();
  frames(glide, camera, 3, () => {});
  const [set] = frames(glide, camera, 1, () => {face(camera, 120); camera.position.x = 50_000;});
  assert.ok(Math.abs(set.heading - 120) < 1e-9 && set.x === 50_000);
  assert.equal(glide.gliding, false);
});

test('drag events batched during a stall still pass through the turn and travel limits', () => {
  const glide = make(), camera = freeCamera();
  frames(glide, camera, 16, () => {});
  glide.clock += 160;
  face(camera, 105);
  camera.position.x += 5000;
  assert.equal(glide.apply(camera, {size: 1000, steering: true}), true);
  assert.ok(headingOf(camera) > 0 && headingOf(camera) < 1.5);
  assert.ok(camera.position.x > 0 && camera.position.x < 60);
  frames(glide, camera, 200, () => {});
  assert.equal(glide.gliding, false);
});

test('input acts on where the camera was put, not on what was drawn', () => {
  const glide = make(), camera = freeCamera();
  let goal = 0;
  frames(glide, camera, 2, () => {});
  frames(glide, camera, 4, () => {goal += 5; face(camera, goal);});
  assert.ok(headingOf(camera) < 15, 'the camera holds what was drawn between frames, so a click picks what is seen');
  assert.equal(glide.gliding, true);
  assert.equal(glide.restore(camera), true);
  assert.ok(Math.abs(headingOf(camera) - 20) < 1e-9, 'and is back at the goal when input is read');
  // drawn again without input being read in between (a second render of the same frame): the goal is not lost
  glide.clock += FRAME; glide.apply(camera, {size: 1000});
  glide.clock += FRAME; glide.apply(camera, {size: 1000});
  const end = frames(glide, camera, 140, () => {});
  assert.ok(Math.abs(end.at(-1).heading - 20) < 1e-9);
});

test('the frame can defer expensive picks until the last visible step after input ends', () => {
  const glide = make(), camera = freeCamera();
  frames(glide, camera, 10, () => {});
  frames(glide, camera, 1, () => face(camera, 35));
  for (let frame = 0; frame < 140; frame += 1) {
    const wasMoving = glide.gliding;
    glide.restore(camera);            // scene.initializeFrame runs before the map reads moving in preRender
    assert.equal(glide.gliding, wasMoving, 'restoring the input pose keeps the previous visible motion available');
    glide.clock += FRAME;
    glide.apply(camera, {size: 1000});
    if (frame === 10) assert.equal(glide.gliding, true, 'the picture is still turning after 300 ms with no new input');
  }
  assert.equal(glide.gliding, false, 'picking resumes once the last gesture has settled');
});

test('detail work can resume on the exact target once the combined turn and pan are subpixel', () => {
  for (const [pixelsPerRadian, shouldGlide] of [[2000, false], [8000, true]]) {
    const glide = make(), camera = freeCamera();
    frames(glide, camera, 12, () => {});
    // A turn of .002° moves a feature at this projection by .07 px; a 3 cm pan at 1 km adds .06 px.
    face(camera, .002);
    camera.position.x = .03;
    glide.clock += FRAME;
    assert.equal(glide.apply(camera, {size: 1000, pixelsPerRadian}), shouldGlide);
    assert.equal(glide.gliding, shouldGlide);
    if (!shouldGlide) {
      assert.equal(camera.position.x, .03);
      assert.ok(Math.abs(headingOf(camera) - .002) < 1e-12);
    }
  }
});

test('a camera somebody else moved between frames is theirs', () => {
  const glide = make(), camera = freeCamera();
  let goal = 0;
  frames(glide, camera, 2, () => {});
  frames(glide, camera, 3, () => {goal += 6; face(camera, goal);});
  face(camera, -90); camera.position.x = 123;                 // a button set the view while the glide was under way
  assert.equal(glide.restore(camera), false);
  assert.ok(Math.abs(headingOf(camera) + 90) < 1e-9 && camera.position.x === 123, 'it is not put back');
  const next = frames(glide, camera, 3, () => {});
  assert.ok(next.every(state => Math.abs(state.heading + 90) < 1e-9), 'and the glide starts again from there');
});

test('a camera that another part of the map owns this frame is left alone', () => {
  const glide = make(), camera = freeCamera();
  let goal = 0;
  frames(glide, camera, 2, () => {});
  const owned = frames(glide, camera, 5, () => {goal += 10; face(camera, goal);}, {enabled: false});
  assert.deepEqual(owned.map(state => Math.round(state.heading)), [10, 20, 30, 40, 50]);
  assert.equal(glide.gliding, false);
  glide.on = false;
  const off = frames(glide, camera, 2, () => {goal += 10; face(camera, goal);});
  assert.deepEqual(off.map(state => Math.round(state.heading)), [60, 70], 'nor when it is switched off');
});

test('travel is held to a few view-lengths a second', () => {
  const glide = make(), camera = freeCamera();
  frames(glide, camera, 2, () => {});
  const moved = frames(glide, camera, 3, () => {camera.position.x += 500;});               // half the view's length each frame
  const after = frames(glide, camera, 160, () => {});
  const all = [{x: 0}, ...moved, ...after];
  const steps = all.slice(1).map((state, i) => state.x - all[i].x);
  const fastest = (GLIDE.travel_per_s + GLIDE.travel_gain * GLIDE.travel_behind) * FRAME / 1000 * 1000;
  assert.ok(Math.max(...steps) <= fastest + 1e-6, `no frame travels more than ${fastest.toFixed(0)} m of a 1000 m view, was ${Math.max(...steps).toFixed(0)}`);
  assert.ok(steps.every(step => step >= -1e-9));
  assert.equal(after.at(-1).x, 1500);
});

test('a free orbit about distant ground cannot leave kilometres of travel queued after release', () => {
  const glide = make(), camera = freeCamera(), view = 760;
  const settings = {size: view, pixelsPerRadian: 3000};
  frames(glide, camera, 10, () => {}, settings);
  frames(glide, camera, 12, () => {camera.position.x += 1400; face(camera, headingOf(camera) + 2);},
    {...settings, steering: true});
  // Native inertia can advance the aim for several frames after the last DOM pointer move.
  const coast = frames(glide, camera, 8, () => {camera.position.x += 330;}, settings);
  const released = coast.at(-1).x;
  const rest = frames(glide, camera, 96, () => {}, settings);
  assert.ok(!glide.gliding, 'hover/detail can resume within three seconds after the last motion');
  assert.ok(rest.at(-1).x - released <= view * .8, 'less than a view remains to travel');
  assert.ok(rest.every((pose, i) => pose.x >= (i ? rest[i-1].x : released)), 'the shortened orbit ends without reversing');
  // A new, ordinary pan after stopping still reaches its requested destination exactly.
  const from = camera.position.x;
  frames(glide, camera, 1, () => {camera.position.x += 150;}, {...settings, steering: true});
  frames(glide, camera, 96, () => {}, settings);
  assert.ok(Math.abs(camera.position.x - from - 150) < 1e-8);
});

test('a burst of zoom-out cannot spend the distant view\'s travel budget while still close to the ground', () => {
  const glide = make(), camera = freeCamera();
  camera.position.z = 100;
  let previous = 100, intended = 100;
  for (let i = 0; i < 260; i += 1) {
    glide.restore(camera);
    if (i > 10 && i <= 20) {
      intended *= 1.4;
      camera.position.z = intended;
    }
    glide.clock += FRAME;
    glide.apply(camera, {size: camera.position.z, steering: true, rangeMotion: true});
    const climbed = (camera.position.z - previous) / previous;
    assert.ok(climbed >= 0 && climbed < .06, `zoom-out climbed by ${(climbed * 100).toFixed(1)}% of the displayed view`);
    previous = camera.position.z;
  }
  assert.equal(camera.position.z, intended, 'all wheel input still arrives');
});

test('orbiting something that moves: the offset turns and keeps its length, and the camera looks at it', () => {
  const glide = make();
  const camera = {position: {x: 0, y: -300, z: 0}, direction: {x: 0, y: 1, z: 0}, up: {x: 0, y: 0, z: 1}, right: {x: 1, y: 0, z: 0}, transform: 'anchor',
    lookAtTransform(transform, offset) {
      Object.assign(this.position, {x: offset.x, y: offset.y, z: offset.z});
      const n = Math.hypot(offset.x, offset.y, offset.z);
      Object.assign(this.direction, {x: -offset.x / n, y: -offset.y / n, z: -offset.z / n});
    }};
  const place = (bearing, range) => camera.lookAtTransform('anchor', {x: Math.sin(radians(bearing)) * range, y: -Math.cos(radians(bearing)) * range, z: 0});
  const read = () => ({bearing: Math.atan2(camera.position.x, -camera.position.y) * 180 / Math.PI, range: Math.hypot(camera.position.x, camera.position.y, camera.position.z)});
  const run = (count, steer) => {const out = []; for (let k = 0; k < count; k += 1) {glide.restore(camera); steer(k); glide.clock += FRAME; glide.apply(camera, {anchored: true}); out.push(read());} return out;};
  let bearing = 0;
  run(2, () => place(0, 300));
  const orbit = [...run(3, () => {bearing += 10; place(bearing, 300);}), ...run(140, () => place(bearing, 300))];
  assert.ok(orbit.every(state => Math.abs(state.range - 300) < 1e-6), 'the orbit keeps its distance');
  const steps = orbit.slice(1).map((state, i) => state.bearing - orbit[i].bearing);
  assert.ok(Math.max(...steps) < 3.4 && steps.every(step => step >= -1e-9));
  assert.ok(Math.abs(orbit.at(-1).bearing - 30) < 1e-6);
  assert.ok(Math.abs(camera.direction.x * camera.position.x + camera.direction.y * camera.position.y + 300) < 1e-6, 'looking at what it orbits');
  // From high above, the offset swings through a small angle while the picture spins: it is the picture's turn that is held.
  const high = (b, range) => {const e = radians(72); camera.lookAtTransform('anchor', {x: Math.sin(radians(b)) * range * Math.cos(e), y: -Math.cos(radians(b)) * range * Math.cos(e), z: range * Math.sin(e)});};
  bearing = 30; high(30, 300); run(3, () => high(30, 300));
  const above = [...run(3, () => {bearing += 12; high(bearing, 300);}), ...run(140, () => high(bearing, 300))];
  const spin = above.slice(1).map((state, i) => state.bearing - above[i].bearing);
  assert.ok(Math.max(...spin) < 3.9, `the picture turns no more than the rate allows from above either: ${Math.max(...spin).toFixed(2)} degrees in a frame`);
  assert.ok(Math.abs(above.at(-1).bearing - 66) < 1e-6);
  bearing = 30; place(30, 300); run(3, () => place(30, 300));
  // Re-anchored between frames, the offset comes back a hair different: that is not somebody moving the camera.
  bearing = 30;
  const nudged = [];
  for (let k = 0; k < 140; k += 1) {
    if (glide.gliding) camera.position.x += 3e-4 * (k % 2 ? 1 : -1);
    glide.restore(camera); if (k < 3) {bearing += 10; place(bearing, 300);} else place(bearing, 300);
    glide.clock += FRAME; glide.apply(camera, {anchored: true}); nudged.push(read().bearing);
  }
  assert.ok(Math.abs(nudged.at(-1) - 60) < 1e-3, `the whole turn is still shown: ${nudged.at(-1)}`);
  assert.ok(nudged.slice(1).every((value, i) => value - nudged[i] < 3.4), 'and still gradually');
  bearing = 30; place(30, 300); run(3, () => place(30, 300));
  const zoom = [...run(1, () => place(30, 150)), ...run(160, () => place(30, 150))];
  assert.ok(zoom[0].range < 300 && zoom[0].range > 250, 'a zoom is eased by ratio');
  assert.ok(zoom.slice(1).every((state, i) => state.range <= zoom[i].range + 1e-9));
  assert.ok(Math.abs(zoom.at(-1).range - 150) < 1e-6);
  // changing between following something and flying free is a new start, not a glide across the world
  const free = freeCamera();
  glide.restore(free); glide.clock += FRAME;
  assert.equal(glide.apply(free, {size: 1000}), false);
});

test('a hand orbit stays close to a tracked aircraft turn and still limits a queued flick', () => {
  for (const hz of [24,32,60,120]) {
    const glide=make(), camera=freeCamera();
    camera.lookAtTransform=(_,p)=>Object.assign(camera.position,p);
    const step=(angle,late=1000/hz)=>{
      glide.restore(camera);
      camera.position={x:20*Math.sin(radians(angle)),y:-20*Math.cos(radians(angle)),z:5};
      glide.clock+=late;
      glide.apply(camera,{anchored:true,steering:true,handOrbit:true});
      assert.ok(Math.abs(Math.hypot(camera.position.x,camera.position.y)-20)<1e-6);
      return Math.atan2(camera.position.x,-camera.position.y)*180/Math.PI;
    };
    step(0);
    for(let k=1;k<=hz;k++){
      const goal=k*60/hz;
      const lag=goal-step(goal);
      assert.ok(lag>=0 && lag<9,`keeps within 150 ms at ${hz} Hz (${lag} degrees)`);
      if(k===hz)assert.ok(lag>4.2,`at least 70 ms of cushioning at ${hz} Hz (${lag} degrees)`);
    }
    const previous=step(60);
    const turned=step(145,400);
    assert.ok(turned>previous && turned-previous<4.6,'a frame missed during a flick does not cause a snap');
    glide.stopAtShown();
    assert.equal(glide.restore(camera),false);
    assert.ok(step(turned-2)<turned,'no queued turn before reversing direction');
  }
});

test('a nearly overhead orbit holds its pitch and limits the visible bearing as it crosses north', () => {
  const glide = make();
  const camera = {position: {x: 0, y: 0, z: 0}, lookAtTransform(_, offset) { Object.assign(this.position, offset); }};
  const bearing = () => Math.atan2(camera.position.x, -camera.position.y) * 180 / Math.PI;
  const pitch = radians(89.5), horizontal = 300 * Math.cos(pitch), vertical = 300 * Math.sin(pitch);
  function place(degrees) {
    camera.lookAtTransform(null, {x: horizontal * Math.sin(radians(degrees)), y: -horizontal * Math.cos(radians(degrees)), z: vertical});
  }
  place(170);
  let previous = 170;
  for (let i = 0; i < 100; i += 1) {
    glide.restore(camera);
    if (i > 8) place(bearing() + 12);
    glide.clock += FRAME;
    glide.apply(camera, {anchored: true});
    const next = bearing(), step = (next - previous + 540) % 360 - 180;
    assert.ok(step >= -1e-8 && step < 1.5, `the ground turned ${step} degrees in a frame`);
    assert.ok(Math.abs(camera.position.z - vertical) < 1e-8, 'a horizontal drag keeps the orbit elevation');
    previous = next;
  }
});

test('steering exactly overhead eases into the engine\'s north-up view', () => {
  const glide = make(), horizontal = 300 * Math.cos(radians(89.9994));
  const camera = {position: {x: horizontal * Math.sin(radians(160)), y: -horizontal * Math.cos(radians(160)),
    z: 300 * Math.sin(radians(89.9994))}, lookAtTransform(_, offset) {Object.assign(this.position, offset);}};
  function visibleBearing() {
    const {x, y, z} = camera.position;
    return Math.hypot(x, y) < 1e-5 * Math.hypot(x, y, z) ? 0 : Math.atan2(x, -y) * 180 / Math.PI;
  }
  let previous = visibleBearing();
  for (let i = 0; i < 250; i += 1) {
    glide.restore(camera);
    if (i === 12) Object.assign(camera.position, {x: 0, y: 0, z: 300});
    glide.clock += FRAME;
    glide.apply(camera, {anchored: true, steering: i === 12});
    const current = visibleBearing();
    assert.ok(Math.abs(current - previous) < 1.5, `entering the pole changed bearing by ${current - previous} degrees`);
    previous = current;
  }
  assert.equal(previous, 0);
  assert.equal(glide.gliding, false);
});

test('the map reads input with the camera at its goal and draws it gliding', async () => {
  const source = await readFile(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');
  assert.match(source, /import \{CameraGlide\} from '\.\/camera_glide\.js'/);
  assert.match(source, /scene\.initializeFrame=function\(\.\.\.args\)\{glide\.restore\(this\.camera\);pointer\?\.arrive\(\);return initializeFrame\.apply\(this,args\);\}/,
    'Cesium reads the mouse at the start of a frame: the camera is back at its goal by then');
  assert.match(source, /this\.keepAboveGround\(\);\s*\n\s*this\.opening\?\.step\(now\);\s*\n\s*this\.glideCamera\(now\);/, 'the glide is the last thing to touch the camera before it is drawn');
  const owner = source.slice(source.indexOf('  glideCamera(now) {'), source.indexOf('  glideCamera(now) {') + 1400);
  for (const name of ['cockpit?.active', 'is2D()', 'this.approach', 'opening?.settling', 'transitioning', '_currentFlight'])
    assert.ok(owner.includes(name), `left alone while ${name}`);
});

test('jittered camera input crosses north on the short arc without moving a stationary observation point',()=>{
  for(const hz of [30,32,60,120]){
    const glide=make(),cam=freeCamera();
    for(let i=0;i<hz*4;i++){
      glide.restore(cam);
      face(cam,i<6?359:1);
      glide.clock+=1000/hz+(i%2?.7:-.7);
      glide.apply(cam,{size:1000});
      assert.ok(Math.abs(headingOf(cam))<1.1);
      if(i===2*hz-1)assert.ok(Math.abs(headingOf(cam)-1)<.001,'below one pixel at 2 s');
      assert.deepEqual(cam.position,{x:0,y:0,z:1000});
    }
    assert.ok(Math.abs(headingOf(cam)-1)<1e-6);
  }
});

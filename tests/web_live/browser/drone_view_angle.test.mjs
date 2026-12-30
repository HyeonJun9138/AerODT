// The drone field's main picture takes a wide angle for the pilot's own view and the camera
// angle for the chase and overhead views (visualization/web/drone_view_angle.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {SEAT} from '../../../visualization/web/cockpit_camera.js';
import {HAND_HELP} from '../../../platform/web/shell/flight_help.js';
import {SIDE_DEG} from '../../../visualization/web/chase_follow.js';
import {readFileSync} from 'node:fs';
import {outsideView} from '../../../visualization/web/chase_follow.js';
import {ChaseOrbit, CAMERA_FOV_DEG, GROUND_FOV_DEG, GROUND_FOV_MAX, GROUND_FOV_MIN, GROUND_FOV_STEP, clampGroundFov, cornerReach, easedFov,
  PIVOT_SIDE_LIMIT, PIVOT_UP_LIMIT, VDT_FOV_MIN, VDT_FOV_MAX, fovForView, wheelAngle} from '../../../visualization/web/drone_view_angle.js';

test('the pilot\'s view is wide and the cameras keep their narrower picture', () => {
  assert.ok(GROUND_FOV_DEG >= 85 && GROUND_FOV_DEG <= 110, 'wide as a person sees, short of a fisheye');
  assert.ok(GROUND_FOV_DEG > CAMERA_FOV_DEG);
  assert.equal(fovForView('ground'), GROUND_FOV_DEG);
  for (const view of ['chase', 'top', 'fpv', undefined]) assert.equal(fovForView(view), CAMERA_FOV_DEG, String(view));
});

test('the angle eases toward the new view and arrives', () => {
  let fov = GROUND_FOV_DEG;
  const seen = [];
  for (let frame = 0; frame < 60; frame++) {fov = easedFov(fov, 'chase', 1 / 60); seen.push(fov);}
  assert.ok(seen.every((value, i) => i === 0 || value <= seen[i - 1]), 'never back and forth');
  assert.ok(seen[0] < GROUND_FOV_DEG && seen[0] > CAMERA_FOV_DEG, 'not a jump on the first frame');
  assert.equal(seen.at(-1), CAMERA_FOV_DEG, 'and there within a second');
  // And back out when the pilot's view returns.
  for (let frame = 0; frame < 60; frame++) fov = easedFov(fov, 'ground', 1 / 60);
  assert.equal(fov, GROUND_FOV_DEG);
});

test('no time, reduced motion or no angle yet means the view\'s own angle at once', () => {
  assert.equal(easedFov(60, 'ground', 0), GROUND_FOV_DEG, 'the first frame');
  assert.equal(easedFov(90, 'chase', 1 / 60, true), CAMERA_FOV_DEG, 'reduced motion');
  assert.equal(easedFov(NaN, 'ground', 1 / 60), GROUND_FOV_DEG);
  assert.equal(easedFov(60, 'ground', 30), GROUND_FOV_DEG, 'a long pause does not overshoot');
});

test('the scene applies it to the main camera, starts wide, and reads the sight size from the live angle', () => {
  const source = readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js', import.meta.url), 'utf8');
  assert.match(source, /this\.fovDeg = this\.groundFov;/, 'the first picture is the pilot\'s, at the angle in use');
  assert.match(source, /this\.map\.camera\.frustum\.fov = /);
  assert.match(source, /monitorCamera\(state, time\) \{[\s\S]{0,80}this\.fitAngle\(time\);/, 'every frame of the main camera');
  assert.match(source, /map\.camera\.frustum\.fovy \?\? map\.camera\.frustum\.fov/, 'the naked-eye pixel size follows whatever angle is in use');
});

test('the pilot may choose the angle of their own view, inside limits, and only their own view', () => {
  assert.ok(GROUND_FOV_MIN <= CAMERA_FOV_DEG && GROUND_FOV_MAX > GROUND_FOV_DEG && GROUND_FOV_MIN < GROUND_FOV_DEG);
  // 2026-11-22 user request: the view can be drawn back further than the 110 it stopped at.
  assert.ok(GROUND_FOV_MAX >= 130 && GROUND_FOV_MAX <= 140, 'well past 110, and not so wide that the sides are all stretch');
  assert.equal((GROUND_FOV_MAX - GROUND_FOV_MIN) % GROUND_FOV_STEP, 0, 'the slider ends on a step');
  assert.equal(clampGroundFov(75), 75);assert.equal(clampGroundFov(75.4), 75);
  assert.equal(clampGroundFov(10), GROUND_FOV_MIN);assert.equal(clampGroundFov(400), GROUND_FOV_MAX);
  for (const bad of [undefined, 'wide', NaN, {}]) assert.equal(clampGroundFov(bad), GROUND_FOV_DEG, String(bad));
  assert.equal(fovForView('ground', 100), 100);assert.equal(fovForView('ground', 500), GROUND_FOV_MAX);
  assert.equal(fovForView('chase', 100), CAMERA_FOV_DEG, 'the cameras keep their angle');
  let fov = CAMERA_FOV_DEG;
  for (let frame = 0; frame < 60; frame++) fov = easedFov(fov, 'ground', 1 / 60, false, 105);
  assert.equal(fov, 105, 'the view eases to the chosen angle');
  assert.equal(easedFov(90, 'ground', 1 / 60, true, 70), 70, 'at once with reduced motion');
});

test('VDT ground and pilot zoom have independent limits and leave exterior cameras at their own angle', () => {
  assert.deepEqual([VDT_FOV_MIN, VDT_FOV_MAX], [20, 150]);
  assert.deepEqual([fovForView('pilot'),fovForView('pilot',90,145),fovForView('pilot',90,85)], [100,130,85]);
  assert.equal(fovForView('pilot'), SEAT.fov, 'the lens of the seat is the map\'s (cockpit_camera.js SEAT)');
  assert.equal(easedFov(60, 'pilot', 0, false, 135, 10, true), VDT_FOV_MIN);
  assert.equal(easedFov(60, 'ground', 0, false, 200, 10, true), VDT_FOV_MAX);
  for (const view of ['top','fpv','chase']) assert.equal(fovForView(view, 20, 150, true), CAMERA_FOV_DEG);
  assert.equal(fovForView('ground', 20), GROUND_FOV_MIN);
});

test('the mouse wheel changes the same angle: a notch is a step, toward the viewer is wider', () => {
  assert.deepEqual(wheelAngle(0, 100), {degrees: GROUND_FOV_STEP, rest: 0}, 'one notch down: one step wider');
  assert.deepEqual(wheelAngle(0, -100), {degrees: -GROUND_FOV_STEP, rest: 0}, 'one notch up: one step narrower');
  assert.deepEqual(wheelAngle(0, 300), {degrees: 3 * GROUND_FOV_STEP, rest: 0}, 'a fast turn reported at once');
  // A wheel that reports lines (three to a notch) or pages.
  assert.equal(wheelAngle(0, 3, 1).degrees, GROUND_FOV_STEP);
  assert.equal(wheelAngle(0, -1, 2).degrees, -3 * GROUND_FOV_STEP);
  // With the page zoomed a notch is fewer pixels: still most of a step, and nothing is lost.
  const zoomed = wheelAngle(0, 80);
  assert.equal(zoomed.degrees, 4);
  assert.equal(zoomed.rest, 0);
  // A touchpad reports a few pixels at a time: whole degrees come out as they add up.
  let rest = 0, total = 0;
  for (let event = 0; event < 50; event++) {
    const turn = wheelAngle(rest, 7);
    rest = turn.rest; total += turn.degrees;
    assert.ok(Math.abs(rest) < 100 / GROUND_FOV_STEP, 'never a whole degree kept back');
  }
  assert.equal(total, Math.trunc(350 * GROUND_FOV_STEP / 100), 'fifty small events are 350 pixels of travel');
  // Turning back does not have to undo what was kept from the turn before.
  assert.deepEqual(wheelAngle(19, -20), {degrees: -1, rest: 0});
  assert.deepEqual(wheelAngle(-19, 20), {degrees: 1, rest: 0});
  // Nothing to go on changes nothing.
  for (const bad of [0, NaN, undefined, Infinity]) assert.deepEqual(wheelAngle(12, bad), {degrees: 0, rest: 12}, String(bad));
  assert.deepEqual(wheelAngle(undefined, 100), {degrees: GROUND_FOV_STEP, rest: 0}, 'the first event has nothing kept');
  // From the narrowest to the widest in a hand's worth of notches, and it stops at the ends.
  let fov = GROUND_FOV_MIN, notches = 0;
  while (fov < GROUND_FOV_MAX && notches < 100) {fov = clampGroundFov(fov + wheelAngle(0, 100).degrees); notches++;}
  assert.equal(notches, (GROUND_FOV_MAX - GROUND_FOV_MIN) / GROUND_FOV_STEP);
  assert.equal(clampGroundFov(fov + wheelAngle(0, 100).degrees), GROUND_FOV_MAX);
  assert.equal(clampGroundFov(GROUND_FOV_MIN + wheelAngle(0, -100).degrees), GROUND_FOV_MIN);
});

test('the studio changes field of view with the wheel only in the pilot view and leaves scrollable panels alone', () => {
  const studio = readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_studio.js', import.meta.url), 'utf8');
  assert.match(studio, /this\.root\.addEventListener\('wheel', event => this\.wheel\(event\), \{signal, passive: false\}\);/,
    'not passive (it is taken from the page), and removed with the other listeners of the studio');
  const wheel = studio.slice(studio.indexOf('  wheel(event) {'), studio.indexOf('  paintSight() {'));
  assert.match(wheel, /node\.localName === 'dialog'/, 'an open dialog scrolls as it did');
  assert.match(wheel, /node\.scrollHeight > node\.clientHeight \+ 1 &&.*overflowY/, 'and so does a panel with something to scroll');
  assert.match(wheel, /return;\s+\}\s+event\.preventDefault\(\);/, 'the page keeps the wheel whenever the studio does not use it');
  assert.match(wheel, /wheelAngle\(this\.wheelRest, event\.deltaY, event\.deltaMode\)/);
  assert.ok(HAND_HELP.mouse.some(([keys, words]) => keys === 'Wheel' && /화각/.test(words.ko)), 'and the help says so, in both modes');
});

const airframe = {span_m: 2, clearance_m: .35};
const flying = {north_m: 10, east_m: 20, altitude_m: 100, heading_deg: 0};
const distanceToAircraft = (eye, state) => Math.hypot(eye.north_m - state.north_m, eye.east_m - state.east_m,
  eye.up_m - state.altitude_m - airframe.clearance_m);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`);

test('chase height crosses level, preserves distance, and reverses from the terrain floor in one step', () => {
  const orbit = new ChaseOrbit(airframe), original = new ChaseOrbit(airframe);
  orbit.setElevation(0, 100);
  orbit.raise(-5, 100); orbit.advance(0, true);
  const below = orbit.eye(flying);
  near(below.up_m - flying.altitude_m - airframe.clearance_m, -orbit.range * Math.sin(5 * Math.PI / 180));
  near(distanceToAircraft(below, flying), original.range);
  orbit.setElevation(-100, 100); near(orbit.targetElevation, -85);
  orbit.groundHeight = .8;
  orbit.advance(0, true);
  const floor = orbit.minimumElevation(0);
  orbit.raise(5, 0); near(orbit.targetElevation, floor + 5);
  orbit.setElevation(0, 0); near(orbit.targetElevation, floor);
  orbit.setElevation(100, 100); near(orbit.targetElevation, 85);
});

test('chase orbits the moving model origin through a heading wrap, climb and bank', () => {
  const orbit = new ChaseOrbit(airframe), {range, elevation} = outsideView(airframe.span_m);
  const initial = orbit.eye(flying);
  near(initial.north_m, flying.north_m - range * Math.cos(elevation * Math.PI / 180));
  near(initial.up_m, flying.altitude_m + airframe.clearance_m + range * Math.sin(elevation * Math.PI / 180));
  orbit.drag(360, 45);
  orbit.zoom(.7);
  orbit.advance(1 / 60, true);
  const a = orbit.eye({...flying, heading_deg: 359});
  const moved = {north_m: 56, east_m: -71, altitude_m: 253, heading_deg: 1, roll_deg: 34, pitch_deg: -20};
  const b = orbit.eye(moved);
  near(distanceToAircraft(a, flying), distanceToAircraft(initial, flying) * .7);
  near(distanceToAircraft(b, moved), distanceToAircraft(a, flying));
  near(b.up_m - moved.altitude_m, a.up_m - flying.altitude_m);
  assert.ok(a.east_m < flying.east_m && b.east_m < moved.east_m);
  near((b.facing_deg - a.facing_deg + 360) % 360, 2);
});

test('chase eases user changes equally at different frame rates and keeps the near and far limits usable', () => {
  const run = hz => {
    const orbit = new ChaseOrbit(airframe);
    orbit.drag(120, -80); orbit.zoom(.7);
    for (let i = 0; i < hz / 4; i++) orbit.advance(1 / hz, false);
    return orbit;
  };
  const slow = run(24), fast = run(120);
  assert.ok(Math.abs(Math.log(slow.range / fast.range)) < .02 && Math.abs(slow.azimuth - fast.azimuth) < .5 && Math.abs(slow.elevation - fast.elevation) < .5);
  assert.ok(slow.range < outsideView(airframe.span_m).range && slow.range > slow.targetRange, 'a button is eased to');
  slow.zoom(1e8); slow.advance(1, true); near(slow.range, slow.maxRange);
  slow.zoom(.9); slow.advance(1, true); near(slow.range, slow.maxRange * .9);
  slow.zoom(1e-8); slow.advance(1, true); near(slow.range, slow.minRange);
  slow.setElevation(-85, 100); slow.advance(1, true);
  assert.ok(slow.eye(flying).up_m < flying.altitude_m);
  const landed = {...flying, altitude_m: 0};
  slow.groundHeight = .07;
  const eye = slow.eye(landed);
  near(eye.up_m, .25);
  near(distanceToAircraft(eye, landed), slow.minRange);
  slow.drag(0, 12, landed.altitude_m); slow.advance(1 / 30, false);
  assert.ok(slow.eye(landed).up_m > eye.up_m + .01, 'reversing a drag at the ground lifts the eye on the first frame');
});

test('a drag is cushioned as on the map: a mouse with a short ramp, a finger with a longer one, and neither left behind',()=>{
  const turned=touch=>{
    const orbit=new ChaseOrbit(airframe);
    for(let i=0;i<15;i++){orbit.drag(40,0,100,{width:1600,height:900,touch});orbit.advance(1/30,false);}
    return orbit;
  };
  const mouse=turned(false),finger=turned(true);
  assert.ok(mouse.azimuth>finger.azimuth*1.25&&mouse.azimuth<finger.azimuth*1.8,'a mouse turns the view faster');
  assert.ok(finger.targetAzimuth-finger.azimuth<=22+1e-9&&mouse.targetAzimuth-mouse.azimuth<=14+1e-9);
  assert.ok(finger.azimuth/.5<=64.1&&mouse.azimuth/.5<=96.1,'never faster than the map turns');
  // The same few pixels ask for the same angle as the engine's own drag does.
  const small=new ChaseOrbit(airframe);
  small.drag(20,0,100,{width:1600,height:900});
  near(small.targetAzimuth,20*1.77*360/1600);
  for(let i=0;i<30;i++)small.advance(1/30,false);
  near(small.azimuth,small.targetAzimuth);
  // The wheel: about 3 % a notch, and one picture takes no more than one.
  const wheel=new ChaseOrbit(airframe),before=wheel.range;
  for(let i=0;i<5;i++)wheel.wheel(-100,0);
  wheel.advance(1/30,false);
  assert.ok(wheel.range<before && wheel.range>before*Math.exp(-120*.00028));
  for(let k=0;k<15;k++)wheel.advance(1/30,false);
  near(wheel.range,before*Math.exp(-120*.00028));
  for (const hz of [24,30,60,120]) {
    const stand=new ChaseOrbit(airframe,{onStand:true});
    stand.trackFlight();
    const start=stand.azimuth;
    stand.advance(.05,false);
    assert.ok(Math.abs(stand.azimuth/start)>.8,'the move from the stand eases slowly');
  }
});

test('back from another view the camera stands behind the aircraft at once, with the heading of now', () => {
  const orbit = new ChaseOrbit({span_m: 14}, {onStand: true}), state = {heading_deg: 40, north_m: 0, east_m: 0, altitude_m: 120};
  orbit.advance(.03); orbit.eye(state, 0);
  orbit.arrive();
  assert.equal(orbit.onStand, true, 'the look at the parked aircraft stays');
  orbit.trackFlight();                 // the pilot sits in the cockpit from here on: the orbit is not advanced
  const later = {...state, heading_deg: 250};
  orbit.arrive(); orbit.advance(.03);
  const behind = orbit.eye(later, 60000), next = orbit.eye(later, 60030);
  assert.ok(Math.hypot(next.east_m - behind.east_m, next.north_m - behind.north_m) < 1e-6);
  const bearing = Math.atan2(behind.east_m, behind.north_m) * 180 / Math.PI, back = (250 + 180) % 360;
  assert.ok(Math.abs(((bearing - back) % 360 + 540) % 360 - 180) < 1e-6, `${bearing} for ${back}`);
  orbit.drag(120, 0, 120);             // turned by hand, it comes back as the hand left it
  orbit.arrive();
  assert.equal(orbit.azimuth, orbit.targetAzimuth);
  assert.notEqual(orbit.azimuth, 0);
  // Seen from its seat from the stand into the air: the view behind it hears of the flight when it is chosen.
  const taken = new ChaseOrbit({span_m: 13.9}, {onStand: true});
  taken.arrive();
  assert.equal(taken.onStand, true, 'on the stand it is looked at from the nose');
  taken.arrive(true);
  assert.equal(taken.onStand, false);
  assert.equal(taken.azimuth, 0);
  assert.equal(taken.range, taken.flightRange);
});

test('interrupting the takeoff sweep starts from the view under the hand', () => {
  for (const change of [o=>o.drag(3,0), o=>o.zoom(.98), o=>o.raise(1), o=>o.pan(3,1,.001), o=>o.centrePivot()]) {
    const orbit=new ChaseOrbit(airframe,{onStand:true});
    orbit.trackFlight();
    orbit.advance(.08,false);
    const {azimuth,elevation,range}=orbit;
    change(orbit);
    orbit.advance(1/30,false);
    assert.ok(Math.abs(orbit.azimuth-azimuth)<1, 'no snap to the planned heading');
    assert.ok(Math.abs(orbit.elevation-elevation)<1);
    assert.ok(Math.abs(orbit.range-range)<.03*range);
    assert.equal(orbit.tracking,false);
  }
});

test('the chase centre moves up, down and aside by shares of the distance, inside the picture, and back to the aircraft', () => {
  const orbit = new ChaseOrbit(airframe);
  orbit.advance(0, true);
  const level = orbit.eye(flying);
  assert.deepEqual(level.pivot, {north_m: flying.north_m, east_m: flying.east_m, up_m: flying.altitude_m + airframe.clearance_m});
  orbit.movePivot(0, .1); orbit.advance(0, true);
  const raised = orbit.eye(flying);
  near(raised.pivot.up_m - level.pivot.up_m, .1 * orbit.range);
  near(raised.up_m - level.up_m, .1 * orbit.range);          // the camera is moved with it, not turned
  near(raised.north_m, level.north_m); near(raised.east_m, level.east_m);
  near(orbit.pivotHeight(), .1 * orbit.range);
  // Held and moved like a map: a drag down raises the centre (the picture follows the pointer), a drag right moves
  // it to the left of the picture; facing east, the picture's left is north.
  orbit.pan(10, 20, .001); orbit.advance(0, true);
  near(orbit.pivotUp, .12); near(orbit.pivotSide, -.01);
  const east = orbit.eye({...flying, heading_deg: 90});
  near(east.pivot.north_m, flying.north_m + .01 * orbit.range); near(east.pivot.east_m, flying.east_m);
  // As far as the aircraft stays in the picture; a closer camera keeps it in the same place of the picture.
  orbit.movePivot(9, 9); orbit.advance(0, true);
  near(orbit.pivotUp, PIVOT_UP_LIMIT); near(orbit.pivotSide, PIVOT_SIDE_LIMIT);
  orbit.movePivot(-99, -99); orbit.advance(0, true);
  near(orbit.pivotUp, -PIVOT_UP_LIMIT); near(orbit.pivotSide, -PIVOT_SIDE_LIMIT);
  const share = orbit.pivotHeight() / orbit.targetRange;
  orbit.zoom(.7); near(orbit.pivotHeight() / orbit.targetRange, share);
  // A raised centre still keeps the eye above the ground: the floor is counted from the centre.
  orbit.movePivot(0, 2 * PIVOT_UP_LIMIT); orbit.setElevation(-85, 100); orbit.advance(0, true);
  orbit.groundHeight = .07;
  near(orbit.eye({...flying, altitude_m: 0}).up_m, .25);
  orbit.centrePivot(); orbit.advance(0, true);
  assert.deepEqual([orbit.pivotUp, orbit.pivotSide], [0, 0]);
  orbit.pan(5, 5, NaN); orbit.advance(0, true);
  assert.ok(orbit.pivotUp > 0 && orbit.pivotSide < 0, 'without a picture to measure, a pixel is a small share');
});

test('a picture reaches further at its corners than its far wall, more the wider it is', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 5e-3, `${a} is not ${b}`);
  near(cornerReach(90, 1), Math.sqrt(3));                    // a square picture a right angle across: its corner is (1, 1, 1)
  near(cornerReach(110), 1.92);                              // the widest there was: just inside twice as far
  near(cornerReach(140), 3.31);                              // the widest now
  near(cornerReach(100, 16 / 9), cornerReach(100, 9 / 16));  // the angle is across the longer side either way up
  assert.ok(cornerReach(120) > cornerReach(110) && cornerReach(110) > cornerReach(60));
  assert.ok(cornerReach(120, 1) > cornerReach(120, 2), 'a squarer picture has corners further off its middle');
  for (const bad of [NaN, 0, -3]) near(cornerReach(110, bad), cornerReach(110, 1));   // no shape to go on: the furthest, a square
  assert.ok(Number.isFinite(cornerReach(500)) && Number.isFinite(cornerReach(NaN)));
  // The look round goes as far as a picture's corners do (for which angle is the look round's business).
  const scene = readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js', import.meta.url), 'utf8');
  assert.match(scene, /camera\.frustum\.far = far \* cornerReach\(\w+, camera\.frustum\.aspectRatio\);/);
});

test('full-size VDT flight leaves room on both sides for instruments and the camera by default',()=>{
  const state={...flying,altitude_m:11.3};
  const orbit=new ChaseOrbit({span_m:10,clearance_m:0},{vdt:true});
  const width=1280*10/(2*Math.tan(Math.PI/6)*orbit.range);
  assert.ok(width<500 && width>385);
  const original=orbit.range;
  orbit.zoom(.8);orbit.advance(.1,true);
  near(orbit.range,.8*original);
  near(orbit.eye(state).pivot.up_m,state.altitude_m);
});

test('the field frames small and full-size aircraft on the stand and tracks forward in flight unless the pilot dragged', () => {
  for (const span of [.48, .85, 2.4, 12, 15.8]) {
    const orbit = new ChaseOrbit({span_m:span, clearance_m:0}, {onStand:true});
    assert.ok(Math.abs(orbit.azimuth) > 90);
    assert.equal(Math.sign(orbit.azimuth), span > 6 ? 1 : -1, 'show the window side of an AAM and keep the low camera clear of the shelter');
    assert.ok(orbit.elevation < 21);
    assert.ok(orbit.range >= 1.65 * span && orbit.range < 3 * span);
    assert.ok(orbit.eye({heading_deg:0, altitude_m:0, north_m:0, east_m:0}).up_m >= .18);
    orbit.trackFlight();
    orbit.advance(1, true);
    near(orbit.azimuth, 0);
    assert.ok(orbit.range > span * 2);
    orbit.drag(35, 20, 4);
    const manual = orbit.targetAzimuth;
    orbit.trackFlight();
    near(orbit.targetAzimuth, manual);
  }
  const orbit = new ChaseOrbit({span_m:12}, {vdt:true, onStand:true});
  orbit.drag(84, 6, 0);
  const manual = orbit.targetAzimuth;
  orbit.trackFlight();
  near(orbit.targetAzimuth, manual);
});

test('the outside camera goes to a side and back behind the aircraft the shorter way, as on the map', () => {
  for (const style of ['heading', 'free']) {
    const orbit = new ChaseOrbit({span_m: 10}, {vdt: true, style}), at = {heading_deg: 350, north_m: 0, east_m: 0, altitude_m: 50};
    // Turned from 350 to 20 and followed until the spring is at rest.
    for (let ms = 0; ms <= 6000; ms += 20) orbit.eye({...at, heading_deg: ms ? 20 : 350}, ms);
    for (const [side, degrees] of Object.entries(SIDE_DEG)) {
      assert.equal(orbit.viewFrom(side), true); orbit.advance(0, true);
      const facing = orbit.eye({...at, heading_deg: 20}, 6020).facing_deg;
      assert.ok(Math.abs(((facing - 20 - degrees) % 360 + 540) % 360 - 180) < 1e-6, `${style} ${side} ${facing}`);
    }
    assert.equal(orbit.viewFrom('below'), false);
    orbit.zoom(3); orbit.settleBehind(); orbit.advance(0, true);
    assert.ok(Math.abs(((orbit.eye({...at, heading_deg: 20}, 6040).facing_deg - 20) % 360 + 540) % 360 - 180) < 1e-6, style);
    assert.deepEqual([orbit.elevation, orbit.range], [15, orbit.flightRange]);
  }
});

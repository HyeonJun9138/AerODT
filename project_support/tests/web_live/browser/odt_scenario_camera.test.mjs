// 운용 시나리오 viewer, the camera director (odt_scenario_camera.js): the arithmetic of the two shots against the
// numbers of the build specification (section 10.3), and the class on a stand-in camera that does what the engine's
// lookAt does, turned by a hand clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {OdtScenarioCamera, VIEW, aimFor, blendPose, easeInOut, rangeFor, shiftAim, targetPose}
  from '../../../../user_application/web/domains/satellite/odt/scenario/odt_scenario_camera.js';

const file = new URL('../../../../user_application/web/domains/satellite/odt/scenario/odt_scenario_camera.js', import.meta.url);
const source = readFileSync(file, 'utf8');

// ---- small vector arithmetic of the test's own
const RAD = Math.PI / 180, EARTH_M = 6378137, POLAR_M = 6356752.3142451793;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const size = v => Math.sqrt(dot(v, v));
const unit = v => v.map(x => x / size(v));
const add = (a, b, s = 1) => a.map((x, i) => x + b[i] * s);
const gap = (a, b) => size(add(a, b, -1));
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not within ${tolerance} of ${expected}`);
const nearPoint = (actual, expected, tolerance, label) =>
  assert.ok(gap(actual, expected) <= tolerance, `${label}: [${actual}] is ${gap(actual, expected)} from [${expected}], more than ${tolerance}`);

// The formation at the epoch of the pass (orbit second 0), Earth-fixed metres, from the orbit model, and its middle.
const AT = {A: [-3419579.2, 4616239.1, 3782272.2], B: [-3173443.7, 4420704.8, 4206589.2],
  C: [-3527552.9, 4398543.6, 3939283.4], D: [-3265733.8, 4204627.8, 4354865.8]};
const CENTRE = [-3346577.4, 4410028.8, 4070752.6];
const AIM_RADIUS_M = EARTH_M + 450e3;

// The stages of the table in 10.3: a size in CSS px and what covers it.
const box = (width, height, insets = {}, narrow = false) => ({width, height, insets: {left: 0, right: 0, top: 0, bottom: 0, ...insets}, narrow});
const DESK = box(1400, 800, {left: 348, top: 52, bottom: 132});
const WIDE_DESK = box(1920, 960, {left: 384, top: 52, bottom: 132});
const SMALL = box(1024, 716, {left: 276, top: 52, bottom: 132});
const PHONE = box(390, 620, {top: 52}, true);
const PHONE_SIDE = box(844, 338, {top: 52, bottom: 120}, true);
const BARE = box(1400, 800);

// ---- the engine's camera, as much of it as the director uses
// lookAt(target, HeadingPitchRange) stands the camera `range` from the target, by heading and pitch measured in the
// local east, north, up frame AT THE TARGET (up is the normal of the WGS84 ellipsoid there), looking at the target.
// The `heading` and `pitch` it then reports are measured in the local frame at the camera itself.
const frameAt = p => {
  const up = unit([p[0] / EARTH_M ** 2, p[1] / EARTH_M ** 2, p[2] / POLAR_M ** 2]), east = unit([-p[1], p[0], 0]);
  return {east, north: cross(up, east), up};
};
const vector = ([x, y, z]) => ({x, y, z});
const list = ({x, y, z}) => [x, y, z];
class EngineCamera {
  constructor() {
    this.calls = [];
    this.stand([0, 0, EARTH_M + 2.4e7], [0, 0, -1]);
  }
  stand(eye, direction) {
    this.positionWC = vector(eye);
    this.directionWC = vector(unit(direction));
  }
  // The whole-Earth view the scene opens with: 24,000 km over 127 E 22 N, straight down, north up.
  home() {
    const lat = 22 * RAD, lon = 127 * RAD, up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
    this.stand(up.map(x => x * (EARTH_M + 2.4e7)), up.map(x => -x));
    return this;
  }
  lookAt(target, offset) {
    const aim = list(target), {east, north, up} = frameAt(aim);
    const pitch = Math.min(Math.PI / 2, Math.max(-Math.PI / 2, offset.pitch)), level = offset.range * Math.cos(pitch);
    const eye = add(add(add(aim, east, -level * Math.sin(offset.heading)), north, -level * Math.cos(offset.heading)), up, -offset.range * Math.sin(pitch));
    this.stand(eye, add(aim, eye, -1));
    this.calls.push({name: 'lookAt', aim, heading: offset.heading, pitch: offset.pitch, range: offset.range});
  }
  lookAtTransform(matrix) {
    this.calls.push({name: 'lookAtTransform', matrix});
  }
  get pitch() {
    return Math.asin(dot(list(this.directionWC), frameAt(list(this.positionWC)).up));
  }
  get heading() {
    const {east, north} = frameAt(list(this.positionWC)), d = list(this.directionWC);
    const turn = Math.atan2(dot(d, north), dot(d, east)) - Math.PI / 2, whole = 2 * Math.PI;
    return whole - ((turn % whole) + whole) % whole;
  }
  get looks() {
    return this.calls.filter(call => call.name === 'lookAt');
  }
}
const IDENTITY = Object.freeze({identity: true});
const engine = () => ({
  Cartesian3: class { constructor(x = 0, y = 0, z = 0) { Object.assign(this, {x, y, z}); } },
  HeadingPitchRange: class { constructor(heading = 0, pitch = 0, range = 0) { Object.assign(this, {heading, pitch, range}); } },
  Matrix4: {IDENTITY}});
// A director on a stand-in camera with a clock turned by hand (milliseconds, as performance.now gives them).
function director({reduced = false, stage = DESK, camera = new EngineCamera().home()} = {}) {
  const clock = {ms: 1000};
  const still = {on: reduced};
  const made = new OdtScenarioCamera(engine(), {camera}, {now: () => clock.ms, reduced: () => still.on});
  made.setBox(stage);
  return {made, camera, clock, still};
}
const WIDE = {centre: CENTRE, subject: null, shot: 'wide'};
const NEAR_A = {centre: CENTRE, subject: AT.A, shot: 'near'};
const lastLook = camera => camera.looks.at(-1);

test('the view is the one of the specification, and nothing of it can be changed', () => {
  assert.deepEqual(VIEW, {heading_deg: 0, pitch_deg: -58, aim_height_m: 450e3, lean: 0.35, scale_km_px: {wide: 2.64, near: 2.31},
    formation_km: {width: 330, height: 700}, pad_px: {wide: {x: 330, y: 150}, narrow: {x: 150, y: 48}}, range_km: {min: 1800, max: 6000},
    ease_s: {take: 1.2, enter: 2.4}, tan_half_fov: Math.tan(Math.PI / 6)});
  for (const part of [VIEW, VIEW.scale_km_px, VIEW.formation_km, VIEW.pad_px, VIEW.pad_px.wide, VIEW.pad_px.narrow, VIEW.range_km, VIEW.ease_s])
    assert.ok(Object.isFrozen(part));
});

test('the range comes from the scale of the shot: the same kilometres a pixel on every desk', () => {
  for (const [name, stage, wide, close] of [['1400 x 800', DESK, 3200.8, 2800.7], ['1920 x 960', WIDE_DESK, 4389.7, 3841.0], ['1024 x 716', SMALL, 2341.2, 2048.5]]) {
    near(rangeFor('wide', stage) / 1000, wide, 1, `${name} wide, km`);
    near(rangeFor('near', stage) / 1000, close, 1, `${name} near, km`);
  }
  // The second dock takes room at the side only; the height still decides, so the range stays.
  near(rangeFor('wide', box(1400, 800, {left: 348, right: 348, top: 52, bottom: 132})) / 1000, 3200.8, 1, 'both docks');
  near(rangeFor('wide', BARE) / 1000, 3200.8, 1, 'nothing covering the stage');
  // Scale times half the longer side over the tangent of half the field: 2.64 km a pixel on 1400 px.
  near(rangeFor('wide', DESK), 2.64e3 * 700 / Math.tan(Math.PI / 6), 1e-6, 'the rule itself');
});

test('a phone held upright is held at the nearest range, and one on its side backs off until the formation fits', () => {
  assert.equal(rangeFor('wide', PHONE), 1800e3);
  assert.equal(rangeFor('near', PHONE), 1800e3);
  near(rangeFor('wide', PHONE_SIDE) / 1000, 4336.0, 1, 'phone on its side, wide');
  near(rangeFor('near', PHONE_SIDE) / 1000, 4336.0, 1, 'phone on its side, near');
  // 700 km of formation in the 118 px that are left of 338 after the bar, the player and the narrow padding.
  near(rangeFor('wide', PHONE_SIDE), 700 / 118 * 422 / Math.tan(Math.PI / 6) * 1000, 1e-6, 'the fit rule');
  // Never farther than the farthest range, whatever the stage.
  assert.equal(rangeFor('wide', box(3000, 200, {top: 52, bottom: 120}, true)), 6000e3);
  // A shot it does not know is taken as the wide one; a box without a size as the desk.
  assert.equal(rangeFor('other', DESK), rangeFor('wide', DESK));
  assert.equal(rangeFor('wide', {}), rangeFor('wide', BARE));
});

test('the aim is the middle of the formation at the aim height, and a near shot leans 35 % toward its subject', () => {
  const wide = aimFor(CENTRE, null, 'wide');
  nearPoint(wide, [-3325407.6, 4382131.8, 4045001.8], 5, 'wide aim');
  near(size(wide), 6828137, 1e-3, 'radius of the aim');
  const close = aimFor(CENTRE, AT.A, 'near');
  nearPoint(close, [-3350739.4, 4453772.8, 3944605.0], 5, 'near aim, subject A');
  near(size(close), 6828137, 1e-3, 'radius of the near aim');
  nearPoint(aimFor(CENTRE, [(AT.D[0] - 3116453.5) / 2, (AT.D[1] + 4082055.0) / 2, (AT.D[2] + 3782218.4) / 2], 'near'), [-3313066.8, 4344103.9, 4095827.7], 5,
    'near aim, subject between D and the station');
  // A wide shot has no subject even when one is handed in, and a near shot without one is the middle.
  assert.deepEqual(aimFor(CENTRE, AT.A, 'wide'), wide);
  assert.deepEqual(aimFor(CENTRE, null, 'near'), wide);
  // The inputs are left as they were.
  assert.deepEqual(CENTRE, [-3346577.4, 4410028.8, 4070752.6]);
});

test('the aim is shifted into the free part of the stage and keeps its height', () => {
  const wide = aimFor(CENTRE, null, 'wide'), range = rangeFor('wide', DESK);
  nearPoint(shiftAim(wide, range, BARE), wide, 1e-6, 'no insets, no shift');
  const shifted = shiftAim(wide, range, DESK);
  near(gap(shifted, wide) / 1000, 475.07, 0.5, 'shift with the desk insets, km');
  near(size(shifted), size(wide), 1e-3, 'radius after the shift');
  nearPoint(shifted, [-2996802.2, 4707159.2, 3935134.5], 5, 'shifted aim');
  // A dock on the left moves the aim west (the picture moves right), the player at the foot moves it north (the picture moves up).
  const {east, north} = frameAt(wide);
  assert.ok(dot(add(shiftAim(wide, range, box(1400, 800, {left: 348})), wide, -1), east) < -100e3);
  assert.ok(dot(add(shiftAim(wide, range, box(1400, 800, {bottom: 132})), wide, -1), north) < -50e3);
  // Equal insets on both sides cancel.
  nearPoint(shiftAim(wide, range, box(1400, 800, {left: 300, right: 300, top: 80, bottom: 80})), wide, 1e-6, 'equal insets');
});

// The pose seen through a pinhole camera of the engine's 60 degree field on the longer side.
function onScreen(pose, stage, point) {
  const up = unit(pose.aim), east = unit(cross([0, 0, 1], up)), north = cross(up, east);
  const eye = add(add(pose.aim, north, -pose.range * Math.cos(pose.pitch)), up, -pose.range * Math.sin(pose.pitch));
  const sight = unit(add(pose.aim, eye, -1)), right = unit(cross(sight, up)), above = cross(right, sight);
  const ray = add(point, eye, -1), depth = dot(ray, sight), half = Math.tan(Math.PI / 6), longer = Math.max(stage.width, stage.height);
  return [stage.width / 2 + dot(ray, right) / depth / half * longer / 2, stage.height / 2 - dot(ray, above) / depth / half * longer / 2];
}

test('the wide pose puts the formation where the specification drew it, in the middle of the free part', () => {
  const pose = targetPose(CENTRE, null, 'wide', DESK);
  assert.equal(pose.heading, 0);
  near(pose.pitch, -58 * RAD, 1e-12, 'pitch');
  near(pose.range / 1000, 3200.8, 1, 'range');
  assert.deepEqual(pose.aim, shiftAim(aimFor(CENTRE, null, 'wide'), pose.range, DESK));
  // Left dock open on 1400 x 800: A (860, 464), B (810, 298), C (934, 399), D (875, 248).
  for (const [id, x, y] of [['A', 860, 464], ['B', 810, 298], ['C', 934, 399], ['D', 875, 248]]) {
    const [sx, sy] = onScreen(pose, DESK, AT[id]);
    near(sx, x, 2, `${id} x`);
    near(sy, y, 2, `${id} y`);
  }
  // Plane 1 on the left, plane 2 on the right, the flight up the screen, and the whole of it between the dock and the edge.
  const screen = Object.fromEntries(Object.keys(AT).map(id => [id, onScreen(pose, DESK, AT[id])]));
  assert.ok(screen.A[0] < screen.C[0] && screen.B[0] < screen.D[0] && screen.B[1] < screen.A[1] && screen.D[1] < screen.C[1]);
  for (const [x, y] of Object.values(screen)) assert.ok(x > 348 && x < 1400 && y > 52 && y < 800 - 132);
  // The middle of the formation stands near the middle of the free part, (874, 360).
  const [mx, my] = onScreen(pose, DESK, CENTRE);
  near(mx, 874, 12, 'middle x');
  near(my, 360, 12, 'middle y');
});

test('the near pose stands closer and leans toward the acting satellite', () => {
  const wide = targetPose(CENTRE, null, 'wide', DESK), close = targetPose(CENTRE, AT.A, 'near', DESK);
  near(close.range / 1000, 2800.7, 1, 'range');
  assert.ok(close.range < wide.range);
  // A is nearer the middle of the free part in the near shot than the formation's own middle would put it
  // (about 72 px against 122 px on this desk).
  const free = [874, 360], plain = targetPose(CENTRE, null, 'near', DESK);
  const off = point => Math.hypot(point[0] - free[0], point[1] - free[1]);
  const leaning = off(onScreen(close, DESK, AT.A)), centred = off(onScreen(plain, DESK, AT.A));
  assert.ok(leaning < centred - 30, `A stands ${leaning} px from the middle leaning, ${centred} px without`);
});

test('the ease is slow at both ends and clamped', () => {
  assert.deepEqual([easeInOut(0), easeInOut(1), easeInOut(0.5), easeInOut(-3), easeInOut(7)], [0, 1, 0.5, 0, 1]);
  assert.equal(easeInOut(0.25), 0.15625);
  assert.equal(easeInOut(0.75), 0.84375);
  assert.equal(easeInOut(NaN), 0);
});

test('a blend starts at one pose, ends at the other, and goes by the logarithm of the range', () => {
  const from = {aim: [0, AIM_RADIUS_M, 0], heading: 350 * RAD, pitch: -90 * RAD, range: 24000e3};
  const to = targetPose(CENTRE, null, 'wide', DESK);
  assert.deepEqual(blendPose(from, to, 0), from);
  assert.deepEqual(blendPose(from, to, 1), to);
  assert.notEqual(blendPose(from, to, 0).aim, from.aim, 'a pose of its own, not the one handed in');
  const half = blendPose(from, to, 0.5);
  near(half.range, Math.sqrt(from.range * to.range), 1e-3, 'the range half way is the geometric mean');
  assert.ok(half.range < (from.range + to.range) / 2);
  near(half.pitch, (from.pitch + to.pitch) / 2, 1e-12, 'the pitch goes evenly');
  // The heading turns the short way: from 350 degrees to 0 is ten degrees forward, not 350 back.
  near(half.heading, 355 * RAD, 1e-12, 'heading half way');
  near(blendPose({...from, heading: 10 * RAD}, {...to, heading: 350 * RAD}, 0.5).heading, 0, 1e-12, 'and the other way round');
  // The aim turns round the Earth's centre: half way it is at half the angle, and the height changes evenly.
  const angle = Math.acos(dot(unit(from.aim), unit(to.aim)));
  near(Math.acos(dot(unit(from.aim), unit(half.aim))), angle / 2, 1e-9, 'half the angle');
  near(size(half.aim), (size(from.aim) + size(to.aim)) / 2, 1e-3, 'radius half way');
  const low = {...from, aim: unit(from.aim).map(x => x * EARTH_M)};
  near(size(blendPose(low, to, 0.25).aim), EARTH_M + 0.25 * 450e3, 1e-3, 'the height changes evenly');
  // Two poses with the same aim blend without losing it.
  nearPoint(blendPose(to, {...to, range: 2 * to.range}, 0.3).aim, to.aim, 1e-6, 'same aim');
});

test('nothing is written until the director takes the camera, and then lookAt comes before the camera is set free', () => {
  const {made, camera} = director();
  assert.equal(made.following, false);
  assert.equal(made.update(WIDE), false);
  assert.deepEqual(camera.calls, []);
  made.take();
  assert.equal(made.following, true);
  made.update(WIDE);
  assert.deepEqual(camera.calls.map(call => call.name), ['lookAt', 'lookAtTransform']);
  assert.equal(camera.calls[1].matrix, IDENTITY);
});

test('the entrance eases 2.4 s from the whole Earth, by the hand clock', () => {
  const {made, camera, clock} = director();
  const home = list(camera.positionWC), target = targetPose(CENTRE, null, 'wide', DESK);
  made.take();
  assert.equal(made.update(WIDE), true, 'the move has begun');
  // The first pose written is the camera where it stood: 23,550 km over the point under it, straight down.
  const first = lastLook(camera);
  near(first.range / 1000, 24000 - 450, 1, 'range at the start, km');
  assert.ok(first.pitch < -89 * RAD);
  assert.ok(gap(list(camera.positionWC), home) < 60e3, 'the camera has not jumped');
  clock.ms += 1200;
  assert.equal(made.update(WIDE), true, 'half way');
  near(lastLook(camera).range, Math.sqrt(first.range * target.range), 1, 'half way the range is the geometric mean');
  clock.ms += 1199;
  assert.equal(made.update(WIDE), true, 'a millisecond before the end');
  clock.ms += 1;
  assert.equal(made.update(WIDE), false, 'arrived at 2.4 s');
  const last = lastLook(camera);
  assert.deepEqual([last.aim, last.heading, last.pitch, last.range], [target.aim, target.heading, target.pitch, target.range]);
  near(last.range / 1000, 3200.8, 1, 'the wide range');
});

test('a later take eases 1.2 s from where the camera stands, without a jump at the start', () => {
  const {made, camera, clock} = director({reduced: true});
  made.take();
  made.update(WIDE);                                  // with motion reduced: already there
  const settled = lastLook(camera), eye = list(camera.positionWC), sight = list(camera.directionWC);
  // The engine reports the pitch at the camera, about ten degrees steeper than the pose it was given at the aim.
  assert.ok(camera.pitch < settled.pitch - 5 * RAD, 'the camera\'s own pitch is not the pose\'s pitch');
  made.release();
  assert.equal(made.following, false);
  const moved = director({camera});                   // the same camera under a director that eases
  moved.made.take();                                  // a first take of this director: say the seconds of a later one
  moved.made.release();
  moved.made.take({seconds: VIEW.ease_s.take});
  camera.calls.length = 0;
  assert.equal(moved.made.update(NEAR_A), true);
  // The pose it starts from, read back from the camera, is the pose that put the camera there.
  const start = lastLook(camera);
  nearPoint(start.aim, settled.aim, 0.01, 'aim read back');
  near(start.heading, settled.heading, 1e-9, 'heading read back');
  near(start.pitch, settled.pitch, 1e-9, 'pitch read back');
  near(start.range, settled.range, 0.01, 'range read back');
  assert.ok(gap(list(camera.positionWC), eye) < 0.05, 'the camera stands where it stood');
  assert.ok(gap(list(camera.directionWC), sight) < 1e-8, 'and looks where it looked');
  moved.clock.ms += 1199;
  assert.equal(moved.made.update(NEAR_A), true);
  moved.clock.ms += 1;
  assert.equal(moved.made.update(NEAR_A), false, 'arrived at 1.2 s');
  near(lastLook(camera).range / 1000, 2800.7, 1, 'the near range');
});

test('the first take is the entrance and every later one the ordinary move', () => {
  const {made, camera, clock} = director();
  made.take();
  made.update(WIDE);
  clock.ms += 2400;
  assert.equal(made.update(WIDE), false);
  made.release();
  camera.home();                                      // the person pulled back to the whole Earth
  made.take();
  assert.equal(made.update(WIDE), true);
  clock.ms += 1199;
  assert.equal(made.update(WIDE), true);
  clock.ms += 1;
  assert.equal(made.update(WIDE), false, 'the second take is over after 1.2 s');
  // Two takes before the first tick are still the entrance.
  const again = director();
  again.made.take();
  again.made.take();
  again.made.update(WIDE);
  again.clock.ms += 1300;
  assert.equal(again.made.update(WIDE), true, 'still easing after 1.3 s');
  again.clock.ms += 1100;
  assert.equal(again.made.update(WIDE), false);
});

test('release stops a move at once and the camera is the person\'s until the next take', () => {
  const {made, camera, clock} = director();
  made.take();
  made.update(WIDE);
  clock.ms += 600;
  assert.equal(made.update(WIDE), true);
  const written = camera.calls.length;
  made.release();
  assert.equal(made.following, false);
  clock.ms += 100;
  assert.equal(made.update(WIDE), false);
  clock.ms += 5000;
  assert.equal(made.update(NEAR_A), false);
  assert.equal(camera.calls.length, written, 'nothing more was written');
});

test('with motion reduced every move is a cut', () => {
  const {made, camera, clock, still} = director({reduced: true});
  const target = targetPose(CENTRE, null, 'wide', DESK);
  made.take();
  assert.equal(made.update(WIDE), false);
  assert.equal(camera.looks.length, 1);
  assert.deepEqual(lastLook(camera).aim, target.aim);
  assert.equal(lastLook(camera).range, target.range);
  // A change of shot too.
  assert.equal(made.update(NEAR_A), false);
  near(lastLook(camera).range / 1000, 2800.7, 1, 'cut to the near range');
  // Motion reduced while a move runs: the move ends on that tick.
  still.on = false;
  assert.equal(made.update(WIDE), true);
  clock.ms += 300;
  still.on = true;
  assert.equal(made.update(WIDE), false);
  assert.equal(lastLook(camera).range, target.range);
});

test('a pose that has not changed is not written twice, and a formation that moves is followed without easing', () => {
  const {made, camera} = director({reduced: true});
  made.take();
  made.update(WIDE);
  const written = camera.calls.length;
  assert.equal(made.update(WIDE), false);
  assert.equal(made.update({...WIDE}), false);
  assert.equal(camera.calls.length, written, 'a still page writes nothing');
  // One second of flight later (about 7 km): the new pose is written at once.
  const later = CENTRE.map((x, i) => x + [-3000, -2000, 6000][i]);
  assert.equal(made.update({centre: later, subject: null, shot: 'wide'}), false);
  assert.equal(camera.calls.length, written + 2);
  assert.deepEqual(lastLook(camera).aim, targetPose(later, null, 'wide', DESK).aim);
});

test('a change of shot, a new subject and a changed stage each ease 1.2 s from the pose last written', () => {
  const {made, camera, clock} = director();
  made.take({seconds: 0});                            // no entrance: straight to the wide pose
  assert.equal(made.update(WIDE), false);
  const wide = lastLook(camera);
  // wide to near
  assert.equal(made.update(NEAR_A), true);
  assert.equal(lastLook(camera), wide, 'the move starts from the pose that stands, so nothing is written yet');
  clock.ms += 600;
  assert.equal(made.update(NEAR_A), true);
  const half = lastLook(camera), close = targetPose(CENTRE, AT.A, 'near', DESK);
  near(half.range, Math.sqrt(wide.range * close.range), 1, 'half way between the two ranges');
  clock.ms += 600;
  assert.equal(made.update(NEAR_A), false);
  assert.deepEqual(lastLook(camera).aim, close.aim);
  // The subject drifts a few kilometres a tick: followed, not eased.
  const drift = AT.A.map((x, i) => x + [2000, 1000, -3000][i]);
  assert.equal(made.update({centre: CENTRE, subject: drift, shot: 'near'}), false);
  // Another subject (D is 600 km from A): eased.
  assert.equal(made.update({centre: CENTRE, subject: AT.D, shot: 'near'}), true);
  clock.ms += 1200;
  assert.equal(made.update({centre: CENTRE, subject: AT.D, shot: 'near'}), false);
  assert.deepEqual(lastLook(camera).aim, targetPose(CENTRE, AT.D, 'near', DESK).aim);
  // A panel opens: the free part of the stage changes.
  made.setBox(box(1400, 800, {left: 348, right: 348, top: 52, bottom: 132}));
  assert.equal(made.update({centre: CENTRE, subject: AT.D, shot: 'near'}), true);
  clock.ms += 1200;
  assert.equal(made.update({centre: CENTRE, subject: AT.D, shot: 'near'}), false);
  // The same box told again changes nothing, and a box without a size is not taken.
  made.setBox(box(1400, 800, {left: 348, right: 348, top: 52, bottom: 132}));
  made.setBox({width: 0, height: 0});
  made.setBox(null);
  const written = camera.calls.length;
  assert.equal(made.update({centre: CENTRE, subject: AT.D, shot: 'near'}), false);
  assert.equal(camera.calls.length, written);
});

test('positions may come as arrays or as the engine\'s vectors, and a tick without a formation writes nothing', () => {
  const {made, camera} = director({reduced: true});
  made.take();
  made.update({centre: vector(CENTRE), subject: vector(AT.A), shot: 'near'});
  assert.deepEqual(lastLook(camera).aim, targetPose(CENTRE, AT.A, 'near', DESK).aim);
  const written = camera.calls.length;
  assert.equal(made.update({centre: null, shot: 'wide'}), false);
  assert.equal(made.update({centre: [NaN, 0, 0], shot: 'wide'}), false);
  assert.equal(made.update(), false);
  assert.equal(camera.calls.length, written);
});

test('a camera that cannot say where it stands is put on the pose at once', () => {
  const calls = [];
  const bare = {lookAt: (aim, offset) => calls.push(['lookAt', offset.range]), lookAtTransform: () => calls.push(['free'])};
  const made = new OdtScenarioCamera(engine(), {scene: {camera: bare}}, {now: () => 0});
  made.take();
  assert.equal(made.update(WIDE), false);
  assert.deepEqual(calls.map(call => call[0]), ['lookAt', 'free']);
  // No box was told: the canvas has no size here, so the desk is taken.
  assert.equal(calls[0][1], rangeFor('wide', BARE));
});

test('a camera inside the aim height is read without an aim on the far side of the Earth', () => {
  const camera = new EngineCamera();
  // 300 km over Korea, looking down and north.
  const up = unit(CENTRE), eye = up.map(x => x * (EARTH_M + 300e3)), north = frameAt(eye).north;
  camera.stand(eye, add(up.map(x => -x), north, 0.6));
  const {made} = director({camera});
  made.take();
  assert.equal(made.update(WIDE), true);
  const start = lastLook(camera);
  assert.ok(start.range < 400e3, `the aim is just ahead of the camera, ${start.range} m`);
  assert.ok(size(start.aim) > EARTH_M && size(start.aim) < EARTH_M + 300e3);
  assert.ok(gap(list(camera.positionWC), eye) < 1, 'the camera stands where it stood');
});

test('after destroy nothing is written and the camera cannot be taken again', () => {
  const {made, camera} = director({reduced: true});
  made.take();
  made.update(WIDE);
  const written = camera.calls.length;
  made.destroy();
  assert.equal(made.following, false);
  made.take();
  assert.equal(made.following, false);
  assert.equal(made.update(NEAR_A), false);
  assert.equal(camera.calls.length, written);
  assert.doesNotThrow(() => made.destroy());
});

test('the module stands alone: no import, no page, no clock of its own, no flight', () => {
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /\bimport\(/);
  assert.doesNotMatch(source, /\b(?:document|window|localStorage|sessionStorage)\b/);
  assert.doesNotMatch(source, /requestAnimationFrame|setInterval|setTimeout|fetch\(/);
  assert.doesNotMatch(source, /flyTo|targetFrameRate/);
  assert.match(source, /const EARTH_RADIUS_M = 6378137;/);
  assert.match(source, /camera\.lookAt\(new C\.Cartesian3\([^;]+new C\.HeadingPitchRange\([^;]+\);\s+camera\.lookAtTransform\(C\.Matrix4\.IDENTITY\);/);
  assert.equal(source.includes('\u00b7'), false, 'no middle dot');
  assert.equal(source.includes('\r'), false, 'LF line endings');
  assert.notEqual(source.charCodeAt(0), 0xfeff, 'no BOM');
});

// The follow camera's two ways of riding (chase_follow.js): free, and held to the aircraft's heading on a spring arm
// with the aircraft in the lower middle of the picture (2026-12-16 user request).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {CHASE, ChaseFollow, FOLLOW_STYLE_KEY, FOLLOW_STYLES, HeadingSpring, SIDE_DEG, bearingOf, carryOffset, drawnHeading, elevationOf,
  followStyle, lookLift, turnOffset, uncoveredBelow} from '../../../visualization/web/chase_follow.js';
import {CameraGlide} from '../../../visualization/web/camera_glide.js';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {AircraftDashboard} from '../../../platform/web/aircraft_dashboard.js';
import {ChaseOrbit, readChaseWay, saveChaseWay} from '../../../visualization/web/drone_view_angle.js';

const radians = degrees => degrees * Math.PI / 180;
const wrap = degrees => degrees - 360 * Math.round(degrees / 360);
const angle = (a, b) => Math.acos((a.x * b.x + a.y * b.y + a.z * b.z) / (Math.hypot(a.x, a.y, a.z) * Math.hypot(b.x, b.y, b.z))) * 180 / Math.PI;

// A flat world where the frame the camera rides in has the world's own axes: the camera stands at the look point plus
// its offset, and the frame it rides in is the look point the last step returned (as Cesium's lookAt leaves it).
function rig({style = 'heading', heading = 0, offset = {x: 0, y: -300, z: 80}, fovy = radians(40), height = 900} = {}) {
  const chase = new ChaseFollow();
  chase.setStyle(style);
  const at = {x: 1000, y: 2000, z: 120};
  const r = {chase, at, heading, offset: {...offset}, origin: {...at}, aim: {...at}, now: 0, fovy, height};
  r.frame = ({dt = 1000 / 60, key = 'UAM7', hold = false} = {}) => {
    r.now += dt;
    r.move = chase.step({offset: r.offset, origin: r.origin, anchor: r.at, up: {x: 0, y: 0, z: 1}, heading: r.heading, now: r.now,
      key, fovy: r.fovy, height: r.height, hold});
    r.aim = {...r.move.aim}; r.origin = {...r.move.aim};
    return r.move;
  };
  r.camera = () => ({x: r.aim.x + r.offset.x, y: r.aim.y + r.offset.y, z: r.aim.z + r.offset.z});
  r.fromAircraft = () => {const c = r.camera(); return {x: c.x - at.x, y: c.y - at.y, z: c.z - at.z};};
  // How far below the middle of the picture the aircraft is, in degrees (negative: above it).
  r.below = () => {
    const c = r.camera(), look = {x: r.aim.x - c.x, y: r.aim.y - c.y, z: r.aim.z - c.z}, toward = {x: at.x - c.x, y: at.y - c.y, z: at.z - c.z};
    return Math.sign(r.aim.z - at.z) * angle(look, toward);
  };
  return r;
}
const run = (r, count, each = () => {}, options) => {for (let k = 0; k < count; k += 1) {each(k); r.frame(options);}};

test('free: the camera keeps its own bearing over the ground and looks at the aircraft itself, exactly as before', () => {
  const r = rig({style: 'free'});
  run(r, 240, k => {r.heading = k;});
  assert.deepEqual(r.offset, {x: 0, y: -300, z: 80});
  assert.deepEqual(r.aim, r.at);
  assert.equal(r.move.turn, 0);
  assert.equal(r.move.to, 0);
  assert.equal(followStyle('anything else'), 'heading', 'a first visit rides with the aircraft');
  assert.deepEqual(FOLLOW_STYLES, ['heading', 'free']);
  assert.equal(FOLLOW_STYLE_KEY, 'aerodt.camera.followStyle');
});

test('held to the heading: it eases in behind and a little above, then stays behind through a turn', () => {
  const r = rig({heading: 40, offset: {x: 300, y: 0, z: 30}});
  const range = Math.hypot(300, 0, 30);
  const path = [];
  // Half way round the ship: as long as a turn of that size takes, not a swing of a fraction of a second.
  run(r, 145, () => path.push(r.fromAircraft()));
  const c = r.fromAircraft();
  assert.ok(Math.abs(wrap(bearingOf(c) - 220)) < 1e-6, `behind an aircraft heading 40°: ${bearingOf(c)}`);
  assert.ok(Math.abs(elevationOf(c) - CHASE.elevation_deg) < 1e-6);
  assert.ok(Math.abs(Math.hypot(c.x, c.y, c.z) - range) < 1e-6, 'at the distance the operator had');
  const steps = path.slice(1).map((p, i) => angle(p, path[i]));
  assert.ok(Math.max(...steps) < 1.5 && steps[0] < steps[20] / 5, `eased in, not cut: ${Math.max(...steps).toFixed(2)}° a frame at most`);
  // A steady 10°/s turn: still behind, a few degrees late; when it stops, the camera arrives without overshooting.
  run(r, 180, () => {r.heading += 10 / 60;});
  const late = wrap(r.heading + 180 - bearingOf(r.fromAircraft()));
  assert.ok(late > 3.5 && late < 6, `a 10°/s turn is followed about 5° late: ${late.toFixed(2)}`);
  const after = [];
  run(r, 150, () => after.push(wrap(bearingOf(r.fromAircraft()) - (r.heading + 180))));
  assert.ok(after.every(value => value <= 1e-9), 'never swings past behind');
  assert.ok(Math.abs(after.at(-1)) < .05);
  assert.ok(Math.abs(Math.hypot(...Object.values(r.fromAircraft())) - range) < 1e-6, 'and keeps its distance');
});

test('the spring arm keeps a flown aircraft\'s yaw ripple off the picture', () => {
  const r = rig({heading: 90});
  run(r, 120);
  const bearings = [];
  run(r, 300, k => {r.heading = 90 + 2 * Math.sin(2 * Math.PI * 2 * k / 60); if (k >= 120) bearings.push(bearingOf(r.fromAircraft()));});
  const swing = (Math.max(...bearings) - Math.min(...bearings)) / 2;
  assert.ok(swing < .3, `±2° at 2 Hz is kept to ±${swing.toFixed(2)}°`);
  // Through north the short way round, and the same at any frame rate.
  const turn = hz => {
    const spring = new HeadingSpring();
    let value = spring.update(350, 0);
    for (let k = 1; k <= hz; k += 1) value = spring.update(350 + 20 * k / hz, k * 1000 / hz);
    for (let k = 1; k <= hz; k += 1) value = spring.update(10, 1000 + k * 1000 / hz);
    return value;
  };
  for (const hz of [24, 60, 120]) assert.ok(Math.abs(turn(hz) - turn(60)) < .4 && turn(hz) > 360 && turn(hz) < 370.5, `${hz} Hz: ${turn(hz)}`);
});

test('the aircraft sits in the lower middle of what the panels leave open', () => {
  const r = rig({heading: 0});
  run(r, 90);
  const wanted = Math.atan(CHASE.below * Math.tan(r.fovy / 2)) * 180 / Math.PI;
  assert.ok(Math.abs(r.below() - wanted) < .05, `${r.below().toFixed(3)}° below the middle, wanted ${wanted.toFixed(3)}°`);
  // A summary strip over the bottom 260 px of an 844 px phone: two thirds of the way down what is left.
  const share = uncoveredBelow(844, 0, 260);
  assert.ok(Math.abs(844 / 2 * (1 + share) / (844 - 260) - 2 / 3) < 1e-9);
  assert.equal(uncoveredBelow(844, 0, 0), CHASE.below);
  assert.equal(uncoveredBelow(844, 0, 800), CHASE.below, 'almost nothing open: the whole picture');
  r.chase.cover.bottom = 260; r.height = 844;
  run(r, 90);
  const expected = Math.atan(share * Math.tan(r.fovy / 2)) * 180 / Math.PI;
  assert.ok(Math.abs(r.below() - expected) < .05, `${r.below().toFixed(3)}°, wanted ${expected.toFixed(3)}°`);
  // Looking steeply down there is no lower middle to keep.
  assert.equal(lookLift({x: 0, y: -10, z: 100}, radians(40)), 0);
  assert.ok(lookLift({x: 0, y: -100, z: 20}, radians(40)) > 0 && lookLift({x: 0, y: -100, z: 20}, radians(40), -.2) < 0);
});

test('the look point rises and settles back without moving the camera', () => {
  const r = rig({heading: 0, offset: {x: 0, y: -300, z: 80}});
  run(r, 90);
  const lifted = r.move.to;
  assert.ok(lifted > 10, `the look point stands above the aircraft: ${lifted}`);
  r.chase.setStyle('free');
  const held = r.camera(), lifts = [];
  run(r, 180, () => {
    const c = r.camera();
    assert.ok(Math.hypot(c.x - held.x, c.y - held.y, c.z - held.z) < 1e-9, 'the camera stays where it is');
    lifts.push(r.move.to);
  });
  assert.ok(lifts.every((value, i) => i === 0 || value <= lifts[i - 1]) && lifts.at(-1) === 0, 'the look point settles back on the aircraft');
  assert.deepEqual(r.aim, r.at);
  r.heading = 60;
  run(r, 30);
  assert.equal(r.move.turn, 0, 'free again: the aircraft turns under the camera');
});

test('a hand stops the easing; another frame, a hold or a new aircraft each start where they should', () => {
  const r = rig({heading: 0, offset: {x: 300, y: 0, z: 30}});
  run(r, 15);
  r.chase.handTaken();
  run(r, 2);
  const kept = wrap(bearingOf(r.fromAircraft()) - 180);
  run(r, 60);
  assert.ok(Math.abs(wrap(bearingOf(r.fromAircraft()) - 180) - kept) < 1e-6 && Math.abs(kept) > 20, 'left where the hand took it');
  r.heading = 30;
  run(r, 240);
  assert.ok(Math.abs(wrap(bearingOf(r.fromAircraft()) - 210) - kept) < .01, 'and kept relative to the aircraft through a turn');
  // 기본: back behind.
  assert.equal(r.chase.settleBehind(), true);
  run(r, 160);
  assert.ok(Math.abs(wrap(bearingOf(r.fromAircraft()) - 210)) < 1e-3, 'behind the heading the camera turns with');
  // Something else moving the camera (the pull back out of the cockpit) holds it free, the camera where it stands.
  const before = r.camera();
  r.frame({hold: true});
  const c = r.camera();
  assert.ok(Math.hypot(c.x - before.x, c.y - before.y, c.z - before.z) < 1e-6 && r.move.to === 0);
  assert.deepEqual(r.aim, r.at);
  // Another frame set by someone else: the lift is not counted twice.
  assert.equal(r.chase.liftAt({x: 0, y: 0, z: 0}), 0);
  run(r, 30);
  assert.equal(r.chase.liftAt(r.origin), r.chase.lift);
  // A new aircraft eases in behind it.
  r.offset = {x: 0, y: 300, z: 40};
  run(r, 165, () => {}, {key: 'UAM8'});
  assert.ok(Math.abs(wrap(bearingOf(r.fromAircraft()) - 210)) < 1e-6);
  // Free does not ease anything in.
  const free = rig({style: 'free', offset: {x: 300, y: 0, z: 30}});
  run(free, 60);
  assert.deepEqual(free.offset, {x: 300, y: 0, z: 30});
});

test('the glide carries the poses a hand has queued round with the aircraft', () => {
  const glide = new CameraGlide({now: () => glide.clock});
  glide.clock = 0;
  const camera = {position: {x: 0, y: -300, z: 50}, direction: {x: 0, y: 1, z: 0}, up: {x: 0, y: 0, z: 1}, right: {x: 1, y: 0, z: 0}, transform: 'anchor',
    lookAtTransform(_transform, offset) {Object.assign(this.position, {x: offset.x, y: offset.y, z: offset.z});}};
  glide.apply(camera, {anchored: true});
  glide.restore(camera);
  const turned = turnOffset({x: 0, y: -300, z: 50}, 20);                            // a hand turns the view 20°
  Object.assign(camera.position, turned);
  glide.clock += 30; glide.apply(camera, {anchored: true, steering: true});
  const lagBefore = glide.goal.bearing - glide.shown.bearing;
  assert.ok(glide.gliding && Math.abs(lagBefore) > 1e-3);
  const move = {turn: 35, from: 0, to: 12};
  glide.carry(p => carryOffset(p, move));
  assert.ok(Math.abs(glide.goal.bearing - glide.shown.bearing - lagBefore) < 1e-9, 'what the hand queued is kept');
  const goal = carryOffset([turned.x, turned.y, turned.z], move);
  assert.ok(Math.hypot(glide.goal.p[0] - goal[0], glide.goal.p[1] - goal[1], glide.goal.p[2] - goal[2]) < 1e-9);
  assert.ok(Math.abs(goal[2] - (50 - 12)) < 1e-9);
});

test('the heading followed is the one the aircraft is drawn with', () => {
  const scene = {manualSample: item => item.manual ?? null, samples: {heading: id => (id === 'a' ? 123 : NaN)}};
  assert.equal(drawnHeading(scene, {manual: {heading_deg: 7}, entity: {entity_id: 'a', orientation_source: 'attitude'}}, 0), 7);
  assert.equal(drawnHeading(scene, {entity: {entity_id: 'a', orientation_source: 'attitude'}}, 0), 123);
  assert.equal(drawnHeading(scene, {entity: {entity_id: 'b', orientation_source: 'ground_track', heading_deg: 45}}, 0), 45);
  assert.ok(Number.isNaN(drawnHeading(scene, {entity: {entity_id: 'a', orientation_source: 'none', heading_deg: 45}}, 0)));
});

test('the summary strip offers the two under 추적 for UAM aircraft, and a choice follows', () => {
  const document = {...fakeDocument, body: new FakeElement('body')};
  const chosen = [];
  let style = 'free';
  const dashboard = new AircraftDashboard({document, supportsCamera: () => false, cockpitReady: () => true, following: () => false,
    followStyle: entity => entity.kind === 'uam' ? style : null, actions: {followStyle: value => {chosen.push(value); style = value;}}});
  dashboard.show({entity_id: 'scenario:UAM7', name: 'UAM7', source: 'scenario', kind: 'uam', latitude_deg: 37.5, longitude_deg: 126.9});
  const group = dashboard.followStyles, [heading, free] = group.children;
  assert.equal(group.hidden, false);
  assert.deepEqual(group.children.map(button => button.textContent), ['진행 방향 고정', '자유 시점']);
  assert.equal(free.getAttribute('aria-pressed'), 'true');
  heading.click();
  dashboard.paintFollowStyle();
  assert.deepEqual(chosen, ['heading']);
  assert.equal(heading.getAttribute('aria-pressed'), 'true');
  assert.equal(free.getAttribute('aria-pressed'), 'false');
  const menu = dashboard.menus[0].children.at(-1).children;
  assert.ok(menu.indexOf(group) === menu.indexOf(dashboard.buttons.follow) + 1, 'right under 추적');
  dashboard.show({entity_id: 'adsb:1', name: 'KAL1', kind: 'aircraft', latitude_deg: 37.5, longitude_deg: 126.9});
  assert.equal(group.hidden, true, 'not for aircraft the map does not offer it for');
  dashboard.destroy();
});

test('the map follows with it and the view menu offers it, in noun words', async () => {
  const read = path => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');
  const globe = await read('visualization/web/globe.js');
  assert.equal(globe.match(/camera\.lookAt\([^;]*this\.chaseAim\(/g)?.length, 3, 'the tracked aircraft, the flight being flown and one that was only looked for');
  assert.match(globe, /this\.chase\?\.handTaken\(\)/);
  const page = await read('platform/web/index.html');
  // The two ways, the sides and the angle are in the one menu 시점 (flight_views.js), and nowhere else on the page.
  assert.doesNotMatch(page, /camera-follow|camera-height|camera-orbit/);
  const app = await read('platform/web/app.js');
  assert.match(app, /localStorage\.getItem\(FOLLOW_STYLE_KEY\)/);
  assert.match(app, /globe\.setFollowCover\(top,bottom\)/);
  for (const text of [page, await read('platform/web/aircraft_dashboard.js')]) {
    for (const words of text.match(/(자유 시점|진행 방향 고정)[^<'"]*/g) ?? []) assert.ok(!words.includes('·'), words);
  }
});

test('from the front, a side or the rear quarter it is eased round, at its own height and distance, and stays there', () => {
  for (const style of ['heading', 'free']) for (const side of ['front', 'side', 'rear']) {
    const r = rig({style});
    run(r, 240);
    const before = r.fromAircraft(), height = elevationOf(before), range = Math.hypot(before.x, before.y, before.z);
    r.chase.settleBeside(SIDE_DEG[side]);
    r.frame();
    assert.ok(Math.abs(wrap(bearingOf(r.fromAircraft()) - bearingOf(before))) < 3, 'no cut');
    run(r, 240);
    const now = r.fromAircraft();
    assert.ok(Math.abs(wrap(bearingOf(now) - (r.heading + 180 + SIDE_DEG[side]))) < .1, `${style} ${side}`);
    assert.ok(Math.abs(elevationOf(now) - height) < .1 && Math.abs(Math.hypot(now.x, now.y, now.z) - range) < .1 * range);
  }
});

// The drone room's chase camera keeps to the aircraft the same two ways (drone_view_angle.js ChaseOrbit).
function droneRig(style) {
  const orbit = new ChaseOrbit({span_m: 1.2, clearance_m: .3}, {style});
  const state = {north_m: 40, east_m: -20, altitude_m: 60, heading_deg: 30};
  const r = {orbit, state, now: 0};
  // The eye as this frame draws it (the same time again does not move the spring).
  r.eye = () => orbit.eye(state, r.now);
  r.step = (count = 1, each = () => {}) => {
    const eyes = [];
    for (let k = 0; k < count; k += 1) {each(k); r.now += 1000 / 60; orbit.advance(1 / 60, false); eyes.push(r.eye());}
    return eyes;
  };
  r.from = eye => ({x: eye.east_m - state.east_m, y: eye.north_m - state.north_m, z: eye.up_m - state.altitude_m - .3});
  r.behind = () => wrap(bearingOf(r.from(r.eye())) - (state.heading_deg + 180));
  return r;
}

test('the drone chase held to the heading turns with it on the spring arm, the free one keeps its bearing', () => {
  const held = droneRig('heading');
  held.step(120);
  assert.ok(Math.abs(held.behind()) < 1e-6, 'behind the drone');
  // A 90°/s pirouette for a second: followed late, then caught up without swinging past.
  held.step(60, () => {held.state.heading_deg += 1.5;});
  const late = -held.behind();
  assert.ok(late > 15 && late < 35, `a 90°/s turn is followed ${late.toFixed(1)}° late`);
  const after = held.step(120).map(eye => wrap(bearingOf(held.from(eye)) - (held.state.heading_deg + 180)));
  assert.ok(after.every(value => value <= 1e-9) && Math.abs(after.at(-1)) < .05, 'caught up without swinging past');
  // A 2 Hz ±3° yaw ripple is kept off the picture.
  const bearings = held.step(180, k => {held.state.heading_deg = 120 + 3 * Math.sin(2 * Math.PI * 2 * k / 60);})
    .slice(60).map(eye => bearingOf(held.from(eye)));
  const swing = (Math.max(...bearings) - Math.min(...bearings)) / 2;
  assert.ok(swing < .9, `±3° at 2 Hz is kept to ±${swing.toFixed(2)}°`);
  // Free: the drone turns under a camera that keeps its bearing over the ground.
  const free = droneRig('free');
  free.step(60);
  const before = bearingOf(free.from(free.eye()));
  free.step(120, () => {free.state.heading_deg += 1;});
  assert.ok(Math.abs(wrap(bearingOf(free.from(free.eye())) - before)) < 1e-6);
});

test('the drone chase changes way without a jump, and held to the heading eases in behind, low in the clear band', () => {
  const r = droneRig('free');
  r.step(60);
  r.step(60, () => {r.state.heading_deg += 1;});        // the drone turned 60° under the free camera
  const at = r.from(r.eye());
  r.orbit.setStyle('heading');
  const next = r.from(r.eye());
  assert.ok(Math.hypot(next.x - at.x, next.y - at.y, next.z - at.z) < 1e-6, 'no jump at the change');
  r.step(240);
  assert.ok(Math.abs(r.behind()) < .05, `then behind: ${r.behind()}`);
  // Where the drone sits: a third of the way down from the middle of the clear band.
  const fovy = radians(40);
  for (const cover of [null, {top: 40, bottom: 200}]) {
    r.orbit.frame(fovy, 800, cover);
    const eye = r.step(120).at(-1), look = {x: eye.pivot.east_m - eye.east_m, y: eye.pivot.north_m - eye.north_m, z: eye.pivot.up_m - eye.up_m};
    const toward = {x: r.state.east_m - eye.east_m, y: r.state.north_m - eye.north_m, z: r.state.altitude_m + .3 - eye.up_m};
    const wanted = Math.atan(uncoveredBelow(800, cover?.top, cover?.bottom) * Math.tan(fovy / 2)) * 180 / Math.PI;
    assert.ok(Math.abs(angle(look, toward) - wanted) < .05, `${angle(look, toward).toFixed(3)}° below the look point, wanted ${wanted.toFixed(3)}°`);
  }
  // Back to free: the bearing is held where it is and the drone returns to the middle.
  const held = r.from(r.eye());
  r.orbit.setStyle('free');
  assert.ok(Math.abs(bearingOf(r.from(r.eye())) - bearingOf(held)) < 1e-6);
  r.step(120);
  assert.ok(Math.abs(r.orbit.framed) < 1e-3, `the drone back in the middle: ${r.orbit.framed}`);
});

test('the way is chosen once for every flight: the room reads the map\'s name, and what it kept under its own only once', () => {
  const kept = new Map([['aerodt.drone.chaseStyle', 'free']]);
  const storage = {getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: key => kept.delete(key)};
  assert.equal(readChaseWay(storage), 'free');
  assert.deepEqual([...kept], [[FOLLOW_STYLE_KEY, 'free']], 'handed over to the name both flights have');
  saveChaseWay(storage, 'heading');
  kept.set('aerodt.drone.chaseStyle', 'free');
  assert.equal(readChaseWay(storage), 'heading', 'a choice made since then stands');
  assert.equal(readChaseWay({getItem() {throw new Error('private');}}), 'heading');
  assert.equal(readChaseWay(null), 'heading');
});

test('the drone view menu offers the two under the views', async () => {
  const studio = await readFile(new URL('../../../solutions/aam/flight_simulation/ui/drone_studio.js', import.meta.url), 'utf8');
  assert.match(studio, /viewChoices\(this\.document,[^;]+onWay: id => this\.chooseChaseStyle\(id\)/);
  assert.match(studio, /this\.scene\.chaseOrbit\?\.setStyle\?\.\(this\.chaseStyle\)/);
  const scene = await readFile(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js', import.meta.url), 'utf8');
  assert.match(scene, /this\.chaseOrbit\.eye\(state, time\)/);
});

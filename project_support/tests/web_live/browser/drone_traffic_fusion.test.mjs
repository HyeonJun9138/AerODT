import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {TrafficFusion} from '../../../../digital_twin/visualization/web/traffic_fusion.js';
import {leastCostAssignment} from '../../../../digital_twin/visualization/web/least_cost_assignment.js';
import {StreetPanel} from '../../../../user_application/web/domains/drone/reality_view/street_panel.js';

// The receiver hovers at the origin, 7 m up, facing north: its level frame is then east, up, south.
const HEIGHT = 7, DT = .04;
const pose = time => ({time_s: time, heading_deg: 0, east_m: 0, north_m: 0, height_m: HEIGHT});
// The same scatter in every run.
function scatter(seed) {
  let state = seed >>> 0;
  const unit = () => ((state = (1664525 * state + 1013904223) >>> 0) / 4294967296);
  return (sigma = 1) => sigma * Math.sqrt(-2 * Math.log(unit() + 1e-12)) * Math.cos(2 * Math.PI * unit());
}
// One detection as the six-lens locator answers it: `heading` is the body's compass heading when the detector
// answers an axis, `nose` when it answers which end leads.
function detection(label, east, south, {q = .6, up = 0, heading = null, nose = false, parking = false, weak = false, cam = 4, box = null, strength = .9} = {}) {
  const range = Math.hypot(east, south);
  const crop = {cam, box: box ?? [300 + east, 300 + south, 330 + east, 320 + south], origin: [0, 0, 0], clipped: false, parking, detector: 'wide_rgb',
    axisYaw: heading == null ? null : Math.PI - heading * Math.PI / 180, axisStrength: heading == null ? 0 : strength,
    noseYaw: nose && heading != null ? Math.PI - heading * Math.PI / 180 : null, noseStrength: nose ? strength : 0};
  return {label, q, weak, p: [east, up - HEIGHT, south], range, cameras: new Set([cam]), detectorCrop: crop, detectorCrops: [crop],
    interval_m: [range - 1, range + 1], measurement: {dimensions: {length: 1, width: 1, height: 1}}, positionKind: 'wide_rgb'};
}
const vehicles = rows => rows.filter(row => [2, 11, 12].includes(row.label));
// How deep the bodies of two rows lie in one another on the ground [m]; negative is the clear ground between them.
function lying(a, b) {
  const body = row => {
    const {length, width} = row.dimensions, side = Math.min(length, width), heading = (row.headingDeg ?? 0) * Math.PI / 180;
    return {x: row.world[0], z: row.world[2], fx: Math.sin(heading), fz: -Math.cos(heading), half: row.headingDeg == null ? [side / 2, side / 2] : [length / 2, width / 2]};
  };
  const [p, q] = [body(a), body(b)], reach = (one, ux, uz) => one.half[0] * Math.abs(ux * one.fx + uz * one.fz) + one.half[1] * Math.abs(-ux * one.fz + uz * one.fx);
  let depth = Infinity;
  for (const one of [p, q]) for (const [ux, uz] of [[one.fx, one.fz], [-one.fz, one.fx]]) {
    depth = Math.min(depth, reach(p, ux, uz) + reach(q, ux, uz) - Math.abs((q.x - p.x) * ux + (q.z - p.z) * uz));
  }
  return depth;
}
const turn = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const halfTurn = (a, b) => {const d = turn(a, b); return Math.min(d, 180 - d);};

test('least cost assignment takes the cheapest pairing as a whole and never a forbidden one', () => {
  const pairs = leastCostAssignment([[1, 2, Infinity], [1.1, 9, 3], [Infinity, Infinity, 4]]);
  assert.deepEqual(new Map(pairs), new Map([[0, 1], [1, 0], [2, 2]]));
  assert.deepEqual(leastCostAssignment([[Infinity, Infinity], [Infinity, 2]]), [[1, 1]]);
  assert.deepEqual(leastCostAssignment([]), []);
});

test('a car driving steadily is one object, faces its course and is given its speed', () => {
  const tracker = new TrafficFusion(), noise = scatter(7), ids = new Set();
  let last = null;
  for (let i = 0; i <= 125; i++) {
    const time = i * DT, south = 30 - 6 * time;
    const rows = vehicles(tracker.update([detection(2, 4 + noise(.15), south + noise(.4), {heading: 0})], pose(time)));
    if (time > .5) {
      assert.equal(rows.length, 1, `at ${time.toFixed(2)} s the car is drawn ${rows.length} times`);
      ids.add(rows[0].id); last = rows[0];
    }
  }
  assert.equal(ids.size, 1, 'the car changed its identity');
  assert.ok(Math.abs(last.speed - 6) < .7, `speed ${last.speed.toFixed(2)} m/s for a car at 6 m/s`);
  assert.ok(turn(last.headingDeg, 0) < 8, `heading ${last.headingDeg.toFixed(0)} for a car driving north`);
  assert.ok(Math.hypot(last.world[0] - 4, last.world[2] - (30 - 6 * 125 * DT)) < .6, 'the estimate lies off the car');
  assert.equal(last.motion, 'moving');
});

test('a parked car comes to a stand, is drawn despite its low score and does not creep', () => {
  const tracker = new TrafficFusion(), noise = scatter(11);
  let rows = [], before = null, moved = 0;
  for (let i = 0; i <= 200; i++) {
    const time = i * DT;
    // The detections of a parked car wander slowly with the viewpoint.
    const wander = .4 * Math.sin(time / 3);
    rows = vehicles(tracker.update([detection(2, 10 + wander + noise(.25), 12 + noise(.25), {q: .3, parking: true})], pose(time)));
    if (time > 4 && rows.length) {
      if (before) moved = Math.max(moved, Math.hypot(rows[0].world[0] - before[0], rows[0].world[2] - before[2]));
      before = rows[0].world;
    }
  }
  assert.equal(rows.length, 1, 'a parked car with a low score is not drawn');
  assert.equal(rows[0].motion, 'stationary');
  assert.equal(rows[0].speed, 0);
  assert.ok(rows[0].displayAlpha > .9);
  assert.ok(moved < .02, `a standing car moved ${(100 * moved).toFixed(1)} cm between exposures`);
  assert.ok(Math.hypot(rows[0].world[0] - 10, rows[0].world[2] - 12) < .7);
});

test('a low score alone, without the parked answer, is not drawn', () => {
  const tracker = new TrafficFusion(), noise = scatter(3);
  let rows = [];
  for (let i = 0; i <= 100; i++) rows = vehicles(tracker.update([detection(2, 10 + noise(.2), 12 + noise(.2), {q: .3})], pose(i * DT)));
  assert.equal(rows.length, 0);
});

test('cars standing side by side stand across their row, whatever axis the detector answers', () => {
  const tracker = new TrafficFusion(), noise = scatter(5);
  let rows = [];
  for (let i = 0; i <= 150; i++) {
    // Three bays three metres apart along the east; the detector answers the row line as the body axis.
    const seen = [0, 1, 2].map(k => detection(2, 6 + 3 * k + noise(.15), 14 + noise(.15), {q: .45, parking: true, heading: 90, strength: .6, box: [100 + 60 * k, 300, 140 + 60 * k, 330]}));
    rows = vehicles(tracker.update(seen, pose(i * DT)));
  }
  assert.equal(rows.length, 3);
  for (const row of rows) assert.ok(halfTurn(row.headingDeg, 0) < 15, `a car in a row of bays lies at ${row.headingDeg.toFixed(0)} degrees`);
});

test('a car that sets off from a stand is the same car and is caught up within a second', () => {
  const tracker = new TrafficFusion(), noise = scatter(9), ids = new Set();
  let error = Infinity;
  for (let i = 0; i <= 175; i++) {
    const time = i * DT, south = time < 4 ? 20 : 20 - 4.5 * (time - 4);
    const rows = vehicles(tracker.update([detection(2, 5 + noise(.12), south + noise(.3), {heading: 0})], pose(time)));
    if (time > 1) {
      assert.equal(rows.length, 1, `at ${time.toFixed(2)} s`);
      ids.add(rows[0].id);
      if (time > 3.5 && time < 4) assert.equal(rows[0].motion, 'stationary');
      if (time >= 5) error = Math.max(error === Infinity ? 0 : error, Math.hypot(rows[0].world[0] - 5, rows[0].world[2] - south));
    }
  }
  assert.equal(ids.size, 1, 'setting off made a new object of the car');
  assert.ok(error < 1.5, `a second after it set off the car is drawn ${error.toFixed(2)} m from itself`);
});

test('answers of a neighbouring class change neither the class nor the identity', () => {
  const tracker = new TrafficFusion(), noise = scatter(13), ids = new Set(), labels = new Set();
  for (let i = 0; i <= 150; i++) {
    const time = i * DT, south = 28 - 5 * time;
    // One answer in five says van.
    const rows = vehicles(tracker.update([detection(i % 5 === 3 ? 11 : 2, -3 + noise(.15), south + noise(.4), {heading: 0})], pose(time)));
    if (time > 1) {assert.equal(rows.length, 1); ids.add(rows[0].id); labels.add(rows[0].label);}
  }
  assert.deepEqual([...labels], [2]);
  assert.equal(ids.size, 1);
});

test('a few missed exposures do not end an object, and one that is gone leaves', () => {
  const tracker = new TrafficFusion(), noise = scatter(17), ids = new Set();
  let rows = [];
  for (let i = 0; i <= 100; i++) {
    const time = i * DT, missed = i >= 50 && i < 53;
    rows = vehicles(tracker.update(missed ? [] : [detection(2, 6 + noise(.1), 25 - 5 * time + noise(.3), {heading: 0})], pose(time)));
    if (time > .5) {assert.equal(rows.length, 1, `at ${time.toFixed(2)} s`); ids.add(rows[0].id);}
  }
  assert.equal(ids.size, 1);
  for (let i = 101; i <= 150; i++) rows = vehicles(tracker.update([], pose(i * DT)));
  assert.equal(rows.length, 0, 'a car that is seen no more is still drawn after two seconds');
});

test('one object answered twice in an exposure is one object', () => {
  const tracker = new TrafficFusion(), noise = scatter(19);
  let rows = [];
  for (let i = 0; i <= 75; i++) {
    const time = i * DT, south = 26 - 5 * time, box = [200, 300, 260, 340];
    const seen = [detection(12, 2 + noise(.2), south + noise(.5), {heading: 0, box, q: .6}), detection(11, 2 + noise(.2), south + 3 + noise(.5), {heading: 0, box, q: .4})];
    rows = vehicles(tracker.update(seen, pose(time)));
  }
  assert.equal(rows.length, 1, 'a bus answered as a bus and as a van on one image patch is drawn twice');
  assert.equal(rows[0].label, 12);
});

test('two answers for one flier along one ray become one flier', () => {
  const tracker = new TrafficFusion(), noise = scatter(23);
  let rows = [];
  for (let i = 0; i <= 100; i++) {
    const time = i * DT, east = 12 + 1.5 * time;
    // Two lenses see the same drone in the same direction and judge its distance differently.
    const near = detection(13, east + noise(.1), 16 + noise(.1), {up: 12, cam: 2, box: [100, 100, 130, 120]});
    const far = detection(13, 1.12 * east + noise(.1), 1.12 * 16 + noise(.1), {up: 1.12 * 12 - .12 * HEIGHT, cam: 3, box: [400, 100, 430, 120]});
    rows = tracker.update([near, far], pose(time)).filter(row => row.label === 13);
  }
  assert.equal(rows.length, 1, `one drone is drawn ${rows.length} times`);
});

test('someone walking is followed step by step and faces the way they walk', () => {
  const tracker = new TrafficFusion(), noise = scatter(29), ids = new Set();
  let last = null;
  for (let i = 0; i <= 150; i++) {
    const time = i * DT, east = -8 + 1.3 * time;
    const rows = tracker.update([detection(1, east + noise(.08), 9 + noise(.12), {q: .6})], pose(time)).filter(row => row.label === 1);
    if (time > .6) {assert.equal(rows.length, 1); ids.add(rows[0].id); last = rows[0];}
  }
  assert.equal(ids.size, 1);
  assert.ok(turn(last.headingDeg, 90) < 12, `walking east, drawn facing ${last.headingDeg.toFixed(0)}`);
  assert.ok(Math.abs(last.speed - 1.3) < .3);
});

test('a drone near the aircraft or closing on it is flagged, and the most pressing one is announced', () => {
  const panel = Object.create(StreetPanel.prototype);
  // The aircraft flies north at 5 m/s, 10 m up; north is the negative south axis of the map.
  const own = {east_m: 0, north_m: 0, height_m: 10, forecast_motion: {north: 5, east: 0, up: 0}};
  const drone = (id, world, velocity = [0, 0, 0]) => ({id, label: 13, fused: true, world, velocity, displayAlpha: 1});
  const tracks = [drone(1, [0, 10, -30]), drone(2, [8, 10, 0]), drone(3, [0, 12, -4]), drone(4, [40, 10, 0]),
    {id: 5, label: 3, fused: true, world: [2, 10, 0], velocity: [0, 0, 0], displayAlpha: 1}];
  const found = panel.proximity(tracks, own);
  assert.deepEqual([...found.keys()].sort(), [2, 3], 'a far hovering drone, a distant one or a bird was flagged');
  assert.equal(found.get(2).level, 'near');
  assert.equal(found.get(3).level, 'close');
  // Fifteen metres dead ahead and hovering: met in three seconds.
  assert.equal(panel.proximity([drone(6, [0, 10, -15])], own).get(6).level, 'near');
  const chip = {hidden: true, dataset: {}, lastElementChild: {textContent: ''}};
  Object.assign(panel, {text: ko => ko, alertChip: chip, objectCount: null, labels: []});
  panel.showProximity([drone(2, [8, 10, 0])], own);
  assert.equal(chip.hidden, false, 'a drone that is only near is not announced');
  assert.equal(chip.dataset.level, 'near');
  assert.equal(chip.lastElementChild.textContent, '근접 드론 8 m');
  panel.showProximity(tracks, own);
  assert.equal(chip.dataset.level, 'close');
  assert.match(chip.lastElementChild.textContent, /^근접 드론 4 m, 접근 /);
  panel.showProximity([], own);
  assert.equal(chip.hidden, true);
});

test('every row says where it is, how it moves and that nothing downstream should correct it', () => {
  const tracker = new TrafficFusion(() => 41);
  let rows = [];
  for (let i = 0; i <= 25; i++) rows = tracker.update([detection(2, 5, 20 - 5 * i * DT, {heading: 0})], pose(i * DT));
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.id, 41);
  assert.equal(row.fused, true);
  assert.equal(row.positionKind, 'wide_rgb');
  assert.equal(row.world.length, 3);
  assert.equal(row.velocity.length, 3);
  assert.ok(row.world.every(Number.isFinite) && row.velocity.every(Number.isFinite));
  assert.ok(row.displayAlpha > 0 && row.displayAlpha <= 1);
  assert.ok(row.dimensions.length > 3);
});

test('a detector that brings its own measured figures is followed with them, and the next tracker is not', () => {
  const drawn = tracking => {
    const tracker = new TrafficFusion(null, tracking), noise = scatter(5);
    let rows = [];
    for (let i = 0; i <= 60; i++) rows = vehicles(tracker.update([detection(2, 4 + noise(.1), 20 + noise(.2), {q: .45, heading: 0})], pose(i * DT)));
    return rows.length;
  };
  assert.equal(drawn(null), 1, 'a car answered at 0.45 is drawn with the built-in figures');
  assert.equal(drawn({families: {vehicle: {sure: [.6, .5]}}}), 0, 'the score the detector asks for was not used');
  assert.equal(drawn(null), 1, 'the figures of another detector were kept');
});

test('a bus that travels is drawn nose first, whatever end the detector answers', () => {
  const tracker = new TrafficFusion(), noise = scatter(21);
  let reversed = 0, drawn = 0, last = null;
  for (let i = 0; i <= 150; i++) {
    const time = i * DT, south = 30 - 4 * time;
    // The bus drives north; every clear nose answer points south.
    const rows = vehicles(tracker.update([detection(12, 4 + noise(.15), south + noise(.4), {heading: 180, nose: true, strength: .9})], pose(time)));
    if (time > 2.5 && rows.length) {
      drawn++; last = rows[0];
      if (turn(rows[0].headingDeg, 0) > 90) reversed++;
    }
  }
  assert.ok(drawn > 60, 'the bus is not drawn');
  assert.equal(reversed, 0, `the bus was drawn tail first in ${reversed} of ${drawn} exposures`);
  assert.ok(turn(last.headingDeg, 0) < 10, `heading ${last.headingDeg.toFixed(0)} for a bus driving north`);
});

test('a car that turns round at the end of its road is followed round, nose first, as one car', () => {
  const tracker = new TrafficFusion(), noise = scatter(23), ids = new Set();
  // North along x = 4, a half circle of 8 m to the right, then south along x = 20, at 3.5 m/s.
  const speed = 3.5, radius = 8, straight = 22;
  const at = distance => {
    if (distance < straight) return {east: 4, south: 30 - distance, heading: 0};
    const arc = (distance - straight) / radius;
    if (arc < Math.PI) return {east: 4 + radius * (1 - Math.cos(arc)), south: 30 - straight - radius * Math.sin(arc), heading: arc * 180 / Math.PI};
    return {east: 4 + 2 * radius, south: 30 - straight + (distance - straight - Math.PI * radius), heading: 180};
  };
  let worst = 0, drawn = 0, turning = 0;
  for (let i = 0; i <= 420; i++) {
    const time = i * DT, truth = at(speed * time);
    const rows = vehicles(tracker.update([detection(2, truth.east + noise(.2), truth.south + noise(.3), {heading: truth.heading + noise(8), nose: true})], pose(time)));
    if (time < 2) continue;
    assert.ok(rows.length <= 1, `at ${time.toFixed(2)} s the car is drawn ${rows.length} times`);
    if (!rows.length) continue;
    drawn++; ids.add(rows[0].id);
    const error = turn(rows[0].headingDeg, truth.heading);
    if (truth.heading > 0 && truth.heading < 180) turning++;
    worst = Math.max(worst, error);
    assert.ok(Math.hypot(rows[0].world[0] - truth.east, rows[0].world[2] - truth.south) < 2.5, `at ${time.toFixed(2)} s the car is drawn off its place`);
  }
  assert.ok(drawn > 300 && turning > 100, 'the car is not drawn through its turn');
  assert.equal(ids.size, 1, 'the car changed its identity in the turn');
  assert.ok(worst < 40, `the heading lay ${worst.toFixed(0)} degrees off in the turn`);
});

test('a camera loop twice as fast shows an object after the same time and holds it through the same silence', () => {
  // A car is seen throughout, so the loop's tempo is known. Someone walks 35 m away, seen from 3 s to 6 s.
  const walker = (interval, tracking = null) => {
    const tracker = new TrafficFusion(null, tracking), noise = scatter(31);
    let seen = null, lost = null, first = null, last = null;
    for (let i = 0; i * interval <= 8; i++) {
      const time = i * interval, answers = [detection(2, 6 + noise(.1), 10 + noise(.1), {heading: 0, box: [100, 100, 140, 130]})];
      if (time >= 3 && time < 6) {answers.push(detection(1, -8 + 1.3 * (time - 3) + noise(.1), 34 + noise(.2), {q: .6})); seen ??= time; lost = time;}
      if (tracker.update(answers, pose(time)).some(row => row.label === 1 && row.displayAlpha > .3)) {first ??= time; last = time;}
    }
    return {shown: first - seen, held: last - lost, tempo: tracker.tempo};
  };
  const slow = walker(.08), fast = walker(.04);
  assert.equal(slow.tempo, 1, 'at the measured interval the figures are not used as measured');
  assert.ok(Math.abs(fast.tempo - 2) < .1, `a loop twice as fast is counted ${fast.tempo.toFixed(2)} times as fast`);
  assert.ok(slow.shown > .1 && slow.shown < .3, `shown ${slow.shown.toFixed(2)} s after the first detection`);
  assert.ok(Math.abs(fast.shown - slow.shown) < .06, `shown after ${fast.shown.toFixed(2)} s at the fast loop and ${slow.shown.toFixed(2)} s at the slow one`);
  assert.ok(slow.held > .5, `held ${slow.held.toFixed(2)} s after the last detection`);
  assert.ok(Math.abs(fast.held - slow.held) < .1, `held ${fast.held.toFixed(2)} s at the fast loop and ${slow.held.toFixed(2)} s at the slow one`);
  // A detector measured at the fast interval is followed there as it was measured, and the next tracker is not.
  assert.equal(walker(.04, {interval_s: .04}).tempo, 1);
  assert.ok(walker(.04).tempo > 1.8, 'the interval of another detector was kept');
});

test('two buses that pass in a narrow road are both drawn and never in one another', () => {
  const tracker = new TrafficFusion(), noise = scatter(31);
  let deepest = -Infinity, both = 0, asked = 0, nearest = Infinity;
  for (let i = 0; i <= 375; i++) {
    const time = i * DT;
    // One northbound along east 8 m, one southbound along east 10.99 m: 10 cm of road between their sides,
    // and each detected 15 cm towards the other, as a body seen from one side is.
    const rows = vehicles(tracker.update([
      detection(12, 8.15 + noise(.1), 40 - 4 * time + noise(.5), {heading: 0, nose: true, box: [100, 100, 220, 160]}),
      detection(12, 10.84 + noise(.1), -40 + 4 * time + noise(.5), {heading: 180, nose: true, box: [400, 300, 520, 360]})], pose(time)));
    if (time < 1.5) continue;
    asked++;
    if (rows.length !== 2) continue;
    both++;
    deepest = Math.max(deepest, lying(rows[0], rows[1]));
    nearest = Math.min(nearest, Math.abs(rows[0].world[2] - rows[1].world[2]));
  }
  assert.ok(both >= asked - 2, `both buses were drawn in ${both} of ${asked} exposures`);
  assert.ok(nearest < 1, 'the buses never came side by side in this run');
  assert.ok(deepest <= .05, `the buses were drawn ${(100 * deepest).toFixed(0)} cm in one another`);
});

test('a van answered in the side of a followed bus is never drawn', () => {
  const tracker = new TrafficFusion(), noise = scatter(37);
  let vans = 0, buses = 0, asked = 0;
  for (let i = 0; i <= 150; i++) {
    const time = i * DT, seen = [detection(12, 8 + noise(.15), 12 - 3 * time + noise(.4), {heading: 0, nose: true, box: [100, 100, 220, 160]})];
    // From the third second a second answer, of another class, just outside the bus's side: a van there would
    // lie a metre deep in the bus.
    if (time > 3) seen.push(detection(11, 9.7 + noise(.05), 12 - 3 * time + noise(.2), {q: .5, box: [140, 110, 200, 150]}));
    const rows = vehicles(tracker.update(seen, pose(time)));
    if (time < 1) continue;
    asked++;
    buses += rows.filter(row => row.label === 12).length; vans += rows.filter(row => row.label === 11).length;
  }
  assert.equal(buses, asked, `the bus was drawn ${buses} times in ${asked} exposures`);
  assert.equal(vans, 0, `a van was drawn ${vans} times on the bus`);
});

test('someone a passing bus hides is kept, carried on fainter, and is the same person afterwards', () => {
  const tracker = new TrafficFusion(), noise = scatter(41), ids = new Set();
  let hidden = 0, drawn = 0, last = null, faintest = 1;
  for (let i = 0; i <= 350; i++) {
    const time = i * DT, walker = [12.5, 6 - 1.2 * time], bus = [10, 44 - 5.5 * time];
    // From 7 m up, the bus (3.1 m high, its near side at east 8.55 m) stands in the sight line to the walker
    // while it is alongside: nearly three seconds, twice what a missed walker is otherwise kept.
    const behind = Math.abs(bus[1] - walker[1] * 10 / 12.5) < 6.2 + .3;
    const seen = [detection(12, bus[0] + noise(.1), bus[1] + noise(.3), {heading: 0, nose: true, box: [100, 100, 220, 160]})];
    if (!behind) seen.push(detection(1, walker[0] + noise(.08), walker[1] + noise(.12), {box: [400, 300, 410, 330]}));
    const rows = tracker.update(seen, pose(time)).filter(row => row.label === 1);
    if (time < 2) continue;
    if (behind) {
      hidden++;
      if (rows.length === 1) faintest = Math.min(faintest, rows[0].displayAlpha);
      if (rows.length === 1) {drawn++; assert.ok(Math.hypot(rows[0].world[0] - walker[0], rows[0].world[2] - walker[1]) < .9, `carried ${Math.hypot(rows[0].world[0] - walker[0], rows[0].world[2] - walker[1]).toFixed(2)} m off the walker at ${time.toFixed(2)} s`);}
    }
    for (const row of rows) {ids.add(row.id); last = row;}
  }
  assert.ok(hidden * DT > 2.5, `the walker was hidden for ${(hidden * DT).toFixed(1)} s only`);
  assert.equal(drawn, hidden, `hidden for ${hidden} exposures, drawn in ${drawn} of them`);
  assert.equal(ids.size, 1, 'the walker came out from behind the bus as someone else');
  assert.ok(faintest > .55 && faintest < .7, `behind the bus the walker was drawn at ${faintest.toFixed(2)} of full strength`);
  assert.equal(last.occludedByTraffic, false);
  assert.ok(last.displayAlpha > .97, `back in view the walker is drawn at ${last.displayAlpha.toFixed(2)} of full strength`);
});

test('a figure cut off by the edge of a lens image does not become a second person', () => {
  const tracker = new TrafficFusion(), noise = scatter(43);
  let most = 0;
  for (let i = 0; i <= 150; i++) {
    const time = i * DT, east = 6, south = 14 - 1.2 * time;
    // The whole figure in one lens, and the next lens's view of the same walker, cut off at its edge and
    // placed most of a metre out.
    const whole = detection(1, east + noise(.08), south + noise(.12), {cam: 4, box: [400, 300, 410, 330]});
    const cut = detection(1, east + .8 + noise(.08), south + .5 + noise(.12), {cam: 1, box: [630, 300, 640, 322]});
    cut.detectorCrop.clipped = true;
    most = Math.max(most, tracker.update([whole, cut], pose(time)).filter(row => row.label === 1).length);
  }
  assert.equal(most, 1, `the walker was drawn ${most} times at once`);
});

test('bodies the map draws are eased off one another, the less surely placed one farther', async () => {
  const root = new URL('../../../environment/visual_assets/node_modules/three/', import.meta.url), three = new URL('build/three.module.js', root);
  const hook = registerHooks({resolve(id, context, next) {
    if (id === 'three') return next(three.href, context);
    if (id.startsWith('three/addons/')) return next(new URL('examples/jsm/' + id.slice(13), root).href, context);
    return next(id, context);
  }});
  try {
    const {DroneStreetScene} = await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    const car = (x, sigma) => ({track: {fused: true, groundContact: true, dimensions: {length: 4.91, width: 2.1, height: 1.45}, headingDeg: 0, positionSigma: sigma},
      node: {visible: true, position: {x, z: 0}, rotation: {y: Math.PI}}, alpha: 1});
    // Two cars side by side, carried 20 cm into one another between two exposures.
    const sure = car(0, .05), unsure = car(1.9, .4), view = {items: new Map([[1, sure], [2, unsure]])};
    for (let paint = 0; paint < 30; paint++) {
      sure.node.position.x = 0; unsure.node.position.x = 1.9;
      DroneStreetScene.prototype.partFused.call(view, paint / 30);
      if (paint === 0) assert.ok(unsure.node.position.x - 1.9 < .12, 'the body was moved all the way at the first paint');
    }
    const between = unsure.node.position.x - sure.node.position.x - 2.1;
    assert.ok(between > -.005, `after a second the cars still lie ${(-100 * between).toFixed(1)} cm in one another`);
    assert.ok(-sure.node.position.x < .2 * (unsure.node.position.x - 1.9), 'the surely placed car was moved as far as the other');
  } finally {hook.deregister();}
});

test('past the newest exposure the own aircraft is placed by what the flight reports, not by a guess', async () => {
  const root = new URL('../../../environment/visual_assets/node_modules/three/', import.meta.url), three = new URL('build/three.module.js', root);
  const hook = registerHooks({resolve(id, context, next) {
    if (id === 'three') return next(three.href, context);
    if (id.startsWith('three/addons/')) return next(new URL('examples/jsm/' + id.slice(13), root).href, context);
    return next(id, context);
  }});
  try {
    const T = await import(three.href);
    const {DroneStreetScene} = await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    const placed = [];
    const view = Object.assign(Object.create(DroneStreetScene.prototype), {items: new Map(), vehiclePresentation: new Map(), trackRings: new Map(),
      assets: new Map(), layer: new T.Group(), walls: {observe() {}, layer: {visible: true}}, meshBatches: {part() {}}, showMotion: false,
      draw() {}, position(pose) {placed.push(pose);}, loadSymbol() {}, trail() {}, travelVector() {}});
    // The exposure was taken at 10 s, flying north at 5 m/s. Since then the pilot has braked and turned.
    const exposure = {time_s: 10, tracks: [], byKey: new Map(), anchor: [0, 0],
      pose: {time_s: 10, north_m: 100, east_m: 20, height_m: 7, heading_deg: 0, heading_rate_dps: 0, forecast_motion: {north: 5, east: 0, up: 0, turn: 0, course: 0}}};
    view.egoAdvance = {from_s: 10, north_m: .4, east_m: .1, up_m: -.05, heading_deg: 6};
    view.present(exposure, exposure, 0, 10.2, [exposure]);
    const pose = placed.at(-1);
    assert.ok(Math.abs(pose.north_m - 100.4) < 1e-9 && Math.abs(pose.east_m - 20.1) < 1e-9, `placed at ${pose.north_m}, ${pose.east_m}`);
    assert.ok(Math.abs(pose.height_m - 6.95) < 1e-9 && Math.abs(pose.heading_deg - 6) < 1e-9, `height ${pose.height_m}, heading ${pose.heading_deg}`);
    // What was said of an earlier exposure is not used for this one: the pose is carried on at its forecast motion.
    view.egoAdvance = {from_s: 9.92, north_m: .4, east_m: .1, up_m: -.05, heading_deg: 6};
    view.present(exposure, exposure, 0, 10.24, [exposure]);
    assert.ok(Math.abs(placed.at(-1).north_m - 101.2) < 1e-9, `carried on to ${placed.at(-1).north_m}`);
  } finally {hook.deregister();}
});

// Headings (2026-12-11): where a figure faces is a belief told by its motion for as much as that is worth at its
// range, by the side of the way the figures before it kept to, and put right at once; a vehicle's heading follows
// the detector's answers when they keep lying to one side of it.
test('a walker far off whose track runs the wrong way along the line of sight is put right at once, not swung round', () => {
  const tracker = new TrafficFusion(), noise = scatter(41);
  // Walking south towards the camera from 40 m north of it at 1.2 m/s. For three seconds the detector answers it
  // farther off by two more metres each second: on the map it seems to walk away. From then on it is seen truly.
  let sideways = 0, jumps = 0, before = null, last = null, known = 0;
  for (let i = 0; i <= 500; i++) {
    const time = i * DT, south = -40 + 1.2 * time, bias = -2 * Math.min(time, 3);
    const rows = tracker.update([detection(1, .5 + noise(.1), south + bias + noise(.3), {q: .6})], pose(time)).filter(row => row.label === 1);
    if (!rows.length || rows[0].headingDeg == null) continue;
    known++;
    const off = turn(rows[0].headingDeg, 180);
    if (off > 45 && off < 135) sideways++;
    if (before != null && turn(rows[0].headingDeg, before) > 90) {
      jumps++;
      assert.equal(rows[0].headingSince, time, 'the map is not told that the heading was put another way round');
    }
    before = rows[0].headingDeg; last = rows[0];
  }
  assert.ok(known > 300, 'the walker is drawn without a heading');
  assert.ok(turn(last.headingDeg, 180) < 12, `walking south, drawn facing ${last.headingDeg.toFixed(0)} in the end`);
  assert.ok(sideways <= 4, `the figure was drawn facing sideways in ${sideways} exposures: it was turned round, not put right`);
  assert.ok(jumps <= 1, `the heading was put round ${jumps} times`);
});

test('people keep to a side of a way: after a few have passed near, a new one far off faces their way from the first', async () => {
  const {trafficStreetSegments} = await import('../../../../digital_twin/visualization/web/camera_traffic_streets.js');
  // A road running north and south through the camera's place, seven metres wide. Along its east edge people walk north.
  const streets = trafficStreetSegments([{kind: 'road', width_m: 7, points: [[-80, 0], [80, 0]]}], [0, 0]);
  const tracker = new TrafficFusion(), noise = scatter(43);
  let time = 0;
  const step = objects => tracker.update(objects, pose(time += DT), streets).filter(row => row.label === 1);
  // Three walkers pass the camera one after another, from 14 m south of it to 14 m north, 4.5 m east of the line.
  for (let walker = 0; walker < 3; walker++) for (let i = 0; i <= 580; i++) step([detection(1, 4.5 + noise(.06), 14 - 1.2 * i * DT + noise(.1), {q: .6})]);
  for (let i = 0; i < 80; i++) step([]);
  const learned = [...tracker.sides.values()];
  assert.equal(learned.length, 1, 'one side of one way was learned of');
  assert.ok(learned[0].with + learned[0].against === 3 && Math.max(learned[0].with, learned[0].against) === 3, `three walkers one way: ${JSON.stringify(learned[0])}`);
  // A fourth appears 38 m north on the same edge, walking north too. Its detections say next to nothing of its
  // course: they scatter by a metre along the line of sight.
  let first = null, wrong = 0, drawn = 0;
  for (let i = 0; i <= 200; i++) {
    const rows = step([detection(1, 4.5 + noise(.15), -38 - 1.2 * i * DT + noise(1), {q: .5})]);
    if (!rows.length) continue;
    drawn++; first ??= rows[0];
    if (rows[0].headingDeg == null || turn(rows[0].headingDeg, 0) > 60) wrong++;
  }
  assert.ok(drawn > 100, 'the far walker is not drawn');
  assert.ok(first.headingDeg != null && turn(first.headingDeg, 0) < 30, `first drawn facing ${first.headingDeg}, the others on this side walked north`);
  assert.ok(wrong <= 5, `drawn facing another way in ${wrong} of ${drawn} exposures`);
  // On the other side of the road nothing was learned: a walker there is not given the east side's way.
  const other = new Map([...tracker.sides.keys()].map(key => [key.includes('<'), true]));
  assert.equal(other.size, 1, 'both sides were counted for walkers seen on one');
});

test('a bus turning off the mapped road is followed round by the detector\'s answers, steadily', async () => {
  const {trafficStreetSegments} = await import('../../../../digital_twin/visualization/web/camera_traffic_streets.js');
  // A road far to the west: the bus turns on a forecourt, where no way is mapped, about 28 m north of the camera.
  const streets = trafficStreetSegments([{kind: 'road', width_m: 7, points: [[-80, -60], [80, -60]]}], [0, 0]);
  const tracker = new TrafficFusion(), noise = scatter(47), ids = new Set();
  // East along a line, a half circle of 9 m to the left, then west: 2.8 m/s, as the shuttle turns.
  const speed = 2.8, radius = 9, straight = 12;
  const at = distance => {
    if (distance < straight) return {east: -8 + distance, south: -20, heading: 90};
    const arc = (distance - straight) / radius;
    if (arc < Math.PI) return {east: -8 + straight + radius * Math.sin(arc), south: -20 - radius * (1 - Math.cos(arc)), heading: 90 - arc * 180 / Math.PI};
    return {east: -8 + straight - (distance - straight - Math.PI * radius), south: -20 - 2 * radius, heading: -90};
  };
  const errors = [], steps = [];
  let before = null;
  for (let i = 0; i <= 500; i++) {
    const time = i * DT, truth = at(speed * time);
    // Its place is answered a metre off along the line of sight; its axis within some ten degrees, nose known.
    const rows = vehicles(tracker.update([detection(12, truth.east + noise(.3), truth.south + noise(1), {heading: truth.heading + noise(9), nose: true})], pose(time), streets));
    if (time < 2.5 || !rows.length) {before = null; continue;}
    ids.add(rows[0].id);
    if (truth.heading < 85 && truth.heading > -85) errors.push(turn(rows[0].headingDeg, truth.heading));
    if (before != null) steps.push(turn(rows[0].headingDeg, before));
    before = rows[0].headingDeg;
  }
  errors.sort((a, b) => a - b);
  assert.ok(errors.length > 150, 'the bus is not drawn through its turn');
  assert.equal(ids.size, 1, 'the bus changed its identity in the turn');
  const p90 = errors[Math.floor(.9 * errors.length)];
  // (Held by its own sureness the heading lay 25 degrees behind one time in ten; following the answers, 14 to 17.)
  assert.ok(p90 < 21, `in the turn the heading lay ${p90.toFixed(0)} degrees off one time in ten`);
  steps.sort((a, b) => a - b);
  assert.ok(steps[Math.floor(.99 * steps.length)] < 6, `the heading moved ${steps[Math.floor(.99 * steps.length)].toFixed(1)} degrees between two exposures`);
});

test('a heading the tracker put round at once is drawn at once, not through the angles between', async () => {
  const root = new URL('../../../environment/visual_assets/node_modules/three/', import.meta.url), three = new URL('build/three.module.js', root);
  const hook = registerHooks({resolve(id, context, next) {
    if (id === 'three') return next(three.href, context);
    if (id.startsWith('three/addons/')) return next(new URL('examples/jsm/' + id.slice(13), root).href, context);
    return next(id, context);
  }});
  try {
    const {DroneStreetScene} = await import('../../../../digital_twin/visualization/web/drone_street_scene.js');
    const row = (time, heading, since) => ({fused: true, world: [3, 0, -20], velocity: [0, 0, 1.2], headingDeg: heading, headingSince: since, displayAlpha: 1});
    // Exposures every 40 ms. The figure faced north until 1.00 s; at that exposure the tracker put it round to south.
    const frames = [];
    for (let i = 0; i <= 26; i++) {
      const time = i * .04, turned = time >= 1 - 1e-9, answer = row(time, turned ? 180 : 0, turned ? 1 : 0);
      frames.push({time_s: time, byKey: new Map([[7, answer]])});
    }
    const item = {node: {position: {x: 0, y: 0, z: 0}, rotation: {y: Math.PI}}, materials: []};
    const facing = at => {
      const shown = frames.filter(frame => frame.time_s <= at + 1e-9).slice(-12), a = shown.at(-1);
      const view = {fusedFrames: shown, fusedSpan: [a.time_s, a.time_s]};
      DroneStreetScene.prototype.placeFused.call(view, 7, item, a.byKey.get(7), null, 0, at + .02);
      return ((180 - item.node.rotation.y * 180 / Math.PI) % 360 + 360) % 360;
    };
    assert.ok(turn(facing(.96), 0) < 1, 'north before the tracker put it round');
    for (const at of [1, 1.04]) assert.ok(turn(facing(at), 180) < 1, `at ${at} s drawn facing ${facing(at).toFixed(0)}: the answers from before were mixed in`);
  } finally {hook.deregister();}
});

test('one exposure taken as the two before it too shows its road users where it saw them, as a paused replay does', () => {
  // 2026-12-12: a paused replay sent to another moment has that one exposure. A track is drawn after a few agreeing
  // detections, so its map stayed empty; street_camera_worker.js (commitStreet, `still`) now gives a tracker just
  // started the exposure as the two before it as well, a camera interval apart.
  const seen = [detection(2, 4, 20, {heading: 0}), detection(2, -5, 35, {heading: 180}), detection(1, 3, 12)];
  const drawn = rows => rows.filter(row => [1, 2].includes(row.label));
  assert.equal(drawn(new TrafficFusion().update(seen.map(d => ({...d})), pose(9.72))).length, 0, 'once, nothing is drawn');
  const tracker = new TrafficFusion();
  let rows = [];
  for (const back of [.08, .04, 0]) rows = drawn(tracker.update(seen.map(d => ({...d})), pose(9.72 - back)));
  assert.equal(rows.length, 3);
  for (const [east, south] of [[4, 20], [-5, 35], [3, 12]]) {
    assert.ok(rows.some(row => Math.hypot(row.world[0] - east, row.world[2] - south) < 1), `a road user at ${east}, ${south}`);
  }
});

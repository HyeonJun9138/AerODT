import test from 'node:test';
import assert from 'node:assert/strict';
import {agentPlace, crewOutside, outsideRow, restingAt} from '../../../visualization/web/lounge_rest.js';
import {walkersAt} from '../../../visualization/web/passenger_boarding.js';
import {assignBodies, crewPlace} from '../../../visualization/web/scenario_passengers.js';

// A lounge whose front looks north: a runs east, the depth south (deck_service.hpp).
const M = 111320, LAT = 37, E = M * Math.cos(LAT * Math.PI / 180);
const at = (a, d) => [127 + a / E, LAT - d / M];
const room = p => [(p.longitude - 127) * E, (LAT - p.latitude) * M];
const way = spot => {
  const path = [[1.15, 2.35], [1.15, 3.45], [3.4, 3.8], [5.4, 3.65], spot], d = [0];
  for (let i = 1; i < path.length; i++) d.push(d[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  return {path: path.map(p => at(...p)), distances_m: d};
};
const spots = Array.from({length: 6}, (_, k) => [6.2 + .75 * Math.floor(k / 4), 1 + .8 * (k % 4)]);
const party = (appear = -400, release = 10) => ({count: 6, walk_mps: 1.1, walk_s: 20, enter_s: 2, duration_s: 80, height_m: 1.75, asset_id: 'x',
  release_s: spots.map((_, i) => release + 4 * i), path: [at(6.2, 0), at(6.2, -12)], distances_m: [0, 12],
  lounge: {lift: {inside: at(1.15, 2.35), door: at(1.15, 3.45)}, height_offsets_m: [0, -1.9], queue: spots.map(s => at(...s)), queue_bearing_deg: 0, gather: spots.map((s, i) => ({appear_s: appear + 2 * i, ...way(s)}))}});
const turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

test('those who wait long sit down without a step out of place, and are back in the queue well before it moves', () => {
  const b = party();
  for (let i = 0; i < 4; i++) {
    let before = null, sat = 0, back = null;
    for (let t = -400; t < 0; t += .1) {
      const plan = walkersAt(b, t)?.passengers[i], own = restingAt(b, i, t), p = own ? {...plan, ...own} : plan;
      if (!p?.visible && !own) {before = null; continue;}
      if (before) {
        const [x, y] = room(p), [u, v] = room(before);
        assert.ok(Math.hypot(x - u, y - v) < .2, `person ${i} jumps ${Math.hypot(x - u, y - v).toFixed(2)} m at ${t.toFixed(1)} s`);
      }
      if (own?.seated) {
        sat++;
        assert.ok(turn(own.heading, 0) < .5, 'looking out over the stand');
        assert.ok(room(own)[1] > 4.4, 'on the bench');
      }
      if (own) back = t;
      before = p;
    }
    assert.ok(sat * .1 > 200, `person ${i} sits for minutes`);
    assert.ok(back < b.release_s[0] - 25, 'the queue stands before the door opens');
  }
});

test('a party whose flight has no call yet is in its queue when the boarding begins', () => {
  const b = {...party(), release_s: spots.map(() => 1e6), gathering: true};
  assert.ok(restingAt(b, 0, -200).seated);
  for (let i = 0; i < 4; i++) for (let t = -20; t <= 0; t += .5) assert.equal(restingAt(b, i, t), null);
});

test('nobody sits for a moment, and the fifth of a party stands', () => {
  const short = party(-80), long = party();
  for (let t = -90; t < 10; t += 1) assert.equal(restingAt(short, 0, t), null);
  for (let t = -400; t < 10; t += 1) {assert.equal(restingAt(long, 4, t), null); assert.equal(restingAt(long, 0, t, 5), null);}
  assert.equal(restingAt({...long, alighting: true}, 0, -200), null);
  assert.equal(restingAt({...long, lounge: null}, 0, -200), null);
});

test('the ways to and from the seats keep clear of the crew and of the head of the stair', () => {
  const b = party();
  for (let i = 0; i < 4; i++) for (let t = -400; t < 0; t += .2) {
    const p = restingAt(b, i, t);
    if (!p) continue;
    const [a, d] = room(p);
    for (const c of [[7.95, 1.35], [7.95, 2.15], [7.95, 2.95]]) assert.ok(Math.hypot(a - c[0], d - c[1]) > .8);
    assert.ok(Math.hypot(a - 3.4, d - 3.2) > .45, 'the stair');
    assert.ok(a > 2.6 && a < 7.3 && d < 4.65, 'on the free floor');
  }
});

test('the gate agent stands by the desk, clear of the aisle, and turns to the queue', () => {
  const spot = at(7.95, 1.35), next = at(7.95, 2.15);
  const p = agentPlace([...spot, next[0] - spot[0], next[1] - spot[1], 0]), [a, d] = room(p);
  assert.ok(Math.abs(a - 4.66) < .01 && Math.abs(d - 1.32) < .01);
  const from = [6.2, .9], to = [5, 3.55], l = Math.hypot(to[0] - from[0], to[1] - from[1]);
  assert.ok(Math.abs((to[0] - from[0]) * (from[1] - d) - (from[0] - a) * (to[1] - from[1])) / l > .9, 'the aisle is free');
  assert.ok(turn(p.heading, 90) < 45);
  const agent = {owner: 'agent:VP:G1', figure: 'aerodt_staff_01', crew: {role: 'agent'}}, hand = {owner: 'stair:VP:G1', crew: {role: 'stair'}};
  const slots = [{role: 'crew', id: 'c'}, {role: 'staff', figure: 'aerodt_staff_01', id: 's'}];
  const given = assignBodies(slots, [agent, hand]);
  assert.equal(given.get(slots[1]), agent);
  assert.equal(given.get(slots[0]), hand, 'a uniform is never lent to the desk');
});

test('a stand\'s crew waits out on the deck, along the glass past the door, and never walks through the room', () => {
  // As the plan has it: inside at the end of the queue, out through the door, then over the deck.
  const inside = [[7.6, .85], [6.75, .45], [6.75, -.5]];
  const leg = (action, t0, points, more = {}) => {
    const d = [0];
    for (let i = 1; i < points.length; i++) d.push(d[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    return {action, t0, t1: t0 + d.at(-1) / 1.4, path: points.map(p => at(...p)), d, ...more};
  };
  for (let k = 0; k < 3; k++) {
    const spot = [7.95, 1.35 + .8 * k], away = [spot, ...inside, [4, -3], [-1, -3.2]];
    const out = leg('out', 100, away), work = {action: 'plug', t0: out.t1, t1: out.t1 + 6, path: [at(-1, -3.2)], d: [0], heading: 30};
    const told = {role: 'charger', spot: at(...spot), heading: 0, segments: [out, work, leg('back', work.t1, away.slice().reverse())]};
    const row = outsideRow(told, k);
    assert.equal(outsideRow(told, k), row, 'worked out once');
    assert.equal(row.segments[1], work, 'the job itself is the plan\'s');
    assert.equal(row.segments[0].t1, out.t1); assert.equal(row.segments[2].t0, work.t1);
    let before = null, home = 0;
    for (let t = 90; t < 140; t += .05) {
      const p = crewPlace(row, t), [a, d] = room(p);
      assert.ok(d < -.5, `outside at ${t.toFixed(1)} s: ${a.toFixed(2)}, ${d.toFixed(2)}`);
      if (before) assert.ok(Math.hypot(a - before[0], d - before[1]) < .05 * 1.41 + 1e-6, 'at their own pace');
      if (p.action === 'standby') {home++; assert.ok(a > 7.4 && a < 9.3, 'past the door'); assert.equal(p.heading, 0);}
      before = [a, d];
    }
    assert.ok(home > 100);
    const [a, d] = room(Object.fromEntries(crewOutside([...at(7.95, 1.35), 0, 0, 0], k).map((v, i) => [['longitude', 'latitude'][i], v])));
    assert.ok(Math.hypot(a - before[0], d - before[1]) < .02, 'where somebody without a job stands');
  }
});

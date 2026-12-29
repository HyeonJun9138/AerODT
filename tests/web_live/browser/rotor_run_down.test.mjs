import test from 'node:test';
import assert from 'node:assert/strict';
import {RUN_DOWN_S, runDown} from '../../../visualization/web/rotor_run_down.js';

// The rotors of a landed aircraft on the operations map run down over six seconds of the day that is shown.

const landing = 100;
const play = step => {
  const shown = new Map();
  let kept = null;
  for (let time = 95; time <= 112; time = Math.round((time + step) * 1000) / 1000) {
    const flying = time < landing;
    kept = runDown(kept, {time, rate: flying ? 120 : 0, flying});
    shown.set(time, kept?.shown ?? 0);
  }
  return shown;
};

test('they slow smoothly to nothing in six seconds, and stay there', () => {
  const shown = play(.02);
  assert.equal(shown.get(99.9), 120);
  assert.ok(shown.get(100.2) > 115, 'no step at the touchdown');
  assert.ok(Math.abs(shown.get(103) - 60) < 2, 'half way at half the time');
  assert.equal(shown.get(108), 0);
  let before = Infinity;
  for (const [time, rate] of shown) if (time >= landing) {assert.ok(rate <= before && before - rate < 1.5 || before === Infinity); before = rate;}
});

test('the same at every playback speed: only the time of the day counts', () => {
  const slow = play(.02), fast = play(.4);
  for (const [time, rate] of fast) if (slow.has(time)) assert.ok(Math.abs(rate - slow.get(time)) < 14, `${time}: ${rate} and ${slow.get(time)}`);
});

test('a jump in the time ends it, both ways', () => {
  const kept = runDown(null, {time: 99, rate: 120, flying: true});
  assert.equal(runDown(kept, {time: 99 + RUN_DOWN_S + .1, rate: 0, flying: false}), null, 'on past the end');
  assert.equal(runDown(kept, {time: 50, rate: 0, flying: false}), null, 'back to when it was parked');
  assert.equal(runDown(null, {time: 200, rate: 0, flying: false}), null, 'an aircraft first seen on its stand is still');
});

test('the report is shown as it is in flight, and while it still says the rotors turn', () => {
  let kept = runDown(null, {time: 1, rate: 120, flying: true});
  kept = runDown(kept, {time: 2, rate: 40, flying: true});
  assert.equal(kept.shown, 40);
  // The phase of the newest report is ahead of the picture: the speed has not dropped yet.
  kept = runDown(runDown(null, {time: 1, rate: 120, flying: true}), {time: 1.5, rate: 118, flying: false});
  assert.equal(kept.shown, 118);
});

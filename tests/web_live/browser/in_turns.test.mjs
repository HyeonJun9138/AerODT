import test from 'node:test';
import assert from 'node:assert/strict';
import {atOnce, inTurns, TURN_MS} from '../../../visualization/web/in_turns.js';

// Work of `count` steps, each taking `ms` on a clock of its own.
function work(count, ms = 1) {
  const clock = {now: 0, done: 0, turns: []};
  const steps = function* () {
    let sum = 0;
    for (let k = 0; k < count; k++) {clock.now += ms; clock.done++; sum = sum * 31 % 1009 + k; yield;}
    return sum;
  };
  return {clock, steps, options: {now: () => clock.now, rest: async () => {clock.turns.push(clock.done); clock.now += 30;}}};
}

test('work in turns gives the answer it gives at once', async () => {
  const one = work(100), two = work(100);
  assert.equal(await inTurns(one.steps(), one.options), atOnce(two.steps()));
  assert.equal(one.clock.done, 100); assert.equal(two.clock.turns.length, 0);
});

test('a turn ends once its share of the picture is used', async () => {
  const {clock, steps, options} = work(100);
  await inTurns(steps(), {...options, budgetMs: 5});
  assert.deepEqual(clock.turns.slice(0, 3), [5, 10, 15]);
  assert.equal(clock.turns.length, 20);
  const long = work(4, 50);
  await inTurns(long.steps(), {...long.options, budgetMs: TURN_MS});
  assert.deepEqual(long.clock.turns, [1, 2, 3, 4], 'a step longer than its share is one turn');
});

test('short work is done before anybody waits, and a fault reaches the caller', async () => {
  const {clock, steps, options} = work(3, .5);
  await inTurns(steps(), options);
  assert.equal(clock.turns.length, 0);
  const broken = function* () {yield; throw new Error('no ground');};
  await assert.rejects(inTurns(broken(), options), /no ground/);
  assert.throws(() => atOnce(broken()), /no ground/);
});

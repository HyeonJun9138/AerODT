// Work too long for one picture, done a few milliseconds at a time between pictures.
//
// The work is written once, as a generator that yields wherever it may be left. `inTurns` goes on with it until the
// share of this picture is used up, waits until the next one has been painted, and goes on. `atOnce` runs the same
// generator to its end, for a caller that needs the answer here and now. Either way the steps and their order are the
// same, so the answer is too.
import {terrainWorkQueue} from './terrain_work_yield.js';

// Each picture gives this much. A picture is due every 33 ms and the drawing itself takes most of it.
export const TURN_MS = 3;
// One turn a picture, whoever asks: two long pieces of work take their turns one after the other.
const afterPicture = terrainWorkQueue();

export async function inTurns(steps, {budgetMs = TURN_MS, now = () => performance.now(), rest = afterPicture} = {}) {
  for (let until = now() + budgetMs; ;) {
    const {done, value} = steps.next();
    if (done) return value;
    if (now() < until) continue;
    await rest();
    until = now() + budgetMs;
  }
}
export function atOnce(steps) {
  for (;;) {
    const {done, value} = steps.next();
    if (done) return value;
  }
}

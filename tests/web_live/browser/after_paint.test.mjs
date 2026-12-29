import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {afterPaint} from '../../../platform/web/after_paint.js';

test('a reading asked for between frames is taken once, after the next frame is painted', () => {
  const frames = [], messages = [], port1 = {}, log = [];
  const ask = afterPaint(() => log.push('read'), {requestFrame: run => frames.push(run),
    createChannel: () => ({port1, port2: {postMessage: value => messages.push(value)}})});
  ask(); ask(); ask();
  assert.equal(frames.length, 1, 'one frame however often it is asked for');
  assert.deepEqual(log, []);
  frames.shift()();
  assert.deepEqual([messages.length, log.length], [1, 0], 'not in the frame itself: its layout is still to come');
  port1.onmessage({data: null});
  assert.deepEqual(log, ['read']);
  ask();
  assert.equal(frames.length, 1, 'and again the next time');
});

test('the cover of the followed aircraft is read after a frame, not from the timer', () => {
  const app = readFileSync(new URL('../../../platform/web/app.js', import.meta.url), 'utf8');
  assert.match(app, /const readFollowCover=afterPaint\(measureFollowCover\);/);
  assert.match(app, /const interval=setInterval\(\(\)=>\{[\s\S]{0,400}readFollowCover\(\);/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PictureSteps} from '../../../visualization/web/picture_steps.js';
import {PlanPanel} from '../../../solutions/aam/integrated_operations/ui/planning/plan_panel.js';

// A window whose clock and display stand still until they are moved on.
function display() {
  const view = {now: 0, frames: new Map(), later: [], last: 0,
    performance: {now: () => view.now},
    requestAnimationFrame(run) {view.frames.set(++view.last, run); return view.last;},
    setTimeout(run) {view.later.push(run);},
    refresh(at) {view.now = at; const due = [...view.frames.values()]; view.frames.clear(); for (const run of due) run(at);}};
  return view;
}

test('a step runs once, where a picture begins, and is told the time that picture shows', () => {
  const view = display(), pictures = new PictureSteps({view}), seen = [];
  const step = at => {seen.push(at); if (seen.length < 3) pictures.request(step);};
  pictures.request(step);
  view.now = 31; pictures.begin(30);
  assert.deepEqual(seen, [30], 'what it asks for again waits for the next picture');
  view.refresh(34);
  assert.deepEqual(seen, [30], 'the display alone does not move it while the map draws');
  view.now = 62; pictures.begin(61); view.now = 93; pictures.begin(92); view.now = 124; pictures.begin(123);
  assert.deepEqual(seen, [30, 61, 92]);
});

test('a step that is taken back does not run, and one that fails stops neither the others nor the picture', () => {
  const view = display(), pictures = new PictureSteps({view}), seen = [];
  const gone = pictures.request(() => seen.push('gone'));
  pictures.request(() => {throw new Error('a panel that is closed');});
  pictures.request(() => seen.push('kept'));
  pictures.cancel(gone);
  pictures.begin(10);
  assert.deepEqual(seen, ['kept']);
  assert.throws(() => view.later[0](), /a panel that is closed/, 'and it is still heard of');
});

test('with the map covered the frames of the display take over, and hand back when it draws again', () => {
  const view = display(), pictures = new PictureSteps({view, patience: 200}), seen = [];
  const step = at => {seen.push(at); pictures.request(step);};
  pictures.request(step);
  view.now = 16; pictures.begin(15);
  for (let at = 32; at <= 208; at += 16) view.refresh(at);
  assert.deepEqual(seen, [15], 'a late picture is waited for');
  view.refresh(224); view.refresh(240);
  assert.deepEqual(seen, [15, 224, 240]);
  view.now = 250; pictures.begin(249); view.refresh(256);
  assert.deepEqual(seen, [15, 224, 240, 249]);
});

test('a flight played back moves by the times of the pictures, however late the code comes round', () => {
  // What the page computes between two pictures takes 3 to 21 ms and used to end up in the step of the aircraft, times the pace.
  const view = display(), pictures = new PictureSteps({view}), panel = Object.create(PlanPanel.prototype), places = [];
  Object.assign(panel, {plan: {legs: [], totals: {duration_s: 9999}}, recorded: [{t: 0}], time: 0, speed: 8, timer: null, lastTick: null, controls: {},
    now: () => view.now, setTimer: run => pictures.request(run), clearTimer: id => pictures.cancel(id),
    showTransport() {}, emit() {places.push(this.time); return {done: false};}});
  const source = readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/planning/plan_panel.js', import.meta.url), 'utf8');
  assert.match(source, /tick\(at\)/);
  panel.lastTick = 0; panel.timer = pictures.request(at => panel.tick(at));
  for (let n = 1; n <= 40; n++) {view.now = n * 31.25 + [3, 21, 9, 14][n % 4]; pictures.begin(n * 31.25);}
  const steps = places.slice(1).map((time, i) => time - places[i]);
  assert.equal(places.length, 40);
  assert.ok(Math.max(...steps) - Math.min(...steps) < 1e-9 && Math.abs(steps[0] - .25) < 1e-9);
});

test('the map begins its pictures with the steps of the page, after the input and with the time of the picture', () => {
  const globe = readFileSync(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');
  const body = globe.slice(globe.indexOf('scene.initializeFrame=function'), globe.indexOf('What the render budget is told about the frames'));
  assert.ok(body.indexOf('frameClock.read') < body.indexOf('begin.apply'));
  assert.ok(body.indexOf('begin.apply') < body.indexOf('pictures?.begin(globe.frameShown)'));
  const app = readFileSync(new URL('../../../platform/web/app.js', import.meta.url), 'utf8');
  assert.match(app, /new ManualFlightSession\(\{\s*pictures,/);
  assert.match(app, /setTimer:step=>pictures\.request\(step\),clearTimer:id=>pictures\.cancel\(id\)/);
  assert.match(app, /globe\.pictures=pictures;/);
});

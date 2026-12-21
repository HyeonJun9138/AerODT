// AI Labs' split view (reality_view/block_comparison.js) and the interface sounds (2026-12-09 sound plan, table
// 10.13): its one button starts a flight, then pauses and resumes it, and says which by data-sound for
// shell/sound to read at the press; a finished course is heard done once; a collision asks for nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {FakeElement, fakeDocument} from './fake_dom.mjs';

const repo = new URL('../../../../', import.meta.url);
registerHooks({resolve(id, context, next) {
  if (id.startsWith('/visualization/')) return next(new URL('digital_twin/visualization/web/' + id.slice(15), repo).href, context);
  return next(id, context);
}});
const {BlockComparison} = await import(new URL('user_application/web/domains/drone/reality_view/block_comparison.js', repo).href);
const {ExposureClock} = await import(new URL('digital_twin/visualization/web/drone_street_motion.js', repo).href);

// The split view without its window: the parts a flight report and a processed exposure touch.
function splitView() {
  const heard = [], sent = [], origin = 'https://aerodt.test', source = {postMessage() {}};
  const doc = {...fakeDocument, defaultView: {CustomEvent: globalThis.CustomEvent}, dispatchEvent: event => {heard.push(event.detail); return true;}};
  const studio = {doc, session: 'one', text: ko => ko, send: message => sent.push(message), latest: null,
    win: {location: {origin}, performance: {now: () => 1000}, setTimeout: () => 1, clearTimeout() {}}};
  const fields = new Map(), dialog = new FakeElement('dialog');
  dialog.hasAttribute = name => name in dialog.attributes;
  const view = Object.assign(Object.create(BlockComparison.prototype), {studio, dialog, run: new FakeElement('button'), split: new FakeElement('button'),
    el: name => {if (!fields.has(name)) fields.set(name, new FakeElement('span')); return fields.get(name);},
    frame: {contentWindow: source}, frames: new Map(), exposures: [], arrivals: [], draws: [], cameraTimes: [],
    clock: new ExposureClock(), exposureIds: new WeakMap(), instruments() {}, present() {}, setFlightSettingsLocked() {}, arrange() {}});
  const exposure = (sequence, time) => ({origin, source, data: {type: 'aerodt.block.exposure', session: 'one', sequence, time}});
  return {view, heard, sent, exposure};
}
const report = (time_s, more = {}, course = {}) => ({time_s, phase: 'flying', paused: false, ...more,
  urban_course: {segment: 0, progress_m: time_s, planned_m: 490, complete: false, ...course}});

test('the split view\'s button says what its next press does: a start, then a pause, then a resume', () => {
  const {view, heard} = splitView();
  assert.equal(view.run.dataset.sound, undefined, 'before a flight it is the main button and sounds as one');
  view.flightState(report(1));
  assert.equal(view.run.dataset.sound, 'ui.off', 'in flight its press pauses');
  view.flightState(report(1.1, {paused: true}));
  assert.equal(view.run.dataset.sound, 'ui.on', 'paused, its press resumes');
  view.flightState(report(1.1, {paused: true}));
  view.flightState(report(1.2));
  assert.equal(view.run.dataset.sound, 'ui.off');
  // A collision is the flight sound's own: the page asks for no interface sound, and the button is out of use.
  view.flightState(report(1.3, {phase: 'collision'}));
  assert.equal(view.run.disabled, true);
  assert.deepEqual(heard, [], 'reports alone ask for no sound');
});

test('a finished course is heard done once, and the button is the start again', () => {
  const {view, heard, sent, exposure} = splitView();
  view.flightState(report(59));
  const landed = report(60, {phase: 'ready', grounded: true}, {complete: true});
  view.frames.set(7, landed);
  view.receive(exposure(7, 60));
  assert.deepEqual(heard, [{kind: 'ntf.done'}]);
  assert.equal(view.finished, true);
  assert.equal(view.run.dataset.sound, undefined, 'it flies again, as the main button');
  assert.deepEqual(sent, [{type: 'action', action: 'pause'}], 'the finished flight is held');
  // What follows the end (the hold's own report, a late exposure) changes neither.
  view.flightState({...landed, paused: true});
  view.frames.set(8, landed);
  view.receive(exposure(8, 60));
  assert.equal(heard.length, 1);
  assert.equal(view.run.dataset.sound, undefined);
});

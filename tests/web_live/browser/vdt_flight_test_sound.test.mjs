import {browserResourceFile} from './web_resource_paths.mjs';
// VehicleTwin's flight test run (flight_sim_studio.js, poll): the end of a run is heard by whoever watched it
// running, once, with how long it ran (2026-12-09 sound plan, table 10.11). What the sound is, and that a run
// under three seconds gets the short one, is interface_sound.test.mjs's.
import test from 'node:test';
import assert from 'node:assert/strict';

const web = name => browserResourceFile('/static/'+name);
const {FlightSimStudio} = await import(web('domains/uam/vehicle_vdt/flight_sim_studio.js').href);

const running = elapsed_s => ({id: 'T1', status: 'running', cases: [], progress: {share: .5, done: 0, total: 2, ...(elapsed_s === undefined ? {} : {elapsed_s})}});
const ended = status => ({id: 'T1', status, cases: []});

// The run screen follows the answers given, one a poll; the page's document records the sounds asked for.
async function follow(answers, {reviewing = false} = {}) {
  const heard = [], timers = [];
  const document = {defaultView: {CustomEvent: globalThis.CustomEvent}, dispatchEvent: event => {heard.push(event.detail); return true;}};
  const window = {
    fetch: async () => {
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return {ok: true, status: 200, json: async () => answer};
    },
    setTimeout: fn => {timers.push(fn); return timers.length;}, clearTimeout() {}};
  const page = Object.assign(Object.create(FlightSimStudio.prototype), {document, window, active: true, view: 'run', testId: 'T1',
    reviewingRun: reviewing, paintRun() {}, paintActions() {}, note() {}, loadRecent: async () => {}, show(view) {this.view = view;}});
  const settle = () => new Promise(resolve => setImmediate(resolve));
  page.poll();
  await settle();
  while (timers.length) {timers.shift()(); await settle();}
  return {heard, page};
}

test('a run watched to its end is heard done, once, with how long the server says it ran', async () => {
  const {heard, page} = await follow([running(1.5), running(40), running(65.5), ended('done')]);
  assert.deepEqual(heard, [{kind: 'ntf.done', elapsedMs: 65500}]);
  assert.equal(page.view, 'results');
  // A short run carries its short time, which shell/sound answers with the short sound.
  assert.deepEqual((await follow([running(.5), ended('done')])).heard, [{kind: 'ntf.done', elapsedMs: 500}]);
  // A server that does not say how long: the finished job's sound, never mistaken for a short one.
  const [unknown] = (await follow([running(), ended('done')])).heard;
  assert.equal(unknown.kind, 'ntf.done');
  assert.equal(Number.isFinite(unknown.elapsedMs), false);
});

test('a run found already over, one the viewer stopped and one only looked back at say nothing', async () => {
  assert.deepEqual((await follow([ended('done')])).heard, [], 'nobody watched it running');
  assert.deepEqual((await follow([running(12), ended('stopped')])).heard, [], 'the viewer stopped it');
  assert.deepEqual((await follow([ended('done')], {reviewing: true})).heard, []);
  assert.deepEqual((await follow([new Error('서버 응답 오류')], {reviewing: true})).heard, []);
});

test('a run cut short, or one whose state can no longer be read, is an error', async () => {
  assert.deepEqual((await follow([running(12), ended('interrupted')])).heard.map(detail => detail.kind), ['ntf.error']);
  assert.deepEqual((await follow([running(12), new Error('서버 응답 오류')])).heard, [{kind: 'ntf.error'}]);
});

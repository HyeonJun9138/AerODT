// GPS 끊김 시험 in the reality view (2026-12-13): once GPS is lost in the flight window, the down lens's pictures go
// to the server's visual position fix and the map draws where they put the aircraft as a ring, with how far that is
// from the truth (visual_fix_link.js, visual_fix_mark.js, street_panel.js setVisualFix). The server side is
// project_support/tests/web_live/test_drone_visual_fix_live.py; the whole flight in a browser,
// data/workspace/logs/runs/20261212-weekend/tools/visual_fix_check.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';

const repo = new URL('../../../../', import.meta.url);
const folder = 'user_application/web/domains/drone/reality_view/';
const read = name => readFileSync(new URL(folder + name, repo), 'utf8').replaceAll('\r\n', '\n');
const hooks = registerHooks({resolve(id, context, next) {
  const three = new URL('project_support/environment/visual_assets/node_modules/three/', repo);
  if (id === 'three') return next(new URL('build/three.module.js', three).href, context);
  return next(id, context);
}});
const {VisualFixLink} = await import(new URL(folder + 'visual_fix_link.js', repo).href);
const {VisualFixMark} = await import(new URL(folder + 'visual_fix_mark.js', repo).href);
const T = await import('three');
hooks.deregister();

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// A worker that answers each picture as `answer(query)` says, and keeps what it was sent.
function fakeWorker(answer) {
  const sent = [];
  const worker = {sent, postMessage({id, picture, query, timeoutMs}, transfer) {
    sent.push({query, timeoutMs, transferred: transfer.includes(picture)});
    const reply = answer(query, sent.length);
    setTimeout(() => worker.onmessage?.({data: {id, ...reply}}), 5);
  }, terminate() {worker.terminated = true;}};
  return worker;
}
const flight = (time_s, altitude_m = 7, extra = {}) => ({time_s, altitude_m, north_m: 4, east_m: -2, heading_deg: 210,
  pitch_deg: 2, roll_deg: -1, phase: 'flying', ...extra});
const picture = () => Promise.resolve({width: 448, height: 448, close() {this.closed = true;}});
const result = (error_m = .4) => ({status: 200, result: {north: 14.9, east: -344.6, offset_m: [.3, -.2], spread_m: .6,
  error_m, inertial_error_m: 3.2, odometry_error_m: 9, peak: .21, matched: true, gated: false, searched: false, seconds: 2}});

test('GPS lost: pictures go one at a time from where GPS last had the aircraft, and the answer is shown', async () => {
  const told = [], worker = fakeWorker(() => result());
  const link = new VisualFixLink({session: () => 'f00d', launch: [10.87, -342.81], onChange: shown => told.push(shown),
    worker: () => worker});
  link.offer(flight(1), picture);
  assert.equal(worker.sent.length, 0, 'nothing is sent while GPS works');
  link.set(true);
  assert.deepEqual(link.shown(), {status: 'waiting', detail: ''});
  link.offer(flight(1.2, 2), picture);
  assert.equal(worker.sent.length, 0, 'not on the pad: the ground view needs height');
  link.offer(flight(2), picture);
  link.offer(flight(2.04), picture);
  assert.equal(worker.sent.length, 0, 'the picture is taken asynchronously');
  await wait(30);
  assert.equal(worker.sent.length, 1, 'one at a time');
  const first = worker.sent[0];
  assert.equal(first.query.start, '1');
  assert.equal(first.query.session, 'f00d-1');
  assert.equal(first.query.north_m, (10.87 + 4).toFixed(3), 'site metres: the launch point and the flight\'s own');
  assert.equal(first.query.east_m, (-342.81 - 2).toFixed(3));
  assert.equal(first.query.altitude_m, '7.000');
  assert.equal(first.query.heading_deg, '210.000');
  assert.ok(first.transferred && first.timeoutMs > 60000, 'the first waits for the worker to start');
  assert.equal(link.shown().status, 'running');
  assert.equal(link.shown().error_m, .4);
  assert.deepEqual(link.shown().offset_m, [.3, -.2]);
  assert.ok(told.some(shown => shown?.status === 'starting'));
  link.offer(flight(2.1), picture);
  await wait(20);
  assert.equal(worker.sent.length, 1, 'no more than about eight a second');
  await wait(110);
  link.offer(flight(2.3), picture);
  await wait(30);
  assert.equal(worker.sent.length, 2);
  assert.equal(worker.sent[1].query.start, undefined, 'the same filter goes on');
  assert.equal(worker.sent[1].query.session, 'f00d-1');
  assert.ok(worker.sent[1].timeoutMs < 10000);
  link.dispose();
});

test('GPS back: the server lets the filter go, and nothing more is shown or sent', async () => {
  const deleted = [], fetched = globalThis.fetch;
  globalThis.fetch = (url, init) => {deleted.push([String(url), init?.method]);return Promise.resolve({ok: true});};
  try {
    const told = [], worker = fakeWorker(() => result());
    const link = new VisualFixLink({session: () => 'cafe', onChange: shown => told.push(shown), worker: () => worker});
    link.set(true);
    link.offer(flight(5), picture);
    await wait(30);
    link.set(false);
    assert.equal(link.shown(), null);
    assert.equal(told.at(-1), null);
    assert.deepEqual(deleted, [['/api/v1/drone/urban/visual-fix?session=cafe-1', 'DELETE']]);
    await wait(130);
    link.offer(flight(6), picture);
    await wait(30);
    assert.equal(worker.sent.length, 1);
    // Lost again: a new filter, from where the aircraft is then.
    link.set(true);
    link.offer(flight(7), picture);
    await wait(30);
    assert.equal(worker.sent.at(-1).query.start, '1');
    assert.equal(worker.sent.at(-1).query.session, 'cafe-3');
    link.dispose();
  } finally {
    globalThis.fetch = fetched;
  }
});

test('without a visual fix on the server it says so and asks again only later; a new flight starts a new filter', async () => {
  let unavailable = true;
  const worker = fakeWorker(() => unavailable ? {status: 503, detail: 'No visual fix package installed'} : result());
  const link = new VisualFixLink({session: () => 'beef', worker: () => worker});
  link.set(true);
  link.offer(flight(3), picture);
  await wait(30);
  assert.equal(link.shown().status, 'unavailable');
  assert.equal(link.shown().detail, 'No visual fix package installed');
  await wait(130);
  link.offer(flight(3.5), picture);
  await wait(30);
  assert.equal(worker.sent.length, 1, 'not asked again at once');
  unavailable = false;link.retryAt = 0;
  link.offer(flight(4), picture);
  await wait(30);
  assert.equal(link.shown().status, 'running');
  // The flight's clock went back: another flight in the same windows.
  await wait(130);
  link.offer(flight(.9), picture);
  await wait(30);
  assert.equal(worker.sent.at(-1).query.start, '1');
  assert.notEqual(worker.sent.at(-1).query.session, worker.sent.at(-2).query.session);
  link.dispose();
  assert.ok(worker.terminated);
});

test('the ring stands where the map draws the aircraft\'s ground mark, moved by the estimate\'s offset', () => {
  const layer = new T.Group(), pad = new T.Object3D();
  layer.position.set(100, 0, -50);layer.add(pad);pad.position.set(3, .13, -4);
  const mark = new VisualFixMark();layer.add(mark);layer.updateMatrixWorld(true);
  assert.equal(mark.visible, false);
  assert.equal(mark.layers.mask, 1 << 1, 'drawn with the map\'s marks, also over a photograph');
  mark.show({status: 'running', offset_m: [2, -1.5], spread_m: 3, error_m: 2.5}, pad);
  assert.equal(mark.visible, true);
  const camera = new T.PerspectiveCamera(60, 1, .1, 1000);camera.position.set(100, 60, 10);camera.lookAt(103, 0, -54);
  camera.updateMatrixWorld(true);
  mark.onBeforeRender(null, null, camera);
  // North is up the map (-z), east to the right (+x).
  assert.deepEqual([mark.position.x, mark.position.z], [3 - 1.5, -4 - 2]);
  assert.equal(mark.scale.x, 3, 'as wide as the filter is spread');
  const world = new T.Vector3().setFromMatrixPosition(mark.matrixWorld);
  assert.deepEqual([world.x, world.z], [101.5, -56]);
  mark.setSize(4);mark.onBeforeRender(null, null, camera);
  assert.equal(mark.scale.x, 1.15 * 4, 'never narrower than the map\'s marks at that distance');
  mark.show(null, pad);
  assert.equal(mark.visible, false);
  mark.show({status: 'running', offset_m: [NaN, 0], spread_m: 1}, pad);
  assert.equal(mark.visible, false);
  mark.dispose();
});

test('the switch stays usable in flight, the exposure is offered while its down lens is drawn, and the words are short', () => {
  const block = read('block_comparison.js'), urban = read('urban_flight.js'), receiver = read('receiver.js');
  const panel = read('street_panel.js'), link = read('visual_fix_link.js'), mark = read('visual_fix_mark.js');
  assert.match(block, /<input type="checkbox" data-gps-denied><span>\$\{t\('GPS 끊김','GPS denied'\)\}/);
  const locked = block.match(/setFlightSettingsLocked\(locked\)\{\n\s*for\(const control of \[([^\]]*)\]/)[1];
  assert.ok(!locked.includes('gpsDenied'), 'GPS can be lost in flight: the switch is not locked with the settings');
  assert.ok(locked.includes('this.record'));
  assert.match(block, /visualFix:this\.visualFixShown\?\?null/);
  assert.match(receiver, /street\.setVisualFix\?\.\(d\.visualFix\?\?null\);\n\s*street\.present\(/);
  const capture = urban.slice(urban.indexOf('  async capture('));
  assert.ok(capture.indexOf('this.onDownLens?.(state)') > capture.indexOf("else this.captureMounts(state,0,count,liveStreet)"));
  assert.ok(capture.indexOf('this.onDownLens?.(state)') < capture.indexOf('readImagePixels'));
  assert.match(urban, /downLensPicture\(\)\{[\s\S]*mount\.id==='down'[\s\S]*createImageBitmap\(this\.sensor\.renderer\.domElement,\(index%columns\)\*size,Math\.floor\(index\/columns\)\*size,size,size\)/);
  assert.match(panel, /  setVisualFix\(fix\)\{/);
  // On screen: short noun phrases, no middle dot.
  const method = panel.slice(panel.indexOf('  setVisualFix(fix){'), panel.indexOf('  // The map\'s viewpoint and the moment'));
  for (const source of [method, link, mark, block.slice(block.indexOf('  showVisualFix(shown){'), block.indexOf('  reportExposure(state){'))])
    assert.ok(!source.includes('·'));
  for (const words of ['GPS 끊김', '영상 위치 ', '영상 위치 준비', '영상 위치 불가', '오차 ', '관성 ', '준비 중', '이륙 후 시작', '사용 불가'])
    assert.ok((method + block).includes(words), words);
});

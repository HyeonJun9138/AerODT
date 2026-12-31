// While a flight's reports are late the map asks for nothing new, and comes back a step at a time
// (visualization/web/map_request_gate.js). 2026-11-30 user report: the flight hitches
// whenever a new area of photo buildings comes in.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MAP_GATE, MapRequestGate} from '../../../visualization/web/map_request_gate.js';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const KEY = 'dash.test:8766';
const scheduler = () => ({maximumRequests: 48, maximumRequestsPerServer: 18, requestsByServer: {[KEY]: 6, 'tiles.example:443': 12}});
const gate = s => new MapRequestGate(s, {origin: 'http://dash.test:8766'});

test('a loading city queues one more batch without overriding a busy flight or other hosts',()=>{
  const s=scheduler(),g=gate(s);
  g.prepareCity(true);
  assert.equal(s.requestsByServer[KEY],12);
  assert.equal(s.maximumRequests,48);
  g.observe(.4,1000);
  g.prepareCity(true);
  assert.equal(s.requestsByServer[KEY],0);
  g.release();
  assert.deepEqual(s,scheduler());
  g.prepareCity(true);g.prepareCity(false);
  assert.deepEqual(s,scheduler());
  g.prepareCity(true);g.release();
  assert.deepEqual(s,scheduler());
  s.requestsByServer[KEY]=3;
  g.prepareCity(true);g.release();
  assert.equal(s.requestsByServer[KEY],3);
});

test('on a clear line the scheduler is left exactly as it was', () => {
  const s = scheduler(), g = gate(s);
  for (let now = 0; now < 5000; now += 16) assert.equal(g.observe(.03 + .05 * ((now / 16) % 2), now), MAP_GATE.full);
  assert.deepEqual(s, scheduler());
  assert.equal(g.closures, 0);
});

test('late reports hold the map back: one request at a time, and none at all when they are later still', () => {
  const s = scheduler(), g = gate(s);
  assert.equal(g.observe(MAP_GATE.lateS + .01, 1000), 1);
  assert.equal(s.requestsByServer[KEY], 1);
  assert.equal(s.maximumRequests, MAP_GATE.each);
  assert.equal(s.requestsByServer['tiles.example:443'], 12, 'another host keeps its own number; the total bounds it');
  assert.equal(g.observe(MAP_GATE.heldS + .01, 1016), 0);
  assert.equal(s.requestsByServer[KEY], 0);
  assert.equal(s.maximumRequests, 0);
  // A report on time in between does not open it again at once.
  assert.equal(g.observe(.04, 1032), 0);
  assert.equal(g.closures, 1);
});

test('once the reports are on time the map comes back a step at a time, one short of where it was', () => {
  const s = scheduler(), g = gate(s);
  g.observe(.5, 1000);
  const seen = [];
  for (let now = 1016; now < 1000 + MAP_GATE.clearMs + MAP_GATE.full * MAP_GATE.stepMs + 100; now += 16) {
    const level = g.observe(.04, now);
    if (seen.at(-1)?.level !== level) seen.push({level, now});
  }
  assert.deepEqual(seen.map(step => step.level), [0, 1, 2, 3, 4, 5], 'a line that filled once is asked for one request fewer');
  assert.ok(seen[1].now - 1000 >= MAP_GATE.clearMs, 'not before the line has been clear a while');
  for (let k = 2; k < seen.length; k++) assert.ok(seen[k].now - seen[k - 1].now >= MAP_GATE.stepMs);
  assert.equal(s.requestsByServer[KEY], 5);
  // On time for a good while: the last step is earned back, and the scheduler has its own numbers again.
  let now = 1016 + MAP_GATE.clearMs + MAP_GATE.full * MAP_GATE.stepMs;
  for (const end = now + MAP_GATE.regainMs + MAP_GATE.stepMs + 100; now < end; now += 16) g.observe(.04, now);
  assert.equal(g.level, MAP_GATE.full);
  assert.deepEqual(s, scheduler());
});

test('a line that keeps filling settles at two requests at a time, never fewer', () => {
  const s = scheduler(), g = gate(s);
  let now = 0;
  for (let episode = 0; episode < 12; episode++) {
    g.observe(.5, now);
    for (const end = now + 4000; now < end; now += 16) g.observe(.04, now);
  }
  assert.equal(g.ceiling, MAP_GATE.floor);
  assert.equal(g.level, MAP_GATE.floor);
  assert.equal(s.requestsByServer[KEY], MAP_GATE.floor);
  assert.equal(g.closures, 12);
  // Late pictures of one hold-up count once.
  const one = gate(scheduler());
  for (let at = 0; at < 300; at += 16) one.observe(.4, at);
  assert.equal(one.closures, 1);
  assert.equal(one.ceiling, MAP_GATE.full - 1);
  g.release();
  assert.deepEqual(s, scheduler());
});

test('a paused flight, no flight and a closed view give the map the line', () => {
  const s = scheduler(), g = gate(s);
  g.observe(.5, 1000);
  for (let now = 1016; now < 6000; now += 16) g.observe(NaN, now);
  assert.equal(g.level, MAP_GATE.full);
  g.observe(.5, 7000);
  g.release();
  assert.deepEqual(s, scheduler());
  // A scheduler with no number of its own for the dashboard gets none left behind.
  const bare = {maximumRequests: 50, maximumRequestsPerServer: 18, requestsByServer: {}}, other = gate(bare);
  other.observe(.2, 1000);
  assert.equal(bare.requestsByServer[KEY], 1);
  other.release();
  assert.deepEqual(bare, {maximumRequests: 50, maximumRequestsPerServer: 18, requestsByServer: {}});
  // Nothing to bound: nothing done.
  assert.equal(new MapRequestGate(null).observe(.5, 1000), MAP_GATE.full);
});

test('the flight room tells the gate how old the newest report was at every picture', () => {
  const studio = read('solutions/aam/flight_simulation/ui/drone_studio.js'), scene = read('solutions/aam/flight_simulation/ui/drone_scene.js');
  assert.match(scene, /import \{MapRequestGate\} from '\/visualization\/map_request_gate\.js';/);
  assert.match(scene, /this\.mapGate = new MapRequestGate\(C\.RequestScheduler\);/);
  const destroy = scene.slice(scene.indexOf('  destroy() {'));
  assert.match(destroy, /this\.surround\.stop\(\);[^{}]*?this\.mapGate\.release\(\);/);
  assert.equal(destroy.match(/this\.mapGate\.release\(\);/g)?.length, 1);
  // Timings may be sampled between the gate and the draw. No intervening
  // branch or second draw may bypass the current frame's request budget.
  assert.match(studio, /this\.scene\.mapGate\.observe\(this\.state && !state\.paused \? this\.timeline\.age \?\? NaN : NaN, time\);\s+(?:const \w+ = (?![^;]*this\.scene\.render)[^;{}]+;\s+)*this\.scene\.render\(state, time,/);
  assert.match(scene, /const warmCity = [^;]*this\.mapGate\.level > 2/);
  assert.match(scene, /this\.warmFlightView\(0, state, warmCity && this\.view !== 'ground', time\)/);
  assert.match(scene, /this\.warmFlightView\(1, state, warmCity && this\.view === 'fpv', time\)/);
  const timeline = read('solutions/aam/flight_simulation/ui/flight_timeline.js');
  assert.match(timeline, /const age = this\.age = \(mapped - last\.time\)\/this\.rate;/);
});

test('a few places can be left free for whoever asks next', () => {
  const scheduler = {maximumRequests: 50, requestsByServer: {'dash:443': 12}}, gate = new MapRequestGate(scheduler, {origin: 'https://dash'});
  const seen = places => gate.leaving(places, () => scheduler.requestsByServer['dash:443']);
  assert.equal(seen(4), 8);assert.equal(seen(0), 12);assert.equal(seen(12), 12, 'never all of them');
  assert.throws(() => gate.leaving(4, () => {throw new Error('no');}));assert.equal(scheduler.requestsByServer['dash:443'], 12);
});

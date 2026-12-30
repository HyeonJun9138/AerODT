import test from 'node:test';
import assert from 'node:assert/strict';
import {pageDocument} from './page_dom.mjs';
import {FlightControlBar} from '../../../platform/web/flight_control_bar.js';
import {flightSpan} from '../../../platform/web/flight_span.js';

const leg = (stage, start_s, end_s) => ({stage, stage_label: stage, name: stage, start_s, end_s, duration_s: end_s - start_s});
const PLAN = {vehicle: {id: 'T1'}, departure: {name: '잠실'}, arrival: {name: '여의도'},
  legs: [leg('gate_out', 0, 10), leg('takeoff', 10, 20), leg('cruise', 20, 40), leg('landing', 40, 50), leg('charge', 50, 110)],
  totals: {duration_s: 110, flight_duration_s: 50, air_distance_m: 15020}};
const recorded = Array.from({length: 111}, (_, i) => ({time_s: i, leg_index: i < 10 ? 0 : i < 20 ? 1 : i < 40 ? 2 : i < 50 ? 3 : 4, battery_pct: 100 - i / 5}));
const at = (time_s, more = {}) => ({...recorded[time_s], stage: PLAN.legs[recorded[time_s].leg_index].stage, position: {altitude_m: 120}, speed_mps: 50, ...more});

function harness(actions = {}, plan = PLAN) {
  const document = pageDocument(), host = document.createElement('div');
  document.body.append(host);
  const bar = new FlightControlBar({document, host, actions: {speeds: [1, 2, 4, 8], groundAt: () => 20, ...actions}});
  bar.show(plan, {run_id: 'r1'}, recorded);
  const read = id => host.querySelector(`[data-reading="${id}"]`)?.textContent;
  const buttons = () => host.querySelectorAll('button').filter(node => { for (let up = node; up && up !== host; up = up.parentNode) if (up.hidden) return false; return true; })
    .map(node => node.getAttribute('aria-label') ?? node.textContent);
  return {document, host, bar, read, buttons, word: () => host.querySelector('.flight-strip__word').textContent};
}

test('the strip reads height, speed and battery, and says the stage with the time that is left', () => {
  const {bar, read, word} = harness();
  bar.transport({playing: false, speed: 1}); bar.update(at(30));
  assert.match(read('height'), /고도100m/); assert.match(read('speed'), /속도180km\/h/); assert.match(read('battery'), /배터리94%/);
  assert.equal(word(), '순항, 남은 시간 00:20', 'the charging at the gate is not counted');
  bar.update(at(5));
  assert.match(read('height'), /고도0m/, 'an aircraft that stands is at 0');
  assert.equal(word(), '지상 이동, 남은 시간 00:45');
});

test('pause and play are one control, the speed has its list, and the way out is one', () => {
  const asked = [], {bar, host, buttons} = harness({toggle: () => asked.push('toggle'), dismiss: () => asked.push('end')});
  bar.transport({playing: true, speed: 4}); bar.update(at(30));
  assert.deepEqual(buttons(), ['일시정지', '배속 ×4', '비행 종료']);
  bar.transport({playing: false, speed: 4});
  assert.deepEqual(buttons(), ['재생', '배속 ×4', '비행 종료']);
  host.querySelector('.flight-strip__play button').click(); host.querySelector('.flight-strip__end button').click();
  assert.deepEqual(asked, ['toggle', 'end']);
  assert.equal(host.querySelectorAll('.adt-btn--primary').filter(node => !node.hidden).length, 0, 'the pause is not the blue button');
});

test('while it still stands or rolls the take-off is one press away', () => {
  const asked = [], {bar, host, buttons} = harness({scrub: seconds => asked.push(seconds)});
  bar.transport({playing: true, speed: 1}); bar.update(at(3));
  assert.ok(buttons().includes('이륙부터'));
  host.querySelector('.adt-btn--primary').click(); assert.deepEqual(asked, [10]);
  bar.update(at(12)); assert.ok(!buttons().includes('이륙부터'));
  bar.update(at(3)); assert.ok(buttons().includes('이륙부터'), 'and again after going back');
});

test('the timeline carries the stages and moves the flight', () => {
  const asked = [], {bar, host} = harness({scrub: seconds => asked.push(seconds)});
  bar.update(at(30));
  assert.equal(host.querySelectorAll('.flight-strip__marks i').length, 3, 'one mark at the beginning of each later stage of the flight');
  const seek = host.querySelector('.flight-strip__seek');
  assert.equal(Number(seek.max ?? seek.getAttribute('max')), 50);
});

test('without passengers the flight counts from the take-off to the touchdown, and the way to the stand plays on behind the result', () => {
  const pad = {...PLAN, vehicle: {id: 'T1', passengers: 0}, legs: [...PLAN.legs.slice(0, 3), leg('landing', 40, 45), leg('gate_in', 45, 50), PLAN.legs[4]]};
  const {bar, host, read, word, buttons} = harness({}, pad);
  bar.transport({playing: false, speed: 1}); bar.update(at(30));
  const seek = host.querySelector('.flight-strip__seek');
  assert.equal(bar.from, 10); assert.equal(Number(seek.max ?? seek.getAttribute('max')), 35); assert.equal(bar.clockText, '00:20 / 00:35');
  assert.equal(word(), '순항, 남은 시간 00:15');
  bar.update(at(45)); assert.match(read('time'), /비행 시간0:35/); assert.ok(buttons().includes('다시 보기'));
  assert.equal(new Set([bar.duration, flightSpan(pad).until]).size, 1); assert.deepEqual(flightSpan({...pad, vehicle: {passengers: 2}}), {from: 0, until: 50}, 'with passengers from the stand to the stand');
});

test('the end shows what the flight came to, once more or its record', () => {
  const asked = [], replayed = {again: () => asked.push('again'), dismiss: () => asked.push('back'), records: () => asked.push('records')};
  for (const [replay, way] of [[false, 'records'], [true, 'back']]) {
    asked.length = 0;
    const {bar, host, read, buttons} = harness({...replayed, replay: () => replay});
    bar.transport({playing: true, speed: 1}); bar.update(at(50));
    assert.match(read('time'), /비행 시간0:50/); assert.match(read('distance'), /비행 거리15\.0km/); assert.match(read('left'), /남은 배터리90%/);
    assert.deepEqual(buttons(), ['다시 보기', '비행 기록']);
    host.querySelectorAll('.flight-strip__steps button').filter(node => !node.hidden).forEach(node => node.click());
    assert.deepEqual(asked, ['again', way]);
    bar.update(at(30)); assert.ok(buttons().includes('비행 종료'), 'going back in time brings the flight back');
  }
});

test('people on their way to the aircraft are counted', () => {
  const {bar, word} = harness({}, {...PLAN, boarding: {count: 2, duration_s: 8, release_s: [0, 2], walk_s: 2, enter_s: 1}});
  bar.transport({playing: false, speed: 1}); bar.update(at(4));
  assert.equal(word(), '승객 탑승 1/2, 남은 시간 00:46');
});

test('one strip stands on a stage: a second flight takes the place, the same run keeps it', () => {
  const {bar, host, document} = harness(), root = bar.root;
  bar.show(PLAN, bar.run, recorded); assert.equal(bar.root, root);
  const second = new FlightControlBar({document, host, actions: {speeds: [1]}});
  second.show(PLAN, {run_id: 'r2'}, recorded);
  assert.equal(host.children.length, 1); assert.equal(bar.root, null);
  second.destroy(); assert.equal(host.children.length, 0);
});

test('in the cockpit the strip is small', () => {
  const {bar} = harness();
  bar.setSeated(true); assert.equal(bar.root.dataset.compact, 'yes');
  bar.setSeated(false); assert.notEqual(bar.root.dataset.compact, 'yes');
  assert.equal(bar.clockText, '00:00 / 00:50');
});

// The time of a timetable (planning/day_time.js), the letters on its colours, and what stands beside the map of a mission.
import test from 'node:test';
import assert from 'node:assert/strict';
import {miniDocument} from './shell_dom.mjs';
import {DayTime, airTime, airTraffic, clockOf, seatGroup} from '../../../solutions/aam/integrated_operations/ui/planning/day_time.js';
import {inkOn} from '../../../solutions/aam/integrated_operations/ui/planning/schedule_gantt.js';
import {MissionOverview} from '../../../solutions/aam/flight_simulation/ui/mission/mission_overview.js';

const flight = (from, to, seats, more = {}) => ({off_block_s: from - 120, lift_off_s: from, touchdown_s: to, in_block_s: to + 120, seat_capacity: seats, ...more});

test('a flight is in the air from its lift-off to its touchdown, or as near to them as the timetable knows', () => {
  assert.deepEqual(airTime(flight(25200, 25800, 4)), [25200, 25800]);
  assert.deepEqual(airTime({off_block_s: 25200, in_block_s: 26100}), [25200, 26100]);
  assert.deepEqual(airTime({off_block_s: 25200, touchdown_s: 25000, in_block_s: 26100}), [25200, 26100], 'a touchdown before the lift-off is no touchdown');
  assert.equal(airTime({off_block_s: 25200}), null); assert.equal(airTime({off_block_s: '', in_block_s: 26100}), null); assert.equal(airTime(null), null);
});

test('the traffic of a day is counted minute by minute, by seats, over whole hours', () => {
  const day = airTraffic([flight(25200, 25800, 2), flight(25500, 26100, 4), flight(25500, 26100, 6), {off_block_s: 90000}]);
  assert.deepEqual([day.start, day.end, day.most], [21600, 28800, 3]);
  const at = time => (time - day.start) / 60;
  assert.deepEqual([day.total[at(25140)], day.total[at(25200)], day.total[at(25500)], day.total[at(25740)], day.total[at(25800)], day.total[at(26100)]], [0, 1, 3, 3, 2, 0]);
  assert.deepEqual(day.parts.map(part => part[at(25500)]), [1, 1, 1]);
  assert.deepEqual(airTraffic([]), {start: 0, end: 0, total: [], parts: [[], [], []], most: 0});
});

test('seats fall into the three classes and a time after midnight says so', () => {
  assert.deepEqual([1, 2, 4, 6, 9, undefined].map(seatGroup), [0, 0, 1, 2, 2, 1]);
  assert.deepEqual([0, 25260, 86340, 90000].map(clockOf), ['00:00', '07:01', '23:59', '+1일 01:00']);
});

test('letters on a colour are the ones that read better on it', () => {
  for (const [colour, ink] of [['#8459d8', '#ffffff'], ['#0a66aa', '#ffffff'], ['#12a08c', '#0b1620'], ['#32b487', '#0b1620'], ['#499fe3', '#0b1620'], ['none', '#ffffff']]) assert.equal(inkOn(colour), ink, colour);
});

test('the strip opens a minute before the first lift-off, plays the day on and stops at its end', () => {
  const document = miniDocument(), waiting = []; document.defaultView = {requestAnimationFrame: fn => waiting.push(fn), cancelAnimationFrame() {waiting.length = 0;}};
  const told = [], strip = new DayTime({document, onTime: (time, playing) => told.push([time, playing])});
  strip.set([flight(25200, 25800, 4), flight(28000, 28700, 2)]);
  assert.equal(strip.now, 25140); assert.equal(strip.inTheAir(25500), 1); assert.equal(strip.playing, false);
  strip.play(); assert.equal(strip.playing, true);
  let clock = 1000; const frame = ms => {const next = waiting.splice(0); clock += ms; for (const fn of next) fn(clock);};
  frame(0); const first = strip.now; frame(100); assert.ok(Math.abs(strip.now - first - 18) < .001, 'a tenth of a second shows eighteen seconds of the day'); assert.deepEqual(told.at(-1), [strip.now, true]);
  strip.seek(32390); frame(100); assert.equal(strip.now, 32400); assert.equal(strip.playing, false); assert.deepEqual(told.at(-1), [32400, false]);
  strip.play(); assert.equal(strip.now, 25140, 'played again it begins with the first flight'); strip.pause(); assert.equal(waiting.length, 0);
  strip.set([]); strip.play(); assert.equal(strip.playing, false, 'a day without a flight does not play');
});

test('the facts of the aircraft stand beside the map, and who flies together while the panel is open', () => {
  const document = miniDocument(), stage = document.createElement('div'), card = document.createElement('div'), bar = document.createElement('div'), names = document.createElement('div');
  bar.append(names);
  const beside = new MissionOverview({document, window: {}, stage, card}), state = facts => ({craft: {name: 'KP-2A', item: {facts}}, from: null, seats: 4, way: 'free', limits: {to: ''}});
  const read = facts => {beside.paint(state(facts), {places: [], reach: {}}); return beside.facts.children.map(row => row.children.map(part => part.textContent).join(' '));};
  assert.deepEqual(read({span: 10.04, mass: 2192.76, rotors: 4, minutes: 30}), ['너비 10.0 m', '이륙 중량 2,193 kg', '로터 4개', '체공 시간 30분']);
  assert.deepEqual(read({span: .41884, mass: .28, rotors: 4, minutes: 22}), ['너비 42 cm', '이륙 중량 280 g', '로터 4개', '체공 시간 22분']);
  assert.deepEqual(read({span: 2.4, mass: 3.9}), ['너비 2.4 m', '이륙 중량 3.9 kg']); assert.deepEqual(read(undefined), []); assert.equal(beside.facts.hidden, true);
  names.hidden = false; assert.equal(beside.seatGuests(names, bar), false, 'on a narrow stage the names stay over the bar');
  beside.seat(1600); assert.equal(beside.open, true); assert.equal(beside.seatGuests(names, bar), true); assert.equal(names.parentNode, beside.guests); assert.equal(beside.guests.hidden, false);
  beside.panel.set(false); assert.equal(beside.seatGuests(names, bar), true); assert.equal(names.parentNode, bar); assert.equal(beside.guests.hidden, true);
  names.hidden = true; beside.panel.set(true); assert.equal(beside.seatGuests(names, bar), false); assert.equal(beside.guests.hidden, true);
  beside.destroy();
});

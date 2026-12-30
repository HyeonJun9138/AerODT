import test from 'node:test';
import assert from 'node:assert/strict';
import {MONITORED, MonitoredDay, flightsCsv} from '../../../solutions/aam/integrated_operations/ui/analysis/monitored_day.js';

const flight = (id, aircraft, origin, destination, scheduled, late, extra = {}) => ({id, aircraft, seats: 4, origin, destination, scheduled, departure: scheduled + 20, takeoff: scheduled + 200, planned_landing: scheduled + 900, arrival: scheduled + 900 + late, in_block: scheduled + 1100 + late,
  departure_fato: 'F1', arrival_fato: 'F2', stand_energy: [[scheduled + 1100, 61, 'connecting'], [scheduled + 1500, 95, 'complete']], ...extra});
const day = {ports: {A: {name: '잠실'}, B: {name: '용산, 역'}, C: {name: '빈 곳'}}, flights: [flight('F2', 'U1', 'B', 'A', 30000, 400), flight('F1', 'U1', 'A', 'B', 25200, -60), flight('F3', 'U2', 'A', 'B', 32000, 10)]};
const make = (answers = {}) => {const calls = []; return {calls, own: new MonitoredDay(async url => {calls.push(url); if (url.endsWith('/clock')) return {revision: 'r1'}; if (answers.fail) throw new Error('503'); return day;})};};
const at = (path = '', words = {}) => `/api/simulation/analysis${path}?${new URLSearchParams({recording: MONITORED, ...words})}`;

test('the monitored day answers as a recorded one, and says nothing of what it does not hold', async () => {
  const {own, calls} = make(), report = await own.read(at());
  assert.equal(report.available, true); assert.equal(report.totals.completed, 3); assert.equal(Math.round(report.totals.on_time_pct), 67); assert.equal(report.totals.transported_passengers, undefined);
  assert.deepEqual(report.delay_bins.map(item => item.count), [1, 1, 1, 0, 0]); assert.deepEqual(report.vertiports.map(port => port.id), ['A', 'B'], 'a vertiport without a flight is left out');
  await own.read(at()); assert.equal(calls.length, 2, 'the day is read once');
});
test('a graph leads to the flights behind it, a flight tells its course with its battery', async () => {
  const {own} = make();
  assert.deepEqual((await own.read(at('/sorties', {delay_bin: 2, page: 1}))).rows.map(row => row.flight_id), ['F2']);
  assert.equal((await own.read(at('/sorties', {vertiport: 'A', fato: 'F2'}))).total, 1);
  const {row} = await own.read(at('/sorties/F2')); assert.deepEqual(row.events.map(item => item.kind), ['off_block', 'battery_flight_start', 'takeoff', 'touchdown', 'in_block', 'battery_flight_end']);
  assert.equal(row.events[1].energy.soc_pct, 95); await assert.rejects(own.read(at('/sorties/none')), /404/);
});
test('the saved file has one line for each flight; a day that did not come is asked for again', async () => {
  const {own} = make(); await own.read(at()); const names = {A: '잠실', B: '용산, 역'}, text = flightsCsv(own.flights(), id => names[id]), lines = text.split('\r\n'); assert.equal(text.charCodeAt(0), 0xfeff); assert.equal(lines.length, 4); assert.match(lines[0], /^.비행편,기체,좌석,출발지,도착지,계획 출발 시각,/, 'nobody knows the passengers of this day'); assert.match(lines[1], /^F1,U1,4,잠실,"용산, 역",07:00:00,/);
  assert.equal(flightsCsv(own.flights({delay_bin: 2})).split('\r\n').length, 2, 'the choice of the table is the choice of the file');
  const broken = make({fail: true}); await assert.rejects(broken.own.read(at())); await assert.rejects(broken.own.read(at())); assert.equal(broken.calls.length, 4);
});

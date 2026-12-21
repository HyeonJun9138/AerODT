// The generated day as a Gantt chart: what goes on which row, and what is under the pointer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {GROUP_HEIGHT, ROW_HEIGHT, UNRESOLVED_SPAN_S, barAt, clockText, flightRole, flightSpan, ganttModel, rowAt, tickStep}
  from '../../../solutions/aam/integrated_operations/ui/planning/schedule_gantt.js';

const flight = (id, aircraft, from, to, off, on, more = {}) => ({flight_plan_id: id, aircraft_id: aircraft,
  origin_vertiport_id: from, destination_vertiport_id: to, off_block_s: off, touchdown_s: on - 60, in_block_s: on,
  seat_capacity: 4, passenger_count: 3, ...more});
const NAMES = {J: '잠실', Y: '용산', G: '가산'};
const DAY = [
  flight('F3', 'UAM0010', 'Y', 'J', 25000, 26000),
  flight('F1', 'UAM0002', 'J', 'Y', 23400, 24300),
  flight('F2', 'UAM0002', 'Y', 'G', 26000, 27100),
  flight('F4', 'UAM0001', 'J', 'G', 23500, 24800),
  flight('F5', 'UAM0001', 'G', 'J', 30000, null, {in_block_s: null, touchdown_s: null}),
];

test('a bar runs from leaving the stand to reaching the next one, and an open arrival is still drawn', () => {
  assert.deepEqual(flightSpan(DAY[1]), {start: 23400, end: 24300, resolved: true});
  assert.deepEqual(flightSpan({off_block_s: 100, touchdown_s: 400, in_block_s: null}), {start: 100, end: 400, resolved: true});
  assert.deepEqual(flightSpan(DAY[4]), {start: 30000, end: 30000 + UNRESOLVED_SPAN_S, resolved: false});
  assert.equal(flightSpan({off_block_s: null}), null);
});

test('rows are aircraft in order under the vertiport each starts its day at, on whole hours', () => {
  const model = ganttModel(DAY, {portName: id => NAMES[id]});
  assert.deepEqual([model.start, model.end], [6 * 3600, 9 * 3600]);
  assert.deepEqual(model.rows.map(row => row.kind === 'group' ? `${row.label} ${row.aircraft}/${row.flights}` : row.id),
    ['용산 1/1', 'UAM0010', '잠실 2/4', 'UAM0001', 'UAM0002']);
  assert.deepEqual(model.rows.map(row => row.top), [0, GROUP_HEIGHT, GROUP_HEIGHT + ROW_HEIGHT,
    2 * GROUP_HEIGHT + ROW_HEIGHT, 2 * GROUP_HEIGHT + 2 * ROW_HEIGHT]);
  assert.equal(model.height, 2 * GROUP_HEIGHT + 3 * ROW_HEIGHT);
  assert.deepEqual(model.rows[4].bars.map(bar => bar.flight.flight_plan_id), ['F1', 'F2'], 'in time order along the row');
  assert.deepEqual([model.aircraft, model.flights], [3, 5]);
  assert.deepEqual(ganttModel([]).rows, []);
});

test('choosing a vertiport keeps only the aircraft that use it and says what each flight is to it', () => {
  assert.equal(flightRole(DAY[1], '', ''), 'any');
  assert.equal(flightRole(DAY[1], 'J', ''), 'departure');
  assert.equal(flightRole(DAY[1], 'Y', ''), 'arrival');
  assert.equal(flightRole(DAY[1], 'Y', 'departure'), '');
  assert.equal(flightRole(DAY[1], 'G', ''), '');
  const model = ganttModel(DAY, {portName: id => NAMES[id], port: 'Y', direction: 'arrival'});
  assert.deepEqual(model.rows.filter(row => row.kind === 'aircraft').map(row => row.id), ['UAM0002']);
  assert.deepEqual(model.rows.at(-1).bars.map(bar => bar.role), ['arrival', '']);
  assert.deepEqual([model.start, model.end], [6 * 3600, 9 * 3600], 'the hours do not move with the choice');
});

test('the pointer finds its row by height and its flight by time', () => {
  const model = ganttModel(DAY, {portName: id => NAMES[id]});
  const row = rowAt(model.rows, 2 * GROUP_HEIGHT + 2 * ROW_HEIGHT + 3);
  assert.equal(row.id, 'UAM0002');
  assert.equal(rowAt(model.rows, 5).kind, 'group');
  assert.equal(rowAt(model.rows, model.height + 1), null);
  assert.equal(barAt(row, 24000).flight.flight_plan_id, 'F1');
  assert.equal(barAt(row, 25000), null, 'on the ground between two flights');
  assert.equal(barAt(row, 26000).flight.flight_plan_id, 'F2');
  assert.equal(barAt(model.rows[0], 24000), null, 'a vertiport heading has no flights');
});

test('times read as the timetable reads them, and the axis grows finer as it widens', () => {
  assert.equal(clockText(23400), '06:30');
  assert.equal(clockText(86460), '+1일 00:01');
  assert.equal(clockText(null), '미정');
  assert.deepEqual([24, 36, 60, 120, 240, 480].map(tickStep), [7200, 7200, 3600, 1800, 600, 300]);
});

test('a narrowed chart keeps the aircraft context but counts only interactive bars',()=>{
  const filtered=ganttModel(DAY,{matches:new Set([DAY[2]])});
  assert.equal(filtered.aircraft,1);
  assert.equal(filtered.flights,1);
  assert.equal(filtered.rows[0].flights,1);
  assert.deepEqual(filtered.rows[1].bars.map(bar=>bar.role),['','any']);
  assert.equal(filtered.start,ganttModel(DAY).start);
  assert.deepEqual(ganttModel(DAY,{matches:new Set()}).rows,[]);
});

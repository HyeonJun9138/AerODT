import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {DEFAULT_WEIGHT, WEIGHT_MAX, WEIGHT_MIN, WEIGHT_STEP, buildRequest, clampWeight,
  defaultState, odDemandPlan, weightOf, weightRows}
  from '../../../platform/web/demand_setup.js';


const PLACES = [['VP001', '여의도'], ['VP002', '잠실'], ['VP004', '용산'], ['VP013', '강남']];
const VERTIPORTS = PLACES.map(([id, name]) => ({id, name, gates: 4, layout: {gates: [1, 2, 3, 4]},
  latitude: 37.5, longitude: 127, fatos: [{}, {}], heading_deg: 0}));
const DEFAULTS = {
  VP001: {departure: 100, arrival: 100, known: true, source: '영등포·여의도'},
  VP002: {departure: 120, arrival: 100, known: true, source: '잠실'},
  VP004: {departure: 50, arrival: 50, known: true, source: '용산'},
  VP013: {departure: 210, arrival: 160, known: true, source: '강남'},
};
const SCOPE = PLACES.map(([id]) => id);
const KNOWN = new Map(VERTIPORTS.map(record => [record.id, record]));

function state(changes = {}) {
  return {...defaultState(), scope: SCOPE, weight_defaults: DEFAULTS, ...changes};
}

test('a weight is held to the range and the step it is shown in', () => {
  assert.equal(clampWeight(123), 120);
  assert.equal(clampWeight(125), 130, 'halves go up, the way the spinner suggests');
  assert.equal(clampWeight(-40), WEIGHT_MIN);
  assert.equal(clampWeight(9999), WEIGHT_MAX);
  assert.equal(clampWeight('nonsense'), DEFAULT_WEIGHT);
  assert.equal(WEIGHT_STEP, 10);
});

test('a deck the operator has not touched carries the forecast itself', () => {
  const untouched = state();
  assert.equal(weightOf(untouched, 'VP013', 'departure', DEFAULTS), 210);
  assert.equal(weightOf(untouched, 'VP004', 'arrival', DEFAULTS), 50);
  // A deck nobody has a forecast for starts at the average rather than at zero.
  assert.equal(weightOf(untouched, 'VP999', 'departure', DEFAULTS), DEFAULT_WEIGHT);
  // Once it is changed, the change wins.
  const changed = state({weights: {VP013: {departure: 80}}});
  assert.equal(weightOf(changed, 'VP013', 'departure', DEFAULTS), 80);
  assert.equal(weightOf(changed, 'VP013', 'arrival', DEFAULTS), 160, 'the other direction is untouched');
});

test('the weights come to shares over the decks in scope', () => {
  const rows = weightRows(SCOPE, state(), DEFAULTS, KNOWN);
  assert.deepEqual(rows.map(row => row.name), ['여의도', '잠실', '용산', '강남']);
  const total = rows.reduce((sum, row) => sum + row.departure_share, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, 'departures share out the whole day');
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.arrival_share, 0) - 1) < 1e-9);
  const gangnam = rows.find(row => row.id === 'VP013');
  assert.equal(gangnam.departure, 210);
  assert.ok(Math.abs(gangnam.departure_share - 210 / 480) < 1e-9);
  assert.equal(gangnam.changed, false, 'and it is the forecast, not an edit');
  // Editing one marks it and moves every share, because they are shares.
  const edited = weightRows(SCOPE, state({weights: {VP004: {departure: 0, arrival: 0}}}), DEFAULTS, KNOWN);
  const yongsan = edited.find(row => row.id === 'VP004');
  assert.equal(yongsan.changed, true);
  assert.equal(yongsan.departure_share, 0);
  assert.ok(edited.find(row => row.id === 'VP013').departure_share > gangnam.departure_share);
});

test('the pairs a day is mostly about follow from the two sets of weights', () => {
  const rows = weightRows(SCOPE, state(), DEFAULTS, KNOWN);
  const pairs = [{from: 'VP001', to: 'VP013'}, {from: 'VP002', to: 'VP013'}, {from: 'VP004', to: 'VP001'}];
  const plan = odDemandPlan(rows, pairs, 10000);
  const legs = plan.legs;
  assert.equal(legs.length, 6, 'a joined pair carries both directions');
  assert.ok(legs.reduce((sum, leg) => sum + leg.share, 0) < 1,
    '15% of disconnected OD demand leaves instead of being manufactured elsewhere');
  assert.equal(plan.redistributed_trips + plan.lost_trips, plan.disconnected_trips);
  assert.equal(legs.reduce((sum, leg) => sum + leg.trips, 0), plan.schedulable_trips);
  assert.ok(plan.redistributed_trips > plan.lost_trips && plan.lost_trips > 0);
  assert.ok(legs[0].from_name && legs[0].to_name);
  assert.ok(legs.every((leg, index) => index === 0 || legs[index - 1].share >= leg.share),
    'the displayed alternatives are sorted by their post-diffusion demand');
});

test('disconnected passengers cannot be reassigned to a route with unrelated endpoints', () => {
  const rows = ['A', 'B', 'C', 'D'].map(id => ({id, name:id, departure_share:.25, arrival_share:.25}));
  const plan = odDemandPlan(rows, [{from:'A', to:'B'}], 1200);
  assert.equal(plan.direct_trips, 200);
  assert.equal(plan.redistributed_trips, 680);
  assert.equal(plan.lost_trips, 320);
});

test('rerouting uses positive shares from the same departure first, then the same arrival',()=>{
  const rows=['A','B','C'].map(id=>({id,name:id,departure_share:1/3,arrival_share:1/3}));
  const ab=odDemandPlan(rows,[{from:'A',to:'B'}],600,1);
  assert.deepEqual(ab.legs.map(leg=>[leg.from,leg.to,leg.trips]),[['A','B',300],['B','A',300]]);
  const both=odDemandPlan(rows,[{from:'A',to:'B'},{from:'C',to:'B'}],600,1);
  assert.deepEqual(both.legs.map(leg=>[leg.from,leg.to,leg.trips]),[
    ['A','B',200],['C','B',200],['B','A',100],['B','C',100],
  ]);
  const silent=rows.map(row=>({...row,departure_share:row.id==='B'?0:row.departure_share}));
  assert.equal(odDemandPlan(silent,[{from:'A',to:'B'}],600,1).legs.find(leg=>leg.from==='B').trips,0);
});

test('the request carries the shares a scheduler consumes', () => {
  const fleet = {fill: 'all', count: 2, seat_class: 'seat4', overrides: {}};
  const {request, errors} = buildRequest(state({fleet}), VERTIPORTS);
  assert.equal(errors, undefined);
  const distribution = request.demand.distribution;
  assert.equal(distribution.basis, 'weight_pct');
  assert.equal(distribution.step, WEIGHT_STEP);
  assert.equal(distribution.vertiports.length, SCOPE.length);
  const gangnam = distribution.vertiports.find(row => row.vertiport === 'VP013');
  assert.equal(gangnam.departure_weight_pct, 210);
  assert.equal(gangnam.arrival_weight_pct, 160);
  assert.ok(Math.abs(gangnam.departure_share - 210 / 480) < 1e-6);
  assert.equal(gangnam.from_reference, true);
  const shares = distribution.vertiports.reduce((sum, row) => sum + row.departure_share, 0);
  assert.ok(Math.abs(shares - 1) < 1e-5);
  // The whole thing is JSON: whoever runs the generator gets it as it stands.
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(request)));
});

test('a day nobody can depart from or arrive at is refused by name', () => {
  const fleet = {fill: 'all', count: 2, seat_class: 'seat4', overrides: {}};
  const nothing = {};
  for (const id of SCOPE) nothing[id] = {departure: 0, arrival: 100};
  const {errors} = buildRequest(state({fleet, weights: nothing}), VERTIPORTS);
  assert.ok(errors.some(problem => /출발 수요 비율 모두 0/.test(problem)));
  const noArrivals = {};
  for (const id of SCOPE) noArrivals[id] = {departure: 100, arrival: 0};
  assert.ok(buildRequest(state({fleet, weights: noArrivals}), VERTIPORTS).errors
    .some(problem => /도착 수요 비율 모두 0/.test(problem)));
});

// ---- the window ------------------------------------------------------------

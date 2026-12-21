import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {DEFAULT_WEIGHT, WEIGHT_MAX, WEIGHT_MIN, WEIGHT_STEP, buildRequest, clampWeight,
  defaultState, describeWeights, odDemandPlan, odEstimates, operatingTrips, weightOf, weightRows}
  from '../../../../user_application/web/demand_setup.js';
import {DemandSummary, TOP_PAIRS, barWidth} from '../../../../user_application/web/domains/uam/planning/demand_summary.js';
import {DemandPanel} from '../../../../user_application/web/domains/uam/planning/demand_panel.js';

const web = new URL('../../../../user_application/web/', import.meta.url);
const app = readFileSync(new URL('app.js', web), 'utf8');
const css = readFileSync(new URL('demand_summary.css', web), 'utf8');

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

test('the setting is described the way an operator would say it', () => {
  assert.match(describeWeights(weightRows(SCOPE, state(), DEFAULTS, KNOWN)), /강남 최다 \(출발 210%\)/);
  const flat = {};
  for (const id of SCOPE) flat[id] = {departure: 100, arrival: 100};
  assert.equal(describeWeights(weightRows(SCOPE, state({weights: flat}), DEFAULTS, KNOWN)),
    '모든 버티포트 100%');
  const off = {...flat, VP004: {departure: 0, arrival: 0}};
  assert.match(describeWeights(weightRows(SCOPE, state({weights: off}), DEFAULTS, KNOWN)), /1곳 0%/);
  assert.equal(describeWeights([]), '버티포트 선택 필요');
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
  // A deck switched off carries nothing in either direction.
  const silent = weightRows(SCOPE, state({weights: {VP013: {departure: 0, arrival: 0}}}), DEFAULTS, KNOWN);
  for (const leg of odEstimates(silent, pairs, 10000)) {
    if (leg.from === 'VP013' || leg.to === 'VP013') assert.equal(leg.trips, 0);
  }
  assert.deepEqual(odEstimates(rows, [], 10000), []);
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

// ---- the panel -------------------------------------------------------------
function panelHarness() {
  const summaries = [];
  const panel = new DemandPanel({
    api: {list: async () => ({vertiports: VERTIPORTS}),
      demandDefaults: async () => ({source: '서울시 통행 수요 기반 출발·도착 비율',
        default_weight: 100, step: 10, min: 0, max: 300,
        profile: {hourly_departure_pct: [1.9581,1.3959,1.0857,.8918,1.2796,2.7142,4.2458,5.3509,5.6223,5.3121,5.1764,5.1377,
          5.0407,5.1764,5.2927,5.4672,5.7387,5.8938,5.7774,5.2540,4.7111,4.4785,4.0132,2.9857]},
        vertiports: PLACES.map(([id, name]) => ({vertiport: id, name, known: true,
          source: name, ...DEFAULTS[id]}))})},
    document: fakeDocument,
    onSummary: (view, actions) => {summaries.push({view, actions});},
  });
  const body = new FakeElement('div');
  const settle = async () => {for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));};
  return {panel, body, summaries, settle};
}

async function opened() {
  const harness = panelHarness();
  harness.panel.render(harness.body);
  await harness.panel.ready;
  await harness.settle();
  harness.panel.setScope(SCOPE);
  harness.panel.goto('demand');
  return harness;
}

test('the demand step lets each deck be set, in tens, against the average', async () => {
  const {panel, body} = await opened();
  const table = body.querySelector('#demand-weight-table');
  assert.ok(table, 'the weights are part of the demand step');
  const input = body.querySelector('#dm-weight-VP013-departure');
  assert.equal(input.value, '210', 'and start from the forecast we were given');
  assert.equal(input.getAttribute('step'), '10');
  assert.equal(input.getAttribute('min'), '0');
  assert.equal(input.getAttribute('max'), '300');
  assert.equal(body.querySelector('#dm-weight-VP004-arrival').value, '50');
  // Setting one moves that row's share without redrawing the form under the
  // cursor, and the header figure follows.
  panel.setWeight('VP013', 'departure', 137);
  assert.equal(body.querySelector('#dm-weight-VP013-departure').value, '140');
  assert.match(body.querySelector('#demand-weight-summary').textContent, /조정됨/);
  const row = body.querySelectorAll('.dm-row-weight').find(node => node.getAttribute('data-id') === 'VP013');
  assert.equal(row.getAttribute('data-changed'), 'true');
});

test('both ways back: to the forecast, or flat', async () => {
  const {panel, body} = await opened();
  panel.setWeight('VP013', 'departure', 0);
  assert.equal(body.querySelector('#dm-weight-VP013-departure').value, '0');
  body.querySelector('#demand-weight-reference').click();
  assert.equal(body.querySelector('#dm-weight-VP013-departure').value, '210', 'back to what we were given');
  assert.deepEqual(panel.state.weights, {});
  body.querySelector('#demand-weight-flat').click();
  assert.equal(body.querySelector('#dm-weight-VP013-departure').value, '100');
  assert.equal(body.querySelector('#dm-weight-VP004-arrival').value, '100');
  assert.match(body.querySelector('#demand-weight-summary').textContent, /모든 버티포트 100%/);
});

test('the button asks for a summary before it asks for a day', async () => {
  const {panel, body, summaries} = await opened();
  const button = body.querySelector('#demand-summary');
  assert.ok(button, 'the request button is now a summary button');
  assert.equal(body.querySelectorAll('#demand-generate').length, 0);
  assert.equal(button.textContent, '생성 요약');
  button.click();
  assert.equal(summaries.length, 1);
  const {view} = summaries[0];
  assert.equal(view.scope.count, SCOPE.length);
  assert.equal(view.weights.length, SCOPE.length);
  assert.ok(view.trips > 0 && view.hours && view.seed);
  assert.equal(view.operating_trips, 53537);
  assert.equal(view.out_of_window_trips, 13963);
  assert.equal(view.od.operating_trips, 53537);
  assert.equal(view.od.redistributed_trips + view.od.lost_trips, view.od.disconnected_trips);
  assert.ok(view.document.kind === 'aerodt.multi_flight_setup');
  // And the two things it can do are handed over with it.
  assert.equal(typeof summaries[0].actions.generate, 'function');
  assert.equal(typeof summaries[0].actions.download, 'function');
});

// ---- the window ------------------------------------------------------------
const VIEW = {
  request: {version: 1}, errors: null, trips: 67500, operating_trips: 53537, out_of_window_trips: 13963,
  demand: '13,500,000 × 0.5% = 67,500명/일', hours: '06:30–21:30 (15시간)', seed: '매번 랜덤',
  scope: {count: 4, pairs: 5, total_pairs: 6},
  weights: weightRows(SCOPE, {scope: SCOPE, weights: {}}, DEFAULTS, KNOWN),
  fleet: {rows: PLACES.map(([id, name]) => ({id, name, gates: 4, aircraft: 4, seats: 16})),
    totals: {aircraft: 16, seats: 64}, capacity: 80000},
  pairs: [{from: 'VP001', to: 'VP013'}, {from: 'VP002', to: 'VP013'}],
  source: '서울시 통행 수요 기반 출발·도착 비율',
  document: {kind: 'aerodt.multi_flight_setup'},
};

function windowHarness(view = VIEW) {
  const mount = new FakeElement('body');
  const calls = [];
  const summary = new DemandSummary({document: fakeDocument, mount});
  summary.open(view, {generate: async () => {calls.push('generate'); return {flights: 900};},
    download: () => calls.push('download')});
  return {summary, mount, calls};
}

test('the summary window says what is about to be generated', () => {
  const {summary, mount} = windowHarness();
  const panel = mount.querySelector('#demand-summary-window');
  assert.ok(panel, 'it opens as its own window');
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.match(panel.textContent, /운항 조건 확인/);
  // The four things worth reading first.
  const figures = mount.querySelectorAll('.ds-figure').map(node => node.textContent.replace(/\s+/g, ' '));
  assert.equal(figures.length, 4);
  assert.match(figures[0], /53,537명/);
  assert.match(figures[0], /24시간 67,500명/);
  assert.match(figures[1], /4곳/);
  assert.match(figures[1], /5 \/ 6쌍/);
  assert.match(figures[3], /16대/);
  summary.destroy();
});

test('the distribution is drawn rather than listed, and edits are marked', () => {
  const edited = {...VIEW,
    weights: weightRows(SCOPE, {scope: SCOPE, weights: {VP004: {departure: 0, arrival: 0}}}, DEFAULTS, KNOWN)};
  const {summary, mount} = windowHarness(edited);
  const rows = mount.querySelectorAll('.ds-bar-row');
  assert.equal(rows.length, SCOPE.length);
  // Busiest first, so the shape of the day is the first thing read.
  assert.match(rows[0].textContent, /강남/);
  assert.match(rows[0].textContent, /210%/);
  const yongsan = rows.find(node => node.getAttribute('data-id') === 'VP004');
  assert.equal(yongsan.getAttribute('data-changed'), 'true');
  assert.equal(yongsan.getAttribute('data-off'), 'true');
  // Both directions on the same row: sends a lot but receives little is the
  // thing worth seeing, and two lists would hide it.
  assert.equal(rows[0].querySelectorAll('.ds-bar').length, 2);
  assert.equal(mount.querySelectorAll('.ds-bar-departure').length, SCOPE.length);
  assert.equal(mount.querySelectorAll('.ds-bar-arrival').length, SCOPE.length);
  assert.match(mount.querySelector('#demand-summary-window').textContent, /서울시 통행 수요/);
  summary.destroy();
});

test('bars are drawn against the biggest share, not against the whole', () => {
  assert.equal(barWidth(0.2, 0.2), 100);
  assert.equal(barWidth(0.1, 0.2), 50);
  assert.equal(barWidth(0, 0.2), 2, 'a deck at zero still has a row to point at');
  assert.equal(barWidth(0.1, 0), 0);
});

test('the busiest routes are listed with what they would carry', () => {
  const {summary, mount} = windowHarness();
  const rows = mount.querySelectorAll('.ds-pair-row');
  assert.ok(rows.length > 0 && rows.length <= TOP_PAIRS);
  assert.match(rows[0].textContent, /→/);
  assert.match(rows[0].textContent, /명/);
  // It is said to be an estimate, because it is one.
  assert.match(mount.querySelector('#demand-summary-window').textContent, /참고 추정/);
  summary.destroy();
});

test('seat supply below the day it has to carry is said in the window', () => {
  const {summary, mount} = windowHarness({...VIEW, fleet: {...VIEW.fleet, capacity: 1000}});
  assert.match(mount.querySelector('#demand-summary-capacity').textContent, /공급 부족/);
  assert.equal(mount.querySelector('#demand-summary-capacity').className, 'ds-warn');
  summary.destroy();
  const enough = windowHarness();
  assert.equal(enough.mount.querySelector('#demand-summary-capacity').className, 'ds-note');
  enough.summary.destroy();
});

test('the window states how disconnected demand is diffused and reduced', () => {
  const od = {disconnected_trips: 1000, redistributed_trips: 850, lost_trips: 150,
    schedulable_trips: 53387, legs: []};
  const {summary, mount} = windowHarness({...VIEW, od});
  const note = mount.querySelector('#demand-summary-network-demand').textContent;
  assert.match(note, /선택에서 제외한 구간 수요 1,000명 중 대체 구간 분산 예상 850명/);
  assert.match(note, /다른 교통수단 또는 시간대 이탈 150명/);
  assert.match(note, /항로 검증 전 예상 수요 53,387명/);
  summary.destroy();
});

test('the request is made from the window, and closing leaves the settings alone', async () => {
  const {summary, mount, calls} = windowHarness();
  mount.querySelector('#demand-summary-download').click();
  assert.deepEqual(calls, ['download']);
  await mount.querySelector('#demand-summary-run').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['download', 'generate']);
  assert.equal(summary.isOpen, false, 'a request that went through closes the summary of it');
  // Closing by hand asks for nothing.
  const second = windowHarness();
  second.mount.querySelector('#demand-summary-close').click();
  assert.equal(second.summary.isOpen, false);
  assert.deepEqual(second.calls, []);
});

test('a setup that cannot be requested says why and does not offer to', () => {
  const {summary, mount} = windowHarness({...VIEW, request: null,
    errors: ['버티포트 2곳 이상 선택 필요', '배치된 기체 없음, 초기 상태에서 기체 배치 필요']});
  const problems = mount.querySelector('#demand-summary-problems').querySelectorAll('li')
    .map(node => node.textContent);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /2곳 이상/);
  assert.equal(mount.querySelector('#demand-summary-run').disabled, true);
  summary.destroy();
});

test('the page wires the window to the panel, and the styles exist', () => {
  assert.match(app, /createPanel\(DemandSummary,\{document,mount:document\.body/);
  assert.match(app, /onSummary:\(view,actions\)=>\(activeDemandSummary=demandSummary\.open\(view,actions\)\)/);
  assert.match(app, /onCompact:\(\)=>\{\s*activeDemandSummary\?\.close\(\)/);
  assert.match(app, /demandDefaults:\(\)=>getJSON\('\/api\/simulation\/demand\/defaults'\)/);
  assert.match(css, /\.demand-summary\{/);
  // It stands beside the settings it summarises, and follows the drawer the way
  // every other left-anchored panel does.
  assert.match(css, /left:calc\(var\(--left-offset\) \+ var\(--edge\)\)/);
  assert.doesNotMatch(css, /\.demand-summary\{[^}]*right:var\(--edge\)/);
  assert.match(css, /\.ds-bar-row\[data-changed=true\]\{/);
  assert.match(css, /\.dm-row-weight\{/);
  // The rail still occupies the first 60px in compact mode. It used to
  // swallow both the first tab and the aircraft IDs below the 900px break.
  const narrow=css.slice(css.indexOf('@media(max-width:900px)'));
  assert.match(narrow,/\.schedule-review\{left:calc\(var\(--left-offset,0px\) \+ var\(--adt-space-1\)\)/);
});


// A day generated here arrives already read and set out by the server, so it
// goes through the one place a loaded day is shown rather than growing a second.
test('a generated day is adopted the same way the example one is', async () => {
  const {panel} = await opened();
  const loaded = [];
  panel.onPlanLoaded = description => {loaded.push(description);};
  panel.planError = '전에 실패했던 내용';
  const description = {name: '생성된 비행계획 · 1644편',
    schedule: {flights: 1644, model_spans: {a4: 11}}};
  const answer = await panel.adoptPlan(description);
  assert.equal(answer, description);
  assert.equal(panel.plan, description);
  assert.equal(panel.planError, '', 'a day that arrived clears whatever failed before it');
  assert.equal(panel.planBusy, '');
  assert.deepEqual(loaded, [description], 'the map is told what it is about to draw');
  assert.equal(await panel.adoptPlan(null), null, 'nothing to adopt changes nothing');
  assert.equal(panel.plan, description);
  assert.equal(panel.forgetPlan(), true);
  assert.equal(panel.plan, null);
});


test('planning summary shows the edited request without excluded-feature notices', () => {
  const {mount} = windowHarness({...VIEW, request: {...VIEW.request,
    planning: {fato_headway_s: 90, turnaround_recovery_s: 180}}});
  const content = mount.querySelector('#demand-summary-planning').textContent;
  assert.match(content, /같은 이착륙 지점 사용 간격\s*90초/);
  assert.match(content, /다음 비행 전 추가 대기\s*180초/);
  assert.doesNotMatch(content, /스케줄링|회복여유|FATO별/);
  assert.doesNotMatch(content, /공중 항로|충돌은 제외/);
});
import {ScheduleReview,scheduleMovements} from '../../../../user_application/web/domains/uam/planning/schedule_review.js';

test('timetable filters the two actual port events separately across midnight',()=>{
  const flight={flight_plan_id:'F1',origin_vertiport_id:'S',destination_vertiport_id:'Y',off_block_s:86300,touchdown_s:86500};
  const other={...flight,flight_plan_id:'F2',off_block_s:86420,touchdown_s:null};
  const input=[flight,other], late=scheduleMovements(input,{port:'Y',direction:'arrival',hour:'24'});
  assert.deepEqual([late.departures,late.arrivals,late.rows.map(r=>r.flight_plan_id)],[0,1,['F1']]);
  assert.equal(scheduleMovements(input,{port:'Y',hour:'23'}).rows.length,0);
  assert.equal(scheduleMovements(input,{port:'Y',direction:'arrival'}).arrivals,1);
  assert.equal(scheduleMovements(input,{port:'Y',direction:'arrival'}).rows.length,2);
  assert.deepEqual(scheduleMovements(input,{port:'S'}).hours,[{hour:23,departure:1,arrival:0},{hour:24,departure:1,arrival:0}]);
  assert.deepEqual(input,[flight,other]);
});

const REVIEW={review_id:'R1',vertiports:{S:'서울',Y:'용산'},waypoint_names:{WP3:'한강'},
  summary:{flights:1,used_aircraft:1,carried_passengers:3,unserved_passengers:2},
  flights:[{flight_plan_id:'F1',aircraft_id:'A1',origin_vertiport_id:'S',destination_vertiport_id:'Y',off_block_s:86300,touchdown_s:86500,
    route_path:['WP3'],passenger_count:3,seat_capacity:4,departure_fato_id:'F1',arrival_fato_id:'F2'}],
  demand:[{hour:23,service_hour:23,from:'S',to:'Y',passengers:5,carried_passengers:3,unserved_passengers:2,reasons:['기체 미배정']}]};

test('the review can find an actual model and shows its schedule and ground handling',()=>{
  const view=new ScheduleReview({document:fakeDocument});
  const model={asset_id:'kp2a',name:'KP-2A',seats:4,aircraft:2,used_aircraft:1,flights:1,passengers:3,
    carrier_flights:1,extent_m:10};
  const flight={...REVIEW.flights[0],aircraft_asset_id:'kp2a',ground_mode:'carrier',lift_off_s:86390,in_block_s:86620,
    required_departure_soc_pct:91.607129,estimated_departure_soc_pct:95,estimated_arrival_soc_pct:31.25};
  const second={...REVIEW.flights[0],flight_plan_id:'F2',aircraft_id:'B2'};
  const root=view.open({...REVIEW,flights:[flight,second],summary:{...REVIEW.summary,
    by_aircraft_model:[model],range_limited_aircraft:{Y:1},charger_kw:600}});
  const find=id=>root.querySelector('#'+id);
  find('schedule-tab-demand').click();
  assert.match(root.textContent,/1대 \/ 1종/);
  assert.match(find('schedule-models').textContent,/1종 운항.*1편.*KADA.*KP-2A.*배치 2대 중 1대 운항/);
  assert.match(find('schedule-models').textContent,/용산 1대.*완전 충전.*예비 잔량/);
  find('schedule-tab-flights').click();
  const input=find('schedule-search');
  input.value='kp-2a';input.oninput({});
  assert.equal(find('schedule-flight-F2'),null);
  find('schedule-flight-F1').click();
  assert.match(root.textContent,/KADA 운반차 \(출발 90초, 도착 120초\)/);
  assert.match(root.textContent,/출발에 필요한 최소 잔량91\.61%/);
  assert.match(root.textContent,/충전기 정격 출력600 kW/);
  view.close();
});

test('a flight-first review explains its ground and air bookings and both dispatch choices',()=>{
  const review=new ScheduleReview({document:fakeDocument});
  const optimization={method:'shortest',reservations:{taxi:12,junction:8,air:6,waypoint:4,crossing:1},
    trials:[{method:'shortest',flights:2,passengers:7},{method:'demand',flights:1,passengers:6}]};
  const root=review.open({...REVIEW,summary:{...REVIEW.summary,demand_mode:'window',optimization}});
  root.querySelector('#schedule-tab-demand').click();
  const results=root.querySelector('#schedule-optimization').textContent;
  assert.match(results,/운항 편수 우선/);
  for(const label of ['유도로','항로 구간','짧은 구간 우선','수요가 많은 구간 우선','2편'])assert.ok(results.includes(label));
  review.close();
});

test('passenger-first plans also show the last stand arrival and preflight energy budget',()=>{
  const review=new ScheduleReview({document:fakeDocument});
  const optimization={method:'demand',objective:'passengers',reservations:{carrier:2,charger:1},trials:[]};
  const flight={...REVIEW.flights[0],in_block_s:86580,charge_window_s:125,
    estimated_departure_soc_pct:90,estimated_arrival_soc_pct:26.4};
  const root=review.open({...REVIEW,flights:[flight],summary:{...REVIEW.summary,optimization}});
  root.querySelector('#schedule-tab-demand').click();
  const results=root.querySelector('#schedule-optimization').textContent;
  for(const label of ['탑승 인원 우선','마지막 주기장 도착 예정 +1일 00:03','운반차 배차2','재출발 전 충전기 연결1'])
    assert.ok(results.includes(label),label);
  root.querySelector('#schedule-tab-flights').click();
  root.querySelector('#schedule-flight-F1').click();
  assert.match(root.textContent,/90\.0% → 26\.4%/);
  assert.match(root.textContent,/출발 전 충전 가능 시간2분 5초/);
  review.close();
});

test('capacity shows the tested reference separately from the target and allocated seats',()=>{
  const review=new ScheduleReview({document:fakeDocument});
  const capacity={reference_passengers:8,target_passengers:5,percent:62,reference_flights:2,
    hours:[{service_hour:23,reference:8,target:5,assigned:3}],trials:[{offered:80,passengers:8,flights:2}]};
  const root=review.open({...REVIEW,summary:{...REVIEW.summary,demand_mode:'capacity',demand_passengers:5,capacity}});
  root.querySelector('#schedule-tab-demand').click();
  assert.match(root.querySelector('.sr-allocation').textContent,/예상 최대8명설정 수요62%예상 수요5명탑승 배정3명수요 대비 배정률60%/);
  assert.match(root.querySelector('#schedule-passenger-hours').textContent,/23시/);
  assert.match(root.querySelector('#schedule-trial-comparison').textContent,/80명/);
  assert.doesNotMatch(root.querySelector('.sr-allocation').textContent,/80명/);
  review.close();
});

test('the generated day opens on the Gantt chart and keeps the flight and demand tables behind it',()=>{
  const review=new ScheduleReview({document:fakeDocument});
  const calls=[];
  const root=review.open(REVIEW,{onApply:async()=>calls.push('apply'),onEdit:()=>calls.push('edit'),fileUrl:'/review/R1/file'});
  assert.equal(root.querySelector('#schedule-tab-gantt').getAttribute('aria-selected'),'true');
  assert.ok(root.querySelector('.sg-scroll'),'the chart is what the window opens on');
  assert.equal(root.querySelector('.sr-totals').textContent,'비행1편운항 기체1대탑승3명미배정2명');
  assert.equal(root.querySelector('#schedule-review-apply').textContent,'시뮬레이션에 적용');
  assert.doesNotMatch(root.textContent,/공유 운항|·/);
  root.querySelector('#schedule-tab-flights').click();
  assert.match(root.textContent,/\+1일 00:01/);
  const headings=()=>Array.from(root.querySelectorAll('.sr-column'),cell=>cell.textContent);
  assert.deepEqual(headings(),['편명','기체','출발지 → 도착지','주기장 출발','착륙','탑승 / 좌석']);
  assert.equal(root.querySelector('.sr-column').getAttribute('aria-hidden'),'true');
  root.querySelector('#schedule-flight-F1').click();
  assert.equal(root.querySelector('.sr-stop').textContent,'한강');
  assert.equal(root.querySelector('.sr-stop').getAttribute('title'),'WP3');
  root.querySelector('#schedule-review-port').onchange({target:{value:'Y'}});
  root.querySelector('#schedule-review-hour').onchange({target:{value:'24'}});
  assert.match(root.textContent,/조회된 비행1편/);
  root.querySelector('#schedule-tab-demand').click();
  assert.match(root.textContent,/조건에 맞는 수요 자료 없음/);
  root.querySelector('#schedule-review-hour').onchange({target:{value:'23'}});
  assert.match(root.textContent,/미배정2명/);assert.match(root.textContent,/기체 미배정/);
  assert.deepEqual(headings(),['희망 출발','출발지 → 도착지','편성 대상','탑승','미배정','사유']);
  assert.deepEqual(calls,[]);
  root.querySelector('#schedule-review-edit').click();
  assert.deepEqual(calls,['edit']);assert.equal(review.root,null);
});

test('one press applies the day and opens the console; a console that will not open leaves a button that does',async()=>{
  const review=new ScheduleReview({document:fakeDocument});
  const calls=[];
  review.open(REVIEW,{onApply:async()=>{calls.push('apply');return true;}});
  await review.apply();
  assert.deepEqual(calls,['apply']);assert.equal(review.root,null,'nothing left to offer, so the window closes');

  let root=review.open(REVIEW,{onApply:async()=>{calls.push('apply');return false;},onOpenControl:async()=>{calls.push('open');return true;}});
  await review.apply();
  assert.equal(root.querySelector('#schedule-review-apply').textContent,'운항 모드 열기');
  assert.match(root.querySelector('.sr-error').textContent,/운항 모드 전환 실패/);
  await review.apply();
  assert.deepEqual(calls,['apply','apply','open'],'the day is applied once; the second press only opens the console');
  assert.equal(review.root,null);

  root=review.open(REVIEW,{controlOpen:()=>true,onApply:async()=>calls.push('destructive')});
  assert.equal(root.querySelector('#schedule-review-apply').textContent,'운항 상태 확인');
  await review.apply();
  assert.match(root.querySelector('.sr-error').textContent,/종료/);
  assert.ok(!calls.includes('destructive'));
  assert.equal(root.querySelector('#schedule-review-apply').disabled,false,'a refusal can be tried again');
  review.close();
});


test('the passenger tab explains the whole-day denominator separately from filtered requests',()=>{
  const review=new ScheduleReview({document:fakeDocument});
  const full={...REVIEW,summary:{...REVIEW.summary,full_day_demand_passengers:10,
    out_of_window_demand_passengers:3,network_lost_demand_passengers:2,demand_passengers:5}};
  const root=review.open(full,{});
  assert.equal(root.querySelector('#schedule-tab-gantt').textContent,'기체별 시간표');
  assert.equal(root.querySelector('#schedule-tab-flights').textContent,'비행편 목록');
  assert.match(root.querySelector('#schedule-tab-demand').textContent,/승객 배정.*60%/);
  assert.equal(root.querySelector('.sr-allocation'),null);
  root.querySelector('#schedule-tab-demand').click();
  assert.equal(root.querySelector('.sr-metrics'),null,'all-day figures are already in the header');
  const day=root.querySelector('.sr-allocation').textContent;
  for(const text of ['하루 수요10명','운항 시간 외3명','연결 항로 없음2명','배정 대상5명','60%'])assert.ok(day.includes(text),text);
  root.querySelector('#schedule-review-hour').onchange({target:{value:'24'}});
  assert.equal(root.querySelector('.sr-allocation').textContent,day);
  assert.match(root.querySelector('.sr-metrics').textContent,/미배정0명/);
  assert.equal(full.summary.demand_passengers,5);
  review.close();
});

test('the passenger tab does not imply a percentage for missing, zero or inconsistent totals',()=>{
  for(const total of [undefined,0,4,7]){
    const review=new ScheduleReview({document:fakeDocument});
    const root=review.open({...REVIEW,summary:{...REVIEW.summary,demand_passengers:total}},{});
    assert.equal(root.querySelector('#schedule-tab-demand').textContent,'승객 배정');
    root.querySelector('#schedule-tab-demand').click();
    assert.equal(root.querySelector('.sr-allocation'),null);
    review.close();
  }
});

test('review is a distinct dialog with adjustable intervals, an edit action and one primary action', () => {
  const {mount}=windowHarness({...VIEW, planning_defaults:{fato_headway_s:60,turnaround_recovery_s:120},
    request:{...VIEW.request,demand_release:'spread',planning:{fato_headway_s:90,turnaround_recovery_s:120}}});
  const main=mount.querySelector('#demand-summary-run');
  const dialog=mount.querySelector('#demand-summary-window');
  assert.equal(mount.querySelector('#demand-summary'),null);
  assert.ok(main.className.includes('adt-btn--primary'));
  assert.equal(mount.querySelector('#demand-summary-close').textContent,'조건 수정');
  assert.match(mount.querySelector('#demand-summary-planning').textContent,/60초 → 90초/);
  assert.equal(dialog.querySelectorAll('details').length,3);
  assert.equal(dialog.querySelectorAll('summary').length,3);
  assert.equal(dialog.getAttribute('tabindex'),'-1');
  dialog.onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
  assert.equal(mount.querySelector('#demand-summary-window'),null);
});

test('changing conditions behind an open review updates it before submitting a different day',async()=>{
  const {panel,summaries}=await opened();
  panel.state.seed={mode:'fixed',value:19};
  let requested=[];
  panel.api.generate=async request=>{requested.push(request);return {flights:12};};
  panel.openSummary();
  assert.ok(summaries[0].view.request);
  panel.state.seed.value=20;
  await summaries[0].actions.generate();
  assert.equal(requested.length,0);
  assert.equal(summaries.length,2);
  assert.ok(summaries[1].view.changed);
  assert.equal(summaries[1].view.request.seed.value,20);
  await summaries[1].actions.generate();
  assert.equal(requested.length,1);
  assert.equal(requested[0].seed.value,20);
});

test('a completed request cannot dismiss a newer review',async()=>{
  const {summary}=windowHarness();
  let finish;
  summary.actions.generate=()=>new Promise(resolve=>{finish=resolve;});
  const pending=summary.run();
  const fresh=summary.open(VIEW,{});
  finish({flights:1});
  await pending;
  assert.equal(summary.root,fresh);
  assert.equal(summary.runButton.disabled!==true,true);
});

test('a selected aircraft bar opens the right list page, and list selection returns to that bar',()=>{
  const review=new ScheduleReview({document:fakeDocument});
  const flights=Array.from({length:25},(_,i)=>({...REVIEW.flights[0],flight_plan_id:'P'+i,
    aircraft_id:'A'+i,off_block_s:3600+i*60,touchdown_s:3900+i*60,in_block_s:4100+i*60}));
  const root=review.open({...REVIEW,flights});
  const find=id=>root.querySelector('#'+id);
  assert.ok(review.gantt.reveal(flights[24]));
  assert.match(root.querySelector('.sr-journey').textContent,/착륙01:29주기장 도착01:32/);
  find('schedule-to-list').click();
  assert.equal(review.page,1);assert.equal(find('schedule-flight-P24').getAttribute('aria-expanded'),'true');
  find('schedule-flight-P21').click();
  find('schedule-to-chart').click();
  assert.equal(review.gantt.selected.flight,flights[21]);
  assert.equal(review.picked,flights[21]);
  review.gantt.key({key:'ArrowRight',stopPropagation(){},preventDefault(){}});
  assert.equal(review.picked,flights[22]);
  review.close();
});

test('search, hour and port constrain the same flights, with independent passenger totals and reset',()=>{
  const view=new ScheduleReview({document:fakeDocument});
  const second={...REVIEW.flights[0],flight_plan_id:'Other',aircraft_id:'UAM002',off_block_s:87600,touchdown_s:91900};
  const root=view.open({...REVIEW,flights:[...REVIEW.flights,second]});
  const find=id=>root.querySelector('#'+id);
  const change=(id,value)=>find('schedule-review-'+id).onchange({target:{value}});
  const input=find('schedule-search');
  input.value='uam002';input.oninput({});
  assert.equal(view.gantt.model.flights,1);
  assert.equal(find('schedule-search'),input);
  find('schedule-tab-flights').click();assert.equal(find('schedule-flight-F1'),null);
  assert.ok(find('schedule-flight-Other'));
  find('schedule-filters-reset').click();
  change('port','Y');change('direction','arrival');change('hour','24');
  assert.ok(find('schedule-flight-F1'));assert.equal(find('schedule-flight-Other'),null);
  find('schedule-tab-gantt').click();assert.equal(view.gantt.model.flights,1);
  assert.equal(view.gantt.reveal(second),false);
  find('schedule-tab-demand').click();assert.match(root.textContent,/조건에 맞는 수요 자료 없음/);
  find('sr-demand-23').click();
  assert.deepEqual(view.filters,{port:'Y',direction:'arrival',hour:'23'});
  assert.match(root.textContent,/기체 미배정/);
  find('schedule-filters-reset').click();
  assert.deepEqual(view.filters,{port:'',direction:'',hour:''});
  assert.equal(find('schedule-filters-reset').disabled,true);
  view.close();
});

test('sorting never changes the original schedule and unresolved arrivals always come last',()=>{
  const view=new ScheduleReview({document:fakeDocument}), order=['F12','F2','F1'];
  const flights=order.map((id,i)=>({...REVIEW.flights[0],off_block_s:3600+i,touchdown_s:i===1?null:3900+i,flight_plan_id:id}));
  const root=view.open({...REVIEW,flights});
  const click=id=>root.querySelector('#'+id).click();
  const ids=()=>root.querySelectorAll('button').filter(b=>b.getAttribute('id')?.startsWith('schedule-flight-F')).map(b=>b.textContent);
  click('schedule-tab-flights');click('schedule-sort-flight_plan_id');
  assert.deepEqual(ids(),['F1','F2','F12']);
  click('schedule-sort-touchdown_s');assert.deepEqual(ids(),['F12','F1','F2']);
  click('schedule-sort-touchdown_s');assert.deepEqual(ids(),['F1','F12','F2']);
  assert.deepEqual(flights.map(r=>r.flight_plan_id),order);
  view.close();
});

test('a zero-capacity review explains the full stands even with no passenger rows',()=>{
  const view=new ScheduleReview({document:fakeDocument});
  const root=view.open({...REVIEW,flights:[],demand:[],summary:{flights:0,
    empty_reason:'초기 주기장이 모두 찼습니다. 기체 배치에서 ‘도착용 1곳 확보’를 선택하세요.'}});
  assert.match(root.textContent,/도착용 1곳 확보/);
  assert.match(css,/\.schedule-review>footer \.sr-error\{[^}]*flex-basis:100%/,
    'the explanation needs its own line instead of the few pixels between three buttons');
  assert.ok(root.querySelector('#schedule-review-apply').getAttribute('disabled')!==null);
  view.close();
});

test('an empty chart leaves the unassigned passenger explanation available without applying anything',()=>{
  const view=new ScheduleReview({document:fakeDocument});
  const root=view.open({...REVIEW,flights:[],summary:{flights:0,used_aircraft:0,carried_passengers:0,unserved_passengers:5,demand_passengers:5}});
  assert.ok(root.querySelector('#schedule-review-apply').getAttribute('disabled')!==null);
  assert.match(root.textContent,/편성된 비행 없음/);
  root.querySelector('#schedule-tab-gantt').onkeydown({key:'End',preventDefault(){},stopPropagation(){}});
  assert.equal(root.querySelector('#schedule-tab-demand').getAttribute('aria-selected'),'true');
  root.querySelector('#schedule-unserved-only').onchange({target:{checked:true}});
  assert.match(root.textContent,/기체 미배정/);
  view.close();
});

test('passenger hours follow the port filter without changing the whole schedule or the requested hour',()=>{
  const view=new ScheduleReview({document:fakeDocument});
  const capacity={reference_passengers:16,target_passengers:10,percent:62,
    hours:[{service_hour:23,reference:16,target:10,assigned:8}]};
  const root=view.open({...REVIEW,summary:{...REVIEW.summary,capacity,demand_passengers:10,carried_passengers:8},
    demand:[...REVIEW.demand,{...REVIEW.demand[0],from:'Y',to:'S',carried_passengers:5,unserved_passengers:0,reasons:[]}]});
  const find=id=>root.querySelector('#'+id);
  find('schedule-tab-demand').click();
  const whole=root.querySelector('.sr-allocation').textContent;
  assert.match(find('sr-demand-23').getAttribute('aria-label'),/수요 10명, 배정 8명/);
  find('schedule-review-port').onchange({target:{value:'S'}});
  find('schedule-review-direction').onchange({target:{value:'departure'}});
  find('sr-demand-23').click();
  assert.match(find('sr-demand-23').getAttribute('aria-label'),/수요 5명, 배정 3명/);
  assert.equal(root.querySelector('.sr-allocation').textContent,whole);
  assert.equal(view.filters.hour,'23');
  assert.equal(view.filters.port,'S');
  assert.match(root.querySelector('.sr-metrics').textContent,/구간 수요5명탑승 배정3명미배정2명/);
  view.close();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument} from './fake_dom.mjs';
import {SEOUL_DAILY_TRIPS, allPairs, buildRequest, clockMinutes, dailyTrips, defaultState, describeHours,
  clampMix, fitMix, fleetRows, fleetTotals, initialStateDocument, livePairs, mixSeats, mixTotal,
  operatingMinutes, operatingTrips, pairCounts, pairKey, routeDistances, rangeError, resolveSeed, seatCapacity, spreadMix, togglePair,
  AAM_MIX, DEFAULT_SEAT_CLASS, SEAT_CHOICES}
  from '../../../../user_application/web/demand_setup.js';
import {DemandPanel} from '../../../../user_application/web/domains/uam/planning/demand_panel.js';
import {PlanPanel} from '../../../../user_application/web/domains/uam/planning/plan_panel.js';

test('guided mixed AAM rounds once across decks and keeps local edits local',()=>{
  const state=defaultState({capacity:true});
  const ports=Array.from({length:8},(_,i)=>({id:'V'+i,gates:3}));
  assert.equal(state.fleet.seat_class,AAM_MIX);
  const before=fleetRows(ports,state.fleet);
  assert.deepEqual(['seat2','seat4','seat6'].map(k=>before.reduce((n,r)=>n+r.mix[k],0)),[1,6,9]);
  assert.ok(before.every(row=>row.aircraft===2));
  assert.equal(fleetRows([{id:'A',gates:2}],state.fleet)[0].mix.seat2,0);
  state.fleet.overrides.V0={seat2:3};
  const edited=fleetRows(ports,state.fleet);
  assert.equal(edited[0].mix.seat2,3);
  assert.deepEqual(edited.slice(1),before.slice(1));
  state.scope=RECORDS.map(p=>p.id);
  assert.equal(buildRequest(state,RECORDS).request.fleet_policy,'aam_mix');
  state.fleet.seat_class='even';
  assert.equal(buildRequest(state,RECORDS).request.fleet_policy,undefined);
});

const web = new URL('../../../../user_application/web/', import.meta.url);
const app = readFileSync(new URL('app.js', web), 'utf8');
const css = readFileSync(new URL('styles.css', web), 'utf8');
const globe = readFileSync(new URL('../../../../digital_twin/visualization/web/globe.js', import.meta.url), 'utf8');

const record = (id, name, gates, longitude) => ({id, name, gates, fatos: [{role: 'both'}], heading_deg: 0,
  latitude: 37.5, longitude, layout: {frame: {latitude: 37.5, longitude, altitude_m: 20, heading_deg: 0}}});
const RECORDS = [record('vp-1', '여의도', 4, 126.93), record('vp-2', '강남', 6, 127.03), record('vp-3', '김포', 2, 126.79)];
const scopeOf = (...ids) => ({...defaultState(), scope: ids});

// ---- the numbers -------------------------------------------------------

test('the decks start with a spread of cabin sizes rather than one size repeated', () => {
  // A fleet of one cabin size answers the day with one shape of answer: a
  // rehearsal that only ever has two seats to offer cannot show what a four or
  // a six would have carried. The cabins are two, four and six since 2026-12-14.
  assert.deepEqual(spreadMix(6), {seat2: 2, seat4: 2, seat6: 2});
  assert.deepEqual(spreadMix(4), {seat2: 2, seat4: 1, seat6: 1}, 'the odd one goes to the smaller cabin');
  assert.deepEqual(spreadMix(3), {seat2: 1, seat4: 1, seat6: 1});
  assert.deepEqual(spreadMix(2), {seat2: 1, seat4: 1, seat6: 0});
  assert.deepEqual(spreadMix(1), {seat2: 1, seat4: 0, seat6: 0});
  assert.deepEqual(spreadMix(0), {seat2: 0, seat4: 0, seat6: 0});
  assert.deepEqual(spreadMix(-4), {seat2: 0, seat4: 0, seat6: 0});
  // However it is split, every aircraft asked for is placed and none invented.
  for (let gates = 0; gates <= 24; gates += 1) assert.equal(mixTotal(spreadMix(gates)), gates);
});

test('capacity planning leaves an initial arrival stand without removing explicitly assigned aircraft', () => {
  const state=defaultState({capacity:true});
  const ports=[...RECORDS,{id:'single',gates:1},{id:'closed',gates:0}];
  const sizes=fleet=>fleetRows(ports,fleet).map(r=>r.aircraft);
  assert.equal(state.fleet.fill,'arrival_space');
  assert.deepEqual(sizes(state.fleet),[3,5,1,1,0]);
  assert.deepEqual(sizes({...state.fleet,fill:'all'}),[4,6,2,1,0]);
  assert.deepEqual(sizes({...state.fleet,overrides:{'vp-2':{seat6:6}}}),[3,6,1,1,0]);
  const {request}=buildRequest({...state,scope:['vp-1','vp-2']},ports);
  assert.deepEqual(request.fleet.map(r=>r.aircraft),[3,5]);
});

test('a deck fills with the spread by default, and one size only if that is asked for', () => {
  const decks = [{id: 'a', name: '여의도', gates: 4}, {id: 'b', name: '잠실', gates: 6}];
  const spread = fleetRows(decks, {fill: 'all', seat_class: DEFAULT_SEAT_CLASS, overrides: {}});
  assert.deepEqual(spread.map(row => row.mix),
    [{seat2: 2, seat4: 1, seat6: 1}, {seat2: 2, seat4: 2, seat6: 2}]);
  assert.deepEqual(fleetTotals(spread), {aircraft: 10, seats: 38, gates: 10});
  // One size is still a choice somebody can make, and it should read as one.
  const twos = fleetRows(decks, {fill: 'all', seat_class: 'seat2', overrides: {}});
  assert.deepEqual(twos.map(row => row.mix),
    [{seat2: 4, seat4: 0, seat6: 0}, {seat2: 6, seat4: 0, seat6: 0}]);
  // A setting nobody recognises falls back to the spread rather than to a
  // silently empty deck.
  assert.deepEqual(fleetRows(decks, {fill: 'all', seat_class: 'seat99', overrides: {}})[0].mix,
    {seat2: 2, seat4: 1, seat6: 1});
  // Placing a fixed number per deck spreads that number, not the gate count.
  assert.deepEqual(fleetRows(decks, {fill: 'count', count: 3, seat_class: DEFAULT_SEAT_CLASS, overrides: {}})
    .map(row => row.mix), [{seat2: 1, seat4: 1, seat6: 1}, {seat2: 1, seat4: 1, seat6: 1}]);
  // And a deck the operator has edited by hand keeps what they wrote.
  assert.deepEqual(fleetRows(decks, {fill: 'all', seat_class: DEFAULT_SEAT_CLASS,
    overrides: {a: {seat2: 0, seat4: 0, seat6: 4}}})[0].mix, {seat2: 0, seat4: 0, seat6: 4});
});

test('demand is the baseline times the conversion rate, or the number entered directly', () => {
  const state = defaultState();
  assert.equal(state.demand.baseline, SEOUL_DAILY_TRIPS);
  // 13,500,000 x 0.5% is a UAM-sized number; a ratio would give 6.75 million.
  assert.equal(dailyTrips(state.demand), 67500);
  assert.equal(dailyTrips({...state.demand, mode: 'direct', riders: 10000}), 10000);
  // The row that is not chosen says nothing, however it is filled in.
  assert.equal(dailyTrips({...state.demand, mode: 'direct', riders: 0}), 0);
  assert.equal(dailyTrips({mode: 'baseline', baseline: 0, conversion_pct: 5}), 0);
});

test('every pair exists until it is cut, and excluding a vertiport cuts all of its own', () => {
  const pairs = allPairs(['a', 'b', 'c']);
  assert.equal(pairs.length, 3);
  assert.ok(pairs.every(pair => pair.kept));
  // The key does not depend on which end was clicked.
  assert.equal(pairKey('b', 'a'), pairKey('a', 'b'));
  const cut = allPairs(['a', 'b', 'c'], {broken: [pairKey('a', 'b')]});
  assert.equal(cut.filter(pair => pair.kept).length, 2);
  const out = allPairs(['a', 'b', 'c'], {excluded: ['c']});
  assert.deepEqual(out.filter(pair => pair.kept).map(pair => pair.key), [pairKey('a', 'b')]);
  assert.equal(livePairs(['a', 'b', 'c'], {excluded: ['c']}).length, 1);
});

test('cutting a line and joining it again is the same edit from the map or the list', () => {
  let state = scopeOf('a', 'b', 'c');
  state = togglePair(state, pairKey('a', 'b'));
  assert.equal(livePairs(state.scope, state).length, 2);
  state = togglePair(state, pairKey('a', 'b'));
  assert.equal(livePairs(state.scope, state).length, 3);
  // Joining a pair whose end was excluded brings that end back rather than
  // leaving a line the operator clicked on still dead.
  state = {...state, excluded: ['c']};
  state = togglePair(state, pairKey('a', 'c'));
  assert.deepEqual(state.excluded, []);
  assert.equal(livePairs(state.scope, state).length, 3);
});

test('the list says how many connections each vertiport still carries', () => {
  const state = {...scopeOf('a', 'b', 'c'), broken: [pairKey('a', 'b')]};
  const counts = pairCounts(state.scope, state);
  assert.equal(counts.get('a'), 1);
  assert.equal(counts.get('b'), 1);
  assert.equal(counts.get('c'), 2);
});

test('the operating day is read from the clock and may run past midnight', () => {
  assert.equal(clockMinutes('06:30'), 390);
  assert.equal(clockMinutes('24:00'), null);
  assert.equal(clockMinutes('6:5'), null);
  assert.equal(operatingMinutes({start: '06:30', end: '21:30'}), 900);
  assert.equal(operatingMinutes({start: '22:00', end: '02:00'}), 240);
  assert.equal(operatingMinutes({start: '06:30', end: 'x'}), 0);
  assert.match(describeHours({start: '06:30', end: '21:30'}), /15시간/);
});

test('the operating window clips the 24-hour UAM demand instead of compressing it', () => {
  const curve = [1.9581,1.3959,1.0857,.8918,1.2796,2.7142,4.2458,5.3509,5.6223,5.3121,5.1764,5.1377,
    5.0407,5.1764,5.2927,5.4672,5.7387,5.8938,5.7774,5.2540,4.7111,4.4785,4.0132,2.9857];
  assert.equal(operatingTrips(67500, {start: '06:30', end: '21:30'}, curve), 53537);
  assert.equal(operatingTrips(67500, {start: '23:00', end: '01:00'}, curve), 3337);
  assert.equal(operatingTrips(67500, {start: '06:30', end: '06:30'}, curve), 0);
});

test('a fixed seed must be a whole number of at least one; random has none', () => {
  assert.equal(resolveSeed({mode: 'random', value: 7}), null);
  assert.equal(resolveSeed({mode: 'fixed', value: '7'}), 7);
  assert.equal(resolveSeed({mode: 'fixed', value: 0}), null);
  assert.equal(resolveSeed({mode: 'fixed', value: 'x'}), null);
});

test('the bulk placement fills every deck with one size and an override gives it a mix', () => {
  const all = fleetRows(RECORDS, {fill: 'all', seat_class: 'seat2', overrides: {}});
  assert.deepEqual(all.map(row => row.aircraft), [4, 6, 2]);
  assert.deepEqual(all[0].mix, {seat2: 4, seat4: 0, seat6: 0});
  assert.equal(fleetTotals(all).aircraft, 12);
  assert.equal(fleetTotals(all).seats, 24);
  const each = fleetRows(RECORDS, {fill: 'count', count: 3, seat_class: 'seat4', overrides: {}});
  // Never more than the deck has gates for.
  assert.deepEqual(each.map(row => row.aircraft), [3, 3, 2]);
  assert.equal(each[0].seats, 12);
  assert.deepEqual(fleetRows(RECORDS, {fill: 'none', seat_class: 'seat2'}).map(row => row.aircraft), [0, 0, 0]);
  // A deck of its own: two two-seaters and a four standing together.
  const mixed = fleetRows(RECORDS, {fill: 'all', seat_class: 'seat2', overrides: {'vp-2': {seat2: 2, seat4: 1, seat6: 0}}});
  assert.equal(mixed[1].aircraft, 3);
  assert.equal(mixed[1].seats, 8);
  assert.equal(mixed[1].custom, true);
  assert.equal(mixed[0].custom, false);
  // A deck edited when it had more gates than it has now is held to what it has.
  assert.equal(fleetRows(RECORDS, {fill: 'none', overrides: {'vp-3': {seat2: 9, seat4: 9, seat6: 9}}})[2].aircraft, 2);
  // An eight-seat count from before 2026-12-14 names no cabin any more and is not counted.
  assert.equal(fleetRows(RECORDS, {fill: 'none', overrides: {'vp-3': {seat8: 2}}})[2].aircraft, 0);
});

test('raising one size takes the room from the others rather than being refused', () => {
  assert.equal(mixTotal({seat2: 2, seat4: 1, seat6: 0}), 3);
  assert.equal(mixSeats({seat2: 2, seat4: 1, seat6: 0}), 8);
  // Four gates already full of two-seaters: asking for three sixes leaves one two.
  assert.deepEqual(fitMix({seat2: 4, seat4: 0, seat6: 0}, 'seat6', 3, 4), {seat2: 1, seat4: 0, seat6: 3});
  // The excess comes off whichever class has the most, one at a time, so a mix
  // keeps its shape instead of one size being wiped out.
  assert.deepEqual(fitMix({seat2: 2, seat4: 2, seat6: 0}, 'seat6', 3, 4), {seat2: 0, seat4: 1, seat6: 3});
  // Asking for more than the deck has gates for gets the gates.
  assert.deepEqual(fitMix({seat2: 0, seat4: 0, seat6: 0}, 'seat4', 99, 4), {seat2: 0, seat4: 4, seat6: 0});
  // Nonsense typed into the box is nothing, not a crash.
  assert.deepEqual(fitMix({seat2: 1, seat4: 0, seat6: 0}, 'seat2', '', 4), {seat2: 0, seat4: 0, seat6: 0});
  assert.deepEqual(fitMix({seat2: 1, seat4: 0, seat6: 0}, 'seat2', -3, 4), {seat2: 0, seat4: 0, seat6: 0});
  // There is room to spare: nothing else moves.
  assert.deepEqual(fitMix({seat2: 1, seat4: 1, seat6: 0}, 'seat6', 1, 6), {seat2: 1, seat4: 1, seat6: 1});
  assert.deepEqual(clampMix({seat2: 3, seat4: 3, seat6: 3}, 4), {seat2: 1, seat4: 1, seat6: 2});
  assert.deepEqual(clampMix({seat2: 1, seat4: 1, seat6: 0}, 0), {seat2: 0, seat4: 0, seat6: 0});
});

test('the seat ceiling is the fleet against the length of the day', () => {
  const rows = fleetRows(RECORDS, {fill: 'all', seat_class: 'seat2', overrides: {}});
  // 24 seats, 900 minutes, one 30 minute turn each: 30 turns.
  assert.equal(seatCapacity(rows, {start: '06:30', end: '21:30'}), 720);
  assert.equal(seatCapacity(rows, {start: '06:30', end: '06:30'}), 0);
});

// ---- the request -------------------------------------------------------

test('capacity and operating-window counts never submit the inactive daily forecast', () => {
  const state=scopeOf('vp-1','vp-2');
  const input={...state.demand,mode:'capacity',capacity_pct:80};
  const body=demand=>buildRequest({...state,demand},RECORDS);
  assert.equal(body(input).request.demand.capacity_pct,80);
  assert.equal(body(input).request.demand.mode,'capacity');
  assert.equal(body(input).request.demand.daily_trips,undefined);
  for(const capacity_pct of [0,101,4.5,NaN])assert.ok(body({...input,capacity_pct}).errors);
  const window={...input,mode:'window',window_trips:1250};
  assert.equal(body(window).request.demand.window_trips,1250);
  assert.equal(body(window).request.demand.capacity_pct,undefined);
  assert.ok(body({...window,window_trips:0}).errors);
});

test('the request carries the scope, the live pairs, the demand, the day, the seed and the fleet', () => {
  const state = {...scopeOf('vp-1', 'vp-2', 'vp-3'), broken: [pairKey('vp-1', 'vp-3')],
    seed: {mode: 'fixed', value: 12}, fleet: {fill: 'all', seat_class: 'seat2', overrides: {}},
    schedule_planning: {calibration_id: 'seoul_uam_20260921', fato_headway_s: 60}};
  const {request, errors} = buildRequest(state, RECORDS);
  assert.equal(errors, undefined);
  assert.deepEqual(request.vertiports, ['vp-1', 'vp-2', 'vp-3']);
  assert.equal(request.pairs.length, 2);
  assert.equal(request.demand.daily_trips, 67500);
  assert.equal(request.operating.minutes, 900);
  assert.deepEqual(request.seed, {mode: 'fixed', value: 12});
  assert.equal(request.fleet.reduce((sum, row) => sum + row.aircraft, 0), 12);
  assert.deepEqual(request.fleet[0].aircraft_by_class, {seat2: 4, seat4: 0, seat6: 0});
  assert.equal(request.fleet[0].seats, 8);
  assert.deepEqual(request.planning, state.schedule_planning);
});

test('a setup that cannot be generated says why instead of being sent', () => {
  assert.match(buildRequest(defaultState(), RECORDS).errors.join(' '), /2곳 이상/);
  const alone = {...scopeOf('vp-1', 'vp-2'), broken: [pairKey('vp-1', 'vp-2')]};
  assert.match(buildRequest(alone, RECORDS).errors.join(' '), /연결된 버티포트 쌍 없음/);
  const empty = {...scopeOf('vp-1', 'vp-2'), fleet: {fill: 'none', overrides: {}}};
  assert.match(buildRequest(empty, RECORDS).errors.join(' '), /배치된 기체 없음/);
  const noDemand = {...scopeOf('vp-1', 'vp-2'), demand: {mode: 'direct', riders: 0}};
  assert.match(buildRequest(noDemand, RECORDS).errors.join(' '), /하루 수요 0/);
  const badSeed = {...scopeOf('vp-1', 'vp-2'), seed: {mode: 'fixed', value: 0}};
  assert.match(buildRequest(badSeed, RECORDS).errors.join(' '), /시드/);
  // A vertiport deleted elsewhere simply leaves the scope.
  assert.deepEqual(buildRequest(scopeOf('vp-1', 'gone'), RECORDS).errors.length, 1);
});

test('the saved file holds the request, the vertiports it names and every pair with its state', () => {
  const state = {...scopeOf('vp-1', 'vp-2', 'vp-3'), broken: [pairKey('vp-1', 'vp-3')]};
  const saved = initialStateDocument(state, RECORDS, {generatedAt: '2026-09-10T00:00:00.000Z'});
  assert.equal(saved.kind, 'aerodt.multi_flight_setup');
  assert.equal(saved.incomplete, null);
  assert.equal(saved.vertiports.length, 3);
  assert.equal(saved.vertiports[0].gates, 4);
  assert.equal(saved.pairs.length, 3);
  assert.equal(saved.pairs.filter(pair => pair.connected).length, 2);
  assert.equal(saved.fleet.length, 3);
  // An unfinished setup is still worth keeping; it says what is missing.
  const partial = initialStateDocument(defaultState(), RECORDS, {generatedAt: '2026-09-10T00:00:00.000Z'});
  assert.equal(partial.request, null);
  assert.ok(partial.incomplete.length);
});

// ---- the panel ---------------------------------------------------------

function mount({records = RECORDS, generate = null, plans = null, demandDefaults = null} = {}) {
  const calls = {pairs: [], editor: [], scrap: [], notices: [], saved: [], quiet: [], controls: []};
  const panel = new DemandPanel({document: fakeDocument,
    // The dashboard's own endpoint answers {vertiports: [...]}, which is what
    // this hands over; a bare list is accepted as well.
    api: {list: async () => ({vertiports: records}), ...(generate ? {generate} : {}), ...(demandDefaults ? {demandDefaults} : {})},
    notify: (status, message) => calls.notices.push([status, message]),
    onPairs: (pairs, options) => calls.pairs.push({pairs, options}),
    onDemandEditor: editor => calls.editor.push(editor),
    onScrap: scrap => calls.scrap.push(scrap),
    onQuiet: active => calls.quiet.push(active),
    download: (name, text) => {calls.saved.push({name, text}); return true;},
    plans, onControlPanel: plan => {calls.controls.push(plan); return plan;},
    now: () => new Date('2026-09-10T01:02:03.000Z')});
  const root = fakeDocument.createElement('div');
  return {panel, root, calls, ready: panel.render(root)};
}

test('a vertiport the map has not placed is not offered for a flight day', async () => {
  const {panel, ready} = mount({records: [...RECORDS, {id: 'vp-4', name: '미배치', gates: 2}]});
  await ready;
  assert.deepEqual(panel.records.map(item => item.id), ['vp-1', 'vp-2', 'vp-3']);
});

test('the scope list offers every saved vertiport and a scrap takes several at once', async () => {
  const {panel, root, calls, ready} = mount();
  await ready;
  // Seven: demand, resources, planning criteria and manual flight.
  assert.equal(root.querySelectorAll('.dm-step').length, 7);
  assert.ok(root.querySelector('#demand-manual-want'));
  // One heading naming the classification, then a row per deck.
  const scopeTable = root.querySelector('#demand-scope-table');
  assert.equal(scopeTable.querySelectorAll('.dm-row-group').length, 1);
  assert.equal(scopeTable.querySelectorAll('.dm-row').length, 4);
  // Arming the scrap hands the map a handler; the map answers with what the
  // rectangle enclosed.
  root.querySelector('#demand-scrap').click();
  const armed = calls.scrap.at(-1);
  assert.ok(armed);
  // The button is the only sign the map is armed, so it has to say so, and
  // pressing it again has to disarm it.
  assert.equal(root.querySelector('#demand-scrap').getAttribute('aria-pressed'), 'true');
  assert.match(root.querySelector('#demand-scrap').textContent, /끄기/);
  armed.finish();
  assert.equal(calls.scrap.at(-1), null,'the map releases the panel that opened it');
  root.querySelector('#demand-scrap').click();
  assert.ok(calls.scrap.at(-1));
  root.querySelector('#demand-scrap').click();
  assert.equal(calls.scrap.at(-1), null);
  assert.equal(root.querySelector('#demand-scrap').getAttribute('aria-pressed'), 'false');
  root.querySelector('#demand-scrap').click();
  assert.ok(calls.scrap.at(-1));
  assert.deepEqual(armed.records().map(item => item.id), ['vp-1', 'vp-2', 'vp-3']);
  armed.onScrap(['vp-1', 'vp-2']);
  assert.deepEqual(armed.selected(),['vp-1','vp-2'],'map reflects the live selection');
  assert.deepEqual(panel.state.scope, ['vp-1', 'vp-2']);
  // A click on one vertiport takes it in, and another takes it out again.
  armed.onToggle('vp-3');
  assert.equal(panel.state.scope.length, 3);
  armed.onToggle('vp-3');
  assert.equal(panel.state.scope.length, 2);
  // Something the map does not know about is not taken in, and an empty box
  // says it caught nothing rather than claiming a selection.
  armed.onScrap(['vp-nope']);
  assert.equal(panel.state.scope.length, 2);
  assert.match(calls.notices.at(-1)[1], /새로 선택할 버티포트 없음/);
  root.querySelector('#demand-scope-all').click();
  assert.equal(panel.state.scope.length, 3);
  root.querySelector('#demand-scope-none').click();
  assert.equal(panel.state.scope.length, 0);
});

test('leaving the scope step disarms the scrap, and the header keeps the answer', async () => {
  const {panel, root, calls, ready} = mount();
  await ready;
  root.querySelector('#demand-scope-all').click();
  root.querySelector('#demand-scrap').click();
  assert.ok(calls.scrap.at(-1));
  root.querySelector('#dm-head-demand').click();
  assert.equal(calls.scrap.at(-1), null);
  assert.equal(panel.scrapping, false);
  assert.equal(root.querySelector('#dm-head-scope').getAttribute('aria-expanded'), 'false');
  assert.match(root.querySelector('#dm-head-scope').textContent, /3 \/ 3곳/);
});

test('the pairs are drawn only while their step is open, and the map can cut one', async () => {
  const {panel, root, calls, ready} = mount();
  await ready;
  root.querySelector('#demand-scope-all').click();
  // Nothing is on the map while the scope step is open.
  assert.deepEqual(calls.pairs.at(-1).pairs, []);
  assert.equal(calls.editor.at(-1), null);
  root.querySelector('#dm-head-demand').click();
  assert.equal(calls.pairs.at(-1).pairs.length, 3);
  const editor = calls.editor.at(-1);
  assert.ok(editor);
  editor.onPair({key: pairKey('vp-1', 'vp-2')});
  assert.equal(livePairs(panel.state.scope, panel.state).length, 2);
  assert.equal(calls.pairs.at(-1).pairs.filter(pair => pair.kept).length, 2);
  // Selecting one in the list draws its own connections strongly.
  root.querySelector('#demand-pair-table').querySelector('.dm-row-pick').click();
  assert.equal(calls.pairs.at(-1).options.focus, 'vp-1');
  // Unchecking a vertiport takes all of its pairs with it.
  root.querySelector('#dm-pair-vp-3').onchange();
  assert.equal(livePairs(panel.state.scope, panel.state).length, 0);
  root.querySelector('#demand-link-all').click();
  assert.equal(livePairs(panel.state.scope, panel.state).length, 3);
  root.querySelector('#demand-link-none').click();
  assert.equal(livePairs(panel.state.scope, panel.state).length, 0);
});

test('the route network drops to background for the whole setup and comes back on the way out', async () => {
  const {panel, root, calls, ready} = mount();
  await ready;
  assert.equal(calls.quiet.at(-1), true, '첫 단계에서도 항로는 배경이어야 합니다');
  root.querySelector('#dm-head-demand').click();
  assert.equal(calls.quiet.at(-1), true);
  panel.deactivate();
  assert.equal(calls.quiet.at(-1), false);
});

test('a cut pair and a kept one are told apart in the list as well as on the map', async () => {
  const {panel, root, ready} = mount();
  await ready;
  root.querySelector('#demand-scope-all').click();
  root.querySelector('#dm-head-demand').click();
  const rowOf = id => root.querySelector(`#demand-pair-table`).querySelectorAll('.dm-row').find(row => row.getAttribute('data-id') === id);
  assert.equal(rowOf('vp-3').getAttribute('data-state'), 'on');
  root.querySelector('#dm-pair-vp-3').onchange();
  assert.equal(rowOf('vp-3').getAttribute('data-state'), 'off');
  assert.match(rowOf('vp-3').textContent, /제외/);
  // A facility still in but with nothing left to fly to is its own case.
  root.querySelector('#demand-link-none').click();
  assert.match(rowOf('vp-1').textContent, /고립/);
  assert.equal(rowOf('vp-1').getAttribute('data-state'), 'off');
});

test('deactivating clears the pairs, the editor and the scrap', async () => {
  const {panel, calls, ready} = mount();
  await ready;
  panel.setScrapping(true);
  panel.deactivate();
  assert.deepEqual(calls.pairs.at(-1).pairs, []);
  assert.equal(calls.editor.at(-1), null);
  assert.equal(calls.scrap.at(-1), null);
  assert.equal(calls.quiet.at(-1), false);
});

test('changing flight optimization discards the old capacity and retains the selected objective',async()=>{
  const {panel,root,ready}=mount();
  await ready;
  panel.api.capacity=async()=>({seed:42,capacity:{reference_passengers:80,reference_flights:21}});
  panel.reset();
  panel.setScope(['vp-1','vp-2']);
  panel.showStep('demand');
  assert.equal(panel.summaryView().request.demand.objective,'max_flights');
  await panel.calculateCapacity();
  assert.equal(panel.estimate().reference_flights,21);
  root.querySelector('#demand-objective').onchange({target:{value:'passengers'}});
  assert.equal(panel.estimate(),null);
  assert.equal(panel.summaryView().request.demand.objective,'passengers');
});

test('a preview keeps one seed and scales immediately until a planning constraint changes',async()=>{
  const {panel,root,ready}=mount();
  await ready;
  panel.api.capacity=async request=>{
    assert.equal(request.demand.mode,'capacity');
    return {seed:27,capacity:{reference_passengers:151,reference_flights:34}};
  };
  panel.reset();
  panel.setScope(['vp-1','vp-2']);
  panel.showStep('demand');
  assert.equal(panel.state.demand.mode,'capacity');
  assert.equal(await panel.calculateCapacity(),true);
  assert.deepEqual(panel.state.seed,{mode:'fixed',value:27});
  assert.equal(panel.summaryView().capacity.target_passengers,121);
  const slider=root.querySelector('#demand-capacity-slider');
  slider.oninput({target:{value:'50'}});
  assert.equal(root.querySelector('#demand-trips').textContent,'76명');
  assert.equal(panel.summaryView().request.demand.capacity_pct,50);
  panel.state={...panel.state,operating:{...panel.state.operating,end:'12:20'}};
  assert.equal(panel.estimate(),null);
  let reply;
  panel.api.capacity=()=>new Promise(resolve=>{reply=resolve;});
  const pending=panel.calculateCapacity();
  panel.setScope(['vp-2','vp-3']);
  reply({seed:99,capacity:{reference_passengers:10}});
  assert.equal(await pending,false);
  assert.equal(panel.estimate(),null);
  assert.equal(panel.state.seed.value,27);
});

test('typing a demand figure updates the readout without rebuilding the form', async () => {
  const {panel, root, ready} = mount();
  await ready;
  root.querySelector('#dm-head-demand').click();
  const conversion = root.querySelector('#demand-conversion');
  conversion.value = '1';
  conversion.oninput({target: conversion});
  assert.equal(root.querySelector('#demand-trips').textContent, (135000).toLocaleString('ko-KR') + '명');
  assert.equal(root.querySelector('#demand-conversion'), conversion, '입력 칸이 그대로 남아 있어야 커서를 잃지 않습니다');
  root.querySelector('#demand-mode-direct').onchange();
  assert.equal(panel.state.demand.mode, 'direct');
});

test('the seed value is only editable while the seed is fixed', async () => {
  const {panel, root, ready} = mount();
  await ready;
  root.querySelector('#dm-head-seed').click();
  assert.equal(root.querySelector('#demand-seed').disabled, true);
  root.querySelector('#demand-seed-fixed').onchange();
  assert.equal(root.querySelector('#demand-seed').disabled, false);
  const seed = root.querySelector('#demand-seed');
  seed.value = '0';
  seed.oninput({target: seed});
  assert.equal(seed.getAttribute('aria-invalid'), 'true');
  assert.match(root.querySelector('#dm-head-seed').textContent,/배정 번호 확인 필요/);
  seed.value = '42';
  seed.oninput({target: seed});
  assert.equal(seed.getAttribute('aria-invalid'), 'false');
  assert.match(root.querySelector('#dm-head-seed').textContent,/배정 번호 42/);
  assert.equal(resolveSeed(panel.state.seed), 42);
  // The header carries the answer once the step is confirmed.
  root.querySelector('#dm-body-seed').querySelector('.dm-confirm').click();
  assert.match(root.querySelector('#dm-head-seed').textContent, /배정 번호 42/);
  assert.equal(root.querySelector('#dm-body-seed').hidden, true);
});

test('a deck is given a mix of sizes and the gates hold the total down', async () => {
  const {panel, root, ready} = mount();
  await ready;
  root.querySelector('#demand-scope-all').click();
  root.querySelector('#dm-head-fleet').click();
  assert.match(root.querySelector('#demand-fleet-total').textContent, /^12대/);
  // 강남 has six gates and starts with two of each size. Asking for four sixes
  // takes one off each of the others, and the row corrects itself on screen.
  const sixes = root.querySelector('#dm-fleet-vp-2-seat6');
  sixes.value = '4';
  sixes.oninput({target: sixes});
  const row = fleetRows(panel.scopeRecords(), panel.state.fleet).find(item => item.id === 'vp-2');
  assert.deepEqual(row.mix, {seat2: 1, seat4: 1, seat6: 4});
  assert.equal(row.aircraft, 6);
  assert.equal(row.seats, 30);
  assert.equal(root.querySelector('#dm-fleet-vp-2-seat2').value, '1', '밀려난 대수가 화면에도 반영되어야 합니다');
  // The spinner keeps its place: the row is corrected, not rebuilt.
  assert.equal(root.querySelector('#dm-fleet-vp-2-seat6'), sixes);
  assert.match(root.querySelector('#demand-fleet-total').textContent, /^12대/);
  // The header above says the same thing as the total below it.
  assert.match(root.querySelector('#dm-head-fleet').textContent, /12대, 50석/);
  // Asking for more than the deck has gates for gets the gates.
  sixes.value = '99';
  sixes.oninput({target: sixes});
  assert.equal(fleetRows(panel.scopeRecords(), panel.state.fleet).find(item => item.id === 'vp-2').aircraft, 6);
  assert.equal(root.querySelector('#dm-fleet-vp-2-seat2').value, '0');
  // The bulk button is what puts an individual correction back.
  root.querySelector('#demand-fleet-apply').click();
  assert.equal(fleetTotals(fleetRows(panel.scopeRecords(), panel.state.fleet)).seats, 44);
  const fill = root.querySelector('#demand-fill');
  fill.value = 'none';
  fill.onchange({target: fill});
  assert.match(root.querySelector('#dm-head-fleet').textContent, /0대/);
});

test('a generated day can be reviewed before explicitly opening operation mode', async () => {
  const applied = {schedule: {flights: 128}};
  let finish;
  const {panel, root, calls, ready} = mount({
    generate: () => new Promise(resolve => {finish = resolve;})});
  await ready;
  root.querySelector('#demand-scope-all').click();
  const pending = panel.generate();
  assert.deepEqual(calls.controls, [], '적용을 기다리는 동안 운항 모드를 열지 않습니다');
  finish({flights: 128, applied});
  await pending;
  assert.deepEqual(calls.controls, [], '생성만으로 운항 모드를 열지 않습니다');
  assert.equal(panel.plan, applied, '계획과 설정은 다시 확인할 수 있습니다');
  await panel.openControlPanel();
  assert.deepEqual(calls.controls,[applied]);
  assert.equal(panel.planBusy, '', '전환 상태를 지웁니다');
});

test('a failed operation entry retains the generated day for retry without regenerating it', async () => {
  const applied = {schedule: {flights: 128}};
  let generations = 0;
  const {panel, root, ready} = mount({generate: async () => {generations++; return {flights: 128, applied};}});
  await ready;
  root.querySelector('#demand-scope-all').click();
  panel.onControlPanel = async () => null;
  assert.equal((await panel.generate()).applied,applied);
  assert.equal(await panel.openControlPanel(),null);
  assert.equal(panel.plan, applied);
  assert.match(panel.planError, /운항 모드/);
  panel.onControlPanel = async () => ({control_open: true});
  assert.deepEqual(await panel.openControlPanel(), {control_open: true});
  assert.equal(panel.planError, '');
  assert.equal(generations, 1);
});

test('operation entry focuses a populated departure port only after its acknowledgement', async () => {
  const {panel, ready} = mount();
  await ready;
  panel.plan = {schedule: {busiest_origin: 'vp-2'}, initial_state: {placements: [{vertiport_id: 'vp-2'}]}};
  const focused = [];
  let finish;
  panel.onFocus = record => focused.push(record.id);
  panel.onControlPanel = () => new Promise(resolve => {finish = resolve;});
  const pending = panel.openControlPanel();
  assert.deepEqual(focused, []);
  finish({control_open: true});
  await pending;
  assert.deepEqual(focused, ['vp-2']);
});

test('a zero-flight response cannot reopen a previously loaded day', async () => {
  const {panel, root, calls, ready} = mount({generate: async () => ({flights: 0})});
  await ready;
  root.querySelector('#demand-scope-all').click();
  panel.plan = {schedule: {flights: 128}};
  await panel.generate();
  assert.deepEqual(calls.controls, []);
});

test('a request that produced no day leaves the setup where it is', async () => {
  // The generator answering without handing a day over is not a day, and
  // opening a console onto nothing would be worse than saying nothing.
  const {panel, root, calls, ready} = mount({generate: async () => ({flights: 0})});
  await ready;
  root.querySelector('#demand-scope-all').click();
  await panel.generate();
  assert.deepEqual(calls.controls, []);
  // Nor does a generator that is not connected yet.
  const missing = mount({generate: async () => {throw Object.assign(new Error('nope'), {status: 404});}});
  await missing.ready;
  missing.root.querySelector('#demand-scope-all').click();
  await missing.panel.generate();
  assert.deepEqual(missing.calls.controls, []);
});

test('generating asks for the run, and says so plainly when the generator is not there yet', async () => {
  const asked = [];
  const {panel, root, ready} = mount({generate: async request => {asked.push(request); return {flights: 128,
    summary: {operating_window_demand_passengers: 53537, out_of_window_demand_passengers: 13963,
      capacity_delayed_flights: 18, capacity_delay_seconds_max: 125, turnaround_recovery_seconds: 120}};}});
  await ready;
  root.querySelector('#demand-scope-all').click();
  await panel.generate();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].vertiports.length, 3);
  assert.match(panel.result, /생성 완료: 비행 128편/);
  assert.match(panel.result, /운항시간 수요 53,537명, 항로 반영 53,537명, 시간 외 13,963명/);
  assert.match(panel.result, /계획 슬롯 조정 18편 \(최대 3분\), 회항 회복여유 2분/);
  // Pressing it again simply asks for another one.
  await panel.generate();
  assert.equal(asked.length, 2);

  const missing = mount();
  await missing.ready;
  missing.root.querySelector('#demand-scope-all').click();
  const request = await missing.panel.generate();
  assert.ok(request, '생성기가 없어도 설정은 그대로 남아야 합니다');
  assert.match(missing.panel.result, /생성기 미연결/);

  const failing = mount({generate: async () => {throw Object.assign(new Error('nope'), {status: 404});}});
  await failing.ready;
  failing.root.querySelector('#demand-scope-all').click();
  assert.equal(await failing.panel.generate(), null);
  assert.match(failing.panel.result, /생성기 미연결/);
});

test('an incomplete setup is refused with the reason in the panel, not sent', async () => {
  const asked = [];
  const {panel, root, ready} = mount({generate: async request => {asked.push(request); return {};}});
  await ready;
  await panel.generate();
  assert.equal(asked.length, 0);
  assert.match(root.querySelector('#demand-error').textContent, /2곳 이상/);
});

test('a disconnected pair is visibly excluded rather than silently flown direct', async () => {
  const {panel, root, ready, calls} = mount({generate: async () => ({
    flights: 12, summary: {routed_pairs: 4, blocked_pairs: 2, direct_pairs: 0},
  })});
  await ready;
  root.querySelector('#demand-scope-all').click();
  await panel.generate();
  assert.match(panel.result, /항로 미연결 2개 방향 \(직항 대체 없음\)/);
  assert.match(panel.result, /직항 대체 없음/);
  assert.equal(calls.notices.at(-1)[0], 'warn');
});

test('the initial state downloads as one file and the reset button empties the form', async () => {
  const {panel, root, calls, ready} = mount();
  await ready;
  root.querySelector('#demand-scope-all').click();
  // The button for it is in the summary window now, beside the description of
  // what the file contains; the panel still writes it.
  assert.equal(root.querySelectorAll('#demand-download').length, 0);
  panel.save();
  const saved = calls.saved.at(-1);
  assert.match(saved.name, /^aerodt_multi_setup_20260910010203\.json$/);
  const parsed = JSON.parse(saved.text);
  assert.equal(parsed.vertiports.length, 3);
  assert.equal(parsed.request.pairs.length, 3);
  root.querySelector('#demand-reset').click();
  assert.deepEqual(panel.state.scope, []);
  assert.equal(panel.open, 'scope');
});

// ---- how it is joined up -----------------------------------------------

test('the multi tab holds the setup and gives the map back when it is left', async () => {
  const seen = [];
  const demandPanel = {render: root => {seen.push(['render', root.getAttribute('id')]);}, deactivate: () => seen.push(['deactivate'])};
  const plan = new PlanPanel({document: fakeDocument, demandPanel,
    api: {options: async () => ({vertiports: [], reachable: {}})},
    controlHost: fakeDocument.createElement('div')});
  const body = fakeDocument.createElement('div');
  plan.render(body);
  assert.equal(body.querySelector('#plan-tab-multi').textContent, '다수 비행');
  plan.selectTab('multi');
  assert.deepEqual(seen.at(-1), ['render', 'demand-slot']);
  plan.selectTab('single');
  assert.deepEqual(seen.at(-1), ['deactivate']);
  plan.destroy?.();
});

test('the page joins the panel to the map and the generator endpoint', () => {
  assert.match(app, /createPanel\(DemandPanel,/);
  assert.match(app, /showDemandPairs/);
  assert.match(app, /setDemandEditor/);
  assert.match(app, /setDemandFocus/);
  assert.match(app, /beginScrap/);
  assert.match(app, /cancelScrap/);
  assert.match(app, /\/api\/simulation\/plans\/multi/);
  assert.match(app, /planPanel=createPanel\(PlanPanel,\{api:planApi,demandPanel/);
});

test('the map holds the camera still while a scrap is drawn and gives it back after', () => {
  assert.match(globe, /beginScrap\(/);
  assert.match(globe, /enableInputs=false/);
  assert.match(globe, /cancelScrap\(\)/);
  // Destroying the map must not leave the camera disabled or the box behind.
  // Whichever line ending the file happens to carry: the checkout is mixed and
  // a source-matching test that depends on it fails for a reason nobody meant.
  const destroy=globe.match(/\n  destroy\(\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.match(destroy, /this\.cancelScrap\(\);/);
  assert.match(css, /\.map-scrap\{/);
  assert.match(css, /\.dm-step\{/);
});

const PLANNING_DEFAULTS = {fato_headway_s: 60, arrival_entry_headway_s: 150,
  native_air_allowance_s: 300, turnaround_recovery_s: 120,
  phase_floor_s: {gate_out: 177.5, takeoff: 13.7, climb: 46.1, descent: 45.1, landing: 22.8, gate_in: 160.7},
  phase_mean_s: {gate_out: 146.3}};

test('planning controls load server values, preserve edits and reset only planning', async () => {
  const {panel, root, ready} = mount({demandDefaults: async () => ({schedule_planning: PLANNING_DEFAULTS})});
  await ready;
  panel.setScope(['vp-1', 'vp-2']);
  panel.goto('planning');
  const input = root.querySelector('#dm-planning-fato_headway_s');
  assert.equal(input.value, '60');
  input.oninput({target: {value: '90'}});
  assert.equal(root.querySelector('#dm-planning-arrival_entry_headway_s').value, '150');
  assert.equal(root.querySelector('#dm-planning-native_air_allowance_s').value, '300');
  root.querySelector('#dm-planning-gate_out').oninput({target: {value: '200.5'}});
  assert.equal(panel.state.schedule_planning.fato_headway_s, 90);
  assert.equal(panel.state.schedule_planning.phase_floor_s.gate_out, 200.5);
  assert.equal(PLANNING_DEFAULTS.phase_floor_s.gate_out, 177.5);
  await panel.readWeightDefaults();
  assert.equal(panel.state.schedule_planning.fato_headway_s, 90);
  const result = buildRequest(panel.state, RECORDS);
  assert.equal(result.errors, undefined);
  assert.equal(result.request.planning.fato_headway_s, 90);
  assert.equal(result.request.planning.phase_floor_s.gate_out, 200.5);
  root.querySelector('#dm-planning-reset').click();
  assert.deepEqual(panel.state.scope, ['vp-1', 'vp-2']);
  assert.deepEqual(panel.state.schedule_planning, PLANNING_DEFAULTS);
  panel.reset();
  assert.deepEqual(panel.state.schedule_planning, PLANNING_DEFAULTS);
});

test('invalid planning values cannot become a generated request', async () => {
  const {panel, root, ready} = mount({demandDefaults: async () => ({schedule_planning: PLANNING_DEFAULTS})});
  await ready;
  panel.setScope(['vp-1', 'vp-2']);
  const input = root.querySelector('#dm-planning-fato_headway_s');
  for (const value of ['', '-1', '3601', 'NaN']) {
    input.oninput({target: {value}});
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(buildRequest(panel.state, RECORDS).errors.some(error => error.includes('스케줄링 기준')));
  }
  input.oninput({target: {value: '0'}});
  assert.equal(buildRequest(panel.state, RECORDS).errors, undefined);
  assert.equal(input.getAttribute('aria-invalid'), 'false');
});

test('unavailable planning defaults remain explicit and retryable', async () => {
  const {root, ready} = mount({demandDefaults: async () => {throw new Error('offline');}});
  await ready;
  assert.ok(root.querySelector('#dm-planning-retry'));
  assert.match(root.textContent, /서버 기본값 사용/);
});

test('generated preview leaves the older day untouched until apply, then one press applies it and hands over to the console',async()=>{
  const old={scenario_id:'old',schedule:{flights:2}},next={scenario_id:'new',schedule:{flights:1}};
  const {panel,calls,root,ready}=mount({generate:async()=>({review_id:'R1'})});await ready;
  root.querySelector('#demand-scope-all').click();
  const reviewed={review_id:'R1',flights:[{flight_plan_id:'F1',off_block_s:23,touchdown_s:321,
    origin_vertiport_id:'vp-1',destination_vertiport_id:'vp-2'}]};
  panel.plan=old;
  panel.api.review=async id=>{assert.equal(id,'R1');return reviewed;};
  let attempts=0;panel.api.applyReview=async id=>{assert.equal(id,'R1');attempts++;if(attempts===1)throw Error('운항 진행 중');return next;};
  await panel.generate();
  assert.equal(panel.plan,old);assert.ok(panel.reviewWindow.root);assert.deepEqual(calls.controls,[]);
  await panel.reviewWindow.apply();assert.match(panel.reviewWindow.root.textContent,/운항 진행 중/);
  assert.equal(panel.plan,old);assert.equal(panel.reviewWindow.actions.applied,false);
  await panel.reviewWindow.apply();assert.equal(panel.plan,next);
  assert.deepEqual(calls.controls,[next],'the applied day is opened in the console by the same press');
  assert.equal(panel.reviewWindow.root,null,'and the window has nothing left to offer');
  panel.plans={status:async()=>({scenario_id:'changed'})};
  assert.equal(await panel.openControlPanel(),null);assert.deepEqual(calls.controls,[next]);
});

test('a day stopped and set out again is still the applied plan; another schedule is not',async()=>{
  const {panel,calls,ready}=mount();await ready;
  panel.plan={scenario_id:'5d8c149b6cd3c059-850dee',schedule:{flights:3}};
  panel.plans={status:async()=>({scenario_id:'5d8c149b6cd3c059-769a22'})};
  assert.ok(await panel.openControlPanel());
  assert.equal(calls.controls.at(-1).scenario_id,'5d8c149b6cd3c059-769a22','the console is given the run that is on the decks');
  panel.plans={status:async()=>({scenario_id:'84e2ce3462d394fd-89dd1d'})};
  assert.equal(await panel.openControlPanel(),null);assert.equal(calls.controls.length,1);
  assert.match(panel.root.textContent,/계획이 바뀌었습니다/);
});

test('reopening an expired saved review clears the handle and explains how to generate another',async()=>{
  const {panel,root,ready}=mount();await ready;
  let removed;panel.reviewId='expired';panel.reviewStorage={removeItem:key=>{removed=key;}};
  panel.api.review=async()=>{throw Object.assign(new Error('HTTP 404'),{status:404});};
  panel.repaint();assert.ok(root.querySelector('#demand-review-open'));
  await panel.showReview();assert.equal(panel.reviewId,null);assert.match(removed,/review_id/);
  assert.match(root.querySelector('#demand-error').textContent,/검토 기간이 끝났습니다/);
});

test('overnight inputs retain the selected hourly demand release method in the generated request',async()=>{
  const {panel,ready,root}=mount();await ready;
  root.querySelector('#demand-scope-all').click();
  panel.open='hours';panel.repaint();
  const release=root.querySelector('#demand-release');
  assert.equal(release.value,'spread');
  root.querySelector('#demand-start').oninput({target:{value:'23:30'}});
  root.querySelector('#demand-end').oninput({target:{value:'02:30'}});
  for (const mode of ['hour_start','spread']) {
    release.onchange({target:{value:mode}});
    const {request}=panel.summaryView();
    assert.equal(request.demand_release,mode);
    assert.deepEqual(request.operating,{start:'23:30',end:'02:30',minutes:180});
  }
});

test('a completed review follows the UAM workspace even if the planning form was minimized',async()=>{
  let finish;
  const {panel,root,calls,ready}=mount({generate:()=>new Promise(resolve=>{finish=resolve;})});await ready;
  root.querySelector('#demand-scope-all').click();
  let reads=0;panel.api.review=async()=>{reads++;return {review_id:'R2',flights:[]};};
  const generating=panel.generate();panel.deactivate();
  finish({review_id:'R2'});await generating;
  assert.ok(panel.reviewWindow.root);assert.equal(reads,1);assert.deepEqual(calls.controls,[]);
  panel.reviewWindow.close();
  panel.canReview=()=>false;
  const second=panel.generate();finish({review_id:'R3'});await second;
  assert.equal(reads,1);assert.equal(panel.reviewWindow.root,null);
});

test('the five guided checks require a connected pair and a fleet',async()=>{
  const {panel,root,ready}=mount();await ready;
  panel.viewMode='custom';panel.repaint();
  assert.equal(panel.summaryView().scope_trips,0);
  root.querySelector('#demand-scope-all').click();
  assert.equal(panel.readiness.getAttribute('data-ready'),'true');
  panel.goto('links');
  root.querySelector('#demand-link-none').click();
  assert.equal(panel.readiness.getAttribute('data-ready'),'false');
  assert.match(panel.readiness.querySelector('summary').textContent,/연결/);
  root.querySelector('#demand-link-all').click();
  panel.goto('fleet');
  root.querySelector('#demand-fill').onchange({target:{value:'none'}});
  assert.match(panel.readiness.querySelector('summary').textContent,/기체 배치/);
  assert.equal(panel.advancedOpen,false);
});
test('generation and adoption survive a repeated gesture, another console and a lost HTTP reply',async()=>{
  let generates=0,applies=0,opens=0,occupied=true;
  const {panel,root,ready}=mount({generate:async()=>{generates++;return {review_id:'qa'};}});await ready;
  root.querySelector('#demand-scope-all').click();
  const plan={scenario_id:'new',schedule:{flights:1}};
  const review={review_id:'qa',flights:[{flight_plan_id:'F1'}]};
  panel.api.review=async()=>review;
  panel.api.applyReview=async()=>{applies++;review.applied=plan;throw new TypeError('network');};
  panel.plans={status:async()=>({control_open:occupied,scenario_id:applies?'new':'old'})};
  panel.onControlPanel=async p=>{assert.equal(p.scenario_id,'new');return ++opens>1?p:null;};
  await Promise.all([panel.generate(),panel.generate()]);
  assert.equal(generates,1);
  await panel.reviewWindow.apply();
  assert.equal(applies,0);
  occupied=false;
  await Promise.all([panel.reviewWindow.apply(),panel.reviewWindow.apply()]);
  assert.equal(panel.reviewWindow.actions.applied,true);
  await panel.reviewWindow.apply();
  assert.deepEqual([generates,applies,opens],[1,1,2]);
  assert.equal(panel.reviewWindow.root,null);
});
test('a shortage reopens its own input and finds its departure on the map',async()=>{
  const {panel,ready,root}=mount();await ready;
  root.querySelector('#demand-scope-all').click();
  let focused; panel.onFocus=record=>{focused=record.id;};panel.reviewId='R';
  panel.api.review=async()=>({flights:[],demand:[{from:'vp-1',to:'vp-2',reasons:['기체 미배정'],unserved_passengers:2}]});
  await panel.showReview();
  const dialog=panel.reviewWindow.root;
  assert.equal(dialog.querySelector('#schedule-review-apply').disabled,true);
  dialog.querySelector('#schedule-tab-demand').click();
  dialog.querySelector('.sr-fix').click();
  assert.deepEqual([panel.open,panel.focused,focused],['fleet','vp-1','vp-1']);
});


test('loading does not report a false empty scope and a missing arrival stand selects the destination',async()=>{
  const {panel,root,ready}=mount();
  assert.match(root.textContent,/목록 불러오는 중/);
  await ready;
  root.querySelector('#demand-scope-all').click();
  let focused;panel.onFocus=record=>{focused=record.id;}; panel.reviewId='R';
  panel.api.review=async()=>({flights:[],demand:[{from:'vp-1',to:'vp-2',reasons:['도착 주기장 부족'],unserved_passengers:2}]});
  await panel.showReview();const dialog=panel.reviewWindow.root;
  dialog.querySelector('#schedule-tab-demand').click();dialog.querySelector('.sr-fix').click();
  assert.deepEqual([panel.open,panel.focused,focused],['fleet','vp-2','vp-2']);
});

test('multi setup keeps readiness navigable and scope names label the port switches',async()=>{
  const {panel,root,ready}=mount();await ready;panel.viewMode='custom';panel.repaint();
  const checks=root.querySelector('details.sim-readiness');
  assert.ok(checks?.querySelector('summary'));
  assert.match(checks.querySelector('summary').textContent,/버티포트 2곳 이상/);
  assert.equal(checks.querySelectorAll('.sim-readiness-item').length,5);
  const box=root.querySelector('#demand-scope-table').querySelector('input');
  const label=root.querySelector('#demand-scope-table').querySelector('label');
  assert.match(box.getAttribute('id'),/^dm-scope-/);
  assert.equal(label.getAttribute('for'),box.getAttribute('id'));
  checks.open=true;root.querySelector('#demand-scope-all').click();
  assert.equal(root.querySelector('details.sim-readiness').open,true);
});


test('multi-flight setup shows only one of five editors and keeps the percentage and fleet when revisiting',async()=>{
  const {panel,root,ready,calls}=mount();await ready;
  panel.viewMode='custom';panel.repaint();
  const find=id=>root.querySelector('#'+id);
  const wizard=()=>root.querySelector('.dm-wizard');
  assert.deepEqual(wizard().querySelectorAll('.dm-title').map(n=>n.textContent),
    ['버티포트 선택','연결 확인','스케줄링','운항 시간','기체 배치']);
  const next=id=>find('dm-body-'+id).querySelector('.dm-confirm').click();
  const inactive=()=>wizard().querySelectorAll('.dm-body').filter(b=>b.hidden);
  assert.equal(inactive().length,4);assert.ok(inactive().every(box=>!box.children.length));
  find('demand-scope-all').click();
  assert.equal(find('demand-fill'),null);
  next('scope');assert.equal(panel.open,'links');assert.ok(find('demand-pair-table'));
  assert.equal(calls.pairs.at(-1).pairs.length,3);
  next('links');assert.equal(panel.open,'demand');assert.equal(calls.editor.at(-1),null);
  assert.equal(calls.pairs.at(-1).pairs.length,0);
  assert.equal(find('demand-capacity-percent').value,'80');
  assert.doesNotMatch(root.textContent,/1일 이용객|기준 교통량|시간대 수요 배치|시험 수송력|승객 수요|출발·도착 비중/);
  for(const id of ['demand-baseline','demand-capacity-check','demand-objective','demand-window-trips','demand-riders'])
    assert.equal(find(id),null,id);
  find('demand-capacity-slider').oninput({target:{value:'52'}});
  assert.equal(find('demand-capacity-percent').value,'52');
  next('demand');assert.equal(panel.open,'hours');assert.equal(find('demand-release'),null);
  next('hours');assert.equal(panel.open,'fleet');assert.ok(find('demand-fill'));
  const port=panel.scopeRecords()[0].id;
  panel.setMix(port,'seat4',1);const before=JSON.stringify(panel.state);
  panel.goto('demand');
  assert.equal(panel.fleetInputs,null);assert.equal(find('demand-capacity-percent').value,'52');
  panel.goto('fleet');assert.ok(panel.fleetInputs.has(port));
  assert.equal(JSON.stringify(panel.state),before);
  assert.equal(find('dm-body-fleet').querySelector('.dm-confirm'),null);
  assert.equal(find('demand-summary').textContent,'스케줄링 시작');
  assert.equal(panel.advancedOpen,false);
});

test('searching and changing a guided scope keeps the list in place and affects only the matched ports',async()=>{
  const {panel,root,ready}=mount();await ready;
  panel.viewMode='custom';panel.repaint();
  const byId=id=>root.querySelector('#'+id);
  const table=byId('demand-scope-table'),search=byId('demand-scope-search'),first=byId('dm-scope-vp-1');
  table.scrollTop=18;
  panel.toggleScope('vp-1');
  assert.equal(byId('dm-scope-vp-1'),first);assert.equal(first.checked,true);
  assert.equal(byId('demand-scope-table'),table);assert.equal(table.scrollTop,18);
  const query=term=>{search.value=term;search.oninput();};
  query('강 남');
  assert.equal(byId('demand-scope-all').textContent,'결과 선택');
  byId('demand-scope-all').click();assert.deepEqual(panel.state.scope,['vp-1','vp-2']);
  assert.equal(byId('demand-scope-search'),search);
  byId('demand-scope-none').click();assert.deepEqual(panel.state.scope,['vp-1']);
  query('VP-3');byId('dm-group-미분류').click();assert.deepEqual(panel.state.scope,['vp-1','vp-3']);
  assert.equal(byId('dm-scope-vp-3').checked,true);
  query('없는 곳');assert.equal(byId('demand-scope-all').disabled,true);
  assert.equal(byId('demand-scope-none').disabled,true);
  assert.match(byId('demand-scope-result').textContent,/없/);
  query('');byId('demand-scope-picked').click();
  assert.equal(byId('demand-scope-picked').getAttribute('aria-pressed'),'true');
  assert.equal(byId('dm-scope-vp-2').parent.hidden,true);
  assert.equal(first.parent.hidden,false);assert.equal(byId('dm-scope-vp-3').parent.hidden,false);
  assert.equal(panel.summaryNodes.get('scope').textContent,'2 / 3곳');
  panel.goto('hours');assert.equal(panel.refreshScope,null);
  panel.goto('scope');assert.deepEqual(panel.state.scope,['vp-1','vp-3']);
  panel.reset();assert.equal(byId('demand-scope-search').value,'');
  assert.equal(byId('demand-scope-picked').getAttribute('aria-pressed'),'false');
  assert.equal(byId('dm-scope-vp-3').checked,false);
});

test('a folded timetable reports completion immediately but opens its review only once asked',async()=>{
  let show,opened=0;
  const {panel,root,ready}=mount({generate:async()=>({review_id:'R1',summary:{flights:128}})});
  await ready;
  root.querySelector('#demand-scope-all').click();
  panel.onReviewReady=callback=>{show=callback;};
  panel.showReview=()=>{opened++;};
  await panel.generate();
  assert.equal(panel.reviewId,'R1');
  assert.match(root.querySelector('#demand-status').textContent,/128편/);
  assert.equal(opened,0);
  await show();assert.equal(opened,1);
  panel.reviewId='R2';
  await show();assert.equal(opened,1);
});

// Cruise links are reversible, except for explicitly one-way links. The
// return can take a different route. Never replace it with a straight line.
test('distance bounds apply to both directions over the saved network and never erase a manual cut',()=>{
  const point=(id,lat,lon)=>({id,latitude:lat,longitude:lon});
  const edge=(from,to,segment='F')=>({from,to,segment});
  const network={
    fatos:[{...point('a',0,0),vertiport:'vp-1'},{...point('b',0,.1),vertiport:'vp-2'},
      {...point('c',0,.2),vertiport:'vp-3'}],
    nodes:[point('west',0,.01),point('east',0,.09),point('turn',.08,.05)],
    links:[edge('a','west','C'),edge('west','a','G'),edge('b','east','C'),edge('east','b','G'),
      {...edge('west','east'),direction:'forward'},edge('east','turn'),edge('turn','west'),
      {...edge('east','west'),problem:'not available'},edge('east','c','G')]
  };
  const distances=routeDistances(network);
  const key=pairKey('vp-1','vp-2');
  const leg=distances.get(key);
  assert.ok(leg.min>11&&leg.min<12);assert.ok(leg.max>21&&leg.max<23);
  assert.equal(distances.has(pairKey('vp-2','vp-3')),false,'no return route');
  const state={...scopeOf('vp-1','vp-2','vp-3'),distances,range:{min:'10',max:'23'}};
  assert.deepEqual(buildRequest(state,RECORDS).request.pairs,[{from:'vp-1',to:'vp-2'}]);
  assert.deepEqual(initialStateDocument(state,RECORDS).pairs.map(p=>p.connected),[true,false,false]);
  for(const range of [{min:'12',max:''},{min:'',max:'20'},{min:'30',max:'20'}]){
    assert.equal(buildRequest({...state,range},RECORDS).request,undefined);
  }
  const cut=togglePair(state,key);
  assert.equal(livePairs(state.scope,cut).length,0);
  const cleared={...cut,range:null};
  assert.equal(livePairs(state.scope,cleared).length,2);
  assert.deepEqual(cleared.broken,[key]);
  assert.equal(rangeError(null),'');
  assert.ok(rangeError({min:'',max:'0'}));
  assert.ok(rangeError({min:'4',max:'2'}));
});

test('one guided action validates input and opens the capacity-based result without a preview or a second prompt',async()=>{
  const {panel,root,ready,calls}=mount();await ready;
  panel.viewMode='custom';panel.repaint();panel.setScope(['vp-1','vp-2','vp-3']);
  panel.cutPair(pairKey('vp-2','vp-3'));
  const requests=[],summary={seed:29,capacity:{reference_passengers:251,percent:50,target_passengers:126}};
  panel.api.capacity=()=>assert.fail('no separate capacity job');
  panel.onSummary=()=>assert.fail('no settings dialog');
  panel.api.generate=async request=>{requests.push(request);return {review_id:'day',summary};};
  panel.api.review=async id=>({review_id:id,summary,flights:[{flight_plan_id:'F1'}]});
  panel.showStep('demand');
  const find=id=>root.querySelector('#'+id);
  const set=n=>find('demand-capacity-percent').oninput({target:{value:String(n)}});
  for(const n of [0,101,4.5]){
    set(n);await panel.reviewSettings();
    assert.match(find('demand-error').textContent,/1~100/);
    assert.equal(requests.length,0);
  }
  set(50);
  const expected=buildRequest(panel.state,panel.records).request;
  find('demand-summary').click();
  const running=panel.pendingGeneration;
  assert.equal(find('demand-summary').disabled,true);
  assert.equal(panel.reviewSettings(),running);
  await running;
  assert.deepEqual(requests,[expected]);
  assert.equal(requests[0].pairs.length,2);
  assert.equal(requests[0].demand.capacity_pct,50);
  assert.deepEqual(calls.controls,[],'no publication or playback');
  assert.equal(find('demand-summary').disabled,false);
  assert.equal(find('demand-trips').textContent,'126명');
  assert.deepEqual(panel.state.seed,{mode:'fixed',value:29});
  const result=panel.reviewWindow.root;
  assert.ok(result.querySelector('#schedule-tab-gantt'));
  const basis=result.querySelector('.sr-basis').textContent;
  assert.match(basis,/251명/);assert.match(basis,/50%/);assert.match(basis,/126명/);
  result.querySelector('#schedule-save-setup').click();
  const saved=JSON.parse(calls.saved[0].text);
  assert.deepEqual(saved.request,{...expected,seed:{mode:'fixed',value:29}});
  panel.reviewWindow.close();
});

test('a folded scheduling job keeps its original conditions without replacing later edits',async()=>{
  const {panel,root,ready,calls}=mount();await ready;
  panel.viewMode='custom';panel.repaint();panel.setScope(['vp-1','vp-2']);
  let finish;
  const summary={seed:51,capacity:{percent:80,reference_passengers:25,target_passengers:20}};
  panel.api.generate=()=>new Promise(resolve=>{finish=resolve;});
  panel.api.review=async()=>({summary,flights:[]});
  const pending=panel.reviewSettings();
  panel.showStep('demand');
  root.querySelector('#demand-capacity-slider').oninput({target:{value:'1'}});
  finish({review_id:'day',summary});
  await pending;
  assert.equal(panel.state.demand.capacity_pct,1);
  assert.equal(panel.estimate(),null);
  assert.equal(panel.state.seed.mode,'random');
  panel.reviewWindow.root.querySelector('#schedule-save-setup').click();
  assert.equal(JSON.parse(calls.saved[0].text).request.demand.capacity_pct,80);
  panel.reviewWindow.root.querySelector('#schedule-review-edit').click();
  assert.equal(panel.open,'demand');
  assert.equal(root.querySelector('#demand-capacity-percent').value,'1');
});

test('failed scheduling releases the action for another attempt',async()=>{
  const {panel,root,ready}=mount();await ready;
  panel.viewMode='custom';panel.repaint();panel.setScope(['vp-1','vp-2']);
  panel.api.generate=async()=>{throw new Error('기체 없음');};
  await panel.reviewSettings();
  assert.equal(root.querySelector('#demand-summary').disabled,false);
  assert.match(root.querySelector('#demand-error').textContent,/기체 없음/);
  assert.ok(!panel.reviewWindow.root);
});

test('the setup shows the saved map immediately, reuses it on return, and refreshes changed routes before scheduling',async()=>{
  const root=fakeDocument.createElement('div');
  let runs=0,reads=0,revision='A',resolve;
  const api={
    catalog:()=>({revision,vertiports:RECORDS,network:{nodes:[],links:[],fatos:[]}}),
    list:()=>assert.fail('no redundant download'),
    demandDefaults:async()=>{reads++;if(reads===1)await new Promise(done=>{resolve=done;});return {};},
    capacity:async()=>({capacity:{reference_passengers:20,reference_flights:4},seed:39}),
    generate:async()=>{runs++}
  };
  const panel=new DemandPanel({api,document:fakeDocument});
  const pending=panel.render(root);
  assert.ok(root.querySelector('#demand-scope-table'));
  assert.equal(root.querySelector('#demand-summary').disabled,true);
  panel.setScope(['vp-1','vp-2']);resolve();await pending;
  assert.equal(root.querySelector('#demand-summary').disabled,false);
  panel.deactivate();await panel.render(root);assert.equal(reads,1);
  revision='B';await panel.reviewSettings();await panel.ready;
  assert.equal(runs,0);assert.equal(reads,2);assert.equal(panel.estimate(),null);
  panel.deactivate();panel.forgetCatalog();await panel.render(root);assert.equal(reads,3);
});

test('clearing a distance filter keeps individual cuts in the list, map and saved request in sync',async()=>{
  const {panel,root,ready,calls}=mount();await ready;
  panel.viewMode='custom';
  const [a,b,c]=RECORDS.map(r=>r.id);
  panel.state={...panel.state,scope:[a,b,c],distances:new Map([
    [pairKey(a,b),{min:8,max:10}], [pairKey(a,c),{min:16,max:20}], [pairKey(b,c),{min:20,max:25}],
  ])};
  panel.showStep('links');
  const find=id=>root.querySelector('#'+id);
  const limit=find('demand-distance-max');
  limit.value='20';limit.oninput({target:limit});
  assert.equal(calls.pairs.at(-1).pairs.filter(p=>p.kept).length,2);
  panel.cutPair(pairKey(a,b));
  assert.deepEqual(panel.summaryView().request.pairs,[{from:a,to:c}]);
  find('demand-distance-clear').click();
  assert.equal(panel.state.range,null);
  assert.deepEqual(panel.summaryView().request.pairs,[{from:a,to:c},{from:b,to:c}]);
  assert.deepEqual(calls.pairs.at(-1).pairs.filter(p=>!p.kept).map(p=>p.key),[pairKey(a,b)]);
  panel.showStep('seed');assert.ok(find('demand-seed'));
  assert.equal(root.querySelectorAll('#dm-head-fleet').length,1);
  assert.equal(root.querySelectorAll('#dm-head-seed').length,1);
  panel.reset();
  assert.equal(panel.state.distances.size,3);
  assert.equal(panel.state.demand.capacity_pct,80);
});

test('the entry cover surrounds publication, handoff and deck preparation once, including on reopen',async()=>{
  const {panel,ready}=mount();await ready;
  const plan={scenario_id:'day',initial_state:{placements:[{vertiport_id:'vp-2'}]}};
  const events=[];
  panel.reviewId='R';
  const review={review_id:'R',flights:[{flight_plan_id:'F1'}]};
  panel.api.review=async()=>review;
  panel.api.applyReview=async()=>{events.push('publish');review.applied=plan;return plan;};
  panel.plans={status:async()=>({scenario_id:'day'})};
  panel.onControlPanel=async()=>{events.push('open');return plan;};
  panel.onFocus=(record,options)=>{assert.equal(options.opening,true);events.push(record.id);};
  panel.withFlightView=async enter=>{
    events.push('cover');
    try{return await enter();}finally{events.push('release');}
  };
  await panel.showReview();
  await panel.reviewWindow.apply();
  assert.deepEqual(events,['cover','publish','open','vp-2','release']);
  events.length=0;await panel.showReview();await panel.reviewWindow.apply();
  assert.deepEqual(events,['cover','open','vp-2','release']);
});

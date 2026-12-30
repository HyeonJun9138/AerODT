import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument} from './fake_dom.mjs';
import {SEOUL_DAILY_TRIPS, allPairs, buildRequest, clockMinutes, dailyTrips, defaultState, clampMix, fitMix, fleetRows, fleetTotals, initialStateDocument, livePairs, mixSeats, mixTotal,
  operatingMinutes, pairKey, routeDistances, rangeError, resolveSeed, seatCapacity, spreadMix, togglePair,
  AAM_MIX, DEFAULT_SEAT_CLASS}
  from '../../../platform/web/demand_setup.js';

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

const web = new URL('../../../platform/web/', import.meta.url);
const app = readFileSync(new URL('app.js', web), 'utf8');
const css = readFileSync(new URL('styles.css', web), 'utf8');
const globe = readFileSync(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');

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

test('the operating day is read from the clock and may run past midnight', () => {
  assert.equal(clockMinutes('06:30'), 390);
  assert.equal(clockMinutes('24:00'), null);
  assert.equal(clockMinutes('6:5'), null);
  assert.equal(operatingMinutes({start: '06:30', end: '21:30'}), 900);
  assert.equal(operatingMinutes({start: '22:00', end: '02:00'}), 240);
  assert.equal(operatingMinutes({start: '06:30', end: 'x'}), 0);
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

// ---- how it is joined up -----------------------------------------------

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


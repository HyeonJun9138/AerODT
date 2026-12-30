// The pilot's seat of the flight room: the hands on the controls, and what the lower displays are told.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument} from './fake_dom.mjs';
import {CockpitConsole} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_console.js';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
import {observedCockpit} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_observed.js';
import {EmbeddedCockpit, seatState} from '../../../solutions/aam/integrated_operations/ui/cockpit/embedded_cockpit.js';
import {SeatControls, SeatDecks, seatChart, seatGround, seatPoint, seatTraffic, seatWeather} from '../../../solutions/aam/integrated_operations/ui/cockpit/seat_reports.js';

const near = (value, wanted, within = 1e-3) => assert.ok(Math.abs(value - wanted) < within, `${value} is not ${wanted}`);

test('hands move the stick, and a flight that flies itself shows its attitude there', () => {
  const seat = new SeatControls(), input = {forward: 1, right: 0, climb: 0, yaw: 0};
  const flying = {phase: 'flying', rotors_rpm: [560, 552.6], pitch_deg: 9, roll_deg: 0};
  let held = seat.update(flying, {forward: 0, right: 0, climb: 0, yaw: 0}, .03, 1112.6);
  assert.ok(held.pitch === 0, 'nobody holds it: the attitude of a hand flight is not the stick');
  near(held.throttle, .5, .001);
  assert.deepEqual([held.source, held.enabled], ['hand', true]);
  assert.ok(held.hands && !('throttle' in held.hands), 'the room has no thrust command to show');
  const first = seat.update(flying, input, .03, 1112.6).pitch;
  assert.ok(first < 0 && first > -1, 'the stick travels there, it does not jump');
  for (let i = 0; i < 60; i++) held = seat.update(flying, input, .03, 1112.6);
  assert.equal(held.pitch, -1, 'pushed forward');
  held = seat.update(flying, input, 0, 1112.6);
  assert.equal(held.pitch, -1, 'a paused flight holds it');
  for (let i = 0; i < 60; i++) held = seat.update({...flying, phase: 'landing'}, input, .03, 1112.6);
  near(held.pitch, 9 / 30);
  assert.deepEqual([held.source, held.hands], ['observation', null], 'the command column stays empty');
  for (let i = 0; i < 60; i++) held = seat.update({...flying, mission: {test_phase: 'climb'}}, input, .03, 1112.6);
  near(held.pitch, 9 / 30);
  for (let i = 0; i < 60; i++) held = seat.update({...flying, mission: {test_phase: 'manual'}}, input, .03, 1112.6);
  assert.equal(held.pitch, -1, 'a KP-2A flown by hand reports the stage manual');
});

test('on the rotors forward pushes the stick, on the wing the climb key pulls it, as the control surfaces have it', () => {
  const settle = state => {
    const seat = new SeatControls();
    return seat.update({phase: 'flying', ...state}, {forward: 1, right: 0, climb: 1, yaw: 0}, 0).pitch;
  };
  assert.equal(settle({}), -1);
  assert.equal(settle({cruise_requested: true}), 1);
  assert.equal(settle({nacelles: {tilt_from_vertical_deg: [80, 82]}}), 1);
});

test('the lever stands at the same place for the same rotor speed on the map and in the room', () => {
  const state = {rotors_rpm: [800], phase: 'ready'}, room = new SeatControls().update(state, null, 0, 1450).throttle;
  near(room, observedCockpit({}, {rotor_radps: 800 * Math.PI / 30}, null, 1450).controls.throttle, 1e-9);
  near(room, 800 / 1450);
});

test('the ground page says what the room is doing, and a place without one is not a failure', () => {
  const service = {stage: 'boarding', start_s: 10, vertiport: 'P', gate: 'G5', fato: 'F1', passengers: 4, on_board: 1,
    charger: 'C1', walk: {duration_s: 60, exit_s: 0}};
  const console = new CockpitConsole({document: fakeDocument});
  const paint = (state, airborne = false) => console.update({ground: seatGround(state), telemetry: {airborne}, psuless: true});
  paint({time_s: 40, ground_service: service});
  assert.equal(console.groundStatus.textContent, '탑승 중');
  assert.equal(console.passengers.textContent, '1');
  assert.match(console.groundNote.textContent, /주기장 G5 \/ FATO F1/);
  assert.equal(console.ground.disabled, true, 'the room has its own buttons for this');
  paint({time_s: 40, ground_service: {...service, stage: 'charging'}});
  assert.deepEqual([console.groundStatus.textContent, console.charger.textContent], ['충전 중', 'CONNECTED']);
  paint({time_s: 40});
  assert.equal(console.groundStatus.textContent, '주기');
  paint({time_s: 40}, true);
  assert.equal(console.groundNote.textContent, '비행 중');
  assert.equal(console.psuScreen.hidden, true, 'no PSU serves a hand flight');
  console.setFocused('psu');
  assert.equal(console.focused, false);
  console.setFocused('turnaround');
  console.setFocused(null);
  assert.equal(console.psuScreen.hidden, true);
  console.update({ground: null});
  assert.equal(console.psuScreen.hidden, false, 'the map keeps the page');
  assert.equal(console.groundStatus.textContent, '상태 미수신', 'and still says when it was told nothing');
  console.destroy();
});

test('the weather glass shows the wind this flight is in and leaves out what was not measured', () => {
  const room = {wind: {from_deg: 270, speed_mps: 3}, sky: {parameters: {look: {weather: 'rain'}, haze: {visibility: 4000}, cloud: {base: 600}}}};
  const report = seatWeather({heading_deg: 90}, room);
  near(report.station.wind_east_mps, 3);
  near(report.station.wind_north_mps, 0);
  assert.ok(report.station.rain_mm_h > 0);
  assert.deepEqual([report.visibility, report.base, report.heading], [4000, 600, 90]);
  assert.equal(seatWeather({}, {...room, sky: {parameters: {look: {weather: 'clear'}}}}).station.temperature_c, undefined);
  near(seatWeather({wind: {from_deg: 0, speed_mps: 8}}, room).station.wind_north_mps, -8);
  assert.equal(seatWeather({}, {}), null);
});

test('the weather display reads the same fall as the wet pane, with a departure sample taking precedence', () => {
  const wind = {from_deg: 90, speed_mps: 4};
  const at = look => seatWeather({wind}, {sky: {parameters: {look}}}).station;
  const wet = {weather: 'rain', amount: 35};
  assert.equal(at(wet).rain_mm_h, 35);
  assert.equal(at({weather: 'snow', amount: 4.2}).snow_water_mm_h, 4.2);
  const station = {version: 1, rain_mm_h: 7, snow_water_mm_h: 0, pressure_hpa: 1020,
    temperature_c: 19, wind_east_mps: 1, wind_north_mps: 2};
  const sampled = at({...wet, station});
  assert.equal(sampled.rain_mm_h, 7);
  near(sampled.wind_east_mps, -4);
});

test('only a session of several pilots reports traffic', () => {
  assert.equal(seatTraffic(null), undefined);
  assert.deepEqual(seatTraffic(new Map()), []);
  const peers = new Map([['a', {id: 'a', row: {nickname: '하늘'}, pose: {north_m: 111320, east_m: 0, altitude_m: 50, heading_deg: 10}}],
    ['b', {id: 'b', pose: null}]]);
  const [peer, ...rest] = seatTraffic(peers);
  assert.equal(rest.length, 0, 'one not drawn yet is not reported');
  assert.deepEqual([peer.name, peer.latitude_deg, peer.altitude_m], ['하늘', 1, 50]);
});

test('the displays of a hand flight name what it does not have and never call it unreceived', () => {
  const panel = new CockpitPanel({document: fakeDocument}), words = [];
  panel.open();
  panel.update(seatState({time_s: 5, north_m: 0, east_m: 0, altitude_m: 0, heading_deg: 0, pitch_deg: 0, roll_deg: 0,
    north_mps: 0, east_mps: 0, climb_mps: 0, grounded: true}), 1000);
  const read = node => {
    if (node?.hidden) return;
    if (!node?.children?.length) words.push(String(node?.textContent ?? ''));
    for (const child of node?.children ?? []) read(child);
  };
  read(panel.root);
  assert.deepEqual(words.filter(word => /미수신|ALT REF \?/.test(word)), []);
  assert.ok(words.includes('자유 비행'));
  assert.ok(words.includes('ALT QFE'));
  assert.ok(words.some(word => word.startsWith('단독 비행')));
  panel.update({...seatState({time_s: 5, north_m: 0, east_m: 0, grounded: true}), mission: {}}, 2000);
  words.length = 0;
  read(panel.root);
  assert.ok(words.some(word => /미수신/.test(word)), 'a flight that should have a route still says it is missing');
});

test('the deck chart is drawn in the metres of the room', () => {
  const layout = {frame: {latitude: 37.5, longitude: 127.1}};
  // An east-north-up frame at the deck itself: the deck lies at the room's origin.
  const C = {Matrix4: class {static inverseTransformation() {return 'inverse';} static multiplyByPoint(m, at) {return {x: at.lon, y: at.lat};}},
    Cartesian3: Object.assign(class {}, {fromDegrees: () => ({lat: 1113.2, lon: 0})})};
  const decks = new SeatDecks(C), records = new Map([['P', {name: '잠실', layout}]]), frame = {};
  assert.equal(decks.records(null, frame), null);
  const placed = decks.records(records, frame).get('P');
  near(placed.layout.frame.latitude, .01, 1e-9);
  assert.equal(layout.frame.latitude, 37.5, 'the room keeps its own record');
  assert.equal(decks.records(records, frame).get('P'), placed, 'placed once');
  assert.equal(seatChart({north_m: 0, east_m: 0}, decks.placed), null, 'no deck, no chart');
  assert.deepEqual(seatPoint(111320, 0).latitude_deg, 1);
});

function seat() {
  const curtain = {style: {}}, root = {style: {}};
  return Object.assign(Object.create(EmbeddedCockpit.prototype), {clock: {}, controls: new SeatControls(),
    view: {seatCurtain: curtain, panel: {root}}, curtainNode: curtain});
}
test('the seat is entered and left behind the curtain, which opens on the first picture of the new view', () => {
  const cockpit = seat(), made = [], shade = () => cockpit.curtainNode.style.opacity;
  cockpit.cover(() => made.push('a'));
  assert.equal(shade(), '1');
  cockpit.turn(1000);
  cockpit.turn(1100);
  assert.deepEqual(made, []);
  cockpit.cover(() => made.push('b'));
  cockpit.turn(1150);
  assert.deepEqual(made, ['b'], 'the last choice, in the time of the first');
  assert.equal(shade(), '1');
  cockpit.turn(1183);
  assert.equal(shade(), '0');
  cockpit.turn(1216);
  assert.deepEqual(made, ['b']);
  cockpit.cover(() => made.push('c'));
  cockpit.uncover();
  cockpit.turn(3000);
  assert.deepEqual([made.length, shade()], [1, '0'], 'a change taken back is not made');
});

test('the clock of the seat sees the takeoff and the landing, not a bounce, and starts again with the flight', () => {
  const cockpit = seat(), fly = (time_s, grounded) => cockpit.fly({time_s, grounded}, null, .1);
  fly(0, true); fly(5, true); fly(6, false);
  assert.equal(cockpit.clock.takeoff_s, 6);
  fly(60, true);
  assert.equal(cockpit.clock.landing_s, 60);
  fly(60.5, false); fly(61, true);
  assert.deepEqual([cockpit.clock.takeoff_s, cockpit.clock.landing_s], [6, 61]);
  const {timing} = seatState({time_s: 61}, null, cockpit.clock).mission;
  assert.deepEqual([timing.actual_takeoff_s, timing.actual_landing_s], [6, 61]);
  fly(0, true);
  assert.equal(cockpit.clock.takeoff_s, undefined);
});

test('the flight room gives its seat the map\'s own stick, lever and hands', () => {
  const scene = readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js', import.meta.url), 'utf8');
  assert.match(scene, /Stick: CockpitStick, Throttle: CockpitThrottle/);
  assert.match(scene, /poseHands\(this\.droneModel\(\), this\.cockpit\.fly\(/);
});

// One strip for a followed aircraft on the map and in the flight rooms: the same quantities, units, words and levels.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {FlightStrip, batteryLevel, flightReadings, heightOverGround} from '../../../platform/web/flight_readouts.js';
import {AircraftDashboard} from '../../../platform/web/aircraft_dashboard.js';
import {FlightControlBar} from '../../../platform/web/flight_control_bar.js';

const shown = strip => [...strip.tiles.values()].map(tile => [tile.label, tile.value, tile.unit, tile.sub].map(node => node.textContent.trim()));

test('an air taxi reads in km/h with height over the ground, a small drone in m/s', () => {
  const flight = {height_m: 268.4, altitude_m: 305.2, speed_mps: 65.6, battery_pct: 34.4};
  assert.deepEqual(flightReadings(flight).map(({label, value, unit, sub, level}) => [label, value, unit, sub, level]), [
    ['지상고', '268', 'm', '고도 305 m', null], ['속력', '236', 'km/h', '65.6 m/s, 128 kt', null], ['배터리', '34', '%', '', 'low']]);
  assert.deepEqual(flightReadings({...flight, small: true}).slice(0, 2).map(({value, unit, sub}) => [value, unit, sub]),
    [['268.4', 'm', '고도 305 m'], ['65.6', 'm/s', '236 km/h']]);
  assert.deepEqual(flightReadings({altitude_m: 305.2})[0].label, '고도', 'the map\'s own height while the ground is unknown');
  assert.deepEqual([36, 35, 34, 20, 19, NaN].map(batteryLevel), ['ok', 'ok', 'low', 'low', 'critical', 'none']);
  assert.deepEqual([heightOverGround({altitude_m: 80, ground_m: 30}), heightOverGround({altitude_m: 80, ground_m: 30, standing: true}),
    heightOverGround({altitude_m: 80, ground_m: null})], [50, 0, null], 'on a deck an aircraft stands at 0');
});

test('one state gives one reading over the console of a planned flight, in the summary of a pressed aircraft and in the strip itself', () => {
  const document = fakeDocument, own = new FlightStrip(document), host = new FakeElement('div');
  const state = {altitude_m: 305, speed_mps: 65.6, battery_pct: 34.4};
  own.paint(flightReadings({...state, height_m: 268}));
  const bar = new FlightControlBar({document, host, actions: {groundAt: () => 37}});
  bar.show({legs: [{stage: 'cruise', start_s: 0, duration_s: 60, name: ''}], vehicle: {}, totals: {}}, {run_id: 'a'}, [], '');
  bar.update({time_s: 5, leg_index: 0, stage: 'cruise', stage_label: '순항', position: {altitude_m: 305, longitude: 127, latitude: 37}, ...state});
  assert.deepEqual(shown(bar.strip), shown(own));
  const summary = new AircraftDashboard({document, host, groundAt: () => 37});
  summary.show({entity_id: 'x', kind: 'uam', source: 'replay', recorded_speed_mps: 65.6, flight_phase: 'cruise', orientation_source: 'attitude', ...state});
  for (const [key, tile] of own.tiles) assert.deepEqual([summary.tiles.get(key).label.textContent, summary.tiles.get(key).value.textContent, summary.tiles.get(key).unit.textContent],
    [tile.label.textContent, tile.value.textContent, tile.unit.textContent], key);
  bar.destroy(); summary.destroy();
});

test('no page has figures, units or battery limits of its own', async () => {
  const read = path => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');
  for (const path of ['platform/web/aircraft_dashboard.js', 'platform/web/flight_control_bar.js', 'solutions/aam/flight_simulation/ui/drone_studio.js']) {
    const source = await read(path);
    assert.match(source, /flightReadings\(/, path);
    assert.doesNotMatch(source, /BATTERY_(LOW|CAUTION)_PCT|battery_pct\s*<\s*\d/, path);
  }
});

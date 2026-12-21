// A forecast is asked for and drawn from the climb-out to the end of the
// cruise, and not from the approach down. The map (for the selected aircraft)
// and the prediction panel (for the traffic around it) have to say the same
// thing, or one would draw what the other refuses to fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import {UAM_UNPREDICTED_PHASES} from '../../../../digital_twin/visualization/web/trajectory_layer.js';
import {UNFORECAST_PHASES, predicted, airborne, candidates, MAX_FORECASTS} from '../../../../user_application/web/prediction_data.js';

// Every phase the day's engine publishes, in the order a flight passes through
// them (scenario_engine.py: PHASE_PARKED, GROUND_PHASES, HOLD_PHASES).
const FLIGHT = ['parked', 'charge', 'gate_out', 'takeoff', 'climb', 'cruise',
  'descent', 'hold_exit', 'hold', 'hold_return', 'landing', 'gate_in'];
const FORECAST = ['climb', 'cruise'];

test('the forecast window is the climb-out to the end of the cruise', () => {
  for (const phase of FLIGHT) {
    const wanted = FORECAST.includes(phase);
    assert.equal(UAM_UNPREDICTED_PHASES.has(phase), !wanted, `map, ${phase}`);
    assert.equal(predicted({flight_phase: phase}), wanted, `panel, ${phase}`);
  }
  assert.deepEqual(FLIGHT.filter(p => predicted({flight_phase: p})), FORECAST);
});

test('the map and the panel hold the same list', () => {
  assert.deepEqual([...UAM_UNPREDICTED_PHASES].sort(), [...UNFORECAST_PHASES].sort());
});

test('an aircraft flying its approach is still airborne, just not forecast', () => {
  // The map still draws it moving and the view is still sized to include it;
  // only the forecast stops.
  for (const phase of ['descent', 'hold', 'hold_return', 'landing']) {
    assert.equal(airborne({flight_phase: phase}), true, phase);
    assert.equal(predicted({flight_phase: phase}), false, phase);
  }
  for (const phase of ['parked', 'gate_out', 'gate_in', 'takeoff']) {
    assert.equal(airborne({flight_phase: phase}), false, phase);
  }
});

test('nothing is asked for on an approach, and the cruise beside it still is', () => {
  const at = (id, phase) => ({entity_id: id, kind: 'uam', flight_phase: phase,
    latitude_deg: 37.5, longitude_deg: 127, altitude_m: 300});
  const fleet = [at('UAM1', 'cruise'), at('UAM2', 'descent'), at('UAM3', 'hold'),
    at('UAM4', 'landing'), at('UAM5', 'climb'), at('UAM6', 'parked')];
  assert.deepEqual(candidates(fleet, 'psu', null).map(e => e.entity_id), ['UAM1', 'UAM5']);
  assert.ok(candidates(fleet, 'psu', null).length <= MAX_FORECASTS);
  // Selecting the descending one does not make it forecast either.
  assert.deepEqual(candidates(fleet, 'pilot', fleet[1]).map(e => e.entity_id), ['UAM1', 'UAM5']);
});

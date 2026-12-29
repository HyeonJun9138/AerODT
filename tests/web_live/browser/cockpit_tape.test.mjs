// The rolling readouts, the trend lines and the marks of selected values on the tapes of the primary flight display.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDocument as document} from './fake_dom.mjs';
import {WHEELS, wheelPositions, TREND_S} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_tape.js';
import {CockpitPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_panel.js';
import {PFD} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_instruments.js';

const close = (a, b) => a.length === b.length && a.every((v, i) => v === b[i] || Math.abs(v - b[i]) < 1e-9);
const wheels = (value, spec, upper) => wheelPositions(value, spec, upper);

test('the wheels stand on their digits, and one turns only while the wheel below it goes from its last face to its first', () => {
  const speed = WHEELS.speed.aviation, height = WHEELS.altitude.aviation;
  assert.ok(close(wheels(57, speed, 2), [7, 5, null]));
  assert.ok(close(wheels(59.5, speed, 2), [9.5, 5.5, null]));
  assert.ok(close(wheels(99.25, speed, 2), [9.25, 9.25, .25]), 'the hundred comes in as both others turn over');
  assert.ok(close(wheels(100, speed, 2), [0, 0, 1]), 'a nought inside the number is shown');
  assert.ok(close(wheels(1290, height, 3), [4.5, 2.5, 1, null]), 'feet turn in twenties');
  assert.ok(close(wheels(-40, height, 3), [2, null, null, null]));
});

test('no wheel ever jumps: from one value to the next each moves less than a face', () => {
  let before = null;
  for (let value = 0; value < 2500; value += 2) {
    const now = wheels(value, WHEELS.altitude.aviation, 3);
    if (before) now.forEach((at, i) => {
      const count = i ? 10 : 5, step = Math.abs((at ?? 0) - (before[i] ?? 0));
      assert.ok(Math.min(step, count - step) < .21, `${value} ft, wheel ${i}`);
    });
    before = now;
  }
});

const entity = (speed, extra = {}) => ({entity_id: 'a', orientation_source: 'attitude', heading_deg: 0, pitch_deg: 0, roll_deg: 0,
  ground_speed_mps: speed, altitude_m: 100, altitude_reference: 'MSL', vertical_speed_mps: 2, ...extra});
const rig = () => {const panel = new CockpitPanel({document}); panel.open(); panel.setUnits('si'); return panel;};

test('the trend line is where the speed will be in six seconds at the rate that was measured', () => {
  const panel = rig();
  for (let t = 0; t <= 20; t += .2) panel.update({entity: entity(20 + t), telemetry: {}, stateTime: t}, t * 1000);
  assert.ok(Math.abs(panel.trend.rate - 1) < .01, 'one metre a second each second');
  assert.equal(panel.speedTape.trend.getAttribute('visibility'), 'visible');
  const [, from, to] = /M[\d.]+ ([\d.]+)V([\d.]+)/.exec(panel.speedTape.trend.getAttribute('d')).map(Number);
  assert.equal(from, PFD.cy);assert.ok(to < from, 'upwards while it speeds up');
  assert.equal(panel.altTape.trend.getAttribute('visibility'), 'visible', `a climb of 2 m/s over ${TREND_S} s`);
  panel.update({entity: entity(40), telemetry: {}, stateTime: 20.2, stale: true}, 20300);
  assert.equal(panel.speedTape.trend.getAttribute('visibility'), 'hidden', 'nothing is foretold from an old state');
  panel.update({entity: entity(40), telemetry: {}, stateTime: 5}, 20500);
  assert.equal(panel.trend.rate, null, 'a replay that jumps back starts again');
  panel.destroy();
});

test('a selected value is marked only while something flies to it', () => {
  const panel = rig(), shown = () => [panel.speedTape.bug.getAttribute('visibility'), panel.speedTarget.textContent, panel.altTarget.textContent];
  panel.update({entity: entity(20), telemetry: {}, stateTime: 0}, 0);
  assert.deepEqual(shown(), ['hidden', '', '']);
  panel.hardware = {controls: {targets: {speed: 25, altitude: 150}}, paint() {}, attitude() {}, refresh() {}};
  panel.update({entity: entity(20), telemetry: {}, stateTime: 1}, 1000);
  assert.deepEqual(shown(), ['visible', '25', '150']);
  assert.match(panel.speedTape.bug.getAttribute('transform'), /translate\(0 -/, 'above the pointer when faster');
  panel.close();
  assert.deepEqual(shown(), ['hidden', '', '']);
});

test('the battery calls for attention along the top at its two levels and not before', () => {
  const panel = rig(), at = soc => {panel.lastPaint = -Infinity; panel.update({entity: entity(20), telemetry: {battery_soc_pct: soc}}, 0); return panel.alert.hidden ? '' : panel.alert.textContent;};
  assert.deepEqual([at(64), at(28), at(12), at(undefined)], ['', 'BATT LOW', 'BATT CRITICAL', '']);
});

test('with the heading up the rose turns under the mark, with north up it stands', () => {
  const panel = rig(), state = {entity: {...entity(20), heading_deg: 40, latitude_deg: 37, longitude_deg: 127}, telemetry: {}};
  panel.update(state, 0);
  assert.equal(panel.navRose.getAttribute('transform'), 'rotate(-40 100 100)');
  panel.orientationButton.click();panel.update(state, 200);
  assert.equal(panel.navRose.getAttribute('transform'), 'rotate(0 100 100)');
});

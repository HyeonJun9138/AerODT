import assert from 'node:assert/strict';
import test from 'node:test';
import {lookThroughGlass, seatGlassShader, withSeatGlass} from '../../../solutions/aam/flight_simulation/ui/seat_glass.js';
import {applyPanelState} from '../../../visualization/web/kp2_optics.js';

class CustomShader {
  constructor(options) { Object.assign(this, options); }
  setUniform(name, value) { assert.ok(name in this.uniforms, name); this.uniforms[name].value = value; }
}
const Cesium = {CustomShader, UniformType: {FLOAT: 'float'}};
const value = (shader, name) => shader.uniforms[name].value;

test('the cabin gives light back by day in the flight room only, and only to whoever sits in it', () => {
  const shader = seatGlassShader(Cesium);
  assert.equal(value(shader, 'u_seatBounce'), 0);
  lookThroughGlass(shader, true);                       // the map: its light already comes from everywhere
  assert.deepEqual([value(shader, 'u_seat'), value(shader, 'u_seatBounce')], [1, 0]);
  lookThroughGlass(shader, true, 1);
  assert.equal(value(shader, 'u_seatBounce'), 1);
  lookThroughGlass(shader, false, 1);
  assert.deepEqual([value(shader, 'u_seat'), value(shader, 'u_seatBounce')], [0, 0]);
  lookThroughGlass({uniforms: {}}, true, 1);            // the KP-2A's own shader is left alone
});

test('the panel knob dims the lettering and the floods of an aircraft that wears the seat shell', () => {
  const shader = seatGlassShader(Cesium), model = {customShader: shader, isDestroyed: () => false};
  assert.equal(value(shader, 'u_seatPanel'), 1);
  applyPanelState(model, {inside: true, brightness: .2});
  assert.equal(value(shader, 'u_seatPanel'), .2);
  applyPanelState(model, {inside: true, brightness: .8});
  assert.equal(value(shader, 'u_seatPanel'), .8);
  assert.equal(applyPanelState(model, {inside: false, brightness: .1}), false);
  assert.equal(value(shader, 'u_seatPanel'), .8);
});

test('night touches nothing seen from outside, and a rotor shader still runs after it', () => {
  const text = withSeatGlass('void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) { material.alpha = 1.; }');
  assert.ok(text.indexOf('if (u_seat < .5) return;') < text.indexOf('    seatNight(fsInput, material);'));
  assert.ok(text.indexOf('clearSeatGlass(fsInput, material);\n    aircraftFragment') > 0);
});

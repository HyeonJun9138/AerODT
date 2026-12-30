import test from 'node:test';
import assert from 'node:assert/strict';
import {pageDocument} from './page_dom.mjs';
import {JoystickSetupPanel} from '../../../platform/web/joystick_setup_panel.js';

// 조이스틱 설정 is a folded group of the settings (2026-12-30), no window of its own: it reads the device only while the
// group is open, and closing it gives the aircraft back once.
test('the group reads the device only while it is open, and closing it gives the aircraft back once', () => {
  const frames = [];
  let closed = 0;
  const window = {requestAnimationFrame: run => frames.push(run), cancelAnimationFrame: () => {frames.length = 0;}};
  const panel = new JoystickSetupPanel({document: pageDocument(), window,
    storage: {getItem: () => null, setItem() {}}, getGamepads: () => [], onClose: () => {closed += 1;}});
  assert.equal(frames.length, 0, 'nothing is read before it is opened');
  panel.open();
  assert.equal(panel.isOpen, true);
  assert.ok(frames.length > 0);
  panel.close();
  panel.close();
  assert.equal(panel.isOpen, false);
  assert.equal(frames.length, 0);
  assert.equal(closed, 1);
  assert.equal(panel.root.querySelector('dialog'), null);
  panel.destroy();
});

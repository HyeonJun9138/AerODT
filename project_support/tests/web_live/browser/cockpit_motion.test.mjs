// Between the cockpit displays' full repaints (ten a second) the horizon, the bank pointer and the
// heading rose follow each frame's pose (CockpitPanel.paintMotion), so they move with the view
// outside instead of stepping. Numbers, tapes and the NAV picture keep the slower pace.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument} from './fake_dom.mjs';
import {CockpitPanel} from '../../../../user_application/web/domains/uam/cockpit/cockpit_panel.js';
import {CockpitView} from '../../../../user_application/web/domains/uam/cockpit/cockpit_view.js';
import {PFD} from '../../../../user_application/web/domains/uam/cockpit/cockpit_instruments.js';
import {FrameCadence} from '../../../../digital_twin/visualization/web/frame_cadence.js';

const read = path => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
const make = () => {const panel = new CockpitPanel({document: fakeDocument}); panel.open(); return panel;};
const state = (entity = {}) => ({entity: {entity_id: 'U1', orientation_source: 'attitude', heading_deg: 10, pitch_deg: 12, roll_deg: -8,
  latitude_deg: 0, longitude_deg: 0, altitude_m: 120, velocity_ecef_mps: [3, 4, 0], ...entity},
  telemetry: {battery_soc_pct: 72}, mission: {destination: 'VP2', route_points: []}});
const readout = (panel, key) => panel.root.querySelector(`[data-readout=${key}]`).textContent;

test('the horizon, bank pointer and heading rose move to the frame\'s pose; the numbers stay as repainted', () => {
  const panel = make();
  panel.update(state(), 0);
  assert.equal(panel.attitude.getAttribute('transform'), `rotate(8 ${PFD.cx} ${PFD.cy}) translate(0 ${12 * PFD.k})`);
  const heading = readout(panel, 'heading'), roll = readout(panel, 'roll');
  assert.equal(panel.paintMotion('U1', {heading_deg: 20, pitch_deg: 5, roll_deg: 15}), true);
  assert.equal(panel.attitude.getAttribute('transform'), `rotate(-15 ${PFD.cx} ${PFD.cy}) translate(0 ${5 * PFD.k})`);
  assert.equal(panel.bankPointer.getAttribute('transform'), `rotate(-15 ${PFD.cx} ${PFD.cy})`);
  assert.equal(panel.compassTicks.getAttribute('transform'), 'rotate(-20)');
  assert.equal(readout(panel, 'heading'), heading, 'the heading number waits for the full repaint');
  assert.equal(readout(panel, 'roll'), roll);
  // And the full repaint, when it comes, says the same as the motion did.
  panel.update(state({heading_deg: 20, pitch_deg: 5, roll_deg: 15}), 100);
  assert.equal(panel.attitude.getAttribute('transform'), `rotate(-15 ${PFD.cx} ${PFD.cy}) translate(0 ${5 * PFD.k})`);
  assert.equal(panel.compassTicks.getAttribute('transform'), 'rotate(-20)');
  assert.equal(readout(panel, 'heading'), '020°');
  panel.destroy();
});

test('it is the aircraft the display was last repainted for, on an open display, or nothing is moved', () => {
  const panel = make();
  assert.equal(panel.paintMotion('U1', {heading_deg: 20, pitch_deg: 5, roll_deg: 15}), false, 'nothing repainted yet');
  panel.update(state(), 0);
  const before = panel.attitude.getAttribute('transform');
  assert.equal(panel.paintMotion('U2', {heading_deg: 20, pitch_deg: 5, roll_deg: 15}), false, 'another aircraft');
  assert.equal(panel.attitude.getAttribute('transform'), before);
  panel.close();
  assert.equal(panel.paintMotion('U1', {heading_deg: 20, pitch_deg: 5, roll_deg: 15}), false, 'closed');
  panel.open();
  assert.equal(panel.paintMotion('U1', {heading_deg: 20, pitch_deg: 5, roll_deg: 15}), false, 'reopened and not repainted yet');
  panel.destroy();
  assert.equal(panel.paintMotion('U1', {heading_deg: 20}), false);
});

test('an attitude that was not received is not invented by the motion either', () => {
  const panel = make();
  // Heading from the ground track only: the rose turns, the horizon stays put away.
  panel.update({entity: {entity_id: 'U1', orientation_source: 'ground_track', heading_deg: 90}}, 0);
  assert.equal(panel.paintMotion('U1', {heading_deg: 95, pitch_deg: 3, roll_deg: 20}), true);
  assert.equal(panel.compassTicks.getAttribute('transform'), 'rotate(-95)');
  assert.equal(panel.attitude.getAttribute('visibility'), 'hidden');
  assert.equal(panel.horizonMissing.getAttribute('visibility'), 'visible');
  assert.equal(panel.bankPointer.getAttribute('visibility'), 'hidden');
  // No heading source at all: nothing turns.
  panel.update({entity: {entity_id: 'U3'}}, 200);
  panel.paintMotion('U3', {heading_deg: 40, pitch_deg: 3, roll_deg: 20});
  assert.equal(panel.compassTicks.getAttribute('visibility'), 'hidden');
  // A pose that has lost a value puts that part away instead of holding the last one.
  panel.update(state(), 400);
  panel.paintMotion('U1', {heading_deg: 30, pitch_deg: NaN, roll_deg: 4});
  assert.equal(panel.attitude.getAttribute('visibility'), 'hidden');
  assert.equal(panel.compassTicks.getAttribute('transform'), 'rotate(-30)');
  panel.destroy();
});

test('the view moves them on the frames a full repaint is held, at the cadence it was given', () => {
  const moved = [];
  const view = {motionDue: true, panel: {paintMotion: (id, pose) => moved.push([id, pose.heading_deg])}};
  CockpitView.prototype.paintMotion.call(view, 'U1', {heading_deg: 5});
  view.motionDue = false;
  CockpitView.prototype.paintMotion.call(view, 'U1', {heading_deg: 6});
  assert.deepEqual(moved, [['U1', 5]]);
  // A hand-flown aircraft: repainted in full at 0, held at 33 and 66 (motion only), in full again at 100.
  const painted = [];
  const flown = {lastManualId: null, lastManualPlan: null, lastManualPaint: -Infinity, lastManualTime: -Infinity, motionDue: true,
    globe: {vertiportLayer: null, items: new Map()}, manualControls: () => null,
    panel: {update: (shown, now) => painted.push(['full', now]), paintMotion: (id, pose) => painted.push(['motion', pose.roll_deg])},
    paintMotion: CockpitView.prototype.paintMotion};
  const plan = {departure: {name: 'A'}, arrival: {name: 'B'}, legs: []};
  const sample = (time, roll) => ({time_s: time, position: {latitude: 37, longitude: 127, altitude_m: 100}, heading_deg: 0, pitch_deg: 0, roll_deg: roll});
  CockpitView.prototype.paintManual.call(flown, sample(0, 1), plan, 0, 'U1');
  CockpitView.prototype.paintManual.call(flown, sample(.033, 2), plan, 33, 'U1');
  CockpitView.prototype.paintManual.call(flown, sample(.066, 3), plan, 66, 'U1');
  CockpitView.prototype.paintManual.call(flown, sample(.1, 4), plan, 100, 'U1');
  assert.deepEqual(painted, [['full', 0], ['motion', 2], ['motion', 3], ['full', 100]]);
});

test('the cadence is asked on every frame and comes from the visualization layer', () => {
  const view = read('user_application/web/domains/uam/cockpit/cockpit_view.js');
  assert.match(view, /this\.motionCadence=Cadence\?new Cadence\(30\):null;this\.motionDue=true;/);
  assert.match(view, /update\(now\)\{\s+\/\/[^\n]*\s+this\.motionDue=this\.motionCadence\?this\.motionCadence\.due\(now\):true;/);
  // All three ways into the cockpit: a hand-flown aircraft, a plan's preview and an observed aircraft.
  assert.match(view, /s\.time_s>=this\.lastManualTime\)\{this\.paintMotion\(id,s\);return;\}/);
  assert.match(view, /s\.time_s>=this\.lastReplayTime\)\{this\.paintMotion\('preview:selected-flight',s\);return;\}/);
  assert.match(view, /this\.paintMotion\(this\.entityId,\{heading_deg:samples\.headingAt\(this\.entityId,time\),pitch_deg:sampled\('pitch_deg'\),roll_deg:sampled\('roll_deg'\)\}\);/);
  assert.equal(/import[^\n]*frame_cadence/.test(view), false, 'the view is handed the cadence; it does not import it from visualization');
  const app = read('user_application/web/app.js');
  assert.match(app, /import \{FrameCadence\} from '\/visualization\/frame_cadence\.js';/);
  assert.match(app, /new CockpitView\(\{[^\n]*Cadence:FrameCadence,/);
  // The actual instrument paint count is independent of monitor refresh.
  for (const hz of [30,30.6,32,60,120,144]) {
    const cadence=new FrameCadence(30);
    let paints=0;
    for(let k=0;k<hz*10;k++)if(cadence.due(k*1000/hz))paints++;
    assert.equal(paints,300,hz+' Hz display');
  }
  // One address for the instruments everywhere: a second address would be a second copy of the module.
  const panel = read('user_application/web/domains/uam/cockpit/cockpit_panel.js');
  const addresses = new Set([...view.matchAll(/cockpit_instruments\.js(\?v=[\w-]+)?/g), ...panel.matchAll(/cockpit_instruments\.js(\?v=[\w-]+)?/g)].map(found => found[0]));
  assert.equal(addresses.size, 1, [...addresses].join(' '));
});

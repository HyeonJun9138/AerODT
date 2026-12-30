import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {SimulationPanel} from '../../../solutions/aam/integrated_operations/ui/planning/simulation_panel.js';

const port = id => ({id, name: id, gates: 2, fatos: [{role: 'both'}],
  latitude: 37.5, longitude: 127, layout: {frame: {latitude: 37.5, longitude: 127}}});

test('the window of 다수 비행 is one guided list without tabs, and opening it writes nothing', async () => {
  const calls = {write: 0, purposes: [], renders: 0};
  const planPanel = {api: {options: async () => ({reachable: {a: ['b'], b: ['a']}})},
    setPurpose: id => calls.purposes.push(id), render: slot => {calls.renders++; slot.append(new FakeElement('div'));},
    deactivate: () => {}};
  const panel = new SimulationPanel({api: {list: async () => ({vertiports: [port('a'), port('b')]}),
    create: async () => {calls.write++;}}, document: fakeDocument, planPanel, domainOnly: 'uam'});
  const body = new FakeElement('div');
  assert.equal(panel.flow, 'multi', '다수 비행 is what this window is for');
  panel.render(body);
  await panel.ready;
  // One flight and its records have pages of their own under 비행 시뮬레이션.
  assert.equal(body.querySelectorAll('.sim-purpose-tab').length, 0);
  assert.equal(body.querySelector('.sim-aircraft-choice'), null);
  assert.doesNotMatch(body.textContent, /단일 비행|비행 기록/);
  assert.equal(body.querySelector('#vertiport-form'), null, 'editing does not start on entry');
  assert.ok(body.querySelector('.sim-flow-detail').querySelector('#plan-slot'));
  assert.deepEqual(calls.purposes, ['multi']);
  assert.equal(calls.renders, 1);
  assert.equal(calls.write, 0, 'opening the editor never replaces a shared plan');
});

test('Env Setting has only network tabs and keeps an unsaved vertiport draft', async () => {
  const panel = new SimulationPanel({api: {list: async () => ({vertiports: []})},
    document: fakeDocument, domainOnly: 'uam', environmentOnly: true, setTimer: null});
  const body = new FakeElement('div');
  panel.render(body);
  await panel.ready;
  assert.equal(panel.flow, 'network');
  assert.equal(body.querySelectorAll('.sim-purpose-tab').length, 0);
  assert.ok(body.querySelector('.sim-flow-detail').querySelector('#vertiport-form'));
  const name = body.querySelector('[name=name]');
  name.value = '아직 저장하지 않은 시설';
  body.querySelector('#sim-tab-routes').click();
  assert.equal(body.querySelector('#vertiport-form'), null);
  body.querySelector('#sim-tab-vertiports').click();
  await panel.ready;
  assert.equal(body.querySelector('[name=name]').value, '아직 저장하지 않은 시설');
});


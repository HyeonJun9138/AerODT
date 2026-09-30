import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {SimulationPanel} from '../../../../user_application/web/domains/uam/planning/simulation_panel.js';
import {DemandPanel} from '../../../../user_application/web/domains/uam/planning/demand_panel.js';

const port = id => ({id, name: id, gates: 2, fatos: [{role: 'both'}],
  latitude: 37.5, longitude: 127, layout: {frame: {latitude: 37.5, longitude: 127}}});

test('Simulation opens single flight and switches only between single and multi without loading a plan', async () => {
  const calls = {write: 0, purposes: [], flows: [], renders: 0};
  const planPanel = {api: {options: async () => ({reachable: {a: ['b'], b: ['a']}})},
    setPurpose: id => calls.purposes.push(id), render: slot => {calls.renders++; slot.append(new FakeElement('div'));},
    deactivate: () => {}};
  const panel = new SimulationPanel({api: {list: async () => ({vertiports: [port('a'), port('b')]}),
    create: async () => {calls.write++;}}, document: fakeDocument, planPanel, domainOnly: 'uam',
    onFlowChange: id => calls.flows.push(id)});
  const body = new FakeElement('div');
  panel.render(body);
  await panel.ready;
  assert.equal(panel.tab, 'plans');
  assert.equal(panel.flow, 'single');
  assert.equal(body.querySelectorAll('.sim-purpose-tab').length, 2);
  assert.equal(body.querySelector('#sim-flow-single').getAttribute('aria-pressed'), 'true');
  assert.equal(body.querySelector('#sim-flow-example'), null);
  assert.equal(body.querySelector('#sim-flow-network'), null);
  assert.equal(body.querySelector('.sim-start'), null);
  assert.equal(body.querySelector('#sim-flow-back'), null);
  assert.equal(body.querySelector('#vertiport-form'), null, 'editing does not start on entry');
  assert.ok(body.querySelector('.sim-flow-detail').querySelector('#plan-slot'));
  assert.deepEqual(calls.purposes, ['single']);
  assert.equal(calls.renders, 1);
  assert.equal(calls.write, 0, 'opening the editor never replaces a shared plan');
  body.querySelector('#sim-flow-multi').click();
  assert.equal(body.querySelector('#sim-flow-multi').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(calls.purposes, ['single', 'multi']);
  assert.deepEqual(calls.flows, ['multi']);
  assert.equal(calls.write, 0);
});

test('Env Setting has only network tabs and keeps an unsaved vertiport draft', async () => {
  const panel = new SimulationPanel({api: {list: async () => ({vertiports: []})},
    document: fakeDocument, domainOnly: 'uam', environmentOnly: true, setTimer: null});
  const body = new FakeElement('div');
  panel.render(body);
  await panel.ready;
  assert.equal(panel.flow, 'network');
  assert.equal(body.querySelectorAll('.sim-purpose-tab').length, 0);
  assert.equal(panel.selectFlow('single'), false);
  assert.ok(body.querySelector('.sim-flow-detail').querySelector('#vertiport-form'));
  const name = body.querySelector('[name=name]');
  name.value = '아직 저장하지 않은 시설';
  body.querySelector('#sim-tab-routes').click();
  assert.equal(body.querySelector('#vertiport-form'), null);
  body.querySelector('#sim-tab-vertiports').click();
  await panel.ready;
  assert.equal(body.querySelector('[name=name]').value, '아직 저장하지 않은 시설');
});

test('guided daily planning separates the example from settings and blocks a known active day', async () => {
  let examples = 0;
  let running = true;
  const demand = new DemandPanel({document: fakeDocument, api: {list: async () => ({vertiports: [port('a'), port('b')]})},
    plans: {status: async () => ({state: running ? 'playing' : 'ready', control_open: running}),
      example: async () => {examples++; return {schedule: {flights: 3, aircraft: 2, vertiports: 2, passengers: 4}};}}});
  const root = new FakeElement('div');
  demand.viewMode = 'example';
  await demand.render(root);
  assert.equal(root.querySelector('#dm-head-scope'), null, 'example path does not show seven settings steps');
  assert.match(root.textContent, /현재 계획을 교체합니다/);
  assert.equal(await demand.loadPlan(), null);
  assert.equal(examples, 0);
  assert.match(root.querySelector('#demand-plan-error').textContent, /운항 중/);
  running = false;
  await demand.loadPlan();
  assert.equal(examples, 1);
  assert.match(root.querySelector('#demand-plan-open').textContent, /재생은 별도/);
  demand.viewMode = 'custom'; demand.repaint();
  assert.ok(root.querySelector('#sim-advanced-settings'));
  assert.ok(root.querySelector('#dm-head-scope'));
  assert.equal(root.querySelector('#demand-plan-load'), null, 'custom path does not offer the example write');
  demand.open = 'fleet'; demand.repaint();
  root.querySelector('#dm-body-fleet').querySelector('.dm-confirm').click();
  assert.equal(demand.open, 'seed');
  assert.equal(root.querySelector('#sim-advanced-settings').open, true,
    'continuing past the core steps reveals the advanced step instead of hiding it');
});

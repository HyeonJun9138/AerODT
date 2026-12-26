import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {SimulationPanel} from '../../../solutions/aam/integrated_operations/ui/planning/simulation_panel.js';
import {DemandPanel} from '../../../solutions/aam/integrated_operations/ui/planning/demand_panel.js';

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
  assert.match(root.textContent, /현재 계획 교체/);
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
  assert.equal(root.querySelector('#dm-body-fleet').querySelector('.dm-confirm'),null);
  assert.ok(root.querySelector('#demand-summary'));
  assert.equal(root.querySelector('#sim-advanced-settings').open, false,
    'confirming fleet finishes basic settings and leaves advanced rules optional');
  demand.goto('seed');
  assert.equal(root.querySelector('#sim-advanced-settings').open,true);
});

test('a running day blocks a planned flight with a message and one button that leads back to the day', async () => {
  const {PlanPage} = await import('../../../solutions/aam/integrated_operations/ui/planning/plan_page.js');
  const document = {...fakeDocument, documentElement: {dataset: {}}, addEventListener() {}, removeEventListener() {}};
  const read = [], went = [];
  let busy = true;
  const service = {aircraft: async () => {read.push('aircraft'); return [{key: 'kp2a', plan: 'kp2a', name: 'KP2A', group: 'aam', ways: ['plan']}];},
    options: async () => ({visual_models: [], vertiports: [], reachable: {}, defaults: {}}), preview: async () => ({}), network: async () => null};
  const host = new FakeElement('div');
  const page = new PlanPage({document, window: {AbortController, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, addEventListener() {}, removeEventListener() {}},
    host, service, busy: () => busy, onReturn: () => went.push('day'), onStart: () => went.push('start')});
  await page.start();
  assert.match(host.textContent, /다수 비행 진행 중/);
  const back = host.querySelectorAll('button').find(node => node.textContent === '다수 비행으로 돌아가기');
  assert.ok(back); back.click(); assert.deepEqual(went, ['day']);
  const start = host.querySelectorAll('button').find(node => node.textContent.includes('시뮬레이션 시작'));
  assert.ok(!start || start.disabled, 'nothing is started, and the day is not closed by itself');
  page.destroy?.();
});

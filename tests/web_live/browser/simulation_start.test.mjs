import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {SimulationPanel} from '../../../solutions/aam/integrated_operations/ui/planning/simulation_panel.js';
import {DemandPanel} from '../../../solutions/aam/integrated_operations/ui/planning/demand_panel.js';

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
  assert.equal(body.querySelector('#sim-flow-single').textContent,'단일 비행');
  assert.equal(body.querySelector('#sim-flow-multi').textContent,'다수 비행');
  assert.match(body.querySelector('#sim-flow-single').getAttribute('aria-description'),/출발지.*도착지/);
  assert.match(body.querySelector('#sim-flow-multi').getAttribute('aria-description'),/시간표/);
  assert.equal(body.querySelector('.sim-flow-detail').getAttribute('aria-label'),'단일 비행');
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

test('an existing day explains the conflict in the one-flight editor and offers a return before execution',()=>{
  const changes=[];
  const panel = new SimulationPanel({api:{},document:fakeDocument,domainOnly:'uam',
    planPanel:{twinBusy:()=> '운항 일정이 열려 있습니다.',render(){},deactivate(){}},
    onFlowChange:flow=>changes.push(flow)});
  const host=new FakeElement('div');panel.render(host);
  const link=host.querySelector('#sim-return-day');
  assert.ok(link);
  assert.match(host.textContent,/운항 일정이 열려/);
  link.click();assert.deepEqual(changes,['multi']);
  assert.equal(host.querySelector('#sim-return-day'),null);
});

// The single flight's aircraft are AAM airframes (2026-12-17, single_flight_aircraft.js): the KP-2 line flies every
// way, another airframe the planned flight only. Every way opens on the flight desk; nothing is run from the panel.
test('aircraft flight lists AAM airframes, switches off the ways one cannot fly and opens every way on the desk',async()=>{
  const launches=[],plans=[],body=new FakeElement('div');
  const aircraft=[
    {key:'kp2a_v04',id:'kp2a_v04',exterior:'wheels',plan:'kp2a',name:'KP2A',ways:['together','manual','auto','plan']},
    {key:'kp2a_v04:skid',id:'kp2a_v04',exterior:'skid',plan:'kp2a_skid',name:'KP2A-SKID',ways:['together','manual','auto','plan']},
    {key:'plan:joby_s4',id:null,exterior:null,plan:'joby_s4',name:'Joby S4',ways:['plan']},
    {key:'plan:x_57',id:null,exterior:null,plan:'x_57',name:'X-57',concept:true,ways:['plan']}];
  let answer={key:'plan:joby_s4'};
  const panel=new SimulationPanel({api:{},document:fakeDocument,domainOnly:'uam',
    planPanel:{api:{runs(){},run(){},states(){}},deactivate(){},setPurpose(id){plans.push(id);},render(){}},
    aircraftDesk:()=>({list:async()=>aircraft,open:(choice,back)=>{launches.push(choice);back(answer);}})});
  panel.render(body);await panel.ready;
  assert.deepEqual(body.querySelectorAll('.sim-purpose-tab').map(node=>node.textContent),['단일 비행','다수 비행','비행 기록']);
  const picks=()=>body.querySelectorAll('.sim-aircraft-choice');
  const way=id=>body.querySelector('#'+id);
  const limit=id=>way(id).querySelector('.sim-flight-limit').textContent;
  assert.deepEqual(picks().map(b=>b.textContent),['KP2A','KP2A-SKID','Joby S4','X-57']);
  // The concept airframes wait behind their own button; the line-up is what is seen first.
  assert.equal(body.querySelector('.sim-aircraft-concepts').hidden,true);
  assert.match(body.querySelector('.sim-aircraft-more').textContent,/개념 기체 1/);
  assert.deepEqual(plans,['single']);assert.deepEqual(launches,[]);
  assert.equal(picks()[0].getAttribute('aria-pressed'),'true');
  assert.deepEqual(['sim-together','sim-manual','sim-auto','sim-plan-route'].map(id=>way(id).disabled),[false,false,false,false]);
  // Both KP-2A variants keep all four ways. The desk receives the selected exterior on each entry.
  picks()[1].click();
  assert.deepEqual(['sim-together','sim-manual','sim-auto','sim-plan-route'].map(id=>way(id).disabled),[false,false,false,false]);
  assert.equal(limit('sim-plan-route'),'');
  const nickname=way('sim-together-nickname'),entry=body.querySelector('.sim-together-entry');
  let focused,stopped=0,cancelled=0;
  nickname.focus=()=>{focused=nickname;};
  way('sim-together').focus=()=>{focused=way('sim-together');};
  way('sim-together').click();
  assert.equal(focused,nickname);
  const press=(key,isComposing=false)=>nickname.onkeydown({key,isComposing,stopPropagation(){stopped++;},preventDefault(){cancelled++;}});
  press('e');
  assert.deepEqual([stopped,cancelled,entry.hidden],[0,0,false]);
  press('Escape',true);
  assert.deepEqual([stopped,cancelled,entry.hidden],[1,0,false]);
  press('Escape');
  assert.deepEqual([stopped,cancelled,entry.hidden],[2,1,true]);
  assert.equal(focused,way('sim-together'));
  answer={key:'kp2a_v04:skid'};
  way('sim-plan-route').click();
  assert.deepEqual(launches.shift(),{key:'kp2a_v04:skid',id:'kp2a_v04',exterior:'skid',plan:'kp2a_skid',name:'KP2A-SKID',preview:undefined,mode:'plan'});
  answer={key:'plan:joby_s4'};
  way('sim-manual').click();
  assert.equal(launches.length,1);
  assert.deepEqual({...launches[0],preview:undefined},
    {key:'kp2a_v04:skid',id:'kp2a_v04',exterior:'skid',plan:'kp2a_skid',name:'KP2A-SKID',preview:undefined,mode:'manual'});
  // The desk hands back the aircraft it was left with; here one with no VDT data.
  assert.equal(picks()[2].getAttribute('aria-pressed'),'true');
  assert.deepEqual(['sim-together','sim-manual','sim-auto'].map(id=>[way(id).disabled,limit(id)]),
    [[true,'KP2 계열 전용'],[true,'KP2 계열 전용'],[true,'KP2 계열 전용']]);
  assert.equal(way('sim-plan-route').disabled,false);assert.equal(limit('sim-plan-route'),'');
  answer=null;
  way('sim-plan-route').click();
  assert.equal(launches[1].mode,'plan');assert.equal(launches[1].plan,'joby_s4');assert.equal(launches[1].key,'plan:joby_s4');
  // The planned flight is set up on the desk: the panel keeps its aircraft and opens no editor of its own.
  assert.equal(picks().length,4);assert.equal(body.querySelector('#sim-back-aircraft'),null);
  assert.deepEqual(plans,['single']);
  // A concept airframe chosen opens its shelf.
  picks()[3].click();
  assert.equal(body.querySelector('.sim-aircraft-concepts').hidden,false);
  panel.selectFlow('multi');panel.selectFlow('records');assert.deepEqual(plans,['single','multi','records']);
  assert.equal(launches.length,2);
});

test('a late catalogue cannot replace the schedule and a missing list offers only to be read again',async()=>{
  let resolve,signal;
  const host=new FakeElement('div'),plans=[];
  const panel=new SimulationPanel({api:{},document:fakeDocument,domainOnly:'uam',
    planPanel:{setPurpose:id=>plans.push(id),deactivate(){},render(){}},
    aircraftDesk:()=>({list:s=>{signal=s;return new Promise(done=>{resolve=done;});}})});
  panel.render(host);const pending=panel.ready;
  panel.selectFlow('multi');assert.ok(signal.aborted);
  resolve([{key:'gone',id:'gone',name:'Gone',ways:['manual']}]);await pending;
  assert.equal(host.querySelector('#sim-manual'),null);
  panel.selectFlow('single');resolve([]);await panel.ready;
  assert.ok(host.querySelector('#sim-retry-aircraft'));
  assert.equal(host.querySelector('#sim-plan-route'),null);
  assert.deepEqual(plans,['single','multi','single']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {DesignReportPanel} from '../../../solutions/aam/integrated_operations/ui/planning/design_report_panel.js';
import {SimulationPanel} from '../../../solutions/aam/integrated_operations/ui/planning/simulation_panel.js';
import {modelReadiness} from '../../../visualization/web/design_report_render.js';

const ports=[{id:'VP001',name:'울산역',group:'울산'},{id:'VP002',name:'서울',group:'수도권'}];
const result={word_url:'/api/simulation/design-reports/'+'a'.repeat(32)+'/word',assets_url:'/api/simulation/design-reports/'+'a'.repeat(32)+'/assets'};
function fixture(overrides={}) {
  const requests=[],renders=[],disposed=[];
  const request=async(path,options={})=>{requests.push([path,options]);
    if(path==='/catalog')return {ports,max_ports:64,counts:{nodes:2}};
    if(path==='/snapshot')return {ports:options.body.port_ids?ports.filter(p=>options.body.port_ids.includes(p.id)):ports,revision:'r'};
    return result;
  };
  const panel=new DesignReportPanel({document:fakeDocument,request,createRenderer:async()=>({render:async p=>{renders.push(p.id);return 'png';},destroy:()=>disposed.push(1)}),...overrides});
  return {panel,requests,renders,disposed,host:new FakeElement('div')};
}
test('report construction is side-effect free until its tab opens',async()=>{
  const f=fixture();assert.equal(f.requests.length,0);assert.equal(f.renders.length,0);
  f.panel.render(f.host);await f.panel.ready;assert.deepEqual(f.requests.map(r=>r[0]),['/catalog']);
});
test('group and individual choices determine the frozen report request',async()=>{
  const f=fixture();f.panel.render(f.host);await f.panel.ready;
  f.panel.group.value='울산';f.panel.chooseGroup();await f.panel.generate();
  assert.deepEqual(f.renders,['VP001']);assert.deepEqual(f.requests.at(-1)[1].body.port_ids,['VP001']);
  assert.equal(f.panel.downloads.querySelectorAll('a').length,2);assert.equal(f.panel.busy,false);assert.ok(f.disposed.length);
});
test('route-only report works without a WebGL renderer',async()=>{
  const f=fixture({createRenderer:()=>{throw new Error('should not create');}});
  f.panel.render(f.host);await f.panel.ready;f.panel.kind.value='routes';await f.panel.generate();
  assert.deepEqual(f.requests.at(-1)[1].body.images,{});assert.equal(f.panel.downloads.querySelectorAll('a').length,2);
});
test('empty selection disables creation and has no report side effect',async()=>{
  const f=fixture();f.panel.render(f.host);await f.panel.ready;
  f.panel.selected.clear();f.panel.paintList();assert.equal(f.panel.start.disabled,true);
  await f.panel.generate();assert.equal(f.requests.length,1);
});
test('leaving aborts a pending render and cannot publish a late download',async()=>{
  let resolve,signal,destroyed=0;
  const f=fixture({createRenderer:async()=>({render:(_p,s)=>{signal=s;return new Promise(r=>resolve=r);},destroy:()=>destroyed++})});
  f.panel.render(f.host);await f.panel.ready;const pending=f.panel.generate();
  await new Promise(r=>setImmediate(r));f.panel.deactivate();assert.ok(signal.aborted);assert.ok(destroyed);
  resolve('png');await pending;assert.equal(f.requests.some(r=>r[0]==='/build'),false);assert.equal(f.panel.downloads.children.length,0);
});
test('failure clears busy state and preserves selection for retry',async()=>{
  const f=fixture({createRenderer:async()=>({render:async()=>{throw new Error('모델 누락');},destroy:()=>{}})});
  f.panel.render(f.host);await f.panel.ready;await f.panel.generate();
  assert.equal(f.panel.status.textContent,'모델 누락');assert.equal(f.panel.busy,false);assert.equal(f.panel.start.disabled,false);
  assert.equal(f.panel.selected.size,2);
});
test('catalogue failure stays an error and cannot make an empty report',async()=>{
  const f=fixture({request:async()=>{throw new Error('연결 실패');}});f.panel.render(f.host);await f.panel.ready;
  assert.equal(f.panel.status.textContent,'연결 실패');assert.equal(f.panel.start.disabled,true);
});
test('repeated create clicks share one in-flight request',async()=>{
  let resolve;const f=fixture({createRenderer:async()=>({render:()=>new Promise(r=>resolve=r),destroy:()=>{}})});
  f.panel.render(f.host);await f.panel.ready;const first=f.panel.generate();await f.panel.generate();
  await new Promise(r=>setImmediate(r));assert.equal(f.requests.filter(r=>r[0]==='/snapshot').length,1);
  f.panel.cancel();resolve('png');await first;
});
test('facility readiness requires model geometry and textures',()=>{
  assert.deepEqual(modelReadiness({facilityDetail:{records:new Map([[1,{readySeen:true,textureReady:false}],[2,{readySeen:true,textureReady:true}],[3,{failures:3}]])}}),{total:3,ready:1,failed:1});
});
test('report tab belongs only to Env Setting and closes when its owner leaves',()=>{
  let opened=0,closed=0;const reports={render:()=>opened++,deactivate:()=>closed++,ready:Promise.resolve()};
  const p=new SimulationPanel({api:{},document:fakeDocument,environmentOnly:true,domainOnly:'uam',designReportPanel:reports});
  p.tab='reports';p.render(new FakeElement('div'));assert.equal(opened,1);assert.equal(p.body.querySelector('#sim-tab-reports')?.textContent,'설계 보고서');
  p.leave();assert.ok(closed);const regular=new SimulationPanel({api:{},document:fakeDocument});assert.equal(regular.designReportPanel,null);
});
test('reading the list again keeps the ticks, also those made while it was on its way',async()=>{
  let answer;const more=[...ports,{id:'VP003',name:'부산',group:'부산'}];
  const f=fixture();f.panel.render(f.host);await f.panel.ready;
  f.panel.request=()=>new Promise(resolve=>{answer=resolve;});
  const loading=f.panel.load();
  f.panel.selected.delete('VP002');
  answer({ports:more,max_ports:64,counts:{nodes:2}});await loading;
  assert.deepEqual([...f.panel.selected],['VP001','VP003']);
  f.panel.group.value='울산';f.panel.chooseGroup();
  const again=f.panel.load();answer({ports:more,max_ports:64,counts:{nodes:2}});await again;
  assert.equal(f.panel.group.value,'울산');assert.deepEqual([...f.panel.selected],['VP001']);
});

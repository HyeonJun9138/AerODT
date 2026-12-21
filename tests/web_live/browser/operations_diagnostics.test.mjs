import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {OperationsAnalysis} from '../../../solutions/aam/integrated_operations/ui/analysis/operations_analysis.js';
import {OperationsDiagnostics} from '../../../solutions/aam/integrated_operations/ui/analysis/operations_diagnostics.js';

const fixture=JSON.parse(readFileSync(new URL('../fixtures/operations_diagnostics.json',import.meta.url),'utf8'));
const summary=JSON.parse(readFileSync(new URL('../fixtures/operations_analysis.json',import.meta.url),'utf8'));
const settle=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
function make(api){
  const calls=[],doc={...fakeDocument,body:new FakeElement('body'),hidden:false};
  const get=async url=>{calls.push(url);if(url.includes('/diagnostics'))return api?api(url):structuredClone(url.includes('/sorties/')?fixture.detail:fixture.summary);return {...summary,available:true};};
  const view=new OperationsAnalysis({document:doc,getJSON:get,pollMs:1e8});
  view.report={...summary,available:true};return {view,calls,doc};
}
test('diagnostics construction is lazy; tab lifecycle stops and discards pending responses',async()=>{
  const calls=[];const controller=new OperationsDiagnostics({view:{get:url=>calls.push(url)}});
  assert.deepEqual(calls,[]);controller.destroy();
  let resolve;const {view}=make(()=>new Promise(r=>resolve=r));
  view.open('diagnostics');await settle();view.close();resolve(fixture.summary);await settle();
  assert.equal(view.window,null);view.destroy();
});
test('cause category exposes bounded diagnostics with explicit units and snapshot detail',async()=>{
  const {view,calls}=make();view.open('diagnostics');await settle();
  assert.equal(view.tabs.children.length,3);
  assert.equal(view.subtabs.children.length,3);
  assert.equal(view.tabs.children[2].getAttribute('aria-selected'),'true');
  assert.match(view.content.textContent,/대기 합계/);
  assert.match(view.content.textContent,/평균/);
  assert.match(view.content.textContent,/증설 효과/);
  await view.diagnostics.inspect('F0');
  assert.ok(calls.some(u=>u.includes('/sorties/F0?')&&u.includes('snapshot_id=')));
  assert.match(view.content.textContent,/관측 구간/);
  view.open('plan_fit');await settle();assert.match(view.content.textContent,/다음 비행까지/);
  assert.match(view.content.textContent,/자동으로 반영하지 않습니다/);view.destroy();
});
test('filters use AND query, focusable form survives refresh, errors do not turn to empty data',async()=>{
  let fail=false;const {view,calls}=make(async url=>{if(fail)throw new Error('snapshot_expired');return structuredClone(fixture.summary);});
  view.open('diagnostics');await settle();
  const form=view.content.querySelector('.oa-diagnostic-filter');
  form.querySelector('[name=origin]').value='V1';form.querySelector('[name=seats]').value='6';form.submit();await settle();
  assert.ok(calls.some(u=>u.includes('origin=V1')&&u.includes('seats=6')));
  assert.equal(view.content.querySelector('.oa-diagnostic-filter'),form);
  fail=true;await view.diagnostics.inspect('F0');
  assert.match(view.content.textContent,/기준.*바뀌|새로고침/);
  assert.match(view.content.textContent,/대기 합계/);
  const count=calls.length;view.close();await view.diagnostics.refresh();assert.equal(calls.length,count);view.destroy();
});
test('finding text is literal, no executable HTML; hidden document does not poll',async()=>{
  const data=structuredClone(fixture.summary);data.findings[0].detail='<img src=x onerror=alert(1)>';
  const {view,doc,calls}=make(()=>data);view.open('diagnostics');await settle();
  assert.match(view.content.textContent,/<img/);assert.equal(view.content.querySelector('img'),null);
  doc.hidden=true;const count=calls.length;await view.diagnostics.refresh();assert.equal(calls.length,count);view.destroy();
});
test('first-open filter options are filled after the initial summary arrives without replacing form',async()=>{
  const {view}=make();view.report=null;view.open('diagnostics');
  const form=view.content.querySelector('.oa-diagnostic-filter');await settle();
  assert.equal(view.content.querySelector('.oa-diagnostic-filter'),form);
  assert.ok(form.querySelector('[name=origin]').children.length>1);
  form.querySelector('[name=origin]').value='V1';view.paintMain();
  assert.equal(form.querySelector('[name=origin]').value,'V1');view.destroy();
});
test('filter change supersedes pending old request and never paints it under new conditions',async()=>{
  let resolve;let first=true;
  const {view,calls}=make(url=>{if(first){first=false;return new Promise(r=>resolve=r);}return {...structuredClone(fixture.summary),meta:{...fixture.summary.meta,selected_sorties:2}};});
  view.open('diagnostics');await settle();
  const form=view.content.querySelector('.oa-diagnostic-filter');form.querySelector('[name=origin]').value='V1';form.submit();await settle();
  assert.ok(calls.some(u=>u.includes('origin=V1')));
  resolve(fixture.summary);await settle();
  assert.equal(view.diagnostics.data.meta.selected_sorties,2);view.destroy();
});
test('failed new filter is labelled as previous results rather than new filter results',async()=>{
  let fail=false;const {view}=make(()=>{if(fail)throw Error('offline');return structuredClone(fixture.summary);});
  view.open('diagnostics');await settle();fail=true;
  const form=view.content.querySelector('.oa-diagnostic-filter');form.querySelector('[name=origin]').value='V1';form.submit();await settle();
  assert.match(view.content.textContent,/이전 조회 조건/);view.destroy();
});

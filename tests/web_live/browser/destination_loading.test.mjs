import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {DestinationLoading} from '../../../platform/web/destination_loading.js';
test('destination overlay appears only after arrival, reports actual counts and clears on every terminal state',()=>{
 const host=new FakeElement('div'),ui=new DestinationLoading({document:fakeDocument,host});
 ui.update({phase:'moving',total:8,ready:0});assert.equal(ui.root.getAttribute('aria-hidden'),'true');
 ui.update({phase:'preparing',total:8,ready:3});assert.equal(ui.root.getAttribute('aria-hidden'),'false');assert.match(ui.root.textContent,/3 \/ 8/);
 for(const phase of ['ready','timeout','cancelled']){ui.update({phase:'preparing',total:1,ready:0});ui.update({phase});assert.equal(ui.root.getAttribute('aria-hidden'),'true');}
 ui.destroy();assert.equal(host.children.length,0);
});
// 2026-11-24: the card said a sentence under its count. A count says enough; the map under the card stays in reach.
test('the destination card says what it prepares and a count, no sentence',()=>{
 const host=new FakeElement('div'),ui=new DestinationLoading({document:fakeDocument,host});
 ui.update({phase:'preparing',total:8,ready:3});
 assert.equal(ui.detail.textContent,'3D 모델 3 / 8');
 assert.doesNotMatch(ui.root.textContent,/합니다|습니다/);
 // Before the count is known the title speaks alone, not the same words again under it.
 ui.update({phase:'preparing',total:0,ready:0});
 assert.deepEqual([ui.detail.textContent,ui.detail.hidden],['',true]);
 assert.equal(ui.root.textContent.match(/주변 기체/g)?.length,1,'주변 기체 once');
 ui.update({phase:'preparing',total:2,ready:1});
 assert.deepEqual([ui.detail.textContent,ui.detail.hidden],['3D 모델 1 / 2',false]);
 ui.destroy();
});

test('facility and building stages clear the old aircraft count',()=>{
 const ui=new DestinationLoading({document:fakeDocument,host:new FakeElement('div')});
 ui.update({phase:'preparing',total:4,ready:3});
 for(const [phase,title] of [['facilities',/시설/],['buildings',/건물/]]){
   ui.update({phase});assert.equal(ui.root.getAttribute('aria-hidden'),'false');
   assert.match(ui.root.textContent,title);assert.equal(ui.detail.hidden,true);
   assert.equal(ui.root.getAttribute('data-counted'),'false');
 }
});
test('a terrain wait and a model count cannot borrow each other’s label or detail',()=>{
 const ui=new DestinationLoading({document:fakeDocument,host:new FakeElement('div')});
 ui.update({phase:'preparing',total:6,ready:1});
 ui.update({phase:'terrain'});
 assert.equal(ui.root.getAttribute('aria-hidden'),'false');
 assert.match(ui.root.textContent,/주변 지형 불러오는 중/);
 assert.equal(ui.detail.hidden,true);
 assert.doesNotMatch(ui.root.textContent,/주변 기체|1 \/ 6/);
 ui.update({phase:'ready'});assert.equal(ui.root.getAttribute('aria-hidden'),'true');
 ui.update({phase:'preparing',total:1,ready:0});
 assert.match(ui.root.textContent,/주변 기체 준비 중/);
 assert.doesNotMatch(ui.root.textContent,/주변 지형/);
});

test('the map progress line uses known model counts and discards them when terrain takes over',()=>{
 const ui=new DestinationLoading({document:fakeDocument,host:new FakeElement('div')});
 ui.update({phase:'preparing',total:8,ready:3});
 const bar=ui.root.querySelector('[role=progressbar]');
 assert.equal(bar.getAttribute('aria-valuenow'),'37.5');
 assert.equal(bar.hidden,false);
 assert.equal(ui.root.style.getPropertyValue('--models-ready'),'37.5%');
 ui.update({phase:'preparing',total:8,ready:0});
 assert.equal(ui.root.style.getPropertyValue('--models-ready'),'0%');
 for(const step of [{phase:'terrain'},{phase:'preparing',total:0},{phase:'ready'}]){
   ui.update({phase:'preparing',total:4,ready:2});
   ui.update(step);
   assert.ok(!ui.root.style.getPropertyValue('--models-ready'));
   assert.equal(bar.getAttribute('aria-valuenow'),null);
   assert.equal(bar.hidden,step.phase==='ready');
 }
});

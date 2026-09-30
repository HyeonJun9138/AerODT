import test from 'node:test';
import assert from 'node:assert/strict';
import {VertiportFacilityDetail} from '../../../../digital_twin/visualization/web/vertiport_facility_detail.js';

const point = x => ({x,y:0,z:0});
class Event {
  constructor() {this.listeners=new Set();}
  addEventListener(fn) {this.listeners.add(fn);return ()=>this.listeners.delete(fn);}
  raise() {for(const fn of [...this.listeners])fn();}
}
const C={
  Cartesian3:{distance:(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)},
  Matrix4:{fromTranslationQuaternionRotationScale:(position,orientation,scale)=>({position,orientation,scale})},
  DistanceDisplayCondition:class {constructor(near,far){Object.assign(this,{near,far});}},
  Color:{fromCssColorString:()=>({withAlpha:alpha=>({alpha})})},
};
function fixture() {
  const models=[],attached=[];
  const scene={primitives:{add(model){attached.push(model);return model;},remove(model){const i=attached.indexOf(model);if(i<0)return false;attached.splice(i,1);model.destroy();return true;}},requestRender(){}};
  const loadModel=async descriptor=>{const model={id:descriptor.id,ready:false,texturesReady:false,show:true,readyEvent:new Event(),texturesReadyEvent:new Event(),errorEvent:new Event(),destroyed:false,destroy(){this.destroyed=true;},isDestroyed(){return this.destroyed;}};models.push(model);return model;};
  const detail=new VertiportFacilityDetail(C,scene,{loadModel});
  const descriptor=(id,x)=>({id:`vertiport:VP001:charger:${id}`,kind:'charger',position:point(x),orientation:{heading:0},size:[2,2,3],fade:1,fallback:{show:true}});
  return {detail,models,attached,descriptor};
}
const flush=async()=>{await Promise.resolve();await Promise.resolve();};

test('only near 3D candidates begin, at most one per main frame, and ready models replace their own fallback',async()=>{
  const {detail,models,descriptor}=fixture();
  const near=[descriptor('C1',500),descriptor('C2',600),descriptor('C3',700)],far=descriptor('C4',4000);
  detail.setPort('VP001',[...near,far]);
  detail.tick({cameraPosition:point(0),now:0,frame:1});await flush();
  assert.equal(models.length,1);
  detail.tick({cameraPosition:point(0),now:1,frame:1});await flush();
  assert.equal(models.length,1,'same rendered frame cannot start a second GLB');
  detail.tick({cameraPosition:point(0),now:2,frame:2});await flush();
  assert.equal(models.length,2);
  assert.equal(far.fallback.show,true);
  assert.equal(near[0].fallback.show,true,'a returned GLB is not GPU ready yet');
  models[0].ready=true;models[0].texturesReady=true;models[0].readyEvent.raise();models[0].texturesReadyEvent.raise();
  detail.tick({cameraPosition:point(0),now:3,frame:3});
  assert.equal(near[0].fallback.show,false);
  assert.equal(near[1].fallback.show,true);
});

test('lens contributes candidates without starting a GLB inside the lens render',async()=>{
  const {detail,models,descriptor}=fixture();
  detail.setPort('VP001',[descriptor('C1',5000)]);
  detail.noteLens(point(5100),10);
  assert.equal(models.length,0);
  detail.tick({cameraPosition:point(0),now:11,frame:1});await flush();
  assert.equal(models.length,1);
});

test('simultaneous async completions attach no more than one primitive per main frame',async()=>{
  const {detail,attached,descriptor}=fixture();
  const resolves=[];
  detail.loadModel=()=>new Promise(resolve=>resolves.push(resolve));
  detail.setPort('VP001',[descriptor('C1',500),descriptor('C2',600)]);
  detail.tick({cameraPosition:point(0),now:0,frame:1});
  detail.tick({cameraPosition:point(0),now:1,frame:2});
  resolves[0]({ready:false,show:false,destroy(){}});
  resolves[1]({ready:false,show:false,destroy(){}});
  await flush();
  assert.equal(attached.length,0,'load completion must not mutate the scene between frames');
  detail.tick({cameraPosition:point(0),now:2,frame:3});
  assert.equal(attached.length,1);
  detail.tick({cameraPosition:point(0),now:3,frame:3});
  assert.equal(attached.length,1);
  detail.tick({cameraPosition:point(0),now:4,frame:4});
  assert.equal(attached.length,2);
});

test('an already-ready returned model does not hide the fallback before a map render opportunity',async()=>{
  const {detail,descriptor}=fixture();
  const d=descriptor('C1',500);
  detail.loadModel=async()=>({id:d.id,ready:true,show:false,destroy(){},isDestroyed(){return false;}});
  detail.setPort('VP001',[d]);detail.tick({cameraPosition:point(0),now:0,frame:1});await flush();
  assert.equal(d.fallback.show,true,'fromGltfAsync returning does not prove a rendered pixel');
  detail.tick({cameraPosition:point(0),now:1,frame:2});
  assert.equal(d.fallback.show,true,'the attachment frame still shows the stand-in');
  detail.tick({cameraPosition:point(0),now:2,frame:3});
  assert.equal(d.fallback.show,false);
});

test('changed placement discards stale async completion and keeps the new fallback',async()=>{
  const {detail,attached,descriptor}=fixture();
  let resolve;detail.loadModel=()=>new Promise(done=>{resolve=done;});
  const old=descriptor('C1',500),fresh=descriptor('C1',700);
  detail.setPort('VP001',[old]);detail.tick({cameraPosition:point(0),now:0,frame:1});
  detail.setPort('VP001',[fresh]);
  const stale={destroyed:false,destroy(){this.destroyed=true;}};resolve(stale);await flush();
  assert.equal(stale.destroyed,true);
  assert.equal(attached.length,0);
  assert.equal(fresh.fallback.show,true);
});

test('distance setting, visibility, removal and error keep fallback without endless retries',async()=>{
  const {detail,models,attached,descriptor}=fixture();
  const near=descriptor('C1',1500);
  detail.setPort('VP001',[near]);detail.setDetailDistance(1000);
  detail.tick({cameraPosition:point(0),now:0,frame:1});await flush();assert.equal(models.length,0);
  detail.setDetailDistance(3000);detail.tick({cameraPosition:point(0),now:1,frame:2});await flush();
  assert.equal(models.length,1);models[0].errorEvent.raise(new Error('unavailable'));
  detail.tick({cameraPosition:point(0),now:2,frame:3});assert.equal(near.fallback.show,true);
  detail.tick({cameraPosition:point(0),now:3,frame:4});await flush();assert.equal(models.length,1);
  detail.setVisible(false);assert.equal(near.fallback.show,false);
  detail.setVisible(true);assert.equal(near.fallback.show,true);
  detail.clearPort('VP001');assert.equal(attached.length,0);
  detail.destroy();
});

test('a style-only rebuild retains the ready model, rebinds its new fallback, and a retreat evicts it only after grace',async()=>{
  const {detail,models,attached,descriptor}=fixture();
  let clock=0;detail.now=()=>clock;
  const first=descriptor('C1',500);
  detail.setPort('VP001',[first]);detail.tick({cameraPosition:point(0),now:clock,frame:1});await flush();
  models[0].ready=true;models[0].texturesReady=true;
  detail.tick({cameraPosition:point(0),now:++clock,frame:2});
  detail.tick({cameraPosition:point(0),now:++clock,frame:3});
  assert.equal(first.fallback.show,false);
  const styled=descriptor('C1',500);styled.fade=.3;
  detail.setPort('VP001',[styled]);
  assert.equal(attached.length,1);
  assert.equal(detail.records.get(styled.id).model,models[0]);
  assert.equal(styled.fallback.show,false,'the rebuilt entity must not flash over its resident GLB');
  assert.equal(models[0].color.alpha,.3);
  detail.tick({cameraPosition:point(6000),now:clock+19000,frame:3});
  assert.equal(attached.length,1,'a distant model stays resident briefly to avoid reloading during camera movement');
  assert.equal(models[0].destroyed,false);
  detail.tick({cameraPosition:point(6000),now:clock+21000,frame:4});
  assert.equal(attached.length,0);
  assert.equal(styled.fallback.show,true,'the stand-in is ready before re-entry');
  detail.tick({cameraPosition:point(0),now:clock+21001,frame:5});await flush();
  assert.equal(models.length,2,'a later approach can load it again');
});

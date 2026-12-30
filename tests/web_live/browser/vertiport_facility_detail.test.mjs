import test from 'node:test';
import assert from 'node:assert/strict';
import {VertiportFacilityDetail} from '../../../visualization/web/vertiport_facility_detail.js';

import {facilityShader} from '../../../visualization/web/vertiport_facilities.js';

test('both lounge materials filter the slats and the dark backing in the same plane',()=>{
  const engine={CustomShader:class{constructor(options){Object.assign(this,options);}},
    UniformType:{VEC4:1,FLOAT:2},Cartesian4:class{}};
  for(const lift of [false,true]){
    const {fragmentShaderText:source}=facilityShader(engine,{},lift);
    assert.match(source,/lounge.*id==4\..*id==1\./);
    assert.match(source,/fwidth\(frontX\)/);
    assert.match(source,/3\.60\s*\/\s*29\./);
    assert.match(source,/m\.normalEC.*mix\(/);
  }
});

const point = x => ({x,y:0,z:0});
class Event {
  constructor() {this.listeners=new Set();}
  addEventListener(fn) {this.listeners.add(fn);return ()=>this.listeners.delete(fn);}
  raise() {for(const fn of [...this.listeners])fn();}
}
const C={
  Cartesian3:{distance:(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z),
    fromDegrees:(longitude,latitude)=>{const [l,p]=[longitude,latitude].map(d=>d*Math.PI/180),r=6378137;
      return {x:r*Math.cos(p)*Math.cos(l),y:r*Math.cos(p)*Math.sin(l),z:r*Math.sin(p)};}},
  Matrix4:{fromTranslationQuaternionRotationScale:(position,orientation,scale)=>({position,orientation,scale}),fromTranslation:position=>({position})},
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

test('a nearby deck waits for the view, preserving edge pieces and the cockpit lens on a turn',async()=>{
  const {detail,models,descriptor}=fixture();
  let side=1;
  detail.C={...C,SceneMode:{SCENE3D:3}};
  detail.scene.mode=3;
  detail.scene.camera={directionWC:point(1),upWC:{x:0,y:0,z:1},frustum:{
    computeCullingVolume:()=>({planes:[{x:side,y:0,z:0,w:0}]})}};
  const here=descriptor('in',65),behind=descriptor('back',-39),edge=descriptor('edge',-2);
  for(const d of [here,behind,edge])d.standIn=true;
  detail.setPort('VP001',[here,behind,edge]);
  const step=async frame=>{detail.tick({cameraPosition:point(0),frame,now:frame*100});await flush();};
  await step(1);assert.equal(detail.pendingVisible,2,'the object crossing the edge still counts');
  await step(2);
  assert.deepEqual(models.map(m=>m.id),[edge.id,here.id]);
  await step(3);for(const m of models)m.ready=m.texturesReady=true;
  await step(4);assert.equal(detail.pendingVisible,0);
  assert.equal(behind.fallback.show,true);
  side=-1;await step(5);assert.equal(detail.pendingVisible,1);
  assert.equal(models[2].id,behind.id);assert.equal(behind.fallback.show,true);
  side=1;await step(6);assert.equal(detail.pendingVisible,0,'a pending out-of-view model cannot hold the cover');
  assert.equal(models[2].show,true);assert.equal(behind.fallback.show,true);
  detail.noteLens(point(-38),675);await step(7);assert.equal(detail.pendingVisible,1);
  models[2].ready=models[2].texturesReady=true;await step(8);assert.equal(behind.fallback.show,false);
  assert.equal(models.length,3,'the hidden model was retained for the lens');
  detail.destroy();
});

test('a flat camera or missing planes cannot discard facilities by their 3D coordinates',async()=>{
  const {detail,descriptor,models}=fixture();
  detail.C={...C,SceneMode:{SCENE3D:3}};
  detail.scene.mode=2;
  detail.scene.camera={frustum:{computeCullingVolume:()=>assert.fail('not in world coordinates')}};
  detail.setPort('VP001',[descriptor('back',-40)]);
  detail.tick({cameraPosition:point(0),now:1,frame:1});await flush();
  assert.equal(models.length,1);assert.equal(detail.pendingVisible,1);detail.destroy();
});

test('cold decks cost one bound check and a lens can still wake their nearest facility',async()=>{
  const {detail,models,descriptor}=fixture();
  const ds=Array.from({length:32},(_,i)=>descriptor(String(i),12000+i));
  detail.setPort('VP001',ds);
  detail.tick({cameraPosition:point(0),now:1,frame:1});
  let checks=0;const original=detail.distance.bind(detail);
  detail.distance=(...args)=>{checks++;return original(...args);};
  detail.tick({cameraPosition:point(0),now:2,frame:2});
  assert.equal(checks,1);assert.equal(models.length,0);
  detail.noteLens(point(12031),3);detail.tick({cameraPosition:point(0),now:3,frame:3});await flush();
  assert.equal(models[0].id,ds[31].id);
  detail.tick({cameraPosition:point(0),now:4,frame:4});await flush();
  detail.tick({cameraPosition:point(0),now:22000,frame:5});
  assert.ok(models.every(m=>m.destroyed));detail.clearPort('VP001');assert.equal(detail.ports.size,0);
});

test('only near 3D candidates begin, at most one per main frame, and ready models replace their own fallback',async()=>{
  const {detail,models,descriptor}=fixture();
  const near=[descriptor('C1',500),descriptor('C2',600),descriptor('C3',700)],far=descriptor('C4',4000);
  detail.setPort('VP001',[...near,far]);
  detail.tick({cameraPosition:point(0),now:0,frame:1});await flush();
  assert.equal(models.length,1);
  detail.tick({cameraPosition:point(0),now:1,frame:1});await flush();
  assert.equal(models.length,1,'same rendered frame cannot start a second GLB');
  assert.equal(detail.pendingVisible,3,'far port is not required, queued visible models are');
  detail.tick({cameraPosition:point(0),now:2,frame:2});await flush();
  assert.equal(models.length,2);
  assert.equal(far.fallback.show,true);
  assert.equal(near[0].fallback.show,true,'a returned GLB is not GPU ready yet');
  models[0].ready=true;models[0].texturesReady=true;models[0].readyEvent.raise();models[0].texturesReadyEvent.raise();
  detail.tick({cameraPosition:point(0),now:3,frame:3});
  assert.equal(near[0].fallback.show,false);
  assert.equal(near[1].fallback.show,true);
  assert.equal(detail.pendingVisible,2);
  detail.setVisible(false);assert.equal(detail.pendingVisible,0);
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
  detail.setLifeDistance(120);
  detail.tick({cameraPosition:point(0),now:3,frame:4});
  assert.equal(d.fallback.show,true,'retained, culled model must not leave an empty stand');
  detail.tick({cameraPosition:point(490),now:4,frame:5});
  assert.equal(d.fallback.show,false,'the retained model resumes on approach');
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

test('charger, shelter and lounge preserve the given footprint, deck and up axis at every distance',async()=>{
 const engine={...C,Axis:{X:'x',Y:'y'},Cartesian3:class {constructor(...xyz){this.xyz=xyz;}},
   Model:{fromGltfAsync:async options=>options}};
 const renderer=new VertiportFacilityDetail(engine,{});
 const position={x:120,y:37,z:32},orientation={x:0,y:0,z:0,w:1};
 for(const kind of ['charger','boarding','lounge']){
   const model=await renderer.load({kind,id:kind,position,orientation,size:[4,7,3]});
   assert.equal(model.modelMatrix.position,position);
   assert.equal(model.modelMatrix.orientation,orientation);
   // glTF's +Y goes to +Z before modelMatrix acts. Keep the deck horizontal
   // and the bottom on it, even for a lounge deeper than it is tall.
   const [width,depth,height]=model.modelMatrix.scale.xyz;
   assert.deepEqual([width,depth,height],[4,7,3]);
   assert.equal(1.5-.5*height,0);
   assert.equal(model.forwardAxis,'x');
   assert.equal(model.minimumPixelSize,0);assert.equal(model.upAxis,'y');
   assert.equal(model.incrementallyLoadTextures,false);
   assert.equal(model.show,false);
 }
});

test('one hidden model of each kind stays for as long as the map is open, so its pictures are uploaded once',async()=>{
  const {detail,attached}=fixture(),asked=[];
  detail.C={...C,Model:{fromGltfAsync:async options=>{asked.push(options);return {url:options.url,show:options.show,destroyed:false,destroy(){this.destroyed=true;}};}}};
  detail.keepKinds();detail.keepKinds();await flush();await flush();
  const names=()=>asked.map(o=>o.url.match(/(\w+)\.glb/)[1]);
  assert.deepEqual(names(),['charging_station','gate_lounge'],'asked for once');
  const {descriptor}=fixture();
  detail.setPort('VP021',[{...descriptor('B1',9e6),kind:'party'},{...descriptor('B8',9e6),kind:'party'}]);await flush();await flush();
  assert.deepEqual(names(),['charging_station','gate_lounge','gate_lounge_party'],'and a rarer kind from the first deck that has it');
  assert.ok(asked.every(o=>o.show===false&&o.allowPicking===false));
  // On the flat map the engine projects a model whose matrix leaves it at the centre of the Earth by the middle of its
  // own shape (Cesium 1.143 Transforms.ellipsoidTo2DModelMatrix). The shelter's is 0, 0, 0, which has no longitude: the
  // frame threw and the map stopped for good as soon as 2D was chosen.
  assert.ok(asked.every(o=>o.modelMatrix&&Math.abs(Math.hypot(o.modelMatrix.position.x,o.modelMatrix.position.y,o.modelMatrix.position.z)-6378137)<50000),
    'each stands somewhere on the Earth, hidden or not');
  assert.equal(attached.length,3);
  const kept=[...attached];
  detail.destroy();
  assert.equal(attached.length,0);assert.ok(kept.every(model=>model.destroyed));
  // A map closed before they arrive keeps none of them.
  const late=fixture();let arrive;const model={destroyed:false,destroy(){this.destroyed=true;}};
  late.detail.C={...C,Model:{fromGltfAsync:()=>new Promise(resolve=>{arrive=()=>resolve(model);})}};
  late.detail.keepKinds();late.detail.destroy();arrive();await flush();
  assert.ok(model.destroyed);assert.equal(late.attached.length,0);
});

test('a facility the deck kit draws from afar is a model only close by, and one of the two is always there',async()=>{
  const {detail,models,descriptor}=fixture(),d={...descriptor('C1',1000),standIn:true};
  detail.setPort('VP001',[d]);
  detail.tick({cameraPosition:point(0),now:0,frame:1});await flush();
  assert.equal(models.length,0,'a kilometre away its far piece is enough');assert.equal(d.fallback.show,true);
  detail.tick({cameraPosition:point(880),now:1,frame:2});await flush();
  detail.tick({cameraPosition:point(880),now:2,frame:3});
  const [model]=models;assert.ok(model,'close by it is fetched');
  assert.equal(d.fallback.show,true,'and stays covered until its pictures are there');
  model.ready=true;model.texturesReady=true;model.readyEvent.raise();model.texturesReadyEvent.raise();
  detail.tick({cameraPosition:point(880),now:3,frame:4});
  assert.equal(d.fallback.show,false);assert.equal(model.show,true);
  detail.tick({cameraPosition:point(860),now:4,frame:5});
  assert.equal(model.show,true,'no flicker on the edge: it lets go further out than it takes over');
  detail.tick({cameraPosition:point(840),now:5,frame:6});
  assert.equal(model.show,false);assert.equal(d.fallback.show,true);
  detail.setVisible(false);assert.equal(d.fallback.show,false);assert.equal(model.show,false);
  detail.setVisible(true);assert.equal(d.fallback.show,true);assert.equal(model.show,false);
});

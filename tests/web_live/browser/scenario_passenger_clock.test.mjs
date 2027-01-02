import test from 'node:test';
import assert from 'node:assert/strict';
import {ScenarioPassengerLayer} from '../../../visualization/web/scenario_passengers.js';
class Point {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}static fromDegrees(x,y,z){return new Point(x,y,z);}static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}}
const C={Cartesian3:Point,PrimitiveCollection:class{}};
const scene={primitives:{add:x=>x,remove:()=>{}},camera:{positionWC:new Point()}};
const walk=elapsed=>({aircraft_id:'A',flight_id:'F1',phase:'boarding',elapsed_s:elapsed,deck_m:0,walk:{count:1,path:[[0,0],[100,0]],distances_m:[0,100],release_s:[0],walk_mps:1,walk_s:100,enter_s:1}});

test('an empty view schedules no bodies and visible model loading spans updates',async()=>{
 const Matrix4=class {static IDENTITY={clone:()=>new Matrix4()};};
 const calls=[];
 const cesium={...C,Matrix4,Axis:{Y:1,Z:2},PrimitiveCollection:class{add(item){return item;}},
   Model:{fromGltfAsync:async options=>{calls.push(options);return {};}}};
 const asset={uri:'/person.glb'};
 const layer=new ScenarioPassengerLayer(cesium,scene,{assets:()=>asset,budget:12,now:()=>0});
 layer.shown=true;layer.fetchedAt=0;layer.stations={};layer.people=()=>[];
 layer.update();assert.equal(calls.length,0);
 await layer.fill(asset);assert.equal(calls.length,2);assert.deepEqual(layer.slots.map(s=>s.role),['passenger','crew']);
 await layer.fill(asset);assert.equal(calls.length,4);assert.ok(layer.slots.some(slot=>slot.role==='child'));
 for(let i=0;i<8;i++)await layer.fill(asset);
 assert.equal(calls.length,12);assert.equal(new Set(layer.slots.map(s=>s.index)).size,12);
});

test('a watch stand loads crew first, then the original cast for an approaching party without duplicating anyone',async()=>{
 const Matrix4=class {static IDENTITY={clone:()=>new Matrix4()};};
 const loads=[],cesium={...C,Matrix4,Axis:{Y:1,Z:2},PrimitiveCollection:class{add(item){return item;}},
   Model:{fromGltfAsync:async options=>{loads.push(options.id.aerodtScenarioPassenger.index);return {};}}};
 const layer=new ScenarioPassengerLayer(cesium,scene,{assets:()=>({uri:'/person.glb'}),now:()=>0});
 layer.watchStations={};
 const cast=layer.bodyOrder.map(({index,role})=>[index,role]);
 async function fill(people){
   for(let j=0;j<layer.budget;j++){
     const before=loads.length;
     layer.prepareBodies(people);
     for(let n=0;n<4;n++)await Promise.resolve();
     assert.ok(loads.length-before<=2);
     if(loads.length===before)return;
   }
 }
 await fill([{crew:{role:'charger'}}]);
 assert.deepEqual(layer.slots.map(x=>x.index),cast.filter(([,r])=>r==='crew').map(([i])=>i));
 const crew=layer.slots[0];
 await fill([{person:{},schedule:{count:1}}]);
 for(const role of ['crew','passenger','child','pilot']){
   assert.deepEqual(layer.slots.filter(s=>s.role===role).map(s=>s.index),cast.filter(([,r])=>r===role).map(([i])=>i));
 }
 assert.equal(layer.slots[0],crew);
 layer.watchStations=null;
 await fill([{person:{}}]);
 assert.equal(new Set(loads).size,layer.budget);
 assert.equal(loads.length,layer.budget);
 layer.hideAll();
 assert.equal(layer.models.show,false);
});

test('the overview borrows one crew slot, releases a late request and never fails a real walk',async()=>{
  const Matrix4=class {static IDENTITY={clone:()=>new Matrix4()};};
  class DrawCommand{}
  DrawCommand.prototype.aerodtParallelCompile={warm:()=>true};
  let resolve,requests=0;
  const cesium={...C,DrawCommand,Matrix4,Axis:{Y:1,Z:2},PrimitiveCollection:class{add(model){return model;}},
    Model:{fromGltfAsync(){requests++;return new Promise(r=>{resolve=r;});}}};
  const covered={...scene,aerodtCovered:true,context:{_gl:{getExtension:()=>({})}}};
  const layer=new ScenarioPassengerLayer(cesium,covered,{assets:asset_id=>({asset_id,uri:'/crew.glb'}),budget:44});
  layer.setWatchStations([]);layer.setShown(true);
  for(const network of [{saveData:true},{effectiveType:'2g'}])assert.equal(layer.prepareWatchCrew(network),undefined);
  assert.equal(requests,0);
  const finish=layer.prepareWatchCrew({});
  const update=()=>{},model={update,show:false};
  resolve(model);await Promise.resolve();
  assert.equal(layer.slots.length,1);assert.equal(layer.slots[0].role,'crew');
  assert.notEqual(model.update,update);
  finish();finish();
  assert.equal(model.update,update);assert.equal(model.show,false);
  assert.equal(layer.models.show,false);
  layer.prepareWatchCrew({});assert.equal(requests,1);
  assert.equal(layer.slots[0].model,model);
  const second=new ScenarioPassengerLayer(cesium,covered,{assets:layer.assets,budget:44});
  second.setWatchStations([]);second.setShown(true);
  const close=second.prepareWatchCrew({});close();
  const late={update,show:false};
  resolve(late);await Promise.resolve();
  assert.equal(late.update,update);assert.equal(late.show,false);
  assert.equal(second.slots.length,1);
  const retry=new ScenarioPassengerLayer({...cesium,Model:{fromGltfAsync:async()=>{throw Error('offline');}}},covered,{assets:layer.assets});
  retry.setWatchStations([]);retry.setShown(true);retry.prepareWatchCrew({});
  await Promise.resolve();
  assert.equal(retry.failed,false);assert.equal(retry.loading,false);
});

test('charger crew uses display time and passenger endpoint follows door sill',async()=>{
 const w=walk(50);w.walk.path_height_offsets_m=[0,2];
 const l=new ScenarioPassengerLayer(C,scene,{load:async()=>({state_time:100,time_s:10,aircraft:[w],cabins:[{aircraft_id:'A',on_board:2}],crew:[{role:'charger',action:'walk',path:[[0,0],[20,0]],elapsed_s:5,walk_s:20,deck_m:0}]}),displayAnchor:()=>({time:100,epoch:1})});
 l.setShown(true);await l.refresh();const people=l.people(scene.camera.positionWC);
 assert.equal(people.length,2);assert.equal(people.find(x=>x.crew).person.longitude,5);
 assert.equal(people.find(x=>!x.crew).height,1.03);assert.equal(l.cabins[0].on_board,2);
 l.setShown(false);assert.equal(l.cabins.length,0);
});
test('passengers share aircraft display time and never rewind on refreshed/rounded elapsed',async()=>{
 let time=100,wall=0,answer={state_time:100,time_s:10,aircraft:[walk(4)]};
 const l=new ScenarioPassengerLayer(C,scene,{load:async()=>answer,now:()=>wall,displayAnchor:()=>({time,epoch:1})});
 l.setShown(true);await l.refresh();
 const elapsed=()=>l.people(scene.camera.positionWC)[0].person.elapsed;
 assert.equal(elapsed(),4);time=101;wall=1000;assert.equal(elapsed(),5);
 answer={state_time:100.6,time_s:10.6,aircraft:[walk(4.55)]};await l.refresh();
 assert.equal(elapsed(),5,'packet correction never pushes the same walker backwards');
 time=102;assert.ok(elapsed()>5.9);const frozen=elapsed();wall=10000;
 assert.equal(elapsed(),frozen,'wall time cannot move people when the aircraft display is paused');
});
test('only one passenger request is in flight and closing rejects its late response',async()=>{
 let resolve,calls=0;const l=new ScenarioPassengerLayer(C,scene,{load:()=>{calls++;return new Promise(r=>resolve=r);}});
 l.setShown(true);const pending=l.refresh();void l.refresh();assert.equal(calls,1);
 l.setShown(false);resolve({state_time:100,time_s:10,aircraft:[walk(4)]});await pending;
 assert.equal(l.walks.length,0);
});

test('stale passenger replies are ignored and a new display epoch clears old walking progress',async()=>{
 let epoch=1,time=102,answer={state_time:102,time_s:12,scenario_id:'day',aircraft:[walk(6)]};
 const l=new ScenarioPassengerLayer(C,scene,{load:async()=>answer,displayAnchor:()=>({time,epoch})});
 l.setShown(true);await l.refresh();assert.equal(l.people(scene.camera.positionWC)[0].person.elapsed,6);
 answer={state_time:101,time_s:11,scenario_id:'day',aircraft:[walk(5)]};await l.refresh();assert.equal(l.stateTime,102);
 epoch=2;time=100;assert.equal(l.people(scene.camera.positionWC).length,0,'old epoch not drawn');
 answer={state_time:100,time_s:10,scenario_id:'day',aircraft:[walk(4)]};await l.refresh();
 assert.equal(l.people(scene.camera.positionWC)[0].person.elapsed,4,'intentional seek is allowed');
});

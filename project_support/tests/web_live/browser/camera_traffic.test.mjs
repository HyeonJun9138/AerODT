import test from 'node:test';
import assert from 'node:assert/strict';
import {EntityScene} from '../../../../digital_twin/visualization/web/entity_scene.js';

const pose={position:[0,0,0],direction:[1,0,0],up:[0,0,1]};
const item=(id,position,kind='uam')=>({entity:{entity_id:id,kind},position:{x:position[0],y:position[1],z:position[2]},
  lod:'hidden',point:{show:false,position:null},model:null,modelAttached:false,failed:false,assetId:'plane'});

function fixture(traffic){
  const scene=Object.create(EntityScene.prototype),loads=[],transfers=[];
  scene.items=new Map(traffic.map(value=>[value.entity.entity_id,value]));
  scene.layers={uam:{visible:true,showModels:true},aircraft:{visible:true,showModels:true},satellite:{visible:true,showModels:true}};
  scene.assets=new Map([['plane',{uri:'/plane.glb'}]]);
  scene.matrix=value=>`matrix:${value.entity.entity_id}`;
  scene.attachModelForFrame=(value,attached)=>{transfers.push([value.entity.entity_id,attached]);value.modelAttached=attached;};
  scene.loadModel=(value,priority)=>{loads.push([value.entity.entity_id,priority]);};
  return {scene,loads,transfers};
}

test('lens-only nearby traffic renders cached models or position markers, then restores map visibility',()=>{
  const own=item('own',[10,0,0]);
  const ready=item('ready',[100,0,0]);ready.model={ready:true,show:false,modelMatrix:'map-matrix'};
  const loading=item('loading',[150,15,0]);loading.model={ready:false,show:false,modelMatrix:'old'};
  const missing=item('missing',[200,-20,0]);
  const behind=item('behind',[-100,0,0]);
  const outside=item('outside',[100,300,0]);
  const satellite=item('satellite',[50,0,0],'satellite');
  const {scene,loads,transfers}=fixture([own,ready,loading,missing,behind,outside,satellite]);
  const restore=scene.showCameraTraffic(pose,'own',1000);
  assert.equal(ready.model.show,true);
  assert.equal(ready.modelAttached,true);
  assert.equal(ready.model.modelMatrix,'matrix:ready');
  assert.equal(loading.point.show,true,'unready model keeps a marker');
  assert.equal(missing.point.show,true,'not-yet-loaded model keeps a marker');
  assert.equal(own.point.show,false);assert.equal(behind.point.show,false);
  assert.equal(outside.point.show,false);assert.equal(satellite.point.show,false);
  assert.deepEqual(loads,[['missing',false]],'only one model enters the existing load budget this frame');
  restore();
  assert.equal(ready.model.show,false);assert.equal(ready.modelAttached,false);
  assert.equal(ready.model.modelMatrix,'map-matrix');
  assert.equal(loading.point.show,false);assert.equal(missing.point.show,false);
  assert.deepEqual(transfers,[['ready',true],['ready',false]]);
});

test('camera traffic obeys eight-aircraft cap and map layer visibility',()=>{
  const traffic=Array.from({length:20},(_,n)=>item(`a${n}`,[100+n*10,0,0]));
  const {scene,loads}=fixture(traffic);
  const restore=scene.showCameraTraffic(pose,null,1000);
  assert.equal(traffic.filter(value=>value.point.show).length,8);
  assert.equal(loads.length,1);
  restore();assert.equal(traffic.filter(value=>value.point.show).length,0);
  scene.layers.uam.visible=false;
  const empty=scene.showCameraTraffic(pose,null,1100);
  assert.equal(traffic.filter(value=>value.point.show).length,0);
  empty();
});

test('an existing aircraft glyph is reused without a duplicate point or model',()=>{
  const ready=item('ready',[100,0,0]);
  ready.model={ready:true,show:false,modelMatrix:'old'};
  ready.billboard={show:true,position:'map-position'};
  const loading=item('loading',[120,0,0]);
  loading.model={ready:false,show:false};
  loading.billboard={show:false,position:'old-position'};
  const {scene}=fixture([ready,loading]);
  const restore=scene.showCameraTraffic(pose,null,1000);
  assert.equal(ready.model.show,true);assert.equal(ready.billboard.show,false);
  assert.equal(loading.billboard.show,true);assert.equal(loading.point.show,false);
  assert.equal(loading.billboard.position,loading.position);
  restore();
  assert.equal(ready.billboard.show,true);assert.equal(loading.billboard.show,false);
  assert.equal(loading.billboard.position,'old-position');
});

test('one failed model detach still restores every other aircraft marker',()=>{
  const marker=item('marker',[100,0,0]);
  const ready=item('ready',[150,0,0]);ready.model={ready:true,show:false,modelMatrix:'old'};
  const {scene}=fixture([marker,ready]);
  scene.attachModelForFrame=(value,attached)=>{value.modelAttached=attached;if(!attached)throw new Error('detach failed');};
  const restore=scene.showCameraTraffic(pose,null,1000);
  assert.equal(marker.point.show,true);
  assert.throws(restore,/detach failed/);
  assert.equal(marker.point.show,false,'a later cleanup failure must not leave a marker on the map');
});

test('a reused mutable Cesium model matrix is restored by value',()=>{
  const ready=item('ready',[100,0,0]);
  ready.matrix={pose:'map'};ready.model={ready:true,show:false,modelMatrix:ready.matrix};
  const {scene}=fixture([ready]);
  scene.C={Matrix4:{clone:matrix=>({...matrix})}};
  scene.matrix=value=>{value.matrix.pose='lens';return value.matrix;};
  const restore=scene.showCameraTraffic(pose,null,1000);
  assert.equal(ready.model.modelMatrix.pose,'lens');
  restore();
  assert.equal(ready.model.modelMatrix.pose,'map');
});

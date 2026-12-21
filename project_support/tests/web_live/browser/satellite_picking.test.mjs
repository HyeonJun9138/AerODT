// The pointer takes the satellite nearest to it (digital_twin/visualization/web/satellite_picking.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {SATELLITE_PICK_RADIUS_PX,cameraView,nearestSatellite,pickNearbySatellite} from '../../../../digital_twin/visualization/web/satellite_picking.js';

// A camera at the origin looking down +Z, 1000 x 500 CSS pixels, 90 degrees tall: a point at
// depth 1000 lands (x, y) metres from the axis at (500 + x/4, 250 - y/4) on screen.
const vector=(x,y,z)=>({x,y,z});
const scene={canvas:{clientWidth:1000,clientHeight:500},
  camera:{frustum:{fovy:Math.PI/2},positionWC:vector(0,0,0),directionWC:vector(0,0,1),rightWC:vector(1,0,0),upWC:vector(0,1,0)}};
const satellite=(id,x,y,extra={})=>({entity:{entity_id:id,kind:'satellite'},lod:'point',position:vector(x,y,1000),
  point:{show:true},...extra});
const at=(x,y)=>({x:500+x/4,y:250-y/4});

test('the camera is read the way the scene draws it',()=>{
  const view=cameraView(scene);
  assert.equal(view.width,1000);assert.equal(view.height,500);assert.equal(view.aspect,2);
  assert.ok(Math.abs(view.tanHalf-1)<1e-12);
  assert.equal(cameraView({...scene,camera:{...scene.camera,frustum:{}}}),null,'no perspective, no measure');
});

test('the nearest drawn satellite within reach is the one meant, even off its dot',()=>{
  const view=cameraView(scene);
  const items=[satellite('far',200,0),satellite('near',40,0),satellite('hidden',8,0,{lod:'hidden'}),
    satellite('off',4,0,{point:{show:false}}),{entity:{entity_id:'plane',kind:'aircraft'},lod:'point',position:vector(0,0,1000),point:{show:true}}];
  // The pointer is 10 px from 'near' and 50 px from 'far'; the closer ones are not drawn.
  assert.equal(nearestSatellite(items,at(0,0),view).entity.entity_id,'near');
  assert.equal(nearestSatellite(items,at(-400,0),view),null,`nothing within ${SATELLITE_PICK_RADIUS_PX} px`);
});

test('the lit one keeps the light until another is clearly nearer',()=>{
  const view=cameraView(scene),items=[satellite('a',0,0),satellite('b',40,0)];
  // 4 px from 'a' and 6 px from 'b'.
  const between=at(16,0);
  assert.equal(nearestSatellite(items,between,view).entity.entity_id,'a');
  assert.equal(nearestSatellite(items,between,view,{current:'b'}).entity.entity_id,'b','a hand wobble does not switch it');
  assert.equal(nearestSatellite(items,at(-8,0),view,{current:'b'}).entity.entity_id,'a','ten pixels nearer does');
});

test('hover and click take the snapped satellite, but a square hit on anything else wins',()=>{
  const near=satellite('near',40,0),model={},modelled=satellite('modelled',400,0,{model:{show:true}});
  modelled.model=model;
  const items=new Map([['near',near],['modelled',modelled],['plane',{entity:{entity_id:'plane',kind:'aircraft'}}]]);
  const entityScene={layers:{satellite:{visible:true}},items,frameItems:[near,modelled],hoveredId:null};
  assert.deepEqual(pickNearbySatellite(scene,at(0,0),undefined,entityScene),{id:'near',primitive:near.point});
  assert.equal(pickNearbySatellite(scene,at(0,0),{id:'near',primitive:near.point},entityScene).id,'near');
  const plane={id:'plane',primitive:{}};
  assert.equal(pickNearbySatellite(scene,at(0,0),plane,entityScene),plane,'an aircraft hit square keeps the pointer');
  const onModel={id:'modelled',primitive:model};
  assert.equal(pickNearbySatellite(scene,at(0,0),onModel,entityScene),onModel,'a satellite drawn as its model is hit as drawn');
  const line={id:{route:true},primitive:{}};
  assert.equal(pickNearbySatellite(scene,at(0,0),line,entityScene).id,'near','an orbit line under the pointer does not hide the dot');
  assert.equal(pickNearbySatellite(scene,at(-400,0),line,entityScene),line,'nothing within reach: the scene pick stands');
  assert.equal(pickNearbySatellite(scene,at(0,0),undefined,{...entityScene,layers:{satellite:{visible:false}}}),undefined);
});

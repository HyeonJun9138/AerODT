import test from 'node:test';
import assert from 'node:assert/strict';
import {SIDE_DEG,outsideView} from '../../../visualization/web/chase_follow.js';
import {ChaseOrbit} from '../../../visualization/web/drone_view_angle.js';
import {LiveGlobe,mapWorld} from '../../../visualization/web/globe.js';
import {VertiportWorld} from '../../../visualization/web/vertiport_world.js';
import {WorldLayers} from '../../../visualization/web/world_layers.js';
import {CameraRangeMotion} from '../../../visualization/web/camera_motion.js';
import {CameraGlide} from '../../../visualization/web/camera_glide.js';
import {TouchHand,TOUCH_FLICK_INERTIA} from '../../../visualization/web/touch_hand.js';
import {FrameTiming} from '../../../visualization/web/frame_timing.js';
import {CameraEnvironment} from '../../../visualization/web/camera_environment.js';
import {TerrainDetail} from '../../../visualization/web/terrain_detail.js';

const magnitude=v=>Math.hypot(v.x,v.y,v.z);
// The east-north-up frame is a pure translation here: enough for the camera
// logic, which only needs the offset to invert exactly.
class Cartesian3 {
 constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
 static clone(from,result={}){return Object.assign(result,{x:from.x,y:from.y,z:from.z});}
 static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}
 static magnitude(v){return magnitude(v);}
 static fromRadians(longitude,latitude,height){return {longitude,latitude,height};}
 static fromDegrees(longitude,latitude,height){return {longitude,latitude,height};}
}
class Matrix4 {
 constructor(){this.t={x:0,y:0,z:0};}
 static multiplyByPointAsVector(m,p,result){return Object.assign(result,{x:p.x,y:p.y,z:p.z});}
 static inverseTransformation(m,result){result.t={x:-m.t.x,y:-m.t.y,z:-m.t.z};return result;}
 static multiplyByPoint(m,p,result){result.x=p.x+m.t.x;result.y=p.y+m.t.y;result.z=p.z+m.t.z;return result;}
}
Matrix4.IDENTITY={identity:true};

// The map's world with stand-ins for its layers.
const worldOf=(globe,layers)=>Object.assign(new WorldLayers(globe.C,globe.viewer,{role:'window',...mapWorld(globe),parts:{survey:class{}}}),layers);
function cameraHarness({height=50000,heading=0,pitch=-.5,groundHeight=0,selected='a',tracking=true,now=()=>0}={}) {
 const globe=Object.create(LiveGlobe.prototype);
 const camera={heading,pitch,roll:0,transform:'world',
   positionCartographic:{height,longitude:.1,latitude:.2},position:{x:0,y:0,z:600},positionWC:{x:0,y:0,z:600},
   cancelFlight(){},
   lookAtTransform(matrix){this.transform=matrix;},
   directionWC:{x:0,y:0,z:-1},upWC:{x:0,y:1,z:0},
   computeViewRectangle(){return undefined;},getPickRay(){return undefined;},pickEllipsoid(){return undefined;},
   lookAt(target,offset){this.transform='object';this.lastTarget={...target};this.lastOffset={...offset};this.lookAts=(this.lookAts ?? 0)+1;if('z' in offset)this.position={x:offset.x,y:offset.y,z:offset.z};},
   setView({destination,orientation}){this.lastSetView={...destination};this.lastOrientation=orientation;this.setViews=(this.setViews ?? 0)+1;},
   flyTo(){},
   moveForward(delta){this.position.z-=delta;this.positionWC.z=this.position.z;}};
 const C={Cartesian3,Matrix4,Ellipsoid:{WGS84:{geodeticSurfaceNormal:(_p,r={})=>Object.assign(r,{x:0,y:0,z:1})}},
   // Up is +z here: a point's height is its z (a satellite is framed by how high it flies, satellite_framing.js).
   Cartographic:{fromCartesian:(p,_e,r={})=>Object.assign(r,{height:p.z})},
   Transforms:{eastNorthUpToFixedFrame(center,_e,result){result.t={x:center.x,y:center.y,z:center.z};return result;}},
   HeadingPitchRange:class{constructor(heading,pitch,range){Object.assign(this,{heading,pitch,range});}}};
 const selections=[];
 Object.assign(globe,{C,timing:new FrameTiming(),cameraEnvironment:new CameraEnvironment(),buildingAppearance:{},
   viewer:{camera,canvas:{style:{}},scene:{globe:{tilesLoaded:true,getHeight:()=>groundHeight}}},
   surface:{update:()=>true},buildings:{setSurfaceReady(){},update(){}},
   items:new Map([['a',{entity:{kind:'aircraft',entity_id:'a'},position:{x:0,y:0,z:0}}],
     ['s',{entity:{kind:'satellite',entity_id:'s'},position:{x:0,y:1000,z:0}}]]),
   selected,tracking,motion:new CameraRangeMotion({now}),scratch:{},center:{},lastLod:0,lastHoverPick:-Infinity,
   sceneMode:'3d',modeToken:0,modeTransition:null,approachDetail:0,pendingTiles:0,lastDetail:0,terrainFlat:false,savedTerrainProvider:null,onMode(){},onTerrainFlat(){},
   onView(){},
   onSelect(entity){selections.push(entity);},onHover(){},trajectory:{show(){},update(){},follow(){return false;},clear(){},destroy(){}},
   entityScene:{assets:new Map(),refreshPosition(){},updatePositions(){},updateLod(){},updateManualGround(){},applyVisibility(){},setHovered(){}}});
 return {globe,camera,C,selections};
}
// Completes the approach in a few frames, as the render loop would.
function land(globe,steps=4){
 const approach=globe.approach;if(!approach)return;
 for(let i=1;i<=steps;i++)globe.stepApproach(approach.startedAt+approach.duration*i/steps);
}

test('an operations cockpit returns along one centred orbit, can be interrupted, and respects reduced motion',()=>{
 const {globe,camera,C}=cameraHarness({selected:'a'}),item=globe.items.get('a');
 item.entity.kind='uam';globe.operationsView=true;globe.entityScene.sizeOf=()=>10;
 C.Math={toDegrees:x=>x*180/Math.PI,toRadians:x=>x*Math.PI/180};
 C.Cartesian3=class extends Cartesian3{
   static multiplyByScalar(v,n,out){return Object.assign(out,{x:v.x*n,y:v.y*n,z:v.z*n});}
 };
 camera.lookAtTransform=function(transform,offset){this.transform=transform;if(offset)this.position={...offset};};
 globe.viewer.scene.requestRender=()=>{};globe.keepAboveGround=()=>{};
 const end={x:0,y:-80,z:60};
 globe.leaveCabinForTracking(item,null,end,false);
 // A fractional start whose (start + duration) - start rounds below duration.
 const start=189.3057,ranges=[magnitude(camera.position)];
 globe.exteriorPullback.started=start;
 for(const dt of [100,400,700,849,850]){
   globe.stepExteriorPullback(start+dt);ranges.push(magnitude(camera.position));
   if(dt<850)assert.ok(globe.exteriorPullback);
 }
 assert.deepEqual(ranges,[...ranges].sort((a,b)=>a-b));assert.equal(ranges[0],11);assert.ok(Math.abs(ranges.at(-1)-100)<1e-10);
 assert.equal(globe.exteriorPullback,null);assert.equal(globe.tracking,true);
 globe.leaveCabinForTracking(item,null,end,false);globe.adjustFollowHeight(1);
 const held={...camera.position};assert.equal(globe.exteriorPullback,null);globe.stepExteriorPullback(start+4000);
 assert.deepEqual(camera.position,held);
 globe.leaveCabinForTracking(item,null,end,true);
 assert.deepEqual(camera.position,end);assert.equal(globe.exteriorPullback,null);
 item.model={ready:true,boundingSphere:{center:new Cartesian3(0,0,2),radius:8}};
 camera.frustum={fovy:Math.PI/3,aspectRatio:1};
 globe.leaveCabinForTracking(item,null,end,false);
 assert.ok(Math.abs(magnitude(camera.position)-20)<1e-10,'the body fits even when the anchor is below it');
});

test('optional terrain blends start only on a capable covered watch map and stop at the first live transition',()=>{
 const saved=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 try{
  for(const [cores,gb,handheld,lean,covered,expect] of [
    [16,8,false,false,true,1],[8,8,false,false,true,0],[16,4,false,false,true,0],
    [16,8,true,false,true,0],[32,8,false,true,true,0],[32,8,false,false,false,0]
  ]){
   Object.defineProperty(globalThis,'navigator',{configurable:true,value:{hardwareConcurrency:cores,deviceMemory:gb}});
   const {globe}=cameraHarness({tracking:false,selected:null});
   let began=0,finished=0;
   globe.viewer.scene.screenSpaceCameraController={};
   Object.assign(globe,{handheld,leanBudget:lean,covers:covered?1:0,sceneAtmosphere:{active:true},
    buildingProvider:'vworld_3d',globeTileRetention:{prepareOverview(){began++;},finishOverview(){finished++;}}});
   globe.setWatchNavigation(true);
   globe.setWatchNavigation(true);
   assert.equal(began,expect);
   globe.coverMap(-1);
   assert.equal(finished,1);
   globe.coverMap(1,true);
   assert.equal(finished,2);
   assert.equal(began,expect);
  }
 }finally{
  if(saved)Object.defineProperty(globalThis,'navigator',saved);
  else delete globalThis.navigator;
 }
});

test('the unselected watch map leaves zoom to the map, keeps a mouse one-to-one, gives a finger its flick and restores other modes',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});
 const ctrl={enableZoom:false,zoomEventTypes:[3],inertiaZoom:.7,inertiaSpin:.9,inertiaTranslate:.8,enableInputs:true};
 const prior={...ctrl};
 globe.viewer.scene.screenSpaceCameraController=ctrl;
 globe.viewer.scene.requestRender=()=>{};
 globe.setWatchNavigation(true);
 // The wheel and the pinch are the map's own on every map (touch_hand.js): the engine's zoom stays off here too.
 assert.equal(ctrl.enableZoom,false);assert.deepEqual(ctrl.zoomEventTypes,[3]);
 assert.equal(ctrl.inertiaSpin,0);
 // 2026-12-17, the owner on a phone: a finger's flick keeps some of its momentum; the next mouse press stops dead again.
 globe.touchHand=new TouchHand();
 globe.takeTouch({pointerType:'touch',pointerId:1,clientX:10,clientY:10});
 assert.equal(globe.fingers,true);
 assert.deepEqual([ctrl.inertiaSpin,ctrl.inertiaTranslate,ctrl.inertiaZoom],[TOUCH_FLICK_INERTIA,TOUCH_FLICK_INERTIA,0]);
 globe.liftTouch({pointerId:1});assert.equal(globe.touchHand.count,0);
 globe.takeTouch({pointerType:'mouse',pointerId:2,clientX:10,clientY:10});
 assert.equal(globe.fingers,false);assert.deepEqual([ctrl.inertiaSpin,ctrl.inertiaTranslate],[0,0]);
 globe.setManualCameraInertia(false);
 globe.beginCameraDrag({pointerType:'mouse',pointerId:4,button:0});
 assert.equal(globe.cameraDrag,null);
 globe.range=()=>1000;
 let target;
 globe.moveManualRange=(_,to)=>{target=to;};
 globe.queueWheelZoom({deltaY:-120,deltaMode:0});globe.applyWheelZoom(0);
 assert.ok(target>940&&target<1000,'one step starts the zoom without consuming the entire notch');
 globe.setWatchNavigation(false);
 assert.deepEqual(ctrl,prior);
});

test('two fingers zoom a map by the map\'s own hand: the span\'s change comes out over a few frames, and a camera somebody else has is owed nothing',()=>{
 const {globe,camera}=cameraHarness({selected:null,tracking:false});
 globe.setManualCameraInertia(false);globe.cameraGlide=new CameraGlide();
 globe.viewer.scene.requestRender=()=>{};globe.touchHand=new TouchHand();
 globe.viewer.scene.screenSpaceCameraController={enableInputs:true,enableZoom:false};
 globe.range=()=>camera.position.z;
 const start=camera.position.z;
 const touch=(id,x)=>({pointerType:'touch',pointerId:id,clientX:x,clientY:100,buttons:1,isPrimary:id===1});
 globe.takeTouch(touch(1,100));globe.takeTouch(touch(2,200));
 globe.applyTouchZoom(0);
 assert.equal(camera.position.z,start,'fingers that have not moved owe nothing');
 // The fingers spread to twice their span, the moves arriving in one bunch.
 globe.observeMapPointer(touch(1,50));globe.observeMapPointer(touch(2,250));
 const shown=[];
 for(let k=1;k<=150;k++){globe.applyTouchZoom(k*33);shown.push(camera.position.z);}
 assert.ok(shown[0]<start&&shown[0]>start*.96,'the first frame shows a little of it');
 assert.ok(shown[9]>start*.7,'and a third of a second later it is still on its way: the zoom is cushioned');
 assert.ok(shown.every((z,i)=>i===0||z<=shown[i-1]),'and it only ever comes closer');
 assert.ok(Math.abs(shown.at(-1)-start/2)<start*1e-6,'to half the distance for twice the span');
 // Lifted fingers leave what is owed to play out; a scripted move takes the camera and what was owed is dropped.
 globe.observeMapPointer(touch(2,450));globe.liftTouch({pointerId:1});globe.liftTouch({pointerId:2});
 assert.equal(globe.touchHand.zooming,true);
 const held=camera.position.z;
 globe.motion.moveTo(held,held*4);
 globe.applyTouchZoom(2000);
 assert.equal(camera.position.z,held);assert.equal(globe.touchHand.zooming,false);
 // A mouse or a wheel after the fingers: the view is the mouse's again.
 globe.takeTouch(touch(1,100));assert.equal(globe.fingers,true);
 globe.takeTouch({pointerType:'mouse',pointerId:7,clientX:0,clientY:0});
 assert.equal(globe.fingers,false);assert.equal(globe.touchHand.count,0);
});

test('the range slider and zoom buttons use the current scene zoom limit',()=>{
 const {globe}=cameraHarness();
 globe.range=()=>6e7;
 globe.viewer.scene.screenSpaceCameraController={maximumZoomDistance:4e8};
 globe.zoom(4);
 assert.equal(globe.motion.target,2.4e8);
 globe.setRange(8e8);
 assert.equal(globe.motion.target,4e8);
 globe.C.SceneMode={SCENE2D:2};
 globe.viewer.scene.mode=2;
 globe.setRange(8e8);
 assert.equal(globe.motion.target,6e7,'the flat map keeps its own maximum width');
});

test('operations wheel input is drawn once per frame and a reversal discards the pending direction',()=>{
 const {globe,camera}=cameraHarness({selected:null,tracking:false});
 globe.setManualCameraInertia(false);globe.cameraGlide=new CameraGlide();
 globe.viewer.scene.requestRender=()=>{};globe.viewer.canvas.clientHeight=900;
 let picks=0;globe.range=()=>{picks++;return camera.position.z;};
 const start=camera.position.z;
 globe.motion.moveTo(start,start*2);
 for(let i=0;i<30;i++)globe.queueWheelZoom({deltaY:-120,deltaMode:0});
 assert.equal(picks,0,'events share one range read on the frame that consumes them');
 assert.equal(globe.motion.active,false);
 globe.applyWheelZoom(0);
 const close=camera.position.z;
 assert.equal(picks,1);assert.ok(close<start && close>start*.99);
 globe.applyWheelZoom(16);
 assert.ok(camera.position.z<close,'a held distance settles after release');
 for(let t=32;t<=480;t+=16)globe.applyWheelZoom(t);
 assert.equal(globe.pendingWheelPixels,0);
 assert.ok(Math.abs(camera.position.z-start*Math.exp(-120*.00028))<1e-8);
 globe.queueWheelZoom({deltaY:-120,deltaMode:0});globe.queueWheelZoom({deltaY:1,deltaMode:2});
 for(let t=500;t<=980;t+=16)globe.applyWheelZoom(t);
 assert.ok(Math.abs(camera.position.z-start)<1e-8,'the reversed page delta cancels the first applied step');
 globe.queueWheelZoom({deltaY:-3,deltaMode:1});
 assert.equal(globe.pendingWheelPixels,-48);
 globe.motion.moveTo(start,200);
 globe.applyWheelZoom();
 assert.ok(Math.abs(camera.position.z-start)<1e-8,'a new scripted approach owns the next frame');
 assert.equal(globe.motion.target,200);
 globe.queueWheelZoom({deltaY:-3,deltaMode:1});
 globe.setManualCameraInertia(true);
 assert.equal(globe.pendingWheelPixels,0);
});

test('a wheel reverses on its very next frame and reduced motion consumes a single bounded step',()=>{
 const {globe,camera}=cameraHarness({selected:null,tracking:false});
 globe.cameraGlide=new CameraGlide();
 globe.viewer.scene.requestRender=()=>{};
 globe.range=()=>camera.position.z;
 globe.queueWheelZoom({deltaY:120});globe.applyWheelZoom(0);globe.applyWheelZoom(20);
 const before=camera.position.z;
 globe.queueWheelZoom({deltaY:-50});globe.applyWheelZoom(35);
 assert.ok(camera.position.z<before);
 globe.reducedMotion=true;
 globe.queueWheelZoom({deltaY:120});globe.applyWheelZoom(50);
 assert.equal(globe.pendingWheelPixels,0);
});

test('operations zoom buttons and slider set the visible range and respect the tracked vehicle size',()=>{
 const {globe,camera}=cameraHarness();
 globe.setManualCameraInertia(false);globe.cameraGlide=new CameraGlide();
 globe.range=()=>camera.position.z;globe.viewer.scene.requestRender=()=>{};
 globe.viewer.scene.screenSpaceCameraController={maximumZoomDistance:1500};
 globe.focusSize=65;globe.zoom(.9);assert.equal(camera.position.z,540);
 globe.setRange(20);assert.equal(camera.position.z,65);
 globe.zoom(100);assert.equal(camera.position.z,1500);
 assert.equal(globe.motion.active,false);
 globe.C.SceneMode={SCENE2D:2};globe.viewer.scene.mode=2;
 camera.frustum={right:500,left:-500,top:900,bottom:-900};
 globe.range=()=>1000;
 let move;camera.moveForward=delta=>{move=delta;};
 globe.setRange(800);assert.equal(move,360,'a portrait map changes width by the requested 200 m');
});

test('right click reopens tracked details without selecting or moving the camera',()=>{
 const {globe,camera}=cameraHarness(),opened=[];
 globe.pickEntity=()=>null;globe.onSelect=(entity,options)=>opened.push({entity,options});
 globe.handleRightClick({x:20,y:30});
 assert.equal(opened[0]?.entity.entity_id,'a');assert.equal(opened[0]?.options?.reopen,true);
 assert.equal(globe.selected,'a');assert.equal(globe.tracking,true);assert.equal(camera.lookAts,undefined);
 assert.equal(globe.approach,undefined);
});

test('right click inspects another object while keeping the tracked aircraft and live detail updates',()=>{
 const {globe,camera,selections}=cameraHarness();globe.pickEntity=()=> 's';
 globe.handleRightClick({x:20,y:30});
 assert.equal(selections.at(-1)?.entity_id,'s');assert.equal(globe.detailId,'s');
 assert.equal(globe.selected,'a');assert.equal(globe.tracking,true);assert.equal(camera.lookAts,undefined);
 globe.entityScene.replace=()=>{globe.items.get('s').entity={entity_id:'s',kind:'satellite',altitude_m:420000};};
 globe.replace({});assert.equal(selections.at(-1)?.altitude_m,420000);
 globe.focusDetail(true);assert.equal(globe.selected,'s');assert.ok(globe.approach);
});

test('empty right click without tracking does nothing and placement/editor tools retain priority',()=>{
 const {globe,selections}=cameraHarness({tracking:false});globe.pickEntity=()=>null;
 globe.handleRightClick({x:1,y:2});assert.equal(selections.length,0);
 globe.groundPick={};globe.pickEntity=()=> 'a';globe.handleRightClick({x:1,y:2});assert.equal(selections.length,0);
 globe.groundPick=null;let tools=0;globe.vertiportEditor={onContextMenu:()=>tools++};
 globe.viewer.scene.pick=()=>({id:'port'});globe.vertiportLayer={pickAt:()=>({id:'port'})};
 globe.handleRightClick({x:1,y:2});assert.equal(tools,1);assert.equal(selections.length,0);
});

test('removed inspected entity does not cancel camera tracking and normal selection clears inspection',()=>{
 const {globe,selections}=cameraHarness();globe.pickEntity=()=> 's';globe.handleRightClick({x:1,y:2});
 globe.entityScene.replace=()=>globe.items.delete('s');globe.replace({});
 assert.equal(globe.detailId,null);assert.equal(globe.tracking,true);assert.equal(selections.at(-1)?.entity_id,'a');
 globe.detailId='s';globe.select('a');assert.equal(globe.detailId,null);
});

test('removing a tracked aircraft keeps the separately inspected entity open',()=>{
 for(const drop of [false,true]){
  const {globe,selections}=cameraHarness();globe.pickEntity=()=> 's';globe.handleRightClick({x:1,y:2});
  globe.entityScene.replace=globe.entityScene.dropSource=()=>globe.items.delete('a');
  if(drop)globe.dropSource('scenario');else globe.replace({});
  assert.equal(globe.selected,null);assert.equal(globe.tracking,false);
  assert.equal(globe.detailId,'s');assert.equal(selections.at(-1)?.entity_id,'s');
 }
});

test('the approach starts from the pose the operator had and follows the moving object',()=>{
 const {globe,camera,C}=cameraHarness({tracking:false,selected:null});
 globe.select('a',{focus:true});
 assert.ok(globe.approach,'a pick starts an approach towards the object');
 assert.equal(camera.transform,C.Matrix4.IDENTITY,'the globe stays the frame until the approach lands');
 assert.equal(globe.tracking,false);assert.equal(globe.approaching,true);
 assert.deepEqual(camera.lastSetView,{x:0,y:0,z:600},'the first frame is where the camera already was');
 assert.deepEqual({...camera.lastOrientation.direction},{x:0,y:0,z:-1},'and looks where it looked: the object does not jump to the centre');
 globe.items.get('a').position.x=100;
 globe.stepApproach(globe.approach.duration/2);
 assert.ok(Math.abs(camera.lastSetView.x-100)<1e-9,'each frame is placed relative to the displayed position (heading 0: no east offset)');
 assert.equal(camera.lookAts,undefined,'no anchor while flying');
});
test('the approach lands anchored exactly at the framing on the latest displayed position',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 globe.select('a',{focus:true});
 const end={...globe.approach.end};
 globe.items.get('a').position.x=250;
 land(globe);
 assert.equal(globe.approach,null);assert.equal(globe.tracking,true);assert.equal(globe.approaching,false);
 assert.equal(camera.transform,'object');
 assert.deepEqual(camera.lastTarget,{x:250,y:0,z:0},'the anchor uses the displayed position at arrival');
 for(const axis of ['x','y','z'])assert.ok(Math.abs(camera.lastOffset[axis]-end[axis])<1e-9,'no snap: the anchor offset is the framing itself');
 for(const axis of ['x','y','z'])assert.ok(Math.abs(camera.lastSetView[axis]-(globe.items.get('a').position[axis]+end[axis]))<1e-9,'the last flown pose is the anchored pose');
 assert.ok(Math.abs(magnitude(camera.lastOffset)-600)<1e-9,'aircraft approach distance');
});
test('a cockpit departure climbs in place before moving to external framing',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 camera.positionWC={x:2,y:1,z:3};camera.position={x:2,y:1,z:3};
 globe.selected='a';globe.focus(true,0,{departure:true});
 assert.equal(globe.approach.departure,true);
 const start={...globe.approach.start};
 globe.stepApproach(globe.approach.duration*.16);
 const early=camera.lastSetView;
 assert.ok(Math.abs(early.x-start.x)<1e-9&&Math.abs(early.y-start.y)<1e-9,'no turn around the aircraft while clearing it');
 assert.ok(early.z>start.z,'the first movement is upward');
 land(globe,8);assert.equal(globe.tracking,true);
});
test('the distance closes monotonically and the view turns towards the object without ever turning away',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null,height:120000});
 camera.positionWC={x:-40000,y:0,z:120000};camera.position={x:-40000,y:0,z:120000};
 globe.select('a',{focus:true});
 let previousRange=Infinity,previousAngle=Infinity;
 for(let i=1;i<=30;i++){
  const approach=globe.approach;if(!approach)break;
  globe.stepApproach(approach.startedAt+approach.duration*i/30);
  const p=camera.lastSetView,range=magnitude(p);
  assert.ok(range<=previousRange+1e-6,'never backs away');previousRange=range;
  const d=camera.lastOrientation.direction,toTarget={x:-p.x,y:-p.y,z:-p.z};
  const angle=Math.acos(Math.min(1,(d.x*toTarget.x+d.y*toTarget.y+d.z*toTarget.z)/range));
  assert.ok(angle<=previousAngle+1e-9,'the object glides towards the centre');previousAngle=angle;
 }
 assert.ok(previousAngle<1e-9,'centred at the end');
 assert.ok(Math.abs(magnitude(camera.lastOffset)-600)<1e-9);
});
test('tracking frame and smooth zoom retain finite centered camera offset',()=>{
 let time=0;const {globe,camera}=cameraHarness({now:()=>time});
 globe.motion.moveTo(600,200);
 for(let i=0;i<120;i++){time+=16;globe.frame();assert.ok(Number.isFinite(camera.position.z));assert.ok(camera.position.z>=200);}
 assert.ok(camera.position.z<201);assert.deepEqual(camera.lastTarget,{x:0,y:0,z:0});assert.equal(globe.tracking,true);
});
test('picking the already orbited object toggles the orbit off instead of flying again',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});
 globe.select('a',{focus:true});land(globe);
 assert.equal(globe.tracking,true);
 globe.rideAskedAt-=1000;   // no second press of a double click
 globe.select('a',{focus:true});
 assert.equal(globe.approach,null);assert.equal(globe.tracking,false);
 assert.equal(globe.selected,'a','the detail selection is kept');
});
test('picking a different object moves the orbit centre to it',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 globe.select('a',{focus:true});land(globe);
 globe.select('s',{focus:true});
 assert.equal(globe.approach.id,'s');
 land(globe);
 assert.deepEqual(camera.lastTarget,{x:0,y:1000,z:0});
 assert.equal(globe.selected,'s');
});

test('picking something already close keeps that distance instead of standing back',()=>{
 // The camera is 1,166 m from the satellite, inside the 1,500 m framing it
 // would otherwise be given. Backing away from the thing just clicked reads as
 // the view running off, so the pick only brings it to the centre.
 const near=cameraHarness({tracking:false,selected:null});
 near.globe.select('s',{focus:true});
 assert.ok(Math.abs(magnitude(near.globe.approach.end)-Math.hypot(1000,600))<1e-9,
   'the distance the operator had');
 assert.ok(Math.abs(near.globe.focusRange-Math.hypot(1000,600))<1e-9,'and that is the framing now');
 // From further out it still closes in to the framing.
 const far=cameraHarness({tracking:false,selected:null});
 far.camera.positionWC={x:0,y:0,z:50000};
 far.globe.select('s',{focus:true});
 assert.ok(Math.abs(magnitude(far.globe.approach.end)-1500)<1e-9,'satellite approach distance');
});
test('clearing the selection releases the object and returns rotation to the globe',()=>{
 const {globe,camera,C}=cameraHarness({tracking:false,selected:null});
 globe.select('a',{focus:true});land(globe);
 globe.select(null,{focus:true});
 assert.equal(globe.tracking,false);
 assert.equal(camera.transform,C.Matrix4.IDENTITY);
});
test('an interrupted approach anchors on the picked object at the distance reached',()=>{
 let time=0;const {globe,camera,selections}=cameraHarness({tracking:false,selected:null,now:()=>time});
 globe.select('a',{focus:true});
 time=globe.approach.duration/2;globe.stepApproach(time);
 const reached=magnitude(camera.lastSetView);
 globe.settleApproach();
 assert.equal(globe.approach,null);assert.equal(globe.tracking,true);assert.equal(globe.approaching,false);
 assert.equal(camera.transform,'object');
 assert.ok(Math.abs(magnitude(camera.lastOffset)-reached)<1e-6,'the interrupted distance is kept, not reset');
 assert.equal(selections.at(-1).entity_id,'a','the panel learns that the orbit has settled');
});
test('a programmatic selection does not move the camera on its own',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});
 globe.select('a');
 assert.equal(globe.approach ?? null,null,'no approach is started');
 assert.equal(globe.tracking,false);
});
test('the approach keeps the operator view direction instead of snapping north',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null,heading:1.2,pitch:-Math.PI/2});
 globe.select('a',{focus:true});
 const end=globe.approach.end;
 assert.ok(end.x<0 && end.y<0,'heading 1.2 rad is kept: the camera stands south-west, looking north-east');
 assert.ok(Math.abs(end.z-Math.sin(1.4)*600)<1e-9,'a usable viewing angle, never a pure overhead dot');
});
test('a known model size sets the approach distance and keeps zoom outside the model',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});
 globe.entityScene.assets=new Map([['plane',{asset_id:'plane',size_m:37.5}]]);
 globe.items.get('a').assetId='plane';
 globe.select('a',{focus:true});
 assert.ok(Math.abs(magnitude(globe.approach.end)-300)<1e-9);
 land(globe);
 assert.equal(globe.focusSize,37.5,'the wheel floor keeps the camera outside the model');
});
test('a pick without orbit approaches and then releases the camera where it arrived',()=>{
 const {globe,camera,C}=cameraHarness({tracking:false,selected:'a'});
 globe.focus(false);
 assert.equal(globe.tracking,false);assert.equal(globe.approaching,false);assert.ok(globe.approach,'flying');
 land(globe);
 assert.equal(globe.tracking,false);assert.equal(camera.transform,C.Matrix4.IDENTITY);
});
test('a terrain clamp raises an orbiting camera without dropping the object anchor',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null,height:100,groundHeight:150});
 globe.select('a',{focus:true});land(globe);
 camera.position={x:10,y:20,z:300};
 const setViews=camera.setViews;
 globe.keepAboveGround();
 assert.equal(globe.tracking,true,'the object stays the rotation centre');
 assert.equal(camera.transform,'object');
 assert.deepEqual(camera.lastOffset,{x:10,y:20,z:370},'raised inside the object frame');
 assert.equal(camera.setViews,setViews,'the camera is not re-seated in world coordinates');
});
test('a terrain clamp without an orbit target still re-seats the free camera',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null,height:100,groundHeight:150});
 globe.keepAboveGround();
 assert.equal(camera.lastSetView.height,170);
});
test('north and top-down re-orient around the object while it is orbited',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null,heading:1.2,pitch:-.6});
 globe.select('a',{focus:true});land(globe);
 camera.positionWC={x:0,y:0,z:800};
 globe.orient(true);
 assert.equal(globe.tracking,true);
 assert.equal(camera.lastOffset.heading,0);
 assert.ok(Math.abs(camera.lastOffset.pitch+Math.PI/2)<1e-9);
 assert.equal(camera.lastOffset.range,800,'orienting does not change the distance');
});
test('home view releases the object and returns to the free camera',()=>{
 const {globe,camera,C}=cameraHarness({tracking:false,selected:null});
 C.Cartesian3=class extends Cartesian3 {static fromDegrees(){return {x:1,y:2,z:3};}};
 globe.select('a',{focus:true});land(globe);
 globe.reset(true);
 assert.equal(globe.tracking,false);
 assert.equal(camera.transform,C.Matrix4.IDENTITY);
});
test('an approach superseded by a newer pick never anchors on the abandoned object',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 globe.select('a',{focus:true});
 const first=globe.approach;
 globe.select('s',{focus:true});
 assert.notEqual(globe.approach,first);assert.equal(globe.approach.id,'s');
 land(globe);
 assert.equal(globe.tracking,true);
 assert.deepEqual(camera.lastTarget,{x:0,y:1000,z:0});
});
test('the render frame drives the approach and hands over to plain orbiting when it lands',()=>{
 let time=0;const {globe,camera}=cameraHarness({tracking:false,selected:null,now:()=>time});
 globe.select('a',{focus:true});
 const duration=globe.approach.duration;
 const originalNow=performance.now;performance.now=()=>time;
 try {
  for(time=16;time<duration+100;time+=16)globe.frame();
 } finally {performance.now=originalNow;}
 assert.equal(globe.approach,null);assert.equal(globe.tracking,true);
 assert.ok(Math.abs(magnitude(camera.lastOffset)-600)<1e-9);
 assert.deepEqual(camera.lastTarget,{x:0,y:0,z:0});
});

// Cesium loads tiles for wherever the camera is; its flight-preload camera is
// pointed at the landing view so the ground is ready when the approach ends.
test('the approach preloads the landing view and releases the preload when it lands',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 Object.getPrototypeOf(camera).canPreloadFlight=function(){return false;};
 const pre={position:{},direction:{},up:{},right:{},frustum:{clone(result){result.cloned=true;return result;},computeCullingVolume(){return 'volume';}},
   get positionWC(){return this.position;},get directionWC(){return this.direction;},get upWC(){return this.up;}};
 camera.frustum={clone(result){result.cloned=true;return result;}};
 globe.C.Cartesian3.cross=(a,b,r)=>Object.assign(r,{x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
 globe.viewer.scene.preloadFlightCamera=pre;globe.viewer.scene.preloadFlightCullingVolume=undefined;
 globe.select('a',{focus:true});
 assert.equal(globe.viewer.scene.preloadFlightCullingVolume,'volume','the landing view is being preloaded');
 const end=globe.approach.end;
 for(const axis of ['x','y','z'])assert.ok(Math.abs(pre.position[axis]-end[axis])<1e-9,'the preload camera sits at the landing position');
 assert.ok(Math.abs(Math.hypot(pre.direction.x,pre.direction.y,pre.direction.z)-1)<1e-9);
 assert.equal(camera.canPreloadFlight(),true,'the preload pass runs: this approach counts as a flight');
 land(globe);
 assert.equal(globe.viewer.scene.preloadFlightCullingVolume,undefined,'released on landing');
 assert.equal(camera.canPreloadFlight(),false,'the engine answer is restored afterwards');
 globe.select(null);globe.select('a',{focus:true});
 assert.equal(globe.viewer.scene.preloadFlightCullingVolume,'volume','a new approach preloads again');
 globe.select(null);
 assert.equal(globe.viewer.scene.preloadFlightCullingVolume,undefined,'released when the selection is cleared mid-approach');
 assert.equal(camera.canPreloadFlight(),false);
});
test('a scene without a preload camera is left alone',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});
 globe.select('a',{focus:true});land(globe);
 assert.equal(globe.tracking,true);
});
test('selected model preparation is bounded and never blocks camera input',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 let prepared=0;globe.entityScene.prepareFocus=item=>{prepared++;item.loading=true;return true;};
 globe.select('a',{focus:true});assert.equal(prepared,1);
 globe.stepApproach(200,{maxStep:50});assert.equal(globe.approach.progress,0);
 assert.deepEqual(camera.lastSetView,{x:0,y:0,z:600});
 globe.stepApproach(260,{maxStep:50});assert.equal(globe.approach.prepareUntil,0);
 globe.stepApproach(276,{maxStep:50});assert.ok(globe.approach.progress>0,'navigation resumes despite a still-loading model');
 globe.stopTracking();assert.equal(globe.approach,null);assert.equal(globe.approaching,false);
});
test('model readiness releases the preparation early and lost targets release all camera state',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});
 globe.entityScene.prepareFocus=item=>{item.loading=true;return true;};
 globe.select('a',{focus:true});globe.items.get('a').loading=false;
 globe.stepApproach(16,{maxStep:50});assert.ok(globe.approach.prepareUntil,'an empty model slot is not a completed load');
 globe.items.get('a').model={ready:true};
 globe.stepApproach(32,{maxStep:50});globe.stepApproach(48,{maxStep:50});assert.ok(globe.approach.progress>0);
 globe.items.delete('a');assert.equal(globe.stepApproach(64),false);
 assert.equal(globe.approaching,false);assert.equal(globe.approachDetail,0);
});
test('model preparation also allows its first GPU-ready frame, within the same bounded wait',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});
 const item=globe.items.get('a');item.model={ready:false};globe.entityScene.prepareFocus=()=>true;
 globe.select('a',{focus:true});globe.stepApproach(32,{maxStep:50});assert.ok(globe.approach.prepareUntil);
 item.model.ready=true;globe.stepApproach(48,{maxStep:50});assert.equal(globe.approach.prepareUntil,0);
 globe.stepApproach(64,{maxStep:50});assert.ok(globe.approach.progress>0);
});
test('a missed render cannot jump an approach to its end or corrupt the interrupted distance',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:'a',now:()=>20000});
 globe.focus(true,0);globe.stepApproach(16,{maxStep:50});
 globe.stepApproach(20000,{maxStep:50});assert.equal(globe.approach.elapsed,66);
 assert.ok(globe.approach.progress<.01,'animation, not entity/replay time, is bounded');
 const reached=magnitude(camera.lastSetView);globe.settleApproach();
 assert.ok(Math.abs(magnitude(camera.lastOffset)-reached)<1e-6);
});

test('terrain detail relaxes during the approach and is restored when it lands or is abandoned',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});
 globe.select('a',{focus:true});
 assert.equal(globe.approachDetail,2,'full detail on the first frame');
 globe.stepApproach(globe.approach.duration*.35);
 assert.ok(globe.approachDetail>4,'coarser through the fast middle');
 land(globe);
 assert.equal(globe.approachDetail,0,'released on landing');
 globe.select(null);globe.select('a',{focus:true});globe.stepApproach(globe.approach.duration*.35);
 globe.select(null);
 assert.equal(globe.approachDetail,0,'released when the approach is abandoned');
});
test('the frame applies the adaptive detail, or the approach middle when that is coarser',()=>{
 const {globe}=cameraHarness();
 const terrain=globe.viewer.scene.globe;
 globe.detail={value:2.5,observed:[],observe(pending,height,now){this.observed.push([pending,height]);}};
 globe.pendingTiles=120;globe.approachDetail=0;globe.lastDetail=-1e9; // performance.now() may still be under 200 ms in a fresh Node process
 globe.frame();
 assert.equal(terrain.maximumScreenSpaceError,2.5,'the adaptive level is what the globe renders with');
 assert.deepEqual(globe.detail.observed.at(-1),[120,50000],'fed the pending tile count and the view height');
 globe.approachDetail=9;globe.frame();
 assert.equal(terrain.maximumScreenSpaceError,9,'an approach in its coarse middle overrides');
});

test('the visible national map prioritizes the foreground only for manual navigation',()=>{
 const {globe,camera}=cameraHarness({height:500,tracking:false,selected:null});
 const scene=globe.viewer.scene;
 globe.detail=new TerrainDetail();
 const photo={show:true};
 globe.world=worldOf(globe,{photos:{layers:[photo],updateOverview(){},prepareForeground(){}}});
 globe.renderBudget={moving:true,update:()=>1};
 scene.fog={};
 const update=()=>{globe.lastSurface=-Infinity;globe.frame();};
 update();
 assert.equal(scene.globe.maximumScreenSpaceError,3.5);
 assert.equal(scene.globe.loadingDescendantLimit,8);
 assert.equal(scene.fog.screenSpaceErrorFactor,16);
 photo.show=false;
 update();
 assert.equal(scene.globe.maximumScreenSpaceError,4);
 assert.equal(scene.fog.screenSpaceErrorFactor,4);
 photo.show=true;
 camera._currentFlight={};
 update();
 assert.equal(scene.globe.loadingDescendantLimit,20);
 assert.equal(scene.fog.screenSpaceErrorFactor,4);
});
test('navigation defers GPU hover picks, resumes on idle, and never blocks armed editors',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});let picks=0,clears=0;
 globe.renderBudget={moving:true,update(){return this.moving?.85:1;}};
 globe.hoverPointer={x:10,y:10};globe.hoverDirty=true;
 globe.routeLayer={hovered:null,hover:()=>false,pick:()=>null};globe.vertiportLayer={hovered:null,setHovered:()=>false};
 globe.pickEntity=()=>null;globe.viewer.scene.pick=()=>{picks++;return null;};globe.onHover=()=>{clears++;};
 globe.frame();globe.frame();assert.equal(picks,0);assert.equal(clears,1);assert.equal(globe.hoverDirty,true);
 globe.renderBudget.moving=false;globe.lastHoverPick=-Infinity;globe.frame();assert.equal(picks,1);
 globe.renderBudget.moving=true;globe.routeEditor={};globe.hoverDirty=true;globe.lastHoverPick=-Infinity;
 globe.frame();assert.equal(picks,2,'route editing does not wait for the camera');
});
test('releasing a map drag never performs a hover pick until the operator points again',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});let picks=0,t=1000;
 const realNow=performance.now;performance.now=()=>t;
 try{
  globe.renderBudget={moving:false,update(){return 1;}};
  globe.routeLayer={hover:()=>false,pick:()=>null};globe.vertiportLayer={setHovered:()=>false};
  globe.viewer.scene.pick=()=>{picks++;return null;};globe.pickEntity=()=>null;
  globe.hoverPointer={x:10,y:10};globe.hoverDirty=true;
  globe.observeMapPointer({buttons:4,clientX:110,clientY:110});
  globe.frame();t+=3000;globe.frame();assert.equal(picks,0);
  globe.observeMapPointer({buttons:0,clientX:110,clientY:110});globe.frame();assert.equal(picks,0);
  globe.routeEditor={};globe.frame();assert.equal(picks,1,'editing can still inspect the drag endpoint');
  globe.routeEditor=null;globe.hoverDirty=true;t+=1000;
  globe.observeMapPointer({buttons:0,clientX:115,clientY:110});globe.frame();assert.equal(picks,1);
  t+=100;globe.observeMapPointer({buttons:0,clientX:115,clientY:110});globe.frame();
  assert.equal(picks,2,'duplicate mouse messages at the same pixel do not postpone an intentional hover');
 }finally{performance.now=realNow;}
});

test('a finger\'s turn of a followed aircraft is let down gently and a press takes it; a mouse, the free map and a pinch keep their own behavior',()=>{
 const {globe}=cameraHarness();
 globe.setManualCameraInertia(false);
 globe.viewer.scene.screenSpaceCameraController={enableInputs:true};
 globe.viewer.scene.screenSpaceCameraController._aggregator={reset(){},getLastMovement(){}};
 globe.C.CameraEventType={LEFT_DRAG:0,MIDDLE_DRAG:1,RIGHT_DRAG:2};
 globe.C.KeyboardEventModifier={};
 let stops=0;
 globe.cameraGlide={stopAtShown(){stops++;}};
 const touch={pointerType:'touch',pointerId:5,isPrimary:true,clientX:40,clientY:80,buttons:1};
 const start=(press=touch)=>{globe.beginCameraDrag(press);globe.observeMapPointer({...press,clientX:80});};
 // 2026-12-17, the owner: "마우스 처럼 좀 완충 되어 따라오게". The finger lifts: the turn it asked for and the view
 // has not yet shown plays out as the view slows to a stop (camera_glide.js TOUCH_ORBIT); nothing is cut.
 start();
 globe.endCameraDrag(5);
 assert.equal(stops,0);assert.equal(globe.orbitEasing,true);
 // The next press takes the view where it is.
 globe.takeTouch(touch);
 assert.equal(stops,1);assert.equal(globe.orbitEasing,false);
 // A mouse's release stays where it was last drawn.
 start({...touch,pointerType:'mouse',button:0});
 globe.endCameraDrag(5);
 assert.equal(stops,2);assert.ok(!globe.orbitEasing);
 start();
 globe.beginCameraDrag({...touch,pointerId:6,isPrimary:false});
 globe.endCameraDrag(5);
 globe.endCameraDrag(6);
 assert.equal(stops,2,'no reset while pinching');assert.ok(!globe.orbitEasing);
 globe.tracking=false;
 start();globe.endCameraDrag(5);
 assert.equal(stops,2,'no change to free map touch');assert.ok(!globe.orbitEasing);
 globe.flightAnchor={};
 start();globe.endCameraDrag(5);
 assert.equal(stops,2);assert.equal(globe.orbitEasing,true,'a manually flown aircraft also owns the orbit');
});

test('returning to the press point during a fleet orbit keeps the selection, a new tap still picks',()=>{
 for(const pointerType of ['mouse','touch']){
  const {globe}=cameraHarness();
  globe.operationsView=true;
  globe.setManualCameraInertia(true);
  let picks=0;
  globe.pickInteraction=()=>{picks++;return null;};
  globe.pickEntity=()=>null;
  globe.select=()=>{};
  const press={pointerType,pointerId:5,button:0,isPrimary:true,clientX:18,clientY:28,buttons:1};
  globe.beginCameraDrag(press);
  globe.observeMapPointer({...press,clientX:42});
  globe.observeMapPointer(press);
  globe.endCameraDrag(5);
  globe.handleClick({x:18,y:28});
  assert.equal(picks,0,'an orbit which ends over the start is still a drag');
  globe.beginCameraDrag(press);
  globe.observeMapPointer({...press,clientX:19});
  globe.endCameraDrag(5);
  globe.handleClick({x:19,y:28});
  assert.equal(picks,1,'a slightly moving finger can still tap');
 }
});

test('only the mouse that moved the operations camera can discard its queued drag',()=>{
 const {globe,C}=cameraHarness();
 const previous={startPosition:{x:4,y:8},endPosition:{x:24,y:18}};
 C.CameraEventType={LEFT_DRAG:0,MIDDLE_DRAG:1,RIGHT_DRAG:2};
 C.KeyboardEventModifier={SHIFT:0,CTRL:1,ALT:2};
 C.Cartesian2={clone:(from,to)=>Object.assign(to,from)};
 let queued=true,stops=0;
 globe.cameraGlide={stopAtShown(){stops++;}};
 globe.viewer.scene.screenSpaceCameraController={_aggregator:{
   reset(){queued=false;},
   getLastMovement:(type,modifier)=>type===C.CameraEventType.LEFT_DRAG && modifier===C.KeyboardEventModifier.CTRL ? previous : undefined,
 }};
 const press=()=>{globe.cameraDrag={pointerId:1,x:100,y:200,moved:false};};
 const move=(pointerId,x,buttons)=>globe.observeMapPointer({pointerId,clientX:x,clientY:200,buttons});
 press();move(1,100,1);globe.endCameraDrag(1);
 assert.equal(stops,0,'a stationary click leaves ongoing motion alone');
 press();move(1,120,1);globe.endCameraDrag(7);
 assert.equal(stops,0,'another pointer cannot release the mouse');
 move(1,120,0);
 assert.equal(stops,1,'a move with no buttons also recovers a missed release');
 assert.equal(queued,false);
 assert.deepEqual(previous.startPosition,previous.endPosition);
 assert.equal(globe.pointerDragged,true,'hover waits until the pointer moves again');
 globe.endCameraDrag();
 assert.equal(stops,1,'the subsequent capture-loss notification is harmless');
 press();move(1,120,1);globe.setManualCameraInertia(true);globe.endCameraDrag(1);
 assert.equal(stops,1,'switching workspaces drops the gesture');
});
test('turning changes the building streaming focus without lifting the whole city',()=>{
 const {globe}=cameraHarness({tracking:false});
 const at={cameraLongitude:127.041,cameraLatitude:37.537};
 const north=globe.buildingAnchor({...at,longitude:127.041,latitude:37.558});
 const east=globe.buildingAnchor({...at,longitude:127.062,latitude:37.537});
 assert.deepEqual(north,east);
 assert.deepEqual(north,{longitude:127.041,latitude:37.537});
 assert.deepEqual(globe.buildingAnchor({longitude:129.,latitude:35.}),{longitude:129.,latitude:35.});
 assert.notDeepEqual(globe.buildingAnchor({...at,cameraLongitude:129.}),north);
});

test('water, road lights, windows and skyline sample the final rendered camera on every frame',()=>{
 const {globe,camera}=cameraHarness({tracking:false});
 const calls=[];
 const capture=name=>calls.push([name,camera.positionWC.x,camera.heading]);
 globe.lastSurface=Infinity;
 globe.glideCamera=()=>{camera.positionWC.x+=3;camera.heading+=.125;};
 globe.vworld3dFocus={setCityLight:()=>capture('windows')};
 globe.world=worldOf(globe,{water:{update:()=>capture('water')},streets:{realistic:true,level:1,update:()=>capture('street')},skyline:{update:()=>capture('skyline')}});
 globe.frame();
 globe.frame();
 assert.deepEqual(calls,[1,2].flatMap(i=>['water','street','windows','skyline'].map(k=>[k,3*i,.125*i])));
});

test('prediction requests are not quantized by the unrelated terrain surface timer',()=>{
 const {globe}=cameraHarness();let requests=0;
 globe.lastSurface=performance.now();globe.trajectory.update=()=>requests++;
 globe.frame();assert.equal(requests,1,'the prediction layer owns its rate limit even between surface scans');
});

test('a still pointer over something hovered is rechecked slowly; a moved pointer is picked at once',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});let picks=0,t=1000;
 const realNow=performance.now;performance.now=()=>t;
 try{
  globe.renderBudget={moving:false,update(){return 1;}};
  globe.hoverPointer={x:10,y:10};globe.hoverDirty=true;
  globe.routeLayer={hovered:null,hover:()=>false};globe.vertiportLayer={hovered:null,setHovered:()=>false};
  globe.viewer.scene.pick=()=>{picks++;return {id:'flight'};};
  globe.pickEntity=()=>null;globe.flightLayer={pick:()=>({plan:{}})};
  globe.frame();assert.equal(picks,1,'a pointer that moved is answered');
  for(t=1030;t<1300;t+=30)globe.frame();
  assert.equal(picks,1,'a pointer that stays where it is does not read the GPU back twelve times a second');
  t=1500;globe.frame();assert.equal(picks,2,'what is under a still pointer can move, so it is rechecked a few times a second');
  t=1600;globe.hoverDirty=true;globe.frame();assert.equal(picks,3,'a moved pointer is answered within a frame or two');
  t=1650;globe.hoverDirty=true;globe.frame();assert.equal(picks,3,'but never faster than the old 80 ms');
 } finally {performance.now=realNow;}
});

test('single-flight hover is rechecked under a stationary pointer and clears on leave',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});let hit=true,picks=0;
 globe.hoverPointer={x:10,y:10};globe.hoverDirty=true;
 globe.routeLayer={hovered:null,hover:()=>false};globe.vertiportLayer={hovered:null,setHovered:()=>false};
 globe.viewer.scene.pick=()=>{picks++;return {id:'flight'};};
 globe.pickEntity=()=>null;globe.flightLayer={pick:()=>hit?{plan:{}}:null};
 globe.frame();assert.equal(globe.viewer.canvas.style.cursor,'pointer');
 hit=false;globe.lastHoverPick=-Infinity;globe.frame();
 assert.equal(picks,2);assert.equal(globe.viewer.canvas.style.cursor,'');
 globe.hoverFlight=true;globe.clearHover();assert.equal(globe.hoverFlight,false);
});

test('flat ground swaps the terrain for the ellipsoid, hides buildings through the terrain gate, and restores on demand',()=>{
 const {globe}=cameraHarness();
 const worldTerrain={world:true};const flats=[];
 globe.C.EllipsoidTerrainProvider=class{constructor(){this.flat=true;}};
 globe.viewer.terrainProvider=worldTerrain;globe.viewer.scene.requestRender=()=>{};
 globe.terrain={ready:true,tileError:false,update(){},setTilesLoading(){}};globe.terrainFlat=false;globe.savedTerrainProvider=null;globe.onTerrainFlat=flat=>flats.push(flat);
 const gates=[];globe.surface={anchor:{},update(){throw Error('global tile-load readiness must not gate a city');}};
 globe.buildings.setSurfaceReady=ready=>gates.push(ready);
 globe.setTerrainEnabled(false);
 assert.equal(globe.viewer.terrainProvider.flat,true);assert.deepEqual(flats,[true],'reported flat');assert.equal(globe.surface.anchor,null);
 globe.lastSurface=-1e9;globe.frame();
 assert.equal(gates.at(-1),false,'buildings are gated off while the ground is flat: their bases are baked to World Terrain');
 globe.setTerrainEnabled(false);assert.deepEqual(flats,[true],'idempotent');
 globe.setTerrainEnabled(true);
 assert.equal(globe.viewer.terrainProvider,worldTerrain,'the World Terrain provider is restored, not recreated');assert.equal(flats.at(-1),false,'reported back on');
 globe.lastSurface=-1e9;globe.frame();assert.equal(gates.at(-1),true);
 globe.terrain.tileError=true;globe.viewer.scene.globe.tilesLoaded=false;
 globe.lastSurface=-1e9;globe.frame();assert.equal(gates.at(-1),true,'one distant failed tile must not hide valid local buildings');
});

// The markers that are drawn at a size on the ground need to know how much
// ground a pixel covers, and only the camera can answer that.
test('how much ground one pixel covers is measured from the camera and handed to the network',()=>{
 const {globe,camera}=cameraHarness();
 const asked=[];
 camera.frustum={getPixelDimensions:(width,height,distance,ratio,result)=>Object.assign(result,{x:distance/width,y:distance/height})};
 globe.viewer.canvas={style:{},clientWidth:1000,clientHeight:500};
 globe.viewer.scene.requestRender=()=>{};
 globe.routeLayer={setPixelScale:value=>{asked.push(value);return true;}};
 globe.pixelScratch={};
 globe.updateGroundScale();
 assert.equal(asked.at(-1),1.2,'600 m away over a 500 px view: 1.2 m to the pixel');
 camera.positionWC.z=6000;
 globe.updateGroundScale();
 assert.equal(asked.at(-1),12,'ten times as far away is ten times as much ground per pixel');
 globe.entryActive=true;
 globe.updateGroundScale();
 assert.equal(asked.length,2,'the arrival owns the camera: nothing is re-sized under it');
 globe.entryActive=false;
 camera.frustum=null;
 globe.updateGroundScale();
 assert.equal(asked.at(-1),0,'no frustum to ask, so nothing is measured; the layer keeps the size it had');
});

test('tracked camera spring smooths anchor only and resets on epoch changes',()=>{
 const {globe}=cameraHarness();globe.entityScene.samples={epoch:1,stateTime:100};
 const target={x:0,y:0,z:0};globe.springTarget(target,'a',0,100);
 target.x=10;const smoothed=globe.springTarget(target,'a',16,100);
 assert.ok(smoothed.x>0&&smoothed.x<10);assert.equal(target.x,10);
 globe.entityScene.samples.epoch=2;
 assert.equal(globe.springTarget(target,'a',32,100).x,10);
 globe.stopTracking();assert.equal(globe.trackingAnchor,null);
});

test('render tracking preserves the operator orbit while cushioning target jitter',t=>{
 let now=1000;t.mock.method(performance,'now',()=>now);
 const {globe,camera}=cameraHarness();camera.position={x:40,y:-60,z:80};
 globe.frame();globe.items.get('a').position.x=10;now=1016;globe.frame();
 assert.ok(camera.lastTarget.x>0&&camera.lastTarget.x<10);
 assert.deepEqual(camera.lastOffset,{x:40,y:-60,z:80});
 globe.entityScene.samples={epoch:3,stateTime:20};now=1032;globe.frame();
 assert.equal(camera.lastTarget.x,10);
});
test('single flight follow uses the same damped anchor and releases it cleanly',t=>{
 let frameNow=1000;t.mock.method(performance,'now',()=>frameNow);
 const {globe,camera,C}=cameraHarness({tracking:false,selected:null});
 globe.C={...C,Cartesian3:class extends Cartesian3{static fromDegrees(x,y,z){return {x,y,z};}},
  Matrix4:{...C.Matrix4,IDENTITY:C.Matrix4.IDENTITY,equals:(a,b)=>a===b},Math:{toRadians:d=>d*Math.PI/180}};
 globe.viewer.scene.requestRender=()=>{};
 const sample={position:{longitude:10,latitude:0,altitude_m:0},time_s:100};
 globe.followFlight(sample,{now:1000});assert.equal(globe.flightAnchor.x,10);
 // Feed a deterministic frame interval without a wall-clock sleep.
 sample.position.longitude=20;sample.time_s=101;
 globe.followFlight(sample,{now:1016});assert.ok(globe.flightAnchor.x>10&&globe.flightAnchor.x<20);
 for(frameNow=1032;frameNow<2500;frameNow+=16)globe.frame();
 assert.ok(Math.abs(globe.flightAnchor.x-20)<.001,'paused follow converges without more telemetry callbacks');
 sample.position.longitude=25;globe.followFlight(sample,{now:2510,reset:true});assert.equal(globe.flightAnchor.x,25);
 sample.time_s=0;sample.position.longitude=30;globe.followFlight(sample,{now:2526});assert.equal(globe.flightAnchor.x,30);
 globe.releaseFlight();assert.equal(globe.flightAnchor,null);assert.equal(globe.trackingAnchor,null);
});

test('arm distance is independent of lag to the aircraft',()=>{
 const {globe,camera}=cameraHarness();globe.trackingAnchor={x:0,y:0,z:0};
 camera.position={x:0,y:0,z:600};globe.items.get('a').position={x:100,y:0,z:0};
 assert.equal(globe.range(),600);
});

test('normal hover separates deck, aircraft and single flight without highlighting both',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});let picked={id:'deck'},entity=null,flight=null,portHover,aircraftHover;
 globe.hoverPointer={x:10,y:10};globe.hoverDirty=true;
 globe.routeLayer={hovered:null,hover:()=>false};
 globe.vertiportLayer={hovered:null,pick:p=>p?.id==='deck'?{id:'VP1'}:null,setHovered:id=>{portHover=id;return false;}};
 globe.viewer.scene.pick=()=>picked;
 let near=null;globe.pickInteraction=(_p,p)=>near??p;
 globe.pickEntity=()=>entity;
 globe.entityScene.setHovered=id=>{aircraftHover=id;};
 globe.flightLayer={pick:()=>flight};
 globe.onHover=()=>{};
 globe.frame();assert.equal(portHover,'VP1');assert.equal(aircraftHover,null);assert.equal(globe.viewer.canvas.style.cursor,'pointer');
 picked={id:'plane'};entity='UAM1';globe.items.set('UAM1',{entity:{}});globe.lastHoverPick=-Infinity;globe.hoverDirty=true;
 globe.frame();assert.equal(aircraftHover,'UAM1');assert.equal(portHover,null);
 // On the deck, but within reach of an aircraft: a press takes the aircraft, so it is what lights up.
 picked={id:'deck'};near={id:'plane'};globe.lastHoverPick=-Infinity;globe.hoverDirty=true;
 globe.frame();assert.equal(aircraftHover,'UAM1');assert.equal(portHover,null);near=null;
 entity=null;flight={};globe.lastHoverPick=-Infinity;globe.hoverDirty=true;globe.frame();assert.equal(portHover,null);
 flight=null;picked=null;globe.lastHoverPick=-Infinity;globe.hoverDirty=true;globe.frame();assert.equal(portHover,null);assert.equal(globe.viewer.canvas.style.cursor,'');
});

test('tracking stays near screen centre through acceleration, braking and speed changes',()=>{
 const {globe}=cameraHarness();const range=50,target={x:0,y:0,z:0};
 globe.springTarget(target,'a',0,range);
 let maxError=0;
 for(let i=1;i<=360;i++){
  if(i<120)target.x+=i*.05;else if(i<240)target.x+=12;
  const anchor=globe.springTarget(target,'a',i*1000/60,range);
  maxError=Math.max(maxError,Cartesian3.distance(anchor,target));
 }
 assert.ok(maxError<=range*.003+1e-8,`lag ${maxError}m must be below 0.3% of viewing distance`);
});

test('small position vibration is still damped inside the centre-lock tolerance',()=>{
 const {globe}=cameraHarness();let input=0,output=0;
 globe.springTarget({x:0,y:0,z:0},'a',0,100);
 for(let i=1;i<=240;i++){
  const x=.05*Math.sin(2*Math.PI*8*i/60),anchor=globe.springTarget({x,y:0,z:0},'a',i*1000/60,100);
  if(i>60){input+=x*x;output+=anchor.x*anchor.x;}
 }
 assert.ok(Math.sqrt(output/input)<.1);
});

test('one frame, one time: what is drawn, the tracked anchor, its spring and the scan all stand at the frame time',async t=>{
  const {DisplaySamples}=await import('../../../visualization/web/display_samples.js');
  const {FrameClock}=await import('../../../visualization/web/frame_clock.js');
  let raw=0,vsync=0;t.mock.method(performance,'now',()=>raw);
  const {globe,camera}=cameraHarness();camera.position={x:40,y:-60,z:80};
  const samples=new DisplaySamples(),seen={updatePositions:[],refresh:[],spring:[],lod:[],begin:[]};
  const uam=s=>({entity_id:'a',kind:'uam',source:'scenario',quality:'valid',continuity_id:0,orientation_source:'ground_track',heading_deg:90,
    position_ecef_m:[55*s,0,0],velocity_ecef_mps:[55,0,0]});
  const beginFrame=samples.beginFrame.bind(samples);samples.beginFrame=time=>{seen.begin.push(time);return beginFrame(time);};
  globe.entityScene={...globe.entityScene,samples,
    updatePositions(now){seen.updatePositions.push(now);seen.drawn=[...samples.position('a',now)];},
    refreshPosition(item,now){seen.refresh.push(now);const p=samples.position('a',now);item.position={x:p[0],y:p[1],z:p[2]};seen.tracked=[p[0],p[1],p[2]];},
    updateLod(_id,now){seen.lod.push(now);}};
  const springTarget=globe.springTarget.bind(globe);
  globe.springTarget=(target,key,now,...rest)=>{seen.spring.push(now);return springTarget(target,key,now,...rest);};
  globe.frameClock=new FrameClock({stamp:()=>vsync});
  let packet=0;
  for(let k=0;k<96;k++){
    vsync=1000+k*31.25;
    while(packet*125<=vsync+2){samples.replace({sequence:packet+1,state_time:packet,clock_rate:8,entities:[uam(packet)]},packet*125);packet++;}
    raw=vsync+.4;globe.frameShown=globe.frameClock.read(raw);   // as the initializeFrame wrapper reads it
    raw=vsync+(k%2?7.5:3);globe.lastLod=-Infinity;globe.frame();    // preRender, 3 or 7.5 ms into the frame
    assert.equal(seen.begin.at(-1),vsync,'the display cursor steps once, at the frame time');
    assert.equal(seen.refresh.at(-1),vsync);assert.equal(seen.spring.at(-1),vsync);assert.equal(seen.lod.at(-1),vsync);
    assert.equal(seen.updatePositions.at(-1),raw,'the entity pass keeps the moment it runs for its own throttles');
    assert.deepEqual(seen.drawn,seen.tracked,'yet the model is drawn where the camera anchors: both read the frame time');
    assert.equal(samples.renderTime('a'),samples.playback.time);
  }
  assert.equal(globe.frameShown,null,'a frame time is used by one frame only');
  // A frame drawn without a beginning of its own reads the clock itself instead of reusing the last one.
  vsync+=31.25;raw=vsync+5;globe.frame();assert.equal(seen.begin.at(-1),vsync);
});

test('an ordinary hover asks the GPU without waiting and shows the answer at the next frame; editors keep this frame\'s answer',async()=>{
 const {globe}=cameraHarness({tracking:false,selected:null});let syncPicks=0;const asks=[],hovered=[],cards=[];
 const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
 globe.renderBudget={moving:false,update(){return 1;}};
 globe.hoverPointer={x:10,y:10};globe.hoverDirty=true;
 globe.routeLayer={hovered:null,hover:()=>false,pick:()=>null};globe.vertiportLayer={hovered:null,setHovered:()=>false,pick:()=>null};
 globe.items.set('UAM1',{entity:{entity_id:'UAM1'}});
 globe.viewer.scene.pick=()=>{syncPicks++;return {id:'UAM1'};};
 globe.viewer.scene.pickAsync=pointer=>new Promise(resolve=>asks.push({pointer:{...pointer},resolve}));
 globe.pickInteraction=(_p,picked)=>picked;globe.pickEntity=(_p,picked)=>picked?.id??null;
 globe.entityScene.setHovered=id=>hovered.push(id);globe.onHover=entity=>cards.push(entity?.entity_id??null);
 globe.frame();
 assert.equal(asks.length,1);assert.deepEqual(asks[0].pointer,{x:10,y:10});
 assert.equal(syncPicks,0,'no blocking read in the frame');assert.equal(hovered.length,0,'nothing is shown before the answer');
 globe.lastHoverPick=-Infinity;globe.hoverDirty=true;globe.frame();assert.equal(asks.length,1,'one question in flight at a time');
 asks[0].resolve({id:'UAM1'});await settle();
 assert.equal(hovered.length,0,'not inside the render that answered: what showing it leads to may read the GPU again');
 globe.frame();
 assert.deepEqual(hovered,['UAM1']);assert.deepEqual(cards,['UAM1']);assert.equal(globe.viewer.canvas.style.cursor,'pointer');
 // A pointer that moved before its answer came is asked about again, not shown a stale answer.
 globe.lastHoverPick=-Infinity;globe.hoverDirty=true;globe.frame();assert.equal(asks.length,2);
 globe.hoverPointer={x:40,y:10};asks[1].resolve({id:'UAM1'});await settle();globe.frame();
 assert.deepEqual(hovered,['UAM1']);assert.equal(globe.hoverDirty,true);
 // An answer arriving after the view began to move is dropped too.
 globe.lastHoverPick=-Infinity;globe.frame();assert.equal(asks.length,3);
 globe.renderBudget.moving=true;globe.frame();asks[2].resolve({id:'UAM1'});await settle();globe.frame();
 assert.deepEqual(hovered,['UAM1',null],'the view moving clears the hover and the late answer is not shown');
 // Armed editors keep the answer of the same frame.
 globe.renderBudget.moving=false;globe.routeEditor={};globe.lastHoverPick=-Infinity;globe.hoverDirty=true;globe.frame();
 assert.equal(syncPicks,1);assert.equal(asks.length,3);assert.equal(hovered.at(-1),'UAM1');
 // A question that is never answered is given up after a second.
 globe.routeEditor=null;let t=performance.now();const realNow=performance.now;performance.now=()=>t;
 try{
  globe.lastHoverPick=-Infinity;globe.hoverDirty=true;globe.frame();assert.equal(asks.length,4);
  t+=500;globe.lastHoverPick=-Infinity;globe.hoverDirty=true;globe.frame();assert.equal(asks.length,4);
  t+=600;globe.lastHoverPick=-Infinity;globe.hoverDirty=true;globe.frame();assert.equal(asks.length,5);
  asks[3].resolve({id:'UAM1'});asks[4].resolve(undefined);await settle();globe.frame();
  assert.equal(hovered.at(-1),null,'only the answer to the question still open is shown');
 }finally{performance.now=realNow;}
});

test('no hover question right after a press or in a frame that has built a part of a deck, and neither puts it off for long',()=>{
 const {globe}=cameraHarness({tracking:false,selected:null}),asked=[],realNow=performance.now;let now=1000;
 performance.now=()=>now;
 try{
  globe.renderBudget={moving:false,update(){return 1;}};
  globe.routeLayer={hovered:null,hover:()=>false,pick:()=>null};globe.vertiportLayer={hovered:null,setHovered:()=>false,pick:()=>null};
  const state=globe.viewer.scene.frameState={frameNumber:10};
  globe.viewer.scene.pickAsync=()=>{asked.push(now);return new Promise(()=>{});};
  const frame=(at,built=false)=>{
   now=at;if(built)globe.vertiportLayer.lastDeckFrame=state.frameNumber;   // before the engine counts the frame
   state.frameNumber++;Object.assign(globe,{hoverAsk:null,hoverPointer:{x:10,y:10},hoverDirty:true,lastHoverPick:-Infinity});globe.frame();
  };
  globe.takeTouch({pointerType:'mouse'});globe.hoverMovedAt=1100;   // pressed, let go and moved a little
  frame(1200);frame(1290);assert.deepEqual(asked,[]);
  frame(1310);assert.deepEqual(asked,[1310]);
  globe.hoverMovedAt=2000;
  frame(2090,true);frame(2120);assert.deepEqual(asked,[1310,2120],'the frame after asks');
  globe.hoverMovedAt=3000;
  frame(3300,true);frame(3410,true);assert.deepEqual(asked,[1310,2120,3410],'while deck after deck is built the pointer still gets its answer');
  // An armed editor is answered at once.
  globe.routeEditor={};globe.viewer.scene.pick=()=>{asked.push('now');return null;};globe.pickInteraction=(_p,picked)=>picked;globe.pickEntity=()=>null;
  globe.takeTouch({pointerType:'mouse'});frame(3420,true);assert.equal(asked.at(-1),'now');
 }finally{performance.now=realNow;}
});

test('a replay sample handed over between frames neither moves nor snaps the follow arm',async t=>{
  const {FrameClock}=await import('../../../visualization/web/frame_clock.js');
  let raw=0,vsync=0;t.mock.method(performance,'now',()=>raw);
  const {globe,C}=cameraHarness({tracking:false,selected:null});
  globe.C={...C,Cartesian3:class extends Cartesian3{static fromDegrees(x,y,z){return {x,y,z};}},
    Matrix4:{...C.Matrix4,IDENTITY:C.Matrix4.IDENTITY,equals:(a,b)=>a===b},Math:{toRadians:d=>d*Math.PI/180}};
  globe.viewer.scene.requestRender=()=>{};
  globe.frameClock=new FrameClock({stamp:()=>vsync});
  const sample={position:{longitude:0,latitude:0,altitude_m:0},time_s:100};
  const frame=k=>{vsync=1000+k*31.25;raw=vsync+.4;globe.frameShown=globe.frameClock.read(raw);raw=vsync+6;globe.frame();};
  frame(0);globe.followFlight(sample,{reset:true});
  const anchors=[];
  for(let k=1;k<40;k++){
    // The replay's own timer hands over the next sample after the next vsync but before that frame runs.
    sample.position={...sample.position,longitude:k*.4};sample.time_s=100+k*.05;
    raw=1000+k*31.25+3;const before={...globe.flightAnchor};globe.followFlight(sample);
    assert.deepEqual({...globe.flightAnchor},before,'between frames the arm stays where the last frame left it');
    frame(k);anchors.push(globe.flightAnchor.x);
  }
  const steps=anchors.slice(1).map((x,i)=>x-anchors[i]);
  assert.ok(steps.slice(10).every(step=>Math.abs(step-.4)<.02),`the arm moves evenly with the frames: ${steps.slice(10).map(s=>s.toFixed(3))}`);
  assert.ok(anchors.every(x=>x<=40),'never ahead of the aircraft');
});

test('opening the operations map hands the first visible frame to Seoul, without interpolating from the globe',()=>{
 const {globe,camera,C}=cameraHarness({height:14500000,tracking:false,selected:null});
 C.Cartesian3=class extends Cartesian3 {static fromDegrees(longitude,latitude,height){return {longitude,latitude,height};}};
 const glide=globe.cameraGlide=new CameraGlide();
 glide.shown=glide.middle=glide.goal={};
 const detail=globe.detail=new TerrainDetail();detail.navigationWeight(true,90);
 let reset=0;
 globe.renderBudget={snap:()=>reset++};
 globe.pendingWheelPixels=580;
 globe.reset(true);
 assert.ok(camera.lastSetView.height>9000&&camera.lastSetView.height<40000&&camera.lastSetView.latitude<37.4,'low, and from the south');
 assert.ok(camera.lastOrientation.pitch>-Math.PI/4&&camera.lastOrientation.pitch<0,'at a slant');
 assert.equal(glide.shown,null,'the old globe view cannot pull the camera back');
 assert.equal(detail.navigationWeight(false,100),0);
 assert.equal(globe.pendingWheelPixels,0);
 assert.equal(reset,1,'an instant reset starts at full resolution');
});

for(const monitor_replay of [true,undefined])test(`a distant pick of a ${monitor_replay?'watched':'simulated'} day holds the old view, then anchors once at the latest position`,()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 globe.operationsView=true;globe.entityScene.sizeOf=()=>12;
 camera.positionWC.z=700000;
 const item=globe.items.get('a');
 item.entity={kind:'uam',entity_id:'a',source:'scenario',monitor_replay,heading_deg:35};item.assetId='airtaxi';
 let loading=false;
 globe.entityScene.prepareFocus=()=>{loading=true;return true;};
 globe.select('a',{focus:true});
 assert.ok(loading);
 const phases=[];
 globe.onDestinationPreparation=s=>phases.push(s.phase);
 assert.equal(globe.approach.cut,true);
 globe.stepApproach(200,{maxStep:50});
 assert.equal(camera.setViews,undefined);assert.equal(camera.lookAts,undefined);
 item.position.x=52;
 globe.stepApproach(701,{maxStep:50});
 assert.equal(camera.lookAts,1);assert.equal(camera.lastTarget.x,52);
 assert.equal(globe.tracking,true);assert.equal(globe.approach,null);
 assert.deepEqual(phases,['ready']);
 assert.ok(globe.minimumRange()<10);
 camera.positionWC.z=110;
 globe.focus(true,800);
 assert.ok(!globe.approach.cut);
});
test('a nearby monitor pick softens the sound before the first selection callback, without a cut',t=>{
 t.mock.method(performance,'now',()=>5000);
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 globe.operationsView=true;globe.entityScene.sizeOf=()=>12;
 camera.positionWC.z=100;
 globe.items.get('a').entity={kind:'uam',entity_id:'a',source:'scenario',monitor_replay:true,heading_deg:35};
 let volume;
 globe.refreshDetails=()=>{volume=globe.viewSoundGain(5000);};
 globe.select('a',{focus:true});
 assert.equal(volume,0);
 assert.ok(!globe.heldPicture&&!globe.approach.cut);
 assert.equal(globe.viewSoundGain(5550),.5);
 assert.equal(globe.viewSoundGain(6100),1);
});
test('home and another region are a cut under a held picture, not a flight; the first view of all needs none',()=>{
 const {globe,camera,C}=cameraHarness();
 C.Cartesian3=class extends Cartesian3 {static fromDegrees(){return {x:1,y:2,z:3};}};
 const held=[];globe.holdPicture=(_c,options)=>{held.push(options);globe.heldPicture={};return true;};
 globe.reset(true);
 assert.equal(camera.setViews,1);assert.equal(held.length,0);
 globe.reset();
 assert.equal(camera.setViews,2,'there at once');
 assert.equal(globe.approach??null,null,'nothing flies');
 assert.equal(held.length,1);assert.equal(held[0].fadeMs,400);assert.equal(held[0].report,false,'no card over a quick change');
});
test('a canvas of another shape gets its own overview, as long as nobody has moved the map since',()=>{
 const {globe,camera,C}=cameraHarness({tracking:false,selected:null}),canvas=globe.viewer.canvas;
 C.Cartesian3=class extends Cartesian3 {static fromDegrees(){return {x:1,y:2,z:3};}};
 const shape=(width,height)=>{Object.assign(canvas,{clientWidth:width,clientHeight:height});globe.refitOverview();};
 Object.assign(canvas,{clientWidth:1300,clientHeight:1000});globe.reset(true);
 shape(1301,1000);shape(1301,1000);assert.equal(camera.setViews,1,'a hair wider is the same map');
 shape(1600,1000);shape(2450,1000);assert.equal(camera.setViews,1,'still changing');
 shape(2450,1000);shape(2450,1000);assert.equal(camera.setViews,2);
 for(const vector of [camera.positionWC,camera.directionWC,camera.upWC]){
  globe.reset(true);const views=camera.setViews;vector.x++;
  for(const width of [500,500,2450,2450])shape(width,1000);
  assert.equal(camera.setViews,views,'theirs');
 }
 globe.reset(true);const views=camera.setViews;globe.approach={};
 shape(1300,1000);shape(1300,1000);assert.equal(camera.setViews,views);
});
test('a 3D daily flight approaches the selected airframe at a readable three-quarter angle',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 globe.operationsView=true;globe.entityScene.sizeOf=()=>12;
 const item=globe.items.get('a');
 item.entity={kind:'uam',entity_id:'a',source:'scenario',heading_deg:35};item.assetId='airtaxi';
 globe.select('a',{focus:true});
 const end=globe.approach.end,range=magnitude(end);
 assert.ok(range>=24&&range<=36,'framed for this model');
 assert.ok(end.z>0&&end.z/range<.43,'above the aircraft with a horizon');
 assert.ok(Math.abs(end.x)>1&&Math.abs(end.y)>1,'not head on');
 land(globe);assert.equal(globe.tracking,true);
 camera.positionWC={x:0,y:0,z:24};
 globe.focus(true,5);
 assert.ok(magnitude(globe.approach.end)<=24.01,'a closer inspection stays close');
 globe.focus(false,10);assert.equal(globe.approach.track,false);
});

test('only a short touch canvas leaves extra space around the initial fleet orbit',()=>{
 const focused=(touch,width,height)=>{
  const {globe}=cameraHarness({tracking:false,selected:null});
  globe.operationsView=true;globe.entityScene.sizeOf=()=>10;
  globe.displayResolution={profile:{touch}};
  Object.assign(globe.viewer.canvas,{clientWidth:width,clientHeight:height});
  Object.assign(globe.items.get('a'),{entity:{kind:'uam',source:'scenario',entity_id:'a'},assetId:'kp2a_skid'});
  globe.select('a',{focus:true});
  return globe.focusRange;
 };
 const reference=focused(false,568,268);
 assert.equal(reference,outsideView(10).range);
 assert.equal(focused(true,390,792),reference);
 assert.ok(focused(true,320,516)>reference);
 assert.equal(focused(true,1180,768),reference);
 assert.equal(focused(true,0,0),reference);
 const short=focused(true,568,268),wide=focused(true,844,338);
 assert.ok(short>wide && wide>reference && short<reference*2);
});

test('a daily aircraft fills the orbit around its model centre, keeping the deck contact and zoom unchanged',()=>{
 const {globe,camera}=cameraHarness({tracking:false,selected:null});
 globe.operationsView=true;globe.entityScene.sizeOf=()=>10;
 const item=globe.items.get('a'),deck={x:35,y:0,z:89};
 Object.assign(item,{entity:{kind:'uam',source:'scenario',entity_id:'a',heading_deg:266},
   position:{...deck},assetId:'kp2a_skid',model:{ready:true,modelMatrix:{t:{...deck}},
     boundingSphere:{center:{x:35.15,y:0,z:91},radius:6.7}}});
 globe.select('a',{focus:true});
 assert.deepEqual(camera.lastSetView,{x:0,y:0,z:600},'no jump at the click');
 land(globe);
 assert.deepEqual(camera.lastTarget,{x:35.15,y:0,z:91});
 assert.deepEqual(item.position,deck);
 assert.ok(Math.abs(magnitude(camera.lastOffset)-outsideView(10).range)<1e-8);
 for(const axis of ['x','y','z'])assert.ok(Math.abs(camera.lastSetView[axis]-camera.lastTarget[axis]-camera.lastOffset[axis])<1e-8);
 // The next sample can precede the model matrix update. Reusing the last
 // world-space sphere as a follow point would put the camera behind it.
 item.position.x+=50;camera.position={x:0,y:-28,z:8};
 globe.frame();
 assert.equal(camera.lastTarget.x,85.15);
 assert.equal(camera.lastTarget.z,91);
 assert.deepEqual(camera.lastOffset,{x:0,y:-28,z:8});
 assert.equal(item.position.z,89);
});

test('only available 3D fleet models supply an offset and a replacement gets its own centre',()=>{
 const {globe}=cameraHarness();
 globe.operationsView=true;
 const item=globe.items.get('a');
 Object.assign(item.entity,{kind:'uam',source:'scenario'});
 item.model={ready:false,modelMatrix:new Matrix4(),get boundingSphere(){throw Error('model is still loading');}};
 assert.equal(globe.fleetTarget(item),item.position);
 item.model={ready:true,modelMatrix:new Matrix4(),boundingSphere:{center:{x:0,y:0,z:1},radius:4}};
 assert.equal(globe.fleetTarget(item).z,1);
 item.model={ready:true,modelMatrix:new Matrix4(),boundingSphere:{center:{x:0,y:0,z:2},radius:6}};
 assert.equal(globe.fleetTarget(item).z,2);
 globe.C.SceneMode={SCENE2D:2};globe.viewer.scene.mode=2;
 assert.equal(globe.fleetTarget(item),item.position);
 globe.viewer.scene.mode=3;item.entity.source='physical_uam';
 assert.equal(globe.fleetTarget(item),item.position);
 item.entity.source='scenario';
 item.model={ready:true,modelMatrix:new Matrix4(),boundingSphere:{center:{x:0,y:0,z:NaN},radius:4}};
 assert.equal(globe.fleetTarget(item),item.position);
});

test('the flight view menu orbits relative to the current heading without changing range, pitch, or a cockpit',()=>{
  const {globe,camera,C}=cameraHarness({selected:'a',tracking:true});
  Object.assign(globe,{operationsView:true,keepAboveGround:()=>{}});
  globe.viewer.scene.requestRender=()=>{};
  C.Math={toRadians:d=>d*Math.PI/180,toDegrees:r=>r*180/Math.PI};
  const item=globe.items.get('a');item.entity.kind='uam';item.entity.heading_deg=90;
  camera.position={x:0,y:-24,z:7};
  // The follow camera eases round to that side (chase_follow.js settleBeside) and leaves the camera where it is until then.
  for(const [side,degrees] of Object.entries(SIDE_DEG)){
    assert.equal(globe.viewAircraftFrom(side),true);
    assert.deepEqual(globe.chase.settle,{to:degrees,level:true});
    assert.deepEqual(camera.position,{x:0,y:-24,z:7});
  }
  globe.chase.handTaken();
  globe.tracking=false;globe.flightAnchor={};globe.followedFlightSample={heading_deg:270};
  assert.equal(globe.viewAircraftFrom('rear'),true);
  globe.chase.handTaken();
  assert.equal(globe.viewAircraftFrom('no'),false);
  globe.cockpit={active:true};assert.equal(globe.viewAircraftFrom('side'),false);
  assert.equal(globe.chase.settle,null);
});

test('beside an aircraft the camera comes as near and as low as in the flight room, and the map keeps its own limits',()=>{
  const {globe}=cameraHarness({selected:'a',tracking:true});
  const item=globe.items.get('a'),view=outsideView(10);
  item.entity.kind='uam';globe.focusSize=10;
  assert.deepEqual([globe.minimumRange(),globe.eyeFloor()],[view.nearest,view.floor]);
  globe.tracking=false;
  assert.deepEqual([globe.minimumRange(),globe.eyeFloor()],[20,20]);
  globe.flightAnchor={};globe.flightLayer={asset:()=>({size_m:10})};
  assert.deepEqual([globe.minimumRange(),globe.eyeFloor()],[view.nearest,view.floor]);
  assert.equal(globe.firstRange(),view.range);
  const orbit=new ChaseOrbit({span_m:10});
  assert.deepEqual([orbit.minRange,orbit.view.floor,orbit.range],[view.nearest,view.floor,view.range]);
});

function coarseArrival(){
 const {globe,camera,C}=cameraHarness({selected:'a',tracking:false});
 const item=globe.items.get('a'),phases=[];
 Object.assign(item,{position:{x:0,y:0,z:70},entity:{kind:'uam',entity_id:'a',source:'scenario',heading_deg:35}});
 globe.operationsView=true;globe.entityScene.sizeOf=()=>12;
 C.Cartographic=class {static fromCartesian(p,_e,r={}){return Object.assign(r,{height:p.z});}};
 globe.onDestinationPreparation=({phase})=>phases.push(phase);
 globe.viewer.scene.globe.getHeight=()=>76;
 camera.positionWC={x:0,y:-2400,z:451};
 globe.focus(true,0);globe.approach.duration=3000;
 globe.stepApproach(1900);
 camera.positionWC={x:0,y:-280,z:125};
 return {globe,item,camera,phases};
}
test('the last metres of a daily close-up ease in only if coarse terrain covers the aircraft',()=>{
 const {globe,phases,item}=coarseArrival(),move=globe.approach;
 const prior=move.elapsed,point={...item.position};
 globe.stepApproach(1950,{maxStep:50});
 assert.ok(move.elapsed>prior&&move.elapsed<prior+25,'ease forward without diving into terrain');
 assert.deepEqual(phases,[],'short waits stay quiet');
 for(let i=2000;i<3100;i+=50)globe.stepApproach(i,{maxStep:50});
 assert.deepEqual(phases,['terrain']);
 assert.ok(move.elapsed<prior+260,'still wide while occluded');
 globe.viewer.scene.globe.getHeight=()=>49;
 const slow=move.elapsed;
 globe.stepApproach(3100,{maxStep:50});
 assert.equal(move.elapsed,slow+50);
 assert.deepEqual(phases,['terrain','ready']);
 globe.finishApproach(3150);
 assert.equal(globe.tracking,true);assert.deepEqual(item.position,point);
});
test('bad terrain does not lock selection, forced completion, cancellation or a subsequent clear view',()=>{
 for(const action of ['stop','finish','timeout','removed']){
   const {globe,phases}=coarseArrival();
   for(let i=1950;i<=2600;i+=50)globe.stepApproach(i,{maxStep:50});
   assert.deepEqual(phases,['terrain']);
   if(action==='stop')globe.stopTracking();
   if(action==='removed'){globe.items.clear();globe.settleApproach();}
   if(action==='finish')assert.equal(globe.finishApproach(2601),true);
   if(action==='timeout')for(let i=2650;i<=6300;i+=50)globe.stepApproach(i,{maxStep:50});
   assert.equal(globe.approach,null);assert.equal(phases.length,2);assert.notEqual(phases.at(-1),'terrain');
 }
 for(const h of [undefined,69,0]){
   const {globe,phases}=coarseArrival();globe.viewer.scene.globe.getHeight=()=>h;
   for(let i=1950;i<=3300;i+=50)globe.stepApproach(i,{maxStep:50});
   assert.equal(globe.tracking,true);assert.deepEqual(phases,[]);
 }
});

test('area picking can use the nearest displayed vertiport behind an unrelated pick, within the marker only',()=>{
 const {globe,C}=cameraHarness();
 const records=[{id:'second',longitude:36,latitude:150},{id:'first',layout:{frame:{longitude:30,latitude:150}}},
   {id:'bad',longitude:NaN,latitude:150}];
 const toggled=[];
 globe.scrap={records:()=>records,onToggle:id=>toggled.push(id)};
 C.SceneMode={SCENE3D:3};C.SceneTransforms={worldToWindowCoordinates:(_s,p)=>({x:p.longitude,y:p.latitude})};
 globe.viewer.scene.pick=()=>({id:{id:'unrelated'}});
 globe.vertiportLayer={pick:()=>null};
 globe.handleClick({x:31,y:150});
 globe.handleClick({x:35,y:156});
 globe.handleClick({x:10,y:150});
 assert.deepEqual(toggled,['first','second']);
 assert.deepEqual(globe.vertiportsInRectangle({left:25,top:145,bottom:155,right:40},records),['second','first']);
 globe.vertiportLayer.pick=()=>({id:'actual'});
 globe.handleClick({x:30,y:150});
 assert.equal(toggled.at(-1),'actual','a direct deck hit takes precedence');
 globe.viewer.scene.mode=3;C.EllipsoidalOccluder=class {isPointVisible(){return false;}};
 globe.vertiportLayer.pick=()=>null;
 globe.handleClick({x:30,y:150});assert.equal(toggled.length,3,'no hit behind the globe');
});

test('flight route picks leave camera input enabled and cannot select an aircraft or a hidden port',()=>{
 const {globe,C}=cameraHarness(),seen=[];
 const sites=[{id:'flight-1',longitude:30,latitude:150}];
 C.SceneMode={SCENE3D:3};C.SceneTransforms={worldToWindowCoordinates:(_s,p)=>({x:p.longitude,y:p.latitude})};
 globe.viewer.scene.pick=()=>({id:{id:'aircraft-1'}});
 globe.vertiportLayer={pick:()=>null};
 globe.viewer.canvas.style??={};
 const input=globe.viewer.scene.screenSpaceCameraController?.enableInputs;
 globe.setFlightPortPicker({records:()=>sites,onToggle:id=>seen.push(id)});
 globe.handleClick({x:31,y:150});assert.deepEqual(seen,['flight-1']);
 globe.handleClick({x:44,y:150});assert.equal(seen.length,1);
 globe.vertiportLayer.pick=()=>({id:'explicit'});globe.handleClick({x:30,y:150});
 assert.equal(seen.at(-1),'explicit');
 globe.vertiportLayer.visible=false;globe.handleClick({x:30,y:150});assert.equal(seen.length,2);
 assert.equal(globe.viewer.scene.screenSpaceCameraController?.enableInputs,input);
 globe.setFlightPortPicker(null);assert.equal(globe.viewer.canvas.style.cursor,'');
});

test('day demand and single preview each release only their own effect on the route network',()=>{
 const {globe}=cameraHarness();let quiet,shown,redraws=0;
 globe.viewer.scene.requestRender=()=>redraws++;
 globe.vertiports=Object.assign(Object.create(VertiportWorld.prototype),{scene:globe.viewer.scene,
  routes:{setQuiet:value=>{quiet=value;return true;}},layer:{setFlightEndpoints:pair=>{shown=pair;return true;}}});
 globe.setFlightEndpoints({from:'A',to:'B'});
 assert.equal(quiet,true);assert.equal(shown.to,'B');
 globe.setDemandFocus(false);assert.equal(quiet,true);
 globe.setDemandFocus(true);globe.setFlightEndpoints(null);
 assert.equal(quiet,true);assert.equal(shown,null);
 globe.setDemandFocus(false);assert.equal(quiet,false);assert.ok(redraws>=3);
});

test('single-flight orbit follows the drawn airframe centre without lifting the contact sample',()=>{
 const {globe,C}=cameraHarness({tracking:false,selected:null});
 globe.C={...C,Cartesian3:class extends Cartesian3{static fromDegrees(x,y,z){return {x,y,z};}},
   Matrix4:{...C.Matrix4,IDENTITY:C.Matrix4.IDENTITY,equals:(a,b)=>a===b,
     multiplyByPointAsVector:(_,local,out)=>Object.assign(out,local)},
   Math:{toRadians:d=>d*Math.PI/180}};
 globe.viewer.scene.requestRender=()=>{};
 globe.flightLayer={model:{ready:true,modelMatrix:{}},labelExtent:{centre:{x:0,y:0,z:2.675}},gearDropM:.05};
 const sample={position:{longitude:10,latitude:0,altitude_m:30},time_s:0};
 globe.followFlight(sample,{reset:true,now:1000});
 assert.equal(globe.flightAnchor.z,32.625);assert.equal(sample.position.altitude_m,30);
 globe.flightLayer.model.ready=false;
 globe.followFlight(sample,{reset:true,now:2000});
 assert.equal(globe.flightAnchor.z,30);
});

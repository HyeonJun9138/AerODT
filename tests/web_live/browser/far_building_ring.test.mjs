import test from 'node:test';
import assert from 'node:assert/strict';
import {RING_KIND,installFarBuildingRing,ringKind,ringRule} from '../../../visualization/web/far_building_ring.js';
import {BuildingTileFocus,FAR_RANGE_CEILING,FAR_RANGE_SHARE,buildingRange,farBuildingRange,loadVWorldBuildings} from '../../../visualization/web/building_streaming.js';
import {shapeTileDetail,VWORLD_DETAIL_SHAPE,VWORLD_BALANCED_DETAIL} from '../../../visualization/web/height_aware_detail.js';
import {groundHazeReach,hazeReach,SCENE_WEATHER} from '../../../visualization/web/scene_look.js';

const RELAY='/api/visualization/vworld/3d/Seoul/';
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
// A tile as the engine holds it: where it is, what it draws, and what the relay wrote on it.
function tile({uri=null,far=false,parent=null,x=0,radius=400,error=40,tileset={}}={}){
  return {_header:far?{extras:{aerodtFar:true}}:{},_contentResource:uri?{url:RELAY+uri}:undefined,parent,_tileset:tileset,
    boundingSphere:{center:{x,y:0,z:0},radius},geometricError:error};
}
function city(x){
  const index=tile({x}),standIn=tile({uri:'B_0_1_1.b3dm?v=6&codec=bc&texture=far',far:true,parent:index,x,error:60});
  const mesh=tile({uri:'B_0_1_1.b3dm?v=6&codec=bc&texture=overview',parent:standIn,x});
  const finer=tile({uri:'B_1_2_2.b3dm?v=6&codec=bc',parent:mesh,x});
  const bridge=tile({uri:'B_0_3_3.b3dm?v=6&codec=bc&texture=overview',parent:index,x});
  const document=tile({uri:'tileset.json?v=9&codec=bc',parent:index,x});
  return {index,standIn,mesh,finer,bridge,document};
}

test('a tile is a stand-in, under one, a mesh with none above it, or nothing the ring cares about',()=>{
  const {index,standIn,mesh,finer,bridge,document}=city(0);
  assert.equal(ringKind(standIn),RING_KIND.far);
  assert.equal(ringKind(mesh),RING_KIND.under);assert.equal(ringKind(finer),RING_KIND.under);
  assert.equal(ringKind(bridge),RING_KIND.bare);
  assert.equal(ringKind(index),RING_KIND.none);assert.equal(ringKind(document),RING_KIND.none,'a document is opened, never drawn');
  standIn._header={};assert.equal(ringKind(standIn),RING_KIND.far,'worked out once: it never changes');
});

test('outside the photo circle a stand-in is held and a bare mesh is not visited; on it, the error decides',()=>{
  const circle={center:{x:0,y:0,z:0},range:5000};
  const near=city(4000),edge=city(5300),beyond=city(9000);
  for(const kind of ['standIn','mesh','finer','bridge','index','document'])assert.equal(ringRule(near[kind],circle,distance),null,kind);
  assert.equal(ringRule(edge.standIn,circle,distance),null,'a tile across the circle still refines');
  assert.equal(ringRule(edge.bridge,circle,distance),null);
  assert.equal(ringRule(beyond.standIn,circle,distance),'hold');
  assert.equal(ringRule(beyond.bridge,circle,distance),'cull');
  for(const kind of ['mesh','finer','index','document'])assert.equal(ringRule(beyond[kind],circle,distance),null,kind);
  // No circle: a hybrid view, or a page whose tiles have no ring.
  assert.equal(ringRule(beyond.standIn,null,distance),'pass');assert.equal(ringRule(near.standIn,undefined,distance),'pass');
  assert.equal(ringRule(beyond.bridge,null,distance),null,'bare meshes are drawn as they always were');
});

test('the circular fade rejects only complete distant blocks, never the photo edge or an overview',()=>{
  const C=engine();installFarBuildingRing(C);
  const outside=C.CullingVolume.MASK_OUTSIDE,eye={x:1200,y:0,z:0};
  const circle={center:{x:0,y:0,z:0},range:1600,drawRange:9000};
  const tileset={aerodtPhotoCircle:circle,aerodtOverviewCamera:{}};
  const block=x=>new C.Cesium3DTile({...city(x).standIn,_tileset:tileset});
  const frame={camera:{positionWC:eye}};
  assert.equal(block(7000).visibility(frame,0),7);
  assert.equal(block(9400).visibility(frame,0),7,'a tile touching the edge still draws');
  assert.equal(block(9401).visibility(frame,0),outside,'ground focus on the operations map');
  assert.equal(block(9401).visibility({camera:tileset.aerodtOverviewCamera},0),7);
  circle.drawCenter=eye;
  assert.equal(block(9401).visibility(frame,0),7,'the free-flight shader measures from the eye');
  assert.equal(block(10601).visibility(frame,0),outside);
  tileset.aerodtPhotoCircle=null;
  assert.equal(block(10601).visibility(frame,0),7,'hybrid has its own mask');
});

test('mobile photo requests wait for room in their own processing queue and resume in Cesium order',()=>{
  const C=engine(),requests=[];
  C.Cesium3DTile.prototype.requestContent=function(){requests.push(this);return 'requested';};
  installFarBuildingRing(C);
  const statistics={numberOfPendingRequests:6,numberOfTilesProcessing:18};
  const tile=new C.Cesium3DTile({_tileset:{statistics,aerodtTileWindow:24}});
  assert.equal(tile.requestContent(),undefined);
  const desktop=new C.Cesium3DTile({_tileset:{statistics}});
  assert.equal(desktop.requestContent(),'requested');
  statistics.numberOfTilesProcessing--;
  tile._tileset.aerodtBusyTurn=true;
  assert.equal(tile.requestContent(),undefined);
  tile._tileset.aerodtBusyTurn=false;
  assert.equal(tile.requestContent(),'requested');
  assert.deepEqual(requests,[desktop,tile]);
  tile._tileset.aerodtBusyTurn=true;
  tile._tileset.aerodtTurnPacing={slots:18,ms:2};
  statistics.numberOfTilesProcessing=12;
  assert.equal(tile.requestContent(),undefined);
  statistics.numberOfTilesProcessing--;
  assert.equal(tile.requestContent(),'requested');
});

test('the overhead pass requests stand-ins only and leaves full detail in the actual view',()=>{
  const C=engine();installFarBuildingRing(C);
  const pre={},main={},tileset={aerodtOverviewCamera:pre,memoryAdjustedScreenSpaceError:10};
  const parent=new C.Cesium3DTile({_tileset:tileset,_header:{extras:{aerodtFar:true}},geometricError:60,distanceTo:500});
  const mesh=new C.Cesium3DTile({_tileset:tileset,parent,geometricError:20,distanceTo:500});
  assert.equal(mesh.getScreenSpaceError({camera:main},false),40);
  assert.ok(mesh.getScreenSpaceError({camera:pre},false)<10);
  assert.ok(parent.getScreenSpaceError({camera:pre},false)<10);
  assert.ok(mesh.getScreenSpaceError({camera:pre},true)<10);
  assert.equal(mesh.getScreenSpaceError({camera:main},true),120);
  const large=new C.Cesium3DTile({_tileset:tileset,_contentResource:{url:RELAY+'B_0_0_0.b3dm'}});
  assert.equal(large.visibility({camera:pre},0),C.CullingVolume.MASK_OUTSIDE);
  assert.equal(large.visibility({camera:main},0),7);
  tileset.aerodtOverviewCamera=null;
  assert.equal(mesh.getScreenSpaceError({camera:pre},false),40);
});

function engine(){
  const MASK_OUTSIDE=0xffffffff;
  class Cesium3DTile{
    constructor(fields){Object.assign(this,fields);}
    getScreenSpaceError(frameState,useParent,fraction=1){return (useParent?this.parent.geometricError:this.geometricError)*fraction*1000/this.distanceTo;}
    visibility(){return 7;}
  }
  return {Cesium3DTile,Cartesian3:{distance},CullingVolume:{MASK_OUTSIDE}};
}

test('a stationary city reuses only the previous render pass and wakes on every view dependency',()=>{
 const C=Object.assign(engine(),{VERSION:'1.143.0',Cesium3DTilePass:{RENDER:0},SceneMode:{SCENE3D:3}});
 let tests=0;
 C.Cesium3DTile.prototype.updateVisibility=function(){
   tests++;
   this._visibilityPlaneMask=7;
   this._visible=true;
   this._updatedVisibilityFrame=this._tileset._updatedVisibilityFrame;
 };
 installFarBuildingRing(C);
 const eye={x:0,y:2,z:3},camera={timeSinceMoved:2,positionWC:eye,directionWC:{x:0,y:0,z:-1},frustum:{fov:1,sseDenominator:1}};
 const frame={camera,mode:3,passes:{render:true},context:{drawingBufferWidth:1800,drawingBufferHeight:900},pixelRatio:1,
   cullingVolume:{planes:[{x:1,y:0,z:0,w:25}]}};
 const plane={normal:{x:1,y:0,z:0},distance:50};
 const set={_pass:0,_updatedVisibilityFrame:0,tilesLoaded:true,_statistics:{numberOfTilesTotal:1128},aerodtPhotoRequests:true,
   modelMatrix:new Float64Array(16),clippingPlanesOriginMatrix:new Float64Array(16),
   clippingPlanes:{enabled:true,length:1,get:()=>plane,modelMatrix:new Float64Array(16)},
   aerodtPhotoCircle:{center:{x:0,y:0,z:0},range:8000},clippingPolygons:{enabled:true,aerodtAlwaysClip:true}};
 const tile=new C.Cesium3DTile({_tileset:set,_updatedVisibilityFrame:-1});
 const visit=(expected)=>{
   const before=tests;
   set._updatedVisibilityFrame++;
   tile.updateVisibility(frame);tile.updateVisibility(frame);
   assert.equal(tests-before,expected);
   assert.equal(tile._updatedVisibilityFrame,set._updatedVisibilityFrame);
 };
 visit(1);
 tile._visible=false;
 visit(0);
 assert.equal(tile._visible,true,'a previous child rejection does not hide its parent permanently');
 for(const change of [()=>eye.x+=.0001,()=>camera.frustum.fov+=.1,()=>frame.cullingVolume.planes[0].w++,
   ()=>frame.context.drawingBufferWidth++,()=>frame.pixelRatio++,()=>frame.verticalExaggeration=1.2,
   ()=>set.aerodtPhotoCircle.center.y++,()=>set.aerodtPhotoCircle.range++,()=>set.aerodtPhotoCircle.drawRange=30000,
   ()=>set.clippingPlanes.modelMatrix[12]++,()=>set.modelMatrix[0]++,()=>plane.distance++,()=>plane.normal.y++,
   ()=>set._statistics.numberOfTilesTotal++,()=>set.aerodtSmallPixels=4,()=>set.memoryAdjustedScreenSpaceError=14,
   ()=>set.aerodtDetailShape={}]){
   change();visit(1);visit(0);
 }
 for(const [obj,key,value] of [[frame,'mode',2],[frame.passes,'render',false],[set,'_pass',4],
   [set,'tilesLoaded',false],[camera,'timeSinceMoved',0],[set._statistics,'numberOfPendingRequests',1],
   [set.clippingPolygons,'inverse',true],[tile,'_contentBoundingVolume',{}]]){
   const was=obj[key];obj[key]=value;visit(1);visit(1);obj[key]=was;
   visit(obj===tile?0:1);visit(0);
 }
 set._updatedVisibilityFrame++;
 visit(1);
});

test('moving photo tiles read the camera once per pass without replacing picking, preload or viewer cameras',()=>{
 const C=Object.assign(engine(),{VERSION:'1.143.0',Cesium3DTilePass:{RENDER:0},SceneMode:{SCENE3D:3}});
 let reads=0;
 const seen=[],set={_pass:0,_updatedVisibilityFrame:1,aerodtPhotoRequests:true};
 const camera={timeSinceMoved:0,eye:21,get positionWC(){reads++;return {x:this.eye};},
   directionWC:{y:1},positionCartographic:{height:80},frustum:{fov:1}};
 const frame={camera,mode:3,passes:{render:true},verticalExaggeration:1.1};
 C.Cesium3DTile.prototype.updateVisibility=function(f){
   this._updatedVisibilityFrame=this._tileset._updatedVisibilityFrame;
   seen.push([f.camera===frame.camera,f.camera.positionWC.x,f.camera.directionWC.y,
     f.camera.positionCartographic.height,f.camera.frustum.fov,f.verticalExaggeration]);
 };
 installFarBuildingRing(C);
 const visit=()=>new C.Cesium3DTile({_tileset:set}).updateVisibility(frame);
 visit();visit();
 assert.equal(reads,1);
 assert.equal(camera,frame.camera);
 assert.deepEqual(seen[0],[false,21,1,80,1,1.1]);
 set._updatedVisibilityFrame++;
 camera.eye=22;camera.directionWC={y:-1};camera.positionCartographic={height:40};camera.frustum={fov:2};
 frame.verticalExaggeration=1;
 visit();visit();
 assert.equal(reads,2);
 assert.deepEqual(seen.at(-1),[false,22,-1,40,2,1]);
 for(const [obj,key,value] of [[set,'aerodtOverviewCamera',camera],[frame,'mode',2],[set,'_pass',1],
   [frame.passes,'render',false],[set,'aerodtPhotoRequests',false]]){
   const was=obj[key];obj[key]=value;set._updatedVisibilityFrame++;visit();obj[key]=was;
   assert.equal(seen.at(-1)[0],true);
 }
});

test('only identical relay parent and photo bounds skip the extra child visibility probe',()=>{
 const C=Object.assign(engine(),{VERSION:'1.143.0',Cesium3DTileOptimizationHint:{USE_OPTIMIZATION:1,SKIP_OPTIMIZATION:0}});
 installFarBuildingRing(C);
 const check=(edit=()=>{})=>{
   const region=[2.2,.65,2.21,.66,10,55];
   const {standIn}=city(500);
   const tile=new C.Cesium3DTile({...standIn,distanceTo:500,_optimChildrenWithinParent:1,
     _tileset:{aerodtPhotoRequests:true,aerodtPhotoCircle:{center:{x:0,y:0,z:0},range:2500}}});
   tile._header.boundingVolume={region};
   const child={boundingVolume:{region:region.slice()}};
   tile.children=[{_header:child}];
   edit(tile,child);
   assert.equal(tile.getScreenSpaceError({},false),120,'the mesh still refines at the same distance');
   return tile._optimChildrenWithinParent;
 };
 assert.equal(check(),0);
 assert.equal(check((t,c)=>c.boundingVolume.region[5]++),1);
 assert.equal(check((t,c)=>c.transform=[1]),1);
 assert.equal(check((t,c)=>c.viewerRequestVolume={}),1);
 assert.equal(check(t=>t.children.push({})),1);
 assert.equal(check(t=>t._tileset.aerodtPhotoRequests=false),1);
 assert.equal(check(t=>t._header.extras.aerodtFar=false),1);
});

test('a wide single-footprint roof refines before its near-field edge while ordinary streets retain their budget',()=>{
  const C=engine();installFarBuildingRing(C);
  const tileset={aerodtPhotoRequests:true,aerodtPhotoCircle:{center:{x:0,y:0,z:0},range:1500},
    memoryAdjustedScreenSpaceError:16,maximumScreenSpaceError:16};
  const roof=new C.Cesium3DTile({...city(1000).mesh,_tileset:tileset,geometricError:5,
    distanceTo:500,children:[{geometricError:0}]});
  roof.boundingSphere.radius=218;
  const sse=()=>roof.getScreenSpaceError({},false);
  assert.ok(sse()>=18&&sse()<=20);
  tileset.progressiveResolutionHeightFraction=.3;
  assert.equal(roof.getScreenSpaceError({},false,.3),sse(),'allow the wide terminal roof in the moving peripheral pass');
  const leaf=new C.Cesium3DTile({_tileset:tileset,geometricError:0,parent:roof,distanceTo:500});
  assert.equal(leaf.getScreenSpaceError({},true),sse(),'skip-LOD must see the same error in the leaf traversal');
  roof.boundingSphere.radius=78;assert.equal(sse(),10);
  roof.boundingSphere.radius=218;
  roof.children.push({geometricError:0});assert.equal(sse(),10);
  roof.children.pop();
  tileset.memoryAdjustedScreenSpaceError=21;assert.equal(sse(),10);
  tileset.memoryAdjustedScreenSpaceError=16;tileset.aerodtPhotoCircle=null;assert.equal(sse(),10);
});

test('the engine is told once: held stand-ins stay under its limit, passed ones over it, culled meshes outside',()=>{
  const C=engine();
  assert.equal(installFarBuildingRing(C),true);
  const wrapped=C.Cesium3DTile.prototype.getScreenSpaceError;
  assert.equal(installFarBuildingRing(C),true);assert.equal(C.Cesium3DTile.prototype.getScreenSpaceError,wrapped,'installed once');
  assert.equal(installFarBuildingRing({}),false);
  const tileset={memoryAdjustedScreenSpaceError:16,aerodtPhotoCircle:{center:{x:0,y:0,z:0},range:5000}};
  const make=(parts,x,distanceTo)=>{const made={};for(const [kind,fields] of Object.entries(parts))made[kind]=new C.Cesium3DTile({...fields,_tileset:tileset,distanceTo});
    made.standIn.parent=made.index;made.mesh.parent=made.standIn;made.bridge.parent=made.index;return made;};
  // 1.5 km from the camera but outside the circle (the circle is around the view's focus, not the camera).
  const beyond=make(city(9000),9000,1500);
  assert.equal(beyond.standIn.geometricError*1000/1500,40,'by its error alone it would refine');
  assert.equal(beyond.standIn.getScreenSpaceError({},false),8,'held: half the limit');
  assert.equal(beyond.mesh.getScreenSpaceError({},false),40*1000/1500,'the tiles under it are left alone');
  assert.equal(beyond.mesh.getScreenSpaceError({},true),40,'and so is the error a child borrows from it');
  assert.equal(beyond.bridge.visibility({},0),C.CullingVolume.MASK_OUTSIDE);
  assert.equal(beyond.standIn.visibility({},0),7);assert.equal(beyond.index.visibility({},0),7,'the way down to the stand-ins stays open');
  const inside=make(city(2000),2000,6000);
  assert.equal(inside.standIn.getScreenSpaceError({},false),10,'inside the circle: its own error');
  assert.equal(inside.bridge.visibility({},0),7);
  // A hybrid view has no circle: every stand-in gives way to its mesh, however far.
  tileset.aerodtPhotoCircle=null;
  assert.equal(beyond.standIn.getScreenSpaceError({},false),40);
  assert.equal(inside.standIn.getScreenSpaceError({},false),33,'over the limit, so the mesh is drawn as before the ring');
  assert.equal(beyond.bridge.visibility({},0),7);
});

test('a stand-in near the camera is never counted for less than it is because its block is low',()=>{
  const SceneMode={SCENE3D:3};
  class Cesium3DTile{
    constructor(fields){Object.assign(this,fields);}
    getScreenSpaceError(frameState){return this.geometricError*frameState.context.drawingBufferHeight/(this._distanceToCamera*frameState.camera.frustum.sseDenominator);}
  }
  const handle=shapeTileDetail({Cesium3DTile,SceneMode});
  const frame={mode:3,pixelRatio:1,context:{drawingBufferHeight:900},camera:{frustum:{sseDenominator:.65}}};
  const tileset={aerodtDetailShape:VWORLD_DETAIL_SHAPE},low=[0,0,1e-4,1e-4,30,42],tall=[0,0,1e-4,1e-4,30,230];
  const at=(region,far,distance=5000)=>new Cesium3DTile({_tileset:tileset,geometricError:60,_distanceToCamera:distance,parent:null,
    _header:{boundingVolume:{region},...(far?{extras:{aerodtFar:true}}:{})}}).getScreenSpaceError(frame,false);
  const raw=60*900/(5000*.65);
  assert.ok(Math.abs(at(low,false)-raw*VWORLD_DETAIL_SHAPE.lowFactor)<1e-9,'a low-rise mesh counts half, as before');
  assert.ok(Math.abs(at(low,true)-raw)<1e-9,'a low-rise stand-in counts whole');
  assert.ok(Math.abs(at(tall,true)-raw*VWORLD_DETAIL_SHAPE.tallFactor)<1e-9,'towers still get their mesh from further out');
  tileset.aerodtDetailShape=VWORLD_BALANCED_DETAIL;
  assert.ok(Math.abs(at(low,true)-raw*VWORLD_BALANCED_DETAIL.standInFloor)<1e-9,'distant plain blocks can stay as cheap prisms');
  assert.ok(at(tall,true)>at(low,true),'distant towers retain priority');
  assert.equal(at(low,true,500),at(low,false,500),'close stand-ins give way to photographs at full detail');
  handle.release();
});

test('V-World requests foreground photos before distant blocks while keeping Cesium order within each band',()=>{
  const C=engine();
  const render=1e10;
  C.Cesium3DTile.prototype.updatePriority=function(){this._priority=this.input;};
  installFarBuildingRing(C);
  const city={aerodtPhotoRequests:true};
  const make=(distance,input,tileset=city)=>new C.Cesium3DTile({_tileset:tileset,_distanceToCamera:distance,input});
  const list=[make(9000,render+1),make(2400,render+1),make(650,render+1.9e9),make(700,render+4),make(6000,render+38)];
  for(const tile of list){tile.updatePriority();const first=tile._priority;tile.updatePriority();assert.equal(tile._priority,first);}
  assert.deepEqual(list.sort((a,b)=>a._priority-b._priority).map(t=>t._distanceToCamera),[700,650,2400,9000,6000]);
  for(const tile of list)assert.ok(tile._priority>=render&&tile._priority<render+2e9,'inside the native render pass');
  for(const tile of [make(9000,render+2,{}),make(9000,42),make(NaN,render+2),make(9000,3e10)]){
    tile.updatePriority();assert.equal(tile._priority,tile.input,'other providers, preload and unrecognised values keep their own rank');
  }
});

test('at a place seen for the first time the arrival says what goes first, and the photos of a block come together',()=>{
  const C=engine(),render=1e10,order=[];
  C.Cesium3DTile.prototype.updatePriority=function(){this._priority=this.input;};
  C.Cesium3DTile.prototype.updateVisibility=function(){order.push('judged');};
  installFarBuildingRing(C);
  const arrival={records:new Map(),ahead:tile=>tile.first,blockOf:tile=>tile.block??null,keep(){order.push('kept');}};
  const city={aerodtPhotoRequests:true,aerodtArrival:arrival};
  const make=(name,distance,rank,more)=>new C.Cesium3DTile({_tileset:city,name,_distanceToCamera:distance,input:render+rank,...more});
  const middle={_distanceToCamera:1700,_foveatedFactor:.01},side={_distanceToCamera:1650,_foveatedFactor:.1},near={_distanceToCamera:900,_foveatedFactor:.2};
  const list=[make('side 1',1700,1,{block:side}),make('middle 1',2100,9,{block:middle}),make('side 2',1650,1.9e9,{block:side}),make('middle 2',1750,1.8e9,{block:middle}),
    make('near',1650,1e9,{block:near}),make('names more',1900,1.9e9,{block:side,_contentResource:{url:RELAY+'side/3.json'}}),
    make('stand-in',5000,1.9e9,{first:-1.95})];
  for(const tile of list)tile.updatePriority();
  assert.equal(list.at(-1)._priority,-1.95);
  assert.deepEqual(list.sort((a,b)=>a._priority-b._priority).map(tile=>tile.name),['stand-in','near','names more','middle 1','middle 2','side 1','side 2']);
  for(const tile of list.slice(1))assert.ok(tile._priority>=render&&tile._priority<render+2e9,'inside the native render pass');
  // The mark is put on a stand-in while its photo tile is judged, and only while there is one on duty.
  list[1].updateVisibility({camera:{}});assert.deepEqual(order,['judged']);
  arrival.records.set({},{});order.length=0;
  list[1].updateVisibility({camera:{}});assert.deepEqual(order,['kept','judged']);
});

test('a vertiport approach shares two requests with the ground and leaves distant meshes behind it',()=>{
  const C=engine();
  C.Cesium3DTile.prototype.updatePriority=function(){this._priority=1e10;};
  installFarBuildingRing(C);
  const tileset={aerodtPhotoRequests:true,aerodtPortRequests:2};
  const rank=(metres,file)=>{
    const item=new C.Cesium3DTile({_tileset:tileset,_distanceToCamera:metres,_contentResource:{url:RELAY+file}});
    item.updatePriority();
    return item._priority;
  };
  assert.ok(rank(2300,'far.b3dm')>0);
  assert.ok(rank(2300,'tileset.json?v=9')<0);
  assert.ok(rank(250,'deck.b3dm')<0);
  assert.ok(rank(250,'second.b3dm')>0);
  assert.equal(tileset.aerodtPortRequests,0);
});

test('the ring reaches a few circles out, never past the haze, the ceiling or a chosen distance, never inside the circle',()=>{
  assert.equal(farBuildingRange(4700),4700*FAR_RANGE_SHARE);
  assert.equal(farBuildingRange(12000),FAR_RANGE_CEILING);
  assert.equal(farBuildingRange(4700,{limit:8000}),8000,'the operator said 8 km');
  assert.equal(farBuildingRange(9000,{limit:8000}),9000,'never inside the circle');
  const hazy=farBuildingRange(4000,{visibility:SCENE_WEATHER.haze.visibility,height:300});
  assert.ok(hazy<4000*FAR_RANGE_SHARE&&hazy>=4000,String(hazy));
  assert.equal(hazy,Math.max(4000,groundHazeReach(SCENE_WEATHER.haze.visibility,300,.9)));
  assert.equal(farBuildingRange(4000,{visibility:SCENE_WEATHER.clear.visibility,height:300}),12000,'clear air: the circles decide');
  assert.equal(farBuildingRange(4000,{visibility:NaN}),12000);
  // Looking down through the thick air near the ground is a shorter look than a level one from the same height.
  assert.ok(groundHazeReach(30000,2000)<hazeReach(30000,2000));
  assert.ok(Math.abs(groundHazeReach(30000,0)-hazeReach(30000,0))<1e-6);
  assert.ok(groundHazeReach(30000,2000)>groundHazeReach(30000,0),'and still further than from the ground');
  assert.equal(groundHazeReach(0,100),Infinity);
});

function cesium(){
  return {Cartesian3:class{constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}static fromRadians(x,y,z){return {x,y,z};}static fromDegrees(x,y,z){return {x,y,z};}
      static clone(value,result){return Object.assign(result,{x:value.x,y:value.y,z:value.z});}},
    Matrix4:class{static inverse(value,result){return Object.assign(result,{inverseOf:value});}static multiply(a,b,result){return Object.assign(result,{a,b});}},
    Transforms:{eastNorthUpToFixedFrame:origin=>({origin})},
    ClippingPlane:class{constructor(normal,distance){Object.assign(this,{normal,distance});}},
    ClippingPlaneCollection:class{constructor(options){Object.assign(this,options);this.modelMatrix={};}get length(){return this.planes.length;}get(i){return this.planes[i];}},
    CustomShader:class{constructor(options){Object.assign(this,options);}setUniform(key,value){this.uniforms[key].value=value;}isDestroyed(){return !!this.dead;}destroy(){this.dead=true;}},
    UniformType:{FLOAT:1},CustomShaderTranslucencyMode:{INHERIT:0,TRANSLUCENT:2},ShadowMode:{DISABLED:0},Math:{toDegrees:r=>r*180/Math.PI}};
}
function view({farError=60,height=1800,textured=true}={}){
  const tiles={maximumScreenSpaceError:10,aerodtFarError:farError},focus=new BuildingTileFocus(cesium(),tiles,{textured});
  const camera={positionCartographic:{longitude:2.2,latitude:.65,height},pitch:-.3,heading:0};
  let now=0;
  const pass=(options={})=>{now+=200;focus.update(camera,{height,frameMs:14,now,...options});return focus;};
  return {tiles,focus,pass,drawn:()=>tiles.clippingPlanes.planes[0].distance};
}

test('with stand-ins the tiles are kept out to the far range and the photo circle stays what it was',()=>{
  const {tiles,focus,pass,drawn}=view(),circle=buildingRange('auto',1800);
  pass();
  assert.equal(drawn(),FAR_RANGE_CEILING);assert.equal(focus.shownRange,FAR_RANGE_CEILING);
  assert.equal(tiles.aerodtPhotoCircle.drawRange,drawn());
  assert.equal(focus.shader.uniforms.u_buildingRange.value,FAR_RANGE_CEILING,'the fade is at the ring\'s edge, not the circle\'s');
  assert.equal(tiles.aerodtPhotoCircle.range,circle);
  assert.deepEqual({...tiles.aerodtPhotoCircle.center},{...focus.shader.uniforms.u_buildingFocus.value},'around the same focus as the clip');
  const first=tiles.aerodtPhotoCircle;pass();assert.equal(tiles.aerodtPhotoCircle,first,'one object, updated in place');
  // The scene's air: under haze the ring ends where the ground does.
  pass({view:{longitude:126.05,latitude:37.24,range:circle,visibility:7000}});
  assert.ok(drawn()<FAR_RANGE_CEILING&&drawn()>=circle,String(drawn()));
  // A distance the operator chose bounds the ring too.
  focus.setAppearance({distance:'near'});pass();
  assert.equal(tiles.aerodtPhotoCircle.range,8000);assert.equal(drawn(),8000);
});

test('without stand-ins, in a hybrid view and for plain blocks the city ends at the circle as before',()=>{
  const older=view({farError:0});older.pass();
  assert.equal(older.drawn(),buildingRange('auto',1800));assert.equal(older.tiles.aerodtPhotoCircle,null);
  const hybrid=view();hybrid.pass({rangeOverride:1500});
  assert.equal(hybrid.drawn(),1500);assert.equal(hybrid.tiles.aerodtPhotoCircle,null,'stand-ins are passed over: simple buildings are around the photos');
  const plain=view({textured:false});plain.pass();
  assert.equal(plain.drawn(),buildingRange('auto',1800));assert.equal(plain.tiles.aerodtPhotoCircle,null);
});

test('a city too heavy to draw gives up ring and circle together',()=>{
  const {tiles,focus,pass,drawn}=view({height:6500});
  pass();const circle=tiles.aerodtPhotoCircle.range;assert.equal(drawn(),FAR_RANGE_CEILING);
  focus.rangeRelief=.5;pass();
  assert.equal(tiles.aerodtPhotoCircle.range,circle*.5);assert.equal(drawn(),FAR_RANGE_CEILING*.5);
  focus.rangeRelief=.2;pass();
  assert.ok(drawn()>=tiles.aerodtPhotoCircle.range,'the ring never ends inside the circle');
});

test('the page learns from the relay whether there is a ring, and asks for this version of its documents',async()=>{
  const load=async extras=>{
    let url;const proto={getScreenSpaceError(){return 1;},visibility(){return 1;},loadTileset(){}};
    function Cesium3DTile(){}Cesium3DTile.prototype=proto;
    function Cesium3DTileset(){}Cesium3DTileset.prototype={loadTileset(){}};Cesium3DTileset.fromUrl=async resource=>{url=resource.url;return {extras};};
    const C={...cesium(),Cesium3DTile,Cesium3DTileset,CullingVolume:{MASK_OUTSIDE:-1},Resource:class{constructor(o){Object.assign(this,o);}},Credit:class{}};
    const tiles=await loadVWorldBuildings(C,{});
    assert.equal(tiles.aerodtPhotoRequests,true,'photo cities opt in, including a viewer without far stand-ins');
    return {url,far:tiles.aerodtFarError,installed:proto.aerodtFarRing===true};
  };
  assert.deepEqual(await load({aerodtFarError:60}),{url:'/api/visualization/vworld/3d/vworld_3d_facility.json?v=7&lift=32',far:60,installed:true});
  assert.equal((await load(undefined)).far,0,'an older relay has no stand-ins');
  assert.equal((await load({aerodtFarError:'60'})).far,0);assert.equal((await load({aerodtFarError:-1})).far,0);
});

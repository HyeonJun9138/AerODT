import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LiveGlobe} from '../../../../digital_twin/visualization/web/globe.js';
import {ENTRY} from '../../../../digital_twin/visualization/web/entry_flight.js';
import {CameraRenderBudget} from '../../../../digital_twin/visualization/web/render_budget.js';

test('home and independent studios defer the hidden map, but the first map is prepared under cover',()=>{
 const app=readFileSync(new URL('../../../../user_application/web/app.js',import.meta.url),'utf8');
 assert.ok(app.includes('const deferGlobe=!requiresSharedGlobe(parseRoute(location.hash))'));
 const boot=app.slice(app.indexOf('const ensureSharedMap='),app.indexOf('const entryLocks='));
 assert.ok(boot.includes('if(!deferGlobe)await ensureSharedMap()'));
 assert.ok(boot.includes('if(deferGlobe&&operationsMap.active)return'));
 const activate=app.slice(app.indexOf('const activateDomain=async'),app.indexOf('let entered=false'));
 assert.match(activate,/mapRest\.hold\(\)[\s\S]*coverDomain\(\)[\s\S]*await ensureSharedMap\(\)[\s\S]*activeDomain=id/);
 assert.ok(activate.includes('hideDomainReveal();throw error'));
 assert.match(app,/await activateDomain\(solution\.domain\)[\s\S]*?await globe\.waitForInitialView\(\{[^}]*includeFleet:true/);
});

test('covered preparation does not restore layers before the visible flight',async()=>{
 const original=ENTRY.fly;let calls=0,release;const gate=new Promise(r=>release=r),states=[];
 const layer={visible:true,setVisible(value){this.visible=value;}};
 const g={motion:{cancel(){}},stopTracking(){},entityScene:{layers:{}},routeLayer:layer,
  waitForInitialView:async()=>{},
  startArrivalFade(){},onEntry:active=>states.push(active),
  viewer:{camera:{},scene:{screenSpaceCameraController:{enableInputs:true},requestRender(){}}}};
 try{
  ENTRY.fly=async()=>{calls++;assert.equal(g.entryActive,true);assert.equal(layer.visible,false);return 'complete';};
  const flight=LiveGlobe.prototype.entry.call(g,{prepare:true,beforeReveal:()=>gate});
  await Promise.resolve();await Promise.resolve();assert.equal(calls,1);assert.equal(layer.visible,false);
  assert.deepEqual(states,[true]);release();await flight;
  assert.equal(calls,2);assert.equal(layer.visible,true);assert.deepEqual(states,[true,false]);
 }finally{ENTRY.fly=original;}
});

test('covered Seoul tiles settle at full detail before the visible flight is released',async()=>{
 const original=ENTRY.fly;let finishTiles,flights=0,revealed=false;
 const tiles=new Promise(resolve=>{finishTiles=resolve;});
 const scene={globe:{maximumScreenSpaceError:8},screenSpaceCameraController:{enableInputs:true},requestRender(){}};
 const g={motion:{cancel(){}},stopTracking(){},entityScene:{layers:{}},
  viewer:{camera:{},scene},detail:{reset:()=>2},startArrivalFade(){},
  waitForInitialView:async options=>{
   assert.equal(options.timeoutMs,12000);
   assert.equal(scene.globe.maximumScreenSpaceError,2);
   assert.equal(g.entryLandingReady,true);
   await tiles;
  }};
 try{
  ENTRY.fly=async()=>{flights++;return 'complete';};
  const flight=LiveGlobe.prototype.entry.call(g,{prepare:true,beforeReveal:()=>{revealed=true;}});
  await Promise.resolve();await Promise.resolve();
  assert.equal(flights,1);assert.equal(revealed,false);
  finishTiles();await flight;
  assert.equal(flights,2);assert.equal(revealed,true);
  assert.equal(scene.globe.maximumScreenSpaceError,2);
  assert.equal(g.entryLandingReady,false);
 }finally{ENTRY.fly=original;}
});

test('slow landing tiles allow a warned entry, but a rendering failure stops it',async()=>{
 const original=ENTRY.fly;
 try{
  for(const timeout of [true,false]){
   let flights=0,warnings=0;
   const scene={globe:{maximumScreenSpaceError:8},screenSpaceCameraController:{enableInputs:true},requestRender(){}};
   const g={motion:{cancel(){}},stopTracking(){},entityScene:{layers:{}},
    viewer:{camera:{},scene},startArrivalFade(){},onWarning(){warnings++;},
    waitForInitialView:()=>Promise.reject(new Error(timeout?'초기 지도 준비 시간이 초과되었습니다.':'지구 렌더링에 실패했습니다.'))};
   ENTRY.fly=async()=>{flights++;return 'complete';};
   const flight=LiveGlobe.prototype.entry.call(g,{prepare:true});
   if(timeout)await flight;else await assert.rejects(flight,/렌더링/);
   assert.equal(flights,timeout?2:1);
   assert.equal(warnings,timeout?1:0);
   assert.equal(scene.screenSpaceCameraController.enableInputs,true);
  }
 }finally{ENTRY.fly=original;}
});

test('entry holds the full pixel buffer while bounding intermediate terrain refinement',()=>{
 const camera={positionWC:{x:1,y:2,z:3},directionWC:{x:0,y:0,z:-1},upWC:{x:0,y:1,z:0}};
 const budget=new CameraRenderBudget();budget.configure();
 const globe={entryActive:true,timing:{record(){},recentMs:40},renderBudget:budget,
  detail:{value:2},viewer:{camera,scene:{globe:{maximumScreenSpaceError:2}},resolutionScale:1}};
 LiveGlobe.prototype.frame.call(globe);
 assert.equal(budget.moving,false);assert.equal(globe.viewer.resolutionScale,1);
 assert.equal(globe.viewer.scene.globe.maximumScreenSpaceError,8);
 globe.detail.value=12;LiveGlobe.prototype.frame.call(globe);
 assert.equal(globe.viewer.scene.globe.maximumScreenSpaceError,12);
 globe.entryLandingReady=true;LiveGlobe.prototype.frame.call(globe);
 assert.equal(globe.viewer.scene.globe.maximumScreenSpaceError,2);
});

test('slow scripted entry frames cannot leave the first city view at a reduced buffer',()=>{
 const camera={positionWC:{x:1,y:2,z:3},directionWC:{x:0,y:0,z:-1},upWC:{x:0,y:1,z:0}};
 const budget=new CameraRenderBudget();budget.configure();
 const globe={entryActive:true,timing:{record(){},recentMs:80},renderBudget:budget,
  detail:{value:2},viewer:{camera,scene:{globe:{maximumScreenSpaceError:2}},resolutionScale:1}};
 for(let i=0;i<120;i++){
  camera.positionWC.x+=1000;
  LiveGlobe.prototype.frame.call(globe);
  assert.equal(globe.viewer.resolutionScale,1);
 }
 globe.entryActive=false;
 budget.update(camera,{now:10000,frameMs:80});
 assert.equal(budget.scale,1,'the first resting frame has the native buffer');
});

test('entry frames do not start live LOD/model loads, building work, or camera clamps',()=>{
 {
  let measured=false;
  const globe={entryActive:true,timing:{record(){measured=true;}},viewer:{},
   entityScene:{updatePositions(){throw new Error('Live render work during entry');}}};
  LiveGlobe.prototype.frame.call(globe);assert.equal(measured,true);
 }
});
test('entry completion and teardown restore input and visibility without changing layer choices',async()=>{
 const original=ENTRY.fly;
 try{
  for(const failed of [false,true]){
   let finish;const labelSuppression=[];
   ENTRY.fly=()=>new Promise((resolve,reject)=>{finish=()=>failed?reject(new Error('render failed')):resolve('complete');});
   const collection=show=>({show,isDestroyed:()=>false});
   const layer={visible:false,points:collection(false),labels:collection(false),models:collection(false),billboards:collection(true)};
   // The order of the hand-over is the whole point: what the arrival held back
   // becomes visible, the fade is run over it so it stands at nothing, and only
   // then is a frame asked for. A frame in between is drawn at full strength,
   // which is the flash that used to be seen before the network faded in.
   const order=[];
   const infrastructure=visible=>({visible,setVisible(v){this.visible=v;order.push('visibility restored');}});
   const g={motion:{cancel(){}},stopTracking(){},entityScene:{layers:{aircraft:layer}},
    placeLabels:{setSuspended(value){labelSuppression.push(value);}},
    routeLayer:infrastructure(true),vertiportLayer:infrastructure(false),
    startArrivalFade(){order.push('faded to nothing');},
    viewer:{camera:{},scene:{globe:{maximumScreenSpaceError:3},screenSpaceCameraController:{enableInputs:true},requestRender(){order.push('rendered');}}}};
   const pending=LiveGlobe.prototype.entry.call(g);
   assert.equal(g.routeLayer.visible,false);assert.equal(g.viewer.scene.screenSpaceCameraController.enableInputs,false);
   assert.equal(layer.visible,false);assert.equal(g.entryActive,true);
   assert.equal(layer.billboards.show,false,'glyphs are also suppressed during the camera arrival');
   assert.deepEqual(labelSuppression,[true]);
   // Only the hand-over is being ordered; hiding on the way in is already
   // asserted above by what the layers and collections hold.
   order.length=0;
   g.viewer.scene.globe.maximumScreenSpaceError=8;
   finish();if(failed)await assert.rejects(pending,/render failed/);else await pending;
   assert.equal(g.viewer.scene.globe.maximumScreenSpaceError,3);
   assert.equal(g.routeLayer.visible,true);assert.equal(g.vertiportLayer.visible,false);
   assert.equal(layer.points.show,false);assert.equal(layer.visible,false);
   assert.equal(layer.billboards.show,true,'original collection choices are restored');
   assert.equal(g.viewer.scene.screenSpaceCameraController.enableInputs,true);
   assert.equal(g.entryActive,false);
   assert.deepEqual(labelSuppression,[true,false]);
   assert.deepEqual(order,['visibility restored','visibility restored','faded to nothing','rendered']);
  }
 }finally{ENTRY.fly=original;}
});

test('fade hook is registered before Cesium installs its entity visualizer tick',()=>{
 const source=readFileSync(new URL('../../../../digital_twin/visualization/web/globe.js',import.meta.url),'utf8');
 assert.ok(source.indexOf('this.removeAnnotationTick=clock.onTick.addEventListener')<source.indexOf('this.viewer = new C.Viewer'));
 assert.match(source,/clockViewModel:this\.annotationClock/);
 assert.match(source,/this\.removeAnnotationTick\?\.\(\);this\.annotationClock\?\.destroy\(\)/);
});

test('initial network waits for port heights and superseded networks never draw',async()=>{
 let ready;const calls=[];
 const g={portsReady:new Promise(r=>ready=r),routeLayer:{async show(network){calls.push(network);}},
  viewer:{scene:{requestRender(){}},isDestroyed:()=>false},updateGroundScale(){}};
 const first=LiveGlobe.prototype.showRoutes.call(g,'old');
 const second=LiveGlobe.prototype.showRoutes.call(g,'new');
 await Promise.resolve();assert.deepEqual(calls,[]);
 ready();await Promise.all([first,second]);assert.deepEqual(calls,['new']);
});
test('setting a catalogue only configures live assets; it does not preload intro GLBs',()=>{
 let received;
 const g={entityScene:{setAssets(catalog){received=catalog;}}},catalog={schema_version:1,assets:[]};
 LiveGlobe.prototype.setAssets.call(g,catalog);assert.equal(received,catalog);
 assert.deepEqual(Object.keys(g),['entityScene']);
});
test('the app no longer blocks startup on intro models or exposes an intro-model badge',()=>{
 const read=name=>readFileSync(new URL(`../../../../${name}`,import.meta.url),'utf8');
 const app=read('user_application/web/app.js'),globe=read('digital_twin/visualization/web/globe.js');
 const html=read('user_application/web/index.html');
 assert.doesNotMatch(app+globe,/entryFlyby|EntryFlyby|entry_flyby|onWarmup|도입부 3D 모델|prepareEntry|entryGroundHeight/);
 assert.doesNotMatch(html,/entry-cinematic|연출용 모델/);
 const assetsBranch=app.slice(app.indexOf("if(results[0].status"),app.indexOf("if(results[1].status"));
 assert.doesNotMatch(assetsBranch,/throw new Error/);
 assert.match(assetsBranch,/report\('assets'/);assert.match(assetsBranch,/warning\(/);
});

test('entry restores shared UAM/drone/bird collections exactly once on success and failure',async()=>{
 const original=ENTRY.fly;
 try{
  for(const fail of [false,true]){
   ENTRY.fly=()=>fail?Promise.reject(new Error('entry interrupted')):Promise.resolve();
   let restores=0;
   const collection=show=>({get show(){return show;},set show(v){show=v;if(v)restores++;},isDestroyed:()=>false});
   const layer={visible:true,points:collection(true),billboards:collection(true),labels:collection(true),models:collection(true)};
   const g={motion:{cancel(){}},stopTracking(){},entityScene:{layers:{uam:layer,drone:layer,bird:layer}},
    startArrivalFade(){},viewer:{camera:{},scene:{screenSpaceCameraController:{enableInputs:true},requestRender(){}}}};
   const pending=LiveGlobe.prototype.entry.call(g);
   for(const key of ['points','billboards','labels','models'])assert.equal(layer[key].show,false);
   if(fail)await assert.rejects(pending,/entry interrupted/);else await pending;
   for(const key of ['points','billboards','labels','models'])assert.equal(layer[key].show,true,`${key} must be visible without a manual UAM toggle`);
   assert.equal(restores,4);
  }
 }finally{ENTRY.fly=original;}
});

test('a route survey is discarded if the terrain provider changes before decks settle',async()=>{
 const used=[],network={nodes:[]},g={portsReady:Promise.resolve(),routeLayer:{
  measureHeights:async()=>[18],show:async(n,s,opts)=>used.push(opts?.heights)},
  viewer:{terrainProvider:{},scene:{requestRender(){}},isDestroyed:()=>false},updateGroundScale(){}};
 const prepared=LiveGlobe.prototype.prepareRouteHeights.call(g,network);
 await LiveGlobe.prototype.showRoutes.call(g,network,null,prepared);
 g.viewer.terrainProvider={};
 await LiveGlobe.prototype.showRoutes.call(g,network,null,prepared);
 assert.deepEqual(used,[[18],undefined]);
});

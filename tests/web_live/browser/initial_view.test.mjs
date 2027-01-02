import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {aircraftReady,groundProgress,pendingView,waitForInitialView} from '../../../visualization/web/initial_view.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';
import {VertiportWorld} from '../../../visualization/web/vertiport_world.js';
import {recoverImageryTiles} from '../../../visualization/web/visual_asset_loader.js';

test('the view gate ignores parked, hidden and failed work and follows only active building tiles',()=>{
  const a={entity:{kind:'uam'},assetId:'rig',lod:'model',model:{ready:true},modelPartsPending:true};
  const globe={entityScene:{frameItems:[a],layers:{uam:{visible:true}},assets:new Map([['rig',{}]]),stats:{models:1}},
    vertiportLayer:{facilityDetail:{pendingVisible:1}},vworld3d:{near:true,enabled:true,tileset:{show:true,tilesLoaded:false}}};
  assert.equal(pendingView(globe),'preparing');
  a.lod='hidden';assert.equal(pendingView(globe),'facilities');
  a.lod='model';a.failed=true;globe.vertiportLayer.facilityDetail.pendingVisible=0;
  assert.equal(pendingView(globe),'buildings');
  globe.vworld3d.near=false;assert.equal(pendingView(globe),null);
  a.failed=false;globe.entityScene.layers.uam.visible=false;assert.equal(pendingView(globe),null);
  a.lod='hidden';globe.entityScene.layers.uam.visible=true;
  globe.entityScene.warmed=globe.entityScene.rigs=new Map([['rig',{pending:true}]]);
  assert.equal(pendingView(globe,{includeFleet:true}),null,'what is prepared for later is not in the picture');
  a.lod='model';assert.equal(pendingView(globe,{includeFleet:true}),'preparing','what the view draws is waited for');
  a.modelPartsPending=false;assert.equal(pendingView(globe,{includeFleet:true}),null);
  a.lod='hidden';
  globe.vertiportLayer.pilotDetail={pendingVisible:true};
  assert.equal(pendingView(globe),'facilities');
});

test('an aircraft drawn by its exterior is ready while its cabin rig is on the line, not while the two are exchanged',()=>{
  const item={model:{ready:true}};
  assert.equal(aircraftReady(item),true);
  item.upgrade={model:null};assert.equal(aircraftReady(item),true,'40 MB may still be on their way');
  item.upgrade.model={};assert.equal(aircraftReady(item),false,'the exchange would be seen');
  item.upgrade.reserve=true;assert.equal(aircraftReady(item),true,'a cabin kept outside the scene will not replace the exterior');
  item.upgrade={model:null,exterior:true};assert.equal(aircraftReady(item),false,'an exterior is a small file');
  item.upgrade=null;item.loading=true;assert.equal(aircraftReady(item),false);
});

test('opening the operations map waits for the first visible corridors even with names disabled',()=>{
  const routeLayer={visible:true,openingLabels:0,primitive:{ready:false}};
  const pending=()=>pendingView({routeLayer},{includeFleet:true});
  assert.equal(pending(),'routes');
  routeLayer.visible=false;
  assert.equal(pending(),null);
  routeLayer.visible=true;
  routeLayer.previousPrimitive={ready:true};
  assert.equal(pending(),null,'the old corridor is still on the map');
  routeLayer.previousPrimitive=null;
  routeLayer.primitive.ready=true;
  assert.equal(pending(),null);
  routeLayer.primitive=null;
  assert.equal(pending(),null,'an empty network has no mesh to wait for');
  routeLayer.pendingPlacement={};
  routeLayer.owned=[];
  assert.equal(pending(),'routes','a newer network may still be waiting for its first survey');
  routeLayer.owned=[{}];
  assert.equal(pending(),null,'a visible network can be remeasured in the background');
});

function event(){const listeners=new Set();return {listeners,addEventListener(fn){listeners.add(fn);return ()=>listeners.delete(fn);},emit(){for(const fn of [...listeners])fn();}};}
function setup(options={}){
  let time=0,expire,visible=true,requests=0;
  const visibility=event();
  const scene={postRender:event(),renderError:event(),camera:{changed:event()},requestRender(){requests++;}},controller=new AbortController();
  const state={imagery:'ready',terrain:'ready',tilesLoaded:true};const messages=[];
  const promise=waitForInitialView({scene,read:()=>state,onStatus:m=>messages.push(m),signal:controller.signal,now:()=>time,
    isVisible:()=>visible,onVisibilityChange:fn=>visibility.addEventListener(fn),
    setTimer:fn=>{expire=fn;return 1;},clearTimer:()=>{expire=null;},...options});
  return {scene,state,messages,promise,controller,frame(ms=200){time+=ms;scene.postRender.emit();},timeout(){expire?.();},get timer(){return expire;},
    visibility,hide(){visible=false;visibility.emit();},show(){visible=true;visibility.emit();},elapse(ms){time+=ms;},get requests(){return requests;}};
}
test('a long building wait reports actual arrivals at most twice a second and still needs a stable frame',async()=>{
  const counts=[],s=setup({onStatus:(_,state)=>counts.push(state.tiles)});
  s.state.pending='buildings';s.state.tiles=2;s.frame();
  s.state.tiles=9;s.frame(16);s.frame(600);s.frame(700);
  assert.deepEqual(counts,[2,9]);
  s.state.pending=null;s.state.tiles=0;s.frame();s.frame();s.frame(500);
  await s.promise;assert.deepEqual(counts,[2,9,0]);
});

test('the opening view distinguishes queued terrain, coverage and detail still being drawn',async()=>{
  const surface={_tilesToRender:new Array(20),_tileLoadQueueMedium:new Array(3),_tileLoadQueueHigh:[{}]};
  const map={viewer:{scene:{globe:{_surface:surface}}},globeTileRetention:{late:()=>12,bare:()=>5}};
  assert.deepEqual(groundProgress(map),{total:20,queued:4,ready:8,covered:false});
  surface._tileLoadQueueHigh.length=surface._tileLoadQueueMedium.length=0;
  map.globeTileRetention.bare=()=>0;
  const ground=groundProgress(map);
  assert.deepEqual(ground,{total:20,queued:0,ready:8,covered:true});
  assert.equal(groundProgress({viewer:{scene:{globe:{}}}}),undefined);
  const heard=[],s=setup({onStatus:(_,state)=>heard.push(state.ground?.ready)});
  Object.assign(s.state,{tilesLoaded:false,ground});
  s.frame();ground.ready=10;s.frame(16);s.frame(620);s.frame(800);
  assert.deepEqual(heard,[8,10]);
  s.state.tilesLoaded=true;delete s.state.ground;s.frame();s.frame();s.frame(540);
  await s.promise;
});

test('provider readiness alone is not enough; require stable rendered view',async()=>{
  const s=setup();let done=false;s.promise.then(()=>done=true);
  s.state.terrain='loading';s.frame();s.frame(1000);await Promise.resolve();assert.equal(done,false);
  s.state.terrain='ready';s.state.tilesLoaded=false;s.frame();await Promise.resolve();assert.equal(done,false);
  s.state.tilesLoaded=true;s.frame();s.frame();await Promise.resolve();assert.equal(done,false);
  s.frame(400);await s.promise;assert.equal(done,true);assert.equal(s.scene.postRender.listeners.size,0);assert.equal(s.timer,null);
});
test('new tile requests reset the stable frame window',async()=>{
  const s=setup();let done=false;s.promise.then(()=>done=true);
  s.frame();s.frame();s.state.tilesLoaded=false;s.frame();s.state.tilesLoaded=true;s.frame();s.frame();
  await Promise.resolve();assert.equal(done,false);s.frame(400);await s.promise;
});
test('a fresh facility, airframe or building request restarts the rendered view window',async()=>{
  const s=setup();let done=false;s.promise.then(()=>done=true);
  for(const pending of ['facilities','preparing','buildings']){
    s.state.pending=pending;s.frame(800);s.frame();s.frame(800);await Promise.resolve();
    assert.equal(done,false);s.state.pending=null;s.frame();s.frame();
  }
  s.frame(400);await s.promise;
  assert.ok(s.messages.some(m=>m.includes('시설')));
});
test('a replaced or cancelled live view cannot unlock another flight',async()=>{
  const s=setup({isCurrent:()=>false});
  s.frame();s.frame();s.frame(500);
  await assert.rejects(s.promise,{name:'AbortError'});
  assert.equal(s.scene.postRender.listeners.size,0);
});
test('timeouts never resolve as successful map readiness',async()=>{
  const s=setup();s.state.tilesLoaded=false;s.frame();const rejected=assert.rejects(s.promise,/시간/);s.timeout();await rejected;
  assert.equal(s.scene.postRender.listeners.size,0);assert.equal(s.scene.renderError.listeners.size,0);
});
test('the seconds in which a busy browser draws nothing are not held against the map, and only up to a point',async()=>{
  const s=setup();let failed=false;s.promise.catch(()=>failed=true);s.state.tilesLoaded=false;
  s.frame();s.frame(9000);s.frame(12000);s.timeout();await Promise.resolve();
  assert.equal(failed,false,'two long gaps are given back');assert.notEqual(s.timer,null);
  s.elapse(20000);s.timeout();await Promise.resolve();assert.equal(failed,false,'a gap that still lasts as well');
  s.frame();s.state.tilesLoaded=true;s.frame();s.frame();s.frame(400);await s.promise;
  const slow=setup();const rejected=assert.rejects(slow.promise,/시간/);slow.state.tilesLoaded=false;
  slow.frame();for(let k=0;k<12&&slow.timer;k++){slow.frame(20000);slow.timeout();}
  await rejected;assert.equal(slow.scene.postRender.listeners.size,0);
});
test('provider failure, imagery tile failure and WebGL failure cannot claim completion',async()=>{
  for(const bad of [{imagery:'error'},{terrain:'error'},{terrain:'unavailable'}]){
    const s=setup();Object.assign(s.state,bad);const rejected=assert.rejects(s.promise);s.frame();await rejected;assert.equal(s.timer,null);
  }
  const s=setup();const rejected=assert.rejects(s.promise,/렌더링/);s.scene.renderError.emit();await rejected;
});
test('cached tiles still require several rendered frames; abort disposes listeners',async()=>{
  const s=setup();let done=false;s.promise.then(()=>done=true);s.frame(2000);await Promise.resolve();assert.equal(done,false);
  s.frame(300);s.frame(300);await s.promise;
  const b=setup();const rejected=assert.rejects(b.promise,/취소/);b.controller.abort();await rejected;
  assert.equal(b.scene.postRender.listeners.size,0);assert.equal(b.timer,null);
});
test('hidden tabs pause the deadline without any postRender and recheck fresh frames on return',async()=>{
  const s=setup();let done=false;s.promise.then(()=>done=true);
  s.frame();s.frame();s.hide();assert.equal(s.timer,null);
  s.elapse(60000);s.show();assert.notEqual(s.timer,null);
  s.frame();await Promise.resolve();assert.equal(done,false);
  s.frame(300);s.frame(300);await s.promise;assert.equal(s.visibility.listeners.size,0);
});
test('the long frames of a covered map are for a view behind a cover, not for one that somebody looks at meanwhile',async()=>{
  const allowed=[],layer={covered:false},globe=Object.assign(Object.create(LiveGlobe.prototype),{vertiportLayer:layer,
    vertiports:Object.assign(Object.create(VertiportWorld.prototype),{layer}),tileBudget:{allow(ms){allowed.push(ms);}},
    viewer:{scene:{postRender:event(),renderError:event(),camera:{changed:event()},requestRender(){}}}});
  const waiting=async options=>{
    const controller=new AbortController(),view=globe.waitForActiveView({signal:controller.signal,...options}),covered=globe.vertiportLayer.covered;
    controller.abort();await assert.rejects(view,/취소/);
    assert.equal(globe.vertiportLayer.covered,false);
    return covered;
  };
  assert.equal(await waiting(),true);
  assert.equal(allowed.length,2);assert.ok(allowed[0]>3);assert.equal(allowed[1],undefined,'and the usual allowance after it');
  assert.equal(await waiting({inView:true}),false);
  assert.equal(allowed.length,2,'the open map keeps its short frames');
  // A record opened or shown again from the map's own window has nothing over it; a flight started from its page has.
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  const scene=app.slice(app.indexOf('waitForScene:async'),app.indexOf('deckTop:id=>'));
  assert.match(scene,/globe\.waitForFlightView\(\{signal,inView:!mapForFlight,/);
  assert.match(app,/mapForFlight=opening;[\s\S]*finally\{mapForFlight=null;cover\.close\(\);/);
});
test('flight view starts aircraft and surroundings together and keeps the cover until both have answered',async()=>{
  for(const finishFirst of ['aircraft','map','failure','close','replace']){
    const stage={},seen=[],controller=new AbortController();
    const hold=(id,{signal})=>new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      stage[id]={resolve,reject,signal};
    });
    const flight={plan:{},modelLoadGeneration:1,waitForFrame:options=>hold('aircraft',options)};
    const globe=Object.assign(Object.create(LiveGlobe.prototype),{
      flightLayer:flight,coverMap:delta=>seen.push(delta),waitForActiveView:options=>hold('map',options),
    });
    const pending=globe.waitForFlightView({signal:controller.signal,inView:false});
    assert.ok(stage.aircraft&&stage.map,'neither wait follows a previous timeout');
    assert.deepEqual(seen,[1]);
    if(finishFirst==='failure'){
      stage.aircraft.reject(Error('no model'));
      await assert.rejects(pending,/no model/);
      assert.ok(stage.map.signal.aborted);
    }else if(finishFirst==='close'){
      controller.abort();
      await assert.rejects(pending,{name:'AbortError'});
      assert.ok(stage.map.signal.aborted&&stage.aircraft.signal.aborted);
    }else{
      stage[finishFirst==='map'?'map':'aircraft'].resolve();
      await Promise.resolve();await Promise.resolve();
      assert.deepEqual(seen,[1]);
      if(finishFirst==='replace')flight.modelLoadGeneration++;
      stage[finishFirst==='map'?'aircraft':'map'].resolve();
      if(finishFirst==='replace')await assert.rejects(pending,{name:'AbortError'});
      else await pending;
    }
    assert.deepEqual(seen,[1,-1]);
  }
});

test('one late picture neither holds the first view nor takes the photo layer away',async()=>{
  const queue=[],terrain={READY:6},hidden=[];
  const provider={errorEvent:{addEventListener:()=>()=>{}},requestImage:()=>new Promise(()=>{})};
  let now=0;const stop=recoverImageryTiles(provider,{clock:()=>now});
  void provider.requestImage(1,2,3,{cancel(){}}).catch(()=>{});
  queue.push({renderable:true,data:{terrainState:6,imagery:[{loadingImagery:{x:1,y:2,level:3,imageryLayer:{imageryProvider:provider}}}]}});
  const listeners=new Set(),event={addEventListener:f=>{listeners.add(f);return ()=>listeners.delete(f);}};
  const scene={globe:{tilesLoaded:false,_surface:{_tileLoadQueueHigh:queue,_tileLoadQueueMedium:[],_tileLoadQueueLow:[]}},
    postRender:event,renderError:{addEventListener:()=>()=>{}},requestRender(){}};
  const map=Object.assign(Object.create(LiveGlobe.prototype),{C:{TerrainState:terrain},viewer:{scene},imageryStatus:'ready',coverMap(){},
    vworldImagery:{deferStalledTiles(){hidden.push(now);}}});
  let opened=false;const wait=map.waitForInitialView({stableMs:0,isVisible:()=>true,onVisibilityChange:()=>()=>{}}).then(()=>{opened=true;});
  const frame=async()=>{for(const f of [...listeners])f();await new Promise(done=>setImmediate(done));};
  for(let k=0;k<5;k++)await frame();
  assert.equal(opened,false);assert.equal(map.groundStands(),false);assert.equal(hidden.length,5);
  now=3000;for(let k=0;k<4;k++)await frame();
  await wait;assert.equal(opened,true);assert.equal(hidden.length,5,'the photo stays, its one patch is blurred until it comes');
  stop();
});

test('the watch rig can overlap the map and never extends its wait twice if the terrain goes away',async t=>{
  let time=0,ready=false,opened=false;
  const events=[],frames=new Set(),covers=[];
  const scene={postRender:{addEventListener(f){frames.add(f);return ()=>frames.delete(f);}},
    renderError:{addEventListener:()=>()=>{}},requestRender(){}};
  const map=Object.assign(Object.create(LiveGlobe.prototype),{viewer:{scene},imageryStatus:'ready',
    groundStands:()=>ready,coverMap:value=>covers.push(value)});
  t.mock.method(performance,'now',()=>time);
  const wait=map.waitForInitialView({stableMs:0,openingRig:{pending:true},isVisible:()=>true,now:()=>time,
    onVisibilityChange:()=>()=>{},onStatus:(_,s)=>events.push(s.pending)}).then(()=>{opened=true;});
  const frame=async at=>{time=at;for(const f of [...frames])f();await new Promise(done=>setImmediate(done));};
  await frame(100);ready=true;await frame(4600);
  assert.equal(events.at(-1),'preparing');
  ready=false;await frame(6900);ready=true;await frame(7600);assert.equal(opened,false);
  await frame(7801);await frame(7834);await frame(7867);
  assert.equal(opened,true);await wait;
  assert.equal(frames.size,0);assert.deepEqual(covers,[1,-1]);
});

test('the optional city trial overlaps the opening rig and a second live cover cannot restart it',async t=>{
  let time=0;
  t.mock.method(performance,'now',()=>time);
  for(const [warmPick,rig,limit] of [[true,false,1200],[true,true,3200],[false,false,0]]){
    time=0;
    const frames=new Set(),scene={postRender:{addEventListener(f){frames.add(f);return ()=>frames.delete(f);}},
      renderError:{addEventListener:()=>()=>{}},requestRender(){}};
    let opened=false,trials=0,ended=false;
    const cityArrival={preparingBlocks:true,endBlockTrial(){ended=true;}};
    const map=Object.assign(Object.create(LiveGlobe.prototype),{viewer:{scene},cityArrival,imageryStatus:'ready',
      groundStands:()=>true,prepareWatchPick:async()=>{trials++;}});
    const wait=map.waitForInitialView({stableMs:0,openingRig:{pending:rig},warmPick,isVisible:()=>true,now:()=>time,
      onVisibilityChange:()=>()=>{}}).then(()=>{opened=true;});
    const frame=async at=>{time=at;for(const f of [...frames])f();await new Promise(done=>setImmediate(done));};
    await frame(0);
    if(limit){
      await frame(limit-50);await frame(limit-1);
      assert.equal(opened,false);assert.equal(ended,false);
    }
    for(let j=0;j<4;j++)await frame(limit+j*33);
    assert.equal(opened,true);await wait;
    assert.equal(trials,Number(warmPick));assert.equal(ended,true);
    assert.equal(frames.size,0);
    ended=false;map.coverMap(1,true);
    assert.equal(ended,true);map.coverMap(-1);
  }
});

test('boot waits for view readiness before marking globe ready, without timeout-success escape',()=>{
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  assert.match(app,/await globe\.waitForInitialView\(/);
  assert.ok(app.indexOf('await globe.waitForInitialView(')<app.indexOf("report('globe'"));
  assert.doesNotMatch(app,/else \{warning\('일부 지구 영상 타일/);
});

test('watch startup checks the final camera once, reports real tiles and preserves the first-view timeout',async()=>{
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  assert.match(app,/finalOverview:monitoring/);
  assert.match(app,/if\(!finalOverview\)await globe\.waitForInitialView/);
  const raf=globalThis.requestAnimationFrame,observed=[],status=()=>{};
  globalThis.requestAnimationFrame=fn=>queueMicrotask(fn);
  try{
    const camera=Object.assign(Object.create(LiveGlobe.prototype),{
      reset(){observed.push('reset');},is2D:()=>false,opening:{stage(){observed.push('stage');}},
      waitForInitialView:async o=>{observed.push(o);throw new DOMException('slow','TimeoutError');},
      groundDrawn:()=>true
    });
    await assert.rejects(camera.stageOpening({requireReady:true,onStatus:status}),{name:'TimeoutError'});
    assert.equal(observed.length,3);
    assert.deepEqual(observed.slice(0,2),['reset','stage']);
    assert.equal(observed[2].onStatus,status);
    assert.equal(observed[2].timeoutMs,30000);
    assert.equal(observed[2].includeFleet,true);
  }finally{if(raf)globalThis.requestAnimationFrame=raf;else delete globalThis.requestAnimationFrame;}
});

test('cached views keep requesting frames until stable in explicit rendering mode',async()=>{
  const s=setup();let rendered=0;
  while(rendered<s.requests){rendered++;s.frame(200);}
  await s.promise;
  assert.equal(rendered,4);assert.equal(s.scene.camera.changed.listeners.size,0);
});

test('camera changes restart readiness instead of combining frames from different views',async()=>{
  const s=setup();let done=false;s.promise.then(()=>done=true);
  s.frame();s.frame();s.scene.camera.changed.emit();s.frame(600);
  await Promise.resolve();assert.equal(done,false);
  s.frame(300);s.frame(300);await s.promise;assert.equal(s.scene.camera.changed.listeners.size,0);
});

test('a readiness reader or status callback failure rejects promptly and disposes listeners',async()=>{
  for(const callback of ['read','onStatus']){
    const error=new Error(`${callback} failed`),s=setup({[callback]:()=>{throw error;}});
    const rejected=assert.rejects(s.promise,e=>e===error);s.frame();await rejected;
    assert.equal(s.scene.postRender.listeners.size,0);assert.equal(s.scene.renderError.listeners.size,0);
    assert.equal(s.scene.camera.changed.listeners.size,0);assert.equal(s.visibility.listeners.size,0);assert.equal(s.timer,null);
  }
});

test('a postRender callback retained by dispatch cannot keep requesting work after cancellation',async()=>{
  const s=setup(),late=[...s.scene.postRender.listeners][0];
  const rejected=assert.rejects(s.promise,/취소/);s.controller.abort();await rejected;
  const requests=s.requests;late();assert.equal(s.requests,requests);
});

test('a schedule entry waits for its snapshot, destination and GPU work even over a previously quiet map',()=>{
  const scene={layers:{uam:{visible:true}},items:new Map(),warmed:new Map()};
  const globe={entityScene:scene,destinationPreparation:{active:null}};
  const entry={includeFleet:true,scenarioEntry:true,expectAircraft:true};
  assert.equal(pendingView(globe),null);
  assert.equal(pendingView(globe,entry),'awaiting');
  scene.items.set('live',{entity:{source:'live'}});
  assert.equal(pendingView(globe,entry),'awaiting');
  assert.equal(pendingView(globe,{...entry,expectAircraft:false}),null);
  scene.items.set('day',{entity:{source:'scenario'}});
  globe.destinationPreparation.active={arrivedAt:null};
  assert.equal(pendingView(globe,entry),'arriving');
  globe.destinationPreparation.active.arrivedAt=100;
  assert.equal(pendingView(globe,entry),'preparing');
  assert.equal(pendingView(globe),null,'the destination check itself is independent');
  globe.destinationPreparation.active=null;
  scene.warmed.set('rig',{pending:true});
  assert.equal(pendingView(globe,entry),null,'the types nobody sees yet are prepared behind the open map');
  const seen={entity:{kind:'uam'},assetId:'rig',lod:'model',model:{ready:false}};
  Object.assign(scene,{frameItems:[seen],assets:new Map([['rig',{}]]),pendingModels:1});
  assert.equal(pendingView(globe,entry),'preparing');
  seen.model.ready=true;
  assert.equal(pendingView(globe,entry),null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TerrainLayer, loadWorldTerrain, configureTerrainStreaming, configureRequestBudget, motionScreenSpaceError, EyeRest, GROUND_QUEUE, GroundQueuePace, TERRAIN_SCREEN_SPACE_ERROR} from '../../../visualization/web/terrain_layer.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
function event() {
  const listeners=new Set();
  return {addEventListener(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    raise(value){for(const fn of listeners)fn(value);},get size(){return listeners.size;}};
}
function setup(load, clock=()=>0) {
  const states=[],attached=[];
  return {layer:new TerrainLayer({load,attach:p=>attached.push(p),onStatus:s=>states.push(s),clock}),states,attached};
}

test('terrain starts once, coalesces pending loads, attaches before becoming ready',async()=>{
  let done,calls=0;
  const {layer,states,attached}=setup(()=>{calls++;return new Promise(resolve=>done=resolve);});
  assert.equal(calls,0);
  assert.equal(layer.ready,false);
  const first=layer.start();const second=layer.start();
  await flush();
  assert.equal(calls,1);assert.equal(layer.ready,false);assert.equal(states.at(-1),'loading');
  const provider={errorEvent:event()};done(provider);
  assert.equal(await first,provider);assert.equal(await second,provider);
  assert.deepEqual(attached,[provider]);assert.equal(layer.provider,provider);
  assert.equal(layer.ready,true);assert.equal(states.at(-1),'ready');
  await layer.start();layer.update(1e6);assert.equal(calls,1);
  layer.destroy();
});

test('failure preserves ellipsoid and backs off from failure time before retry',async()=>{
  let now=0,fail,calls=0;
  const provider={};
  const {layer,states,attached}=setup(()=>{
    calls++;return calls===1?new Promise((_,reject)=>fail=reject):Promise.resolve(provider);
  },()=>now);
  const pending=layer.start();await flush();now=10000;fail(new Error('private URL'));
  assert.equal(await pending,null);assert.equal(layer.ready,false);assert.deepEqual(attached,[]);
  now=69999;layer.update();await flush();assert.equal(calls,1);
  now=70001;layer.update();await flush();assert.equal(calls,2);assert.equal(layer.ready,true);
  assert.deepEqual(states,['loading','error','loading','ready']);
  layer.destroy();
});

test('repeated failures increase retry delay and disabled endpoint stops retries',async()=>{
  let now=0,calls=0;
  const failed=setup(async()=>{calls++;throw Error('provider');},()=>now);
  await failed.layer.start();now=60001;await failed.layer.start();
  now=180000;await failed.layer.start();assert.equal(calls,2);
  now=180002;await failed.layer.start();assert.equal(calls,3);
  now=420003;await failed.layer.start();assert.equal(calls,4);
  now=720002;await failed.layer.start();assert.equal(calls,4);
  now=720004;await failed.layer.start();assert.equal(calls,5);
  now=1020005;await failed.layer.start();assert.equal(calls,6);
  failed.layer.destroy();
  let disabledCalls=0;
  const disabled=setup(async()=>{disabledCalls++;throw Object.assign(Error('disabled'),{disabled:true});});
  await disabled.layer.start();disabled.layer.update(1e9);await flush();
  assert.equal(disabledCalls,1);assert.equal(disabled.states.at(-1),'unavailable');
  disabled.layer.destroy();
});

test('synchronous loading failure is handled and late completion after disposal is discarded',async()=>{
  const failed=setup(()=>{throw Error('private URL');});
  assert.equal(await failed.layer.start(),null);assert.equal(failed.states.at(-1),'error');
  failed.layer.destroy();
  let done,signal,destroyed=0;
  const {layer,attached,states}=setup(options=>{signal=options.signal;return new Promise(resolve=>done=resolve);});
  const pending=layer.start();await flush();layer.destroy();
  assert.equal(signal.aborted,true);
  const statuses=states.length;done({destroy(){destroyed++;}});await pending;
  assert.deepEqual(attached,[]);assert.equal(destroyed,1);assert.equal(layer.ready,false);
  layer.update(1e9);layer.setTilesLoading(true);await layer.start();
  assert.equal(states.length,statuses);
});

test('streaming and tile errors are visible without discarding terrain; listeners are disposed',async()=>{
  const errorEvent=event(),provider={errorEvent};
  const {layer,states}=setup(async()=>provider);
  await layer.start();layer.setTilesLoading(true);assert.equal(states.at(-1),'streaming');
  errorEvent.raise({message:'sensitive upstream URL'});assert.equal(states.at(-1),'error');
  layer.setTilesLoading(false);assert.equal(states.at(-1),'error');assert.equal(layer.ready,true);
  layer.setTilesLoading(true);layer.setTilesLoading(false);assert.equal(states.at(-1),'ready');
  assert.equal(errorEvent.size,1);layer.destroy();assert.equal(errorEvent.size,0);
  assert.equal(layer.provider,null);
});

test('terrain cache policy bounds retained offscreen tiles without changing lighting',()=>{
  const globe={enableLighting:false,tileCacheSize:1000,maximumScreenSpaceError:16,preloadSiblings:true};
  configureTerrainStreaming(globe);
  assert.equal(globe.tileCacheSize,400,'a pursuit must not evict and re-download the tiles it just left');assert.equal(globe.maximumScreenSpaceError,2);
  assert.equal(globe.loadingDescendantLimit,20);assert.equal(globe.preloadSiblings,false);
  assert.equal(globe.depthTestAgainstTerrain,true);assert.equal(globe.enableLighting,false);
});

function cesium(providerLoad) {
  class Resource {constructor(options){this.url=options.url;}}
  class IonResource {constructor(endpoint,refresh){this.endpoint=endpoint;this.refresh=refresh;}}
  return {Resource,IonResource,CesiumTerrainProvider:{fromUrl:providerLoad}};
}
const endpoint={type:'TERRAIN',url:'https://assets.ion.cesium.com/1/',accessToken:'temporary-token',attributions:[]};

test('terrain loader uses same-origin token refresh, preserves credits and requests supported normals',async(t)=>{
  let request;
  t.mock.method(globalThis,'fetch',async(url,options)=>{request={url,options};return new Response(JSON.stringify(endpoint));});
  const provider={};let resource,settings;
  const C=cesium(async(r,s)=>{resource=r;settings=s;return provider;});
  assert.equal(await loadWorldTerrain(C),provider);
  assert.equal(request.url,'/api/visualization/terrain/endpoint');
  assert.equal(request.options.cache,'no-store');
  assert.equal(resource.refresh.url,request.url);assert.deepEqual(resource.endpoint,endpoint);
  assert.deepEqual(settings,{requestVertexNormals:true,requestWaterMask:false});
});

test('terrain loader reports disabled separately and never includes upstream failure bodies',async(t)=>{
  let status=404,calls=0;
  t.mock.method(globalThis,'fetch',async()=>new Response('root-secret',{status}));
  const C=cesium(async()=>{calls++;});
  await assert.rejects(loadWorldTerrain(C),error=>error.disabled===true&&!error.message.includes('root-secret'));
  status=503;
  await assert.rejects(loadWorldTerrain(C),error=>error.disabled===false&&!error.message.includes('root-secret'));
  assert.equal(calls,0);
});

test('terrain metadata timeout aborts fetch and never attaches late providers',async(t)=>{
  let fetchSignal,done,destroyed=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    fetchSignal=options.signal;return new Response(JSON.stringify(endpoint));
  });
  const C=cesium(()=>new Promise(resolve=>done=resolve));
  await assert.rejects(loadWorldTerrain(C,{timeoutMs:10}),/timeout/);
  assert.equal(fetchSignal.aborted,true);
  done({destroy(){destroyed++;}});await flush();assert.equal(destroyed,1);
});

test('terrain disposal aborts endpoint and does not start provider from its late response',async(t)=>{
  let respond,calls=0;
  t.mock.method(globalThis,'fetch',()=>new Promise(resolve=>respond=resolve));
  const C=cesium(async()=>{calls++;return {};});
  const controller=new AbortController();
  const pending=loadWorldTerrain(C,{signal:controller.signal});
  controller.abort();await assert.rejects(pending,/cancelled/);
  respond(new Response(JSON.stringify(endpoint)));await flush();assert.equal(calls,0);
  await assert.rejects(loadWorldTerrain(C,{signal:controller.signal}),/cancelled/);
});

test('the request budget gives tiles the HTTP/1 relay six connections and never queues more there',()=>{
  const scheduler={maximumRequestsPerServer:18,maximumRequests:50};
  configureRequestBudget(scheduler);
  assert.equal(scheduler.maximumRequestsPerServer,18);assert.equal(scheduler.maximumRequests,48);
  const wider={maximumRequestsPerServer:64,maximumRequests:200};
  configureRequestBudget(wider,'http://example.test:8766');
  assert.deepEqual(wider,{maximumRequestsPerServer:18,maximumRequests:48,requestsByServer:{'example.test:8766':6}});
  configureRequestBudget(undefined);
});

test('a transient terrain tile failure is retried before it is reported as an error',async()=>{
  const listeners=new Set();
  const errorEvent={addEventListener(cb){listeners.add(cb);return ()=>listeners.delete(cb);},raise(e){for(const cb of [...listeners])cb(e);}};
  const provider={errorEvent};const states=[];
  const layer=new TerrainLayer({load:async()=>provider,attach(){},onStatus:s=>states.push(s)});
  await layer.start();
  const transient={timesRetried:0,error:{statusCode:503}};
  errorEvent.raise(transient);
  assert.equal(transient.retry,true);assert.equal(layer.tileError,false,'not an error yet');
  errorEvent.raise({timesRetried:2,error:{statusCode:503}});
  assert.equal(layer.tileError,true);assert.equal(states.at(-1),'error');
});

test('World Terrain respects permanent HTTP failures when Cesium omits the exception',async()=>{
  const provider={errorEvent:event()}, {layer}=setup(async()=>provider);
  await layer.start();
  const tile=(x,description,timesRetried=0)=>({x,y:11,level:5,timesRetried,
    message:`Failed to obtain terrain tile X: ${x} Y: 11 Level: 5. Error message: "${description}"`});
  for(const detail of ['Request has failed. Status Code: 404','Request has failed. Status Code: 403']){
    const failure=tile(9,detail);
    provider.errorEvent.raise(failure);
    assert.notEqual(failure.retry,true,'the quadtree can fall back to its parent tile');
  }
  for(const detail of ['Request has failed. Status Code: 429','Request has failed. Status Code: 503',
    'Request has failed.','Unexpected resource 404','Terrain tile doesn\'t exist']){
    const transient=tile(10,detail);
    provider.errorEvent.raise(transient);
    assert.equal(transient.retry,true);
  }
  const exhausted=tile(10,'Request has failed.',2);
  provider.errorEvent.raise(exhausted);
  assert.notEqual(exhausted.retry,true);
  layer.destroy();
});

test('detail relaxes through the middle of an approach and is back to full before the landing',()=>{
  assert.equal(motionScreenSpaceError(0),TERRAIN_SCREEN_SPACE_ERROR,'nothing blurs at the click');
  assert.ok(motionScreenSpaceError(.3)>TERRAIN_SCREEN_SPACE_ERROR+5,'coarse through the fast middle');
  assert.ok(motionScreenSpaceError(.7)<motionScreenSpaceError(.3),'refining again on the way down');
  assert.equal(motionScreenSpaceError(.9),TERRAIN_SCREEN_SPACE_ERROR,'full detail before the landing');
  assert.equal(motionScreenSpaceError(1),TERRAIN_SCREEN_SPACE_ERROR);
  let previous=-Infinity;
  for(let i=0;i<=10;i++){const value=motionScreenSpaceError(i/20);assert.ok(value>=previous-1e-12);previous=value;}
  previous=Infinity;
  for(let i=10;i<=20;i++){const value=motionScreenSpaceError(i/20);assert.ok(value<=previous+1e-12);previous=value;}
});

test('the ground queue gets a share of the time and of what a picture has left over, but one millisecond while the view moves',()=>{
  const surface={_loadQueueTimeSlice:1},pace=new GroundQueuePace({_surface:surface});
  let now=1000;
  const slice=(passed,options)=>{now+=passed;pace.update(now,options);return surface._loadQueueTimeSlice;};
  slice(33);
  // Room in the picture: as much as the settings allow, and it stays there with its own time in the measurement.
  for(let i=0;i<5;i++)assert.equal(slice(33,{resting:true,cpuMs:12+(i?GROUND_QUEUE.mostMs:0)}),GROUND_QUEUE.mostMs);
  assert.equal(slice(33,{resting:false,cpuMs:12}),1,'the first moving picture already has the usual millisecond');
  assert.equal(slice(125,{resting:false,cpuMs:90}),1,'however late it is');
  // A picture without room: a share of the time that has passed, so eight pictures a second load as much as thirty.
  const quick=slice(33,{resting:true,cpuMs:40})/33;slice(33);
  const slow=slice(90,{resting:true,cpuMs:85})/90;
  assert.ok(Math.abs(quick-GROUND_QUEUE.share)<.002&&Math.abs(slow-GROUND_QUEUE.share)<.002,`${quick} and ${slow}`);
  assert.equal(slice(2000,{resting:true,cpuMs:85}),GROUND_QUEUE.mostMs,'one long pause is not made up for at once');
  assert.equal(slice(0,{resting:true}),1,'nothing measured yet: the usual');
  // A picture and its queue together stay inside the time a picture has.
  for(let cpu=0;cpu<40;cpu++){
    slice(33);
    const ms=slice(33,{resting:true,cpuMs:cpu});
    assert.ok(ms<=GROUND_QUEUE.share*33+1e-9||cpu-1+ms<=GROUND_QUEUE.pictureMs-GROUND_QUEUE.spareMs+1e-9,`${cpu} ms and ${ms}`);
  }
});

test('behind a cover the ground queue takes the warm share, and another owner\'s number is never changed',()=>{
  const surface={_loadQueueTimeSlice:1},pace=new GroundQueuePace({_surface:surface});
  pace.update(0,{resting:true,cpuMs:10});
  assert.equal(surface._loadQueueTimeSlice,5);
  pace.update(33,{covered:true,cpuMs:10});
  assert.equal(surface._loadQueueTimeSlice,6,'nobody sees a long picture there');
  pace.update(66,{covered:true,resting:true,cpuMs:10});
  assert.equal(surface._loadQueueTimeSlice,6);
  pace.update(70,{covered:true,handover:true});
  assert.equal(surface._loadQueueTimeSlice,6);
  pace.update(80,{handover:true});
  assert.equal(surface._loadQueueTimeSlice,3,'an interactive selection keeps time for the next click');
  pace.update(90,{covered:true});
  assert.equal(surface._loadQueueTimeSlice,6);
  pace.update(95,{handover:true});
  assert.equal(surface._loadQueueTimeSlice,3);
  pace.update(99,{resting:false});
  assert.equal(surface._loadQueueTimeSlice,1,'the cover lifts on a moving view');
  // A stricter number, or an engine without the field.
  surface._loadQueueTimeSlice=.5;
  pace.update(132,{resting:true,cpuMs:10});pace.update(165,{covered:true});pace.update(198,{});
  assert.equal(surface._loadQueueTimeSlice,.5);
  // Set back to the usual by whoever set it: taken up again.
  surface._loadQueueTimeSlice=1;pace.update(231,{resting:true,cpuMs:10});
  assert.equal(surface._loadQueueTimeSlice,5);
  for(const globe of [undefined,{},{_surface:{}}]){
    const other=new GroundQueuePace(globe);
    other.update(0,{resting:true,cpuMs:5});other.update(33,{covered:true});other.update(66);
    assert.equal(globe?._surface?._loadQueueTimeSlice,undefined);
  }
});

test('the eye is at rest beside a parked aircraft and not behind a flying one',()=>{
  const eye=new EyeRest(),camera={positionWC:{x:0,y:0,z:0},directionWC:{x:1,y:0,z:0},positionCartographic:{height:200}};
  let now=0;
  const step=({x=0,turn=0}={})=>{
    now+=33;camera.positionWC.x+=x;
    const angle=Math.atan2(camera.directionWC.y,camera.directionWC.x)+turn;
    camera.directionWC={x:Math.cos(angle),y:Math.sin(angle),z:0};
    return eye.observe(camera,now);
  };
  assert.equal(step(),false,'the first look tells nothing');
  assert.equal(step(),true);
  assert.equal(step({x:.02}),true,'an aircraft creeping on its stand');
  assert.equal(step({x:2}),false,'60 m/s, two metres a picture');
  assert.equal(step(),true);
  assert.equal(step({turn:.01}),false,'a turn on the spot moves the whole ground');
  // The same speed from far above is no motion the eye can see.
  camera.positionCartographic={height:9000};
  assert.equal(step({x:2}),true);
  // A long picture does not disturb a view that stands still, and hides no jump to another place.
  now+=900;assert.equal(step(),true);
  now+=900;assert.equal(step({x:200}),false);assert.equal(step(),true);
  assert.equal(eye.observe(camera,now),true,'asked twice in one picture');
  assert.equal(eye.observe({},now+33),false,'a camera without a pose is no resting one');
});

test('the map tells the ground queue, the detail and the request window when its view is at rest',()=>{
  const globe=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
  const frame=globe.slice(globe.indexOf('\n  frame() {'));
  const at=text=>{const index=frame.indexOf(text);assert.ok(index>0,text);return index;};
  assert.match(frame,/const resting=this\.eyeRest\?\.observe\(v\.camera,now\)===true&&!moving&&!this\.travelling&&!this\.entryActive&&!this\.transitioning;/);
  // Before the arrival's early return: the number of a resting view must not stay behind in a flight.
  assert.ok(at('const handover=!!this.heldPicture?.watch;')<at('this.groundPace?.update(now,'));
  assert.ok(at('this.groundPace?.update(now,{resting,covered:this.covers>0&&!interactive,handover,cpuMs:info.cpuMs});')<at('if(this.entryActive){'));
  assert.match(frame,/this\.detail\.observe\(this\.pendingTiles \?\? 0,this\.viewHeight\(\),now,\s*\{resting,onTime:/);
  // A covered cut and a view that waits for the end of its way can use the spare queue. The live chase and
  // its non-blocking watchDetail must give it back. Never queue over a pilot.
  assert.match(frame,/const waiting=this\.waitsAhead\(\),coveredPick=\(waiting\|\|Boolean\(this\.heldPicture\?\.watch\)\)&&!this\.recorder;/);
  assert.match(frame,/const arriving=\(resting\|\|coveredPick\) && !this\.resting && !this\.cockpit\?\.active && !this\.entityScene\.manualDisplay && !this\.flightLayer\?\.sample\?\.manual &&/);
  assert.match(frame,/this\.portRequests\?\.prepareCity\(atPort && !portTiles\?\.tilesLoaded \|\| arriving\);/);
});

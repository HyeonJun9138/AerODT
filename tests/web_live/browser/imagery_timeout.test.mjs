import test from 'node:test';
import assert from 'node:assert/strict';
import {LATE_PICTURE_MS,loadImageryProvider,onlyLatePictures,recoverImageryTiles} from '../../../visualization/web/visual_asset_loader.js';
import {DroneGround} from '../../../visualization/web/drone_sky.js';

async function openField(t,{longitude=126.98,world={},sheet=true}={}) {
  const requests=[],signals=[],cameras=[[],[]];
  const C={
    Cartesian3:class{},Cartesian4:class{},Matrix4:class{},Credit:class{},WebMercatorTilingScheme:class{},
    GeographicTilingScheme:class{},Cartographic:{fromDegrees:(x,y)=>({x,y})},
    Rectangle:{fromDegrees:(w,s,e,n)=>({w,s,e,n}),contains:(r,p)=>p.x>=r.w&&p.x<=r.e&&p.y>=r.s&&p.y<=r.n},
    UrlTemplateImageryProvider:class {
      constructor(options){
        Object.assign(this,options);
        const listeners=this.listeners=new Set();
        this.errorEvent={addEventListener(f){listeners.add(f);return ()=>listeners.delete(f);}};
      }
      requestImage(){}
    },
    ArcGisMapServerImageryProvider:{fromUrl:async()=>{requests.push('world');return world;}},
  };
  t.mock.method(globalThis,'fetch',async(url,{signal})=>{
    requests.push(url);signals.push(signal);
    return {ok:sheet,json:async()=>({enabled:true,minimum_level:12,maximum_level:19,version:'2025',
      bounds:{west:126.95,south:37.55,east:127,north:37.58}})};
  });
  const views=cameras.map(layers=>({scene:{requestRender(){}},imageryLayers:{
    addImageryProvider(imageryProvider,index){
      const layer={imageryProvider};layers.splice(index,0,layer);return layer;
    },
    remove(layer){assert.ok(layers.includes(layer));layers.splice(layers.indexOf(layer),1);},
  }}));
  const ground=new DroneGround(C,views);
  t.after(()=>ground.destroy());
  await ground.open({longitude,latitude:37.56},{terrain:false,photo:'vworld'});
  const source=cameras[0][1].imageryProvider;
  function fail(x,statusCode=503){
    const event={x,y:11,level:12,error:{statusCode}};
    for(const f of source.listeners)f(event);
    return event.retry;
  }
  return {cameras,requests,signals,ground,source,world,fail};
}

// A ground of a few tiles that wait for pictures of one provider, as Cesium 1.143 keeps them.
function waitingGround(t,options={}) {
  const C={TerrainState:{RECEIVING:2,READY:6},ImageryState:{TRANSITIONING:1,FAILED:5,INVALID:6}},listeners=new Set(),answers=[];
  let now=1000;
  const provider={errorEvent:{addEventListener(f){listeners.add(f);return ()=>listeners.delete(f);}},
    requestImage(x,y,level,request){return new Promise((resolve,reject)=>answers.push({x,y,level,request,resolve,reject}));}};
  const stop=recoverImageryTiles(provider,{clock:()=>now,...options});
  t.after(stop);
  const picture=(x,layer={imageryProvider:provider})=>({loadingImagery:{x,y:1,level:9,imageryLayer:layer}});
  const tile=(...pictures)=>({renderable:true,data:{terrainState:C.TerrainState.READY,imagery:pictures}});
  const surface={_tileLoadQueueHigh:[],_tileLoadQueueMedium:[],_tileLoadQueueLow:[]};
  return {C,provider,answers,stop,picture,tile,surface,globe:{_surface:surface},wait:ms=>{now+=ms;},
    ask:x=>provider.requestImage(x,1,9,{cancel(){},cancelled:false}),
    fail:x=>{const event={x,y:1,level:9,error:{statusCode:503}};for(const f of listeners)f(event);},
    late:()=>onlyLatePictures(C,{_surface:surface})};
}

test('a view waits for its pictures, but not for one that the provider is silent about',async t=>{
  const {ask,answers,wait,late,surface,tile,picture,C}=waitingGround(t);
  assert.equal(late(),false,'nothing is missing: the engine itself says so');
  void ask(1).catch(()=>{});const second=ask(2);
  surface._tileLoadQueueHigh.push(tile(picture(1),{readyImagery:{}}));surface._tileLoadQueueLow.push(tile(picture(2)));
  wait(LATE_PICTURE_MS-1);assert.equal(late(),false,'on their way');
  wait(1);assert.equal(late(),true);
  // Whatever else is still coming is waited for.
  surface._tileLoadQueueMedium.push(tile(picture(3)));assert.equal(late(),false,'a picture that has not been asked for yet');
  void ask(3).catch(()=>{});assert.equal(late(),false,'one that has just been asked for');
  surface._tileLoadQueueMedium.length=0;assert.equal(late(),true);
  const bare=tile(picture(1));bare.renderable=false;surface._tileLoadQueueMedium.push(bare);
  assert.equal(late(),false,'a tile with nothing to show meanwhile');
  bare.renderable=true;bare.data.terrainState=C.TerrainState.RECEIVING;assert.equal(late(),false,'a tile without its relief');
  surface._tileLoadQueueMedium[0]=tile({readyImagery:{}});assert.equal(late(),false,'a tile that waits for something else');
  surface._tileLoadQueueMedium[0]=tile(picture(1),picture(1,{imageryProvider:{}}));
  assert.equal(late(),false,'a picture of a provider nobody keeps an eye on');
  const elsewhere=(x,state)=>{const p=picture(x);p.loadingImagery.state=state;return p;};
  surface._tileLoadQueueMedium[0]=tile(picture(1),elsewhere(8,C.ImageryState.FAILED),elsewhere(9,C.ImageryState.INVALID));
  assert.equal(late(),true,'pictures that will never come are not waited for');
  surface._tileLoadQueueMedium[0]=tile(elsewhere(8,C.ImageryState.FAILED));
  assert.equal(late(),false,'a tile whose picture failed waits for a coarser one');
  surface._tileLoadQueueMedium[0]=tile(picture(1),elsewhere(8,C.ImageryState.TRANSITIONING));assert.equal(late(),false);
  surface._tileLoadQueueMedium.length=0;
  // It has come after all: asked for again later, it is not late from the start.
  answers[1].resolve({});await second;surface._tileLoadQueueHigh.length=0;void ask(2).catch(()=>{});
  assert.equal(late(),false);
});

test('a picture that failed is late once its first new try has had its chance, also while a further one is on its way',t=>{
  const {ask,fail,wait,late,surface,tile,picture,stop}=waitingGround(t,{fallbackDelayMs:1000});
  surface._tileLoadQueueHigh.push(tile(picture(1)));
  void ask(1).catch(()=>{});fail(1);
  assert.equal(late(),false);wait(1400);
  void ask(1)?.catch(()=>{});assert.equal(late(),false,'the new try is a moment old');
  wait(600);assert.equal(late(),true,'a second silent request does not begin the wait again');
  stop();assert.equal(late(),false,'a layer that was taken away says nothing any more');
});

test('without the engine\u2019s own lists the ground is asked in the old way',()=>{
  assert.equal(onlyLatePictures({TerrainState:{READY:6}},{}),false);
  assert.equal(onlyLatePictures({TerrainState:{READY:6}},undefined),false);
  assert.equal(onlyLatePictures({},{_surface:{_tileLoadQueueHigh:[{}]}}),false);
});

test('a burst of unavailable tiles during field entry replaces only the photo, once for both cameras',async t=>{
  const {cameras,requests,source,world,fail}=await openField(t);
  assert.deepEqual(requests,[]);
  for(const layers of cameras)layers.push({aerodtGround:true});
  assert.equal(fail(1),true);fail(1);fail(2);fail(3,404);
  assert.deepEqual(requests,[],'duplicate or permanent misses do not signal a provider outage');
  fail(4);fail(5);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests,['/api/visualization/imagery/orthophoto','world']);
  assert.equal(source.listeners.size,0);
  for(const layers of cameras){
    assert.equal(layers.length,4);
    assert.equal(layers[0].imageryProvider.maximumLevel,0);
    assert.equal(layers[1].imageryProvider,world);
    assert.equal(layers[2].imageryProvider.minimumLevel,12);
    assert.ok(layers[1].aerodtPhoto&&layers[2].aerodtPhoto&&layers[3].aerodtGround);
  }
});

test('fields outside the local sheets use the world photo without moving the field',async t=>{
  const {fail,cameras,world}=await openField(t,{longitude:129});
  fail(1);fail(2);fail(3);
  await new Promise(resolve=>setImmediate(resolve));
  for(const layers of cameras){
    assert.equal(layers.length,2);
    assert.equal(layers[1].imageryProvider,world);
  }
});

test('when World Imagery is unavailable the local sheet keeps the coarse map below it',async t=>{
  const {fail,cameras}=await openField(t,{world:null});
  fail(1);fail(2);fail(3);
  await new Promise(resolve=>setImmediate(resolve));
  for(const layers of cameras){
    assert.equal(layers[0].imageryProvider.maximumLevel,0);
    assert.equal(layers[1].imageryProvider.minimumLevel,12);
  }
});

test('when no alternate covers the field the existing retry queue remains in service',async t=>{
  const {fail,cameras,source}=await openField(t,{world:null,sheet:false});
  fail(1);fail(2);fail(3);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(fail(4),true);
  assert.equal(cameras[0][1].imageryProvider,source);
});

test('ordinary flight never swaps providers after opening, even after repeated transient errors',async t=>{
  const {ground,fail,requests}=await openField(t);
  ground.finishOpening();
  fail(1);fail(2);assert.equal(fail(3),true);
  assert.deepEqual(requests,[]);
});

for(const end of ['finishOpening','destroy'])test(end+' discards a late alternate photo',async t=>{
  let resolveWorld;
  const world=new Promise(resolve=>{resolveWorld=resolve;});
  const {ground,fail,signals,source,cameras}=await openField(t,{world});
  fail(1);fail(2);fail(3);
  ground[end]();
  assert.equal(signals[0].aborted,true);
  resolveWorld({});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(cameras[0][1].imageryProvider,source);
  assert.equal(cameras[1][1].imageryProvider,source);
});

test('both cameras share one wind displacement through pause, wind changes, speedup and a new flight',()=>{
  const air=new DroneGround({},[]);
  const samples=[[],[]];
  air.atmospheres=samples.map(log=>({syncWeather(...args){log.push(args);}}));
  const west={speed_mps:3,from_deg:270};
  air.advance({phase:'flying',time_s:21},west,100);
  air.advance({phase:'flying',time_s:23},west,350);
  const north={speed_mps:4,from_deg:0};
  air.advance({phase:'flying',time_s:23,paused:true},north,900);
  air.advance({phase:'flying',time_s:24},north,1025);
  air.advance({phase:'ready',time_s:0},north,2000);
  assert.deepEqual(samples[0],samples[1]);
  const round=seq=>seq.map(n=>Math.abs(n)<1e-6?0:Math.round(n));
  assert.deepEqual(round(samples[0][1]),[2,-6,0,3,0]);
  assert.deepEqual(round(samples[0][2]),[2,-6,0,0,-4]);
  assert.deepEqual(round(samples[0][3]),[3,-6,4,0,-4]);
  assert.deepEqual(samples[0][3],samples[0][4]);
});


test('fallback imagery also times out instead of blocking dashboard startup', async () => {
  const result = await Promise.race([
    loadImageryProvider(() => Promise.reject(new Error('offline')), () => new Promise(() => {}), 5)
      .then(() => 'resolved', () => 'rejected'),
    new Promise(resolve => setTimeout(() => resolve('hung'), 100))
  ]);
  assert.equal(result, 'rejected');
});

function imageryHarness(options={}) {
  let listener,now=0,throttled=false;
  const requests=[],failures=[];
  const provider={
    errorEvent:{addEventListener(fn){listener=fn;return ()=>{listener=null;};}},
    requestImage(x,y,level,request) {
      if(throttled)return undefined;
      return new Promise((resolve,reject)=>requests.push({x,y,level,request,resolve,reject}));
    },
  };
  const original=provider.requestImage;
  const stop=recoverImageryTiles(provider,{clock:()=>now,onFailure:e=>failures.push(e),...options});
  return {provider,original,requests,failures,stop,clock:t=>{now=t;},throttle:value=>{throttled=value;},
    fail(x,statusCode,headers={}) {
      const error={x,y:9,level:12,timesRetried:42,error:{statusCode,responseHeaders:headers}};
      listener?.(error);return error.retry===true;
    },
    draw:x=>provider.requestImage(x,9,12,{x}),
  };
}

test('a stalled overlay probes one current tile with the relay cooldown, not stale camera requests',async()=>{
  const p=imageryHarness(),request=()=>({});
  p.fail(4,503,{'Retry-After':'10'});
  p.clock(800);p.draw(4);assert.equal(p.stop.stalledProbe(),undefined);
  p.clock(2500);assert.equal(p.stop.stalledProbe(),undefined,'not seen by the current camera');
  p.draw(4);
  const probe=p.stop.stalledProbe();
  assert.equal(probe(request),undefined);
  p.clock(10500);
  const retry=probe(request);
  assert.equal(probe(request),undefined);
  p.requests.at(-1).reject({statusCode:503,responseHeaders:{'Retry-After':'20'}});
  assert.equal(await retry,false);
  p.clock(30000);assert.equal(probe(request),undefined);
  p.clock(31000);const recovered=probe(request);
  let closed=0;p.requests.at(-1).resolve({close:()=>closed++});
  assert.equal(await recovered,true);assert.equal(closed,1);
  assert.equal(p.requests.length,2);
  p.stop();assert.equal(probe(request),undefined);
});

test('retry timing belongs to the tile, honours relay cooldown and preserves scheduler deferral',async()=>{
  const p=imageryHarness();
  assert.equal(p.fail(4,503,{'Retry-After':'10'}),true);
  assert.equal(p.fail(8,408),true);
  p.clock(1000);
  assert.equal(p.draw(4),undefined);
  p.throttle(true);assert.equal(p.draw(8),undefined);
  p.throttle(false);
  const retry=p.draw(8);assert.equal(p.requests.at(-1).x,8);
  assert.equal(p.draw(8),undefined,'the second camera cannot duplicate an in-flight retry');
  p.requests.at(-1).resolve({width:256});assert.equal((await retry).width,256);
  p.clock(9900);assert.equal(p.draw(4),undefined);
  p.clock(10300);const photo=p.draw(4);p.requests.at(-1).resolve({width:256});await photo;
  assert.equal(p.requests.length,2);
  p.stop();assert.equal(p.provider.requestImage,p.original);
});

test('after three attempts a visible tile gets a slow probe; permanent misses and stale views issue no work',async()=>{
  const p=imageryHarness();
  assert.equal(p.fail(1,404),false);assert.equal(p.fail(2,403),false);
  assert.equal(p.fail(3,undefined),true);
  assert.equal(p.fail(7,429),true); // no longer drawn
  for(const t of [1000,4000,15000]){
    p.clock(t);
    const request=p.draw(3);p.requests.at(-1).reject(Error('offline'));await assert.rejects(request);
    assert.equal(p.fail(3,503),true);
  }
  assert.deepEqual(p.requests.map(r=>r.x),[3,3,3]);
  p.clock(44750);assert.equal(p.draw(3),undefined);
  p.clock(45300);const probe=p.draw(3);p.requests.at(-1).resolve({width:256});await probe;
  assert.deepEqual(p.failures.map(e=>e.x),[1,2]);
  p.stop();assert.equal(p.fail(5,503),false);
});

test('a batch of failed images cannot consume all network slots at once',async()=>{
  const p=imageryHarness();
  for(let x=0;x<8;x++)p.fail(x,0);
  p.clock(1000);const first=p.draw(0);
  assert.equal(p.draw(1),undefined,'admissions are spaced apart');
  p.clock(1060);const second=p.draw(1);
  p.clock(1120);assert.equal(p.draw(2),undefined,'only two recovery transfers per provider');
  p.requests[0].resolve({});await first;
  const third=p.draw(2);p.requests[1].resolve({});p.requests[2].resolve({});
  await Promise.all([second,third]);p.stop();
});

test('one successful outage probe releases other visible tiles while honouring their own Retry-After',async()=>{
  const p=imageryHarness({fallbackDelayMs:10000});
  for(const x of [1,2,3])p.fail(x,503,{'retry-after':'1'});
  for(const base of [1300,4400,15000]){
    for(const x of [1,2,3]){
      p.clock(base+60*x);
      const image=p.draw(x);p.requests.at(-1).reject(Error());await assert.rejects(image);
      p.fail(x,503,{'retry-after':base===15000&&x===3?'90':'1'});
    }
  }
  p.clock(46000);const first=p.draw(1);
  p.clock(46100);assert.equal(p.draw(2),undefined);
  p.requests.at(-1).resolve({});await first;
  p.clock(46400);const second=p.draw(2);p.requests.at(-1).resolve({});await second;
  assert.equal(p.draw(3),undefined,'a service recovery cannot shorten another explicit cooldown');
  p.clock(105500);const third=p.draw(3);p.requests.at(-1).resolve({});await third;p.stop();
});

test('a silent transfer releases its slot and a late bitmap cannot replace the recovered image',async()=>{
  const p=imageryHarness({clock:()=>performance.now(),timeoutMs:10});
  const request={cancel(){this.cancelled=true;}};
  const image=p.provider.requestImage(5,9,12,request);
  await assert.rejects(image,/Imagery transfer ended/);
  assert.equal(request.cancelled,true);
  assert.equal(p.draw(5),undefined,'the expired transfer must respect backoff');
  let closed=0;
  p.requests[0].resolve({close(){closed++;}});await Promise.resolve();
  assert.equal(closed,1);
  const another={cancel(){this.cancelled=true;}};
  const pending=p.provider.requestImage(6,9,12,another);
  p.stop();
  await assert.rejects(pending);assert.equal(another.cancelled,true);
});

test('a recovered neighbouring tile brings one outage probe forward without a camera move',async()=>{
  const p=imageryHarness();
  p.fail(1,503);p.fail(2,503);
  for (const base of [1000,4000,15000]) for (const x of [1,2]) {
    p.clock(base+60*x);const image=p.draw(x);
    p.requests.at(-1).reject(Error());await assert.rejects(image);p.fail(x,503);
  }
  p.clock(18000);assert.equal(p.draw(1),undefined);
  p.fail(3,503);p.clock(19000);
  const neighbour=p.draw(3);p.requests.at(-1).resolve({});await neighbour;
  p.clock(19500);const probe=p.draw(1);
  p.clock(19600);assert.equal(p.draw(2),undefined,'one early probe until confirmed');
  p.requests.at(-1).resolve({});await probe;
  p.clock(20000);const next=p.draw(2);p.requests.at(-1).resolve({});await next;p.stop();
});

test('each flight camera retires the local layer only with a drawable world root and releases its own reference',async()=>{
  const states={READY:4,FAILED:5,INVALID:6};
  const world={tilingScheme:{getNumberOfXTilesAtLevel:()=>1,getNumberOfYTilesAtLevel:()=>1}};
  const C={Cartesian3:class{},Cartesian4:class{},Matrix4:class{},ImageryState:states,
    GeographicTilingScheme:class{},UrlTemplateImageryProvider:class{},ArcGisMapServerImageryProvider:{fromUrl:async()=>world}};
  function camera() {
    const updates=new Set(),layers=[];
    const root={state:0,released:0,processStateMachine(){},releaseReference(){this.released++;}};
    const viewer={scene:{frameState:{context:{}},preUpdate:{addEventListener(f){updates.add(f);return ()=>updates.delete(f);}}},
      imageryLayers:{addImageryProvider(provider,index){
        const layer={imageryProvider:provider,getImageryFromCache(x,y,z){assert.deepEqual([x,y,z],[0,0,0]);return root;}};
        layers.splice(index,0,layer);return layer;
      },remove(layer){layers.splice(layers.indexOf(layer),1);}}};
    return {viewer,root,layers,frame:()=>{for(const f of updates)f();}};
  }
  const pilot=camera(),feed=camera(),ground=new DroneGround(C,[pilot.viewer,feed.viewer]);
  await ground.open({},{terrain:false});
  pilot.root.state=states.READY;pilot.frame();
  assert.equal(pilot.layers.length,2,'a ready flag alone cannot replace the map');
  pilot.root.texture={width:256};pilot.frame();
  assert.deepEqual(pilot.layers.map(l=>l.imageryProvider),[world]);
  feed.root.state=states.FAILED;feed.frame();
  assert.equal(feed.layers.length,2,'the second context keeps its independent geographic fallback');
  ground.destroy();ground.destroy();assert.equal(pilot.root.released,1);assert.equal(feed.root.released,1);
});

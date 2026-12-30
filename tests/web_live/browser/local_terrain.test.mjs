import test from 'node:test';
import assert from 'node:assert/strict';
import {LocalTerrainProvider,mergeHeightTile,mergeHeightTileSliced,loadLocalTerrain} from '../../../visualization/web/local_terrain_provider.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';

const rect={west:0,south:0,east:1,north:1};
const meta={bounds:[[0,0,60,60]],width:65,height:65,min_level:6,max_level:14,credit:'user',version:'v1'};
const C={HeightmapTerrainData:class {constructor(o){Object.assign(this,o);}},
  TerrainProvider:{getEstimatedLevelZeroGeometricErrorForAHeightmap:()=>100}};
function buffer(height=80,weight=1,size=65) {const v=new Float32Array(size*size*2);v.fill(height,0,size*size);v.fill(weight,size*size);return v.buffer;}
function world() {return {calls:0,tilingScheme:{tileXYToRectangle:()=>rect,ellipsoid:{},getNumberOfXTilesAtLevel:()=>2,positionToTileXY:()=>({x:0,y:0})},
  availability:{computeMaximumLevelAtPosition:()=>18},errorEvent:{},getTileDataAvailable:()=>true,
  getLevelMaximumGeometricError:()=>10,
  requestTileGeometry(){this.calls++;return Promise.resolve({interpolateHeight:()=>20});}};}

test('the first deck survey waits for both the world and local providers, but can fall back if offline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const g=Object.create(LiveGlobe.prototype);
  let worldReady,localReady,finished=false;
  g.terrain={pending:new Promise(ok=>worldReady=ok)};
  const ready=g.waitForDeckTerrain(1200).then(()=>{finished=true;});
  g.openingGround=new Promise(ok=>localReady=ok);
  worldReady();await Promise.resolve();
  assert.equal(finished,false);
  localReady();await ready;
  assert.equal(finished,true);
  g.terrain.pending=new Promise(()=>{});
  const delayed=g.waitForDeckTerrain(1200);
  t.mock.timers.tick(1200);
  await delayed;
  g.terrainFlat=true;
  await g.waitForDeckTerrain();
});

test('a route batch shares raw terrain samples but never another caller’s fallback, provider or completed read',async()=>{
  const pending=[],requests=[];
  const provider={availability:{},pointSampler:{}};
  const g=Object.create(LiveGlobe.prototype);
  g.viewer={terrainProvider:provider};
  g.C={Cartographic:{fromDegrees:(longitude,latitude)=>({longitude,latitude})},
    sampleTerrainMostDetailed:(source,positions)=>new Promise((resolve,reject)=>{
      requests.push([source,positions]);pending.push({resolve,reject});
    })};
  const points=[{longitude:127,latitude:37},{longitude:127.1,latitude:37}];
  const a=g.groundHeights(points),b=g.groundHeights(points.map(p=>({...p})),{strict:true});
  const c=g.groundHeights([...points].reverse());
  const partial=g.groundHeights([points[1],points[0],{longitude:127.1000001,latitude:37},points[1]]);
  assert.equal(requests.length,2);assert.equal(requests[0][0],provider.pointSampler);
  assert.equal(requests[1][1].length,1,'only distinct new coordinates need sampling');
  g.viewer.terrainProvider={availability:{}};
  const d=g.groundHeights(points);assert.equal(requests.length,3);
  pending[0].resolve([{height:123},{}]);pending[1].resolve([{height:78}]);pending[2].resolve([{height:8},{height:9}]);
  assert.deepEqual(await partial,[0,123,78,0]);
  assert.deepEqual(await Promise.all([a,b,c,d]),[[123,0],[123,null],[0,123],[8,9]]);
  const retry=g.groundHeights(points);pending[3].reject(new Error('terrain offline'));
  await assert.rejects(retry,/offline/);
  const after=g.groundHeights(points);pending[4].resolve([{height:44},{height:5}]);
  assert.deepEqual(await after,[44,5]);
});

test('point reads keep full DEM resolution, reserve two visible tile slots and release the queue after throttling',async()=>{
  let peak=0,inflight=0,attempts=0;
  const p=new LocalTerrainProvider(C,world(),meta,{fetchTile:(x,y,level)=>{
    if(++attempts===1)return undefined;
    assert.equal(level,14);peak=Math.max(peak,++inflight);
    return Promise.resolve().then(()=>{inflight--;return buffer(10+x);});
  },yieldWork:async()=>{}});
  const jobs=Array.from({length:28},(_,x)=>p.pointSampler.requestTileGeometry(x,0,14));
  const tiles=await Promise.all(jobs);
  assert.deepEqual(tiles.map(tile=>tile.buffer[0]),jobs.map((_,x)=>10+x));
  assert.equal(peak,4);assert.equal(p.pending,0);assert.equal(p.sampleQueue.length,0);
  assert.equal(p.pointSampler.requestTileGeometry(0,0,5) instanceof Promise,true);
});
test('height layout, blending, missing pixels and invalid wire values',()=>{
  const original={interpolateHeight:(r,x,y)=>10+x+y};
  assert.equal(mergeHeightTile(C,original,rect,buffer(80,1,2),2,0).buffer[0],80);
  assert.equal(mergeHeightTile(C,original,rect,buffer(80,0,2),2,0).buffer[0],11);
  assert.equal(mergeHeightTile(C,original,rect,buffer(80,.5,2),2,0).buffer[0],45.5);
  assert.throws(()=>mergeHeightTile(C,original,rect,new ArrayBuffer(4),2,0));
  assert.throws(()=>mergeHeightTile(C,original,rect,buffer(NaN,1,2),2,0));
});

test('sliced DEM blending preserves every height, coordinate, mask and credit',async()=>{
  const data=buffer(),view=new Float32Array(data),count=65*65;
  for(let i=0;i<count;i++){view[i]=i/10;view[count+i]=(i%5)/4;}
  let yields=0,samples=0,lastSamples=0;
  const original={interpolateHeight:(_r,x,y)=>{samples++;return 10+x+2*y;}};
  const expected=mergeHeightTile(C,original,rect,data,65,13,'credit');samples=0;
  const actual=await mergeHeightTileSliced(C,original,rect,data,65,13,'credit',{
    now:()=>0,yieldWork:async()=>{assert.ok(samples-lastSamples<=256);lastSamples=samples;yields++;}});
  assert.deepEqual(actual,expected);
  assert.equal(yields,Math.ceil(samples/256));
});

test('fully covered local heights do not incur an artificial per-pixel batch delay',async()=>{
  let yields=0;
  const tile=await mergeHeightTileSliced(C,null,rect,buffer(),65,0,null,{
    now:()=>0,yieldWork:async()=>{yields++;}});
  assert.equal(yields,1);assert.ok(tile.buffer.every(h=>h===80));
});

test('terrain CPU work yields to the time budget even before the sample cap',async()=>{
  let clock=0,yields=0;
  await mergeHeightTileSliced(C,{interpolateHeight:()=>20},rect,buffer(80,.5,2),2,0,null,{
    now:()=>clock++,yieldWork:async()=>{yields++;}});
  assert.equal(yields,2);
});

test('cancelled local terrain stops after yielding without world fallback or pending leaks',async()=>{
  const request={cancelled:false},w=world();let yields=0,fallbacks=0;
  const p=new LocalTerrainProvider(C,w,meta,{fetchTile:()=>buffer(80,.5),onFallback:()=>fallbacks++,
    yieldWork:async()=>{if(++yields===2)request.cancelled=true;}});
  await assert.rejects(p.requestTileGeometry(0,0,10,request),/cancelled/);
  assert.equal(yields,2);assert.equal(w.calls,1);assert.equal(fallbacks,0);assert.equal(p.pending,0);
});

test('covered local interior does not fetch world data, terminates at native-detail limit',async()=>{
  const w=world(),p=new LocalTerrainProvider(C,w,meta,{fetchTile:()=>Promise.resolve(buffer())});
  const tile=await p.requestTileGeometry(0,0,14);
  assert.equal(w.calls,0);assert.equal(tile.buffer[0],80);assert.equal(tile.childTileMask,0);
  assert.equal(p.getTileDataAvailable(0,0,15),false);
  assert.equal(p.availability.computeMaximumLevelAtPosition({}),14);
  assert.equal(p.pending,0);
});

test('boundary blends with the original world mesh; distant views stay untouched',async()=>{
  const w=world(),p=new LocalTerrainProvider(C,w,meta,{fetchTile:()=>Promise.resolve(buffer(80,.5))});
  assert.equal((await p.requestTileGeometry(0,0,10)).buffer[0],50);assert.equal(w.calls,1);
  assert.equal((await p.requestTileGeometry(0,0,5)).interpolateHeight(),20);assert.equal(w.calls,2);
  const outside=new LocalTerrainProvider(C,w,{...meta,bounds:[[100,20,101,21]]},{fetchTile:()=>{throw Error('must not fetch');}});
  assert.equal((await outside.requestTileGeometry(0,0,10)).interpolateHeight(),20);
});

test('a failed world request for mixed terrain is not fetched twice or replaced with zero',async()=>{
  const w=world(),failure=Object.assign(new Error('offline'),{statusCode:503}),requests=[];
  w.requestTileGeometry=(x,y,level)=>{requests.push([x,y,level]);return Promise.reject(failure);};
  const p=new LocalTerrainProvider(C,w,meta,{fetchTile:()=>buffer(80,.5),yieldWork:async()=>{}});
  await assert.rejects(p.requestTileGeometry(5,3,14),error=>error===failure);
  assert.deepEqual(requests,[[5,3,14]]);assert.equal(p.pending,0);
});

test('mixed terrain samples the nearest confirmed world ancestor at child coordinates when a child is absent or 404',async()=>{
  for(const available of [false,undefined]){
    const w=world(),requests=[],parent={west:0,south:0,east:1,north:1};
    const child={west:.25,south:0,east:.5,north:.25};
    w.tilingScheme.tileXYToRectangle=(x,y,level)=>level===12?parent:child;
    w.getTileDataAvailable=()=>available;
    w.availability.isTileAvailable=(level,x,y)=>level===12&&x===1&&y===0;
    w.requestTileGeometry=(x,y,level)=>{
      requests.push([x,y,level]);
      if(level===14)return Promise.reject(Object.assign(new Error('missing tile'),{statusCode:404}));
      assert.deepEqual([x,y,level],[1,0,12]);
      return Promise.resolve({interpolateHeight(rect,lon,lat){assert.equal(rect,parent);return 10+lon+lat;}});
    };
    const p=new LocalTerrainProvider(C,w,meta,{fetchTile:()=>buffer(80,.5),yieldWork:async()=>{}});
    const tile=await p.requestTileGeometry(5,3,14);
    assert.ok(tile instanceof C.HeightmapTerrainData);
    assert.equal(tile.buffer[0],45.25);assert.equal(tile.buffer[64],45.375);
    assert.equal(tile.buffer.at(-1),45.25);assert.equal(tile.childTileMask,0);
    assert.deepEqual(requests,available===false?[[1,0,12]]:[[5,3,14],[1,0,12]]);
  }
});

test('local failure returns world terrain, throttle returns undefined and concurrency is bounded',async()=>{
  const w=world();let warnings=0;
  const p=new LocalTerrainProvider(C,w,meta,{fetchTile:()=>Promise.reject(Error('offline')),onFallback:()=>warnings++});
  assert.equal((await p.requestTileGeometry(0,0,10)).interpolateHeight(),20);assert.equal(warnings,1);
  p.fetchTile=()=>undefined;assert.equal(p.requestTileGeometry(0,0,10),undefined);
  let done;p.fetchTile=()=>new Promise(r=>done=r);
  const first=p.requestTileGeometry(0,0,10);p.pending=6;
  assert.equal(p.requestTileGeometry(0,0,10),undefined);p.pending=1;done(buffer());await first;
  assert.equal(p.pending,0);
});

test('local view and point samples use immediate per-server admission, preserve view cancellation and fall back on real failures',async()=>{
  const w=world(),requests=[];
  let mode='saturated';
  const Cs={...C,Request:class {constructor(options){Object.assign(this,options);}},
    RequestType:{TERRAIN:1},RequestState:{CANCELLED:4},
    Resource:class {
      constructor({request}){this.request=request;requests.push(request);}
      fetchArrayBuffer(){
        if(mode==='saturated')return undefined;
        if(mode==='cancelled'){this.request.state=4;return Promise.reject(new Error('cancelled'));}
        if(mode==='offline')return Promise.reject(Object.assign(new Error('unavailable'),{statusCode:503}));
        return Promise.resolve(buffer());
      }
    }};
  let warnings=0;
  const p=new LocalTerrainProvider(Cs,w,meta,{onFallback:()=>warnings++,yieldWork:async()=>{}});
  assert.equal(p.requestTileGeometry(0,0,12),undefined);assert.equal(p.pending,0);
  mode='ok';const ground=await p.requestTileGeometry(0,0,12);
  assert.equal(ground.buffer[0],80);assert.equal(w.calls,0);
  assert.equal(requests[1].throttle,false);assert.equal(requests[1].throttleByServer,true);
  mode='cancelled';const view=new Cs.Request({throttle:false,throttleByServer:true});
  await assert.rejects(p.requestTileGeometry(0,0,12,view),/cancelled/);
  assert.equal(requests.at(-1),view);assert.equal(warnings,0);assert.equal(w.calls,0);
  mode='offline';const fallback=await p.requestTileGeometry(0,0,12);
  assert.equal(fallback.interpolateHeight(),20);assert.equal(warnings,1);assert.equal(w.calls,1);
  assert.equal(p.pending,0);
});

test('switching back to world invalidates a pending local selection',async()=>{
  let resolve;const w=world();const pending=new Promise(r=>resolve=r),attached=[];
  const g={C,worldTerrain:w,terrainRevision:0,activeTerrainSource:'world_terrain',localTerrainPending:pending,
    attachTerrain:p=>attached.push(p),onTerrainStatus:()=>{},onWarning:()=>{}};
  const local=LiveGlobe.prototype.setTerrainSource.call(g,'local_dem');
  await LiveGlobe.prototype.setTerrainSource.call(g,'world_terrain');
  resolve({local:true});await local;
  assert.equal(g.activeTerrainSource,'world_terrain');assert.deepEqual(attached,[]);
});

test('switching sources while flat updates the saved provider rather than enabling relief',()=>{
  const provider={},g={terrainFlat:true,savedTerrainProvider:null,viewer:{terrainProvider:'flat',scene:{requestRender(){}}},surface:{}};
  LiveGlobe.prototype.attachTerrain.call(g,provider);
  assert.equal(g.viewer.terrainProvider,'flat');assert.equal(g.savedTerrainProvider,provider);
});


test('conditioned DEM uses its own metadata and tile endpoint',async()=>{
  const previous=globalThis.fetch,urls=[];
  globalThis.fetch=async url=>{urls.push(url);return {ok:true,json:async()=>({...meta,enabled:true,schema_version:1})};};
  const Cesium={...C,Request:class{},RequestType:{TERRAIN:0},Resource:class{
    constructor(options){this.options=options;}
    fetchArrayBuffer(){urls.push(this.options.url);return Promise.resolve(buffer());}
  }};
  try {
    const provider=await loadLocalTerrain(Cesium,world(),{source:'conditioned'});
    assert.equal((await provider.requestTileGeometry(0,0,14)).buffer[0],80);
    assert.equal(urls[0],'/api/visualization/terrain/conditioned');
    assert.match(urls[1],/^\/api\/visualization\/terrain\/conditioned\/14\/0\/0\?v=v1$/);
    await assert.rejects(loadLocalTerrain(Cesium,world(),{source:'../private'}));
  } finally {globalThis.fetch=previous;}
});

test('conditioned selection attaches only conditioned heights and can return to world',async()=>{
  const w=world(),conditioned={},local={},attached=[];
  const g={C,worldTerrain:w,terrainRevision:0,activeTerrainSource:'world_terrain',conditionedTerrain:conditioned,localTerrain:local,
    attachTerrain:p=>attached.push(p),onTerrainStatus:()=>{},onWarning:()=>{}};
  await LiveGlobe.prototype.setTerrainSource.call(g,'conditioned_dem');
  assert.equal(g.activeTerrainSource,'conditioned_dem');assert.equal(attached.at(-1),conditioned);
  await LiveGlobe.prototype.setTerrainSource.call(g,'local_dem');
  assert.equal(attached.at(-1),local);
  await LiveGlobe.prototype.setTerrainSource.call(g,'world_terrain');
  assert.equal(g.activeTerrainSource,'world_terrain');assert.equal(attached.at(-1),w);
});

test('stale conditioned load cannot overwrite a newer local selection',async()=>{
  let resolve;const attached=[],local={},pending=new Promise(r=>resolve=r);
  const g={C,worldTerrain:world(),terrainRevision:0,activeTerrainSource:'world_terrain',conditionedTerrainPending:pending,localTerrain:local,
    attachTerrain:p=>attached.push(p),onTerrainStatus:()=>{},onWarning:()=>{}};
  const first=LiveGlobe.prototype.setTerrainSource.call(g,'conditioned_dem');
  await LiveGlobe.prototype.setTerrainSource.call(g,'local_dem');resolve({conditioned:true});await first;
  assert.equal(g.activeTerrainSource,'local_dem');assert.deepEqual(attached,[local]);
});

test('unavailable conditioned package warns and retains world without claiming it is active',async()=>{
  const previous=globalThis.fetch;globalThis.fetch=async()=>({ok:true,json:async()=>({enabled:false})});
  const attached=[],warnings=[],w=world();
  const g={C,worldTerrain:w,terrainRevision:0,activeTerrainSource:'world_terrain',
    attachTerrain:p=>attached.push(p),onTerrainStatus:()=>{},onWarning:m=>warnings.push(m)};
  try {
    await LiveGlobe.prototype.setTerrainSource.call(g,'conditioned_dem');
    assert.equal(g.activeTerrainSource,'world_terrain');assert.equal(attached[0],w);
    assert.match(warnings[0],/보정 DEM 연결 실패/);
  } finally {globalThis.fetch=previous;}
});

test('one subscriber cancelling a point sample does not cancel another or poison the next batch',async()=>{
  const calls=[],g=Object.create(LiveGlobe.prototype);
  const provider={availability:{}};
  g.viewer={terrainProvider:provider};
  g.C={Cartographic:{fromDegrees:(longitude,latitude)=>({longitude,latitude})},
    sampleTerrainMostDetailed:()=>{const d=Promise.withResolvers();calls.push(d);return d.promise;}};
  const pts=[{longitude:120,latitude:32}], abort=new AbortController();
  const a=g.groundHeights(pts,{signal:abort.signal}),b=g.groundHeights(pts);
  assert.equal(calls.length,1);
  abort.abort();calls[0].resolve([{height:74}]);
  await assert.rejects(a,{name:'AbortError'});assert.deepEqual(await b,[74]);
  const stop=new AbortController(),orphan=g.groundHeights(pts,{signal:stop.signal});
  stop.abort();calls[1].resolve([{height:4}]);await assert.rejects(orphan,{name:'AbortError'});
  assert.equal(g.pendingGround.get(provider).size,0);
});
test('point sampler shares a pending DEM tile only within the same provider and level',async()=>{
  let reads=0;
  const p=new LocalTerrainProvider(C,world(),meta,{fetchTile:async()=>{reads++;return buffer(32);},yieldWork:async()=>{}});
  const tile=()=>p.pointSampler.requestTileGeometry(1,2,14);
  const [a,b]=await Promise.all([tile(),tile()]);
  assert.equal(reads,1);assert.equal(a.buffer[42],b.buffer[42]);
  await tile();assert.equal(reads,2);
});

test('a full local tile copies all original float heights without timing every vertex',async()=>{
  const data=buffer(),view=new Float32Array(data),count=65*65;
  for(let i=0;i<count;i++)view[i]=110*Math.sin(i/97);
  let reads=0,yields=0;
  const tile=await mergeHeightTileSliced(C,null,rect,data,65,13,'credit',{
    now:()=>{reads++;return 1;},yieldWork:async()=>{yields++;}});
  assert.equal(yields,1);assert.ok(reads<100,'a time check per local vertex slowed every route tile');
  assert.deepEqual([...tile.buffer],[...view.subarray(0,count)]);
  assert.equal(tile.childTileMask,13);assert.deepEqual(tile.credits,['credit']);
  for(const i of [count-1,2*count-1]){
    const original=view[i];view[i]=NaN;
    await assert.rejects(mergeHeightTileSliced(C,null,rect,data,65,0,null,{yieldWork:async()=>{}}));
    view[i]=original;
  }
});

test('group only native DEM point reads and bound the two parallel transfers',async()=>{
  const w=world(),releases=[],groups=[],singles=[];
  const p=new LocalTerrainProvider(C,w,{...meta,sample_batch:1},{
    fetchSamples:(jobs)=>new Promise(resolve=>{
      groups.push(jobs.map(({x})=>x));
      releases.push(()=>{
        const bytes=new Uint8Array(jobs.length*65*65*8);
        jobs.forEach(({x},i)=>bytes.set(new Uint8Array(buffer(10+x,x===3?.5:1)),i*65*65*8));
        resolve(bytes.buffer);
      });
    }),
    fetchTile:x=>{singles.push(x);return Promise.resolve(buffer(100+x));},yieldWork:async()=>{},
  });
  const get=i=>p.pointSampler.requestTileGeometry(i,0,14);
  const jobs=Array.from({length:35},(_,i)=>get(i));
  assert.equal(get(7),jobs[7]);
  const real=await p.pointSampler.requestTileGeometry(2,0,14,{});
  assert.equal(real.buffer[0],102);assert.equal(groups.length,2);
  releases[1]();await jobs[17];assert.equal(groups.length,3);
  releases[0]();releases[2]();
  const data=await Promise.all(jobs);
  assert.deepEqual(data.map(t=>t.buffer[0]),jobs.map((_,i)=>i===3?16.5:10+i));
  assert.deepEqual(groups.map(g=>g.length),[12,12,11]);assert.deepEqual(singles,[2]);
  assert.equal(w.calls,1);assert.equal(p.pending,0);assert.equal(p.activePacks,0);
  assert.equal(p.sampleQueue.length,0);
});
test('bad or unavailable group falls back once to individual DEM reads, preserving request order',async()=>{
 for(const error of [false,true]){
   let attempts=0;const w=world(),singles=[];
   const p=new LocalTerrainProvider(C,w,{...meta,sample_batch:1},{
     fetchSamples:async()=>{attempts++;if(error)throw Error('older relay');return buffer(32);},
     fetchTile:x=>{singles.push(x);return Promise.resolve(buffer(x+100));},
   });
   const read=()=>Promise.all([5,1,3].map(x=>p.pointSampler.requestTileGeometry(x,0,14)));
   for(let i=0;i<2;i++)assert.deepEqual((await read()).map(t=>t.buffer[0]),[105,101,103]);
   assert.equal(attempts,1);assert.deepEqual(singles,[5,1,3,5,1,3]);
   assert.equal(w.calls,0);assert.equal(p.activePacks,0);
 }
});

function cellSampler(fetchCells,more={}){
  const fallback=[];
  const lib={...C, Cartographic:{fromDegrees:(longitude,latitude)=>({longitude,latitude})},
    sampleTerrainMostDetailed:(source,positions)=>{
      fallback.push({source,points:positions.map(q=>q.longitude)});
      return Promise.resolve(positions.map(q=>({...q,height:q.longitude+999})));
    },
    HeightmapTerrainData:class{
      constructor({buffer,width}){this.values=buffer;assert.equal(width,65);}
      // A linear plane is the same on both triangles.
      interpolateHeight(r,x,y){
        assert.equal(r,rect);
        const col=Math.min(63,Math.trunc(64*x)),row=63-Math.min(63,Math.trunc(64*y));
        const i=row*65+col,v=this.values;
        assert.deepEqual([v[i],v[i+1],v[i+65],v[i+66]],[i,i+1,i+65,i+66]);
        return v[i]+(x*64-col)+(64-y*64-row)*65;
      }
    }};
  const provider=new LocalTerrainProvider(lib,world(),{...meta,sample_cells:1,...more},{fetchCells});
  const g=Object.create(LiveGlobe.prototype);Object.assign(g,{C:lib,viewer:{terrainProvider:provider}});
  return {provider,g,fallback};
}
function plane(cells){
  const result=new Float32Array(8*cells.length);
  cells.forEach(({x,y,col,row},index)=>{
    assert.equal(x+y,0);const i=row*65+col;
    result.set([i,i+1,i+65,i+66,1,1,1,1],index*8);
  });
  return result.buffer;
}

test('height reads fetch just four native vertices and ask Cesium to interpolate on the original rectangle',async()=>{
  const batches=[];
  const {g,fallback}=cellSampler(async a=>{batches.push(a);return plane(a);});
  const points=[[0,0],[1,1],[0,1],[1,0],[.5,.5],[.501,.502],[.505,.501],[.5,.5]].map(([longitude,latitude])=>({longitude,latitude}));
  const heights=await g.groundHeights(points,{strict:true});
  assert.ok(points.every((p,i)=>Math.abs(heights[i]-(64*p.longitude+64*(1-p.latitude)*65))<1.e-10));
  assert.deepEqual(batches.map(a=>a.map(c=>[c.col,c.row])),[[[0,63],[63,0],[0,0],[63,63],[32,31]]]);
  assert.equal(fallback.length,0);
});

test('a feathered cell and a missing height retain the old world blend, order and per-provider fallback',async()=>{
  const {provider,g,fallback}=cellSampler(async rows=>{
    const ar=plane(rows),v=new Float32Array(ar);v[7]=.999;v[17]=NaN;return ar;
  });
  const points=[.2,.5,.7,.2].map(longitude=>({longitude,latitude:.5}));
  assert.deepEqual(await g.groundHeights(points),[999.2,2112,999.7,999.2]);
  assert.equal(fallback.length,1);assert.equal(fallback[0].source,provider.pointSampler);
  assert.deepEqual(fallback[0].points,[.2,.7]);
});

test('covered deck placement can pipeline four small DEM reads and backs off when the map is shown',async()=>{
  const batches=[],releases=[];
  let active=0;
  const {g,fallback}=cellSampler(a=>new Promise(res=>{
    batches.push(a);active++;releases.push(()=>{active--;res(plane(a));});
  }));
  const points=Array.from({length:512},(_,i)=>({longitude:i%64/64,latitude:Math.floor(i/64)/64}));
  g.covers=1;
  const task=g.groundHeights(points);
  await new Promise(setImmediate);
  assert.equal(active,4);assert.equal(batches.length,4);
  g.covers=0;
  releases.pop()();releases.pop()();await new Promise(setImmediate);
  assert.equal(active,2);
  while(releases.length){releases.pop()();await new Promise(setImmediate);assert.ok(active<=2);}
  assert.equal(batches.length,8);
  assert.ok(batches.every(a=>a.length===64));
  assert.deepEqual(await task,points.map(p=>64*p.longitude+64*(1-p.latitude)*65));
  assert.equal(fallback.length,0);
});
test('independent surveys share at most two small cell transfers and keep the full terrain request separate',async()=>{
  const batches=[],releases=[];
  let active=0,max=0;
  const {g,fallback}=cellSampler(a=>new Promise(res=>{
    active++;max=Math.max(max,active);
    batches.push(a);releases.push(()=>{active--;res(plane(a));});
  }));
  const points=Array.from({length:255},(_,i)=>({longitude:i%64/64,latitude:Math.floor(i/64)/64}));
  const tasks=[g.groundHeights(points.slice(0,161)),g.groundHeights(points.slice(161))];
  await new Promise(setImmediate);
  assert.equal(batches.length,2);
  while(releases.length){releases.pop()();await new Promise(setImmediate);}
  assert.equal(max,2);assert.equal(batches.length,4);
  assert.ok(batches.every(a=>a.length<=64));
  assert.deepEqual((await Promise.all(tasks)).flat(),points.map(p=>64*p.longitude+64*(1-p.latitude)*65));
  assert.equal(fallback.length,0);
});

test('old servers, absent interpolation and invalid cell groups use the established sample path',async()=>{
  for(const mode of ['old','library','bad','failed']){
    let count=0;
    const {g,fallback}=cellSampler(async()=>{count++;if(mode==='failed')throw Error('offline');return new ArrayBuffer(24);},
      {sample_cells:mode==='old'?undefined:1});
    if(mode==='library')g.C.HeightmapTerrainData=C.HeightmapTerrainData;
    for(let i=0;i<2;i++)assert.deepEqual(await g.groundHeights([{longitude:.24,latitude:.37}]),[999.24]);
    assert.equal(fallback.length,2);
    assert.equal(count,mode==='old'||mode==='library'?0:1);
  }
});

test('one synchronous survey of several decks transfers shared corners once and settles readers in batches',async()=>{
  const sizes=[],{g}=cellSampler(async jobs=>{sizes.push(jobs.length);return plane(jobs);});
  const tasks=Array.from({length:31},(_,j)=>g.groundHeights([{latitude:.5,longitude:(j+.5)/64},{latitude:.5,longitude:(j+.75)/64}]));
  const out=await Promise.all(tasks);
  assert.deepEqual(out[30],[2110.5,2110.75]);
  assert.deepEqual(sizes,[31]);
  const x=await g.groundHeights([{latitude:.5,longitude:.75/64}]);
  assert.deepEqual(x,[2080.75]);
  assert.deepEqual(sizes,[31,1],'never reuse a completed read');
});

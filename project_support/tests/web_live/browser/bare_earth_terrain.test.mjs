// Bare-earth terrain (FABDEM) on the map: its own endpoint, the geoid it carries, and the
// V-World city stood on it by the geoid alone (ADR 20261119_bare_earth_terrain).
import test from 'node:test';
import assert from 'node:assert/strict';
import {LocalTerrainProvider,LOCAL_TERRAIN_SOURCES,geoidHeight,loadLocalTerrain} from '../../../../digital_twin/visualization/web/local_terrain_provider.js';
import {BARE_EARTH_BASE_OFFSET,vworldBuildingLift,VWORLD_HEIGHT_OFFSET} from '../../../../digital_twin/visualization/web/building_streaming.js';
import {LiveGlobe} from '../../../../digital_twin/visualization/web/globe.js';
import {TwinningMonitorMap,loadMonitorTerrain} from '../../../../digital_twin/visualization/web/twinning_monitor_map.js';
import {yieldTerrainWork} from '../../../../digital_twin/visualization/web/terrain_work_yield.js';

// A 3x2 geoid grid west 126, north 38, every half degree.
const geoid={model:'EGM96',west:126,north:38,dx:.5,dy:.5,width:3,height:2,values:[22,23,24,24,25,26]};
const meta={enabled:true,schema_version:1,width:65,height:65,min_level:6,max_level:14,bounds:[[126,37,127,38]],
  credit:'FABDEM',version:'b1',surface:'bare_earth',geoid};
const rect={west:0,south:0,east:1,north:1};
const C={HeightmapTerrainData:class {constructor(o){Object.assign(this,o);}},
  TerrainProvider:{getEstimatedLevelZeroGeometricErrorForAHeightmap:()=>100},Credit:class {constructor(t){this.text=t;}}};
function world(){return {tilingScheme:{tileXYToRectangle:()=>rect,ellipsoid:{},getNumberOfXTilesAtLevel:()=>2,positionToTileXY:()=>({x:0,y:0})},
  availability:{computeMaximumLevelAtPosition:()=>18},errorEvent:{},getTileDataAvailable:()=>true,getLevelMaximumGeometricError:()=>10,
  requestTileGeometry:()=>Promise.resolve({interpolateHeight:()=>20})};}

test('the bare-earth package is a source of its own, next to the user and conditioned ones',()=>{
  assert.deepEqual(LOCAL_TERRAIN_SOURCES,['local','conditioned','bare_earth']);
  const urls=[];
  const Cesium={...C,Request:class{},RequestType:{TERRAIN:0},Resource:class{constructor(o){urls.push(o.url);}fetchArrayBuffer(){return Promise.resolve(null);}}};
  new LocalTerrainProvider(Cesium,world(),meta,{source:'bare_earth'}).fetchTile(3,4,12);
  assert.deepEqual(urls,['/api/visualization/terrain/bare_earth/12/3/4?v=b1']);
  assert.throws(()=>new LocalTerrainProvider(C,world(),meta,{source:'../elsewhere'}),/Unknown terrain source/);
});

test('loading asks the bare-earth metadata and keeps what it says about the ground',async()=>{
  const previous=globalThis.fetch,asked=[];
  globalThis.fetch=async url=>{asked.push(url);return {ok:true,json:async()=>meta};};
  try{
    const provider=await loadLocalTerrain(C,world(),{source:'bare_earth'});
    assert.deepEqual(asked,['/api/visualization/terrain/bare_earth']);
    assert.equal(provider.metadata.surface,'bare_earth');assert.equal(provider.localCredit.text,'FABDEM');
  }finally{globalThis.fetch=previous;}
});

test('the geoid under a place is read off the grid the metadata carries',()=>{
  assert.equal(geoidHeight(meta,126,38),22);
  assert.equal(geoidHeight(meta,127,37.5),26);
  assert.equal(geoidHeight(meta,126.25,37.75),23.5,'bilinear between the four around it');
  assert.equal(geoidHeight(meta,125.9,37.8),null,'outside the grid there is no answer');
  assert.equal(geoidHeight({},126.5,37.6),null);
  assert.equal(geoidHeight({geoid:{...geoid,values:[22,null,24,24,25,26]}},126.2,37.8),null,'a missing point is not made up');
});

test('on bare earth the V-World city goes up by the geoid and the measured remainder; on any other ground by the operator correction',()=>{
  const bare={metadata:meta},at={longitude:126.25,latitude:37.75};
  assert.equal(BARE_EARTH_BASE_OFFSET,3);
  assert.equal(vworldBuildingLift(bare,32,at),26.5,'23.5 of geoid and 3');
  assert.equal(vworldBuildingLift(bare,32,{longitude:126.333,latitude:37.6}),27.3,'27.27, rounded to 0.1 m');
  assert.equal(vworldBuildingLift(bare,40,{longitude:120,latitude:30}),40,'off the grid the correction stands');
  assert.equal(vworldBuildingLift({metadata:{...meta,surface:'surface'}},40,at),40);
  assert.equal(vworldBuildingLift({},500,at),100,'clamped as before');
  assert.equal(vworldBuildingLift(null,undefined,at),VWORLD_HEIGHT_OFFSET);
});

test('the map takes bare earth as a choice, attaches it, and says so in its own words when it is missing',async()=>{
  const w=world(),bare={metadata:meta},attached=[];
  const g={C,worldTerrain:w,terrainRevision:0,activeTerrainSource:'world_terrain',bareEarthTerrain:bare,
    attachTerrain:p=>attached.push(p),onTerrainStatus:()=>{},onWarning:()=>{}};
  await LiveGlobe.prototype.setTerrainSource.call(g,'bare_earth_dem');
  assert.equal(g.activeTerrainSource,'bare_earth_dem');assert.equal(attached.at(-1),bare);
  await LiveGlobe.prototype.setTerrainSource.call(g,'world_terrain');
  assert.equal(attached.at(-1),w);
  const previous=globalThis.fetch,warnings=[],asked=[];
  globalThis.fetch=async url=>{asked.push(url);return {ok:true,json:async()=>({enabled:false})};};
  const missing={...g,bareEarthTerrain:null,activeTerrainSource:'world_terrain',onWarning:m=>warnings.push(m)};
  try{
    await LiveGlobe.prototype.setTerrainSource.call(missing,'bare_earth_dem');
    assert.deepEqual(asked,['/api/visualization/terrain/bare_earth']);
    assert.equal(missing.activeTerrainSource,'world_terrain');assert.match(warnings[0],/맨땅 지형 연결 실패/);
  }finally{globalThis.fetch=previous;}
});

test('attaching a ground re-lifts the V-World city by what that ground needs',()=>{
  let lifted=0;
  const g={terrainFlat:false,viewer:{terrainProvider:null,scene:{requestRender(){}}},surface:{},liftVWorldBuildings(){lifted++;}};
  LiveGlobe.prototype.attachTerrain.call(g,{metadata:meta});
  assert.equal(lifted,1);
});

test('the monitoring map stands on bare earth where the server has it, World Terrain otherwise',async()=>{
  const w={world:true},bare={bare:true};
  assert.equal(await loadMonitorTerrain(C,{loadWorld:async()=>w,loadPackaged:async(_C,base,o)=>{assert.equal(base,w);assert.equal(o.source,'bare_earth');return bare;}}),bare);
  assert.equal(await loadMonitorTerrain(C,{loadWorld:async()=>w,loadPackaged:async()=>{throw new Error('Local DEM unavailable');}}),w);
  assert.equal(await loadMonitorTerrain(C,{loadWorld:async()=>null,loadPackaged:async()=>assert.fail('no world, nothing to lay it on')}),null);
});

test('a map hands its own blending queue through to the bare-earth tiles, others get the shared one',async()=>{
  const queue=async()=>{};let handed='unset';
  await loadMonitorTerrain(C,{yieldWork:queue,loadWorld:async()=>({}),loadPackaged:async(_C,_w,o)=>{handed=o.yieldWork;return {};}});
  assert.equal(handed,queue);
  const previous=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>meta});
  try {
    assert.equal((await loadLocalTerrain(C,world(),{source:'bare_earth',yieldWork:queue})).yieldWork,queue);
    assert.equal((await loadLocalTerrain(C,world(),{source:'bare_earth'})).yieldWork,yieldTerrainWork);
  } finally {globalThis.fetch=previous;}
});

test('the monitoring map lifts its V-World city where the vehicle started',()=>{
  const map=Object.create(TwinningMonitorMap.prototype);
  const up={x:0,y:0,z:1};
  const Cartesian3=Object.assign(function(){},{fromDegrees:()=>({}),multiplyByScalar:(v,s,r)=>Object.assign(r,{x:v.x*s,y:v.y*s,z:v.z*s})});
  map.C={Ellipsoid:{WGS84:{geodeticSurfaceNormal:()=>({...up})}},Cartesian3,
    Matrix4:Object.assign(function(){},{fromTranslation:v=>({lift:v.z}),clone:m=>m,IDENTITY:{}})};
  map.widget={scene:{requestRender(){}}};map.terrain={metadata:meta};
  map.buildings={aerodtBakedLift:32};map.origin={longitude:126.25,latitude:37.75};
  map.liftCity();
  assert.equal(map.buildings.aerodtLift.metres,26.5);
  assert.ok(Math.abs(map.buildings.modelMatrix.lift-(26.5-32))<1e-9,'the difference from the lift baked at load');
  map.terrain={};map.liftCity();
  assert.equal(map.buildings.aerodtLift.metres,32,'on World Terrain the usual correction');
});

test('a read that did not arrive is asked again until the wanted ground is attached; a missing package is not',async()=>{
  // 2026-11-25: with a day running, the metadata read could time out behind the building tiles when the map opened,
  // and the map then drew World Terrain (roofs as hills) for the whole session.
  const previousFetch=globalThis.fetch,previousTimer=globalThis.setTimeout,warnings=[],attached=[],timers=[];
  let failing=true,asked=0;
  globalThis.fetch=async()=>{asked++;if(failing)throw new Error('timed out');return {ok:true,json:async()=>meta};};
  // the retry pauses are held here and run by hand; the read's own 10 s time limit is left to the real clock
  globalThis.setTimeout=(fn,ms)=>{if(ms>=2000&&ms!==10000){timers.push([fn,ms]);return 0;}const t=previousTimer(fn,ms);t.unref?.();return t;};
  const g={C,worldTerrain:world(),terrainRevision:0,terrainSource:'world_terrain',activeTerrainSource:'world_terrain',
    attachTerrain:p=>attached.push(p),onTerrainStatus:()=>{},onWarning:m=>warnings.push(m)};
  g.setTerrainSource=LiveGlobe.prototype.setTerrainSource;
  try{
    await g.setTerrainSource('bare_earth_dem');
    assert.equal(g.activeTerrainSource,'world_terrain');assert.equal(attached.length,0,'World Terrain is already attached: nothing is rebuilt');
    assert.equal(warnings.length,1);assert.match(warnings[0],/맨땅 지형 연결 실패.*다시 시도/);
    assert.deepEqual(timers.map(t=>t[1]),[2000]);
    timers.shift()[0]();await new Promise(r=>previousTimer(r,5));          // the second try fails too
    assert.equal(warnings.length,1,'said once');assert.deepEqual(timers.map(t=>t[1]),[4000],'and waits longer');
    failing=false;timers.shift()[0]();await new Promise(r=>previousTimer(r,5));
    assert.equal(g.activeTerrainSource,'bare_earth_dem');assert.equal(attached.at(-1).metadata.surface,'bare_earth');
    assert.equal(asked,3);assert.equal(timers.length,0);
    // the operator chose another ground meanwhile: a pending retry does nothing
    const other={...g,bareEarthTerrain:null,bareEarthTerrainPending:null,activeTerrainSource:'world_terrain',terrainRetries:0};
    failing=true;await other.setTerrainSource('bare_earth_dem');
    await other.setTerrainSource('world_terrain');const before=asked;
    timers.shift()[0]();await new Promise(r=>previousTimer(r,5));
    assert.equal(asked,before);
    // a server that says it has no package is final
    globalThis.fetch=async()=>({ok:true,json:async()=>({enabled:false})});
    const missing={...g,bareEarthTerrain:null,bareEarthTerrainPending:null,activeTerrainSource:'world_terrain',terrainRetries:0};
    await missing.setTerrainSource('bare_earth_dem');
    assert.equal(timers.length,0,'no retry');assert.match(warnings.at(-1),/기존 Cesium 지형 유지/);
  }finally{globalThis.fetch=previousFetch;globalThis.setTimeout=previousTimer;}
});

test('a covered tile that fails once is read again before a World Terrain tile stands in for it',async()=>{
  const tile=()=>{const v=new Float32Array(65*65*2);v.fill(80,0,65*65);v.fill(1,65*65);return v.buffer;};
  const covered={...meta,bounds:[[0,0,57,57]]};          // the test world's one tile spans 0..1 rad
  let calls=0,fallbacks=0;const w=world();let worldCalls=0;w.requestTileGeometry=()=>{worldCalls++;return Promise.resolve({interpolateHeight:()=>20});};
  const once=new LocalTerrainProvider(C,w,covered,{source:'bare_earth',retryDelayMs:1,onFallback:()=>fallbacks++,
    fetchTile:()=>++calls===1?Promise.reject(new Error('network')):Promise.resolve(tile())});
  const data=await once.requestTileGeometry(0,0,12);
  assert.equal(data.buffer[0],80);assert.equal(calls,2);assert.equal(fallbacks,0);assert.equal(worldCalls,0);assert.equal(once.pending,0);
  const never=new LocalTerrainProvider(C,w,covered,{source:'bare_earth',retryDelayMs:1,onFallback:()=>fallbacks++,
    fetchTile:()=>Promise.reject(new Error('network'))});
  await never.requestTileGeometry(0,0,12);
  assert.equal(fallbacks,1,'twice failed: the World Terrain tile, as before');assert.equal(worldCalls,1);
});

test('a map opened on bare earth attaches it in World Terrain\'s place, and World Terrain quietly if the server has none',async()=>{
  const previous=globalThis.fetch,warnings=[],attached=[];
  const open=()=>({C,worldTerrain:world(),terrainRevision:0,terrainSource:'bare_earth_dem',activeTerrainSource:'world_terrain',attachedTerrain:null,
    openingTerrain:true,onTerrainStatus:()=>{},onWarning:m=>warnings.push(m),
    attachTerrain(p){this.attachedTerrain=p;attached.push(p);},setTerrainSource:LiveGlobe.prototype.setTerrainSource});
  try{
    globalThis.fetch=async()=>({ok:true,json:async()=>meta});
    const g=open();await g.setTerrainSource('bare_earth_dem',{opening:true});
    assert.equal(attached.length,1,'one ground attached, not two');assert.equal(attached[0].metadata.surface,'bare_earth');
    assert.equal(g.activeTerrainSource,'bare_earth_dem');assert.equal(g.openingTerrain,true);
    await g.setTerrainSource('bare_earth_dem');                 // the settings then name the same ground: nothing more to do
    assert.equal(attached.length,1);assert.equal(g.openingTerrain,false);
    globalThis.fetch=async()=>({ok:true,json:async()=>({enabled:false})});
    const none=open();attached.length=0;await none.setTerrainSource('bare_earth_dem',{opening:true});
    assert.equal(attached[0],none.worldTerrain);assert.equal(none.activeTerrainSource,'world_terrain');
    assert.deepEqual(warnings,[],'nobody chose this ground yet: no warning');
    await none.setTerrainSource('world_terrain');assert.equal(attached.length,1,'World Terrain is attached already');
  }finally{globalThis.fetch=previous;}
});

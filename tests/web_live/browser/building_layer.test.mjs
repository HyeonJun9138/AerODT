import test from 'node:test';
import assert from 'node:assert/strict';
import {BuildingLayer,loadOsmBuildings,LEAVING_BYTES} from '../../../visualization/web/building_layer.js';
const MB=1024*1024;
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function setup(load){const states=[];const added=[];return {layer:new BuildingLayer({load,attach:t=>added.push(t),onStatus:s=>states.push(s)}),states,added};}
test('buildings are lazy, use altitude hysteresis, reuse hidden tileset',async()=>{
 let calls=0;const tiles={show:false,trimLoadedTiles(){this.trimmed=true;}};
 const {layer,added}=setup(async()=>{calls++;return tiles;});
 layer.update(23000000);assert.equal(calls,0);
 layer.update(15000);layer.update(14000);await flush();assert.equal(calls,1);assert.equal(added.length,1);assert.equal(tiles.show,true);
 layer.update(22000);assert.equal(tiles.show,true);
 layer.update(26000);assert.equal(tiles.show,false);assert.equal(tiles.trimmed,undefined,'a quick overview retains the nearby city');
 layer.update(10000);assert.equal(tiles.show,true);assert.equal(calls,1);
 layer.setEnabled(false);assert.equal(tiles.show,false);assert.equal(tiles.trimmed,true,'explicit disable still releases tiles');
});
// Cesium frees what weighs more than `cacheBytes` at the end of every frame.
function weighty(held=600,kept=600){
 const tiles={show:false,cacheBytes:kept*MB,totalMemoryUsageInBytes:held*MB,trims:0,freed:[],trimLoadedTiles(){this.trims++;this.totalMemoryUsageInBytes=0;}};
 const frame=()=>{const left=Math.min(tiles.totalMemoryUsageInBytes,tiles.cacheBytes);tiles.freed.push((tiles.totalMemoryUsageInBytes-left)/MB);tiles.totalMemoryUsageInBytes=left;};
 return {tiles,frame};
}
test('sustained distant viewing lets go of the city in steps after retention and a return cancels the deadline',async()=>{
 const {tiles,frame}=weighty(),{layer}=setup(async()=>tiles),pass=(height,now)=>{layer.update(height,now);frame();};
 pass(1000,0);await flush();pass(100000,1000);pass(1000,14000);
 pass(100000,20000);pass(100000,34999);
 assert.equal(tiles.totalMemoryUsageInBytes,600*MB,'nothing goes before the time is up');
 for(let now=35000;now<45000;now+=200)pass(100000,now);
 assert.equal(tiles.totalMemoryUsageInBytes,0);assert.equal(tiles.trims,0);
 assert.ok(Math.max(...tiles.freed)*MB<=LEAVING_BYTES,'no frame takes down the whole city');
 pass(1000,60000);assert.equal(tiles.show,true);assert.equal(tiles.cacheBytes,600*MB,'the next city is kept as this one was');
});
test('a return in the middle of leaving keeps what is left, and an amount set meanwhile stands',async()=>{
 const {tiles,frame}=weighty(),{layer}=setup(async()=>tiles),pass=(height,now)=>{layer.update(height,now);frame();};
 pass(1000,0);await flush();pass(100000,1000);
 for(let now=16000;now<17000;now+=200)pass(100000,now);
 const left=tiles.totalMemoryUsageInBytes;assert.ok(left>0&&left<600*MB);
 pass(1000,17200);assert.equal(tiles.totalMemoryUsageInBytes,left);assert.equal(tiles.cacheBytes,600*MB);
 pass(100000,18000);pass(100000,33000);tiles.cacheBytes=96*MB;pass(1000,33200);
 assert.equal(tiles.cacheBytes,96*MB);
});
test('a provider that is switched off gives its city back at once',async()=>{
 const {tiles}=weighty(),{layer}=setup(async()=>tiles);
 layer.update(1000,0);await flush();layer.setEnabled(false);layer.setEnabled(false);
 assert.equal(tiles.trims,1);assert.equal(tiles.totalMemoryUsageInBytes,0);
});
test('late completion remains hidden when zoomed out and failures back off',async()=>{
 let done;const {layer}=setup(()=>new Promise(resolve=>done=resolve));
 layer.update(1000);layer.update(100000);done({show:true});await flush();assert.equal(layer.tileset.show,false);
 let calls=0;const failed=setup(async()=>{calls++;throw Error('secret');});
 failed.layer.update(1000,0);await flush();failed.layer.update(1000,1000);assert.equal(calls,1);
 failed.layer.update(1000,61000);await flush();assert.equal(calls,2);assert.equal(failed.states.at(-1),'error');
});

test('terrain gate hides buildings without destroying warm tile cache',async()=>{
 let calls=0;const tiles={show:false,trimLoadedTiles(){this.trimmed=true;}};
 const {layer}=setup(async()=>{calls++;return tiles;});
 layer.setSurfaceReady(false);layer.update(1000);await flush();assert.equal(calls,0);
 layer.setSurfaceReady(true);layer.update(1000);await flush();assert.equal(tiles.show,true);
 layer.setSurfaceReady(false);assert.equal(tiles.show,false);assert.equal(tiles.trimmed,undefined);
 layer.setSurfaceReady(true);assert.equal(tiles.show,true);assert.equal(calls,1);
});

test('building tiles keep streaming while the camera follows an object',async()=>{
 const originalFetch=globalThis.fetch;let options=null;
 globalThis.fetch=async()=>({ok:true,json:async()=>({url:'https://example.invalid/tileset.json',accessToken:'t'})});
 const C={IonResource:class{},Resource:class{},ShadowMode:{DISABLED:0},
  Cesium3DTileset:{fromUrl:async(_resource,given)=>{options=given;return {destroy(){}};}}};
 try {await loadOsmBuildings(C);} finally {globalThis.fetch=originalFetch;}
 assert.equal(options.cullRequestsWhileMoving,false,'a pursuit moves the camera every frame; culling would starve the tileset');
 assert.equal(options.cacheBytes,192*1024*1024);assert.equal(options.maximumCacheOverflowBytes,64*1024*1024);
 assert.equal(options.show,false);assert.equal(options.enableCollision,false);
});
test('failed attachment releases GPU resources and can retry without a stale tileset',async()=>{
 const tiles={destroy(){this.dead=true;}};
 const layer=new BuildingLayer({load:async()=>tiles,attach:()=>{throw Error('attach failed');}});
 layer.update(1000,0);await flush();assert.equal(tiles.dead,true);assert.equal(layer.tileset,null);assert.equal(layer.lastStatus,'error');
});

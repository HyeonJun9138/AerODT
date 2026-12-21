import test from 'node:test';
import assert from 'node:assert/strict';
import {EntityScene,MODEL_PREPARATION_TIMEOUT_MS} from '../../../../digital_twin/visualization/web/entity_scene.js';
import {terrainWorkQueue,yieldTerrainWork} from '../../../../digital_twin/visualization/web/terrain_work_yield.js';

const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function event() {
  const listeners=new Set();
  return {listeners,addEventListener(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    raise(){for(const fn of [...listeners])fn();}};
}
function fixture(t,{load}={}) {
  const calls=[],models=[];
  const makeModel=()=>({ready:false,readyEvent:event(),errorEvent:event(),destroy(){this.destroyed=true;}});
  const scene=Object.assign(Object.create(EntityScene.prototype),{
    C:{Cartesian3:{},Axis:{X:0,Y:1},Model:{fromGltfAsync:options=>{
      calls.push(options.url);const model=makeModel();models.push(model);return load?load(model):Promise.resolve(model);
    }}},
    viewer:{scene:{camera:{positionWC:{x:0,y:0,z:0},directionWC:{x:1,y:0,z:0}},requestRender(){}}},
    assets:new Map(['a','b','c'].map(id=>[id,{uri:`/${id}.glb`}])) ,scaleOf:()=>1,
    layers:{uam:{models:{add:m=>m,remove:m=>m.destroy()}}},
    fadingLabels:new Set(),residentModels:[],frameItems:[]});
  t.after(()=>scene.destroy());
  return {scene,calls,models};
}

test('prewarm serializes fetch, GPU readiness and warm drawing, not just a resolved promise',async t=>{
  const {scene,calls,models}=fixture(t);
  assert.equal(scene.warmAsset('a'),true);assert.equal(scene.warmAsset('b'),true);
  assert.equal(scene.warmAsset('a'),false);await flush();
  assert.deepEqual(calls,['/a.glb']);
  models[0].readyEvent.raise();await flush();
  assert.equal(models[0].show,true);assert.equal(calls.length,1);
  scene.settleWarmAssets(Infinity);await flush();
  assert.deepEqual(calls,['/a.glb','/b.glb']);assert.equal(models[0].show,false);
  assert.equal(models[0].readyEvent.listeners.size,0);
  assert.equal(models[0].errorEvent.listeners.size,0);
  models[1].readyEvent.raise();scene.settleWarmAssets(Infinity);await scene.warmQueue;
});

test('only the first matching full aircraft can take a warmed model, after its textures arrive',async t=>{
  const {scene,models}=fixture(t);
  scene.warmAsset('a');await flush();
  const model=models[0],file={uri:'/a.glb',scale:1},entry=scene.warmed.get('a');
  model.ready=true;model.readyEvent.raise();entry.textureReady=false;
  scene.settleWarmAssets(Infinity);
  assert.equal(scene.takeWarmAsset('a',file),null);
  entry.textureReady=true;scene.settleWarmAssets(Infinity);await scene.warmQueue;
  assert.equal(scene.takeWarmAsset('a',{...file,distant:true}),null);
  assert.equal(scene.takeWarmAsset('a',{...file,scale:2}),null);
  assert.equal(scene.takeWarmAsset('a',{...file,uri:'/other.glb'}),null);
  assert.equal(scene.takeWarmAsset('a',file),model);
  assert.equal(scene.takeWarmAsset('a',file),null);
  scene.destroy();assert.ok(!model.destroyed,'ownership moved to the visible layer');
});

test('scenario warm-up resolves the versioned cockpit URI before fetching a rig',async t=>{
  const {scene,calls,models}=fixture(t);
  let done;
  scene.prepareFlightAssets(new Promise(resolve=>{done=resolve;}));
  scene.assets.get('a').flight_visual={uri:'/cabin.glb'};
  scene.warmAsset('a');await flush();assert.equal(calls.length,0);
  scene.assets.get('a').flight_visual.uri='/cabin.glb?v=2';
  done();await flush();await flush();assert.deepEqual(calls,['/cabin.glb?v=2']);
  models[0].readyEvent.raise();scene.settleWarmAssets(Infinity);await scene.warmQueue;
});

test('failed GPU preparation releases its model and advances the queue',async t=>{
  const {scene,calls,models}=fixture(t);
  scene.warmAsset('a');scene.warmAsset('b');await flush();
  models[0].errorEvent.raise();await flush();
  assert.equal(models[0].destroyed,true);assert.equal(calls.length,2);
  assert.equal(models[0].readyEvent.listeners.size,0);
});

test('GPU readiness timeout cannot permanently block later prewarm assets',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {scene,calls,models}=fixture(t);
  scene.warmAsset('a');scene.warmAsset('b');await flush();
  t.mock.timers.tick(MODEL_PREPARATION_TIMEOUT_MS);await flush();
  assert.equal(models[0].destroyed,true);assert.equal(calls.length,2);
});

test('destroy cancels ready waits and no queued asset starts on a dead scene',async t=>{
  const {scene,calls,models}=fixture(t);
  scene.warmAsset('a');scene.warmAsset('b');await flush();
  scene.destroy();await scene.warmQueue;
  assert.equal(calls.length,1);assert.equal(models[0].destroyed,true);
  assert.equal(models[0].readyEvent.listeners.size,0);
});

test('an in-flight prewarm finishing after destruction is destroyed, without starting the next',async t=>{
  let release;
  const {scene,calls,models}=fixture(t,{load:model=>new Promise(resolve=>release=()=>resolve(model))});
  scene.warmAsset('a');scene.warmAsset('b');await flush();scene.destroy();
  release();await scene.warmQueue;
  assert.equal(calls.length,1);assert.equal(models[0].destroyed,true);
});

test('simultaneous DEM continuations get separate paint opportunities with hidden-tab fallback',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const frames=new Map();let next=0;const resumed=[];
  const saved=[globalThis.requestAnimationFrame,globalThis.cancelAnimationFrame];
  t.after(()=>{for(const [i,key] of ['requestAnimationFrame','cancelAnimationFrame'].entries()){
    if(saved[i]===undefined)delete globalThis[key];else globalThis[key]=saved[i];}});
  globalThis.requestAnimationFrame=fn=>{frames.set(++next,fn);return next;};
  globalThis.cancelAnimationFrame=id=>frames.delete(id);
  const a=yieldTerrainWork().then(()=>resumed.push('a'));
  const b=yieldTerrainWork().then(()=>resumed.push('b'));
  assert.equal(frames.size,1);
  const [id,paint]=frames.entries().next().value;frames.delete(id);paint();
  assert.deepEqual(resumed,[],'rAF itself does not run the CPU continuation before paint');
  t.mock.timers.tick(0);await flush();assert.deepEqual(resumed,['a']);
  assert.equal(frames.size,1);
  t.mock.timers.tick(100);await Promise.all([a,b]);
  assert.deepEqual(resumed,['a','b']);assert.equal(frames.size,0);
});

test('a work queue with a budget blends work as it comes while the window lasts, then waits for the next',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const frames=[];let clock=0;const resumed=[];
  const saved=globalThis.requestAnimationFrame;
  t.after(()=>{if(saved===undefined)delete globalThis.requestAnimationFrame;else globalThis.requestAnimationFrame=saved;});
  globalThis.requestAnimationFrame=fn=>{frames.push(fn);return frames.length;};
  const yieldWork=terrainWorkQueue({budgetMs:4,windowMs:16,now:()=>clock});
  // Each continuation takes the milliseconds it is given.
  const work=(name,ms)=>yieldWork().then(()=>{resumed.push(name);clock+=ms;});
  const all=[work('a',1),work('b',1),work('c',3),work('d',1)];
  assert.deepEqual(resumed,[],'nothing runs in the task that queued it');
  t.mock.timers.tick(0);await flush();
  assert.deepEqual(resumed,['a','b','c'],'a, b and c run at once inside 4 ms; c runs past it and d waits');
  assert.equal(frames.length,0,'no paint is waited for');
  t.mock.timers.tick(10);await flush();
  assert.deepEqual(resumed,['a','b','c'],'the rest of the 16 ms window is left to drawing');
  clock=16;t.mock.timers.tick(1);await flush();await Promise.all(all);
  assert.deepEqual(resumed,['a','b','c','d'],'the next window takes it');
  // In a window with budget left, new work runs at once.
  const late=work('e',0);t.mock.timers.tick(0);await late;
  assert.equal(resumed.at(-1),'e');assert.equal(frames.length,0);
});

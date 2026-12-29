import test from 'node:test';
import assert from 'node:assert/strict';
import {EntityScene,MODEL_PREPARATION_TIMEOUT_MS,MODEL_PROGRAMS_TIMEOUT_MS,RIG_REST_MS} from '../../../visualization/web/entity_scene.js';
import {terrainWorkQueue,yieldTerrainWork} from '../../../visualization/web/terrain_work_yield.js';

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
    assets:new Map(['a','b','c'].map(id=>[id,{uri:`/${id}.glb`}])) ,scaleOf:()=>1,performance:{},
    // Like Cesium's collection: what is removed is destroyed unless its owner takes it back.
    layers:{uam:{visible:true,models:{destroyPrimitives:true,drawn:new Set(),add(m){this.drawn.add(m);return m;},
      remove(m){if(this.drawn.delete(m)&&this.destroyPrimitives)m.destroy();}}}},
    fadingLabels:new Set(),residentModels:new Set(),pendingModels:0,frameItems:[]});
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
  assert.ok(!scene.layers.uam.models.drawn.has(models[0])&&!models[0].destroyed,'kept, but no longer part of any frame');
  assert.equal(models[0].readyEvent.listeners.size,0);
  assert.equal(models[0].errorEvent.listeners.size,0);
  models[1].readyEvent.raise();scene.settleWarmAssets(Infinity);await scene.warmQueue;
});

const rigged=id=>[id,{uri:`/${id}.glb`,flight_visual:{uri:`/${id}-full.glb`,distant_uri:`/${id}-light.glb`,compact_uri:`/${id}-fleet.glb`}}];
const parked=(assetId,pixels,selected=false)=>({assetId,pixels,selected,lod:'model',entity:{kind:'uam',source:'scenario'}});
// The view has everything it draws and the camera stands: one look now and one after the rest it takes.
const rest=(scene,at)=>{scene.settleWarmAssets(at);scene.settleWarmAssets(at+RIG_REST_MS);};

test('a day prepares the file its map draws: the exterior, on a lean page the compact model, never a cabin rig',async t=>{
  for(const [performance,suffix] of [[{},'light'],[{fullRigPixels:1e6},'fleet']]){
    const {scene,calls,models}=fixture(t);
    Object.assign(scene,{assets:new Map(['a','b'].map(rigged)),performance,frameItems:[parked('a',90)],viewLoaded:()=>performance.fullRigPixels!==undefined});
    scene.warmAsset('a');scene.warmAsset('b');await flush();
    models[0].readyEvent.raise();rest(scene,1e6);await flush();
    models[1].readyEvent.raise();rest(scene,2e6);await flush();
    assert.deepEqual(calls,[`/a-${suffix}.glb`,`/b-${suffix}.glb`]);
  }
});

test('cabin rigs follow one at a time once the open view is complete and at rest, for the aircraft nearest to it',async t=>{
  const {scene,calls,models}=fixture(t),drawn=scene.layers.uam.models.drawn;
  let loaded=false;
  Object.assign(scene,{assets:new Map(['a','b','c'].map(rigged)),viewLoaded:()=>loaded,
    frameItems:[parked('a',60),parked('b',90),parked('c',40,true)]});
  rest(scene,0);assert.equal(calls.length,0,'the cover still stands, or tiles are on their way');
  loaded=true;scene.modelsMoving=true;rest(scene,10000);assert.equal(calls.length,0);
  scene.modelsMoving=false;
  scene.settleWarmAssets(20000);scene.settleWarmAssets(21000);assert.equal(calls.length,0,'not in the first pause of a hand');
  scene.settleWarmAssets(20000+RIG_REST_MS);await flush();
  assert.deepEqual(calls,['/c-full.glb'],'the selected type first');
  rest(scene,30000);await flush();assert.equal(calls.length,1,'one at a time');
  assert.ok(drawn.has(models[0]));
  scene.modelsMoving=true;scene.settleWarmAssets(31000);
  assert.ok(!drawn.has(models[0])&&!models[0].destroyed,'nothing is uploaded for later while a hand moves the map');
  scene.modelsMoving=false;scene.settleWarmAssets(31100);assert.ok(drawn.has(models[0]));
  models[0].ready=true;models[0].readyEvent.raise();scene.settleWarmAssets(Infinity);await flush();
  assert.ok(!drawn.has(models[0])&&!models[0].destroyed);
  scene.rigsCheckedAt=0;rest(scene,40000);await flush();
  assert.deepEqual(calls.slice(1),['/b-full.glb'],'then the largest');
  models[1].ready=true;models[1].readyEvent.raise();scene.settleWarmAssets(Infinity);await flush();
  scene.rigsCheckedAt=0;rest(scene,50000);await flush();
  assert.equal(calls.length,2,'two are kept: their textures take hundreds of megabytes');
  scene.frameItems=[parked('a',60),parked('b',90)];rest(scene,60000);await flush();
  assert.equal(models[0].destroyed,true,'the one nobody is near any more makes room');
  assert.deepEqual(calls.slice(2),['/a-full.glb']);
  scene.frameItems=[];scene.settleWarmAssets(70000);
  assert.equal(models[2].destroyed,true,'and one still on its way is given up when the view moves on');
  assert.deepEqual([...scene.rigs.keys()],['b']);
});

test('a type whose cabin is already on the map, and a page that never draws one unasked, prepare no rig',async t=>{
  const {scene,calls}=fixture(t);
  Object.assign(scene,{assets:new Map(['a'].map(rigged)),viewLoaded:()=>true,frameItems:[parked('a',90)]});
  scene.residentModels.add({assetId:'a',modelVariant:'full',model:{ready:true}});rest(scene,0);
  scene.residentModels.clear();scene.performance={fullRigPixels:1e6};rest(scene,10000);
  await flush();assert.deepEqual(calls,[]);
});

test('a model that comes with its textures is finished with its ready signal, without a texture signal of its own',async t=>{
  const {scene,models}=fixture(t),{fromGltfAsync}=scene.C.Model;
  scene.C.Model.fromGltfAsync=async options=>{
    assert.equal(options.incrementallyLoadTextures,false,'draw commands built once, with the textures');
    // Cesium has the event on every model and raises it only where textures are filled in later.
    return Object.assign(await fromGltfAsync(options),{texturesReady:false,texturesReadyEvent:event(),
      ...(options.url==='/a.glb'?{incrementallyLoadTextures:false}:{})});};
  scene.warmAsset('a');scene.warmAsset('b');await flush();
  models[0].ready=true;models[0].readyEvent.raise();scene.settleWarmAssets(Infinity);await flush();
  assert.equal(scene.warmed.get('a').pending,false);assert.ok(!models[0].destroyed);
  models[1].ready=true;models[1].readyEvent.raise();scene.settleWarmAssets(Infinity);await flush();
  assert.equal(scene.warmed.get('b').pending,true,'one that fills its textures in later is waited for');
});

test('a prepared rig passes once to the first aircraft drawn in full, and one on its way goes on as its own',async t=>{
  const {scene,models}=fixture(t),drawn=scene.layers.uam.models.drawn,file={uri:'/a-full.glb',scale:1};
  Object.assign(scene,{assets:new Map(['a'].map(rigged)),viewLoaded:()=>true,frameItems:[parked('a',90)]});
  rest(scene,0);await flush();
  const first=models[0];
  assert.equal(scene.takeWarmAsset('a',{...file,distant:true}),null);
  assert.equal(scene.takeWarmAsset('a',{...file,scale:2}),null);
  assert.equal(scene.takeWarmAsset('a',{...file,uri:'/other.glb'}),null);
  assert.equal(scene.takeWarmAsset('a',file),first,'its uploads go on under the aircraft');
  assert.equal(scene.takeWarmAsset('a',file),null);
  assert.ok(!drawn.has(first)&&!first.destroyed&&!first.show,'the aircraft adds it to the map itself');
  assert.equal(first.readyEvent.listeners.size+first.errorEvent.listeners.size,0);
  scene.rigsCheckedAt=0;rest(scene,10000);await flush();
  const second=models[1];second.ready=true;second.readyEvent.raise();
  scene.rigs.get('a').textureReady=false;scene.settleWarmAssets(20000);
  assert.equal(scene.takeWarmAsset('a',file),null,'ready without its textures it is neither one nor the other');
  scene.rigs.get('a').textureReady=true;scene.settleWarmAssets(Infinity);await flush();
  assert.equal(scene.takeWarmAsset('a',file),second);
  scene.destroy();assert.ok(!first.destroyed&&!second.destroyed,'ownership moved to the aircraft');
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
  assert.ok(!models[0].destroyed,'the event comes out of its own update, which still needs what it owns');
  scene.settleWarmAssets(0);await flush();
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

test('a model that only waits for its programs is not given up with those that never get ready',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {scene}=fixture(t),given=[];
  scene.discardDetailedUpgrade=item=>{given.push(item);item.upgrade=null;scene.upgradingModels.delete(item);};
  const upgrade=state=>({lod:'model',pixels:0,entity:{kind:'uam',entity_id:'A1'},upgrade:{exterior:true,arrivedAt:0,...state}});
  const linking=upgrade({model:{ready:true},texturesReady:true,staging:true}),loading=upgrade({model:{ready:false},staging:true});
  scene.upgradingModels=new Set([linking,loading]);
  scene.promoteDetailedModels(MODEL_PREPARATION_TIMEOUT_MS);assert.deepEqual(given,[loading]);
  // The programs are there after 15 s, a texture is not yet: the ten seconds do not come back.
  linking.upgrade.staging=false;linking.upgrade.texturesReady=false;
  scene.promoteDetailedModels(1.5*MODEL_PREPARATION_TIMEOUT_MS);assert.deepEqual(given,[loading]);
  scene.promoteDetailedModels(MODEL_PROGRAMS_TIMEOUT_MS-1);assert.deepEqual(given,[loading]);
  scene.promoteDetailedModels(MODEL_PROGRAMS_TIMEOUT_MS);assert.deepEqual(given,[loading,linking],'nor kept for ever');
  // Somebody picks another aircraft: its programs come first, and the others have the ten seconds they always had.
  const near=upgrade({model:{ready:true},texturesReady:true,staging:true}),chosen=upgrade({exterior:false,model:{ready:true},texturesReady:true,staging:true});
  chosen.selected=true;given.length=0;scene.upgradingModels=new Set([near,chosen]);
  scene.promoteDetailedModels(MODEL_PREPARATION_TIMEOUT_MS-1);assert.deepEqual(given,[]);
  scene.promoteDetailedModels(MODEL_PREPARATION_TIMEOUT_MS);assert.deepEqual(given,[near]);
  scene.promoteDetailedModels(MODEL_PROGRAMS_TIMEOUT_MS-1);assert.deepEqual(given,[near]);
  // One that nobody is with any more is not held longer either.
  const left=upgrade({exterior:false,model:{ready:true},texturesReady:true,staging:true});
  given.length=0;scene.upgradingModels=new Set([left]);
  scene.promoteDetailedModels(MODEL_PREPARATION_TIMEOUT_MS);assert.deepEqual(given,[left]);
  // One prepared ahead of a pick has the same time, from the moment it is ready.
  const ahead=fixture(t,{load:model=>Promise.resolve(Object.assign(model,{update(){}}))});
  ahead.scene.C.DrawCommand=class {};ahead.scene.C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>false};
  ahead.scene.viewer.scene.context={_gl:{getExtension:()=>({})}};
  ahead.scene.warmAsset('a');await flush();
  const [model]=ahead.models;
  t.mock.timers.tick(MODEL_PREPARATION_TIMEOUT_MS-1);model.ready=true;model.readyEvent.raise();
  t.mock.timers.tick(MODEL_PROGRAMS_TIMEOUT_MS-1);await flush();assert.ok(!model.destroyed);
  t.mock.timers.tick(1);await flush();assert.equal(model.destroyed,true);
});

test('what is kept ready for later stands aside while the programs of the picked aircraft are linked',async t=>{
  const {scene,models}=fixture(t),{models:drawn}=scene.layers.uam;
  scene.warmAsset('a');await flush();
  scene.settleWarmAssets(0);assert.ok(drawn.drawn.has(models[0]));
  const other={lod:'model',pixels:500,entity:{kind:'uam',entity_id:'A1'},upgrade:{exterior:false,model:{ready:true},staging:true}};
  scene.upgradingModels=new Set([other]);
  scene.settleWarmAssets(1);assert.ok(drawn.drawn.has(models[0]),'a near one is not picked');
  other.selected=true;scene.settleWarmAssets(2);assert.ok(!drawn.drawn.has(models[0]));assert.ok(!models[0].destroyed);
  other.upgrade.staging=false;scene.settleWarmAssets(3);assert.ok(drawn.drawn.has(models[0]));
  scene.upgradingModels.clear();
});

test('the time a model kept ready stood aside is not taken from it',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {scene,models}=fixture(t);
  scene.warmAsset('a');await flush();
  const picked={lod:'model',pixels:500,selected:true,entity:{kind:'uam',entity_id:'A1'},upgrade:{exterior:false,model:{ready:true},staging:true}};
  t.mock.timers.tick(3000);scene.upgradingModels=new Set([picked]);scene.settleWarmAssets(0);
  t.mock.timers.tick(MODEL_PREPARATION_TIMEOUT_MS*2.5);
  picked.upgrade.staging=false;scene.settleWarmAssets(1);assert.ok(scene.layers.uam.models.drawn.has(models[0]));
  t.mock.timers.tick(MODEL_PREPARATION_TIMEOUT_MS-1);await flush();assert.ok(!models[0].destroyed);
  t.mock.timers.tick(1);await flush();assert.equal(models[0].destroyed,true);
  scene.upgradingModels.clear();
});

test('a time without frames is held against no model: hidden for a minute, it still has its ten seconds',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let now=1000;t.mock.method(performance,'now',()=>now);
  const {scene,models}=fixture(t),failed=[];
  scene.modelFailed=item=>{failed.push(item);item.failed=true;};scene.releaseModel=item=>{item.model=null;};scene.applyVisibility=()=>{};
  scene.discardDetailedUpgrade=item=>{failed.push(item);item.upgrade=null;scene.upgradingModels.delete(item);};
  // What globe.js does with every frame.
  const frame=()=>{scene.allowForStillness(now);scene.promoteDetailedModels(now);scene.retirePreparation(now);};
  const pass=(ms,frames)=>{for(let done=0;done<ms;done+=500){now+=500;if(frames)frame();t.mock.timers.tick(500);}};
  const arrived={lod:'model',model:{ready:false},modelPreparedAt:now,entity:{kind:'uam'}};
  const refined={lod:'model',model:{ready:true},entity:{kind:'uam'},upgrade:{model:{ready:false},exterior:true,arrivedAt:now}};
  scene.residentModels.add(arrived);scene.upgradingModels=new Set([refined]);
  scene.warmAsset('a');await flush();frame();
  pass(60000,false);frame();pass(9000,true);
  assert.deepEqual(failed,[]);assert.ok(!models[0].destroyed);
  pass(2000,true);
  assert.deepEqual(failed,[refined,arrived],'with frames it is late after ten seconds, as before');
  assert.equal(models[0].destroyed,true);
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

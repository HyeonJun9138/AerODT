import test from 'node:test';
import assert from 'node:assert/strict';
import {retainGlobeTiles} from '../../../visualization/web/globe_tile_retention.js';

function fixture() {
  const root = {id: 'root', level: 0, parent: null, data: {imagery: []}, shader: {_program: 'ready'}};
  const a = {id: 'a', level: 1, parent: root, data: {imagery: []}, shader: {_program: null}};
  const b = {id: 'b', level: 1, parent: root, data: {imagery: []}, shader: {_program: 'ready'}};
  const c = {id: 'c', level: 1, parent: root, data: {imagery: []}, shader: {_program: 'ready'}};
  const ready = new Set([root.shader, b.shader, c.shader]);
  const prepared = [];
  const parallel = {prepare(_gl, shader) {prepared.push(shader); return ready.has(shader);}};
  const q = {_tilesToRender: [], _tileReplacementQueue: {markTileRendered() {}}};
  const provider = {
    _quadtree: q, _tilesToRenderByTextureCount: [[]], _drawCommands: [], _usedDrawCommands: 0, endCalls: 0,
    showTileThisFrame(tile) {(this._tilesToRenderByTextureCount[0] ??= []).push(tile);},
    endUpdate(frame) {
      this.endCalls++;
      for (const tile of this._tilesToRenderByTextureCount[0]) {
        const command = this._drawCommands[this._usedDrawCommands] ?? {};
        command.owner = tile; command.shaderProgram = tile.shader; command.pass = 2;
        this._drawCommands[this._usedDrawCommands++] = command;
        frame.commandList.push(command);
      }
    },
    updateForPick(frame) {frame.commandList.push(...this._drawCommands.slice(0, this._usedDrawCommands));},
  };
  const scene = {globe: {_surface: {_tileProvider: provider}}, context: {_gl: {getExtension: () => ({})}}};
  const frame = (selected, {translucent = false} = {}) => {
    q._tilesToRender = selected;
    provider._tilesToRenderByTextureCount[0] = [...selected];
    provider._usedDrawCommands = 0;
    const state = {passes: {render: true}, commandList: [], globeTranslucencyState: {translucent}};
    provider.endUpdate(state);
    return state;
  };
  return {root, a, b, c, ready, prepared, parallel, q, provider, scene, frame};
}

test('new child shader keeps the previous parent until every child can draw; pick matches render', () => {
  const f = fixture();
  const originalEnd = f.provider.endUpdate, originalPick = f.provider.updateForPick;
  const retention = retainGlobeTiles(f.scene, f.parallel);
  assert.equal(retainGlobeTiles(f.scene, f.parallel), retention);
  assert.deepEqual(f.frame([f.root]).commandList.map(c => c.owner.id), ['root']);
  assert.equal(retention.isDrawingFallback(f.root),false);
  const pending = f.frame([f.a, f.b, f.c]);
  assert.deepEqual(pending.commandList.map(c => c.owner.id), ['root'], 'ready siblings cannot expose a hole');
  assert.equal(retention.isDrawingFallback(f.root),true);
  assert.equal(retention.isDrawingFallback(f.a),false);
  const pick = {commandList: []};
  f.provider.updateForPick(pick);
  assert.deepEqual(pick.commandList.map(c => c.owner.id), ['root']);
  assert.equal(retention.stats().fallbackFrames, 1);
  assert.equal(retention.stats().substitutedTiles, 3);
  f.ready.add(f.a.shader);
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['a', 'b', 'c']);
  assert.equal(retention.isDrawingFallback(f.root),false);
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['a', 'b', 'c'], 'no unnecessary parent draws after link');
  retention.release();
  assert.equal(f.provider.endUpdate, originalEnd);
  assert.equal(f.provider.updateForPick, originalPick);
});

test('tells how much of the ground waits for its programs, and how much of that is bare', () => {
  const f = fixture(), retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.root]);
  assert.deepEqual([retention.late(), retention.bare()], [0, 0]);
  f.frame([f.a, f.b, f.c]);
  assert.deepEqual([retention.late(), retention.bare()], [1, 0], 'the parent stands in for it');
  f.ready.add(f.a.shader);
  f.frame([f.a, f.b, f.c]);
  assert.deepEqual([retention.late(), retention.bare()], [0, 0]);
  const g = fixture(), first = retainGlobeTiles(g.scene, g.parallel);
  g.ready.delete(g.root.shader);
  g.frame([g.a, g.b, g.c]);
  assert.deepEqual([first.late(), first.bare()], [1, 1], 'the sky shows where it will be');
});

test('without a previously drawn and ready ancestor the ordinary Cesium path is preserved', () => {
  const f = fixture();
  const retention = retainGlobeTiles(f.scene, f.parallel);
  assert.deepEqual(f.frame([f.a]).commandList.map(c => c.owner.id), ['a']);
  f.frame([f.root]);
  f.ready.delete(f.root.shader);
  const pending = f.frame([f.a, f.b]);
  assert.deepEqual(pending.commandList.map(c => c.owner.id), ['a', 'b']);
  assert.equal(retention.stats().fallbackFrames, 0);
  retention.release();
});

test('translucent globe and unsupported internals remain untouched', () => {
  const f = fixture();
  const retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.root]);
  assert.deepEqual(f.frame([f.a], {translucent: true}).commandList.map(c => c.owner.id), ['a']);
  assert.equal(f.prepared.length, 1, 'translucent frame does not preflight');
  retention.release();
  assert.equal(retainGlobeTiles({globe: {}}, f.parallel), null);
  f.scene.context._gl.getExtension = () => null;
  assert.equal(retainGlobeTiles(f.scene, f.parallel), null, 'synchronous-only WebGL needs no tile shim');
});

test('preflight uses the log-depth program Cesium will really execute, not the base shader', () => {
  const f = fixture();
  const derived = new Map([
    [f.root, {_program: 'ready'}], [f.a, {_program: null}],
    [f.b, {_program: 'ready'}], [f.c, {_program: 'ready'}],
  ]);
  f.ready.add(f.a.shader);
  f.ready.add(derived.get(f.root)); f.ready.add(derived.get(f.b)); f.ready.add(derived.get(f.c));
  f.scene.updateDerivedCommands = command => {
    command.derivedCommands = {logDepth: {command: {shaderProgram: derived.get(command.owner)}}};
  };
  const oldFrame = f.frame;
  f.frame = (...args) => {
    // Re-create the frame state with Cesium's log-depth choice enabled.
    const state = oldFrame(...args);
    return state;
  };
  const originalEnd = f.provider.endUpdate;
  f.provider.endUpdate = function (state) {state.useLogDepth = true; return originalEnd.call(this, state);};
  const retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.root]);
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['root']);
  assert.ok(f.prepared.includes(derived.get(f.a)), 'derived child program was prepared');
  f.ready.add(derived.get(f.a));
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['a', 'b', 'c']);
  retention.release();
});

test('an overview can prelink the matching packed terrain without a draw or a change to its own program',()=>{
  const f=fixture(), acquired=[], released=[];
  const C={VERSION:'1.143.0',DrawCommand:{shallowClone:d=>({...d})},ShaderProgram:{
    fromCache(options){
      acquired.push(options);
      return {packed:true,destroy(){released.push(this);}};
    },
  }};
  const source={defines:['APPLY_MATERIAL','','INCLUDE_WEB_MERCATOR_Y'],clone(){return {defines:this.defines.slice()};}};
  const two={defines:['APPLY_MATERIAL','TEXTURE_UNITS 2']};
  Object.assign(f.root.shader,{vertexShaderSource:source,fragmentShaderSource:two,
    _attributeLocations:{position3DAndHeight:0,textureCoordAndEncodedNormals:1,geodeticSurfaceNormal:2}});
  f.scene.camera={positionCartographic:{height:36000}};
  f.scene.updateDerivedCommands=cmd=>{
    if(cmd.shaderProgram.packed)cmd.derivedCommands={logDepth:{command:{shaderProgram:{packedLog:true}}}};
  };
  const original=f.provider.endUpdate;
  f.provider.endUpdate=function(frame){frame.useLogDepth=true;return original.call(this,frame);};
  const control=retainGlobeTiles(f.scene,f.parallel,{C});
  source.defines.push('GROUND_ATMOSPHERE');
  assert.equal(f.frame([f.root]).commandList[0].shaderProgram,f.root.shader);
  assert.equal(acquired.length,0,'do not spend the close camera slot on an overview-only material');
  source.defines.pop();
  for(let i=0;i<4;i++){
    const frame=f.frame([f.root]);
    assert.equal(frame.commandList.length,1);
    assert.equal(frame.commandList[0].shaderProgram,f.root.shader);
  }
  assert.equal(acquired.length,1);
  assert.equal(acquired[0].vertexShaderSource.defines[1],'QUANTIZATION_BITS12');
  assert.equal(source.defines[1],'');
  assert.equal(acquired[0].fragmentShaderSource,two);
  assert.deepEqual(acquired[0].attributeLocations,{compressed0:0,compressed1:1,geodeticSurfaceNormal:2});
  assert.equal(f.prepared.filter(s=>s.packedLog).length,1);
  // A context may be torn down between selection and prelink. Leave the live commands alone.
  f.root.shader.fragmentShaderSource={defines:['APPLY_MATERIAL','TEXTURE_UNITS 3']};
  C.ShaderProgram.fromCache=()=>{throw Error('context unavailable');};
  assert.equal(f.frame([f.root]).commandList[0].shaderProgram,f.root.shader);
  control.release();
  assert.equal(released.length,1);
});

function photoOverview(){
  const f=fixture(),images=[],linked=[],held=[],released=[];
  const C={VERSION:'1.143.0',DrawCommand:{shallowClone:d=>({...d})},ShaderProgram:{
    fromCache(o){
      images.push(o);
      const shader={index:images.length,packed:o.vertexShaderSource.defines[1]!=='',destroy(){released.push(this.index);}};
      return shader;
    },
  }};
  const vs={defines:['APPLY_MATERIAL','','INCLUDE_WEB_MERCATOR_Y'],clone(){return {...this,defines:this.defines.slice()};}};
  const fs={defines:['APPLY_MATERIAL','TEXTURE_UNITS 2','APPLY_SATURATION'],
    sources:['original','color = sampleAndBlend(u_dayTextures[0],v[0]);color = sampleAndBlend(u_dayTextures[1],v[1]);return color;'],
    clone(){return {...this,defines:this.defines.slice(),sources:this.sources.slice()};}};
  const before=JSON.stringify([vs,fs]);
  Object.assign(f.root.shader,{vertexShaderSource:vs,fragmentShaderSource:fs,
    _attributeLocations:{position3DAndHeight:0,textureCoordAndEncodedNormals:1,geodeticSurfaceNormal:2}});
  f.scene.camera={positionCartographic:{height:16000}};f.scene.aerodtCovered=true;
  f.scene.updateDerivedCommands=cmd=>{if(cmd.shaderProgram.index)
    cmd.derivedCommands={logDepth:{command:{shaderProgram:{log:cmd.shaderProgram}}}};};
  const original=f.provider.endUpdate;
  f.provider.endUpdate=function(frame){frame.useLogDepth=true;frame.frameNumber=f.tick;return original.call(this,frame);};
  let blocked=false;
  f.parallel.warm=(gl,program,frame,...args)=>{
    held.push([program.log.index,frame,...args]);
    if(!blocked)linked.push(program.log.index);
    return !blocked;
  };
  const api=retainGlobeTiles(f.scene,f.parallel,{C});
  const show=n=>{f.tick=n;const {commandList}=f.frame([f.root]);
    assert.equal(commandList.length,1);
    assert.equal(commandList[0].shaderProgram,f.root.shader);
  };
  return {api,C,fs,vs,images,held,linked,released,show,before,block:value=>{blocked=value;},scene:f.scene};
}

test('only opening a watch primes upcoming blends, at most one per frame, without replacing live tiles',()=>{
  const f=photoOverview();
  f.show(1);assert.equal(f.images.length,1);assert.equal(f.held.length,0);
  f.api.prepareOverview();
  f.scene.aerodtCovered=false;f.show(2);assert.equal(f.images.length,1);
  f.scene.aerodtCovered=true;
  f.show(3);f.show(3);assert.equal(f.images.length,2);
  for(let n=4;n<22;n++)f.show(n);
  assert.equal(f.images.length,12);
  assert.equal(f.held.length,11);
  assert.deepEqual(f.linked,[2,3,4,5,6,7,8,9,10,11,12]);
  assert.equal(JSON.stringify([f.vs,f.fs]),f.before);
  for(const [idx,opts] of f.images.slice(1).entries()){
    const count=[4,6,1,4,5,6,7,8,9,10,11][idx];
    assert.equal(opts.vertexShaderSource.defines[1],idx<2?'':'QUANTIZATION_BITS12');
    assert.equal(opts.fragmentShaderSource.defines[1],'TEXTURE_UNITS '+count);
    assert.equal(opts.fragmentShaderSource.sources.at(-1),Array.from({length:count},(_,i)=>
      'color = sampleAndBlend(u_dayTextures['+i+'],v['+i+']);').join('')+'return color;');
  }
  f.api.prepareOverview();f.show(23);assert.equal(f.images.length,12);
  f.api.release();assert.equal(f.released.length,12);
});

test('a busy linker caps pending photo programs and a live view never resumes the loading queue',()=>{
  const f=photoOverview();f.block(true);f.api.prepareOverview();
  for(let n=1;n<18;n++)f.show(n);
  assert.equal(f.images.length,3);
  const count=f.held.length;
  f.api.finishOverview();f.block(false);f.api.prepareOverview();f.show(19);
  assert.equal(f.held.length,count);
  assert.equal(f.images.length,3);
  f.api.release();assert.equal(f.released.length,3);
});

test('unsupported or shared photo sources never change the program on the screen',()=>{
  for(const alter of [
    f=>{f.fs.sources[1]=f.fs.sources[1].replace('v[1]','v[0]');},
    f=>{f.fs.clone=()=>({...f.fs});},
    f=>{f.fs.sources[1]=f.fs.sources[1].replace('return','extra();return');},
    f=>{f.C.VERSION='1.143.1';},
    f=>{f.fs.defines.pop();},
  ]){
    const f=photoOverview();alter(f);const text=JSON.stringify([f.vs,f.fs]);
    f.api.prepareOverview();f.show(0);f.show(1);
    assert.equal(f.images.length,1);
    assert.equal(JSON.stringify([f.vs,f.fs]),text);
    f.api.release();
  }
});

test('auxiliary camera render does not replace the main map tile history', () => {
  const f = fixture();
  const retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.root]);
  const resume = retention.pauseForAuxiliary();
  assert.deepEqual(f.frame([f.a]).commandList.map(c => c.owner.id), ['a']);
  resume();
  assert.deepEqual(f.frame([f.a, f.b]).commandList.map(c => c.owner.id), ['root']);
  retention.release();
});

test('a previously unseen region may use a loaded coarse ancestor instead of exposing sky', () => {
  const f = fixture();
  f.root.data.vertexArray = {};
  const retention = retainGlobeTiles(f.scene, f.parallel);
  assert.deepEqual(f.frame([f.a]).commandList.map(c => c.owner.id), ['root']);
  f.ready.add(f.a.shader);
  assert.deepEqual(f.frame([f.a]).commandList.map(c => c.owner.id), ['a']);
  retention.release();
});

test('a selected tile whose imagery changes shader keeps showing its resident parent during the link',()=>{
  const f=fixture();f.root.data.vertexArray={};
  const retention=retainGlobeTiles(f.scene,f.parallel);
  f.frame([f.b]);f.b.shader={_program:null};
  assert.deepEqual(f.frame([f.b]).commandList.map(c=>c.owner.id),['root']);
  f.ready.add(f.b.shader);
  assert.deepEqual(f.frame([f.b]).commandList.map(c=>c.owner.id),['b']);
  retention.release();
});

test('fallback terrain and an already drawable sibling never draw on top of one another',()=>{
  const f=fixture();f.root.data.vertexArray={};
  const retention=retainGlobeTiles(f.scene,f.parallel);
  f.frame([f.b]);
  assert.deepEqual(f.frame([f.a,f.b]).commandList.map(c=>c.owner.id),['root']);
  assert.equal(retention.stats().substitutedTiles,2);
  f.ready.add(f.a.shader);
  assert.deepEqual(f.frame([f.a,f.b]).commandList.map(c=>c.owner.id),['a','b']);
  retention.release();
});

test('unseen children prefer a nearer drawable resident photo mesh and can fall back farther if its shader is pending',()=>{
  const f=fixture();f.root.data.vertexArray={};
  const photo={id:'photo',level:9,parent:f.root,data:{vertexArray:{},imagery:[
    {useWebMercatorT:true,readyImagery:{textureWebMercator:{width:256}}}]},shader:{_program:'ready'}};
  f.a.level=10;f.a.parent=photo;f.ready.add(photo.shader);
  const retention=retainGlobeTiles(f.scene,f.parallel);
  assert.deepEqual(f.frame([f.a]).commandList.map(c=>c.owner.id),['photo']);
  f.ready.delete(photo.shader);
  assert.deepEqual(f.frame([f.a]).commandList.map(c=>c.owner.id),['root']);
  retention.release();
});

test('a far coarse ancestor never takes finished fine ground out of the picture for one pending tile',()=>{
  // Zooming in on Yeouido (2026-12-09): one pending tile at the horizon brought in a level 4 ancestor,
  // which hid every finished tile of the city in front of the camera (1.5 s of flat grey ground).
  const f=fixture();f.root.data.vertexArray={};
  const mid={id:'mid',level:4,parent:f.root,data:{imagery:[]},shader:{_program:'ready'}};
  f.a.level=12;f.a.parent=mid;                       // far tile, program still linking
  f.b.level=15;f.b.parent=mid;f.c.level=15;f.c.parent=mid;   // finished tiles in front of the camera
  const retention=retainGlobeTiles(f.scene,f.parallel);
  f.frame([f.b,f.c]);
  assert.deepEqual(f.frame([f.a,f.b,f.c]).commandList.map(c=>c.owner.id),['a','b','c'],'the finished ground stays; the pending tile waits for itself');
  assert.equal(retention.stats().fallbackFrames,0);
  assert.equal(retention.stats().refusedCoarseFrames,1);
  assert.deepEqual(retention.lastDecision().refused,[0]);
  f.ready.add(f.a.shader);
  assert.deepEqual(f.frame([f.a,f.b,f.c]).commandList.map(c=>c.owner.id),['a','b','c']);
  retention.release();
});

test('a parent a few levels up still stands in for its pending children',()=>{
  const f=fixture();f.root.data.vertexArray={};
  const near={id:'near',level:12,parent:f.root,data:{vertexArray:{},imagery:[]},shader:{_program:'ready'}};
  f.ready.add(near.shader);
  f.a.level=14;f.a.parent=near;f.b.level=15;f.b.parent=near;
  const retention=retainGlobeTiles(f.scene,f.parallel);
  f.frame([near]);
  assert.deepEqual(f.frame([f.a,f.b]).commandList.map(c=>c.owner.id),['near']);
  assert.equal(retention.stats().refusedCoarseFrames,0);
  retention.release();
});

test('the common ready path creates terrain commands only once', () => {
  const f = fixture();
  f.root.data.vertexArray = {};
  const retention = retainGlobeTiles(f.scene, f.parallel);
  f.frame([f.b]);
  assert.equal(f.provider.endCalls, 1);
  f.frame([f.c]);
  assert.equal(f.provider.endCalls, 2, 'ready tiles do not create a second parent pass');
  f.frame([f.a]);
  assert.equal(f.provider.endCalls, 4, 'only a pending child asks Cesium for a fallback');
  retention.release();
});

test('the illuminated terrain remains continuous at sunrise, beyond the shadow range and while the shadow link matures',()=>{
 const f=fixture();
 const shadow={_program:null},base={_program:'base'},warmed=[];
 f.ready.add(base);
 const orig=f.provider.endUpdate;
 let sun=false,distance=8,index=0;
 f.provider.endUpdate=function(frame){
  frame.frameNumber=++index;frame.useLogDepth=true;
  frame.shadowState={lightShadowsEnabled:sun};frame.afterRender=[];
  orig.call(this,frame);
  for(const d of frame.commandList){
   d.receiveShadows=true;d.boundingVolume={center:{x:distance,y:0,z:0},radius:3};
  }
 };
 f.scene.camera={positionWC:{x:0,y:0,z:0}};
 f.scene.shadowMap={enabled:true,maximumDistance:126};
 f.scene.updateDerivedCommands=d=>{
   const main={shaderProgram:base,receiveShadows:d.receiveShadows};
   if(sun&&d.receiveShadows)main.derivedCommands={shadows:{receiveCommand:{shaderProgram:shadow}}};
   d.derivedCommands={logDepth:{command:main}};
 };
 f.parallel.warm=(gl,program)=>{warmed.push(program);return Boolean(program._program);};
 const retention=retainGlobeTiles(f.scene,f.parallel);
 const render=expected=>{
   const frame=f.frame([f.root]);
   assert.equal(frame.commandList.length,1);
   const d=frame.commandList[0];
   assert.equal(d.receiveShadows,expected);
   for(const flush of frame.afterRender)flush();
   assert.equal(d.receiveShadows,true);
   assert.equal(retention.stats().pendingWithoutFallbackFrames,0);
 };
 render(false);
 sun=true;distance=500;render(false);assert.equal(warmed.length,0);
 distance=20;render(false);assert.equal(warmed.at(-1),shadow);
 shadow._program='done';f.ready.add(shadow);render(true);
 f.scene.shadowMap.enabled=false;render(false);
 retention.release();
});

// The program of a tile depends on how many pictures lie on it: `one` with the world's photograph alone, `two` with the
// national one that fades in over it.
function fading(alpha) {
  const f = fixture(), layer = {aerodtComing: true, show: true, alpha}, drawn = [];
  f.provider._imageryLayers = {length: 2, get: i => i ? layer : {show: true, alpha: 1}};
  for (const tile of [f.a, f.b, f.c]) {
    tile.one = {_program: 'ready'}; tile.two = {_program: null}; f.ready.add(tile.one);
    Object.defineProperty(tile, 'shader', {get: () => layer.alpha > 0 ? tile.two : tile.one});
  }
  const retention = retainGlobeTiles(f.scene, f.parallel);
  return {...f, layer, retention, drawn: state => state.commandList.map(c => [c.owner.id, c.shaderProgram === c.owner.one ? 'one' : 'two'].join()).sort()};
}

test('a photograph that starts to fade in takes no ground away while the programs with it are linked', () => {
  const f = fading(.01);
  f.ready.delete(f.root.shader);   // not one ancestor can stand in
  const first = f.frame([f.a, f.b, f.c]);
  assert.deepEqual(f.drawn(first), ['a,one', 'b,one', 'c,one'], 'every tile stands in for itself, as it was');
  assert.equal(f.layer.alpha, .01, 'the layer keeps its weight');
  assert.equal(f.retention.lastDecision().plain, 3);
  assert.deepEqual(f.retention.lastDecision().waiting, []);
  assert.equal(f.retention.stats().pendingWithoutFallbackFrames, 0);
  f.ready.add(f.b.two);
  assert.deepEqual(f.drawn(f.frame([f.a, f.b, f.c])), ['a,one', 'b,two', 'c,one'], 'and takes its new program as soon as it is there');
  for (const tile of [f.a, f.c]) f.ready.add(tile.two);
  assert.deepEqual(f.drawn(f.frame([f.a, f.b, f.c])), ['a,two', 'b,two', 'c,two']);
});

test('tiles new to the picture keep the ground they come from, drawn without that photograph', () => {
  const f = fading(0);
  f.root.one = {_program: 'ready'}; f.root.two = {_program: null}; f.ready.add(f.root.one);
  Object.defineProperty(f.root, 'shader', {get: () => f.layer.alpha > 0 ? f.root.two : f.root.one});
  f.frame([f.root]);
  f.layer.alpha = .01;
  for (const tile of [f.a, f.b, f.c]) f.ready.delete(tile.one);   // neither with it nor without
  assert.deepEqual(f.drawn(f.frame([f.a, f.b, f.c])), ['root,one']);
  assert.deepEqual(f.retention.lastDecision().waiting, []);
  assert.equal(f.retention.lastDecision().plain, 1);
  assert.equal(f.retention.leaning(), true, 'and the photograph waits before it is seen');
  assert.equal(f.layer.alpha, .01);
});

test('once it is seen, a parent that has the photograph comes before a tile without it', () => {
  const f = fading(1);
  f.frame([f.root]);
  assert.deepEqual(f.frame([f.a, f.b, f.c]).commandList.map(c => c.owner.id), ['root']);
  f.ready.delete(f.root.shader);
  assert.deepEqual(f.drawn(f.frame([f.a, f.b, f.c])), ['a,one', 'b,one', 'c,one'], 'without one, better the other photograph than the sky');
});

test('a coarse parent never covers fine world photos while the national photo program warms up', () => {
  const f=fading(1);
  f.root.level=9;f.root.data.vertexArray={};
  f.frame([f.root]);
  f.a.level=17;f.b.level=18;f.c.level=19;
  const pending=f.frame([f.a,f.b,f.c]);
  assert.deepEqual(f.drawn(pending),['a,one','b,one','c,one'],'keep ground detail with the available photograph');
  assert.equal(f.retention.bare(),0);
  assert.deepEqual(f.retention.lastDecision().refused,[9]);
  assert.equal(f.retention.lastDecision().plain,3);
  const pick={commandList:[]};
  f.provider.updateForPick(pick);
  assert.deepEqual(f.drawn(pick),f.drawn(pending));
  for(const tile of [f.a,f.b,f.c])f.ready.add(tile.two);
  assert.deepEqual(f.drawn(f.frame([f.a,f.b,f.c])),['a,two','b,two','c,two']);
  f.retention.release();
});

test('a partial set of provisional photos still needs the last complete ground',()=>{
  const f=fading(1);
  f.root.level=9;f.root.data.vertexArray={};
  f.frame([f.root]);
  f.a.level=17;f.b.level=17;
  f.ready.delete(f.b.one);
  assert.deepEqual(f.frame([f.a,f.b]).commandList.map(c=>c.owner.id),['root']);
  assert.equal(f.retention.bare(),0);
  f.ready.add(f.b.one);
  assert.deepEqual(f.drawn(f.frame([f.a,f.b])),['a,one','b,one']);
  f.retention.release();
});

test('a complete close photograph keeps its street detail while a covered world layer links',()=>{
  const f=fading(1),base={aerodtRole:'world_imagery',show:true,alpha:1};
  Object.assign(f.layer,{aerodtRole:'vworld',aerodtPhoto:true});
  f.provider._imageryLayers={length:2,get:i=>[base,f.layer][i]};
  const photo=(y,w)=>({textureCoordinateRectangle:{x:0,y,z:1,w},useWebMercatorT:true,
    readyImagery:{level:18,imageryLayer:f.layer,textureWebMercator:{width:256}}});
  const lower=photo(0,.26),upper=photo(.26,1),entries=[
    {readyImagery:{level:16,imageryLayer:base,texture:{width:256}}},upper,lower];
  f.root.level=16;f.root.data.vertexArray={};f.root.data.imagery=[entries[0]];f.frame([f.root]);
  const child={level:17,parent:f.root,data:{imagery:entries},
    get shader(){return !base.alpha?f.b.one:f.layer.alpha?f.a.two:f.a.one;}};
  const render=()=>{const frame=f.frame([child]);assert.equal(frame.commandList.length,1);
    assert.equal(base.alpha,1);assert.equal(f.layer.alpha,1);return frame.commandList[0].shaderProgram;};
  assert.equal(render(),f.b.one);
  upper.textureCoordinateRectangle.y=.29;
  assert.equal(render(),f.root.shader,'a gap needs the underlying photograph');
  upper.textureCoordinateRectangle.y=.26;
  lower.readyImagery.textureWebMercator.width=1;
  assert.equal(render(),f.root.shader,'an error pixel cannot replace the whole photograph');
  lower.readyImagery.textureWebMercator.width=256;
  f.layer.alpha=.8;
  assert.equal(f.frame([child]).commandList[0].shaderProgram,f.root.shader,'a blend needs both photographs');
  f.layer.alpha=1;
  f.ready.add(f.a.two);assert.equal(render(),f.a.two);
  f.retention.release();
});

test('the ground under the streets can draw alone while both composite programs are pending',()=>{
  const f=fading(1),streets={aerodtRole:'surroundings',alpha:1,show:true};
  const base={aerodtRole:'world_imagery',show:true,alpha:1};
  f.provider._imageryLayers={length:3,get:i=>[base,f.layer,streets][i]};
  f.root.level=9;f.root.data.vertexArray={};f.frame([f.root]);
  const child={id:'close',level:18,parent:f.root,data:{imagery:[
    {readyImagery:{imageryLayer:base,texture:{width:256}}},
    {readyImagery:{imageryLayer:streets,texture:{width:512}}}
  ]},get shader(){return f.layer.alpha?f.a.two:streets.alpha?f.b.two:f.c.one;}};
  const render=()=>{const list=f.frame([child]).commandList;assert.equal(list.length,1);return list[0].shaderProgram;};
  assert.equal(render(),f.c.one);
  assert.equal(f.retention.bare(),0);
  assert.deepEqual([f.layer.alpha,streets.alpha],[1,1]);
  f.ready.add(f.b.two);assert.equal(render(),f.b.two);
  f.ready.add(f.a.two);assert.equal(render(),f.a.two);
  f.retention.release();
});

test('a photograph that has just gone stays, unseen, until the programs without it are there', () => {
  const f = fading(0);
  f.ready.delete(f.root.shader);
  for (const tile of [f.a, f.b, f.c]) {f.ready.delete(tile.one); f.ready.add(tile.two);}
  const alphas = [], show = f.provider.showTileThisFrame;
  f.provider.showTileThisFrame = function (tile) {alphas.push(f.layer.alpha); return show.call(this, tile);};
  assert.deepEqual(f.drawn(f.frame([f.a, f.b, f.c])), ['a,two', 'b,two', 'c,two']);
  assert.ok(alphas.every(alpha => alpha > 0 && alpha < .01), 'too faint to be seen');
  assert.equal(f.layer.alpha, 0);
});

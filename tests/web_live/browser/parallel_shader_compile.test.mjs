import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {airframeShadowWeight,compileShadersInParallel,prelinkEnvironment,stageAirframe,heldBack} from '../../../visualization/web/parallel_shader_compile.js';

// A WebGL stand-in that records calls and completes background links on demand.
function glWith({extension = true} = {}) {
  const calls = [], done = new Set();
  let next = 1;
  const ext = {COMPLETION_STATUS_KHR: 0x91B1};
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, calls, done,
    getExtension: name => (extension && name === 'KHR_parallel_shader_compile' ? ext : null),
    createShader: type => ({shader: next++, type}), shaderSource: (s, src) => {s.src = src;}, compileShader: () => calls.push('compile'),
    createProgram: () => ({program: next++, attached: [], bound: {}}), attachShader: (p, s) => p.attached.push(s.src),
    bindAttribLocation: (p, location, name) => {p.bound[name] = location;}, linkProgram: p => calls.push(['link', p]),
    deleteShader: () => {}, deleteProgram: p => calls.push(['delete', p]),
    getProgramParameter: (p, name) => {assert.equal(name, ext.COMPLETION_STATUS_KHR, 'never the blocking LINK_STATUS'); return done.has(p);},
  };
  return gl;
}
function cesium() {
  const executed = [];
  class DrawCommand {
    constructor(options) {Object.assign(this, options);}
    execute(context, passState) {executed.push(this); if (!this._shaderProgram._program) this._shaderProgram._program = 'linked-by-cesium';}
  }
  return {C: {DrawCommand, Pass: {GLOBE: 2, CESIUM_3D_TILE: 5, OPAQUE: 8, TRANSLUCENT: 9, OVERLAY: 13}}, executed};
}
const shaderProgram = () => ({_vertexShaderText: 'vs', _fragmentShaderText: 'fs', _attributeLocations: {position: 0, normal: 1}});

test('an airframe stages the body, rotor and first selection together while other primitives continue drawing',()=>{
  const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C);
  const body=shaderProgram(),rotor=shaderProgram(),pick=shaderProgram(),native=[];
  for(const s of [body,rotor,pick])Object.defineProperty(s,'vertexAttributes',{get(){this._program={};native.push(s);return {};}});
  const commands=[body,rotor].map(shader=>({pass:C.Pass.OPAQUE,derivedCommands:{
    logDepth:{command:{shaderProgram:shader,derivedCommands:{picking:{pickCommand:{shaderProgram:pick}}}}}}}));
  const model={ready:true,update(frame){frame.commandList.push(...commands);}};
  const original=model.update,scene={context:{_gl:gl},updateDerivedCommands(){},requestRender(){}};
  let completed=0;assert.equal(stageAirframe(C,scene,model,()=>{completed++;return false;}),true);
  const frame={passes:{render:true},frameNumber:0,useLogDepth:true};
  function next(){frame.commandList=['ground'];frame.frameNumber++;model.update(frame);return frame.commandList;}
  assert.deepEqual(next(),['ground']);
  for(const call of gl.calls)if(call[0]==='link')gl.done.add(call[1]);
  assert.deepEqual(next(),['ground']);assert.equal(native.length,1);assert.equal(completed,0);
  assert.deepEqual(next(),['ground']);assert.equal(native.length,2);assert.equal(completed,0);
  assert.deepEqual(next(),['ground']);assert.equal(completed,1);assert.equal(model.update,original);
  assert.deepEqual(next(),['ground',...commands]);compiler.release();
});

test('a draw with an unlinked program starts a background link and is skipped until it completes', () => {
  const {C, executed} = cesium(), gl = glWith(), context = {_gl: gl};
  const handle = compileShadersInParallel(C);
  const shader = shaderProgram(), command = new C.DrawCommand({_shaderProgram: shader, pass: C.Pass.CESIUM_3D_TILE});
  command.execute(context);
  assert.equal(executed.length, 0, 'skipped: the frame never waits for the compile');
  const link = gl.calls.find(call => Array.isArray(call) && call[0] === 'link')[1];
  assert.deepEqual(link.attached, ['vs', 'fs']);
  assert.deepEqual(link.bound, {position: 0, normal: 1}, 'the same attribute bindings Cesium will use (one cache entry)');
  command.execute(context); command.execute(context);
  assert.equal(executed.length, 0);assert.equal(handle.stats().started, 1, 'one background link per program');
  gl.done.add(link);
  command.execute(context);
  assert.equal(executed.length, 1, 'drawn once the background link is done');
  assert.ok(gl.calls.some(call => Array.isArray(call) && call[0] === 'delete' && call[1] === link));
  command.execute(context);
  assert.equal(executed.length, 2, 'a linked program goes straight through');
  assert.deepEqual({started: handle.stats().started, completed: handle.stats().completed, deferred: handle.stats().deferredDraws}, {started: 1, completed: 1, deferred: 3});
  handle.release();
});

test('overlay and compute-like passes, linked programs and contexts without the extension keep Cesium\'s path', () => {
  const {C, executed} = cesium();
  const handle = compileShadersInParallel(C);
  const overlay = new C.DrawCommand({_shaderProgram: shaderProgram(), pass: C.Pass.OVERLAY});
  overlay.execute({_gl: glWith()});
  assert.equal(executed.length, 1, 'post-processing and overlays draw as before');
  const plain = new C.DrawCommand({_shaderProgram: shaderProgram(), pass: C.Pass.OPAQUE});
  plain.execute({_gl: glWith({extension: false})});
  assert.equal(executed.length, 2, 'no extension, no deferral');
  assert.equal(compileShadersInParallel(C), handle, 'patched once');
  handle.release();
  assert.equal(C.DrawCommand.prototype.aerodtParallelCompile, undefined);
});

test('a program whose owner is destroyed mid-compile is dropped by the sweep', () => {
  const {C} = cesium(), gl = glWith(), context = {_gl: gl};
  const handle = compileShadersInParallel(C);
  const shader = {...shaderProgram(), isDestroyed: () => true};
  new C.DrawCommand({_shaderProgram: shader, pass: C.Pass.TRANSLUCENT}).execute(context);
  assert.equal(handle.sweep(gl), 1);
  assert.equal(handle.stats().abandoned, 1);
  handle.release();
});

test('preparing a globe shader leaves its completed background link for the draw to consume', () => {
  const {C, executed} = cesium(), gl = glWith(), context = {_gl: gl};
  const handle = compileShadersInParallel(C);
  const shader = shaderProgram();
  assert.equal(handle.prepare(gl, shader), false);
  const link = gl.calls.find(call => Array.isArray(call) && call[0] === 'link')[1];
  gl.done.add(link);
  assert.equal(handle.prepare(gl, shader), true);
  assert.equal(handle.prepare(gl, shader), true);
  assert.equal(handle.stats().started, 1, 'preflight must not repeat the background link');
  assert.equal(handle.stats().completed, 0, 'only execute consumes the pending link');
  new C.DrawCommand({_shaderProgram: shader, pass: C.Pass.GLOBE}).execute(context);
  assert.equal(executed.length, 1);
  assert.equal(handle.stats().completed, 1);
  handle.release();
});

test('outside the globe pass one finished program a frame is handed to Cesium; the rest wait a frame each', () => {
  const {C, executed} = cesium(), gl = glWith();
  const frameState = {frameNumber: 10}, context = {_gl: gl, uniformState: {frameState}};
  const handle = compileShadersInParallel(C);
  const models = [1, 2, 3].map(k => new C.DrawCommand({name: `model${k}`, _shaderProgram: shaderProgram(), pass: C.Pass.OPAQUE}));
  const ground = [1, 2].map(k => new C.DrawCommand({name: `ground${k}`, _shaderProgram: shaderProgram(), pass: C.Pass.GLOBE}));
  const everything = [...models, ...ground];
  for (const command of everything) command.execute(context);              // the background links start
  for (const call of gl.calls) if (Array.isArray(call) && call[0] === 'link') gl.done.add(call[1]);   // and all finish
  frameState.frameNumber = 11;
  for (const command of everything) command.execute(context);
  assert.deepEqual(executed.map(command => command.name), ['model1', 'ground1', 'ground2'],
    'one model; and both pieces of ground, which tile selection has already been promised');
  frameState.frameNumber = 12;
  for (const command of everything) command.execute(context);
  assert.deepEqual(executed.slice(3).map(command => command.name), ['model1', 'model2', 'ground1', 'ground2'], 'the next model, and those already linked');
  frameState.frameNumber = 13;
  for (const command of everything) command.execute(context);
  assert.deepEqual(executed.slice(7).map(command => command.name), ['model1', 'model2', 'model3', 'ground1', 'ground2']);
  assert.equal(handle.stats().spreadDraws, 3, 'two waited a frame, one of them two');
  assert.equal(handle.stats().completed, 5);
  // a burst of programs: none is kept from the screen more than six frames after it was ready
  const burst = Array.from({length: 12}, (_, k) => new C.DrawCommand({name: `tile${k}`, _shaderProgram: shaderProgram(), pass: C.Pass.CESIUM_3D_TILE}));
  frameState.frameNumber = 20;
  for (const command of burst) command.execute(context);
  for (const call of gl.calls) if (Array.isArray(call) && call[0] === 'link') gl.done.add(call[1]);
  const drawnAt = new Map();
  for (let frame = 21; frame <= 30; frame += 1) {
    frameState.frameNumber = frame;
    const before = executed.length;
    for (const command of burst) command.execute(context);
    for (const command of executed.slice(before)) if (!drawnAt.has(command.name)) drawnAt.set(command.name, frame);
  }
  assert.equal(drawnAt.size, 12);
  assert.deepEqual([21, 22, 23, 24, 25, 26].map(frame => [...drawnAt.values()].filter(at => at === frame).length), [1, 1, 1, 1, 1, 1], 'one a frame');
  assert.equal(Math.max(...drawnAt.values()), 27, 'and the rest together once they have waited six');
  handle.release();
});

// A scene whose engine works out the light round its models, and every program it took from the cache for that.
function lightScene(){
  const {C}=cesium(),context={_gl:glWith()},warmed=[],owned=[],done=new Set(),ticks=[];
  Object.assign(C,{_shadersBrdfLutGeneratorFS:'brdf',_shadersAtmosphereCommon:'atmo',
    _shadersComputeRadianceMapFS:'radiance',_shadersComputeIrradianceFS:'irradiance',
    _shadersConvolveSpecularMapVS:'reflectV',_shadersConvolveSpecularMapFS:'reflectF',
    ShaderSource:class{constructor(options){Object.assign(this,options);}}});
  C.DrawCommand.prototype.aerodtParallelCompile={warm(gl,shader,frame){
    assert.equal(gl,context._gl);assert.ok(frame>=5);warmed.push(shader);return done.has(shader);
  }};
  const acquire=s=>{const shader={s,refs:1,destroy(){this.refs--;}};owned.push(shader);return shader;};
  context.createViewportQuadCommand=s=>({shaderProgram:acquire(s)});
  C.ShaderProgram={fromCache(options){
    assert.equal(options.context,context);assert.equal(options.attributeLocations.positions,0);
    assert.equal(options.vertexShaderSource,'reflectV');
    return acquire(options.fragmentShaderSource);
  }};
  const scene={context,frameState:{frameNumber:5},preUpdate:{addEventListener:f=>{ticks.push(f);return ()=>ticks.splice(ticks.indexOf(f),1);}}};
  return {C,scene,owned,warmed,done,ticks};
}
test('the flight room starts BRDF, radiance, diffuse and reflection links on its own context without blocking its cameras',()=>{
  const {C,scene,owned,warmed,done,ticks}=lightScene();
  const dispose=prelinkEnvironment(C,scene);
  assert.equal(owned.length,4);
  assert.deepEqual(owned.map(p=>p.s.sources??p.s).sort(),[['atmo','radiance'],'brdf',['irradiance'],'reflectF']);
  assert.equal(warmed.length,4);
  done.add(owned[0]);scene.frameState.frameNumber++;ticks[0]();
  assert.equal(owned[0].refs,0);assert.equal(owned[2].refs,1);
  dispose();assert.equal(ticks.length,0);assert.ok(owned.every(p=>p.refs===0));
  assert.equal(prelinkEnvironment(C,{}),null);
});

test('a page that keeps no unused programs holds those of its light, linked or not, until it lets go of them',()=>{
  const {C,scene,owned,done,ticks}=lightScene();
  const dispose=prelinkEnvironment(C,scene,{hold:true});
  for(const program of owned.slice(0,3))done.add(program);
  scene.frameState.frameNumber++;ticks[0]();
  assert.ok(owned.every(p=>p.refs===1),'the trees that need them come minutes later');
  assert.equal(dispose.pending(),true);
  done.add(owned[3]);scene.frameState.frameNumber++;ticks[0]();
  assert.equal(ticks.length,0,'nothing is asked for in the frames after');assert.equal(dispose.pending(),false);
  assert.ok(owned.every(p=>p.refs===1));
  dispose();dispose();assert.ok(owned.every(p=>p.refs===0),'once each');
  const linked=lightScene();
  linked.C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>true};
  const release=prelinkEnvironment(linked.C,linked.scene,{hold:true});
  assert.equal(linked.ticks.length,0);assert.ok(linked.owned.every(p=>p.refs===1));
  release();assert.ok(linked.owned.every(p=>p.refs===0));
});

test('a program of the light that fails to link, as in a lost context, does not stop the frame it was tried in',()=>{
  const {C,scene,owned,done,ticks}=lightScene(),compiler=C.DrawCommand.prototype.aerodtParallelCompile,warm=compiler.warm;
  const dispose=prelinkEnvironment(C,scene,{hold:true});
  compiler.warm=(gl,shader,frame)=>{if(shader===owned[1])throw new Error('Program failed to link.');return warm(gl,shader,frame);};
  done.add(owned[0]);scene.frameState.frameNumber++;
  assert.doesNotThrow(()=>ticks[0](),'the engine stops drawing for good when a frame throws');
  assert.deepEqual(owned.map(p=>p.refs),[1,0,1,1],'left to the pass that uses it, if one ever does');
  done.add(owned[2]);done.add(owned[3]);scene.frameState.frameNumber++;ticks[0]();
  assert.equal(ticks.length,0);dispose();assert.ok(owned.every(p=>p.refs===0));
});

test('the map links the same programs of its light beside its frames, on every device, once its compiler is there',()=>{
  // Left to the engine they were linked inside the frames that first ran them: 0.25 to 0.4 s with the first aircraft on a
  // phone, which has no warm-up, and 0.06, 0.1 and 0.3 to 0.5 s at the first vertiport beside surveyed trees everywhere.
  // A handheld page throws an unused program away in the next frame (shader_retention.js, no programs kept).
  const globe=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
  const compiler=globe.indexOf('\n    this.parallelCompile=compileShadersInParallel(C);'),light=globe.indexOf('\n    prelinkEnvironment(C,v.scene,{hold:this.handheld});');
  assert.ok(compiler>0&&light>compiler&&light<globe.indexOf('warmUpShaders() {'));
});

test('heavy material links share an in-flight limit across staging and first draw, independent of simple terrain', () => {
  const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C);
  const frameState={frameNumber:8},ctx={_gl:gl,uniformState:{frameState}};
  const materials=Array.from({length:32},(_,i)=>({...shaderProgram(),_fragmentShaderText:
    '#define LIGHTING_PBR\n'+('x'.repeat(30000))+i}));
  const draws=materials.map(s=>new C.DrawCommand({_shaderProgram:s,pass:C.Pass.OPAQUE}));
  const linked=()=>gl.calls.filter(c=>c[0]==='link').map(c=>c[1]);
  for(const c of draws)c.execute(ctx);
  const burst=linked().length;
  assert.ok(burst>0&&burst<=8, 'no 32-program pile-up on the driver thread pool');
  for(const s of materials)compiler.warm(gl,s,frameState.frameNumber);
  assert.equal(linked().length,burst);
  const ground=shaderProgram();
  assert.equal(compiler.prepare(gl,ground),false);
  assert.equal(linked().length,burst+1);
  frameState.frameNumber++;
  for(const c of draws)c.execute(ctx);
  assert.equal(linked().length,burst+1,'unfinished links hold slots across frames');
  gl.done.add(linked()[0]);frameState.frameNumber++;
  for(const c of draws)c.execute(ctx);
  assert.equal(linked().length,burst+2,'release only the finished link');
  for(let i=0;i<50;i++){
    for(const p of linked())gl.done.add(p);
    frameState.frameNumber++;
    for(const c of draws)c.execute(ctx);
    if(materials.every(m=>m._program))break;
  }
  assert.ok(materials.every(m=>m._program));
  assert.equal(linked().length,materials.length+1);
});

test('a scene with an uninitialized Direct3D 11 MRT uses the two native OIT passes and retains single target outputs',async()=>{
  const {prepareTranslucency}=await import('../../../visualization/web/parallel_shader_compile.js');
  class Layers{
    constructor(options){
      this._translucentMRTSupport=options.drawBuffers;
      this._translucentMultipassSupport=!options.drawBuffers&&options.colorBufferFloat&&options.depthTexture&&options.floatBlend;
    }
    destroy(){this.disposed=true;}
  }
  const C={VERSION:'1.143.0'},gl={getExtension:()=>({UNMASKED_RENDERER_WEBGL:9}),getParameter:()=> 'ANGLE (Direct3D11)'};
  const shaderCache={createDerivedShaderProgram(a,kind,options){
    assert.equal(this,shaderCache);
    return options.fragmentShaderSource.sources.join('\n');
  }};
  const context={_gl:gl,webgl2:true,colorBufferFloat:true,depthTexture:true,floatBlend:true,shaderCache};
  const original=new Layers({drawBuffers:true}),scene={context,_view:{oit:original}};
  assert.equal(prepareTranslucency(C,scene),true);
  assert.equal(prepareTranslucency(C,scene),false,'never toggle a live target');
  assert.equal(original.disposed,true);
  assert.equal(scene._view.oit._translucentMultipassSupport,true);
  for(const kind of ['translucentMultipass','alphaMultipass','other']){
    const options={fragmentShaderSource:{sources:['vec4 czm_out_FragColor;','void main(){out_FragColor=vec4(1.);}']}};
    for(let i=0;i<2;i++){
      const src=shaderCache.createDerivedShaderProgram({},kind,options);
      assert.equal(src.match(/out vec4 out_FragColor;/g)?.length??0,kind==='other'?0:1);
    }
  }
});

test('other drivers, other versions and active buffers preserve their native OIT setup',async()=>{
  const {prepareTranslucency}=await import('../../../visualization/web/parallel_shader_compile.js');
  for(const [version,renderer,busy]of [['1.143.0','Metal',false],['1.144.0','Direct3D11',false],['1.143.0','Direct3D11',true]]){
    const gl={getExtension:()=>({UNMASKED_RENDERER_WEBGL:9}),getParameter:()=>renderer};
    const shaderCache={createDerivedShaderProgram(){}},native=shaderCache.createDerivedShaderProgram;
    const context={_gl:gl,webgl2:true,colorBufferFloat:true,depthTexture:true,floatBlend:true,shaderCache};
    const scene={context,_view:{oit:{_translucentMRTSupport:true,_opaqueFBO:busy?{}:null,constructor(){throw Error('must not replace');}}}};
    assert.equal(prepareTranslucency({VERSION:version},scene),false);
    assert.equal(shaderCache.createDerivedShaderProgram,native);
  }
});

test('initial material staging waits for local reflections but has a bounded fallback for an unavailable probe',async()=>{
  const {stageReflections}=await import('../../../visualization/web/parallel_shader_compile.js');
  for(const loaded of [true,false]){
    const {C}=cesium();
    let now=0,finished=0;
    const shader={_fragmentShaderText:'#define LIGHTING_PBR\n#define CUSTOM_SPHERICAL_HARMONICS\n'};
    const body={pass:C.Pass.OPAQUE,shaderProgram:shader},probe={pass:1};
    const model={environmentMapManager:{enabled:true,shouldUpdate:true},ready:true,
      update(f){f.commandList.push(probe,body);}};
    const original=model.update;
    stageReflections(C,model,()=>finished++,()=>now);
    const frame={passes:{render:true},commandList:['terrain']};
    model.update(frame);
    assert.deepEqual(frame.commandList,['terrain',probe], 'keep the probe and prior commands alive');
    assert.equal(finished,0);
    now=loaded?100:1900;
    if(loaded)shader._fragmentShaderText+='#define SPECULAR_IBL\n';
    frame.commandList=[];
    model.update(frame);
    assert.deepEqual(frame.commandList,[probe,body]);
    assert.equal(model.update,original);
    assert.equal(finished,1);
  }
});

// Model only Cesium's public lazy getter. The driver still has to be the
// receiver of every call, including uploads long after the getter returns.
function reflectingShader(gl){
  const s=Object.assign(shaderProgram(),{_gl:gl});
  Object.defineProperty(s,'vertexAttributes',{get(){
    if(this._program)return this._vertexAttributes;
    const ctx=this._gl;
    const vertex=ctx.createShader(ctx.VERTEX_SHADER),fragment=ctx.createShader(ctx.FRAGMENT_SHADER);
    ctx.shaderSource(vertex,this._vertexShaderText);ctx.shaderSource(fragment,this._fragmentShaderText);
    ctx.compileShader(vertex);ctx.compileShader(fragment);
    const program=ctx.createProgram();
    ctx.attachShader(program,vertex);ctx.attachShader(program,fragment);
    for(const [name,id]of Object.entries(this._attributeLocations))ctx.bindAttribLocation(program,id,name);
    ctx.linkProgram(program);
    ctx.deleteShader(vertex);ctx.deleteShader(fragment);
    if(this.fail)throw new Error('reflection failed');
    this._program=program;this._vertexAttributes={};
    this.upload=x=>ctx.uniform1f('brightness',x);
    return this._vertexAttributes;
  }});
  return s;
}

test('1.143 material reflection consumes the completed native program exactly once, without patching WebGL',()=>{
  const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C);
  C.VERSION='1.143.0';
  const linked=gl.linkProgram,uploads=[];
  gl.uniform1f=function(name,value){assert.equal(this,gl);uploads.push([name,value]);};
  const shaders=[reflectingShader(gl),reflectingShader(gl)];
  for(const [i,s] of shaders.entries()){
    assert.equal(compiler.prepare(gl,s),false);
    const program=gl.calls.at(-1)[1];
    assert.equal(compiler.warm(gl,s,10+i),false);
    gl.done.add(program);
    assert.ok(compiler.warm(gl,s,10+i));
    assert.equal(s._program,program);
    assert.equal(s._gl,gl);
    assert.equal(gl.linkProgram,linked);
    assert.equal(compiler.sweep(gl),0);
    assert.equal(gl.calls.filter(c=>c[0]==='link').length,i+1);
    assert.equal(gl.calls.filter(c=>c[0]==='delete').length,0);
  }
  shaders[0].upload(.1);shaders[1].upload(.75);shaders[0].upload(.5);
  assert.deepEqual(uploads,[['brightness',.1],['brightness',.75],['brightness',.5]]);
  assert.equal(compiler.stats().reused,2);
});

test('an unknown engine, changed layout, source or context falls back to a native link',()=>{
  for(const change of [
    (C,s)=>{C.VERSION='1.144.0';},
    (C,s)=>{s._attributeLocations.normal=3;},
    (C,s)=>{s._fragmentShaderText+=' v2';},
    (C,s)=>{s._gl=glWith();},
  ]){
    const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C);
    C.VERSION='1.143.0';
    const s=reflectingShader(gl);
    compiler.prepare(gl,s);
    const program=gl.calls.at(-1)[1];
    gl.done.add(program);
    change(C,s);
    assert.ok(compiler.warm(gl,s,1));
    assert.notEqual(s._program,program);
    assert.deepEqual(gl.calls.filter(c=>c[0]==='delete'),[['delete',program]]);
    assert.equal(compiler.stats().reused,0);
  }
});

test('failed reflection restores the context, frees an unclaimed link and allows further compiles',()=>{
  const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C);
  C.VERSION='1.143.0';
  const s=reflectingShader(gl);
  s.fail=true;
  compiler.prepare(gl,s);
  const failed=gl.calls.at(-1)[1];
  gl.done.add(failed);
  assert.throws(()=>compiler.warm(gl,s,1),/reflection failed/);
  assert.equal(s._gl,gl);
  assert.deepEqual(gl.calls.filter(c=>c[0]==='delete'),[['delete',failed]]);
  s.fail=false;
  assert.equal(compiler.prepare(gl,s),false);
  const good=gl.calls.at(-1)[1];
  gl.done.add(good);
  assert.equal(compiler.warm(gl,s,2),true);
  assert.equal(s._program,good);
});

test('a selected monitor airframe can start drawing before its reflection probe settles',()=>{
 const {C}=cesium(),gl=glWith();
 C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>true};
 const scene={context:{_gl:gl},requestRender(){},updateDerivedCommands(){}};
 for(const reflectionWaitMs of [undefined,120]){
   let now=0,complete=false;
   const model={ready:true,environmentMapManager:{enabled:true},update(f){
     f.commandList.push({pass:C.Pass.OPAQUE,shaderProgram:{_fragmentShaderText:'#define CUSTOM_SPHERICAL_HARMONICS'}});
   }};
   stageAirframe(C,scene,model,()=>{complete=true;},{now:()=>now,reflectionWaitMs});
   const render=()=>model.update({passes:{render:true},frameNumber:now,commandList:[]});
   render();assert.equal(complete,false);
   now=120;render();assert.equal(complete,reflectionWaitMs===120);
   now=1500;render();assert.equal(complete,true);
 }
});
test('a long KP-2 material list yields between derived program builds while lighting work keeps running',()=>{
  const {C}=cesium(),gl=glWith(),scene={context:{_gl:gl},requestRender(){},updateDerivedCommands(d){
    if(!built.has(d)){now+=2;built.add(d);}
  }};
  const built=new Set();let now=0,complete=0;
  C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>true};
  const cube={pass:1},terrain={pass:2};
  const commands=Array.from({length:47},()=>({pass:C.Pass.OPAQUE,shaderProgram:{}}));
  const model={ready:true,update(frame){frame.commandList.push(commands[0],cube,...commands.slice(1));}};
  assert.equal(stageAirframe(C,scene,model,()=>{complete++;},{now:()=>now}),true);
  let frame;
  for(let f=0;f<60&&!complete;f++){
    frame={passes:{render:true},frameNumber:f,commandList:[terrain]};
    const before=built.size;
    model.update(frame);
    assert.ok(built.size>before&&built.size-before<=4);
    if(!complete)assert.deepEqual(frame.commandList,[terrain,cube]);
  }
  assert.equal(complete,1);
  assert.equal(built.size,commands.length);
  assert.equal(frame.commandList.length,commands.length+2);
});

test('per-frame command wrappers cannot starve staging of an otherwise stable airframe',()=>{
  const {C}=cesium(),gl=glWith();
  C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>true};
  let complete=0;
  const shapes=Array.from({length:85},()=>({}));
  const model={ready:true,update(frame){
    for(const shaderProgram of shapes)frame.commandList.push({pass:C.Pass.OPAQUE,shaderProgram});
  }};
  stageAirframe(C,{context:{_gl:gl},requestRender(){},updateDerivedCommands(){}},model,()=>complete++);
  for(let f=0;f<10;f++)model.update({passes:{render:true},frameNumber:f,commandList:[]});
  assert.equal(complete,1);
});

test('a light aircraft cannot start a synchronous probe while its own environment programs are linking',async()=>{
  const {stageReflections}=await import('../../../visualization/web/parallel_shader_compile.js');
  const {C}=cesium(),calls=[];
  let now=0,pending=true;
  const m={ready:false,update(f){calls.push(f.frameNumber);this.ready=true;}};
  const original=m.update;
  stageReflections(C,m,()=>calls.push('shown'),()=>now,()=>pending);
  function frame(n){m.update({passes:{render:true},commandList:[],frameNumber:n});}
  frame(0);
  now=160;
  frame(1);
  assert.deepEqual(calls,[0], 'resource load proceeds but first probe waits');
  pending=false;now=650;
  frame(2);assert.equal(m.update,original);
  assert.deepEqual(calls,[0,2,'shown']);
  stageReflections(C,m,()=>calls.push('timeout'),()=>now,()=>true);
  frame(3);now+=2900;frame(4);
  assert.equal(m.update,original);
  assert.deepEqual(calls,[0,2,'shown',4,'timeout']);
});

for(const firstSun of [true,false])test('KP-2 keeps the cabin and shell intact across '+(firstSun?'midday':'night')+' start, dusk and approach',()=>{
  const {C}=cesium(),gl=glWith();
  C.VERSION='1.143.0';
  const done=new Set(),asked=new Set();
  C.DrawCommand.prototype.aerodtParallelCompile={warm(gl,program){asked.add(program);return done.has(program);}};
  const crew={pass:13},body={pass:8,receiveShadows:true,castShadows:true,shaderProgram:'paint'},
    glass={pass:9,receiveShadows:true,castShadows:true,shaderProgram:'glass'},
    stand={pass:8,receiveShadows:true};
  const scene={context:{_gl:gl},requestRender(){},updateDerivedCommands(draw){
    const shadow=draw.receiveShadows&&sun;
    const oit=draw===glass?{
      translucentCommand:{shaderProgram:'t'},alphaCommand:{shaderProgram:'a'},
      shadows:{translucentCommand:{shaderProgram:'ts'},alphaCommand:{shaderProgram:'as'}},
    }:undefined;
    draw.derivedCommands={shadows:{castCommands:sun?[{shaderProgram:'caster'}]:[]},
      logDepth:{command:{shaderProgram:draw.shaderProgram,receiveShadows:draw.receiveShadows,
        derivedCommands:{oit,shadows:shadow?{receiveCommand:{shaderProgram:draw.shaderProgram+'Shadow'}}:undefined}}}};
  }};
  const model={ready:true,update(frame){frame.commandList.push(body,crew,glass);}};
  const original=model.update;
  let sun=firstSun,complete=0,frames=0;
  const render=()=>{
    const frame={passes:{render:true},shadowState:{lightShadowsEnabled:sun},frameNumber:++frames,useLogDepth:true,
      commandList:[stand],afterRender:[]};
    model.update(frame);
    assert.equal(stand.receiveShadows,true);
    assert.equal(frame.commandList.includes(crew),true);
    assert.equal(frame.commandList.includes(body),frame.commandList.includes(glass));
    const visible=frame.commandList.includes(body);
    const lit=sun&&body.receiveShadows;
    if(visible){
      assert.equal(body.receiveShadows,glass.receiveShadows);
      for(const id of lit?['paintShadow','ts','as']:['paint','a','t'])assert.ok(done.has(id),'not ready '+id);
    }
    frame.afterRender.forEach(f=>f());
    assert.ok(body.receiveShadows&&glass.receiveShadows);
    return visible&&lit?'sun':visible?'plain':'none';
  };
  stageAirframe(C,scene,model,()=>{complete++;});
  assert.equal(render(),'none');
  for(const id of ['paint','a','t'])assert.ok(asked.has(id),'must prepare '+id);
  for(const id of asked)done.add(id);
  assert.equal(render(),'plain');
  assert.equal(complete,1);
  sun=true;
  assert.equal(render(),'plain');
  for(const id of ['paintShadow','ts','as','caster'])assert.ok(asked.has(id),id);
  sun=false;assert.equal(render(),'plain');
  done.add('paintShadow');
  sun=true;assert.equal(render(),'plain');
  for(const id of asked)done.add(id);
  assert.equal(render(),'sun');
  assert.equal(model.update,original);
  sun=false;assert.equal(render(),'plain');
  sun=true;assert.equal(render(),'sun');
  assert.equal(complete,1);
});

test('the first bright frame still has the previous night shadow state, and the parked shutter is staged with its body',()=>{
 const {C}=cesium(),gl=glWith(),done=new Set(),asked=new Set();
 C.VERSION='1.143.0';
 C.DrawCommand.prototype.aerodtParallelCompile={warm(gl,program){asked.add(program);return done.has(program);}};
 const disc={show:false},solid={pass:8,receiveShadows:true,castShadows:true,shaderProgram:'paint'},
   sweep={pass:9,receiveShadows:true,castShadows:true,shaderProgram:'sweep'};
 const scene={context:{_gl:gl},shadowMap:{enabled:false},requestRender(){},updateDerivedCommands(d){
   const id=d.shaderProgram;
   d.derivedCommands={shadows:{castCommands:[{shaderProgram:id+'Cast'}],receiveCommand:{shaderProgram:id+'Sun'}}};
 }};
 const model={ready:true,update(frame){frame.commandList.push(solid);if(disc.show)frame.commandList.push(sweep);}};
 let n=0;
 const update=sun=>{
   const frame={passes:{render:true},frameNumber:++n,shadowState:{lightShadowsEnabled:sun},afterRender:[],commandList:[]};
   model.update(frame);
   assert.equal(disc.show,false,'prepare the shader without changing the pose');
   const on=frame.commandList.includes(solid)?[solid.receiveShadows,solid.castShadows]:[];
   frame.afterRender.forEach(f=>f());
   assert.equal(solid.receiveShadows,true);assert.equal(solid.castShadows,true);
   return on;
 };
 stageAirframe(C,scene,model,()=>{},{transparentParts:()=>[disc]});
 assert.deepEqual(update(false),[]);
 assert.ok(asked.has('sweep'));
 done.add('paint');done.add('sweep');update(false);
 scene.shadowMap.enabled=true;
 assert.deepEqual(update(false),[false,false],'the light is on but the list of shadow maps updates later');
 assert.deepEqual(update(true),[false,false]);
 assert.ok(asked.has('sweepCast')&&asked.has('sweepSun'));
 for(const s of asked)done.add(s);
 assert.deepEqual(update(true),[true,true]);
 assert.equal(disc.show,false);
});

test('a newly ready airframe settles into its cast shadow without changing the saved scene light',()=>{
 const {C}=cesium(),gl=glWith(),scene={context:{_gl:gl},requestRender(){},updateDerivedCommands(){}};
 C.VERSION='1.143.0';
 C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>true};
 const paint={pass:8,shaderProgram:{},receiveShadows:true,castShadows:true,
    derivedCommands:{shadows:{castCommands:[{shaderProgram:{}}],receiveCommand:{shaderProgram:{}}}}};
 const model={ready:true,update(frame){frame.commandList.push(paint);}};
 let clock=90;
 const step=()=>{
   const frame={commandList:[],passes:{render:true},afterRender:[],shadowState:{lightShadowsEnabled:true}};
   model.update(frame);frame.afterRender.forEach(f=>f());
 };
 assert.equal(airframeShadowWeight(model,clock),1);
 stageAirframe(C,scene,model,()=>{},{now:()=>clock});
 step();clock+=2000;
 assert.equal(airframeShadowWeight(model,clock),0,'surface and glass can be ready ahead of the light');
 step();
 assert.equal(airframeShadowWeight(model,clock),0);
 assert.ok(airframeShadowWeight(model,clock+160)>.1&&airframeShadowWeight(model,clock+160)<.8);
 assert.equal(airframeShadowWeight(model,clock+600),1);
 assert.equal(airframeShadowWeight({},clock),1);
});

test('first depth-only draws of transmissive airframe parts share the frame before sunlight is revealed',()=>{
 const {C}=cesium(),gl=glWith(),scene={context:{_gl:gl},shadowMap:{enabled:true,darkness:1},requestRender(){},updateDerivedCommands(){}};
 C.VERSION='1.143.0';
 const shader=()=>({_program:{}});
 C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>true};
 const variants=Array.from({length:5},shader);
 const list=Array.from({length:12},(_,i)=>({pass:9,shaderProgram:shader(),castShadows:true,receiveShadows:true,
   derivedCommands:{shadows:{castCommands:[{shaderProgram:variants[i%variants.length]}],receiveCommand:{shaderProgram:shader()}}}}));
 const model={ready:true,update(f){f.commandList.push(...list);}};
 const original=model.update,seen=new Set();
 let frames=0;
 stageAirframe(C,scene,model,()=>{},{now:()=>0});
 while(model.update!==original&&frames<15){
   const f={commandList:[],frameNumber:++frames,passes:{render:true},afterRender:[],shadowState:{lightShadowsEnabled:true}};
   model.update(f);
   const old=seen.size;
   for(const d of f.commandList)if(d.castShadows)seen.add(d.derivedCommands.shadows.castCommands[0].shaderProgram);
   assert.ok(seen.size-old<=1,'at most one cold glass/rotor program consumes a real depth target each frame');
   if(old<4)assert.equal(list.some(d=>d.receiveShadows),false);
   f.afterRender.forEach(fn=>fn());
   assert.ok(list.every(d=>d.castShadows&&d.receiveShadows));
 }
 assert.equal(model.update,original);
 assert.equal(seen.size,5);
});

test('only an adopted program detaches pending-deletion source handles after reflection',()=>{
 const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C);
 C.VERSION='1.143.0';
 const slot=reflectingShader(gl),removed=[];
 gl.detachShader=(program,shader)=>{
  assert.equal(slot._program,program);
  assert.equal(slot._gl,gl);
  removed.push([shader.type,shader.src]);
 };
 assert.equal(compiler.warm(gl,slot,4),false);
 assert.deepEqual(removed,[]);
 gl.done.add(gl.calls.at(-1)[1]);
 assert.ok(compiler.warm(gl,slot,5));
 assert.ok(compiler.warm(gl,slot,6));
 const changed=reflectingShader(gl);
 assert.equal(compiler.warm(gl,changed,8),false);
 changed._fragmentShaderText='changed';
 gl.done.add(gl.calls.at(-1)[1]);
 assert.ok(compiler.warm(gl,changed,9));
 assert.deepEqual(removed,[[gl.VERTEX_SHADER,'vs'],[gl.FRAGMENT_SHADER,'fs']]);
});

test('stage the pick shader for the active view and follow a depth change during loading',()=>{
 const {C}=cesium(),gl=glWith(),asked=new Set(),done=new Set();
 C.VERSION='1.143.0';
 C.DrawCommand.prototype.aerodtParallelCompile={warm(_,program){asked.add(program);return done.has(program);}};
 const view=kind=>({pass:C.Pass.OPAQUE,shaderProgram:kind,derivedCommands:{picking:{pickCommand:{shaderProgram:'pick-'+kind}}}});
 const body=view('normal');
 body.derivedCommands.logDepth={command:view('log')};
 const model={ready:true,update(f){f.commandList.push(body);}};
 const scene={context:{_gl:gl},requestRender(){},updateDerivedCommands(){}};
 let ready=0;
 assert.equal(stageAirframe(C,scene,model,()=>{ready++;}),true);
 const step=(frameNumber,useLogDepth)=>{
   asked.clear();
   model.update({frameNumber,useLogDepth,passes:{render:true},commandList:[],afterRender:[]});
   return [...asked].sort();
 };
 assert.deepEqual(step(1,true),['log','pick-log']);
 done.add('log');done.add('pick-log');
 assert.deepEqual(step(2,false),['normal','pick-normal']);
 assert.equal(ready,0);
 done.add('normal');done.add('pick-normal');
 step(3,false);
 assert.equal(ready,1);
});

test('where a person waits for the aircraft a frame links as many finished programs as fit into the time given',()=>{
  let clock=0;
  const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C,{now:()=>clock});
  const shaders=Array.from({length:6},()=>{
    const s=shaderProgram();
    Object.defineProperty(s,'vertexAttributes',{get(){this._program={};clock+=3;return {};}});
    return s;
  });
  const frame=(number,spendMs)=>shaders.map(s=>compiler.warm(gl,s,number,spendMs));
  assert.deepEqual(frame(1,8),[false,false,false,false,false,false]);
  for(const call of gl.calls)if(call[0]==='link')gl.done.add(call[1]);
  assert.deepEqual(frame(2,8),[true,true,true,false,false,false],'3 ms each: the third begins before 8 ms are over');
  assert.deepEqual(frame(3),[true,true,true,true,false,false],'without a time it is one a frame');
  compiler.release();
});

test('the plain program of a new shape is not linked for a check that compares nothing',()=>{
  const {C,executed}=cesium(),gl=glWith();
  C.VERSION='1.143.0';
  const made=[];
  C.ShaderProgram={replaceCache(){const s=reflectingShaderOf(gl);made.push(s);return s;}};
  const own=C.ShaderProgram.replaceCache,compiler=compileShadersInParallel(C);
  const links=()=>gl.calls.filter(c=>c[0]==='link').length;
  // what a Primitive does when it is made: the program, then the look at its attributes
  const plain=C.ShaderProgram.replaceCache({});
  void plain.vertexAttributes;
  assert.equal(links(),0,'made and looked at without a link');
  assert.equal(plain._program,undefined);
  assert.equal(Object.hasOwn(plain,'vertexAttributes'),false,'that one time only');
  // if it is drawn after all it takes the way of every other program
  const draw=new C.DrawCommand({_shaderProgram:plain,pass:C.Pass.OPAQUE}),context={_gl:gl};
  draw.execute(context);
  assert.equal(executed.length,0);assert.equal(links(),1);
  gl.done.add(gl.calls.find(c=>c[0]==='link')[1]);
  draw.execute(context);
  assert.equal(executed.length,1);assert.equal(links(),1,'the background link itself');
  assert.equal(plain._program,gl.calls.find(c=>c[0]==='link')[1]);
  // a program warmed before anybody looked at it is reflected in full, not answered with nothing
  const warmed=C.ShaderProgram.replaceCache({});
  assert.equal(compiler.warm(gl,warmed,20),false);
  gl.done.add(gl.calls.filter(c=>c[0]==='link').at(-1)[1]);
  assert.equal(compiler.warm(gl,warmed,21),true);
  assert.ok(warmed._program);assert.equal(warmed.vertexAttributes,warmed._vertexAttributes);
  // one that is linked already answers for itself
  C.ShaderProgram.replaceCache({});
  compiler.release();
  assert.equal(C.ShaderProgram.replaceCache,own);
});

test('without background links, or on another engine, a new shape is checked as before',()=>{
  for(const [version,extension] of [['1.144.0',true],['1.143.0',false]]){
    const {C}=cesium(),gl=glWith({extension});
    C.VERSION=version;
    C.ShaderProgram={replaceCache:()=>reflectingShaderOf(gl)};
    const compiler=compileShadersInParallel(C),shader=C.ShaderProgram.replaceCache({});
    void shader.vertexAttributes;
    assert.ok(shader._program,`${version} ${extension}`);
    compiler.release();
  }
});

test('a shape whose draw was put off says so until it has been drawn',()=>{
  const {C,executed}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C);
  const shape={},scene={frameState:{frameNumber:7}},context={_gl:gl,uniformState:{frameState:scene.frameState}};
  const draw=new C.DrawCommand({_shaderProgram:shaderProgram(),pass:C.Pass.OPAQUE,owner:shape});
  assert.equal(heldBack(C,scene,shape),false,'never drawn, never held');
  draw.execute(context);
  assert.equal(heldBack(C,scene,shape),true);
  scene.frameState.frameNumber=8;
  assert.equal(heldBack(C,scene,shape),true,'asked before the next frame is drawn');
  gl.done.add(gl.calls.find(c=>c[0]==='link')[1]);
  draw.execute(context);assert.equal(executed.length,1);
  scene.frameState.frameNumber=9;
  assert.equal(heldBack(C,scene,shape),false);
  assert.equal(heldBack(C,scene,null),false);assert.equal(heldBack({},scene,shape),false);
  compiler.release();
});

// Cesium's getter sits on the prototype, where it cannot be redefined.
function reflectingShaderOf(gl){
  const seed=reflectingShader(gl),getter=Object.getOwnPropertyDescriptor(seed,'vertexAttributes');
  const kind=Object.defineProperty({},'vertexAttributes',{get:getter.get});
  return Object.assign(Object.create(kind),shaderProgram(),{_gl:gl});
}

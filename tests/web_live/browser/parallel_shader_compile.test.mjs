import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {airframeShadowWeight,compileShadersInParallel,prelinkEnvironment,rehearseEnvironment,stageAirframe,heldBack} from '../../../visualization/web/parallel_shader_compile.js';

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

test('the river mask shares the hull link, while regular terrain classification is never skipped', () => {
  const {C, executed} = cesium(), gl = glWith(), context = {_gl:gl};
  const pass = C.Pass.TERRAIN_CLASSIFICATION = 3;
  const handle = compileShadersInParallel(C);
  const owner = {aerodtDeferredMask:true}, shader = shaderProgram();
  const mask = new C.DrawCommand({owner, _shaderProgram:shader, pass});
  const hull = new C.DrawCommand({owner, _shaderProgram:shader, pass:C.Pass.OPAQUE});
  const native = new C.DrawCommand({owner:{}, _shaderProgram:shaderProgram(), pass});
  mask.execute(context); hull.execute(context); native.execute(context);
  assert.deepEqual(executed,[native]);
  assert.equal(handle.stats().started,1);
  gl.done.add(gl.calls.find(call=>call[0]==='link')[1]);
  mask.execute(context); hull.execute(context);
  assert.deepEqual(executed,[native,mask,hull]);
  handle.release();
});

test('D3D compiles city sources before linking, without stalling the sky, inspecting an unlinked program or orphaning it',()=>{
 for(const mode of ['ready','cancel','other','plain','direct']){
  const {C}=cesium(),gl=glWith(),ext=gl.getExtension;
  let now=0,asked=0,deleted=0;
  gl.getExtension=name=>name==='WEBGL_debug_renderer_info'?{UNMASKED_RENDERER_WEBGL:1}:ext(name);
  gl.getParameter=()=>mode==='other'?'OpenGL':'ANGLE (Direct3D11)';
  gl.flush=()=>{};gl.deleteShader=()=>{deleted++;};
  const check=gl.getProgramParameter;gl.getProgramParameter=(...args)=>{asked++;return check(...args);};
  const handle=compileShadersInParallel(C,{now:()=>now});
  const shader=shaderProgram(),links=()=>gl.calls.filter(v=>v[0]==='link');
  shader._fragmentShaderText=mode==='plain'?'#define FROM_ABOVE':'#define CITY_NIGHT\n';
  const run=step=>mode==='direct'?handle.prepare(gl,shader,step):handle.warm(gl,shader,step);
  assert.equal(run(1),false);
  assert.equal(gl.calls.filter(c=>c==='compile').length,2);
  if(['other','plain','direct'].includes(mode)){assert.equal(links().length,1);continue;}
  now=55;assert.equal(run(2),false);
  assert.equal(links().length,0);assert.equal(asked,0);
  if(mode==='cancel'){
    shader.isDestroyed=()=>true;
    assert.equal(handle.sweep(gl),1);assert.equal(handle.sweep(gl),0);
    assert.equal(asked,0);assert.equal(links().length,0);assert.equal(deleted,2);
    assert.equal(gl.calls.filter(v=>v[0]==='delete').length,1);
    continue;
  }
  now=255;assert.equal(run(3),false);assert.equal(links().length,1);
  assert.equal(asked,0);assert.equal(deleted,2);
  gl.done.add(links()[0][1]);assert.equal(run(4),true);
  assert.equal(links().length,1);assert.equal(asked,1);
 }
});

test('a program whose owner is destroyed mid-compile is dropped by the sweep', () => {
  const {C} = cesium(), gl = glWith(), context = {_gl: gl};
  const handle = compileShadersInParallel(C);
  const shader = {...shaderProgram(), isDestroyed: () => true};
  new C.DrawCommand({_shaderProgram: shader, pass: C.Pass.TRANSLUCENT}).execute(context);
  const program=gl.calls.find(call=>call[0]==='link')[1];
  const freed=()=>gl.calls.filter(call=>call[0]==='delete').map(call=>call[1]);
  assert.equal(handle.sweep(gl), 1);
  assert.equal(handle.stats().abandoned, 1);
  assert.equal(handle.sweep(gl),0);
  assert.deepEqual(freed(),[],'deleting a program still translating can block the whole device queue');
  gl.done.add(program);
  handle.sweep(glWith());
  assert.deepEqual(freed(),[],'the other scene owns a different context');
  handle.sweep(gl);handle.sweep(gl);
  assert.deepEqual(freed(),[program],'released exactly once when the driver finishes, even without a new draw');
  handle.release();
});

test('a lost context forgets abandoned native handles before another completion query', () => {
  const {C}=cesium(),gl=glWith(),handle=compileShadersInParallel(C);
  const shader={...shaderProgram(),isDestroyed:()=>true};
  assert.equal(handle.prepare(gl,shader),false);
  assert.equal(handle.sweep(gl),1);
  gl.isContextLost=()=>true;
  gl.getProgramParameter=()=>assert.fail('the handle belongs to the lost context');
  handle.sweep(gl);
  gl.isContextLost=()=>false;
  handle.sweep(gl);
  assert.equal(gl.calls.some(call=>call[0]==='delete'),false);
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

test('all tiles sharing a pending program ask the driver once per frame and appear together',()=>{
  const {C,executed}=cesium(),gl=glWith(),status=gl.getProgramParameter;
  let polls=0;
  gl.getProgramParameter=(...args)=>{polls++;return status(...args);};
  const frameState={frameNumber:7},context={_gl:gl,uniformState:{frameState}};
  const handle=compileShadersInParallel(C),shader=shaderProgram();
  const tiles=Array.from({length:80},()=>new C.DrawCommand({pass:C.Pass.GLOBE,_shaderProgram:shader}));
  assert.equal(handle.prepare(gl,shader,7),false);
  assert.equal(handle.prepare(gl,shader,7),false);
  for(const draw of tiles)draw.execute(context);
  assert.equal(polls,1);
  gl.done.add(gl.calls.find(c=>c[0]==='link')[1]);
  assert.equal(handle.warm(gl,shader,7),false);
  assert.equal(executed.length,0);
  frameState.frameNumber++;
  for(const draw of tiles)draw.execute(context);
  assert.equal(executed.length,80);
  assert.equal(polls,2);
  handle.release();
});

test('globe refinement and its fallback share the same readiness check within a frame',()=>{
  const {C}=cesium(),gl=glWith(),handle=compileShadersInParallel(C);
  const shader=shaderProgram(),status=gl.getProgramParameter;
  let count=0;
  gl.getProgramParameter=(...args)=>{count++;return status(...args);};
  assert.equal(handle.warm(gl,shader,2),false);
  assert.equal(handle.warm(gl,shader,3),false);
  assert.equal(handle.prepare(gl,shader,3),false);
  assert.equal(count,1);
  gl.done.add(gl.calls.find(c=>c[0]==='link')[1]);
  assert.equal(handle.warm(gl,shader,3),false,'a fallback has committed to waiting');
  assert.equal(handle.prepare(gl,shader,4),true);
  assert.equal(count,2);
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
  const compiler=globe.indexOf('\n    this.parallelCompile=compileShadersInParallel(C);'),light=globe.indexOf('\n    const environment=prelinkEnvironment(C,v.scene,{hold:this.handheld});');
  assert.ok(compiler>0&&light>compiler&&light<globe.indexOf('warmUpShaders(onPass) {'));
  assert.ok(globe.includes('\n    rehearseEnvironment(C,v.scene,environment);'),'they are linked before they run');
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

test('programs of the ground come a few at a time where something stands in for them, and at once where nothing does',()=>{
  const started=(processors,run)=>{
    const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C,{processors});
    const grounds=Array.from({length:12},(_,i)=>({...shaderProgram(),_fragmentShaderText:'vec4 aerodtGround(vec4 photo) {}'+i}));
    const count=()=>gl.calls.filter(call=>call[0]==='link').length;
    run({compiler,gl,grounds,count});compiler.release();
    return count();
  };
  const queue=({compiler,gl,grounds})=>{for(const s of grounds)compiler.warm(gl,s,1);};
  assert.deepEqual([0,2,4,8,16,32].map(processors=>started(processors,queue)),[2,1,1,1,2,3]);
  assert.equal(started(16,({compiler,gl,grounds})=>{for(const s of grounds)compiler.prepare(gl,s,1);}),12,'a hole is not left open');
  assert.equal(started(16,({compiler,gl,grounds})=>{for(const s of grounds)compiler.warm(gl,s,1,0,true);}),12,'a browser whose driver is not Direct3D 11 has nothing to share out behind a loading screen');
  started(32,({compiler,gl,grounds,count})=>{
    queue({compiler,gl,grounds});
    gl.done.add(gl.calls.find(call=>call[0]==='link')[1]);
    for(const s of grounds)compiler.warm(gl,s,2);
    assert.equal(count(),4,'the next one as soon as one is there');
  });
});

test('on Direct3D 11 no more than a quarter of the processors link materials: the driver needs some for the first draws',()=>{
  const started=(renderer,processors)=>{
    const {C}=cesium(),gl=glWith(),known=gl.getExtension;
    gl.getExtension=name=>name==='WEBGL_debug_renderer_info'?{UNMASKED_RENDERER_WEBGL:9}:known(name);
    gl.getParameter=()=>renderer;
    const compiler=compileShadersInParallel(C,{processors}),context={_gl:gl,uniformState:{frameState:{frameNumber:1}}};
    for(let i=0;i<32;i++)new C.DrawCommand({pass:C.Pass.OPAQUE,_shaderProgram:{...shaderProgram(),
      _fragmentShaderText:'#define LIGHTING_PBR\n'+'x'.repeat(30000)+i}}).execute(context);
    compiler.release();
    return gl.calls.filter(call=>call[0]==='link').length;
  };
  const card='ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)';
  assert.deepEqual([2,4,8,12,16,32].map(processors=>started(card,processors)),[2,2,2,3,4,7]);
  assert.equal(started(card,0),7,'a browser that does not say how many');
  assert.equal(started('ANGLE (Apple, ANGLE Metal Renderer: Apple GPU)',4),7,'other drivers keep what they had');
});

test('behind a loading screen more of them link at once, but never so many that the loading screen itself stands still',()=>{
  const started=(renderer,processors,start='#define LIGHTING_PBR\n'+'x'.repeat(30000))=>{
    const {C}=cesium(),gl=glWith(),known=gl.getExtension;
    gl.getExtension=name=>name==='WEBGL_debug_renderer_info'?{UNMASKED_RENDERER_WEBGL:9}:known(name);
    gl.getParameter=()=>renderer;
    const compiler=compileShadersInParallel(C,{processors});
    for(let i=0;i<32;i++)compiler.warm(gl,{...shaderProgram(),_fragmentShaderText:start+i},1,0,true);
    compiler.release();
    return gl.calls.filter(call=>call[0]==='link').length;
  };
  const card='ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)';
  assert.deepEqual([2,4,8,12,16,32].map(processors=>started(card,processors)),[2,2,4,6,7,7]);
  assert.deepEqual([2,4,8,16].map(processors=>started(card,processors,'vec4 aerodtGround(vec4 photo) {}')),[2,2,3,6],'the ground too');
  assert.equal(started(card,0),7);assert.equal(started('ANGLE (Apple, ANGLE Metal Renderer: Apple GPU)',4),7);
});

test('behind a loading screen all programs together leave three processors to the picture that moves on it',()=>{
  const view=(renderer='ANGLE (NVIDIA Direct3D11 vs_5_0 ps_5_0, D3D11)')=>{
    const gl=glWith(),known=gl.getExtension;
    gl.getExtension=name=>name==='WEBGL_debug_renderer_info'?{UNMASKED_RENDERER_WEBGL:9}:known(name);
    gl.getParameter=()=>renderer;return gl;
  };
  const links=(...views)=>views.flatMap(gl=>gl.calls.filter(call=>call[0]==='link').map(call=>call[1]));
  const kinds=['#define LIGHTING_PBR\n'+'x'.repeat(30000),'vec4 aerodtGround(vec4 photo) {}','small '];
  const make=(C,n)=>Array.from({length:n},(_,i)=>new C.DrawCommand({pass:C.Pass.OPAQUE,_shaderProgram:{...shaderProgram(),_fragmentShaderText:kinds[i%3]+i}}));
  const draw=(gl,frameNumber,commands)=>{for(const c of commands)c.execute({_gl:gl,uniformState:{frameState:{frameNumber}}});};
  for(const [processors,most] of [[2,2],[4,2],[8,5],[32,12]]){
    const {C}=cesium(),gl=view(),compiler=compileShadersInParallel(C,{processors}),commands=make(C,40);
    compiler.cover(gl,true);draw(gl,1,commands);
    assert.equal(links(gl).length,most,processors+' processors');
    gl.done.add(links(gl)[0]);draw(gl,2,commands);
    assert.equal(links(gl).length,most+1,'the next one as soon as one is there');
    compiler.cover(gl,false);draw(gl,3,commands);
    assert.ok(links(gl).length>most+1,'nothing is held back for it on an open view');
    compiler.release();
  }
  // The two views of a flight room have the same processors.
  const {C}=cesium(),near=view(),far=view(),compiler=compileShadersInParallel(C,{processors:8});
  for(const gl of [near,far]){compiler.cover(gl,true);draw(gl,1,make(C,20));}
  assert.equal(links(near,far).length,5);
  for(const p of links(near))near.done.add(p);
  draw(far,2,make(C,20));
  assert.equal(links(far).length,5,'what one view has finished is room for the other');
  compiler.release();
  // Where another driver translates, nothing changes.
  const other=cesium(),metal=view('ANGLE (Apple, ANGLE Metal Renderer: Apple GPU)'),there=compileShadersInParallel(other.C,{processors:8});
  there.cover(metal,true);draw(metal,1,make(other.C,40).filter((_,i)=>i%3));
  assert.equal(links(metal).length,26);there.release();
});

test('the table for the light on models is filled when its program is there, and the frames before go on',async()=>{
  const {fillTableLater}=await import('../../../visualization/web/parallel_shader_compile.js');
  class Table{get colorTexture(){return this._colorTexture;} update(frame){if(!this._colorTexture){filled.push(frame.n);this._colorTexture='table';}}}
  const filled=[],even='even',C={VERSION:'1.143.0'};let waiting=true;
  const links={pending:()=>waiting},scene={_brdfLutGenerator:new Table(),context:{defaultTexture:even}},table=scene._brdfLutGenerator;
  assert.equal(fillTableLater(C,scene,links),true);assert.equal(fillTableLater(C,scene,links),false,'once');
  table.update({n:1});table.update({n:2});
  assert.deepEqual(filled,[]);assert.equal(table.colorTexture,even,'a model that looks at it finds a picture');
  waiting=false;table.update({n:3});table.update({n:4});
  assert.deepEqual(filled,[3]);assert.equal(table.colorTexture,'table');
  assert.equal(Object.hasOwn(table,'update')||Object.hasOwn(table,'colorTexture'),false,'the engine has its own back');
  const other={_brdfLutGenerator:new Table(),context:{defaultTexture:even}};
  assert.equal(fillTableLater(C,other,null),false);assert.equal(fillTableLater(C,other,{pending:()=>false}),false);
  assert.equal(fillTableLater({VERSION:'1.144.0'},other,{pending:()=>true}),false);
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

// Cesium's shadow map: a depth side only, made at the first update and again whenever its size changes.
function shadowScene({renderer='ANGLE (Direct3D11)',complete=true,cascades=4}={}){
  const made=[],destroyed=[];
  const gl={FRAMEBUFFER_COMPLETE:7,getExtension:()=>({UNMASKED_RENDERER_WEBGL:9}),getParameter:()=>renderer};
  class Texture{constructor(o){Object.assign(this,o);made.push(this);}destroy(){destroyed.push(this);}}
  class Framebuffer{
    constructor(o){Object.assign(this,o);this.status=o.colorTextures&&!complete?0:7;made.push(this);}
    destroy(){destroyed.push(this);assert.equal(this.destroyAttachments,false,'its textures belong to the shadow map');}
  }
  const C={VERSION:'1.143.0',Texture,Framebuffer,PixelFormat:{RED:'red',DEPTH:'depth'},PixelDatatype:{UNSIGNED_BYTE:'byte'},Sampler:{NEAREST:'nearest'}};
  const context={_gl:gl,webgl2:true};
  class ShadowMap{
    constructor(){this.size=1024;this._usesDepthTexture=true;this._isPointLight=false;this._passes=Array.from({length:cascades},()=>({passState:{}}));}
    update(frame){
      if(this._depthAttachment?.width===this.size*2)return;
      for(const pass of this._passes){if(pass.framebuffer&&!destroyed.includes(pass.framebuffer))pass.framebuffer.destroy();pass.framebuffer=undefined;}
      this._depthAttachment&&=this._depthAttachment.destroy();
      this._colorAttachment&&=this._colorAttachment.destroy();
      this._depthAttachment=new Texture({context:frame.context,width:this.size*2,height:this.size*2,pixelFormat:'depth'});
      const only=new Framebuffer({context:frame.context,depthStencilTexture:this._depthAttachment,destroyAttachments:false});
      for(const pass of this._passes)pass.framebuffer=pass.passState.framebuffer=only;
    }
  }
  return {C,scene:{context,shadowMap:new ShadowMap()},made,destroyed,frame:{context}};
}

test('the sun shadow map gets a colour side, so that no program is translated again at its first draw into it',async()=>{
  const {prepareShadowTarget}=await import('../../../visualization/web/parallel_shader_compile.js');
  const {C,scene,made,destroyed,frame}=shadowScene(),shadow=scene.shadowMap;
  assert.equal(prepareShadowTarget(C,scene),true);
  assert.equal(made.length,0,'nothing is made while there is no shadow');
  shadow.update(frame);
  const depth=shadow._depthAttachment,target=shadow._passes[0].framebuffer,[colour]=target.colorTextures;
  assert.equal(target.depthStencilTexture,depth,'the shadow is read from the same depth texture');
  assert.deepEqual([colour.width,colour.height,colour.pixelFormat,colour.pixelDatatype],[2048,2048,'red','byte']);
  for(const pass of shadow._passes){assert.equal(pass.framebuffer,target);assert.equal(pass.passState.framebuffer,target);}
  assert.equal(destroyed.length,1,'only the target without a colour side goes');
  const count=made.length;
  shadow.update(frame);
  assert.equal(made.length,count,'and it stays: nothing is made in the frames after');
  shadow.size=2048;
  shadow.update(frame);
  const next=shadow._passes[0].framebuffer;
  assert.ok(destroyed.includes(colour)&&destroyed.includes(depth)&&destroyed.includes(target),'the old size leaves nothing behind');
  assert.equal(next.colorTextures[0].width,4096);
  assert.equal(next.depthStencilTexture,shadow._depthAttachment);
});

test('a shadow map keeps its own target on other drivers and versions, and where the colour side does not fit',async()=>{
  const {prepareShadowTarget}=await import('../../../visualization/web/parallel_shader_compile.js');
  for(const [options,version]of [[{renderer:'Metal'},'1.143.0'],[{},'1.144.0']]){
    const {C,scene}=shadowScene(options),native=scene.shadowMap.update;
    assert.equal(prepareShadowTarget({...C,VERSION:version},scene),false);
    assert.equal(scene.shadowMap.update,native);
  }
  const {C,scene,made,destroyed,frame}=shadowScene({complete:false}),shadow=scene.shadowMap,native=shadow.update;
  assert.equal(prepareShadowTarget(C,scene),true);
  shadow.update(frame);
  assert.equal(shadow._passes[0].framebuffer.colorTextures,undefined);
  assert.equal(shadow._colorAttachment,undefined);
  assert.equal(destroyed.length,2,'the refused pair is given back');
  assert.equal(shadow.update,native,'and it is not tried again every frame');
  assert.equal(prepareShadowTarget(C,{context:scene.context}),false,'a scene without a shadow map');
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

test('the covered airframe spends a bounded link budget and reports distinct programs after discovering the full list',()=>{
  const {C}=cesium(),gl=glWith(),budgets=[],totals=[];
  const scene={context:{_gl:gl},aerodtCovered:true,requestRender(){},updateDerivedCommands(){}};
  const draws=Array.from({length:36},(_,i)=>({pass:C.Pass.OPAQUE,shaderProgram:i%34}));
  const model={ready:true,update(frame){frame.commandList.push(...draws);}};
  C.DrawCommand.prototype.aerodtParallelCompile={warm(_,shader,frame,budget){
    budgets.push(budget);return shader<(frame===1?5:17);
  }};
  stageAirframe(C,scene,model,()=>assert.fail('unfinished'),{now:()=>0,onMaterials:(ready,total)=>totals.push([ready,total])});
  const step=n=>model.update({passes:{render:true},frameNumber:n,commandList:[]});
  step(1);
  assert.deepEqual(totals,[[5,undefined]],'a partial list has no reliable denominator');
  step(2);
  assert.deepEqual(totals,[[5,undefined],[17,34]]);
  assert.ok(budgets.every(budget=>budget>0&&budget<=8));
  scene.aerodtCovered=false;budgets.length=0;
  step(3);
  assert.ok(budgets.length&&budgets.every(budget=>!budget),'normal draw pacing returns without waiting for a new model');
  assert.equal(totals.length,2,'same quantities do not refresh the UI');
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

test('a covered watch prepares sun derivatives once per material without touching the live light, geometry or pick state',()=>{
  for(const mode of ['warm','ordinary','visible','unsupported','failure']){
    const {C}=cesium(),gl=glWith(),draws=[],variants=[],asked=[];
    C.VERSION=mode==='unsupported'?'1.144.0':'1.143.0';
    C.DrawCommand.shallowClone=d=>({...d,derivedCommands:{}});
    C.DrawCommand.prototype.aerodtParallelCompile={warm(gl,program){asked.push(program);return true;}};
    const light={enabled:false,softShadows:false};
    const shadowState={shadowsEnabled:false,lightShadowsEnabled:false,shadowMaps:[],lightShadowMaps:[]};
    const frame={passes:{render:true},frameNumber:1,commandList:[],afterRender:[],shadowState};
    const scene={context:{_gl:gl},shadowMap:light,aerodtCovered:mode!=='visible',_frameState:frame,_view:{},
      updateDerivedCommands(draw){
        const state=this._frameState.shadowState;
        if(state.lightShadowsEnabled){
          variants.push([draw.pass,draw.castShadows,state.lightShadowMaps[0].softShadows,draws.includes(draw)]);
          if(mode==='failure')throw Error('unavailable');
          draw.derivedCommands.shadowOnly=true;
        }
      },requestRender(){}};
    for(const [pass,cast]of [[8,true],[8,true],[8,false],[9,true]])draws.push({pass,castShadows:cast,receiveShadows:true,
      shaderProgram:'same',derivedCommands:{}});
    let shown=0;
    const model={ready:true,update(frame){frame.commandList.push(...draws);}};
    stageAirframe(C,scene,model,()=>{shown++;return false;},{prepareSun:mode!=='ordinary'});
    model.update(frame);
    assert.equal(shown,1);assert.equal(frame.commandList.length,0);
    assert.deepEqual(variants,mode==='warm'?[[8,true,true,false],[8,false,true,false],[9,true,true,false]]:
      mode==='failure'?[[8,true,true,false]]:[]);
    assert.deepEqual(asked,['same']);
    assert.deepEqual(light,{enabled:false,softShadows:false});assert.equal(frame.shadowState,shadowState);
    assert.deepEqual(shadowState,{shadowsEnabled:false,lightShadowsEnabled:false,shadowMaps:[],lightShadowMaps:[]});
    assert.ok(draws.every(d=>!d.derivedCommands.shadowOnly));
  }
});

test('sunlight waiting keeps the unlit draw stable and respects a replaced pose, a pick and the final switch',()=>{
  const {C}=cesium(),gl=glWith();
  C.VERSION='1.143.0';
  let ready=false,num=0;
  C.DrawCommand.shallowClone=(draw,to=new C.DrawCommand({}))=>Object.assign(to,draw,{dirty:true,derivedCommands:{}});
  C.DrawCommand.prototype.aerodtParallelCompile={warm:(_,program)=>ready||program==='paint'};
  const body=new C.DrawCommand({pass:8,dirty:true,castShadows:true,receiveShadows:true,shaderProgram:'paint',modelMatrix:[1]});
  const scene={context:{_gl:gl},shadowMap:{enabled:false},requestRender(){},updateDerivedCommands(draw){
    draw.dirty=false;
    draw.derivedCommands={shadows:{castCommands:[{shaderProgram:'depth'}],receiveCommand:{shaderProgram:'sun'}}};
  }};
  const update=frame=>frame.commandList.push(body);
  const model={ready:true,update};
  stageAirframe(C,scene,model,()=>{});
  function turn(pick=false){
    const frame={commandList:[],passes:{render:!pick,pick},frameNumber:++num,afterRender:[],
      shadowState:{lightShadowsEnabled:scene.shadowMap.enabled}};
    model.update(frame);
    const [d]=frame.commandList;
    frame.afterRender.forEach(f=>f());
    return d;
  }
  assert.equal(turn(),body);scene.shadowMap.enabled=true;
  const interim=turn();
  assert.notEqual(interim,body);
  assert.equal(interim.castShadows,false);assert.equal(interim.receiveShadows,false);
  assert.equal(body.castShadows,true);assert.equal(body.receiveShadows,true);
  assert.notEqual(interim.derivedCommands,body.derivedCommands);
  interim.dirty=false;
  assert.equal(turn(),interim);assert.equal(interim.dirty,false);
  body.modelMatrix[0]=2;assert.equal(turn().modelMatrix[0],2);
  body.modelMatrix=[3];body.dirty=true;
  assert.equal(turn().modelMatrix,body.modelMatrix);
  assert.equal(turn(true),body);
  body.modelMatrix=[4];
  assert.equal(turn().modelMatrix,body.modelMatrix);
  ready=true;assert.equal(turn(),body);assert.equal(model.update,update);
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

// A card whose driver is still busy: the fence after a frame with first draws is answered `answer()` ms later.
function firstDrawScene({renderer='ANGLE (Direct3D11)',answer=()=>30,parts=9,linked=()=>true,translating=()=>true}={}){
  const {C}=cesium(),gl=glWith(),known=gl.getExtension,fences=[],drawn=[];
  C.VERSION='1.143.0';
  C.Cartesian3=class {
    constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static multiplyByScalar(v,s,o){return Object.assign(o,{x:v.x*s,y:v.y*s,z:v.z*s});}
    static add(a,b,o){return Object.assign(o,{x:a.x+b.x,y:a.y+b.y,z:a.z+b.z});}
  };
  C.BoundingSphere=class {constructor(center,radius){Object.assign(this,{center,radius});}};
  let clock=0,frames=0;
  gl.getExtension=name=>name==='WEBGL_debug_renderer_info'?{UNMASKED_RENDERER_WEBGL:9}:known(name);
  Object.assign(gl,{SYNC_STATUS:20,SIGNALED:1,SYNC_GPU_COMMANDS_COMPLETE:21,getParameter:()=>renderer,flush(){},
    fenceSync:()=>{const fence={until:clock+answer(fences.length,drawn.filter(d=>d.passState!==passState).length)};fences.push(fence);return fence;},
    getSyncParameter:fence=>clock>=fence.until?1:0,deleteSync:fence=>{assert.ok(!fence.gone);fence.gone=true;}});
  C.DrawCommand.shallowClone=draw=>Object.assign(new C.DrawCommand({}),draw);
  // The engine's own state: a scissor it takes to be on already is not switched on again (RenderState.partialApply).
  let scissor=false,applied;
  Object.assign(gl,{SCISSOR_TEST:22,disable(what){if(what===22)scissor=false;}});
  C.DrawCommand.prototype.execute=function(context,passState){
    if(passState.scissorTest!==applied){applied=passState.scissorTest;scissor=Boolean(applied?.enabled);}
    drawn.push({draw:this,passState,scissor});
  };
  const compiler=compileShadersInParallel(C);
  C.DrawCommand.prototype.aerodtParallelCompile={warm:linked,translating};
  const scene={context:{_gl:gl},shadowMap:{enabled:true,darkness:.5},requestRender(){},updateDerivedCommands(){}},passState={framebuffer:'picture',viewport:'whole'};
  const type=()=>Array.from({length:parts},(_,i)=>({_program:{},name:i})),kp2=type();
  const camera={positionWC:new C.Cartesian3(10,20,30),directionWC:new C.Cartesian3(0,1,0)};
  const airframe=(programs=kp2,options={})=>{
    const list=programs.map((shaderProgram,i)=>new C.DrawCommand({pass:i%4===3?9:8,shaderProgram,receiveShadows:true,castShadows:true,derivedCommands:{}}));
    const model={ready:true,update(frame){frame.commandList.push(...list);}},original=model.update;
    let complete=0;
    stageAirframe(C,scene,model,()=>{complete++;},{now:()=>clock,...options});
    // One frame: what the engine is given, the draws it then makes of it, and what they were clipped to.
    return {list,done:()=>model.update===original,complete:()=>complete,frame(sun=false,{first=true,last=true}={}){
      const frame={commandList:['ground'],passes:{render:true},frameNumber:first?++frames:frames,shadowState:{lightShadowsEnabled:sun},afterRender:[],camera};
      model.update(frame);drawn.length=0;
      const draws=frame.commandList.slice(1),whole=draws.filter(d=>list.includes(d)),tries=draws.filter(d=>!list.includes(d));
      for(const d of draws)d.execute(scene.context,passState);
      const lit=draws.map(d=>d.receiveShadows),places=tries.map(({boundingVolume:b,occlude})=>[b.center.x,b.center.y,b.center.z,b.radius,occlude]);
      frame.afterRender.forEach(f=>f());if(last)clock+=33;
      return {whole:whole.length,tries:tries.map(d=>d.shaderProgram.name),lit,places,clipped:drawn.filter(d=>d.passState!==passState),drawn:drawn.length,scissor};
    }};
  };
  assert.ok(compiler);
  return {C,airframe,type,fences,passState,scene,wait:ms=>{clock+=ms;},now:()=>clock,elsewhere:n=>{frames+=n;clock+=33*n;}};
}

test('every program of an aircraft is drawn once in the corner, a few a frame, before the aircraft appears',()=>{
  const {airframe,passState,fences}=firstDrawScene(),kp2=airframe();
  const seen=[];
  for(let n=0;n<20&&!kp2.complete();n++){
    const f=kp2.frame();
    if(kp2.complete()){assert.equal(f.whole,9);assert.equal(f.clipped.length,0);break;}
    assert.equal(f.whole,0,'the lighter exterior still stands');
    assert.equal(f.clipped.length,f.tries.length);
    for(const {passState:own} of f.clipped){
      assert.deepEqual({...own},{...passState,scissorTest:{enabled:true,rectangle:{x:0,y:0,width:1,height:1}}});
    }
    assert.ok(f.clipped.every(d=>d.scissor),'each of them, also the second in a row');
    assert.equal(f.scissor,false,'and the scissor is off again: the engine may resolve the whole picture next');
    assert.ok(f.lit.every(lit=>!lit),'in the light it will appear in');
    seen.push(f.tries);
  }
  assert.deepEqual(seen[0],[],'first a frame without any, to know what this screen needs anyway');
  assert.deepEqual(seen.filter(t=>t.length),[[0],[1,2],[3],[4,5],[6,8],[7]],'3 and 7 are glass, which the engine draws with two programs');
  assert.equal(passState.scissorTest,undefined);assert.ok(fences.every(f=>f.gone));
  // The sun: the same programs in their lit kind, beside the aircraft that is already there.
  const lit=[];
  for(let n=0;n<20&&!kp2.done();n++){const f=kp2.frame(true);assert.equal(f.whole,9);if(f.tries.length)lit.push(f.tries);}
  assert.equal(lit.flat().length,9);assert.ok(kp2.done());
  assert.ok(kp2.list.every(d=>d.receiveShadows&&d.castShadows));
  // The next aircraft of this type has nothing left to try.
  const next=airframe();next.frame(true);assert.equal(next.complete(),1);
  next.frame(true);assert.ok(next.done());
});

// The numbers of programs an aircraft tries, frame by frame, until it appears. NINE: those of nine parts, two of them glass,
// on a screen that answers every time as quickly as without any.
const NINE=[1,2,1,2,2,1];
const triesOf=(aircraft,most=400)=>{const n=[];for(let k=0;k<most&&!aircraft.complete();k++){const {tries}=aircraft.frame();if(tries.length)n.push(tries.length);}return n;};

test('of aircraft prepared at the same time one follows the other, each begins with one program, and one with nothing left does not wait',()=>{
  const {airframe,type}=firstDrawScene(),first=airframe(type()),picked=airframe(type()),turns=[],through=[],counts={first:[],picked:[]};
  for(let n=0;n<60&&through.length<2;n++){
    const a=first.frame(false,{last:false}).tries.length,b=picked.frame(false,{first:false}).tries.length;
    assert.ok(!(a&&b),'one batch a frame, whoever it belongs to');
    if(a||b){turns.push(a?'first':'picked');counts[turns.at(-1)].push(a||b);}
    for(const [name,x] of [['first',first],['picked',picked]])if(x.complete()&&!through.includes(name))through.push(name);
  }
  assert.equal(through.length,2);
  assert.deepEqual(counts,{first:NINE,picked:NINE});
  assert.deepEqual(turns.slice(0,4),Array(4).fill('first'),'both at once would make the first as late as the last');
  const c=airframe(type()),known=airframe();assert.ok(triesOf(known).length);
  const again=airframe();c.frame(false,{last:false});again.frame(false,{first:false});
  assert.equal(c.complete(),0);assert.equal(again.complete(),1);
});

test('a screen on which a single program is noticed in the answer never gets two',()=>{
  assert.deepEqual(triesOf(firstDrawScene({answer:(n,draws)=>5+70*draws}).airframe()),Array(9).fill(1));
});

test('a late answer leaves the driver alone for twice the delay, and it begins again with one',()=>{
  const {airframe,now}=firstDrawScene({answer:n=>n===2?630:30}),kp2=airframe(),log=[];
  for(let n=0;n<80&&!kp2.complete();n++){const at=now(),{tries}=kp2.frame();if(tries.length)log.push([at,tries.length]);}
  assert.deepEqual(log.map(l=>l[1]),[1,2,1,2,2,1]);
  const pause=log[2][0]-log[1][0];
  assert.ok(pause>=3*(630-33)&&pause<3*700,String(pause));
  assert.equal(kp2.complete(),1);
});

test('a program is tried in front of the camera wherever the aircraft stands, and behind a loading screen only for one kept ready',()=>{
  const {airframe,scene,type}=firstDrawScene(),far=airframe(),places=[];
  for(const draw of far.list)draw.boundingVolume={center:{x:9e6,y:0,z:0},radius:12};
  for(let n=0;n<40&&!far.complete();n++)places.push(...far.frame().places);
  assert.equal(places.length,9);
  for(const place of places)assert.deepEqual(place,[10,1020,30,1,false]);
  assert.ok(far.list.every(d=>d.boundingVolume.center.x===9e6),'the aircraft itself stays where it is');
  scene.aerodtCovered=true;
  assert.deepEqual(triesOf(airframe(type())),[],'one that a flight waits for appears at once');
  assert.deepEqual(triesOf(airframe(type(),{aside:true})),NINE,'nobody waits for one that is kept ready');
});

test('the programs are left to the graphics driver for half as long as their links took, at most ten seconds',()=>{
  // The time from the last link to the first draw of a program, when the links took so long.
  const waits=(ms,translating)=>{
    let linking=true;
    const scene=firstDrawScene({answer:()=>30,linked:()=>!linking,translating}),plane=scene.airframe(),from=scene.now();
    while(scene.now()-from<ms)assert.deepEqual(plane.frame().tries,[]);
    linking=false;const linked=scene.now();
    for(let k=0;k<4000;k++)if(plane.frame().tries.length)return scene.now()-linked;
  };
  for(const [links,least,most] of [[0,0,300],[4000,1900,2400],[60000,9900,10400]]){
    const wait=waits(links);assert.ok(wait>=least&&wait<=most,`${links} ms of links, then ${wait} ms`);
  }
  assert.ok(waits(4000,()=>false)<300,'finished links that only wait for their turn say nothing about the driver');
  // A hidden tab, or an aircraft that stood aside for a minute: only the links since then are counted.
  let linking=true;
  const scene=firstDrawScene({linked:()=>!linking}),plane=scene.airframe(),frames=ms=>{for(const end=scene.now()+ms;scene.now()<end;)plane.frame();};
  frames(2000);scene.wait(60000);frames(2000);
  linking=false;const linked=scene.now();while(!plane.frame().tries.length);
  assert.ok(scene.now()-linked<1400,`${scene.now()-linked} ms`);
});

test('a finished link is not under way any more, also when nobody has asked about it since',()=>{
  const {C}=cesium(),gl=glWith(),compiler=compileShadersInParallel(C);
  assert.equal(compiler.translating(gl),false);
  compiler.warm(gl,{...shaderProgram(),_fragmentShaderText:'#define LIGHTING_PBR\n'+'x'.repeat(30000)},8);
  assert.equal(compiler.translating(gl),true);
  for(const [call,program] of [...gl.calls])if(call==='link')gl.done.add(program);
  assert.equal(compiler.translating(gl),false);
});

test('the light round an aircraft is worked out once behind the loading screen, on Direct3D only',()=>{
  const stage=(card='ANGLE (Direct3D11)')=>{
    const gl=glWith(),known=gl.getExtension,made=[],primitives=[],after=[];
    gl.getExtension=name=>name==='WEBGL_debug_renderer_info'?{UNMASKED_RENDERER_WEBGL:9}:known(name);gl.getParameter=()=>card;
    // As the engine: the six sides, their blurred copies, then the light, which is read back in the next frame.
    class Manager {
      constructor(){this.steps=[];made.push(this);}
      update(){
        assert.ok(this.position);const n=this.steps.push(scene.aerodtCovered);
        this._irradianceTextureDirty=n===4;this._sphericalHarmonicCoefficientsDirty=n===5;
      }
      destroy(){this.gone=true;}
    }
    const C={DynamicEnvironmentMapManager:Manager,Cartesian3:{clone:v=>({...v})},SceneMode:{SCENE2D:2,SCENE3D:3}};
    const scene={context:{_gl:gl},camera:{positionWC:{x:1,y:2,z:3}},primitives:{add(p){primitives.push(p);return p;},
      remove(p){primitives.splice(primitives.indexOf(p),1);p.destroy();}}};
    const links={pending:true,failed:false},on=rehearseEnvironment(C,scene,{pending:()=>links.pending,failed:()=>links.failed});
    const frame=({passes={render:true},mode=3}={})=>{for(const p of [...primitives])p.update({passes,mode,afterRender:after});after.splice(0).forEach(f=>f());};
    return {on,scene,links,made,primitives,frame};
  };
  const map=stage();assert.equal(map.on,true);
  map.frame();map.scene.aerodtCovered=true;map.frame();assert.equal(map.made[0].steps.length,0,'its programs come first');
  map.links.pending=false;map.frame({passes:{pick:true}});map.frame({mode:2});assert.equal(map.made[0].steps.length,0);
  for(let n=0;n<12;n++)map.frame();
  assert.deepEqual(map.made[0].steps,Array(6).fill(true),'until the light has been read back, and no longer');
  assert.ok(map.made[0].gone);assert.equal(map.primitives.length,0);
  // The loading screen went before the programs were there: nothing is done in front of anybody's eyes.
  const late=stage();late.scene.aerodtCovered=true;late.frame();late.scene.aerodtCovered=false;late.links.pending=false;late.frame();late.frame();
  assert.equal(late.made[0].steps.length,0);assert.ok(late.made[0].gone);assert.equal(late.primitives.length,0);
  // One of its programs cannot be linked: whatever needs it will tell, not the loading of the map.
  const broken=stage();broken.scene.aerodtCovered=true;Object.assign(broken.links,{pending:false,failed:true});broken.frame();broken.frame();
  assert.equal(broken.made[0].steps.length,0);assert.equal(broken.primitives.length,0);
  const other=stage('Apple GPU');assert.equal(other.on,false);assert.equal(other.primitives.length+other.made.length,0);
});

test('a slow screen is no busy driver, also when it was quick before',()=>{
  for(const ms of [180,300,400,600])assert.deepEqual(triesOf(firstDrawScene({answer:()=>ms}).airframe()),NINE,`${ms} ms`);
  // One long answer to a frame without any is the driver's doing: the next ones show what the screen needs.
  assert.deepEqual(triesOf(firstDrawScene({answer:n=>n?30:900}).airframe()),NINE);
  assert.deepEqual(triesOf(firstDrawScene({answer:n=>n===0?900:n===2?500:30}).airframe()),[1,1,2,1,2,1,1],'500 ms is late on a quick screen');
  // The first aircraft in a light view, the next one when the city stands: its answers take six frames, whatever is drawn.
  const later=firstDrawScene({answer:n=>n<7?30:180});
  assert.deepEqual(triesOf(later.airframe()),NINE);
  assert.deepEqual(triesOf(later.airframe(later.type())),NINE);
  // Slower in the middle of an aircraft: once taken for a busy driver, then measured again.
  const middle=firstDrawScene({parts:33,answer:n=>n<3?30:200}),from=middle.now();
  triesOf(middle.airframe());
  assert.ok(middle.now()-from<6000,String(middle.now()-from));
});

test('every aircraft begins with one program, however quick the last one was, and so do programs that were linked since',()=>{
  const scene=firstDrawScene(),{C}=scene;
  assert.deepEqual(triesOf(scene.airframe()),NINE);
  assert.deepEqual(triesOf(scene.airframe(scene.type())),NINE);
  // Pictures arrive: the draws are made anew with programs that are not linked yet.
  const s4=scene.airframe(scene.type()),n=[];let linking;
  C.DrawCommand.prototype.aerodtParallelCompile.warm=(_,program)=>!(linking>0&&String(program.name).startsWith('new'));
  for(let k=0;k<200&&!s4.complete();k++){
    if(n.length===3&&linking===undefined){linking=20;s4.list.forEach((d,i)=>{d.shaderProgram={_program:{},name:'new '+i};});}
    const {tries}=s4.frame();if(tries.length)n.push(tries.length);
    if(linking)linking--;
  }
  assert.deepEqual(n,[1,2,1,...NINE]);
});

test('frames that belong to another view of the scene lie between two of the aircraft',()=>{
  const scene=firstDrawScene(),kp2=scene.airframe(),n=[];
  for(let k=0;k<60&&!kp2.complete();k++){const {tries}=kp2.frame();if(tries.length)n.push(tries.length);scene.elsewhere(2);}
  assert.deepEqual(n,NINE);
});

test('nobody pays for an answer that nobody looked for, a minute in the background costs five seconds at most',()=>{
  const scene=firstDrawScene(),gone=scene.airframe(scene.type());
  gone.frame();gone.frame();   // away while its answer is on the way
  scene.elsewhere(300);
  const from=scene.now(),next=scene.airframe();let tries=[];
  while(!tries.length)tries=next.frame().tries;
  assert.ok(scene.now()-from<200,String(scene.now()-from));
  const hidden=firstDrawScene(),s4=hidden.airframe();s4.frame();s4.frame();hidden.wait(60000);
  const back=hidden.now();tries=[];
  while(!tries.length)tries=s4.frame().tries;
  assert.ok(hidden.now()-back<5300,String(hidden.now()-back));
});

test('other drivers draw as before, and so does an aircraft behind the loading screen',()=>{
  const metal=firstDrawScene({renderer:'ANGLE (Apple, ANGLE Metal Renderer: Apple GPU)'}),x=metal.airframe();
  assert.equal(x.frame().whole,9);assert.equal(x.complete(),1);
  // Nobody sees a long frame there, and it lifts the sooner.
  const behind=firstDrawScene(),first=behind.airframe();behind.scene.aerodtCovered=true;
  assert.equal(first.frame().whole,9);assert.equal(first.complete(),1);
});

test('a followed cabin can share a small reflection budget without opening covered-screen linking slots',()=>{
 const {C}=cesium(),gl=glWith(),calls=[];
 C.VERSION='1.143.0';
 C.DrawCommand.prototype.aerodtParallelCompile={warm(_,p,n,ms,covered){calls.push([ms,covered]);return false;}};
 const model={ready:true,update(f){f.commandList.push({pass:C.Pass.OPAQUE,shaderProgram:'cabin'});}};
 const scene={aerodtCovered:false,context:{_gl:gl},requestRender(){},updateDerivedCommands(){}};
 let allowed=1;
 stageAirframe(C,scene,model,()=>assert.fail(),{now:()=>0,seatBudget:()=>allowed});
 const step=frameNumber=>model.update({frameNumber,passes:{render:true},commandList:[],afterRender:[]});
 step(1);allowed=1.5;step(2);allowed=0;step(3);
 assert.deepEqual(calls,[[1,false],[1.5,false],[0,false]]);
});

test('a busy warm selection stages smaller batches without a partial airframe or a persistent limit',()=>{
 for(const finish of ['time','input','tiles']){
  const {C}=cesium(),gl=glWith(),draws=[],budgets=[];
  C.VERSION='1.143.0';
  C.DrawCommand.prototype.aerodtParallelCompile={warm(_,program,frame,ms){budgets.push(ms);return true;}};
  for(let i=0;i<30;i++)draws.push({pass:C.Pass.OPAQUE,shaderProgram:'surface'+i});
  const model={ready:true,update(frame){frame.commandList.push(...draws);}};
  const scene={aerodtCovered:true,context:{_gl:gl},requestRender(){},updateDerivedCommands(){}};
  let time=0,busy=true,shown=0;
  stageAirframe(C,scene,model,()=>{shown++;},{now:()=>time,busySelection:()=>busy});
  const step=frameNumber=>{
   budgets.length=0;
   const frame={frameNumber,passes:{render:true},commandList:[],afterRender:[]};
   model.update(frame);
   return frame.commandList;
  };
  assert.deepEqual(step(1),[]);
  assert.equal(budgets.length,8);
  assert.ok(budgets.every(ms=>ms===2));
  assert.deepEqual(step(2),[]);
  assert.equal(budgets.length,16);
  assert.equal(shown,0);
  if(finish==='time')time=1101;
  if(finish==='input')scene.aerodtCovered=false;
  if(finish==='tiles')busy=false;
  assert.deepEqual(step(3),draws);
  assert.equal(shown,1);
 }
});

test('a live cut can skip the temporary exterior lighting, never its body or the definitive lighting',()=>{
 for(const why of ['timeout','uncover','quiet','no replacement']){
  const {C}=cesium(),gl=glWith();
  let time=0,waiting=why!=='no replacement',bodies=0;
  const programs=[];
  C.VERSION='1.143.0';
  C.DrawCommand.prototype.aerodtParallelCompile={warm(_,p){programs.push(p);return true;}};
  const skin={pass:C.Pass.OPAQUE,shaderProgram:'paint',castShadows:true,receiveShadows:true,
    derivedCommands:{shadows:{castCommands:[{shaderProgram:'cast'}],receiveCommand:{shaderProgram:'receive'}}}};
  const model={ready:true,update(frame){frame.commandList.push(skin);}};
  const update=model.update;
  const scene={aerodtCovered:true,context:{_gl:gl},requestRender(){},updateDerivedCommands(){}};
  stageAirframe(C,scene,model,()=>{bodies++;},{now:()=>time,temporaryExterior:()=>waiting});
  const step=j=>{
   const frame={frameNumber:j,passes:{render:true},commandList:[],afterRender:[],shadowState:{lightShadowsEnabled:true}};
   model.update(frame);
   assert.equal(frame.commandList.length,1);
   const lit=frame.commandList[0].receiveShadows;
   for(const restore of frame.afterRender)restore();
   assert.ok(skin.receiveShadows&&skin.castShadows);
   return lit;
  };
  assert.equal(step(1),false);
  assert.deepEqual(programs,['paint']);assert.equal(bodies,1);
  if(waiting){
   time=650;
   assert.equal(step(2),false,why);
   assert.deepEqual(programs,['paint']);
   time=1101;
   assert.equal(step(3),false,why);
   if(why==='timeout')time=3001;
   if(why==='uncover')scene.aerodtCovered=false;
   if(why==='quiet')waiting=false;
  }
  assert.equal(step(4),true,why);
  assert.ok(programs.includes('cast')&&programs.includes('receive'));
  assert.equal(model.update,update);assert.equal(bodies,1);
 }
});

test('a return to a resident aircraft budgets the stale shadow prefix again and completes it',()=>{
 const {C}=cesium(),gl=glWith();
 let warmed=true,derived=0,whole=0;
 C.VERSION='1.143.0';
 C.DrawCommand.prototype.aerodtParallelCompile={warm(){return warmed;}};
 const draws=Array.from({length:70},(_,i)=>({pass:C.Pass.OPAQUE,shaderProgram:'body'+i,receiveShadows:true}));
 const model={ready:true,update(frame){frame.commandList.push(...draws);}};
 const scene={aerodtCovered:true,context:{_gl:gl},requestRender(){},updateDerivedCommands(){derived++;}};
 const original=model.update;
 stageAirframe(C,scene,model,()=>{whole++;},{now:()=>0});
 const step=(frameNumber,lit=true)=>{
  derived=0;
  const frame={frameNumber,shadowState:{lightShadowsEnabled:lit},passes:{render:true},commandList:[],afterRender:[]};
  model.update(frame);
  for(const restore of frame.afterRender)restore();
  if(whole)assert.equal(frame.commandList.length,70);
  return derived;
 };
 for(let n=1;n<=3;n++)step(n,false);
 assert.equal(whole,1);
 warmed=false;
 assert.deepEqual([step(4),step(5),step(6)],[32,64,70]);
 warmed=true;
 assert.deepEqual([step(108),step(109),step(110)],[32,64,70]);
 assert.ok(draws.every(draw=>draw.receiveShadows));
 assert.equal(model.update,original);
 assert.equal(whole,1);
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

test('houses that fade in leave a program that took long to the driver for a while, others draw at once', () => {
  let time = 0, frame = 0;
  const {C, executed} = cesium(), gl = glWith(), handle = compileShadersInParallel(C, {now: () => time});
  const context = {_gl: gl, uniformState: {frameState: {get frameNumber() {return ++frame;}}}};
  const draw = owner => new C.DrawCommand({_shaderProgram: shaderProgram(), pass: C.Pass.CESIUM_3D_TILE, owner});
  const link = () => gl.calls.filter(call => Array.isArray(call) && call[0] === 'link').at(-1)[1];
  const patient = draw({aerodtPatient: true}), quick = draw({aerodtPatient: true}), other = draw({});
  patient.execute(context); const slow = link(); time = 2000; gl.done.add(slow);
  patient.execute(context); time = 2900; patient.execute(context);
  assert.equal(executed.length, 0);
  time = 3010; patient.execute(context); assert.equal(executed.length, 1, 'after half as long as its link took');
  quick.execute(context); const soon = link(); time += 100; gl.done.add(soon); quick.execute(context); assert.equal(executed.length, 2);
  other.execute(context); const plain = link(); time += 2000; gl.done.add(plain); other.execute(context); assert.equal(executed.length, 3);
  handle.release();
});

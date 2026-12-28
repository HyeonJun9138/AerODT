// Compiles new WebGL programs beside the frame instead of inside it.
//
// Cesium links a program lazily, in the draw that first uses it, and reads
// LINK_STATUS straight away. On Chrome/ANGLE (Direct3D) that read waits for
// the whole compile: 0.1-0.6 s per program measured while turning the camera
// over the V-World city at cockpit height (the frame stalls; the manual
// uplink and every other display stall with it), 2.4-3.0 s for a heavy mask
// shader in isolation. With KHR_parallel_shader_compile the same program can
// be linked in the background and its completion polled for 0.1 ms.
//
// So a draw whose program is not linked yet starts that background link (the
// exact sources and attribute bindings Cesium will use) and is skipped. Once
// the background link completes, Cesium reflects that same native program on
// 1.143. Other versions retain their own link using the warm ANGLE cache.
// Globe tile selection uses prepare() to keep a coarse tile while a finer
// tile's program is pending. Resolve at most one geometry program a frame.
// The globe's own draws are not held: its tile selection has already kept a coarser tile for exactly as long as
// prepare() said the finer one's program was not ready, and would show a hole if the draw were then put off.
// A program is never kept waiting more than six frames: what it draws is missing until it is linked.
//
// Only scene geometry passes are deferred (globe, 3D tiles, opaque and
// translucent geometry). Compute work, overlays and post-processing keep
// Cesium's own path (ComputeEngine never goes through DrawCommand.execute).
// Without the extension nothing is patched. Display only.
// The Cesium 1.143 getter owns attribute and uniform discovery. Let it
// discover the completed program, without asking ANGLE for a second link.
// The facade is local to that one getter. Never patch a WebGL prototype
// or the context used by other scenes. Uniforms may retain this facade,
// so cache native, bound methods on it and retain no ShaderProgram here.
function reflectionContext(gl) {
  const skip = () => {};
  const native = new Proxy(Object.create(null), {
    get(_, name) {
      const value = gl[name];
      const field = typeof value === 'function' ? value.bind(gl) : value;
      Object.defineProperty(facade, name, {value: field});
      return field;
    },
  });
  const facade = Object.assign(Object.create(native), {
    entry: null,
    createShader: type => type === gl.VERTEX_SHADER ? facade.entry.vertex : facade.entry.fragment,
    createProgram: () => facade.entry.program,
    shaderSource: skip, compileShader: skip, attachShader: skip, bindAttribLocation: skip,
    linkProgram: skip, deleteShader: skip,
    // The pending entry owns deletion on failure. An adopted program is
    // deleted by Cesium after its real _gl is restored.
    deleteProgram: program => {if (program !== facade.entry?.program) gl.deleteProgram(program);},
  });
  return facade;
}

function useCompletedProgram(C, gl, state, shader, entry) {
  if (typeof C.VERSION !== 'string' || !C.VERSION.startsWith('1.143.') ||
      shader._gl !== gl || shader._program || !('vertexAttributes' in shader) ||
      shader._vertexShaderText !== entry.vs || shader._fragmentShaderText !== entry.fs) return;
  const current = shader._attributeLocations ?? {};
  const names = Object.keys(entry.layout);
  if (Object.keys(current).length !== names.length || names.some(k => current[k] !== entry.layout[k])) return;
  const facade = state.reflector ??= reflectionContext(gl);
  if (facade.entry) return;
  forgetFirstLook(shader);
  facade.entry = entry;
  try {
    shader._gl = facade;
    void shader.vertexAttributes;
  } finally {
    shader._gl = gl;
    facade.entry = null;
  }
}

// Cesium 1.143 links the plain program of every new Primitive the moment it makes it. Its check that the shape has the
// attributes the program asks for (validateShaderMatching) compares nothing in the release build, but it still reads
// `vertexAttributes`, and that getter links and waits. The draw mostly uses another program made from this one (for
// logarithmic depth, or the two passes of glass), so the wait is for nothing: 46 ms of one frame on a fast desktop,
// 80 ms on an office computer, when the far skyline first came up (measured 2026-12-28), and the same again for the
// first base, deck and corridor on a phone, which has no warm-up.
//
// So the first look at a program that has just been made is answered without linking, that one time. If the program is
// drawn after all, it is linked beside the frame like every other.
const unasked = new WeakSet();   // programs whose first look is still to come
function forgetFirstLook(shader) {
  if (unasked.delete(shader)) delete shader.vertexAttributes;
}
function leaveUnlinked(C, stateOf) {
  const Program = C.ShaderProgram, replace = Program?.replaceCache;
  if (typeof C.VERSION !== 'string' || !C.VERSION.startsWith('1.143.') || typeof replace !== 'function') return () => {};
  Program.replaceCache = function (options) {
    const shader = replace.apply(this, arguments);
    if (shader && !shader._program && Object.isExtensible(shader) && !Object.hasOwn(shader, 'vertexAttributes') && stateOf(shader._gl)) {
      Object.defineProperty(shader, 'vertexAttributes', {configurable: true, get() {forgetFirstLook(shader); return {};}});
      unasked.add(shader);
    }
    return shader;
  };
  return () => {Program.replaceCache = replace;};
}

const LONGEST_TURN_FRAMES = 6;   // how many frames a finished program may wait for its turn to be linked

// A single KP-2 can enqueue 49 expensive pixel programs in one frame.
// ANGLE's compiler then occupies every CPU worker, starving even unrelated
// frame and GC work. Bound *unfinished* material links per context. A camera
// turn can stop asking about a shader, so poll those links too when full.
const MAX_MATERIAL_LINKS = 7;
function availableMaterialSlot(state, gl, frame) {
  if (state.materials.size < MAX_MATERIAL_LINKS) return true;
  if (Number.isFinite(frame) && state.inspected === frame) return false;
  state.inspected = frame;
  for (const entry of state.materials) {
    if (gl.getProgramParameter(entry.program, state.ext.COMPLETION_STATUS_KHR)) {
      entry.finished = true;
      state.materials.delete(entry);
    }
  }
  return state.materials.size < MAX_MATERIAL_LINKS;
}

export function compileShadersInParallel(C, {now = () => performance.now()} = {}) {
  const proto = C?.DrawCommand?.prototype;
  if (!proto || typeof proto.execute !== 'function') return null;
  if (proto.aerodtParallelCompile) return proto.aerodtParallelCompile;
  const pass = C.Pass ?? {};
  const deferredPasses = new Set([pass.GLOBE, pass.CESIUM_3D_TILE, pass.OPAQUE, pass.TRANSLUCENT].filter(Number.isFinite));
  // Per WebGL context (the map and the airframe camera each have one).
  const contexts = new WeakMap();
  const stats = {deferredDraws: 0, started: 0, completed: 0, abandoned: 0, reused: 0, longestMs: 0, spreadDraws: 0};
  const stateOf = gl => {
    let state = contexts.get(gl);
    if (state === undefined) {
      const ext = gl?.getExtension?.('KHR_parallel_shader_compile') ?? null;
      state = ext ? {ext, pending: new Map(), materials:new Set(), deferred:0} : null;
      contexts.set(gl, state);
    }
    return state;
  };
  // True when Cesium may link now (already linked, background link done, or a
  // program this cannot mirror); false while the background link runs.
  const ready = (gl, state, shader, consume = true, frame) => {
    let entry = state.pending.get(shader);
    if (!entry) {
      const vs = shader._vertexShaderText, fs = shader._fragmentShaderText;
      if (typeof vs !== 'string' || typeof fs !== 'string') return true;
      const material=fs.length>26000 && fs.includes('#define LIGHTING_PBR');
      if (material && !availableMaterialSlot(state,gl,frame)) return false;
      const vertex = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(vertex, vs); gl.compileShader(vertex);
      const fragment = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fragment, fs); gl.compileShader(fragment);
      const program = gl.createProgram();
      gl.attachShader(program, vertex); gl.attachShader(program, fragment);
      const locations = shader._attributeLocations;
      if (locations) for (const name in locations) if (Object.hasOwn(locations, name)) gl.bindAttribLocation(program, locations[name], name);
      gl.linkProgram(program);
      gl.deleteShader(vertex); gl.deleteShader(fragment);
      entry = {program, vertex, fragment, vs, fs, layout:{...locations}, started: now()};
      state.pending.set(shader, entry);
      if (material) state.materials.add(entry);
      stats.started++;
      return false;
    }
    if (!entry.finished && !gl.getProgramParameter(entry.program, state.ext.COMPLETION_STATUS_KHR)) return false;
    entry.finished = true;
    state.materials.delete(entry);
    if (!consume) return true;
    // Either transfer ownership to the Cesium program or release the background copy.
    state.pending.delete(shader);
    try {
      useCompletedProgram(C, gl, state, shader, entry);
    } finally {
      if (shader._program === entry.program) {
        // deleteShader only marked the two stages for deletion while
        // attached. Reflection has finished, so retain the executable alone.
        gl.detachShader?.(entry.program, entry.vertex);
        gl.detachShader?.(entry.program, entry.fragment);
        stats.reused++;
      } else gl.deleteProgram(entry.program);
    }
    const ms = now() - entry.started;
    stats.completed++; stats.longestMs = Math.max(stats.longestMs, ms);
    return true;
  };
  // Whose draws were put off, and in which frame the last one was (heldBack).
  const held = new WeakMap();
  const putOff = (command, frame) => {
    if (frame !== undefined && command.owner && typeof command.owner === 'object') held.set(command.owner, frame);
  };
  const linkAgain = leaveUnlinked(C, stateOf);
  const original = proto.execute;
  proto.execute = function (context, passState) {
    const shader = this._shaderProgram, gl = context?._gl;
    if (shader && !shader._program && gl && deferredPasses.has(this.pass)) {
      const state = stateOf(gl);
      if (state) {
        const frame = context.uniformState?.frameState?.frameNumber;
        if (!ready(gl, state, shader, false, frame)) {state.deferred++;stats.deferredDraws++; putOff(this, frame); return undefined;}
        // One of Cesium's own links a frame, outside the globe pass (see above).
        if (this.pass !== pass.GLOBE && frame !== undefined) {
          // ...but none waits more than a few frames for its turn: what it draws is missing until then.
          const entry = state.pending.get(shader);
          if (entry) entry.readyFrame ??= frame;
          if (state.linkedFrame === frame && !(entry && frame - entry.readyFrame >= LONGEST_TURN_FRAMES)) {state.deferred++;stats.spreadDraws++; putOff(this, frame); return undefined;}
          state.linkedFrame = frame;
        }
        ready(gl, state, shader);
      }
    }
    return original.call(this, context, passState);
  };
  const handle = {
    stats() {return {...stats};},
    deferred(gl) {return contexts.get(gl)?.deferred??0;},
    heldBack(owner, frame) {
      const last = held.get(owner);
      return last !== undefined && frame - last <= 1;
    },
    // One link a frame, or as many as fit into `spendMs`: where a person waits for the aircraft and nothing moves.
    warm(gl,shader,frame,spendMs=0){
      if(!shader||shader._program)return true;
      const state=stateOf(gl);
      if(!state)return true;
      const again=state.linkedFrame===frame;
      if(!ready(gl,state,shader,false,frame)||again&&!(state.linkedMs<spendMs))return false;
      const began=now();
      ready(gl,state,shader);
      forgetFirstLook(shader);
      // Cesium's public getter initializes and reflects the native program.
      // Share the native link slot with geometry already on screen.
      void shader.vertexAttributes;
      state.linkedMs=(again?state.linkedMs:0)+now()-began;
      state.linkedFrame=frame;
      return true;
    },
    // Tile selection may ask whether this shader can draw before Cesium runs
    // its command. Keep a finished background program until execute consumes
    // it; deleting it here would start the same link again on that draw.
    prepare(gl, shader) {
      if (!gl || !shader || shader._program) return true;
      const state = stateOf(gl);
      return !state || ready(gl, state, shader, false);
    },
    // Programs whose Cesium owner went away while their background link ran.
    sweep(gl) {
      const state = contexts.get(gl);
      if (!state) return 0;
      let dropped = 0;
      for (const [shader, entry] of state.pending) {
        if (shader._program || shader.isDestroyed?.()) {
          state.pending.delete(shader); state.materials.delete(entry);
          gl.deleteProgram(entry.program); dropped++;
        }
      }
      stats.abandoned += dropped;
      return dropped;
    },
    release() {
      if (proto.execute !== original) proto.execute = original;
      linkAgain();
      delete proto.aerodtParallelCompile;
    },
  };
  proto.aerodtParallelCompile = handle;
  return handle;
}

// Whether this shape was left out of the last frame because its program is still being linked. `primitive.ready` only
// says that its geometry is there: whoever fades one thing out as this comes in has to ask this as well.
export function heldBack(C, scene, primitive) {
  const compiler = C?.DrawCommand?.prototype?.aerodtParallelCompile;
  return Boolean(primitive && compiler?.heldBack?.(primitive, scene?.frameState?.frameNumber));
}

// Acquire the exact ShaderCache entry Cesium uses to draw a full-screen
// pass. No speculative draws, framebuffer changes or writes to its command.
// The caller owns one extra reference until the real pass can take over.
export function prelinkViewport(C,scene,source){
  const compiler=C.DrawCommand?.prototype?.aerodtParallelCompile;
  const context=scene.context,gl=context?._gl;
  if(!compiler?.warm||!context?.createViewportQuadCommand||!Number.isFinite(scene.frameState?.frameNumber)||
      !gl?.getExtension?.('KHR_parallel_shader_compile'))return null;
  const shader=context.createViewportQuadCommand(source).shaderProgram;
  return shader?ownLink(compiler,scene,gl,shader):null;
}

function ownLink(compiler,scene,gl,shader){
  return {
    warm:()=>compiler.warm(gl,shader,scene.frameState.frameNumber),
    release(){if(!shader.isDestroyed?.())shader.destroy();},
  };
}

// Cesium 1.143's DynamicEnvironmentMapManager uses the viewport quad
// for radiance and diffuse irradiance, then a distinct positions-only
// vertex layout for the specular convolution. Prime these exact programs
// as the field loads. Compute passes themselves always execute in full.
// With `hold` they stay until the answer is called: a page that keeps no unused programs (memory_class.js) would
// otherwise throw each away in the frame after it was linked.
export function prelinkEnvironment(C,scene,{hold=false}={}){
  const context=scene.context,gl=context?._gl;
  const compiler=C.DrawCommand?.prototype?.aerodtParallelCompile;
  if(!compiler?.warm||!C.ShaderSource||!C.ShaderProgram?.fromCache||
      !Number.isFinite(scene.frameState?.frameNumber)||!scene.preUpdate?.addEventListener||
      !gl?.getExtension?.('KHR_parallel_shader_compile'))return null;
  const pending=new Set();
  const quad=source=>{
    const link=prelinkViewport(C,scene,source);
    if(link)pending.add(link);
  };
  if(C._shadersComputeIrradianceFS)
    quad(new C.ShaderSource({sources:[C._shadersComputeIrradianceFS]}));
  if(C._shadersAtmosphereCommon&&C._shadersComputeRadianceMapFS)
    quad(new C.ShaderSource({sources:[C._shadersAtmosphereCommon,C._shadersComputeRadianceMapFS]}));
  if(C._shadersBrdfLutGeneratorFS)quad(C._shadersBrdfLutGeneratorFS);
  if(C._shadersConvolveSpecularMapVS&&C._shadersConvolveSpecularMapFS){
    const shader=C.ShaderProgram.fromCache({context,vertexShaderSource:C._shadersConvolveSpecularMapVS,
      fragmentShaderSource:C._shadersConvolveSpecularMapFS,attributeLocations:{positions:0}});
    if(shader)pending.add(ownLink(compiler,scene,gl,shader));
  }
  if(!pending.size)return null;
  let stop;
  const held=[];
  const advance=()=>{
    for(const link of pending){
      // Nothing needs them yet, so none may stop a frame: one that fails is left to the pass that uses it.
      let keep=hold;
      try{if(!link.warm())continue;}catch{keep=false;}
      pending.delete(link);
      if(keep)held.push(link);else link.release();
    }
    if(!pending.size){stop?.();stop=null;}
  };
  advance();
  if(!pending.size&&!held.length)return null;
  if(pending.size)stop=scene.preUpdate.addEventListener(advance);
  const dispose=()=>{
    stop?.();stop=null;
    for(const link of [...pending,...held.splice(0)])link.release();
    pending.clear();
  };
  dispose.pending=()=>pending.size!==0;
  return dispose;
}

// In ANGLE/D3D11, KHR completion covers the default single target. The
// first MRT draw compiles a second pixel executable synchronously on the GPU
// thread. Four glass/rotor variants alone stalled KP-2 entry by over 1 s.
// Cesium already has an equivalent weighted two-pass OIT path. Select it
// before any framebuffer is allocated. Both attachments and MSAA survive.
export function prepareTranslucency(C, scene) {
  const view=scene._view, original=view?.oit, context=scene.context;
  const cache=context?.shaderCache, gl=context?._gl;
  if(!C.VERSION?.startsWith?.('1.143.') || !context?.webgl2 || !original?._translucentMRTSupport ||
      original._opaqueFBO || original._accumulationTexture || typeof original.destroy!=='function' ||
      typeof cache?.createDerivedShaderProgram!=='function') return false;
  const info=gl?.getExtension?.('WEBGL_debug_renderer_info');
  if(!info || !/Direct3D11/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))) return false;
  const {colorBufferFloat,depthTexture,floatBlend}=context;
  const layers=new original.constructor({colorBufferFloat,depthTexture,floatBlend,drawBuffers:false});
  if(!layers._translucentMultipassSupport) {layers.destroy();return false;}
  // 1.143 ShaderSource omits the WebGL2 output declaration if it finds
  // czm_out_FragColor. Multipass uses both that temporary and a real output.
  // Touch only its two new derived sources in this context.
  const create=cache.createDerivedShaderProgram;
  cache.createDerivedShaderProgram=function(base,kind,options){
    if(kind==='translucentMultipass'||kind==='alphaMultipass'){
      const parts=options.fragmentShaderSource.sources;
      if(!parts.some(s=>/\bout\s+vec4\s+out_FragColor\s*;/.test(s)))
        parts.unshift('layout (location=0) out vec4 out_FragColor;');
    }
    return create.apply(this,arguments);
  };
  view.oit=layers;
  original.destroy();
  return true;
}

function withholdGeometry(C,list,start){
  let kept=start;
  for(let i=start;i<list.length;i++){
    const pass=list[i].pass;
    if(pass!==C.Pass.OPAQUE&&pass!==C.Pass.TRANSLUCENT)list[kept++]=list[i];
  }
  list.length=kept;
}

function awaitingReflections(C,model,list,start,elapsed,waitMs=1500){
  const probe=model.environmentMapManager;
  if(!probe||probe.enabled===false||elapsed>=waitMs)return false;
  for(let i=start;i<list.length;i++){
    if(list[i].pass!==C.Pass.OPAQUE)continue;
    const source=list[i].shaderProgram?._fragmentShaderText;
    return source?.includes('#define CUSTOM_SPHERICAL_HARMONICS')&&!source.includes('#define SPECULAR_IBL');
  }
  return false;
}

// A local lighting probe changes the entire first batch of aircraft materials
// after just a few frames. Let its compute commands run behind the loading
// screen before asking the driver to compile the visible materials.
export function stageReflections(C,model,complete,now=()=>performance.now(),pending){
  const update=model.update;
  let started,waiting;
  model.update=function(frame){
    const list=frame.commandList,start=list.length;
    const loaded=this.ready;
    if(loaded&&pending?.()){
      const time=now();
      waiting??=time;
      if(time-waiting<1700)return;
    }
    update.call(this,frame);
    if(!loaded)return;
    if(!this.ready||!frame.passes.render)return;
    const time=now();
    started??=time;
    if(awaitingReflections(C,this,list,start,time-started)){
      withholdGeometry(C,list,start);
      return;
    }
    this.update=update;
    complete();
  };
}

const sunlightReady=new WeakMap();
export function airframeShadowWeight(model,time=performance.now()){
  const at=sunlightReady.get(model);
  if(at===undefined)return 1;
  const t=Math.max(0,Math.min(1,(time-at)/380));
  if(t===1)sunlightReady.delete(model);
  return t*t*(3-2*t);
}

// ANGLE's first depth-only target can still need a different D3D pixel
// executable after the normal program reports completion. Introduce those
// in small batches while the local sun shadow has zero contrast. These are
// the real draws in Cesium's own depth pass, with the current model pose.
function casterProgram(draw){
  return draw.derivedCommands?.shadows?.castCommands?.[0]?.shaderProgram;
}

function primeDepth(C,list,start,primed){
  let budget=5;
  for(let i=start;i<list.length;i++){
    const draw=list[i];
    if(!draw.castShadows)continue;
    const shader=casterProgram(draw);
    if(!shader||primed.has(shader))continue;
    const cost=draw.pass===C.Pass.TRANSLUCENT?5:1;
    if(budget<cost)return false;
    budget-=cost;
    primed.add(shader);
  }
  return true;
}

// Warm the ordinary material first, including both glass passes. On 1.143
// the shadow variant alone has no draw fallback when the sun disappears,
// a cockpit changes quality or the camera pulls back. Let the same frame's
// ordinary draw carry its normal pose and uniforms until *all* receivers
// can change together. The shadow map and other primitives are untouched.
function deferSun(C,frame,start,primed){
  const receivers=[],casters=[];
  const list=frame.commandList;
  for(let i=start;i<list.length;i++){
    const draw=list[i];
    if(draw.pass!==C.Pass.OPAQUE&&draw.pass!==C.Pass.TRANSLUCENT)continue;
    if(draw.receiveShadows){receivers.push(draw);draw.receiveShadows=false;}
    if(draw.castShadows&&!primed?.has(casterProgram(draw))){casters.push(draw);draw.castShadows=false;}
  }
  if(receivers.length||casters.length)frame.afterRender.push(()=>{
    for(const draw of receivers)draw.receiveShadows=true;
    for(const draw of casters)draw.castShadows=true;
  });
}

function collectParts(model,update,frame,transparentParts){
  const hidden=transparentParts?.();
  if(!hidden?.length){update.call(model,frame);return;}
  // A stopped propeller has no visible sweep. Its zero-alpha material
  // still needs both transparency passes when the shaft starts moving.
  try{
    for(const node of hidden)node.show=true;
    update.call(model,frame);
  }finally{
    for(const node of hidden)node.show=false;
  }
}

// Stage the whole airframe in the main context. The low-detail exterior or glyph
// remains visible until all material programs for this view can draw together.
export function stageAirframe(C,scene,model,complete,{now=()=>performance.now(),transparentParts,reflectionWaitMs,spendMs}={}){
  const compiler=C?.DrawCommand?.prototype.aerodtParallelCompile,gl=scene?.context?._gl;
  if(!compiler?.warm||!gl?.getExtension?.('KHR_parallel_shader_compile')||typeof model.update!=='function')return false;
  const update=model.update,programs=new Set();
  let firstFrame,through=0,visible=false,receivers=false,primed;
  model.update=function(frame){
    const list=frame.commandList,start=list.length;
    const staging=frame.passes.render&&!frame.passes.pick&&this.ready&&
      (!visible||frame.shadowState?.lightShadowsEnabled);
    collectParts(this,update,frame,staging?transparentParts:null);
    if(frame.passes.pick){if(!visible)list.length=start;return;}
    if(!frame.passes.render||list.length===start||!this.ready)return;
    const at=now();
    firstFrame??=at;
    const sunlight=frame.shadowState?.lightShadowsEnabled;
    if(visible&&!sunlight){
      // Cesium updates shadowState *after* collecting primitives. On
      // sunrise the light can already be on while this flag is stale.
      if(scene.shadowMap?.enabled&&frame.afterRender)deferSun(C,frame,start);
      return;
    }
    if(!visible&&awaitingReflections(C,this,list,start,at-firstFrame,reflectionWaitMs)){
      withholdGeometry(C,list,start);scene.requestRender();return;
    }
    // Deriving pick, depth, lit and transparent variants also does significant
    // JS work. Keep warming previous batches while building the next one.
    const dual=C.VERSION?.startsWith?.('1.143.')&&Array.isArray(frame.afterRender);
    if(dual&&!visible){
      for(let i=start;!receivers&&i<list.length;i++){
        const d=list[i];
        receivers=(d.pass===C.Pass.OPAQUE||d.pass===C.Pass.TRANSLUCENT)&&Boolean(d.receiveShadows||d.castShadows);
      }
      if(sunlight||scene.shadowMap?.enabled)deferSun(C,frame,start);
    }
    programs.clear();
    let next=false,admitted=0;
    for(let i=start;i<list.length;i++){
      let draw=list[i];
      if(draw.pass!==C.Pass.OPAQUE&&draw.pass!==C.Pass.TRANSLUCENT)continue;
      // Revisit the whole prefix on every pass. Model commands may be
      // replaced when the light or camera changes, even mid-load.
      if(i-start>=through){
        if(admitted&&(admitted>=32||now()-at>=5)){next=true;break;}
        through=i-start+1;
        admitted++;
      }
      scene.updateDerivedCommands(draw);
      if(sunlight&&draw.castShadows){
        const casts=draw.derivedCommands?.shadows?.castCommands;
        if(casts)for(const cast of casts)if(cast?.shaderProgram)programs.add(cast.shaderProgram);
      }
      // Scene.executeCommand resolves log depth before it selects the pick
      // program. Stage the pair this camera can use. Recheck on every
      // frame in case the camera changes while the materials are loading.
      if(frame.useLogDepth)draw=draw.derivedCommands?.logDepth?.command??draw;
      const pick=draw.derivedCommands?.picking?.pickCommand;
      if(pick)programs.add(pick.shaderProgram);
      if(scene._hdr)draw=draw.derivedCommands?.hdr?.command??draw;
      const shadows=frame.shadowState?.lightShadowsEnabled&&draw.receiveShadows;
      const oit=draw.derivedCommands?.oit;
      if(oit){
        const set=shadows&&oit.shadows?oit.shadows:oit;
        if(set.translucentCommand)programs.add(set.translucentCommand.shaderProgram);
        if(set.alphaCommand)programs.add(set.alphaCommand.shaderProgram);
        if(set.translucentCommand)continue;
      }
      if(shadows)draw=draw.derivedCommands?.shadows?.receiveCommand??draw;
      programs.add(draw.shaderProgram);
    }
    if(!programs.size)return;
    let ready=!next;
    for(const program of programs)if(!compiler.warm(gl,program,frame.frameNumber,spendMs))ready=false;
    if(ready&&visible&&scene.shadowMap?.enabled&&scene.shadowMap.darkness>=.999){
      primed??=new Set();
      ready=primeDepth(C,list,start,primed);
    }
    if(!ready){
      if(visible)deferSun(C,frame,start,primed);
      else withholdGeometry(C,list,start);
      scene.requestRender();return;
    }
    if(receivers)sunlightReady.set(this,visible?now():Infinity);
    if(visible||!receivers)this.update=update;
    if(!visible){
      visible=true;through=0;programs.clear();
      // A replacement is promoted between frames; its old exterior draws this frame.
      if(complete()===false)list.length=start;
    }
    scene.requestRender();
  };
  return true;
}

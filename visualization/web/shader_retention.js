// Keeps compiled WebGL programs alive across primitive churn.
//
// Cesium's ShaderCache hands a program back to the GPU the frame after its
// last primitive goes away (`destroyReleasedShaderPrograms`, called at the top
// of every render). Chrome on ANGLE/Direct3D compiles a program the first time
// its link status is read, and one such wait on this machine is 50-1000 ms:
// measured with the interaction probe, 3.9 s of them during a map load, 3 s
// during one wheel zoom into the city, 1.9 s during a vertiport edit and 3.6 s
// when two UAM models appeared. Nearly all were programs the page had already
// compiled once and thrown away - the city footprint shader after its last
// cell was evicted, the deck material after the deck was rebuilt, the pick
// variants after the picked primitive changed - so keeping them resident turns
// every repeat into a cache hit. The bound below limits unused programs. Repeated
// source text in the program keys is shared for the life of each cache.
//
// Display only: what is drawn never changes, only when it is compiled.
export const DEFAULT_RETAINED_PROGRAMS = 512;

// A depth or pick command often gets the very same ShaderSource that was
// just expanded for logarithmic depth. Cesium builds the GLSL again before
// looking at the driver. Keep the text for that source in this context only.
// No program, WebGL object or reference to the source is kept alive here.
function shareDerivedText(Source,cache,context){
  const create=cache.createDerivedShaderProgram,proto=Source.prototype;
  const vertex='createCombinedVertexShader',fragment='createCombinedFragmentShader';
  if(typeof create!=='function'||![vertex,fragment].every(key=>typeof proto[key]==='function'&&
     Object.getOwnPropertyDescriptor(proto,key)?.writable))return;
  function same(a,b){
    if(a.length!==b.length)return false;
    for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
    return true;
  }
  const reuse=make=>{
    const records=new WeakMap();
    return function(gl){
      if(gl!==context)return make.apply(this,arguments);
      const {sources,defines,includeBuiltIns,pickColorQualifier}=this;
      const hit=records.get(this);
      if(hit&&hit.includeBuiltIns===includeBuiltIns&&hit.pickColorQualifier===pickColorQualifier&&
         hit.webgl2===gl.webgl2&&hit.floatLinear===gl.textureFloatLinear&&hit.float===gl.floatingPointTexture&&
         same(hit.defines,defines)&&same(hit.sources,sources))return hit.text;
      const text=make.apply(this,arguments);
      if(typeof text==='string'&&text.length>=1024)records.set(this,{text,includeBuiltIns,pickColorQualifier,
        webgl2:gl.webgl2,floatLinear:gl.textureFloatLinear,float:gl.floatingPointTexture,
        defines:defines.slice(),sources:sources.slice()});
      else records.delete(this);
      return text;
    };
  };
  const originalV=proto[vertex],originalF=proto[fragment],vs=reuse(originalV),fs=reuse(originalF);
  const allowed=(source,key,method)=>source instanceof Source&&source.constructor===Source&&
    Object.isExtensible(source)&&!Object.hasOwn(source,key)&&source[key]===method&&Array.isArray(source.sources)&&
    Array.isArray(source.defines)&&source.sources.every(s=>typeof s==='string')&&source.defines.every(d=>typeof d==='string');
  cache.createDerivedShaderProgram=function(base,kind,options){
    if(this!==cache)return create.apply(this,arguments);
    const v=options?.vertexShaderSource,f=options?.fragmentShaderSource;
    const useV=allowed(v,vertex,originalV),useF=allowed(f,fragment,originalF);
    // Only the synchronous expansion sees our methods. Never change a Cesium
    // prototype or the methods the program sees after this call returns.
    try{
      if(useV)v[vertex]=vs;
      if(useF)f[fragment]=fs;
      return create.apply(this,arguments);
    }finally{
      if(useV)delete v[vertex];
      if(useF)delete f[fragment];
    }
  };
}

// In Cesium 1.143 each log-depth, pick, solar and OIT key contains the
// whole base pair, including tens of kB of identical GLSL. Intern exact
// ShaderSource keys in *this* cache. Shader text, defines, attribute layout
// comparisons and Cesium's own program and derivative lifetimes stay intact.
// Install before retainShaderPrograms so only actual evictions release IDs.
export function compactShaderKeys(C,scene){
  const cache=scene?.context?.shaderCache;
  const Source=C?.ShaderSource;
  if(cache?.aerodtRetention||!/^1\.143(?:\.0)?$/.test(C?.VERSION)||typeof Source?.prototype?.getCacheKey!=='function'||
     typeof Source.prototype.clone!=='function'||!cache?._shadersToRelease||cache.aerodtSourceKeys||
     typeof cache.getShaderProgram!=='function'||typeof cache.destroyReleasedShaderPrograms!=='function'||
     !Object.isExtensible(cache))return false;
  const acquire=cache.getShaderProgram, purge=cache.destroyReleasedShaderPrograms;
  const texts=new Map(),owners=new WeakMap(),recent=new Map();
  const originalKey=Source.prototype.getCacheKey;
  let sequence=0;
  // 1.143 builds the key by appending sources.join('\n') to the sorted
  // defines, pick qualifier and built-in flag. A model often asks for the
  // same single 40 kB source for every part. A length only locates a likely
  // hit. Compare all inputs including the full text before using its slot.
  function match(source,text){
    const hint=recent.get(text.length);
    if(!hint||hint.builtins!==source.includeBuiltIns||hint.pick!==source.pickColorQualifier||
       hint.defines.length!==source.defines.length)return;
    for(let i=0;i<hint.defines.length;i++)if(hint.defines[i]!==source.defines[i])return;
    if(hint.text===text)return hint.slot;
  }
  function drop(slot){
    texts.delete(slot.key);
    if(recent.get(slot.width)?.slot===slot)recent.delete(slot.width);
  }
  function identify(input){
    const source=typeof input==='string'?new Source({sources:[input]}):input;
    if(!(source instanceof Source)||source.constructor!==Source)return null;
    const single=source.getCacheKey===originalKey&&Array.isArray(source.defines)&&
      Array.isArray(source.sources)&&source.sources.length===1&&source.sources[0];
    const fast=typeof single==='string'&&single.length>=1024;
    let slot=fast&&match(source,single);
    const key=slot?slot.key:source.getCacheKey();
    if(typeof key!=='string'||key.length<1024)return null;
    const copy=source.clone();
    if(copy===source||!Object.isExtensible(copy))return null;
    if(!slot){
      slot=texts.get(key);
      if(!slot){
        slot={key,name:'\x00adt'+(++sequence),users:0};
        texts.set(key,slot);
      }
      if(fast&&(!slot.width||slot.width===single.length)&&source.defines.every(d=>typeof d==='string')){
        // Refer to the existing key's suffix. Never retain the caller's mutable source.
        const text=slot.key.slice(-single.length);
        if(text===single){
          slot.width=text.length;
          recent.set(text.length,{slot,text,defines:source.defines.slice(),builtins:source.includeBuiltIns,pick:source.pickColorQualifier});
        }
      }
    }
    // Only the synchronous cache lookup sees this method. Cesium's copy
    // keeps the real GLSL and its usual methods when making derivatives.
    copy.getCacheKey=()=>slot.name;
    return {slot,copy};
  }
  cache.getShaderProgram=function(options){
    if(this!==cache||!options)return acquire.apply(this,arguments);
    let v,f;
    try{
      v=identify(options.vertexShaderSource);
      f=identify(options.fragmentShaderSource);
      if(!v&&!f)return acquire.apply(this,arguments);
      const program=acquire.call(this,{...options,vertexShaderSource:v?.copy??options.vertexShaderSource,
        fragmentShaderSource:f?.copy??options.fragmentShaderSource});
      if(!owners.has(program)){
        const slots=[v?.slot,f?.slot].filter(Boolean);
        for(const slot of slots)slot.users++;
        owners.set(program,slots);
      }
      return program;
    }finally{
      for(const part of [v,f])if(part){
        delete part.copy.getCacheKey;
        if(!part.slot.users)drop(part.slot);
      }
    }
  };
  cache.destroyReleasedShaderPrograms=function(){
    if(this!==cache)return purge.apply(this,arguments);
    const dropped=Object.values(cache._shadersToRelease);
    const answer=purge.apply(this,arguments);
    for(const {shaderProgram:program} of dropped){
      const pair=owners.get(program);
      if(!pair)continue;
      for(const slot of pair)if(--slot.users===0)drop(slot);
      owners.delete(program);
    }
    return answer;
  };
  shareDerivedText(Source,cache,scene.context);
  cache.aerodtSourceKeys=true;
  return true;
}

// Patches the scene's shader cache in place and answers a handle with
// `stats()`; null when the scene has no cache to patch (a stub, a destroyed
// viewer). Patching twice answers the same handle.
export function retainShaderPrograms(scene, {limit = DEFAULT_RETAINED_PROGRAMS} = {}) {
  const context = scene?.context ?? scene?._context;
  const cache = context?.shaderCache ?? context?._shaderCache;
  if (!cache || typeof cache.destroyReleasedShaderPrograms !== 'function') return null;
  if (cache.aerodtRetention) return cache.aerodtRetention;
  const original = cache.destroyReleasedShaderPrograms;
  const bound = Math.max(0, Number(limit) || 0);
  // Released programs, oldest release first. Cesium keeps the entry itself in
  // `_shaders`, so asking for the same source finds it and counts it in use
  // again; only what is still unused when the line is longer than the bound is
  // handed to Cesium's own destroy path.
  const retained = new Map();
  cache.destroyReleasedShaderPrograms = function () {
    const pending = this._shadersToRelease;
    if (pending) {
      for (const keyword in pending) {
        if (!Object.hasOwn(pending, keyword)) continue;
        retained.delete(keyword);
        retained.set(keyword, pending[keyword]);
      }
      this._shadersToRelease = {};
    }
    for (const [keyword, shader] of retained) if (shader.count > 0) retained.delete(keyword);
    if (retained.size <= bound) return;
    const excess = {};
    let over = retained.size - bound;
    for (const [keyword, shader] of retained) {
      if (over-- <= 0) break;
      excess[keyword] = shader;
      retained.delete(keyword);
    }
    const kept = this._shadersToRelease;
    this._shadersToRelease = excess;
    try {original.call(this);} finally {this._shadersToRelease = kept ?? {};}
  };
  const retention = {
    stats() {
      let count = 0;
      for (const shader of retained.values()) if (!(shader.count > 0)) count++;
      return {retained: count, limit: bound};
    },
    // Back to Cesium's own behaviour; what is retained goes on the next frame.
    release() {
      if (cache.destroyReleasedShaderPrograms !== original) cache.destroyReleasedShaderPrograms = original;
      const pending = cache._shadersToRelease ?? {};
      for (const [keyword, shader] of retained) if (!(shader.count > 0)) pending[keyword] = shader;
      cache._shadersToRelease = pending;
      retained.clear();
      delete cache.aerodtRetention;
    },
  };
  cache.aerodtRetention = retention;
  return retention;
}

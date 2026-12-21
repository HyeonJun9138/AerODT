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
  const texts=new Map(),owners=new WeakMap();
  let sequence=0;
  function identify(input){
    const source=typeof input==='string'?new Source({sources:[input]}):input;
    if(!(source instanceof Source)||source.constructor!==Source)return null;
    const key=source.getCacheKey();
    if(typeof key!=='string'||key.length<1024)return null;
    const copy=source.clone();
    if(copy===source||!Object.isExtensible(copy))return null;
    let slot=texts.get(key);
    if(!slot){
      slot={key,name:'\x00adt'+(++sequence),users:0};
      texts.set(key,slot);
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
        if(!part.slot.users)texts.delete(part.slot.key);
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
      for(const slot of pair)if(--slot.users===0)texts.delete(slot.key);
      owners.delete(program);
    }
    return answer;
  };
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

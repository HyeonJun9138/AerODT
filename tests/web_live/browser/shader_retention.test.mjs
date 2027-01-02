import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {retainShaderPrograms,DEFAULT_RETAINED_PROGRAMS} from '../../../visualization/web/shader_retention.js';

// A stand-in with Cesium 1.143's ShaderCache semantics: a program released by
// its last user waits in _shadersToRelease until the next frame destroys it;
// asking for the same source before that frame revives it. Measured on this
// machine, one D3D11 link wait is 50-1000 ms, which is the stutter a released
// program costs when its primitive comes back.
class FakeShaderCache {
 constructor(){this._shaders={};this._shadersToRelease={};this.compiles=0;this.destroyed=[];this._numberOfShaders=0;}
 getShaderProgram(keyword){
  let cached=this._shaders[keyword];
  if(cached)delete this._shadersToRelease[keyword];
  else{this.compiles++;cached={keyword,count:0,shaderProgram:{keyword,destroyed:false}};cached.shaderProgram._cachedShader=cached;this._shaders[keyword]=cached;this._numberOfShaders++;}
  cached.count++;return cached.shaderProgram;
 }
 releaseShaderProgram(program){const cached=program._cachedShader;if(cached&&--cached.count===0)this._shadersToRelease[cached.keyword]=cached;}
 destroyReleasedShaderPrograms(){
  for(const keyword in this._shadersToRelease){if(!Object.hasOwn(this._shadersToRelease,keyword))continue;
   const cached=this._shadersToRelease[keyword];delete this._shaders[keyword];cached.shaderProgram.destroyed=true;this.destroyed.push(keyword);--this._numberOfShaders;}
  this._shadersToRelease={};
 }
 get numberOfShaders(){return this._numberOfShaders;}
}
const sceneWith=cache=>({context:{shaderCache:cache}});
const cycle=(cache,keyword)=>{const program=cache.getShaderProgram(keyword);cache.releaseShaderProgram(program);return program;};

test('without retention Cesium recompiles a program whose last primitive went away a frame earlier',()=>{
 const cache=new FakeShaderCache();
 const first=cycle(cache,'footprint');cache.destroyReleasedShaderPrograms();
 const second=cache.getShaderProgram('footprint');
 assert.equal(cache.compiles,2);assert.notEqual(first,second);assert.equal(first.destroyed,true);
});

test('a retained program survives the frame and is reused without a recompile',()=>{
 const cache=new FakeShaderCache(),retention=retainShaderPrograms(sceneWith(cache));
 assert.ok(retention,'the cache was patched');
 const first=cycle(cache,'footprint');
 for(let frame=0;frame<5;frame++)cache.destroyReleasedShaderPrograms();
 const second=cache.getShaderProgram('footprint');
 assert.equal(cache.compiles,1,'one compile for the whole life of the page');
 assert.equal(first,second);assert.equal(first.destroyed,false);
 assert.deepEqual(cache.destroyed,[]);
 assert.equal(retention.stats().retained,0,'a program back in use is no longer counted as retained');
 cache.releaseShaderProgram(second);cache.destroyReleasedShaderPrograms();
 assert.equal(retention.stats().retained,1);
});

test('retention is bounded: the programs released longest ago are the ones given back',()=>{
 const cache=new FakeShaderCache(),retention=retainShaderPrograms(sceneWith(cache),{limit:3});
 for(const keyword of ['a','b','c','d','e']){cycle(cache,keyword);cache.destroyReleasedShaderPrograms();}
 assert.deepEqual(cache.destroyed,['a','b'],'oldest first, newest kept');
 assert.equal(retention.stats().retained,3);assert.equal(retention.stats().limit,3);
 assert.equal(cache.numberOfShaders,3);
 // Releasing an already retained program again refreshes its place in the line.
 cycle(cache,'c');cycle(cache,'f');cache.destroyReleasedShaderPrograms();
 assert.deepEqual(cache.destroyed,['a','b','d'],'c was touched again, so d is the oldest now');
});

test('a retained program that comes back into use is never destroyed by the trim',()=>{
 const cache=new FakeShaderCache();retainShaderPrograms(sceneWith(cache),{limit:2});
 cycle(cache,'a');cycle(cache,'b');cache.destroyReleasedShaderPrograms();
 const revived=cache.getShaderProgram('a');
 cycle(cache,'c');cycle(cache,'d');cache.destroyReleasedShaderPrograms();
 assert.equal(revived.destroyed,false,'in use, whatever its age');
 assert.ok(!cache.destroyed.includes('a'));assert.ok(cache.destroyed.includes('b'));
 assert.equal(cache._shaders.a,revived._cachedShader);
});

test('patching is idempotent, keeps the default bound, and tolerates a scene without a shader cache',()=>{
 const cache=new FakeShaderCache(),scene=sceneWith(cache);
 const first=retainShaderPrograms(scene),second=retainShaderPrograms(scene);
 assert.equal(first,second);assert.equal(first.stats().limit,DEFAULT_RETAINED_PROGRAMS);
 assert.ok(DEFAULT_RETAINED_PROGRAMS>=256,'a whole session of terrain, material and pick variants fits');
 assert.equal(retainShaderPrograms({}),null);assert.equal(retainShaderPrograms(null),null);
 assert.equal(retainShaderPrograms({_context:{shaderCache:new FakeShaderCache()}})?.stats().limit,DEFAULT_RETAINED_PROGRAMS,'the private context is accepted too');
});

test('the map and the aircraft camera widget both keep their programs',()=>{
 const source=relative=>readFileSync(new URL('../../../'+relative,import.meta.url),'utf8');
 // The map keeps them on a desktop; on a handheld page, which has no memory to spare, a released program goes (memory_class.js).
 assert.match(source('visualization/web/globe.js'),/retainShaderPrograms\(v\.scene,this\.handheld\?\{limit:HANDHELD\.retainedPrograms\}:undefined\)/);
});

const shaderApi={VERSION:'1.143.0',ShaderSource:class Source{
  constructor({sources,defines=[]}){this.sources=sources;this.defines=defines;}
  clone(){return new shaderApi.ShaderSource(this);}
  getCacheKey(){return [...this.defines].sort().join(',')+':undefined:true:'+this.sources.join('\n');}
}};
class WithSources extends FakeShaderCache {
  getShaderProgram({vertexShaderSource:v,fragmentShaderSource:f,attributeLocations:layout}) {
    const entry=x=>typeof x==='string'?new shaderApi.ShaderSource({sources:[x]}):x;
    this.input=[entry(v),entry(f)];
    const k=this.input.map(a=>a.getCacheKey()).join(':')+':'+JSON.stringify(layout);
    if(this.fail)throw new Error('link failed');
    return super.getShaderProgram(k);
  }
}
const install=async(cache,api=shaderApi)=>(await import('../../../visualization/web/shader_retention.js'))
 .compactShaderKeys(api,sceneWith(cache));

test('long shader keys preserve complete source equality, defines, attributes and the original context',async()=>{
 const cache=new WithSources(),other=new WithSources();
 assert.equal(await install(cache),true);
 assert.equal(await install(cache),false);
 const text='vec4 colour;\n'.repeat(2000);
 const source=Object.freeze(new shaderApi.ShaderSource({sources:[text],defines:['A','B']}));
 const input=Object.freeze({vertexShaderSource:source,fragmentShaderSource:text,attributeLocations:{st:3}});
 const first=cache.getShaderProgram(input);
 assert.ok(first.keyword.length<100);
 assert.equal(cache.input[0].getCacheKey(),source.getCacheKey(),'the retained GLSL is unchanged');
 assert.equal(cache.input[1].sources[0],text);
 assert.equal(other.getShaderProgram(input).keyword.length>text.length*2,true);
 assert.equal(cache.getShaderProgram({...input,vertexShaderSource:new shaderApi.ShaderSource({sources:[text],defines:['B','A']})}),first);
 for(const change of [{fragmentShaderSource:text+'x'},{vertexShaderSource:text},{attributeLocations:{st:1}}]){
   assert.notEqual(cache.getShaderProgram({...input,...change}),first);
 }
 cache.fail=true;assert.throws(()=>cache.getShaderProgram({...input,fragmentShaderSource:text+'z'}),/link failed/);
 assert.ok(cache.input[1].getCacheKey().endsWith(text+'z'));
 assert.equal(source.sources[0],text);
});

test('a compact key lives until the last program using that source is actually destroyed',async()=>{
 const cache=new WithSources();
 assert.equal(await install(cache),true);
 const retain=retainShaderPrograms(sceneWith(cache),{limit:1});
 const input={vertexShaderSource:'V'.repeat(4000),fragmentShaderSource:'F'.repeat(4000)};
 const paint=cycle(cache,input);
 cache.destroyReleasedShaderPrograms();
 assert.equal(cycle(cache,input),paint);
 cache.destroyReleasedShaderPrograms();
 // Another layout uses the same source. Only the unreferenced material is purged.
 const other={...input,attributeLocations:{uv:3}};
 const next=cycle(cache,other);cache.destroyReleasedShaderPrograms();
 assert.equal(paint.destroyed,true);assert.equal(next.destroyed,false);
 assert.equal(cycle(cache,other),next);
 retain.release();cache.destroyReleasedShaderPrograms();
 assert.equal(next.destroyed,true);
 assert.notEqual(cache.getShaderProgram(input).keyword,paint.keyword,'reviving an evicted pair gets new source IDs');
});

test('repeated large sources can skip joining a key without aliasing equal lengths or edited options',async()=>{
  let joins=0;
  const api={VERSION:'1.143.0',ShaderSource:class TracedSource extends shaderApi.ShaderSource{
    clone(){return new api.ShaderSource(this);}
    getCacheKey(){joins++;return [this.defines.slice().sort(),this.includeBuiltIns,this.pickColorQualifier,this.sources.join('\n')].join(':');}
  }};
  const cache=new WithSources();
  await install(cache,api);
  const text='a'.repeat(4096),v=new api.ShaderSource({sources:[text],defines:['A']});
  const get=()=>cache.getShaderProgram({vertexShaderSource:v,fragmentShaderSource:'void main(){}'});
  const first=get(),at=joins;
  assert.equal(get(),first);
  assert.equal(joins,at+1,'only the short fragment asks to join another cache key');
  v.defines[0]='B';assert.notEqual(get(),first);
  v.defines[0]='A';assert.equal(get(),first);
  v.includeBuiltIns=false;assert.notEqual(get(),first);
  v.includeBuiltIns=undefined;v.pickColorQualifier='in';assert.notEqual(get(),first);
  v.pickColorQualifier=undefined;
  v.sources[0]=text.slice(1)+'x';assert.notEqual(get(),first);
  v.sources[0]=text;assert.equal(get(),first);
  v.getCacheKey=()=>'override:'+text;assert.notEqual(get(),first);
  delete v.getCacheKey;
  assert.equal(get(),first);
});

test('depth and pick can reuse a shader expansion only from the same unchanged input and context',async()=>{
 let builds=0;
 class Source extends shaderApi.ShaderSource{
  build(side,gl){
   builds++;
   if(gl.fail)throw new Error('assembly');
   return 'x'.repeat(1024)+JSON.stringify([side,this.sources,this.defines,this.pickColorQualifier,this.includeBuiltIns,
     gl.webgl2,gl.textureFloatLinear,gl.floatingPointTexture]);
  }
  createCombinedVertexShader(gl){return this.build('v',gl);}
  createCombinedFragmentShader(gl){return this.build('f',gl);}
 }
 const proto=Source.prototype.createCombinedVertexShader;
 const cache=new WithSources(),other=new WithSources(),scene=sceneWith(cache),second=sceneWith(other);
 const draw=function(base,kind,{vertexShaderSource:v,fragmentShaderSource:f}){
   const ctx=this===cache?scene.context:second.context;
   return [v.createCombinedVertexShader(ctx),f.createCombinedFragmentShader(ctx)];
 };
 cache.createDerivedShaderProgram=other.createDerivedShaderProgram=draw;
 const {compactShaderKeys}=await import('../../../visualization/web/shader_retention.js');
 for(const own of [scene,second])assert.ok(compactShaderKeys({VERSION:'1.143.0',ShaderSource:Source},own));
 const source=new Source({sources:['retained','second'],defines:['A','B']});
 const assemble=(v=source,f=source,c=cache)=>c.createDerivedShaderProgram({},'pick',{vertexShaderSource:v,fragmentShaderSource:f});
 const first=assemble();assert.equal(builds,2);assert.notEqual(first[0],first[1]);
 assert.deepEqual(assemble(),first);assert.equal(builds,2);
 assert.deepEqual(assemble(source,source,other),first);assert.equal(builds,4);
 let previous=first;
 for(const change of [()=>source.sources[1]='second!',()=>source.sources[1]='SECOND!',()=>source.defines.reverse(),
     ()=>source.includeBuiltIns=true,()=>source.pickColorQualifier='in',()=>scene.context.webgl2=true,
     ()=>scene.context.textureFloatLinear=true,()=>scene.context.floatingPointTexture=true]){
   change();const before=builds,next=assemble();assert.notDeepEqual(next,previous);
   assert.deepEqual(assemble(),next);assert.equal(builds,before+2);previous=next;
 }
 const snapshot=Object.freeze(new Source(source)),before=builds;
 assemble(snapshot,snapshot);assemble(snapshot,snapshot);assert.equal(builds,before+4);
 const custom=new Source(source);
 custom.createCombinedFragmentShader=()=>'custom';assert.equal(assemble(source,custom)[1],'custom');
 scene.context.fail=true;source.sources.push('new');
 assert.throws(()=>assemble(),/assembly/);
 assert.equal(Object.hasOwn(source,'createCombinedVertexShader'),false);
 assert.equal(Object.hasOwn(source,'createCombinedFragmentShader'),false);
 assert.equal(Source.prototype.createCombinedVertexShader,proto);
 scene.context.fail=false;assert.notDeepEqual(assemble(),previous);
});

test('shader keys are left alone for unsupported engines and caches',async()=>{
 for(const v of [{...shaderApi,VERSION:'1.144.0'},{VERSION:'1.143.0'}])assert.equal(await install(new WithSources(),v),false);
 assert.equal(await install(Object.freeze(new WithSources())),false);
 assert.equal(await install(null),false);
});

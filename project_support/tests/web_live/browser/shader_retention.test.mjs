import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {retainShaderPrograms,DEFAULT_RETAINED_PROGRAMS} from '../../../../digital_twin/visualization/web/shader_retention.js';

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
 const source=relative=>readFileSync(new URL('../../../../'+relative,import.meta.url),'utf8');
 // The map keeps them on a desktop; on a handheld page, which has no memory to spare, a released program goes (memory_class.js).
 assert.match(source('digital_twin/visualization/web/globe.js'),/retainShaderPrograms\(v\.scene,this\.handheld\?\{limit:HANDHELD\.retainedPrograms\}:undefined\)/);
 assert.match(source('digital_twin/visualization/web/airframe_camera.js'),/retainShaderPrograms\(scene\)/);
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
const install=async(cache,api=shaderApi)=>(await import('../../../../digital_twin/visualization/web/shader_retention.js'))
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

test('shader keys are left alone for unsupported engines and caches',async()=>{
 for(const v of [{...shaderApi,VERSION:'1.144.0'},{VERSION:'1.143.0'}])assert.equal(await install(new WithSources(),v),false);
 assert.equal(await install(Object.freeze(new WithSources())),false);
 assert.equal(await install(null),false);
});

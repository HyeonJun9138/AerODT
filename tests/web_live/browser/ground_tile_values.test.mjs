import test from 'node:test';
import assert from 'node:assert/strict';
import {shareGroundValues} from '../../../visualization/web/ground_tile_values.js';

// The engine's program and its table of values, as Cesium 1.143 has them: asked, compared, sent.
function engine() {
  const sent=[],asked={};
  class Value {
    constructor(name,picture=false){this.name=name;if(picture)this._setSampler=()=>{};}
    set(){if(this.picture||this.value!==this.was){sent.push([this.name,this.value]);this.was=this.value;}}
  }
  class ShaderProgram {
    constructor(gl,names){
      this._gl=gl;
      this._manualUniforms=names.manual.map(name=>new Value(name,/Map|Textures/.test(name)));
      this._automaticUniforms=names.engine.map(name=>({uniform:new Value(name),
        automaticUniform:{getValue:state=>{asked[name]=(asked[name]??0)+1;return state.values[name];}}}));
      this._uniforms=[...this._manualUniforms,...this._automaticUniforms.map(entry=>entry.uniform)];
    }
    _setUniforms(map,state){
      if(map)for(const uniform of this._manualUniforms)uniform.value=map[uniform.name]();
      for(const {uniform,automaticUniform} of this._automaticUniforms)uniform.value=automaticUniform.getValue(state);
      for(const uniform of this._uniforms)uniform.set();
    }
  }
  class UniformState {
    constructor(){this.values={czm_view:1,czm_lightColor:1,czm_viewport:1};}
    update(frame){this.updateCamera(frame.camera);} updateCamera(camera){this.values.czm_view=camera;this.updateFrustum();}
    updateFrustum(){} updatePass(){}
  }
  return {C:{VERSION:'1.143.0',ShaderProgram,UniformState},sent,asked};
}
const names={manual:['u_center3D','u_dayTextures','u_landMap','u_landSun','u_lightingFadeDistance'],engine:['czm_view','czm_lightColor','czm_viewport']};
function ground(C,asked) {
  const gl={},look={sun:.4},material={u_landSun:()=>{asked.u_landSun=(asked.u_landSun??0)+1;return look.sun;},u_landMap:()=>'land'};
  const scene={context:{_gl:gl},globe:{_surface:{_tileProvider:{materialUniformMap:material}}}};
  const piece=place=>({...material,properties:{},u_center3D:()=>place,u_dayTextures:()=>'photo '+place,u_lightingFadeDistance:()=>9});
  return {gl,look,material,scene,piece};
}

test('what all pieces share is asked and sent with the first piece of a picture, their own with every piece',()=>{
  const {C,sent,asked}=engine(),{gl,look,scene,piece}=ground(C,asked);
  const handle=shareGroundValues(C,scene);
  assert.ok(handle);assert.equal(shareGroundValues(C,scene),handle,'installed once');
  const program=new C.ShaderProgram(gl,names),state=new C.UniformState();
  state.update({camera:7});
  for(const place of ['a','b','c'])program._setUniforms(piece(place),state);
  assert.equal(asked.u_landSun,1);assert.equal(asked.czm_view,1);
  assert.equal(asked.czm_viewport,3,'the drawing area can change without any of the calls that move on');
  assert.deepEqual(sent.filter(([name])=>name==='u_center3D').map(([,value])=>value),['a','b','c']);
  assert.deepEqual(sent.filter(([name])=>name==='u_landSun'),[['u_landSun',.4]]);
  // Every program has the values it draws with, whichever way they came.
  assert.deepEqual(Object.fromEntries(program._uniforms.map(uniform=>[uniform.name,uniform.value])),
    {u_center3D:'c',u_dayTextures:'photo c',u_landMap:'land',u_landSun:.4,u_lightingFadeDistance:9,czm_view:7,czm_lightColor:1,czm_viewport:1});
  assert.equal(handle.stats().pieces,3);
  look.sun=.9;state.update({camera:8});program._setUniforms(piece('d'),state);
  assert.deepEqual(sent.filter(([name])=>name==='u_landSun').at(-1),['u_landSun',.9]);
  assert.equal(program._uniforms.find(uniform=>uniform.name==='czm_view').value,8);
});

test('a second program, another slice of the depth range and another material start again',()=>{
  const {C,asked}=engine(),{gl,scene,piece}=ground(C,asked);
  shareGroundValues(C,scene);
  const near=new C.ShaderProgram(gl,names),far=new C.ShaderProgram(gl,names),state=new C.UniformState();
  state.update({camera:1});near._setUniforms(piece('a'),state);far._setUniforms(piece('b'),state);
  assert.equal(asked.u_landSun,2,'each program keeps its own values');
  state.updateFrustum();near._setUniforms(piece('c'),state);assert.equal(asked.u_landSun,3);
  scene.globe._surface._tileProvider.materialUniformMap={u_landMap:()=>'other'};
  near._setUniforms(piece('d'),state);near._setUniforms(piece('e'),state);
  assert.equal(asked.u_landSun,5,'a value the material no longer names belongs to the piece');
});

test('anything that is not a piece of ground, and another engine, is left as it was',()=>{
  const {C,asked}=engine(),{gl,scene}=ground(C,asked),own=C.ShaderProgram.prototype._setUniforms;
  assert.equal(shareGroundValues({...C,VERSION:'1.150.0'},scene),null);
  assert.equal(shareGroundValues(C,{}),null);
  assert.equal(C.ShaderProgram.prototype._setUniforms,own);
  const handle=shareGroundValues(C,scene),state=new C.UniformState();
  const house=new C.ShaderProgram(gl,{manual:['u_height'],engine:['czm_view']});
  house._setUniforms({u_height:()=>12},state);house._setUniforms({u_height:()=>13},state);house._setUniforms(undefined,state);
  assert.equal(asked.czm_view,3);assert.equal(handle.stats().pieces,0);
  // A globe nobody told of is drawn as before.
  const foreign=new C.ShaderProgram({},names),piece={properties:{},u_center3D:()=>1,u_dayTextures:()=>1,u_landMap:()=>1,u_landSun:()=>1,u_lightingFadeDistance:()=>1};
  foreign._setUniforms(piece,state);foreign._setUniforms(piece,state);assert.equal(asked.czm_view,5);
  handle.release();assert.equal(C.ShaderProgram.prototype._setUniforms,own);
});

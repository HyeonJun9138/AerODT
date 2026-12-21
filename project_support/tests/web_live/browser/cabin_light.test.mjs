import test from 'node:test';
import assert from 'node:assert/strict';
import {CABIN_LIGHT,CabinLight} from '../../../../digital_twin/visualization/web/cabin_light.js';
import {CockpitEnvironment} from '../../../../digital_twin/visualization/web/cockpit_environment.js';

// Just enough of the engine for a model's lighting: the shadow modes and a two-number factor.
class V2{constructor(x=0,y=0){this.x=x;this.y=y;}static clone(v){return new V2(v.x,v.y);}}
const engine=()=>({ShadowMode:{DISABLED:0,ENABLED:1,CAST_ONLY:2,RECEIVE_ONLY:3},Cartesian2:V2});
const aircraft=()=>({shadows:1,imageBasedLighting:{imageBasedLightingFactor:new V2(1,1)},isDestroyed:()=>false});

test('the pilot\'s aircraft stops shading its own inside and gets a stronger fill light',()=>{
  const C=engine(),light=new CabinLight(C),model=aircraft();
  light.update(model);
  // Cast only: it still throws its shadow on the ground, but the roof no longer darkens the cabin.
  assert.equal(model.shadows,C.ShadowMode.CAST_ONLY);
  assert.deepEqual({...model.imageBasedLighting.imageBasedLightingFactor},{x:CABIN_LIGHT.diffuse,y:CABIN_LIGHT.specular});
  assert.ok(CABIN_LIGHT.diffuse>1&&CABIN_LIGHT.specular>=1,'a fill that is not stronger than the sky\'s is no fill');
});

test('getting out gives back exactly what the model had, however often the pilot gets in',()=>{
  const C=engine(),light=new CabinLight(C),model=aircraft();
  model.shadows=C.ShadowMode.RECEIVE_ONLY;model.imageBasedLighting.imageBasedLightingFactor=new V2(.5,2);
  for(let i=0;i<3;i++){
    light.update(model);light.update(model);light.update(model);
    assert.equal(model.shadows,C.ShadowMode.CAST_ONLY);
    light.update(null);
    assert.equal(model.shadows,C.ShadowMode.RECEIVE_ONLY);
    assert.deepEqual({...model.imageBasedLighting.imageBasedLightingFactor},{x:.5,y:2});
  }
});

test('moving to another aircraft frees the first before lighting the second',()=>{
  const C=engine(),light=new CabinLight(C),first=aircraft(),second=aircraft();
  light.update(first);light.update(second);
  assert.equal(first.shadows,C.ShadowMode.ENABLED);
  assert.deepEqual({...first.imageBasedLighting.imageBasedLightingFactor},{x:1,y:1});
  assert.equal(second.shadows,C.ShadowMode.CAST_ONLY);
  light.update(null);assert.equal(second.shadows,C.ShadowMode.ENABLED);
});

test('a model that is gone is left alone, and so is one the engine cannot light this way',()=>{
  const C=engine(),light=new CabinLight(C),gone=aircraft();
  light.update(gone);gone.isDestroyed=()=>true;gone.shadows='untouched';
  light.update(null);assert.equal(gone.shadows,'untouched');
  assert.doesNotThrow(()=>light.update(gone));assert.equal(light.model,null,'a destroyed model is never lit');
  const bare=new CabinLight({});light.update(null);
  const plain={};bare.update(plain);bare.update(null);assert.deepEqual(plain,{});
});

test('the cockpit environment lights the pilot\'s aircraft while the cockpit is open, with or without a sky',()=>{
  const C=engine(),model=aircraft();
  C.PostProcessStage=class{constructor(o){Object.assign(this,o);this.enabled=true;}};
  const scene={globe:{enableLighting:false},skyAtmosphere:{perFragmentAtmosphere:false,saturationShift:0,brightnessShift:0,atmosphereMieAnisotropy:.9},
    shadowMap:{enabled:false,size:2048,maximumDistance:5000,softShadows:false,darkness:.3},
    postProcessStages:{add:s=>s,remove:()=>true}};
  const view=new CockpitEnvironment(C,scene);
  view.update(true,{model});assert.equal(model.shadows,C.ShadowMode.CAST_ONLY);
  // A busy cockpit sheds its sky effects, never its light.
  view.update(true,{model,economy:true});assert.equal(model.shadows,C.ShadowMode.CAST_ONLY);
  view.update(false,{model});assert.equal(model.shadows,C.ShadowMode.ENABLED);
  view.update(true,{model});view.destroy();
  assert.equal(model.shadows,C.ShadowMode.ENABLED,'leaving for good gives the model back too');
  const flat=new CockpitEnvironment(C,{});
  flat.update(true,{model});assert.equal(model.shadows,C.ShadowMode.CAST_ONLY,'no sky is no reason for a dark cabin');
  flat.update(true);assert.equal(model.shadows,C.ShadowMode.ENABLED,'no aircraft named, no light kept');
});

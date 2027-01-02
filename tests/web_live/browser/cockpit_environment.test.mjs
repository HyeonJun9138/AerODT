import test from 'node:test';
import assert from 'node:assert/strict';
import {CockpitEnvironment} from '../../../visualization/web/cockpit_environment.js';

function fixture(){
 const stages=[];
 const scene={globe:{enableLighting:false},skyAtmosphere:{perFragmentAtmosphere:false,saturationShift:.04,brightnessShift:.02,atmosphereMieAnisotropy:.9},
  shadowMap:{enabled:false,size:2048,maximumDistance:5000,softShadows:false,darkness:.3},
  postProcessStages:{add:s=>{stages.push(s);return s;},remove:s=>{stages.splice(stages.indexOf(s),1);return true;}}};
 const C={PostProcessStage:class{constructor(o){Object.assign(this,o);this.enabled=true;}}};
 return {scene,stages,view:new CockpitEnvironment(C,scene)};
}
test('covered watch primes only an unused exterior shadow buffer with a private depth interval',()=>{
 const {view,scene}=fixture(),shadow=scene.shadowMap,calls=[];
 scene.frameState={camera:{},shadowState:{nearPlane:20,farPlane:8000}};
 Object.assign(shadow,{_usesDepthTexture:true,_passes:[{},{},{},{}],update(frame){
  calls.push(frame);this._passes[0].framebuffer={};
 }});
 view.prepareExterior();assert.equal(calls.length,0);
 scene.aerodtCovered=true;
 shadow.enabled=true;view.prepareExterior();assert.equal(calls.length,0);
 shadow.enabled=false;view.prepareExterior();view.prepareExterior();
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0].shadowState,{nearPlane:1,farPlane:126});
 assert.deepEqual(scene.frameState.shadowState,{nearPlane:20,farPlane:8000});
 assert.equal(shadow.enabled,false);
 assert.equal(shadow.size,2048);
});
test('enter/exit restores the exact operator sky and shadow settings, including repeated entry',()=>{
 const {view,scene,stages}=fixture(),sky={...scene.skyAtmosphere},shadow={...scene.shadowMap};
 for(let i=0;i<3;i++){
  view.update(true);assert.equal(scene.skyAtmosphere.perFragmentAtmosphere,true);
  assert.equal(scene.shadowMap.enabled,true);assert.ok(scene.shadowMap.maximumDistance<=250);
  for(let frame=0;frame<100;frame++)view.update(true);
  assert.equal(stages.length,1);view.update(false);
  assert.deepEqual(scene.skyAtmosphere,sky);assert.deepEqual(scene.shadowMap,shadow);assert.equal(stages[0].enabled,false);
 }
 view.destroy();assert.equal(stages.length,0);view.destroy();
});
test('a live sunlight toggle changes cloud illumination without rebuilding or changing the clock',()=>{
 const {view,scene,stages}=fixture();const clock={currentTime:123};scene.clock=clock;
 view.update(true);assert.equal(stages[0].uniforms.inspectionDay(),1);
 scene.globe.enableLighting=true;view.update(true);assert.equal(stages[0].uniforms.inspectionDay(),0);
 assert.equal(stages.length,1);assert.deepEqual(clock,{currentTime:123});
 view.update(false);assert.equal(scene.globe.enableLighting,true);
});
test('destroy while active restores settings and removes the GPU stage',()=>{
 const {view,scene,stages}=fixture();view.update(true);view.destroy();
 assert.equal(scene.shadowMap.enabled,false);assert.equal(scene.skyAtmosphere.saturationShift,.04);
 assert.equal(stages.length,0);assert.equal(view.active,false);
});
test('missing atmosphere/render support leaves a usable map',()=>{
 const scene={};const view=new CockpitEnvironment({},scene);view.update(true);assert.equal(view.active,false);view.destroy();
 const minimal={skyAtmosphere:{perFragmentAtmosphere:false}};
 const fallback=new CockpitEnvironment({},minimal);fallback.update(true);fallback.update(false);
 assert.equal(minimal.skyAtmosphere.perFragmentAtmosphere,false);
});

test('fleet cockpit adds no shadow map or full-screen cloud pass and preserves operator settings',()=>{
 const {view,scene,stages}=fixture(),sky={...scene.skyAtmosphere},shadow={...scene.shadowMap};
 view.update(true,{economy:true});assert.equal(stages.length,0);assert.deepEqual(scene.shadowMap,shadow);
 assert.deepEqual(scene.skyAtmosphere,sky);
 for(let i=0;i<100;i++)view.update(true,{economy:false});
 assert.equal(stages.length,0,'recovered FPS cannot keep recompiling the expensive effect');
 view.update(false);assert.deepEqual(scene.shadowMap,shadow);assert.deepEqual(scene.skyAtmosphere,sky);
 view.update(true);assert.equal(stages.length,1,'a new cockpit session can use normal effects');view.destroy();
});

test('balanced operations reuse the map sky and shadow shaders on the first interior frame',()=>{
 const {view,scene,stages}=fixture(),sky={...scene.skyAtmosphere},shadow={...scene.shadowMap};
 view.update(true,{preset:'balanced'});
 assert.deepEqual(scene.skyAtmosphere,sky);assert.deepEqual(scene.shadowMap,shadow);assert.equal(stages.length,0);
 view.update(false);view.update(true,{preset:'quality'});
 assert.equal(scene.shadowMap.enabled,true);assert.equal(stages.length,1);
});

test('busy rich cockpit sheds only its own effects and exit restores original values',()=>{
 const {view,scene,stages}=fixture(),sky={...scene.skyAtmosphere},shadow={...scene.shadowMap};
 view.update(true);view.update(true,{economy:true});assert.equal(stages[0].enabled,false);
 assert.deepEqual(scene.shadowMap,shadow);
 for(let i=0;i<100;i++)view.update(true);assert.equal(stages.length,1);assert.equal(stages[0].enabled,false);
 view.update(false);assert.deepEqual(scene.skyAtmosphere,sky);assert.deepEqual(scene.shadowMap,shadow);
 view.destroy();assert.equal(stages.length,0);
});

test('a tracked exterior concentrates sun shadows around the aircraft without losing the deck',()=>{
 const {view,scene}=fixture(),original={...scene.shadowMap};
 const exterior={ready:true,show:true,modelMatrix:[1,0,0,0,0,1,0,0,0,0,1,0,500,200,20,1]};
 const eye={x:524.5,y:200,z:20};
 scene.camera={positionWC:eye};scene.aerodtAtmosphere={active:true,parameters:{light:{direct:1}}};
 const draw=focused=>view.update(false,{exterior,preset:'balanced',focused});
 draw(false);const normal=scene.shadowMap.maximumDistance,light=scene.shadowMap.darkness;
 draw(true);
 assert.equal(scene.shadowMap.enabled,true);
 assert.equal(scene.shadowMap.darkness,light);
 assert.ok(scene.shadowMap.maximumDistance<=60 && scene.shadowMap.maximumDistance>=50);
 for(const range of [32,48,60,80,100]){
   eye.x=500+range;draw(true);
   assert.ok(scene.shadowMap.maximumDistance>=range+20 && scene.shadowMap.maximumDistance<=normal);
 }
 eye.x=524.5;draw(false);
 assert.equal(scene.shadowMap.maximumDistance,normal);
 view.destroy();assert.deepEqual(scene.shadowMap,original);
});

test('the selected exterior casts a short soft sun shadow with a reversible range and fades in overcast',()=>{
 const {view,scene,stages}=fixture(),original={...scene.shadowMap};
 const model={ready:true,show:true,modelMatrix:[1,0,0,0,0,1,0,0,0,0,1,0,500,200,20,1]};
 const c=scene.camera={positionWC:{x:518,y:200,z:20}};
 scene.aerodtAtmosphere={active:true,parameters:{light:{direct:1}}};
 const draw=(preset='balanced')=>view.update(false,{exterior:model,preset});
 draw();
 assert.equal(scene.shadowMap.enabled,true);
 assert.ok(scene.shadowMap.softShadows);
 assert.ok(scene.shadowMap.maximumDistance<210);
 assert.equal(stages.length,0);
 const sunny=scene.shadowMap.darkness;
 assert.ok(sunny>.45&&sunny<.79);
 scene.aerodtAtmosphere.parameters.light.direct=.34;draw();
 const grey=scene.shadowMap.darkness;
 assert.ok(grey>sunny&&grey<1);
 c.positionWC.x=580;draw();assert.ok(scene.shadowMap.darkness>grey);
 c.positionWC.x=760;draw();
 assert.deepEqual(scene.shadowMap,original);
 c.positionWC.x=519;draw('fleet');assert.deepEqual(scene.shadowMap,original);
 scene.aerodtAtmosphere.active=false;draw();assert.deepEqual(scene.shadowMap,original);
 scene.aerodtAtmosphere.active=true;draw();assert.ok(scene.shadowMap.enabled);
 view.update(true,{preset:'balanced',model:null});assert.deepEqual(scene.shadowMap,original);
 draw();assert.ok(scene.shadowMap.enabled);
 view.destroy();assert.deepEqual(scene.shadowMap,original);
});
test('changing camera from a close airframe to a detailed cockpit preserves the operator shadow preset on exit',()=>{
 const {scene,view}=fixture(),original={...scene.shadowMap};
 scene.aerodtAtmosphere={active:true,parameters:{light:{direct:.89}}};
 scene.camera={positionWC:{x:0,y:0,z:10}};
 const exterior={ready:true,modelMatrix:{12:0,13:0,14:0}};
 view.update(false,{exterior,preset:'quality'});
 const outer=scene.shadowMap.darkness;
 assert.ok(scene.shadowMap.enabled);
 view.update(true,{preset:'quality'});
 assert.ok(scene.shadowMap.enabled);
 view.update(false,{exterior,preset:'quality'});
 assert.equal(scene.shadowMap.darkness,outer);
 view.update(false);
 assert.deepEqual(scene.shadowMap,original);
});

test('a curved face and a nacelle keep penumbra on the existing sunlight pass, not on the terrain',()=>{
 const outer={ready:true,modelMatrix:{12:0,13:0,14:0}};
 const {scene,view}=fixture();
 const terrain=scene.shadowMap._terrainBias={normalShadingSmooth:.3};
 const solid=scene.shadowMap._primitiveBias={normalShading:true,normalShadingSmooth:.05,normalOffsetScale:.1};
 const before=structuredClone(scene.shadowMap);
 scene.aerodtAtmosphere={active:true,parameters:{light:{direct:1}}};
 scene.camera={positionWC:{x:0,y:0,z:10}};
 view.update(false,{exterior:outer,preset:'balanced'});
 const transition=solid.normalShadingSmooth*(1-scene.shadowMap.darkness);
 assert.ok(transition>=.095&&transition<=.19);
 assert.equal(terrain.normalShadingSmooth,.3);
 assert.equal(solid.normalOffsetScale,.1);
 view.update(true,{preset:'quality'});
 assert.ok(solid.normalShadingSmooth>.1);
 view.update(false,{exterior:outer});
 assert.equal(solid.normalShadingSmooth*(1-scene.shadowMap.darkness),transition);
 view.destroy();
 assert.deepEqual(scene.shadowMap,before);
});
test('respect disabled, unsupported or already soft normal shading without shader churn',()=>{
 for(const bias of [undefined,{normalShadingSmooth:0},{normalShadingSmooth:.61},
        Object.freeze({normalShadingSmooth:.05}),{normalShadingSmooth:.07,normalShading:false}]){
  const {scene,view}=fixture(),saved=bias?.normalShadingSmooth;
  if(bias)scene.shadowMap._primitiveBias=bias;
  view.update(true,{preset:'quality'});
  assert.equal(bias?.normalShadingSmooth,saved);view.destroy();
 }
});

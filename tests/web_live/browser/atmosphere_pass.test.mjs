import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ATMOSPHERE_FADE_HEIGHTS,ATMOSPHERE_SHADER,ATMOSPHERE_STAGE,SceneAtmosphere,atmosphereFade,atmosphereShader,groundDepthTexture} from '../../../visualization/web/atmosphere_pass.js';
import {CockpitEnvironment} from '../../../visualization/web/cockpit_environment.js';
import {PHOTO_SHADE_GLSL} from '../../../visualization/web/building_streaming.js';
import {SCENE_QUALITY} from '../../../visualization/web/scene_look.js';
import {NightRoads} from '../../../visualization/web/night_roads.js';

// Enough of the engine's vectors to place a sun over a point on a round earth.
class V3{constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}}
function engine(){
  const C={Cartesian3:V3,Cartesian4:class{constructor(){this.x=0;this.y=0;this.z=0;this.w=0;}},Matrix4:class{},
    SceneMode:{SCENE3D:3,SCENE2D:2},DynamicAtmosphereLightingType:{NONE:0,SCENE_LIGHT:1,SUNLIGHT:2},
    DirectionalLight:class{constructor(options){Object.assign(this,options);}},
    Color:class{constructor(red,green,blue,alpha){Object.assign(this,{red,green,blue,alpha});}},
    PostProcessStage:class{constructor(options){Object.assign(this,options);this.enabled=true;}}};
  V3.fromRadians=(longitude,latitude,height,_ellipsoid,result=new V3())=>{const r=6371000+height;
    result.x=r*Math.cos(latitude)*Math.cos(longitude);result.y=r*Math.cos(latitude)*Math.sin(longitude);result.z=r*Math.sin(latitude);return result;};
  V3.normalize=(v,result)=>{const m=Math.hypot(v.x,v.y,v.z);result.x=v.x/m;result.y=v.y/m;result.z=v.z/m;return result;};
  V3.negate=(v,result)=>{result.x=-v.x;result.y=-v.y;result.z=-v.z;return result;};
  V3.dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
  C.Transforms={eastNorthUpToFixedFrame:(origin,_ellipsoid,result)=>{
    const up=V3.normalize(origin,new V3()),east=V3.normalize(new V3(-origin.y,origin.x,0),new V3());
    result.east=east;result.up=up;result.north=new V3(up.y*east.z-up.z*east.y,up.z*east.x-up.x*east.z,up.x*east.y-up.y*east.x);return result;}};
  C.Matrix4.multiplyByPointAsVector=(frame,v,result)=>{
    const x=frame.east.x*v.x+frame.north.x*v.y+frame.up.x*v.z,y=frame.east.y*v.x+frame.north.y*v.y+frame.up.y*v.z,z=frame.east.z*v.x+frame.north.z*v.y+frame.up.z*v.z;
    result.x=x;result.y=y;result.z=z;return result;};
  return C;
}
function fixture({height=400}={}){
  const C=engine(),stages=[],ticks=[],sun={name:'the engine\'s own sun'};
  const layer=role=>({aerodtRole:role,brightness:.9,contrast:1.08,saturation:.65,gamma:1.12});
  const layers=[layer(undefined),layer('place_labels'),layer('clouds'),layer(undefined)];
  const scene={mode:3,light:sun,renders:0,requestRender(){this.renders++;},
    camera:{positionCartographic:{longitude:127*Math.PI/180,latitude:37.5*Math.PI/180,height}},
    preUpdate:{addEventListener:fn=>{ticks.push(fn);return()=>ticks.splice(ticks.indexOf(fn),1);}},
    postProcessStages:{add:stage=>{assert.ok(!stages.some(other=>other.name===stage.name),'a stage name is taken once');stages.push(stage);return stage;},
      remove:stage=>{stages.splice(stages.indexOf(stage),1);return true;}},
    globe:{enableLighting:false,dynamicAtmosphereLighting:false,dynamicAtmosphereLightingFromSun:true,vertexShadowDarkness:.3,
      imageryLayers:{get length(){return layers.length;},get:index=>layers[index]}},
    atmosphere:{dynamicLighting:0},sun:{show:false},moon:{show:false},
    skyAtmosphere:{perFragmentAtmosphere:false,atmosphereLightIntensity:50},fog:{enabled:true,renderable:true,visualDensityScalar:.15}};
  let clock=1000;const restored=[];
  const air=new SceneAtmosphere(C,scene,{now:()=>clock,restoreImagery:layer=>restored.push(layer)});
  return {C,scene,stages,ticks,layers,sun,restored,air,advance:ms=>{clock+=ms;}};
}

test('the program reads the frame depth and is built for a grade of machine',()=>{
  for(const needed of ['uniform sampler2D colorTexture','uniform sampler2D depthTexture','czm_windowToEyeCoordinates(gl_FragCoord.xy,raw)',
    'czm_eyeHeight','czm_inverseViewRotation','out_FragColor'])assert.ok(ATMOSPHERE_SHADER.includes(needed),needed);
  assert.doesNotMatch(ATMOSPHERE_SHADER,/texture2D|gl_FragColor|varying /,'written for the engine\'s GLSL 3 stages');
  const high=atmosphereShader(SCENE_QUALITY.high),low=atmosphereShader(SCENE_QUALITY.low);
  assert.match(high,/^#define CLOUD_STEPS 6\n#define CLOUD_SHADOWS\n/);
  assert.match(low,/^#define CLOUD_STEPS 0\n(?!#define CLOUD_SHADOWS)/,'the cheapest grade marches nothing and shades no ground');
  assert.match(atmosphereShader({cloudSteps:99}),/^#define CLOUD_STEPS 8\n/,'bounded integration budget');
  assert.match(atmosphereShader({cloudSteps:NaN,cloudShadows:false}),/^#define CLOUD_STEPS 0\n/);
  // Every uniform the stage is handed is declared, and nothing is declared that is not handed over.
  const {air,stages}=fixture();air.apply({style:'realistic'},'medium');
  const declared=[...ATMOSPHERE_SHADER.matchAll(/^uniform \w+ (u_\w+);/gm)].map(match=>match[1]).sort();
  assert.deepEqual(Object.keys(stages[0].uniforms).sort(),declared);
});

test('a cloud layer skips fine noise only where the full five octaves saturate identically',()=>{
  const shader=atmosphereShader(SCENE_QUALITY.high);
  const layer=shader.slice(shader.indexOf('float boundedLayer('),shader.indexOf('// Subpixel windows'));
  assert.ok(shader.includes('float density=boundedLayer(point,lift,large,detail);'));
  const weights=[...layer.matchAll(/(\.\d+)\*noise\(p\)/g)].map(m=>Number(m[1]));
  assert.deepEqual(weights,[.5,.25,.125,.0625,.03125]);
  const [,lo,hi]=layer.match(/if\(approx>edge-(\.\d+) && approx<edge\+(\.\d+)\)/);
  const [,start,end]=shader.match(/smoothstep\(edge-(\.\d+),edge\+(\.\d+),field/);
  const remaining=weights.slice(2).reduce((a,b)=>a+b,0);
  assert.ok(Number(lo)>Number(start)+remaining,'even the largest remaining signal stays below the cloud');
  assert.ok(Number(hi)>Number(end),'even the smallest remaining signal stays inside the cloud');
  assert.equal(layer.slice(0,layer.indexOf('if(approx')).match(/noise\(p\)/g).length,2);
  assert.ok(layer.includes('return cloudDensity(n+detail*.23,lift,large);'));
});

// Direct3D (every Windows browser, through ANGLE) has to run a branch or a loop for all pixels
// when a derivative is taken inside it, and texture() takes one to choose its level. One such
// call below `if(solid)` made the whole picture pay for river reflections, wet paving and lamps.
test('a pixel pays only for the branches it enters: derivatives and plain texture() stand above the first of them',()=>{
  for(const options of [{streets:true},{streets:true,groundDepth:true,...SCENE_QUALITY.high},{...SCENE_QUALITY.high},{...SCENE_QUALITY.low,groundDepth:true}]){
    const text=atmosphereShader(options).replace(/\/\/.*$/gm,'');
    const at=text.indexOf('void main(){'),helpers=text.slice(0,at),main=text.slice(at),branches=main.indexOf('if(solid){');
    assert.ok(at>0&&branches>0);
    const automatic=/(?:^|[^\w])(?:texture|dFdx|dFdy|fwidth)\(/;
    assert.doesNotMatch(helpers,automatic,'no function below main takes a derivative');
    assert.doesNotMatch(main.slice(branches),automatic,'nor does main once the pixels part ways');
    if(options.streets)assert.match(main.slice(0,branches),/surfaceAcross=dFdx\(seenWorld\);surfaceAlong=dFdy\(seenWorld\);/);
    else assert.doesNotMatch(text,/#define CITY_NIGHT/,'a scene without streets does not work them out');
  }
});

test('the pass belongs to the air: whole near the ground, gone before orbit',()=>{
  assert.equal(atmosphereFade(0),1);assert.equal(atmosphereFade(ATMOSPHERE_FADE_HEIGHTS[0]),1);
  assert.equal(atmosphereFade(ATMOSPHERE_FADE_HEIGHTS[1]),0);assert.equal(atmosphereFade(2e7),0);
  const middle=atmosphereFade((ATMOSPHERE_FADE_HEIGHTS[0]+ATMOSPHERE_FADE_HEIGHTS[1])/2);
  assert.ok(middle>0&&middle<1);assert.equal(atmosphereFade(NaN),1);
});

test('entering gives the scene one light for sky, ground and cloud and leaving puts everything back',()=>{
  const {C,scene,stages,layers,sun,restored,air}=fixture();
  const before=JSON.stringify([scene.globe.enableLighting,scene.globe.dynamicAtmosphereLighting,scene.globe.dynamicAtmosphereLightingFromSun,
    scene.globe.vertexShadowDarkness,scene.atmosphere,scene.sun,scene.moon,scene.skyAtmosphere,scene.fog]);
  assert.equal(air.active,false);assert.equal(stages.length,0,'nothing is drawn until a look asks for it');
  const parameters=air.apply({style:'realistic',time:'noon',weather:'fair'},'medium');
  assert.equal(air.active,true);assert.equal(stages.length,1);assert.equal(stages[0].name,ATMOSPHERE_STAGE);
  assert.equal(scene.light,air.light);assert.notEqual(scene.light,sun);
  assert.equal(scene.globe.enableLighting,true);assert.equal(scene.globe.dynamicAtmosphereLighting,true);
  assert.equal(scene.globe.dynamicAtmosphereLightingFromSun,false,'the sky follows this light, not the clock\'s sun');
  assert.equal(scene.atmosphere.dynamicLighting,C.DynamicAtmosphereLightingType.SCENE_LIGHT);
  assert.equal(scene.skyAtmosphere.perFragmentAtmosphere,true);
  assert.equal(scene.light.intensity,parameters.light.intensity);
  assert.deepEqual([scene.fog.enabled,scene.fog.renderable],[true,false],'the engine\'s fog still chooses tiles, and is not worked out for a picture it has no weight in');
  assert.equal(air.fog({density:.0006,fogError:4},400).visualDensity,0);
  // The light comes down from where the sun stands: south-south-west and high at noon.
  const up=V3.normalize(V3.fromRadians(scene.camera.positionCartographic.longitude,scene.camera.positionCartographic.latitude,0),new V3());
  assert.ok(Math.abs(-V3.dot(scene.light.direction,up)-Math.sin(55*Math.PI/180))<1e-6);
  assert.ok(Math.abs(V3.dot(stages[0].uniforms.u_sunDirection(),up)-Math.sin(55*Math.PI/180))<1e-6);
  assert.ok(Math.abs(V3.dot(stages[0].uniforms.u_east(),stages[0].uniforms.u_north()))<1e-9,'the cloud sheet is laid on a square frame');
  // Pictures of the ground are shown as they are; names and satellite cloud keep their own look.
  assert.deepEqual([layers[0].brightness,layers[0].saturation,layers[3].gamma],[1,1.05,1]);
  assert.deepEqual([layers[1].brightness,layers[2].saturation],[.9,.65]);
  assert.ok(scene.renders>0);
  air.apply({style:'classic'});
  assert.equal(air.active,false);assert.equal(stages.length,0);assert.equal(scene.light,sun);
  assert.equal(JSON.stringify([scene.globe.enableLighting,scene.globe.dynamicAtmosphereLighting,scene.globe.dynamicAtmosphereLightingFromSun,
    scene.globe.vertexShadowDarkness,scene.atmosphere,scene.sun,scene.moon,scene.skyAtmosphere,scene.fog]),before);
  assert.deepEqual(restored,[layers[0],layers[3]],'only the ground layers are handed back to be restyled');
  air.apply({style:'classic'});assert.equal(restored.length,2,'leaving twice is leaving once');
});

test('each frame holds the look against whatever else writes the same settings',()=>{
  const {scene,ticks,layers,sun,air,advance}=fixture();
  air.apply({style:'realistic',time:'afternoon',weather:'fair'},'high');
  assert.equal(ticks.length,1,'one listener, registered once');
  // The sun switch, a newly added imagery layer and a cockpit all write these.
  scene.light=sun;scene.globe.enableLighting=false;scene.globe.dynamicAtmosphereLighting=false;scene.sun.show=true;scene.skyAtmosphere.perFragmentAtmosphere=false;
  layers[0].brightness=.56;layers[2].contrast=1.5;
  ticks[0]();
  assert.equal(scene.light,air.light);assert.equal(scene.globe.enableLighting,true);assert.equal(scene.sun.show,false);
  assert.equal(scene.skyAtmosphere.perFragmentAtmosphere,true);
  assert.equal(layers[0].brightness,.56,'layers are looked over a few times a second, not every frame');
  advance(500);ticks[0]();
  assert.equal(layers[0].brightness,1);assert.equal(layers[2].contrast,1.5,'the satellite cloud layer is not ours to restyle');
  // The drift of the deck is time since the look began, kept small.
  const view=air.stage.uniforms.u_view();
  assert.ok(view.z>0&&view.z<100000);assert.equal(view.w,1);
});

test('the pass is not run where there is no air to draw: the flat map and orbit',()=>{
  const {scene,ticks,air}=fixture();
  air.apply({style:'realistic'},'medium');
  assert.equal(air.stage.enabled,true);
  scene.mode=2;ticks[0]();assert.equal(air.stage.enabled,false,'the flat map');
  assert.equal(scene.globe.enableLighting,false,'and a flat map is shown evenly, not lit from one side');
  scene.mode=3;ticks[0]();assert.equal(air.stage.enabled,true);
  assert.equal(scene.globe.enableLighting,true,'the light comes back with the globe');
  scene.camera.positionCartographic.height=5e6;ticks[0]();assert.equal(air.stage.enabled,false,'orbit');
  assert.equal(air.stage.uniforms.u_view().w,0);
  scene.camera.positionCartographic.height=90000;ticks[0]();
  assert.ok(air.stage.uniforms.u_view().w>0&&air.stage.uniforms.u_view().w<1,'and it comes and goes gradually between');
});

test('the cloud sheet stays registered to the ground along a city flight, including across 37.72 degrees',()=>{
  const {air,scene,ticks,C}=fixture();
  const camera=scene.camera.positionCartographic;
  const north=degrees=>{camera.latitude=degrees*Math.PI/180;ticks[0]();return {...air.stage.uniforms.u_view()};};
  air.apply({style:'realistic',weather:'fair'});
  const a=north(37.71),b=north(37.73);
  assert.ok(Math.abs((b.y-a.y)-2223.9)<3,'the old modulo reset every cloud and shadow on crossing this latitude');
  assert.ok(Math.abs(b.x-a.x)<30,'a northbound flight should not drag the field sideways');
  camera.longitude+=.01*Math.PI/180;
  const c=north(37.73);
  assert.ok(Math.abs((c.x-b.x)-879.4)<4);
  assert.equal(c.y,b.y);
  let computed=0;
  const transform=C.Transforms.eastNorthUpToFixedFrame;
  C.Transforms.eastNorthUpToFixedFrame=(...args)=>{computed++;return transform(...args);};
  const noon={...air.stage.uniforms.u_sunDirection()};
  for(let frame=0;frame<100;frame++)ticks[0]();
  assert.equal(computed,0,'a stationary camera keeps its tangent frame');
  air.apply({style:'realistic',time:'sunset',weather:'fair'});
  assert.notDeepEqual({...air.stage.uniforms.u_sunDirection()},noon,'a time change still rotates the sun');
  north(37.74);
  assert.ok(computed>=1,'the next movement updates the tangent frame');
});

test('time, weather and three/six cloud samples share a program; low keeps its cheaper sheet',()=>{
  const {stages,air}=fixture();
  air.apply({style:'realistic',time:'noon',weather:'fair'},'medium');
  const stage=stages[0],noon=stage.uniforms.u_hazeHorizon().x;
  assert.equal(stage.uniforms.u_cloudSteps(),3);
  air.apply({style:'realistic',time:'sunset',weather:'haze'},'medium');
  assert.equal(stages[0],stage,'the same compiled stage');
  assert.notEqual(stage.uniforms.u_hazeHorizon().x,noon);
  assert.ok(Math.abs(stage.uniforms.u_haze().x-3.912/14000)<1e-12);
  air.apply({style:'realistic',time:'sunset',weather:'haze'},'high');
  assert.equal(stages[0],stage);assert.equal(stages.length,1);
  assert.equal(stage.uniforms.u_cloudSteps(),6);
  assert.match(stages[0].fragmentShader,/^#define CLOUD_STEPS 6\n/);
  air.apply({style:'realistic',quality:'medium'},'high');
  assert.equal(stages[0],stage);assert.equal(stage.uniforms.u_cloudSteps(),3);
  air.apply({style:'realistic',quality:'low'},'high');
  assert.notEqual(stages[0],stage);assert.equal(stages[0].uniforms.u_cloudSteps(),0);
  assert.match(stages[0].fragmentShader,/^#define CLOUD_STEPS 0\n/,'an explicit grade is used whatever the display was graded');
});

test('on a map that draws its marks over the hills the haze also reads the ground the globe kept',()=>{
  // With the engine's depthTestAgainstTerrain off, the frame's depth is cleared after the ground and
  // holds a plane through the horizon instead. Read alone, the ground sat at that plane and the hills
  // past the horizon read as open sky: an unhazed dark band along it (2026-11-20).
  assert.doesNotMatch(atmosphereShader(SCENE_QUALITY.high),/#define GROUND_DEPTH/,'a map whose ground is in the frame\'s depth reads that alone');
  assert.match(atmosphereShader({...SCENE_QUALITY.high,groundDepth:true}),/^#define CLOUD_STEPS 6\n#define CLOUD_SHADOWS\n#define GROUND_DEPTH\n/);
  const from=ATMOSPHERE_SHADER.indexOf('#ifdef GROUND_DEPTH'),block=ATMOSPHERE_SHADER.slice(from,ATMOSPHERE_SHADER.indexOf('#endif',from));
  assert.ok(from>0&&block.includes('czm_unpackDepth(texture(u_groundDepth,v_textureCoordinates))'),'the copy the globe keeps of its depth');
  assert.doesNotMatch(ATMOSPHERE_SHADER,/czm_globeDepthTexture/,'never the engine\'s own uniform, undefined on a frame that drew nothing');
  assert.match(block,/length\(ground\.xyz\)\/ground\.w<length\(eye\.xyz\)\/eye\.w/,'the nearer of the two is what is seen');
  assert.ok(ATMOSPHERE_SHADER.indexOf('vec3 ray=')>from,'the ray and the haze are taken from the depth chosen');
  assert.match(ATMOSPHERE_SHADER,/if\(solid\)\{\n    float d=length\(eye\.xyz\)\/eye\.w;/);
  // The stage follows the globe's setting: one rebuild when it changes, none otherwise.
  const {scene,stages,ticks,air}=fixture();
  scene.globe.show=true;scene.globe.depthTestAgainstTerrain=false;
  air.apply({style:'realistic'},'medium');
  assert.match(stages[0].fragmentShader,/#define GROUND_DEPTH\n/);
  const first=stages[0];ticks[0]();assert.equal(stages[0],first);
  scene.globe.depthTestAgainstTerrain=true;ticks[0]();
  assert.equal(stages.length,1);assert.notEqual(stages[0],first);assert.doesNotMatch(stages[0].fragmentShader,/#define GROUND_DEPTH/);
  scene.globe.depthTestAgainstTerrain=false;scene.globe.show=false;ticks[0]();
  assert.doesNotMatch(stages[0].fragmentShader,/#define GROUND_DEPTH/,'no ground drawn, none cleared');
  scene.globe.show=true;ticks[0]();
  assert.match(stages[0].fragmentShader,/#define GROUND_DEPTH\n/);assert.equal(stages.length,1);
});

test('a frame with no ground drawn yet hands the haze a texture, not nothing',()=>{
  // Cesium 1.143 copies the globe's depth inside its loop over frustums. With the ground model just
  // swapped in, no tiles and so no frustum, the copy was never made and binding the engine's undefined
  // czm_globeDepthTexture stopped the map on its first frames (2026-12-17).
  const white={name:'1x1 white'},copy={name:'globe depth copy'};
  const context={defaultTexture:white,uniformState:{globeDepthTexture:undefined}};
  assert.equal(groundDepthTexture(context),white,'white unpacks past the far plane: no ground');
  context.uniformState.globeDepthTexture=copy;
  assert.equal(groundDepthTexture(context),copy);
  const {scene,stages,air}=fixture();
  scene.globe.show=true;scene.globe.depthTestAgainstTerrain=false;scene.context=context;
  air.apply({style:'realistic'},'medium');
  assert.equal(stages[0].uniforms.u_groundDepth(),copy,'read when the pass runs, after this frame\'s copy');
  context.uniformState.globeDepthTexture=undefined;
  assert.equal(stages[0].uniforms.u_groundDepth(),white);
});

test('the terrain has one source of air in flight and returns its own atmosphere above the pass',()=>{
  const {air,scene,ticks}=fixture();
  const globe=scene.globe;
  for(const enabled of [true,false]){
    globe.showGroundAtmosphere=enabled;
    air.apply({style:'realistic',weather:'fair'});
    assert.equal(globe.showGroundAtmosphere,false);
    scene.camera.positionCartographic.height=180000;ticks[0]();
    assert.equal(globe.showGroundAtmosphere,enabled);
    scene.camera.positionCartographic.height=400;ticks[0]();
    assert.equal(globe.showGroundAtmosphere,false);
    air.apply({style:'classic'});
    assert.equal(globe.showGroundAtmosphere,enabled);
  }
});

test('the engine fog is taken over only while the look is on',()=>{
  const {air}=fixture(),environment={density:.0006,visualDensity:.15,fogError:4};
  assert.equal(air.fog(environment,400),null,'the plain look leaves the map\'s own fog alone');
  air.apply({style:'realistic',weather:'haze'},'medium');
  const fog=air.fog(environment,400);
  assert.equal(fog.visualDensity,0);assert.ok(fog.density>environment.density);
  air.apply({style:'classic'});assert.equal(air.fog(environment,400),null);
});

test('an engine without stages or lights keeps the plain look instead of failing',()=>{
  const {C,scene}=fixture();
  delete C.PostProcessStage;
  const air=new SceneAtmosphere(C,scene);
  assert.equal(air.apply({style:'realistic'}).look.style,'realistic');
  assert.equal(air.active,false);
  const bare=engine();delete bare.DirectionalLight;
  const other=new SceneAtmosphere(bare,{preUpdate:{addEventListener:()=>()=>{}},postProcessStages:{}});
  other.apply({style:'realistic'});assert.equal(other.active,false);
});

test('destroy leaves the scene as it found it and lets go of the frame',()=>{
  const {scene,stages,ticks,sun,air}=fixture();
  assert.equal(scene.aerodtAtmosphere,air,'the scene says who is dressing its sky');
  air.apply({style:'realistic'},'medium');
  air.destroy();
  assert.equal(scene.light,sun);assert.equal(stages.length,0);assert.equal(ticks.length,0);assert.equal(scene.aerodtAtmosphere,null);
  air.destroy();
});

test('the cockpit does not lay its own cloud over a sky that is already drawn',()=>{
  const stages=[];
  const scene={globe:{enableLighting:false},skyAtmosphere:{perFragmentAtmosphere:false,saturationShift:0,brightnessShift:0,atmosphereMieAnisotropy:.9},
    shadowMap:{enabled:false,size:2048,maximumDistance:5000,softShadows:false,darkness:.3},
    postProcessStages:{add:stage=>{stages.push(stage);return stage;},remove:stage=>{stages.splice(stages.indexOf(stage),1);return true;}}};
  const C={PostProcessStage:class{constructor(options){Object.assign(this,options);this.enabled=true;}}};
  const cockpit=new CockpitEnvironment(C,scene);
  scene.aerodtAtmosphere={active:true};
  cockpit.update(true);
  assert.equal(stages.length,0,'no second deck');
  assert.equal(scene.shadowMap.enabled,true,'the near shadows are still the cockpit\'s');
  // The look is switched off while seated: the cockpit's own cloud comes back without leaving the seat.
  scene.aerodtAtmosphere.active=false;cockpit.update(true);
  assert.equal(stages.length,1);assert.equal(stages[0].enabled,true);
  scene.aerodtAtmosphere.active=true;cockpit.update(true);
  assert.equal(stages[0].enabled,false);
  cockpit.update(false);cockpit.destroy();assert.equal(stages.length,0);
});

test('photo facades take the scene light when there is one and keep their fixed sun when there is not',()=>{
  const lit=PHOTO_SHADE_GLSL.match(/if \(czm_atmosphereDynamicLighting == 1\.0\) \{([\s\S]*?)\n    \}/)?.[1]??'';
  for(const needed of ['czm_lightDirectionEC','czm_lightColorHdr','czm_lightColor /','return '])assert.ok(lit.includes(needed),needed);
  assert.match(PHOTO_SHADE_GLSL,/\}\s*vec3 up = normalize\(positionWC\);[\s\S]*up \* 0\.819 - north \* 0\.539 - east \* 0\.196/,'the plain look is shaded exactly as before');
});

test('auto cloud steps respond to sustained pressure without rebuilds, jumps after hiding, or ping pong',()=>{
  const {air}=fixture();air.apply({style:'realistic',quality:'auto'},'high');
  const stage=air.stage, read=()=>stage.uniforms.u_cloudSteps();
  const feed=(a,b,ms)=>{for(let t=a;t<=b;t+=ms)air.observeFrame(t,60);};
  feed(0,1900,35);assert.equal(read(),6);
  feed(1900,2200,35);assert.equal(read(),3);
  feed(2200,11000,16);assert.equal(read(),3,'do not reverse after a single quiet interval');
  feed(11000,35000,16);assert.equal(read(),6);
  assert.equal(air.stage,stage);
  feed(35000,39000,45);feed(55000,56000,45);
  assert.equal(read(),6);
  air.apply({style:'realistic',quality:'medium'},'low');
  feed(56000,100000,54);assert.equal(read(),3,'fixed quality');
});

test('a stable 32Hz desktop is not a sustained cloud overload, nor is a fixed 30Hz mode',()=>{
  const {air}=fixture();air.apply({style:'realistic',quality:'auto'},'medium');
  for(let i=0;i<400;i++)air.observeFrame(i*31.25,60);
  for(let i=0;i<400;i++)air.observeFrame(13000+i*33.33,30);
  assert.equal(air.stage.uniforms.u_cloudSteps(),3);
});

test('an overloaded display reuses one cloud sample and keeps the station and colour grade',()=>{
  const {air}=fixture();
  air.apply({weather:'fair',quality:'auto'},'medium');
  const stage=air.stage,u=stage.uniforms;
  const projection=()=>[{...u.u_cloud()},{...u.u_weather()},{...u.u_haze()},{...u.u_grade()},u.u_exposure()];
  const before=projection();
  for(let t=0;t<2500;t+=46)air.observeFrame(t,60);
  assert.equal(air.stage,stage);
  assert.equal(u.u_cloudSteps(),1);
  assert.deepEqual(projection(),before);
  const shader=stage.fragmentShader;
  const march=shader.indexOf('for(int i=0;i<int(steps);i++)');
  const reuse=shader.indexOf('else if(u_cloudSteps>1.)');
  assert.ok(reuse>0&&reuse<march,'a single sample bypasses the full density loop');
  assert.ok(shader.indexOf('cloudDensity(here',march)>march,'the fallback uses the field already sampled');
  air.destroy();
});

test('visibility and exposure survive a sheet to volume switch and manual quality overrides',()=>{
 const {air}=fixture();
 for(const quality of ['high','low','medium','auto']){
   const p=air.apply({style:'realistic',time:'sunset',weather:'fog',quality},'medium');
   assert.equal(air.stage.uniforms.u_haze().x,3.912/2000);
   assert.equal(air.stage.uniforms.u_exposure(),p.grade.exposure);
   assert.equal(air.stage.uniforms.u_sun().x,p.light.direct);
   assert.match(air.stage.fragmentShader,/u_exposure/);
 }
});

test('distant edge filtering is opt-in per viewer, independent of cockpit data and the air',()=>{
 const {air,scene,stages}=fixture();
 air.apply({style:'realistic',weather:'fog'},'medium');
 assert.equal(air.stage.uniforms.u_farEdges(),0,'sensor/auxiliary viewers keep their original pixels');
 air.distanceEdges=true;
 const first=stages[0];
 for(const mode of [true,false,true]){
    air.apply({style:'realistic',weather:'fog',softEdges:mode},'medium');
    assert.equal(first,stages[0]);assert.equal(stages.length,1);
    assert.equal(first.uniforms.u_farEdges(),mode?1:0);
    assert.equal(first.uniforms.u_haze().x,3.912/2000);
 }
 assert.equal(scene.light.intensity,air.parameters.light.intensity);
 assert.match(first.fragmentShader,/smoothstep\(120\.0, ?520\.0, ?d\)/);
 assert.match(first.fragmentShader,/czm_windowToEyeCoordinates\(gl_FragCoord.xy, ?nearestDepth\)/);
 assert.match(first.fragmentShader,/color=softenDistance\(color,d\);/);
});

test('performance view keeps skyline smoothing down low and releases the route map from it at altitude',()=>{
 const {air,scene}=fixture({height:250});
 air.distanceEdges=true;
 const look={style:'realistic',weather:'fog'};
 air.apply(look,'low',{efficient:true});
 const stage=air.stage,amount=stage.uniforms.u_farEdges;
 assert.equal(amount(),1);
 scene.camera.positionCartographic.height=3000;air.tick();
 assert.ok(amount()>0 && amount()<1);
 scene.camera.positionCartographic.height=7600;air.tick();
 assert.equal(amount(),0);
 assert.equal(stage.uniforms.u_haze().x,3.912/2000);
 air.apply(look,'low');assert.equal(amount(),1);
 assert.equal(air.stage,stage);
 scene.camera.positionCartographic.height=200;
 air.apply({...look,softEdges:false},'low',{efficient:true});
 assert.equal(amount(),0);
});

test('one UAM atmosphere pass lights the road atlas on actual frame depth without changing other viewers',()=>{
 const {C,scene,air}=fixture();
 air.apply({style:'realistic',time:'night'},'medium');
 assert.doesNotMatch(air.stage.fragmentShader, /uniform sampler2D u_streetAtlas|cityReflection/);
 air.destroy();
 const streets=new NightRoads(C,{scene});
 const main=new SceneAtmosphere(C,scene,{streets});
 main.apply({style:'realistic',time:'noon'},'medium');
 const stage=main.stage;
 main.apply({style:'realistic',time:'night'},'medium');
 assert.equal(main.stage,stage);
 const shader=stage.fragmentShader;
 const declared=[...shader.matchAll(/^uniform \w+ (u_\w+)(?:\[\d+\])?;/gm)].map(match=>match[1]).sort();
 assert.deepEqual(Object.keys(stage.uniforms).sort(),declared);
 assert.match(shader,/u_streetEye.z/);
 assert.match(shader,/u_streetAtlas/);
 assert.match(shader,/streetLighting\(color,eye.xyz\/eye.w/);
 assert.match(shader,/u_streetReady/);
 assert.match(shader,/dFdx\(/);
 // Reflections use only the displayed geometry/depth, bounded by the screen.
 assert.match(shader,/reflect\(normalize\(ec\),/);
 assert.match(shader,/czm_projection\s*\*/);
 assert.match(shader,/textureLod\(depthTexture,uv,0\.\)/);
 assert.match(shader,/if\(wet>/);
 assert.match(shader,/waterAt\(ec,altitude,ground\)/);
 assert.match(shader,/float lift=altitude-ground/);
 assert.match(shader,/source\*=road/);
 assert.match(shader,/roadLights\(site,dir,/);
 assert.match(shader,/u_streetMotion/);
 assert.match(shader,/1\.-wet/);
 assert.doesNotMatch(shader,/uniform sampler2D u_(?:roads|traffic)/);
 main.destroy();
 streets.destroy();
});

test('the shared drone and flight-test photo shader works without the operations city uniforms',()=>{
  assert.match(PHOTO_SHADE_GLSL,/buildingPhotoShade\(/);
  assert.match(PHOTO_SHADE_GLSL,/u_buildingDirect/);
  assert.doesNotMatch(PHOTO_SHADE_GLSL,/u_cityEye|u_cityNight|nightFacade/);
});

test('day and night share an advected footprint-filtered water normal, without tinting a second bridge on the aerial photo',()=>{
  const shader=atmosphereShader({streets:true});
  assert.ok(shader.indexOf('float noise(')<shader.indexOf('vec3 waterWind('));
  assert.equal((shader.match(/waterWind\((?:site|riverSite),/g)??[]).length,2);
  assert.match(shader,/swell|chop/);
  // The photographed deck used to be stamped at each depth step on
  // the water below it. Use the same wet mask before any contact taps.
  assert.match(shader,/contactShade\(ec,d,slopeAxis,wet\)/);
  const contact=shader.slice(shader.indexOf('float contactShade'),shader.indexOf('vec3 citySurface'));
  assert.match(contact,/direct=\(1\.-wet\)\*/);
  assert.ok(contact.includes('textureLod(depthTexture')&&contact.indexOf('if(direct<=')<contact.indexOf('textureLod(depthTexture'));
  const water=shader.slice(shader.indexOf('vec3 daylightCity'),shader.indexOf('vec3 streetLighting'));
  assert.match(water,/fresnel/);
  assert.equal((water.match(/cityReflection\(/g)??[]).length,1);
  assert.match(shader,/waterFade/);
  assert.match(shader,/mix\(color,sky,wet\*\(1\.-/);
  assert.match(shader,/if\(travel==lo\)break/);
  assert.doesNotMatch(atmosphereShader(),/vec3 waterWind|vec3 daylightCity\(/);
});

test('twilight retains sun reflections under the first lamps, without marching another water ray',()=>{
 const text=atmosphereShader({streets:true});
 const sunlit=text.indexOf('color=daylightCity('), lamps=text.indexOf('color=streetLighting(');
 assert.ok(sunlit>0&&sunlit<lamps,'sunlit water before the lamp pass at sunset');
 assert.match(text,/if\(u_sun\.z<=0\.&&wet>/);
 assert.match(text,/if\(u_sun\.z>0\.\)return c/);
 assert.match(text,/glitter/);
});

test('the coarse city contact ray has no weight on glazing, blades or the apron under a close aircraft',()=>{
 const text=atmosphereShader({streets:true});
 const ray=text.slice(text.indexOf('float contactShade'),text.indexOf('vec3 daylightCity'));
 assert.match(ray,/smoothstep\(32\.,92\.,d\)/);
 assert.ok(ray.includes('textureLod(depthTexture')&&ray.indexOf('if(direct<=')<ray.indexOf('textureLod(depthTexture'),'no depth reads inside the aircraft');
 assert.match(ray,/smoothstep\(760\.,1920\.,d\)/);
});

test('wind advects a shared sky and ground shadow, pause freezes it, no precipitation draw when dry',()=>{
  const {air,ticks,advance,scene}=fixture();
  const sample={version:1,temperature_c:4,pressure_hpa:1001,wind_east_mps:3,wind_north_mps:-1,rain_mm_h:10,snow_water_mm_h:0};
  air.apply({weather:'rain',station:sample});
  const weather=air.stage.uniforms.u_weather;
  assert.ok(weather().z>0 && weather().w===0);
  advance(500);ticks[0]();
  assert.ok(Math.abs(weather().x+1.5)<.0001 && Math.abs(weather().y-.5)<.0001);
  const prior=air.values.view.z;
  air.setMotion(false);
  advance(5000);ticks[0]();
  assert.equal(air.values.view.z,prior);
  air.setMotion(true);
  advance(200);ticks[0]();
  assert.ok(Math.abs(air.values.view.z-prior-.2)<1e-6);
  const stage=air.stage;
  air.apply({weather:'snow'});
  assert.equal(stage,air.stage);
  assert.ok(weather().w>0&&!weather().z);
  air.apply({weather:'clear'});
  assert.equal(weather().w+weather().z,0);
  assert.ok(!air.precipitation?.primitive?.show);
  air.destroy();
  assert.equal(scene.aerodtAtmosphere,null);
});
test('the world precipitation buffer is bounded and deterministic, and streaks respect scene depth',async()=>{
  const {precipitationMesh,RAIN_VERTEX}=await import('../../../visualization/web/precipitation_volume.js');
  const anchor={x:11,y:22,z:33};
  const a=precipitationMesh(anchor,100),b=precipitationMesh(anchor,100);
  assert.equal(a.indices.length,600);
  assert.deepEqual(a.seeds,b.seeds);
  assert.deepEqual([...a.positions.slice(0,3)],[11,22,33]);
  assert.equal(a.positions.length,1200);
  assert.ok(Math.max(...a.indices)<400);
  assert.throws(()=>precipitationMesh(anchor,16385),RangeError);
  assert.match(RAIN_VERTEX,/czm_viewRotation/);
  assert.match(RAIN_VERTEX,/czm_projection/);
});

test('rain reflections and snow cover run in one depth pass and never cover the nearby cockpit',()=>{
 const src=atmosphereShader({streets:true});
 const surface=src.slice(src.indexOf('vec3 citySurface'),src.indexOf('vec3 daylightCity'));
 assert.match(surface,/smoothstep\(18\.,54\.,d\)/);
 assert.match(surface,/1\.-water/);
 assert.match(surface,/u_weather\.w/);
 assert.match(surface,/u_weather\.z/);
 assert.match(surface,/cityReflection\(/);
 assert.match(src,/color=citySurface\(/);
 assert.match(src,/if\(u_weather\.z>0\.&&ground/,'reflect only ground level road lights, without increasing the atlas');
 assert.doesNotMatch(atmosphereShader(),/vec3 citySurface/);
});

test('wet ground is damp and softly shining, never flood water, torn shreds or a lattice of blocks',()=>{
 // Found live 2026-12-15 (runs/20261215-rain-reflection): in rain the parks, roads and car parks
 // mirrored the skyline like a canal, in torn shreds near by, and every hillside wore square blocks.
 const src=atmosphereShader({streets:true});
 const surface=src.slice(src.indexOf('vec3 citySurface'),src.indexOf('vec3 daylightCity'));
 const rain=surface.slice(surface.indexOf('if(rain>.01)'),surface.indexOf('if(u_weather.w>0.)'));
 // The far ground meets the deck's own film at 18 to 54 m: one law for both.
 const deck=readFileSync(new URL('../../../visualization/web/vertiport_pilot_detail.js',import.meta.url),'utf8');
 assert.match(deck,/\.035\+\(\.28\+\.25\*film\)\*edge\+\.085\*film/);
 assert.match(deck,/edge=pow\(1\.-clamp\(dot\(up,view\),0\.,1\.\),3\.\)/);
 assert.match(rain,/away=1\.-clamp\(-dz\/d,0\.,1\.\)/);
 assert.match(rain,/lobe=rain\*level\*\(\.28\+\.25\*film\)\*away\*away\*away/);
 assert.match(rain,/shine=lobe\+rain\*level\*\(\.035\+\.085\*film\)/);
 assert.doesNotMatch(rain,/grazing/,'the old law gave a third of the picture to the sky at 20 degrees');
 // Share of the sky in moderate rain (12 mm/h) on an average patch, by how far below level the look is.
 const share=degrees=>{const away=1-Math.sin(degrees*Math.PI/180);return .643*((.28+.25*.5)*away**3+.035+.085*.5);};
 assert.ok(share(30)<.09&&share(20)<.13,'looked down on, wet ground is damp');
 assert.ok(share(5)>.2&&share(5)<.3,'looked along, it shines, short of a mirror');
 // Patches: two turned layers of unlike size, each its average once a pixel covers too much ground.
 assert.match(surface,/float reach=max\(length\(vec2\(dot\(across,u_east\),dot\(across,u_north\)\)\)/);
 assert.match(surface,/noise\(mat2\(\.8,\.6,-\.6,\.8\)\*site\*\.112\)-\.5\)\*\(1\.-smoothstep\(1\.,3\.,reach\)\)/);
 assert.match(surface,/noise\(mat2\(\.28,-\.96,\.96,\.28\)\*site\*\.047\+vec2\(31\.7,11\.3\)\)-\.5\)\*\(1\.-smoothstep\(2\.4,7\.,reach\)\)/);
 assert.doesNotMatch(surface,/noise\(site\*\.112\)/,'one level layer shows its square lattice');
 // No torn edge: a wide ramp for the film, and the image leans with the broad layer only.
 assert.match(rain,/film=smoothstep\(\.2,\.8,/);
 assert.match(rain,/damp=normalize\(up\+\(cover-\.5\)\*\.026\*u_east\);/);
 assert.match(rain,/cityReflection\(ec,czm_viewRotation\*damp,1\.6,vis\)/);
 // Hills: slope bands wide enough that neighbouring terrain triangles do not show.
 assert.match(surface,/slope=smoothstep\(\.34,\.64,facing\)/);
 assert.match(rain,/level=smoothstep\(\.77,\.98,facing\)/);
 // The image on paving is drawn out and gone past 190 m, where its ray also stops.
 const march=src.slice(src.indexOf('vec3 cityReflection'),src.indexOf('float contactShade'));
 assert.match(march,/limit=rough>1\.\?190\.:2450\./);
 assert.match(march,/min\(limit,1\.47\*lo\+10\.\)/);
 assert.match(march,/if\(rough>1\.\)confidence\*=1\.-smoothstep\(45\.,190\.,hi\)/);
 assert.match(march,/if\(rough>1\.\)\{\s*vec2 wide=stepY\*2\.6;/);
 // Water keeps its own reflection: its roughness never passes 1.
 const wind=src.slice(src.indexOf('vec3 waterWind'),src.indexOf('vec3 riverNormal'));
 assert.match(wind,/rough=clamp\([^;]*,\.12,1\.\);/);
});

test('rain and snow vary in fall speed without frame-by-frame mesh rewrites',async()=>{
 const {RAIN_VERTEX}=await import('../../../visualization/web/precipitation_volume.js');
 assert.match(RAIN_VERTEX,/pos\.z-=rateOffset/);
 assert.match(RAIN_VERTEX,/speed=vec3\(.*rateOffset/);
 assert.match(RAIN_VERTEX,/speed=vec3\(.*\+flutter-u_particleEye/);
 assert.ok(RAIN_VERTEX.indexOf('if(activeAmount<.003)return;')>0);
 assert.ok(RAIN_VERTEX.indexOf('if(activeAmount<.003)return;')<RAIN_VERTEX.indexOf('if(flake>.5)'));
});

test('a nearby transparent surface stays in front of the sky and haze, including on buffer replacement',()=>{
 const {air,scene}=fixture();
 const fallback={},r={},a={},fresh={};
 scene.context={defaultTexture:fallback};
 scene._environmentState={useOIT:true};
 const layer={_translucentMRTSupport:true,_accumulationTexture:a,_revealageTexture:r};
 scene._view={oit:layer};
 air.apply({weather:'rain'});
 const u=air.stage.uniforms;
 assert.equal(u.u_frontMode(),1);
 assert.equal(u.u_frontColor(),a);
 assert.equal(u.u_frontWeight(),r);
 layer._accumulationTexture=fresh;
 assert.equal(u.u_frontColor(),fresh,'read at execution time after resize, never cache a foreign texture');
 layer._translucentMRTSupport=false;
 layer._translucentMultipassSupport=true;
 assert.equal(u.u_frontMode(),2);
 scene._environmentState.useOIT=false;
 assert.equal(u.u_frontMode(),0);
 assert.equal(u.u_frontColor(),fallback);
 delete scene._view;
 assert.equal(u.u_frontWeight(),fallback);
 assert.match(air.stage.fragmentShader,/airOpacity/);
 assert.match(air.stage.fragmentShader,/frontRadiance/);
 air.destroy();
});

test('the city air pass links off the draw path and keeps its old program through a quality change',()=>{
  const {air,C,scene,ticks,stages}=fixture();
  air.streets={stageUniforms:()=>({})};
  let ready=false;
  const shaders=[],releases=[],frames=[];
  scene.context={_gl:{getExtension:name=>name==='KHR_parallel_shader_compile'?{}:null},
    createViewportQuadCommand(source){
      const shaderProgram={source,destroy(){releases.push(this);}};
      shaders.push(shaderProgram);return {shaderProgram};
    }};
  C.ShaderSource=class {constructor(options){Object.assign(this,options);}};
  C.DrawCommand=class {};
  C.DrawCommand.prototype.aerodtParallelCompile={warm(gl,shader,frame){
    assert.equal(scene.context._gl,gl);assert.equal(shader,shaders.at(-1));frames.push(frame);return ready;
  }};
  scene.logarithmicDepthBuffer=true;scene.frameState={frameNumber:4};
  air.apply({style:'realistic',time:'night'},'high');
  assert.equal(shaders.length,1);assert.deepEqual(shaders[0].source.defines,['LOG_DEPTH']);
  assert.equal(stages.length,0);assert.equal(frames[0],4);
  air.apply({style:'realistic',time:'dawn',weather:'snow'},'high');
  assert.equal(shaders.length,1);
  scene.frameState.frameNumber++;ready=true;ticks[0]();
  assert.equal(stages.length,1);
  const first=stages[0];
  assert.equal(first.fragmentShader,shaders[0].source.sources[0]);
  assert.equal(releases.length,1,'only the preparation reference is relinquished');
  ready=false;air.apply({style:'realistic',quality:'low'});
  assert.equal(shaders.length,2);assert.equal(stages[0],first);
  air.apply({style:'realistic',quality:'high'});
  assert.equal(stages[0],first);assert.equal(releases.length,2,'a superseded request is dropped');
  air.apply({style:'realistic',quality:'low'});
  ready=true;ticks[0]();
  assert.notEqual(stages[0],first);assert.equal(stages.length,1);
  assert.match(stages[0].fragmentShader,/#define CLOUD_STEPS 0/);
  assert.equal(releases.length,3);
  ready=false;air.apply({style:'realistic',quality:'high'});air.destroy();
  assert.deepEqual(releases,shaders);assert.equal(stages.length,0);
});

const d3d='ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0)',lightSky=shader=>/CLOUD_STEPS 0/.test(shader.text);
// Every program of the sky that was asked for, and how often each is still held.
function skyPrograms({card=d3d,warm=()=>true}={}){
  const made=fixture(),{air,C,scene}=made,shaders=[];
  air.streets={stageUniforms:()=>({})};
  scene.context={_gl:{getExtension:name=>name==='KHR_parallel_shader_compile'||name==='WEBGL_debug_renderer_info'?{UNMASKED_RENDERER_WEBGL:1}:null,getParameter:()=>card},
    createViewportQuadCommand(source){
      const shaderProgram={text:source.sources[0],held:1,destroy(){this.held--;}};
      shaders.push(shaderProgram);return {shaderProgram};
    }};
  C.ShaderSource=class {constructor(options){Object.assign(this,options);}};
  C.DrawCommand=class {};
  C.DrawCommand.prototype.aerodtParallelCompile={warm:(gl,shader)=>warm(shader)};
  scene.frameState={frameNumber:4};
  return {...made,shaders};
}

test('the automatic quality links the light sky one level ahead, on Direct3D only',()=>{
  const skies=(card,...looks)=>{
    const {air,ticks,shaders}=skyPrograms({card}),steps=[];
    for(const [quality,tier] of looks){
      air.apply({style:'realistic',quality},tier);ticks[0]();
      steps.push(shaders.map(s=>lightSky(s)?'light':'full').join(' ')+`, kept ${shaders.filter(s=>s.held).length}`);
    }
    air.destroy();
    assert.ok(shaders.every(s=>s.held===0),'nothing is kept after the end');
    return steps;
  };
  // Balanced: the light one follows the full one, once. Falling behind draws it, and nothing is held any longer.
  assert.deepEqual(skies(d3d,['auto','medium'],['auto','medium'],['auto','low']),['full light, kept 1','full light, kept 1','full light light, kept 0']);
  assert.deepEqual(skies(d3d,['auto','high']),['full, kept 0'],'a display that is well ahead does not need it yet');
  assert.deepEqual(skies(d3d,['medium','medium']),['full, kept 0'],'a level that was chosen stays');
  assert.deepEqual(skies('Apple GPU',['auto','medium']),['full, kept 0']);
});

test('a light sky that fails to link stops nothing, and one in use is held until it has been drawn',()=>{
  const broken=skyPrograms({warm(shader){if(lightSky(shader))throw new Error('Program failed to link.');return true;}});
  broken.air.apply({style:'realistic',quality:'auto'},'medium');
  assert.doesNotThrow(()=>{for(let n=0;n<3;n++)broken.ticks[0]();},'the engine stops drawing for good when a frame throws');
  assert.deepEqual(broken.shaders.map(s=>s.held),[0,0],'nor is it asked for again in every frame');
  broken.air.destroy();
  const {air,C,ticks,stages,shaders}=skyPrograms();
  C.PostProcessStage=class extends C.PostProcessStage {ready=false;};   // until the engine has drawn with it
  air.apply({style:'realistic',quality:'auto'},'medium');ticks[0]();
  air.apply({style:'realistic',quality:'auto'},'low');ticks[0]();ticks[0]();
  assert.deepEqual(shaders.filter(lightSky).map(s=>s.held),[1,0],'a page that keeps no unused programs would lose it');
  stages[0].ready=true;ticks[0]();
  assert.ok(shaders.every(s=>s.held===0));
  air.destroy();
});

test('an unsupported driver keeps Cesium in charge of linking',()=>{
  const {air,C,scene,stages}=fixture();
  air.streets={stageUniforms:()=>({})};
  scene.context={_gl:{getExtension:()=>null},createViewportQuadCommand(){throw new Error('not available');}};
  C.ShaderSource=class {};
  C.DrawCommand=class {};
  C.DrawCommand.prototype.aerodtParallelCompile={warm(){throw new Error('no extension');}};
  air.apply({style:'realistic'},'medium');
  assert.equal(stages.length,1);
  air.destroy();
});

test('transparent blades, glass and rain stay above the replacement river and wet streets during a buffer swap',()=>{
 const {air,scene}=fixture();
 air.streets={stageUniforms:()=>({})};
 const a={},r={};
 scene.context={defaultTexture:{}};
 scene._environmentState={useOIT:true};
 scene._view={oit:{_translucentMultipassSupport:true,_accumulationTexture:a,_revealageTexture:r}};
 air.apply({time:'noon',weather:'snow',style:'realistic'},'balanced');
 const text=air.stage.fragmentShader,stage=air.stage.uniforms;
 assert.equal(stage.u_frontMode(),2);
 const main=text.slice(text.lastIndexOf('void main('));
 const before=main.indexOf('frontLayer('),after=main.indexOf('foreground.rgb+');
 assert.ok(before>=0&&before<main.indexOf('color=daylightCity('));
 assert.ok(after>main.indexOf('color=streetLighting('));
 assert.ok(after<main.indexOf('float luma='));
 assert.doesNotMatch(text,/airOpacity>\.006/,'the surface may erase a rotor even with zero haze');
 assert.match(text,/base\.rgb-foreground\.rgb/);
 assert.match(text,/clamp\(weight,1\.e-4,5\.e4\)/);
 a.isDestroyed=()=>true;
 assert.equal(stage.u_frontMode(),0);
 assert.equal(stage.u_frontWeight(),scene.context.defaultTexture);
 air.destroy();
});

test('a selected KP-2 carries its beam in the rig frame without spherical-earth precision loss or stale light',()=>{
  const C=engine();
  const scene={camera:{positionWC:{x:6223000.05,y:790.8,z:110.22}}};
  const air=new SceneAtmosphere(C,scene,{streets:{}});
  const rig={model:{ready:true,show:true,scale:2,modelMatrix:[0,1,0,0,-1,0,0,0,0,0,1,0,6223001.75,774.6,109.12,1]},
    gearSpec:{light:{on:'KP2A_gear_taxi_light_on'}},gear:{light:{on:true}}};
  const a=air.airframeLamps;
  a.update(rig,scene.camera,0);
  const {u_lampEye:eye,u_lampNose:nose,u_lampTop:top}=a.uniforms;
  assert.ok(Math.abs(eye().x-8.1)<1e-8);
  assert.ok(Math.abs(eye().y-.55)<1e-8);
  assert.ok(Math.abs(eye().z+.85)<1e-8);
  assert.equal(eye().w,1);
  assert.deepEqual([nose().x,nose().y,nose().z,nose().w],[0,1,0,1]);
  assert.deepEqual([top().x,top().y,top().z,top().w],[0,0,1,.5]);
  rig.gear.light.on=false;a.update(rig,scene.camera,0);
  assert.equal(nose().w,0);assert.equal(eye().w,1,'the position lights remain');
  rig.model.show=false;a.update(rig,scene.camera,0);assert.equal(eye().w,0);
  rig.model.show=true;rig.gearSpec={legs:[{piston:'KP2A_SKID_gear'}]};rig.gear.light.on=true;
  a.update(rig,scene.camera,0);assert.equal(eye().w,1);assert.equal(nose().w,0,'no wheel lamp on the skid');
  a.update(rig,scene.camera,1);assert.equal(eye().w,0);
  a.update(rig,scene.camera,0);
  a.update(null,scene.camera,0);assert.equal(eye().w,0);
  scene.camera.positionWC.x+=200;a.update(rig,scene.camera,0);assert.equal(eye().w,0);
  const shader=atmosphereShader({streets:true});
  assert.match(shader,/if\(u_lampEye.w>0\.\)/);
  assert.ok(shader.indexOf('color=applyAirframeLights')<shader.indexOf('color=foreground.rgb'));
  assert.doesNotMatch(atmosphereShader({streets:false}),/uniform vec4 u_lampEye/);
});

test('wet pad spray follows four independent KP-2 shafts and the displayed deck, never an aircraft at altitude',async()=>{
  const {RotorSpray}=await import('../../../visualization/web/rotor_spray.js');
  const C=engine(),transform=(x,y,z)=>[1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1];
  const point=(m,p,r,w)=>{
    const {x,y,z}=p;
    r.x=m[0]*x+m[4]*y+m[8]*z+m[12]*w;
    r.y=m[1]*x+m[5]*y+m[9]*z+m[13]*w;
    r.z=m[2]*x+m[6]*y+m[10]*z+m[14]*w;
    return r;
  };
  C.Matrix4.getTranslation=(m,p)=>Object.assign(p,{x:m[12],y:m[13],z:m[14]});
  C.Matrix4.multiplyByPoint=(m,p,r)=>point(m,p,r,1);
  C.Matrix4.multiplyByPointAsVector=(m,p,r)=>point(m,p,r,0);
  const root=6234421,centre=transform(root,20,12);
  const nodes={Flight_ground_datum:transform(.5,1,0),KP2_front_L:transform(1,.4,-2),KP2_front_R:transform(1,.4,2),
    a:transform(.25,0,0),b:transform(.25,0,0),c:transform(-2,.45,-2),d:transform(-2,.45,2)};
  const weights={x:1,y:.56,z:.9,w:0};
  const model={ready:true,show:true,scale:2,modelMatrix:centre,customShader:{uniforms:{u_rotorExposure:{value:weights}}},
    getNode:name=>nodes[name]?{matrix:nodes[name]}:undefined};
  const rig={model,rotors:{legacy:{spinning:['a','b','c','d'].map((name,exposure_channel)=>({name,exposure_channel}))}}};
  const decks=new Map([['a',{deck:{show:true,ready:true},painted:{width_m:90,depth_m:70,origin_m:[-45,-35]},
    turn:{cos:1,sin:0},worldToDeck:transform(-root,-20,-12)}]]);
  const spray=new RotorSpray(C);
  const {u_washFL:fl,u_washFR:fr,u_washRL:rl,u_washRR:rr}=spray.uniforms;
  const eye=new V3(root+8,19,17),east=new V3(1,0,0),north=new V3(0,1,0);
  const update=()=>spray.update(rig,decks,eye,east,north);
  const silent=()=>assert.equal(fl.w+fr.w+rl.w+rr.w,0);
  update();
  assert.ok(fl.w>fr.w&&fr.w>0&&rl.w>.9&&rr.w===0);
  assert.deepEqual([fl.x,fl.y,fl.z],[-4.5,5,-5],'real parent and root frame, camera relative in double precision');
  assert.deepEqual([rl.x,rl.y,rl.z],[-11,5,-5]);
  weights.w=1;centre[14]+=4;update();
  assert.ok(fl.w>0&&fl.w<.9&&rr.w>0&&fl.z===-5,'spray stays on the deck as the aircraft climbs');
  centre[14]+=9;update();silent();
  centre[14]=12;nodes.KP2_front_L[4]=1;nodes.KP2_front_L[5]=0;update();
  assert.equal(fl.w,0);assert.ok(rl.w>0,'one tilted rotor does not blank the whole effect');
  centre[12]+=67;update();silent();
  centre[12]=root;decks.get('a').deck.show=false;update();silent();
  decks.get('a').deck.show=true;model.show=false;update();silent();
  model.show=true;model.customShader=null;update();silent();
  spray.update(null,null,eye,east,north);silent();
});

test('spray uses spare 16-bit indices, leaves all falling drops unchanged and wraps on the weather clock',async()=>{
 const {precipitationMesh,RAIN_VERTEX}=await import('../../../visualization/web/precipitation_volume.js');
 const p={x:-1,y:1,z:3};
 const dry=precipitationMesh(p,15360),wet=precipitationMesh(p,15360,1008);
 assert.equal(wet.indices.at(-1),65471);
 assert.deepEqual(wet.seeds.subarray(0,dry.seeds.length),dry.seeds);
 assert.ok(wet.seeds[dry.seeds.length]>=1);
 assert.throws(()=>precipitationMesh(p,15360,1024),RangeError);
 assert.throws(()=>precipitationMesh(p,20,-1),RangeError);
 assert.match(RAIN_VERTEX,/u_washFL/);
 assert.match(RAIN_VERTEX,/sprayMotion/);
});

test('spray and airborne precipitation catch the active gear beam only, with unlit haze kept dark at night',async()=>{
 const {RotorSpray}=await import('../../../visualization/web/rotor_spray.js');
 const {RAIN_VERTEX,RAIN_FRAGMENT}=await import('../../../visualization/web/precipitation_volume.js');
 const spray=new RotorSpray(engine());
 const {u_sprayEye:eye,u_sprayNose:nose,u_sprayTop:top}=spray.uniforms;
 const lamps={eye:{x:1,y:2,z:3,w:.82},nose:{x:0,y:1,z:0,w:1},top:{x:1,y:0,z:0,w:.54},bank:{z:.6}};
 spray.light(lamps);
 assert.deepEqual([eye.x,eye.w,nose.y,nose.w,top.x,top.w],[1,.82,1,.6,1,.54]);
 lamps.nose.w=0;spray.light(lamps);assert.equal(eye.w,0);
 lamps.nose.w=1;spray.light(null);assert.equal(eye.w,0);
 assert.match(RAIN_VERTEX,/precipitationBeam\(pos/);
 assert.match(RAIN_FRAGMENT,/v_beam/);
 assert.match(RAIN_FRAGMENT,/u_particleLight\.y/);
});

test('operations grades photo tiles without touching labels, satellite clouds or base line maps',()=>{
  const {air,layers,scene,advance,ticks}=fixture();
  air.streets={stageUniforms:()=>({})};
  layers[0].aerodtRole='world_imagery';
  Object.assign(layers[3],{aerodtRole:'vworld',aerodtPhoto:false});
  const photo={aerodtRole:'vworld',aerodtPhoto:true};
  layers.push(photo);
  const sample=layer=>Object.fromEntries(['brightness','contrast','saturation','gamma'].map(k=>[k,layer[k]]));
  const labels=sample(layers[1]),cloud=sample(layers[2]);
  let program;
  for(const [time,weather] of [['noon','clear'],['sunset','fair'],['night','rain'],['morning','snow']]){
    const p=air.apply({style:'realistic',time,weather,quality:'medium'});
    program??=air.stage;assert.equal(program,air.stage);
    assert.deepEqual(sample(layers[0]),p.photo);
    assert.deepEqual(sample(photo),p.photo);
    assert.deepEqual(sample(layers[1]),labels);assert.deepEqual(sample(layers[2]),cloud);
    assert.deepEqual(sample(layers[3]),{brightness:1,contrast:1,saturation:1,gamma:1});
  }
  scene.mode=2;advance(501);ticks[0]();
  assert.deepEqual(sample(photo),air.parameters.imagery);
  scene.mode=3;advance(501);ticks[0]();assert.deepEqual(sample(photo),air.parameters.photo);
  air.destroy();
});

test('the river receives station wind, one shared depth survey, night key and a bounded reflected ray',()=>{
 const src=atmosphereShader({streets:true});
 assert.match(src,/u_climate.zw/);
 assert.match(src,/bankCoverage\(/);
 assert.match(src,/riverMetres\(/);
 assert.match(src,/riverLight\(/);
 assert.match(src,/nightKey\(\)/);
 const march=src.slice(src.indexOf('vec3 cityReflection'),src.indexOf('float contactShade'));
 assert.match(march,/i<20/);
 assert.doesNotMatch(march,/i<26/);
 assert.equal((src.match(/waterAt\(ec,altitude,ground\)/g)??[]).length,1);
 assert.doesNotMatch(atmosphereShader(),/u_bankDistances/);
});

test('a sub-metre terrain seam cannot punch a hole in the middle of the river at noon or night',()=>{
  const src=atmosphereShader({streets:true});
  // In the 300 m Han view adjacent depth texels at +.01 and +.40 m
  // yield a normal steeper than a wall across the entire 2x2 quad.
  const scan=src.slice(src.indexOf('waterAt(vec3'),src.indexOf('bool litCell'));
  assert.match(scan,/abs\(above\)/,'compare with the surveyed level, not ellipsoid zero');
  assert.ok(scan.indexOf('floatingPhoto(photo')<scan.indexOf('float levelWater='));
  assert.match(scan,/levelWater=.*channel\.x.*channel\.y.*channel\.z/,
    'only near-level, fully wet interior pixels can override slope rejection');
  assert.match(src,/wet\*=max\(survey\.w,smoothstep\(\.7,\.96,slope\)\)/);
  assert.match(src,/deck=max\(deck,survey\.w\)/);
  assert.equal((src.match(/textureLod\(u_bankDistances,/g)??[]).length,1);
});

// Found live 2026-12-17 (runs/20261217-night-rain-deck): on a wet night, seen from a standing eye or a camera on
// the airframe, the far deck wore a pale mirror of its railing, masts and the lit fronts beyond. It was the
// picture itself added at 1.65 times its light, and it began where the deck's own film hands over (18 to 54 m
// from the eye), so it travelled over the deck as the camera did.
test('at night wet paving takes no image of the picture: a lamp shines on it from where the lamp stands',()=>{
 const src=atmosphereShader({streets:true});
 const surface=src.slice(src.indexOf('vec3 citySurface'),src.indexOf('vec3 daylightCity'));
 const rain=surface.slice(surface.indexOf('if(rain>.01)'),surface.indexOf('if(u_weather.w>0.)'));
 assert.match(rain,/float bright=smoothstep\(0\.,\.35,u_sun\.z\);/,'the image comes in with the daylight');
 assert.match(rain,/if\(bright>0\.&&d<675\.&&lobe>\.03\)\{/,'and no ray is marched for it at night');
 assert.match(rain,/sky=mix\(sky,mirror,vis\*weight\*bright\);/);
 assert.doesNotMatch(rain,/sky\+=mirror|mirror\*weight\*1\.65/);
 // The presets' days are untouched: a sunset is already full daylight for this ramp.
 const ramp=daylight=>{const t=Math.max(0,Math.min(1,daylight/.35));return t*t*(3-2*t);};
 assert.equal(ramp(.94),1);assert.equal(ramp(0),0);
 // What a lamp does to wet ground is still drawn, from the lamp fields: the streets' and the decks'.
 const streets=src.slice(src.indexOf('vec3 streetLighting'),src.indexOf('vec3 cityGlow'));
 assert.match(streets,/if\(u_weather\.z>0\.&&ground> -999\.&&span<940\.&&dz< -1\.\)\{/);
 assert.match(src,/vec3 apronSheen\(vec3 p,float wet,vec4 observer,vec4 axis,float slot\)\{/);
 assert.match(src,/uniform vec4 u_apronMasts\[48\];/);
});

test('a second eye on the same scene is placed without a frame going by, and the first is put back',()=>{
 // The cockpit's camera view draws the map's scene once more from a lens with the scene's listeners silenced
 // (shared_view_camera.js). The rain stood round the operator's eye in that picture; it is now placed for the lens.
 const {scene,air}=fixture({height:400});
 air.bindView();
 air.apply({style:'realistic',time:'night',weather:'rain'},'medium');
 const v=air.values,home={...scene.camera.positionCartographic};
 const own={x:v.view.x,y:v.view.y,seconds:v.view.z,east:{...v.east}};
 const placed=[],measured=[];
 air.precipitation.place=(p,values,height,visible)=>{placed.push({height,visible,x:values.view.x,rain:p.precipitation.rain});return true;};
 air.precipitation.update=()=>{measured.push(1);};
 // The lens: about 6 m east of the seat and 30 m above it.
 scene.camera.positionCartographic={longitude:home.longitude+1e-6,latitude:home.latitude,height:430};
 air.bindView();
 assert.ok(Math.abs(v.view.x-own.x-1e-6*6371000*Math.cos(home.latitude))<1e-6,'its own place on the cloud sheet and the wet ground\'s patches');
 assert.deepEqual(placed.at(-1),{height:430,visible:true,x:v.view.x,rain:placed.at(-1).rain});
 assert.ok(placed.at(-1).rain>0);
 assert.equal(measured.length,0,'the rain is placed; how the eye moves is not measured from the jump');
 assert.equal(v.view.z,own.seconds,'no time goes by for it');
 assert.equal(v.view.w,1);
 scene.camera.positionCartographic=home;
 air.bindView();
 assert.equal(v.view.x,own.x);assert.equal(v.view.y,own.y);assert.deepEqual({...v.east},own.east);
 assert.equal(placed.at(-1).height,400);
 // From orbit there is no air to draw and none is placed as if there were.
 scene.camera.positionCartographic={...home,height:200000};
 air.bindView();
 assert.equal(v.view.w,0);assert.equal(placed.at(-1).visible,false);
 air.destroy();
});

test('rain placed round a second eye keeps the speed the first eye measured',async()=>{
 const {PrecipitationVolume}=await import('../../../visualization/web/precipitation_volume.js');
 class V{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}
   static clone(v,r=new V()){r.x=v.x;r.y=v.y;r.z=v.z;return r;}
   static subtract(a,b,r){r.x=a.x-b.x;r.y=a.y-b.y;r.z=a.z-b.z;return r;}}
 const given=class{constructor(options){Object.assign(this,options);}};
 const C={Cartesian3:V,Cartesian4:V,Matrix4:{fromTranslation:(t,m)=>{m.at={x:t.x,y:t.y,z:t.z};return m;}},
   GeometryAttribute:given,ComponentDatatype:{DOUBLE:1,FLOAT:2,BYTE:3},Geometry:given,PrimitiveType:{TRIANGLES:4},
   BoundingSphere:class{constructor(centre,radius){Object.assign(this,{centre,radius});}},
   Appearance:Object.assign(class extends given{},{getDefaultRenderState:()=>({})}),GeometryInstance:given,
   Primitive:class extends given{constructor(options){super(options);this.modelMatrix={};this.show=true;}}};
 const added=[],camera={positionWC:new V(100,0,0)};
 const rain=new PrecipitationVolume(C,{camera,primitives:{add:p=>{added.push(p);return p;},remove(){}}},64);
 const p={precipitation:{rain:.64,snow:0,wind:[-2,1]},cloud:{base:930},tones:{daylight:0}};
 const v={view:{x:0,y:0,z:10},weather:{x:0,y:0},east:new V(1,0,0),north:new V(0,1,0)};
 // The operator's eye flies east at 40 m/s, a frame every tenth of a second.
 const fly=k=>{v.view.x=4*k;v.view.z=10+.1*k;camera.positionWC=new V(100+4*k,0,0);rain.update(p,v,300,true);};
 for(let k=0;k<12;k++)fly(k);
 const motion=rain.uniforms.u_particleEye,flown=motion.x;
 assert.ok(flown>39&&flown<=40,`the streaks lean with the flight (${flown})`);
 // The lens, 25 m ahead and 18 m up, in the same frame: placed, not flown to.
 const seat={x:v.view.x,eye:camera.positionWC};
 v.view.x=seat.x+25;camera.positionWC=new V(seat.eye.x+25,0,18);
 assert.equal(rain.place(p,v,318,true),true);
 assert.equal(added.length,1);
 assert.equal(added[0].modelMatrix.at.x,seat.eye.x+25-100,'the volume stands round the lens');
 assert.equal(added[0].modelMatrix.at.z,18);
 assert.equal(motion.x,flown);
 v.view.x=seat.x;camera.positionWC=seat.eye;
 rain.place(p,v,300,true);
 assert.equal(added[0].modelMatrix.at.x,seat.eye.x-100,'and round the operator again');
 fly(12);
 assert.ok(Math.abs(motion.x-40)<1,'the jump between the two eyes was never taken for speed');
 // An update from the lens would have been: the next frame starts from rest.
 v.view.x=seat.x+29;camera.positionWC=new V(seat.eye.x+29,0,18);rain.update(p,v,318,true);
 assert.equal(motion.x,0);
 // No rain, or an eye above the cloud: nothing to draw, and place says so.
 assert.equal(rain.place({...p,precipitation:{rain:0,snow:0,wind:[0,0]}},v,300,true),false);
 assert.equal(added[0].show,false);
 assert.equal(rain.place(p,v,300,false),false);
});

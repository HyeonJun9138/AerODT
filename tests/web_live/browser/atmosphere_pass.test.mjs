import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ATMOSPHERE_FADE_HEIGHTS,ATMOSPHERE_SHADER,ATMOSPHERE_STAGE,SceneAtmosphere,atmosphereFade,atmosphereShader,groundDepthTexture} from '../../../visualization/web/atmosphere_pass.js';
import {SCENE_WEATHER} from '../../../visualization/web/scene_look.js';
import {DISSOLVE_S} from '../../../visualization/web/weather_change.js';
import {CockpitEnvironment} from '../../../visualization/web/cockpit_environment.js';
import {PHOTO_SHADE_GLSL} from '../../../visualization/web/building_streaming.js';
import {SCENE_QUALITY,SCENE_TIMES} from '../../../visualization/web/scene_look.js';
import {NightRoads} from '../../../visualization/web/night_roads.js';
import {WATER_SURFACE_GLSL} from '../../../visualization/web/water_surface.js';
import {FOG_IN_BANKS} from '../../../visualization/web/weather_change.js';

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

test('the program reads the frame depth, marches nothing itself and is handed every uniform it declares',()=>{
  for(const needed of ['uniform sampler2D colorTexture','uniform sampler2D depthTexture','czm_windowToEyeCoordinates(gl_FragCoord.xy,seenAt)',
    'czm_eyeHeight','czm_inverseViewRotation','out_FragColor'])assert.ok(ATMOSPHERE_SHADER.includes(needed),needed);
  assert.doesNotMatch(ATMOSPHERE_SHADER,/texture2D|gl_FragColor|varying /,'written for the engine\'s GLSL 3 stages');
  // The clouds are painted beforehand (sky_dome.js): a pixel of sky looks them up, whatever the grade of machine.
  const shader=atmosphereShader();
  assert.match(shader,/uniform sampler2D u_skyDome;/);
  assert.match(shader,/vec4 seen=domeClouds\(way,h0,false\);/);
  assert.doesNotMatch(shader,/CLOUD_STEPS|CLOUD_SHADOWS|for\(int i=0;i<int\(/,'no marching and no variant of it in the picture');
  // Every uniform the stage is handed is declared, and nothing is declared that is not handed over.
  const {air,stages}=fixture();air.apply({style:'realistic'},'medium');
  const declared=[...shader.matchAll(/^uniform \w+ (u_\w+);/gm)].map(match=>match[1]).sort();
  assert.deepEqual(Object.keys(stages[0].uniforms).sort(),declared);
});

// Direct3D (every Windows browser, through ANGLE) has to run a branch or a loop for all pixels
// when a derivative is taken inside it, and texture() takes one to choose its level. One such
// call below `if(solid)` made the whole picture pay for river reflections, wet paving and lamps.
test('a pixel pays only for the branches it enters: derivatives and plain texture() stand above the first of them',()=>{
  for(const options of [{streets:true},{streets:true,groundDepth:true},{},{groundDepth:true}]){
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
  // The light comes down from where the sun stands: in the south and high at noon.
  const up=V3.normalize(V3.fromRadians(scene.camera.positionCartographic.longitude,scene.camera.positionCartographic.latitude,0),new V3());
  assert.ok(Math.abs(-V3.dot(scene.light.direction,up)-Math.sin(SCENE_TIMES.noon.elevation*Math.PI/180))<1e-6);
  assert.ok(Math.abs(V3.dot(stages[0].uniforms.u_sunDirection(),up)-Math.sin(SCENE_TIMES.noon.elevation*Math.PI/180))<1e-6);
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
  scene.camera.positionCartographic.height=600000;ticks[0]();
  assert.ok(air.stage.uniforms.u_view().w>0&&air.stage.uniforms.u_view().w<1,'and it comes and goes gradually between');
});

test('the cloud sheet stays registered to the ground along a city flight, including across 37.72 degrees',()=>{
  const {air,scene,ticks,C,advance}=fixture();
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
  assert.deepEqual({...air.stage.uniforms.u_sunDirection()},noon,'a time change starts from the sun there is');
  advance(500*DISSOLVE_S);ticks[0]();const between={...air.stage.uniforms.u_sunDirection()};
  assert.notDeepEqual(between,noon,'and turns it');
  advance(1000*DISSOLVE_S);ticks[0]();
  assert.notDeepEqual({...air.stage.uniforms.u_sunDirection()},between,'the whole way');
  computed=0;ticks[0]();assert.equal(computed,0,'and then rests');
  north(37.74);
  assert.ok(computed>=1,'the next movement updates the tangent frame');
});

test('every time, weather and grade of machine shares one program',()=>{
  const {stages,air,advance,ticks}=fixture();
  air.apply({style:'realistic',time:'noon',weather:'fair'},'medium');
  const stage=stages[0];
  for(const time of ['sunset','night','morning'])for(const weather of ['haze','rain','clear'])for(const quality of ['high','low','medium','auto']){
    air.apply({style:'realistic',time,weather,quality},'high');ticks[0]();
    assert.equal(stages[0],stage,'the same compiled stage');assert.equal(stages.length,1);
  }
});

test('a new time or weather is dissolved into: no number of the picture jumps',()=>{
  const {stages,air,scene,advance,ticks}=fixture();
  air.apply({style:'realistic',time:'noon',weather:'clear'},'medium');
  const u=stages[0].uniforms,read=()=>({haze:u.u_haze().x,rain:u.u_weather().z,daylight:u.u_sun().z,light:scene.light.intensity,contrast:u.u_grade().x});
  const clear=read();
  assert.ok(Math.abs(clear.haze-3.912/160000)<1e-12,'the first look stands at once');
  air.apply({style:'realistic',time:'sunset',weather:'rain'},'medium');
  assert.deepEqual(read(),clear,'the picture of the moment stays');
  let before=clear;const seen=[];
  for(let t=0;t<1000*DISSOLVE_S+200;t+=33){
    advance(33);ticks[0]();const now=read();
    assert.ok(Math.abs(now.haze-before.haze)<.04*air.parameters.haze.extinction&&Math.abs(now.rain-before.rain)<.05&&Math.abs(now.light-before.light)<.06);
    seen.push(before=now);
  }
  assert.ok(Math.abs(before.haze-air.parameters.haze.extinction)<1e-12);
  assert.equal(before.rain,air.parameters.precipitation.rain);assert.equal(before.light,air.parameters.light.intensity);
  const middle=seen[Math.round(500*DISSOLVE_S/33)-1];
  assert.ok(middle.rain>.4*before.rain&&middle.rain<.65*before.rain&&middle.haze<.65*before.haze,'the air closes as the rain comes');
  // Asked again on the way it goes on from where it is.
  air.apply({style:'realistic',time:'noon',weather:'clear'},'medium');advance(400);ticks[0]();const half=read();
  air.apply({style:'realistic',time:'noon',weather:'fair'},'medium');
  assert.deepEqual(read(),half);
});

test('on a map that draws its marks over the hills the haze also reads the ground the globe kept',()=>{
  // With the engine's depthTestAgainstTerrain off, the frame's depth is cleared after the ground and
  // holds a plane through the horizon instead. Read alone, the ground sat at that plane and the hills
  // past the horizon read as open sky: an unhazed dark band along it (2026-11-20).
  assert.doesNotMatch(atmosphereShader(),/#define GROUND_DEPTH/,'a map whose ground is in the frame\'s depth reads that alone');
  assert.match(atmosphereShader({groundDepth:true}),/^#define GROUND_DEPTH\n/);
  const from=ATMOSPHERE_SHADER.indexOf('#ifdef GROUND_DEPTH'),block=ATMOSPHERE_SHADER.slice(from,ATMOSPHERE_SHADER.indexOf('#endif',from));
  assert.ok(from>0&&block.includes('czm_unpackDepth(texture(u_groundDepth,v_textureCoordinates))'),'the copy the globe keeps of its depth');
  assert.doesNotMatch(ATMOSPHERE_SHADER,/czm_globeDepthTexture/,'never the engine\'s own uniform, undefined on a frame that drew nothing');
  assert.match(block,/if\(kept>0\.0\)seenAt=min\(seenAt,kept\);/,'the nearer of the two is what is seen');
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
    scene.camera.positionCartographic.height=1200000;ticks[0]();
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

test('visibility and exposure are the look\'s, whatever the grade of machine',()=>{
 const {air}=fixture();
 for(const quality of ['high','low','medium','auto']){
   const p=air.apply({style:'realistic',time:'sunset',weather:'fog',quality},'medium');
   assert.equal(air.stage.uniforms.u_haze().x,3.912/SCENE_WEATHER.fog.visibility*(1-FOG_IN_BANKS));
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
    assert.equal(first.uniforms.u_haze().x,3.912/SCENE_WEATHER.fog.visibility*(1-FOG_IN_BANKS));
 }
 assert.equal(scene.light.intensity,air.parameters.light.intensity);
 assert.match(first.fragmentShader,/smoothstep\(120\.0, ?520\.0, ?d\)/);
 assert.match(first.fragmentShader,/czm_windowToEyeCoordinates\(gl_FragCoord.xy, ?nearestDepth\)/);
 assert.match(first.fragmentShader,/color=softenDistance\(color,d\);/);
 assert.match(first.fragmentShader,/textureLod\(u_frontSolid,at,0\.\)/,'neighbours come from the city below route graphics');
 assert.match(first.fragmentShader,/smoothstep\(100\.0,150\.0,/,'no outline drawn into the followed aircraft');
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
 const low=3.912/SCENE_WEATHER.fog.visibility*(1-FOG_IN_BANKS),high=stage.uniforms.u_haze().x;
 assert.ok(high>0&&high<low*.2,'from far above the fog lies in the valleys and not over the map');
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
 assert.match(shader,/if\(wet<\.004/);
 assert.match(shader,/waterAt\(ec,delta,altitude,d,photo,ground\)/);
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

test('day and night share one water, drawn once, filtered to the pixel, without tinting a second bridge on the aerial photo',()=>{
  const shader=atmosphereShader({streets:true}),water=WATER_SURFACE_GLSL;
  assert.ok(shader.indexOf('float noise(')<shader.indexOf('void waterMotion('));
  assert.ok(shader.indexOf('vec4 detailAt(')<shader.indexOf('void waterMotion('));
  assert.equal((shader.match(/=openWater\(/g)??[]).length,1);
  // Every wave a pixel cannot show goes to the roughness instead of flickering.
  assert.equal((water.match(/waveKept\([\d.]+,pixel\)/g)??[]).length,3);
  assert.match(water,/energy\*\(1\.-drawn\)/);
  // The photographed deck used to be stamped at each depth step on
  // the water below it. Use the same wet mask before any contact taps.
  assert.match(shader,/contactShade\(ec,d,slopeAxis,wet\)/);
  const contact=shader.slice(shader.indexOf('float contactShade'),shader.indexOf('vec3 citySurface'));
  assert.match(contact,/direct=\(1\.-wet\)\*/);
  assert.ok(contact.includes('textureLod(depthTexture')&&contact.indexOf('if(direct<=')<contact.indexOf('textureLod(depthTexture'));
  const open=water.slice(water.indexOf('vec3 openWater('));
  assert.match(open,/waterFresnel\(/);
  assert.equal((open.match(/waterMirror\(/g)??[]).length,1);
  assert.match(shader,/waterFade/);
  assert.doesNotMatch(atmosphereShader(),/vec3 openWater\(|void waterMotion\(|vec3 daylightCity\(/);
});

test('twilight retains sun reflections under the first lamps, without marching another water ray',()=>{
 const text=atmosphereShader({streets:true});
 const water=text.indexOf('color=openWater('),sunlit=text.indexOf('color=daylightCity('),lamps=text.indexOf('color=streetLighting(');
 assert.ok(water>0&&water<sunlit&&sunlit<lamps,'the water first, with the sun or the moon in it, then the lamps on it');
 const lit=text.slice(text.indexOf('vec3 streetLighting('),text.indexOf('void main('));
 assert.doesNotMatch(lit,/waterMirror|waterMotion/,'the lamps use the waves already drawn');
 assert.match(lit,/waterWaves/);
 assert.match(WATER_SURFACE_GLSL,/moon\?nightKey\(\):u_sunDirection/);
 assert.match(WATER_SURFACE_GLSL,/glint/);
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
  const wet=weather().z;
  const settle=()=>{advance(1000*DISSOLVE_S);ticks[0]();advance(1000*DISSOLVE_S);ticks[0]();};
  air.apply({weather:'snow'});
  assert.equal(stage,air.stage);
  // The next weather comes in while this one goes, within two seconds, and never in one step.
  assert.ok(weather().z===wet&&!weather().w);
  advance(500*DISSOLVE_S);ticks[0]();
  assert.ok(weather().w>.05&&weather().z>.05&&weather().z<wet,'half way there is some of both');
  advance(500*DISSOLVE_S);ticks[0]();
  assert.ok(weather().w>0&&!weather().z);
  air.apply({weather:'clear'});settle();
  assert.equal(weather().w+weather().z,0);
  assert.ok(!air.precipitation?.primitive?.show);
  air.destroy();
  assert.equal(scene.aerodtAtmosphere,null);
});
test('the falling drops are bounded and always the same, and are hidden by what stands before them in the picture',async()=>{
  const {precipitationSeeds,RAIN_VERTEX,RAIN_FRAGMENT}=await import('../../../visualization/web/precipitation_volume.js');
  const a=precipitationSeeds(100),b=precipitationSeeds(100);
  assert.equal(a.length,400);
  assert.deepEqual(a,b);
  for(let i=0;i<100;i++){
    assert.ok(a[4*i]>=0&&a[4*i]<1&&a[4*i+1]>=0&&a[4*i+1]<3,'a place in one of three boxes');
    assert.ok(a[4*i+2]<1&&a[4*i+3]<1);
  }
  assert.throws(()=>precipitationSeeds(32769),RangeError);
  assert.match(RAIN_VERTEX,/czm_viewRotation/);
  assert.match(RAIN_VERTEX,/czm_projection/);
  // Drawn after the air and the grade there is no depth buffer: the picture's own depth is read instead.
  assert.match(RAIN_FRAGMENT,/textureLod\(u_sceneDepth,/);
  assert.match(RAIN_FRAGMENT,/a\*=clamp\(openBehind\(\)\*through\*4\.,0\.,1\.\);\s*if\(a<\.005\)discard;/);
  // Nothing falls nearer than the glass and frames of a cockpit.
  assert.match(RAIN_VERTEX,/smoothstep\(mix\(2\.4,1\.65,flake\),/);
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
 const rain=surface.slice(surface.indexOf('if(rain>.01&&'),surface.indexOf('if(u_weather.w>0.&&'));
 // The far ground meets the deck's own film at 18 to 54 m: one law for both.
 const deck=readFileSync(new URL('../../../visualization/web/vertiport_pilot_detail.js',import.meta.url),'utf8');
 assert.match(deck,/\.035\+\(\.28\+\.25\*film\)\*edge\+\.085\*film/);
 assert.match(deck,/edge=pow\(1\.-clamp\(dot\(up,view\),0\.,1\.\),3\.\)/);
 assert.match(rain,/away=1\.-clamp\(-dz\/d,0\.,1\.\)/);
 assert.match(rain,/lobe=rain\*even\*\(\.28\+\.25\*film\)\*away\*away\*away/);
 assert.match(rain,/shine=lobe\+rain\*even\*\(\.035\+\.085\*film\)/);
 assert.doesNotMatch(rain,/grazing/,'the old law gave a third of the picture to the sky at 20 degrees');
 // Share of the sky in moderate rain (12 mm/h) on an average patch, by how far below level the look is.
 const share=degrees=>{const away=1-Math.sin(degrees*Math.PI/180);return .643*((.28+.25*.5)*away**3+.035+.085*.5);};
 assert.ok(share(30)<.09&&share(20)<.13,'looked down on, wet ground is damp');
 assert.ok(share(5)>.2&&share(5)<.3,'looked along, it shines, short of a mirror');
 // Patches: two turned layers of unlike size, each its average once a pixel covers too much ground.
 assert.match(surface,/float reach=max\(length\(vec2\(dot\(across,u_east\),dot\(across,u_north\)\)\)/);
 assert.match(surface,/detailAt\(mat2\(\.8,\.6,-\.6,\.8\)\*site,230\.,reach\)/);   // turned, and with the average where a pixel covers more than a cell
 assert.match(surface,/detailAt\(mat2\(\.28,-\.96,\.96,\.28\)\*site,31\.,reach\)/);
 assert.doesNotMatch(surface,/noise\(site\*\.112\)/,'one level layer shows its square lattice');
 // No torn edge: a wide ramp for the film, and the image leans with the broad layer only.
 assert.match(rain,/film=smoothstep\(\.1,\.9,mix\(\.5,cover,/);
 assert.match(rain,/damp=normalize\(up\+\(cover-\.5\)\*\.026\*u_east\);/);
 assert.match(rain,/cityReflection\(ec,czm_viewRotation\*damp,1\.6,vis\)/);
 // Hills: slope bands wide enough that neighbouring terrain triangles do not show.
 assert.match(surface,/slope=smoothstep\(\.34,\.64,facing\)/);
 assert.match(rain,/even=smoothstep\(\.77,\.98,facing\)/);
 // The image on paving is drawn out and gone past 190 m, where its ray also stops.
 const march=src.slice(src.indexOf('vec3 cityReflection'),src.indexOf('float contactShade'));
 assert.match(march,/limit=190\./);
 assert.match(march,/min\(limit,1\.47\*lo\+10\.\)/);
 assert.match(march,/confidence\*=1\.-smoothstep\(45\.,190\.,hi\)/);
 assert.match(march,/vec2 wide=stepY\*2\.6;/);
 // Water has a mirror of its own, never this one.
 assert.doesNotMatch(WATER_SURFACE_GLSL,/cityReflection/);
});

test('rain and snow vary in fall speed without frame-by-frame mesh rewrites',async()=>{
 const {RAIN_VERTEX}=await import('../../../visualization/web/precipitation_volume.js');
 assert.match(RAIN_VERTEX,/pos\.z-=rateOffset/);
 assert.match(RAIN_VERTEX,/speed=vec3\(.*rateOffset/);
 assert.match(RAIN_VERTEX,/speed=vec3\(.*\+flutter-vec3\(u_particleEye\.xy,mix\(u_particleEye\.z,u_particleEye\.w,flake\)\)/);
 // Rotor spray has a separate flake branch before main. Invisible falling
 // particles must still exit before the flutter and spin in main.
 const falling=RAIN_VERTEX.slice(RAIN_VERTEX.indexOf('void main()'));
 const gate=falling.indexOf('if(activeAmount<.003)return;');
 assert.ok(gate>0&&gate<falling.indexOf('if(flake>.5)')&&gate<falling.indexOf('float spin='));
});

test('a nearby transparent surface stays in front of the sky and haze, including on buffer replacement',()=>{
 const {air,scene}=fixture();
 const fallback={},r={},a={},solid={},fresh={};
 scene.context={defaultTexture:fallback};
 scene._environmentState={useOIT:true};
 const layer={_translucentMRTSupport:true,_accumulationTexture:a,_revealageTexture:r,_opaqueTexture:solid};
 scene._view={oit:layer};
 air.apply({weather:'rain'});
 const u=air.stage.uniforms;
 assert.equal(u.u_frontMode(),1);
 assert.equal(u.u_frontColor(),a);
 assert.equal(u.u_frontWeight(),r);
 assert.equal(u.u_frontSolid(),solid);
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
 assert.match(air.stage.fragmentShader,/taken=opticalDepth\(h0,h1,d\)\*airTaken/);
 assert.match(air.stage.fragmentShader,/frontRadiance/);
 air.destroy();
});

test('a pixel shared by a roof edge or a wire and the sky gets its share of each, with and without the compositor',()=>{
 const {air,scene}=fixture();
 air.streets={stageUniforms:()=>({})};
 scene.context={defaultTexture:{}};
 air.apply({time:'noon',weather:'clear',style:'realistic'},'balanced');
 const text=air.stage.fragmentShader,main=text.slice(text.lastIndexOf('void main('));
 // The compositor's own answer says 1 for whatever is not bare background: the share comes from the scene it was given.
 assert.match(main,/if\(u_frontMode>0\.\)base=textureLod\(u_frontSolid,v_textureCoordinates,0\.\);/);
 assert.match(main,/held=base\.a>\.955\?1\.:base\.a<\.012\?0\.:base\.a;/);
 assert.ok(main.indexOf('held=base.a')<main.indexOf('surfaceAcross=dFdx'),'the place of a rim is known before the slopes are taken');
 assert.match(main,/color=clamp\(\(color-\(1\.-held\)\*u_backdrop\.rgb\)\/held,0\.,1\.\)/);
 assert.match(main,/if\(!solid\|\|held<1\.\)\{/);
 assert.match(main,/if\(solid\)color=mix\(sky,color,/);
 const samplers=[...text.matchAll(/uniform sampler2D ([^;]+);/g)].flatMap(m=>m[1].split(','));
 assert.ok(samplers.length<=16,`${samplers.length} pictures, a card promises sixteen`);
 air.destroy();
});

test('a high overview and a flat map do not start the city link until a close 3D view needs it',()=>{
  const {air,C,scene,ticks,stages,advance}=fixture({height:53000});
  air.streets={stageUniforms:()=>({})};
  const links=[],released=[],warm=[];
  let cityReady=false;
  scene.context={_gl:{getExtension:()=>({})},createViewportQuadCommand(source){
    const city=source.sources[0].includes('#define CITY_NIGHT\n');
    const shaderProgram={city,destroy(){released.push(city);}};
    links.push(city);return {shaderProgram};
  }};
  C.ShaderSource=class {constructor(options){Object.assign(this,options);}};
  C.DrawCommand=class {};
  C.DrawCommand.prototype.aerodtParallelCompile={warm(gl,shader){
    warm.push(shader.city);return !shader.city||cityReady;
  }};
  scene.frameState={frameNumber:1};
  air.apply({style:'realistic',time:'noon'},'high');
  assert.deepEqual(warm,[false],'link only what the first overview displays');
  assert.equal(air.plainShown,true);assert.equal(air.bare,false);
  assert.equal(air.preparingCity,false);
  advance(5000);
  const renders=scene.renders;
  for(let i=0;i<4;i++)air.chooseProgram(53000);
  assert.equal(scene.renders,renders,'a dormant link does not request frames');
  scene.mode=2;scene.camera.positionCartographic.height=400;ticks[0]();
  assert.deepEqual(warm,[false]);assert.equal(air.preparingCity,false);
  scene.mode=3;ticks[0]();
  assert.deepEqual(warm,[false,true]);assert.equal(air.plainShown,true);
  assert.equal(air.preparingCity,true);
  cityReady=true;ticks[0]();
  assert.equal(air.plainShown,false);assert.equal(air.preparingCity,false);
  assert.match(stages[0].fragmentShader,/#define CITY_NIGHT\n/);
  scene.camera.positionCartographic.height=53000;ticks[0]();
  scene.camera.positionCartographic.height=400;ticks[0]();
  assert.deepEqual(links,[false,true],'the linked pair is reused');
  assert.deepEqual(warm,[false,true,true]);
  air.destroy();assert.deepEqual(released.sort(),[false,true]);
});

test('the city air pass links off the draw path and no later look or grade asks for another',()=>{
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
    assert.equal(scene.context._gl,gl);assert.ok(shaders.includes(shader));frames.push(frame);return ready;
  }};
  scene.logarithmicDepthBuffer=true;scene.frameState={frameNumber:4};
  air.apply({style:'realistic',time:'night'},'high');
  // A plain air, and behind it the whole one, which may take long (the next test).
  assert.equal(shaders.length,2);assert.deepEqual(shaders[0].source.defines,['LOG_DEPTH']);
  assert.equal(stages.length,0);assert.equal(frames[0],4);assert.equal(air.bare,true);
  air.apply({style:'realistic',time:'dawn',weather:'snow'},'high');
  assert.equal(shaders.length,2);
  scene.frameState.frameNumber++;ready=true;ticks[0]();
  assert.equal(stages.length,1);
  assert.equal(stages[0].fragmentShader,shaders[1].source.sources[0]);
  assert.equal(releases.length,0,'both stay linked: the camera climbs from one into the other and comes back');assert.equal(air.bare,false);
  // From an airliner's height the plain one draws, below it the whole one again, and nothing is linked anew.
  scene.camera.positionCartographic.height=14000;ticks[0]();
  assert.equal(stages.length,1);assert.equal(stages[0].fragmentShader,shaders[0].source.sources[0]);assert.equal(air.plainShown,true);
  scene.camera.positionCartographic.height=7600;ticks[0]();assert.equal(air.plainShown,true,'not back and forth on the border');
  scene.camera.positionCartographic.height=400;ticks[0]();
  assert.equal(stages.length,1);assert.equal(stages[0].fragmentShader,shaders[1].source.sources[0]);assert.equal(air.plainShown,false);
  assert.equal(shaders.length,2);const again=stages[0];
  // 경량 draws the same sky from a smaller picture: nothing to link when an automatic grade steps down.
  for(const quality of ['low','high','medium','auto'])air.apply({style:'realistic',quality},'low');
  assert.equal(shaders.length,2);assert.equal(stages[0],again);
  // Another way to read the ground is another program. The old one stays until it is linked, and a
  // request that is overtaken is dropped.
  ready=false;scene.globe.depthTestAgainstTerrain=false;ticks[0]();
  assert.equal(shaders.length,4);assert.equal(stages[0],again);
  scene.globe.depthTestAgainstTerrain=true;ticks[0]();
  assert.equal(stages[0],again);assert.equal(releases.length,4,'a superseded request is dropped');
  scene.globe.depthTestAgainstTerrain=false;ticks[0]();ready=true;ticks[0]();
  assert.notEqual(stages[0],again);assert.equal(stages.length,1);
  assert.match(stages[0].fragmentShader,/^#define GROUND_DEPTH\n/);
  assert.equal(releases.length,6);
  ready=false;scene.globe.depthTestAgainstTerrain=true;ticks[0]();air.destroy();
  assert.deepEqual(new Set(releases),new Set(shaders));assert.equal(stages.length,0);
});

test('slow city programs stop polling every frame only while an existing sky can draw',()=>{
  const {air,scene,advance}=fixture();
  let polls=0,linked=false;
  const installed=[];
  air.install=p=>installed.push(p);
  air.stage={};
  const program=air.pendingProgram={key:'city',warm:()=>{polls++;return linked;}};
  air.chooseProgram(180);advance(1400);air.chooseProgram(180);
  for(let i=0;i<3;i++){advance(30);air.chooseProgram(180);}
  assert.equal(polls,2);assert.equal(installed.length,0);
  advance(10);air.chooseProgram(180);
  assert.equal(polls,3);
  scene.aerodtCovered=true;
  air.chooseProgram(180);assert.equal(polls,4);
  scene.aerodtCovered=false;air.chooseProgram(180);
  linked=true;
  air.stage=null;air.chooseProgram(180);
  assert.equal(installed[0],program);
  assert.equal(air.pendingProgram,null);
});

test('pressing again does not flood the driver while an enabled plain sky stands in for a cold city',()=>{
  const {air,scene,advance}=fixture();
  let polls=0,ready=false,installed;
  air.install=p=>installed=p;
  air.stage={enabled:true};
  air.stageKey='sky';air.plain={ready:true,key:'sky'};
  const city=air.pendingProgram={key:'city',warm(){polls++;return ready;}};
  air.chooseProgram(110);advance(2500);air.chooseProgram(110);
  for(let i=0;i<10;i++){scene.aerodtCovered=i%2===0;advance(30);air.chooseProgram(110);}
  assert.equal(polls,2);
  advance(20);air.chooseProgram(110);assert.equal(polls,3);
  scene.aerodtCovered=true;
  air.stage.enabled=false;ready=true;air.chooseProgram(110);
  assert.equal(installed,city,'no working sky remains, use the linked program immediately');
});

test('a map opens with a plain air while a computer works on the whole one, and dissolves into it',async()=>{
  const {air,C,scene,ticks,stages,advance}=fixture();
  air.streets={stageUniforms:()=>({})};
  const ready=new Set(),shaders=[];let dissolves=0;
  air.beforeWhole=()=>{assert.match(stages[0].fragmentShader,/^(?!.*#define CITY_NIGHT)/);dissolves++;};
  scene.context={_gl:{getExtension:()=>({})},createViewportQuadCommand(source){const shaderProgram={source,destroy(){}};shaders.push(shaderProgram);return {shaderProgram};}};
  C.ShaderSource=class {constructor(options){Object.assign(this,options);}};
  C.DrawCommand=class {};C.DrawCommand.prototype.aerodtParallelCompile={warm:(gl,shader)=>ready.has(shader)};
  scene.frameState={frameNumber:4};
  air.apply({style:'realistic',time:'noon'},'high');
  const [plain,whole]=shaders;
  assert.match(whole.source.sources[0],/#define CITY_NIGHT\n/);assert.doesNotMatch(plain.source.sources[0],/#define CITY_NIGHT\n/);
  assert.ok(plain.source.sources[0].length<whole.source.sources[0].length*.4,'the plain one is the smaller by far');
  // What the browser has kept is there at once: the plain one is not shown for a blink.
  ready.add(plain);ticks[0]();assert.equal(stages.length,0);assert.equal(air.bare,true);
  advance(1000);ticks[0]();
  assert.equal(stages.length,1);assert.equal(stages[0].fragmentShader,plain.source.sources[0]);
  assert.equal(air.bare,false,'the map may be shown');assert.ok(air.pendingProgram,'the whole is still on its way');
  ready.add(whole);ticks[0]();
  assert.equal(stages[0].fragmentShader,plain.source.sources[0],'not in the middle of a frame');
  await new Promise(done=>setTimeout(done,5));
  assert.equal(dissolves,1);ticks[0]();
  assert.equal(stages.length,1);assert.equal(stages[0].fragmentShader,whole.source.sources[0]);assert.equal(air.pendingProgram,null);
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
 scene._view={oit:{_translucentMultipassSupport:true,_accumulationTexture:a,_revealageTexture:r,_opaqueTexture:{}}};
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
  assert.match(shader,/if\(u_lampEye.w>0\.\|\|u_lampEyeB.w>0\.\)/);
  // The other pilot's aircraft has the same lamps in uniforms of its own, dark until it is given one.
  assert.deepEqual(Object.keys(air.peerLamps.uniforms),Object.keys(a.uniforms).map(name=>name+'B'));
  assert.equal(air.peerLamps.uniforms.u_lampEyeB().w,0);
  for(const name of Object.keys(a.uniforms))assert.match(shader,new RegExp('uniform (?:vec4|float) '+name+'B;'));
  assert.ok(shader.indexOf('color=applyAirframeLights')<shader.indexOf('color=foreground.rgb'));
  assert.doesNotMatch(atmosphereShader({streets:false}),/uniform vec4 u_lampEye/);
});

test('rain knows the rendered airframe above the reflecting surface even without KP-2 lights',()=>{
  const C=engine(),camera={positionWC:{x:6223000.05,y:790.8,z:110.22}};
  const air=new SceneAtmosphere(C,{camera},{streets:{}});
  const rig={model:{ready:true,show:true,scale:1,boundingSphere:{radius:8},
    modelMatrix:[0,1,0,0,-1,0,0,0,0,0,1,0,6223001.75,774.6,109.12,1]}};
  for(const [slot,uniform] of [[air.airframeLamps,'u_wetHull'],[air.peerLamps,'u_wetHullB']]){
    const hull=slot.uniforms[uniform];
    const update=(r,rain=1)=>slot.update(r,camera,1,0,{rain});
    update(rig);
    assert.ok(Math.abs(hull().x-1.7)<1e-7 && Math.abs(hull().y+16.2)<1e-7 && Math.abs(hull().z+1.1)<1e-7);
    assert.equal(hull().w,8);
    rig.model.modelMatrix[14]+=5;
    update(rig);
    assert.ok(Math.abs(hull().z-3.9)<1e-7,'the shaded hull moves with the drawn pose');
    rig.model.modelMatrix[14]-=5;
    update(rig,0);assert.equal(hull().w,0);
    update(rig);update(null);assert.equal(hull().w,0);
    rig.model.show=false;update(rig);assert.equal(hull().w,0);rig.model.show=true;
  }
  const shader=atmosphereShader({streets:true});
  assert.match(shader,/pavingHull\(.*u_wetHull\)/);
  assert.match(shader,/pavingHull\(.*u_wetHullB\)/);
  assert.doesNotMatch(shader,/smoothstep\(12\.,65\.,margin\)/,'a depth edge metres in front of the ray is not a reflection');
  assert.doesNotMatch(atmosphereShader(),/u_wetHull/);
});

test('wet pad spray follows each drawn shaft and the displayed deck, never an aircraft at altitude',async()=>{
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
  C.Matrix4.multiply=(a,b,r)=>{
    const out=[];
    for(let c=0;c<4;c++)for(let i=0;i<4;i++)out[c*4+i]=a[i]*b[c*4]+a[4+i]*b[c*4+1]+a[8+i]*b[c*4+2]+a[12+i]*b[c*4+3];
    return Object.assign(r,out);
  };
  // Where Cesium has each hub in the model, and the model in the world: nose +X, up +Y, twice its size.
  const nodes={a:transform(1.75,1.4,-2),b:transform(1.75,1.4,2),c:transform(-1.5,1.45,-2),d:transform(-1.5,1.45,2)};
  const weights={x:1,y:.56,z:.9,w:0};
  const model={ready:true,show:true,scale:2,modelMatrix:centre,customShader:{uniforms:{u_rotorExposure:{value:weights}}},
    sceneGraph:{get computedModelMatrix(){return [2,0,0,0,0,0,2,0,0,-2,0,0,centre[12],centre[13],centre[14],1];}},
    getNode:name=>nodes[name]?{_runtimeNode:{computedTransform:nodes[name]}}:undefined};
  const rig={model,rotors:{legacy:{spinning:['a','b','c','d'].map((name,exposure_channel)=>({name,exposure_channel}))}}};
  const decks=new Map([['a',{deck:{show:true,ready:true},painted:{width_m:90,depth_m:70,origin_m:[-45,-35]},
    turn:{cos:1,sin:0},worldToDeck:transform(-root,-20,-12)}]]);
  const spray=new RotorSpray(C);
  const [fl,fr,rl,rr]=spray.uniforms.u_washFoot,rotors=spray.uniforms.u_washRotors;
  const eye=new V3(root+8,19,17),east=new V3(1,0,0),north=new V3(0,1,0);
  const update=()=>spray.update(rig,decks,eye,east,north);
  const silent=()=>assert.equal(rotors.x,0);
  update();
  assert.deepEqual([rotors.x,rotors.y],[4,1]);assert.ok(rotors.z>1&&rotors.z<1.6,'the wider rig of this case is seen from further off');
  assert.ok(fl.w>fr.w&&fr.w>0&&rl.w>.9&&rr.w===0);
  assert.deepEqual([fl.x,fl.y,fl.z],[-4.5,5,-5],'real parent and root frame, camera relative in double precision');
  assert.deepEqual([rl.x,rl.y,rl.z],[-11,5,-5]);
  weights.w=1;centre[14]+=4;update();
  assert.ok(fl.w>0&&fl.w<.9&&rr.w>0&&fl.z===-5,'spray stays on the deck as the aircraft climbs');
  centre[14]+=9;update();silent();
  centre[14]=12;nodes.a[4]=1;nodes.a[5]=0;update();
  assert.equal(fl.w,0);assert.ok(rl.w>0,'one tilted rotor does not blank the whole effect');
  centre[12]+=67;update();silent();
  centre[12]=root;decks.get('a').deck.show=false;update();silent();
  decks.get('a').deck.show=true;model.show=false;update();silent();
  model.show=true;model.customShader=null;update();silent();
  spray.update(null,null,eye,east,north);silent();
});

test('spray is drawn with the falling drops, leaves all of them unchanged and wraps on the weather clock',async()=>{
 const {precipitationSeeds,PRECIPITATION_CELL,PRECIPITATION_WRAP,RAIN_VERTEX}=await import('../../../visualization/web/precipitation_volume.js');
 const dry=precipitationSeeds(15360),wet=precipitationSeeds(15360,1008);
 assert.deepEqual(wet.subarray(0,dry.length),dry);
 for(let i=dry.length;i<wet.length;i+=4)assert.ok(wet[i]>=1,'every quad of the spray is told from a drop');
 for(let i=0;i<dry.length;i+=4)assert.ok(dry[i]<1);
 assert.throws(()=>precipitationSeeds(20,-1),RangeError);
 // A drop that is a quarter of a metre per second faster, or a whole cycle of spray, is back where it was
 // when the clock starts again: in all three boxes, and in the lower ones of a wide picture.
 for(const box of [1,1/3,1/9])for(const tall of [1,2/3]){
   const boxes=.25*PRECIPITATION_WRAP/(PRECIPITATION_CELL*box*tall);
   assert.ok(Math.abs(boxes-Math.round(boxes))<1e-9);
 }
 assert.equal(.125*PRECIPITATION_WRAP%1,0);
 assert.match(RAIN_VERTEX,/uniform vec4 u_washFoot\[20\]/);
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
    const previous=air.shown?.photo;
    const p=air.apply({style:'realistic',time,weather,quality:'medium'});
    program??=air.stage;assert.equal(program,air.stage);
    if(previous){
      assert.deepEqual(sample(photo),previous,'a new look starts where the photo was');
      advance(500*DISSOLVE_S);ticks[0]();
      assert.deepEqual(sample(photo),air.shown.photo);
      assert.notDeepEqual(sample(photo),p.photo);
      advance(500*DISSOLVE_S);ticks[0]();
    }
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

test('open water receives station wind, one shared depth survey, night key and a bounded reflected ray',()=>{
 const src=atmosphereShader({streets:true}),water=WATER_SURFACE_GLSL;
 assert.match(water,/wind=length\(u_climate\.zw\)/);
 assert.match(water,/nightKey\(\)/);
 const march=water.slice(water.indexOf('vec3 waterMirror'),water.indexOf('vec3 openWater'));
 const steps=[...march.matchAll(/for\(int i=0;i<(\d+);i\+\+\)/g)].map(m=>Number(m[1]));
 assert.equal(steps.length,2);
 assert.ok(steps[0]+steps[1]<20,'no longer than the ray it stands in for');
 assert.equal((src.match(/waterAt\(ec,delta,altitude,d,photo,ground\)/g)??[]).length,1);
 assert.doesNotMatch(atmosphereShader(),/u_bankDistances|uniform vec4 u_waterEye/);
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
  assert.match(src,/wet=survey\.x\*max\(survey\.w,smoothstep\(\.7,\.96,level\)\)/);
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
 const rain=surface.slice(surface.indexOf('if(rain>.01&&'),surface.indexOf('if(u_weather.w>0.&&'));
 assert.match(rain,/float bright=smoothstep\(0\.,\.35,u_sun\.z\);/,'the image comes in with the daylight');
 assert.match(rain,/float weight=bright\*\(1\.-smoothstep\(380\.,675\.,d\)\)\*smoothstep\(\.03,\.085,lobe\)\*max\(road,grey\);\s*if\(weight>\.03\)\{/,'and no ray is marched for it at night, nor over grass');
 assert.match(rain,/sky=mix\(sky,mirror,vis\*weight\);/);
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
 scene.camera.positionCartographic={...home,height:1200000};
 air.bindView();
 assert.equal(v.view.w,0);assert.equal(placed.at(-1).visible,false);
 air.destroy();
});

test('rain placed round a second eye keeps the speed the first eye measured',async()=>{
 const {PrecipitationVolume,feltMotion}=await import('../../../visualization/web/precipitation_volume.js');
 class V{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}
   static clone(v,r=new V()){r.x=v.x;r.y=v.y;r.z=v.z;return r;}}
 const C={Cartesian3:V,Cartesian4:V};
 const added=[],camera={positionWC:new V(100,0,0)};
 const rain=new PrecipitationVolume(C,{camera,primitives:{add:p=>{added.push(p);return p;},remove(){}}},64);
 const p={precipitation:{rain:.64,snow:0,wind:[-2,1]},cloud:{base:930},tones:{daylight:0}};
 const v={view:{x:0,y:0,z:10},weather:{x:0,y:0},east:new V(1,0,0),north:new V(0,1,0)};
 // The operator's eye flies east at 40 m/s, a frame every tenth of a second.
 const fly=k=>{v.view.x=4*k;v.view.z=10+.1*k;camera.positionWC=new V(100+4*k,0,0);rain.update(p,v,300,true);};
 for(let k=0;k<12;k++)fly(k);
 const motion=rain.motion,felt=rain.uniforms.u_particleEye,flown=motion.x;
 assert.ok(flown>39&&flown<=40,`the streaks lean with the flight (${flown})`);
 assert.equal(felt.x,feltMotion(motion).x);
 const leaning=felt.x;
 // The lens, 25 m ahead and 18 m up, in the same frame: placed, not flown to.
 const seat={x:v.view.x,eye:camera.positionWC},origin=rain.uniforms.u_particleOrigin;
 const own={x:origin.x,z:origin.z},turn=(to,from)=>(((to-from)%216)+216)%216;
 v.view.x=seat.x+25;camera.positionWC=new V(seat.eye.x+25,0,18);
 assert.equal(rain.place(p,v,318,true),true);
 assert.equal(added.length,1);
 assert.ok(Math.abs(turn(origin.x,own.x)-25)<1e-9,'the volume stands round the lens');
 assert.ok(Math.abs(turn(origin.z,own.z)-18)<1e-9);
 assert.equal(motion.x,flown);assert.equal(felt.x,leaning);
 v.view.x=seat.x;camera.positionWC=seat.eye;
 rain.place(p,v,300,true);
 assert.equal(origin.x,own.x,'and round the operator again');
 fly(12);
 assert.ok(Math.abs(motion.x-40)<1,'the jump between the two eyes was never taken for speed');
 // A change of view is no flight either: 400 m in one frame slows what is felt, and never turns it round.
 const before=motion.x;v.view.x+=400;v.view.z+=.1;camera.positionWC=new V(seat.eye.x+400,0,18);rain.update(p,v,318,true);
 assert.ok(motion.x<before&&motion.x>=0&&motion.z===0);
 // No rain, or an eye above the cloud: nothing to draw, and place says so.
 assert.equal(rain.place({...p,precipitation:{rain:0,snow:0,wind:[0,0]}},v,300,true),false);
 assert.equal(added[0].show,false);
 assert.equal(rain.place(p,v,300,false),false);
});

test('rain and snow fall in the picture however fast the aircraft climbs, sinks or flies',async()=>{
 const {feltMotion,RAIN_FALL,SNOW_FALL,RAIN_VERTEX}=await import('../../../visualization/web/precipitation_volume.js');
 const spread=RAIN_VERTEX.match(/rateOffset=\.25\*floor\(\.5\+\(size-\.5\)\*mix\((\d+)\.,(\d+)\.,flake\)\)/);
 const [rainSpread,snowSpread]=[1,2].map(k=>.125*Number(spread[k]));
 for(const sink of [0,.5,2,6,13,20,45]){
  const felt=feltMotion({x:0,y:0,z:-sink});
  assert.ok(RAIN_FALL-rainSpread+felt.z>2.5,`the slowest drop still falls at ${sink} m/s down`);
  assert.ok(SNOW_FALL-snowSpread+felt.w>.2,`and the slowest flake (${felt.w})`);
  const up=feltMotion({x:0,y:0,z:sink});
  assert.ok(up.z>=0&&up.z<10&&up.w>=0&&up.w<3.01);
 }
 // Cruise leans the rain, and does not lay it level.
 const cruise=feltMotion({x:36,y:48,z:0});
 assert.ok(Math.hypot(cruise.x,cruise.y)<11);
 assert.ok(Math.abs(cruise.x/cruise.y-.75)<1e-12,'the way it leans is the way it flies');
 assert.ok(Math.atan2(Math.hypot(cruise.x,cruise.y),RAIN_FALL)*180/Math.PI<55);
 // A slow move is felt almost whole, and more speed is never felt as less.
 const slow=feltMotion({x:.3,y:0,z:-.1});
 assert.ok(slow.x>.28&&slow.z<-.09);
 let last=0;
 for(let v=1;v<80;v++){const {z}=feltMotion({x:0,y:0,z:-v});assert.ok(z<last);last=z;}
});

test('the drops move past the lens the way their streaks point',async()=>{
 const {PrecipitationVolume,RAIN_FALL,SNOW_FALL}=await import('../../../visualization/web/precipitation_volume.js');
 class V{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}
   static clone(v,r=new V()){r.x=v.x;r.y=v.y;r.z=v.z;return r;}}
 const camera={positionWC:new V(100,0,0)};
 const rain=new PrecipitationVolume({Cartesian3:V,Cartesian4:V},{camera,primitives:{add:p=>p,remove(){}}},64);
 const p={precipitation:{rain:.64,snow:0,wind:[0,0]},cloud:{base:930},tones:{daylight:0}};
 const v={view:{x:0,y:0,z:10},weather:{x:0,y:0},east:new V(1,0,0),north:new V(0,1,0)};
 rain.update(p,v,400,true);
 const {u_particleOrigin:origin,u_particleEye:felt}=rain.uniforms,step=(to,from)=>((to-from+324)%216+216)%216-108;
 const dt=1/30;let height=400;
 for(let k=0;k<120;k++){
  // Out over the river at 30 m/s and down at 16 m/s; halfway the aircraft pulls up into a climb of 20 m/s.
  const was={...origin};
  v.view.x+=30*dt;v.view.z+=dt;height+=(k<60?-16:20)*dt;
  rain.update(p,v,height,true);
  // The origin is how far the drops have gone against the eye.
  assert.ok(Math.abs(step(origin.x,was.x)-felt.x*dt)<1e-6);
  assert.ok(Math.abs(step(origin.z,was.z)-(felt.z+RAIN_FALL)*dt)<1e-6);
  assert.ok(Math.abs(step(origin.w,was.w)-(felt.w+SNOW_FALL)*dt)<1e-6);
  assert.ok(step(origin.z,was.z)>0&&step(origin.w,was.w)>0,'down the picture in every frame');
 }
 // A held clock leaves the drops where they are in the air, and the view may still go round them.
 const held={...origin};v.view.x+=3;rain.update(p,v,height,true);
 assert.ok(Math.abs(step(origin.x,held.x)-3)<1e-6);assert.equal(origin.z,held.z);
});

test('a drop is a hair across in the picture, and a quad further off holds many of them',async()=>{
 const {RAIN_VERTEX,RAIN_FRAGMENT}=await import('../../../visualization/web/precipitation_volume.js');
 const width=RAIN_VERTEX.match(/float broad=\((\.\d+)\+(\.\d+)\*size\*size\)/);
 assert.ok(Number(width[1])+Number(width[2])<=.0022,'two millimetres at the most');
 assert.match(RAIN_VERTEX,/columns=layer<\.5\?1\.:\(layer<1\.5\?2\.:8\.\),rows=layer<\.5\?1\.:\(layer<1\.5\?2\.:3\.\)/);
 // The fragment stage takes the columns and rows out of one number.
 assert.match(RAIN_VERTEX,/2\.\+columns\+32\.\*rows/);
 assert.match(RAIN_FRAGMENT,/code=floor\(v_shape\.w-1\.5\)/);
 for(const [columns,rows] of [[1,1],[2,2],[8,3]]){
  const code=Math.floor(2+columns+32*rows-1.5);
  assert.deepEqual([code%32,Math.floor(code/32)],[columns,rows]);
 }
});

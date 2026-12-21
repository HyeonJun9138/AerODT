import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SpaceScene,NEAR_LAYER_HEIGHTS_M,SPACE_LAYER_ROLE,nearLayerAlpha,monthOf,nearestMonth,spaceAssetUrl,loadSpaceManifest,
  towardSubsolar,subsolarOf,loadStarCatalog} from '../../../../digital_twin/visualization/web/space_scene.js';
import {milkyWayMesh} from '../../../../digital_twin/visualization/web/milky_way_mesh.js';
import {SpaceShading,SHADE_FS,LIGHT_FS,SPACE_COMMON_GLSL,SHELL_VS,SHADING_MIN_HEIGHT_M,ATMOSPHERE_TOP_M,CLOUD_FADE_HEIGHTS_M,CLOUD_NEAR_OPACITY,
  CLOUD_ORBIT_OPACITY,SPACE_SHADING_QUALITY,NOISE_TILE,cloudOpacity,noiseTile,shellHeight,lightSteps,shellMesh} from '../../../../digital_twin/visualization/web/space_shading.js';

test('far away the monthly Earth is drawn alone; the close-up layers only come in near the ground',()=>{
  assert.equal(nearLayerAlpha(22e6),0);
  assert.equal(nearLayerAlpha(500e3),0,'a low orbit sees the monthly Earth, not bathymetric blue oceans');
  assert.equal(nearLayerAlpha(NEAR_LAYER_HEIGHTS_M[0]),1);
  assert.equal(nearLayerAlpha(1000),1);
  const middle=nearLayerAlpha((NEAR_LAYER_HEIGHTS_M[0]+NEAR_LAYER_HEIGHTS_M[1])/2);
  assert.ok(middle>0&&middle<1);
  assert.equal(nearLayerAlpha(Number.NaN),0);
});

test('the month comes from the scene date, and the nearest built month stands in for a missing one',()=>{
  assert.equal(monthOf(new Date(Date.UTC(2026,10,19))),'11');
  assert.equal(monthOf(new Date(Date.UTC(2026,0,31,23,59))),'01','UTC, not the browser\'s zone');
  assert.equal(nearestMonth(['01','11'],'11'),'11');
  assert.equal(nearestMonth(['01','11'],'12'),'01','December is next to January');
  assert.equal(nearestMonth(['03','07'],'05'),'03','a tie takes the earlier month');
  assert.equal(nearestMonth(['13','x'],'05'),null);
  assert.equal(nearestMonth([],'05'),null);
  assert.equal(spaceAssetUrl('/sky/px.webp'),'/space-assets/sky/px.webp');
});

test('a missing or foreign manifest means no local assets',async()=>{
  assert.equal(await loadSpaceManifest(async()=>({ok:false})),null);
  assert.equal(await loadSpaceManifest(async()=>{throw new Error('offline');}),null);
  assert.equal(await loadSpaceManifest(async()=>({ok:true,json:async()=>({schema:2})})),null);
  assert.deepEqual(await loadSpaceManifest(async url=>{assert.equal(url,'/space-assets/manifest.json');return {ok:true,json:async()=>({schema:1})};}),{schema:1});
});

test('clouds thin out near the ground and the shell stays under the camera',()=>{
  assert.equal(cloudOpacity(22e6),1);
  assert.equal(cloudOpacity(CLOUD_FADE_HEIGHTS_M[0]),CLOUD_NEAR_OPACITY);
  assert.equal(cloudOpacity(10),CLOUD_NEAR_OPACITY);
  // With their detail the clouds stay at the heights satellites fly (2026-12-20).
  assert.equal(cloudOpacity(CLOUD_FADE_HEIGHTS_M[1]),CLOUD_ORBIT_OPACITY);
  assert.ok(cloudOpacity(4.2e5)>.8,'clouds stand out from a low orbit');
  for(let h=1e4,last=0;h<3e7;h*=1.3){const o=cloudOpacity(h);assert.ok(o>=last,'never thicker lower down');last=o;}
  assert.equal(shellHeight(22e6),ATMOSPHERE_TOP_M);
  assert.ok(shellHeight(SHADING_MIN_HEIGHT_M)<SHADING_MIN_HEIGHT_M,'seen from outside even at the lowest shaded height');
  assert.equal(lightSteps(99),32);assert.equal(lightSteps(Number.NaN),10);assert.equal(lightSteps(1),2);
});

test('the shell mesh is a closed sphere wound to face outwards',()=>{
  const {positions,indices}=shellMesh(16,8),vertices=positions.length/3;
  assert.equal(indices.length,16*8*6);
  assert.ok(Math.max(...indices)<vertices);
  for(let i=0;i<positions.length;i+=3)assert.ok(Math.abs(Math.hypot(positions[i],positions[i+1],positions[i+2])-1)<1e-6);
  // A triangle in the middle band: its normal points away from the centre.
  const at=k=>[positions[3*k],positions[3*k+1],positions[3*k+2]];
  const t=(4*16+3)*6,[a,b,c]=[at(indices[t]),at(indices[t+1]),at(indices[t+2])];
  const u=b.map((v,i)=>v-a[i]),w=c.map((v,i)=>v-a[i]);
  const n=[u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0]];
  assert.ok(n[0]*a[0]+n[1]*a[1]+n[2]*a[2]>0,'counter-clockwise seen from outside');
});

test('the cloud detail tile is seeded and its second channel is the next layer up',()=>{
  const a=noiseTile(),b=noiseTile();
  assert.equal(a.length,NOISE_TILE*NOISE_TILE*2);
  assert.deepEqual(a,b,'the same clouds on every page');
  const at=(x,y)=>a[2*(((y%NOISE_TILE)+NOISE_TILE)%NOISE_TILE*NOISE_TILE+((x%NOISE_TILE)+NOISE_TILE)%NOISE_TILE)];
  for(const [x,y] of [[0,0],[219,238],[255,255],[100,3]])assert.equal(a[2*(y*NOISE_TILE+x)+1],at(x+37,y+17));
  const values=new Set();for(let i=0;i<a.length;i+=2)values.add(a[i]);
  assert.ok(values.size>250,'spread over the whole byte');
  // Low draws no detail (handhelds, weak graphics); the others add it and read magnified maps smoothly.
  assert.equal(SPACE_SHADING_QUALITY.low.detail,0);assert.equal(SPACE_SHADING_QUALITY.low.cubic,false);
  assert.ok(SPACE_SHADING_QUALITY.medium.detail>0&&SPACE_SHADING_QUALITY.high.detail>=SPACE_SHADING_QUALITY.medium.detail);
});

test('the shaders are written for the engine and read every map before they branch',()=>{
  for(const source of [SHELL_VS,SPACE_COMMON_GLSL,SHADE_FS,LIGHT_FS])assert.doesNotMatch(source,/texture2D|gl_FragColor|varying |attribute /);
  // Implicit derivatives inside the ground/sky or day/night branches picked wrong mip
  // levels tile by tile (2026-11-19): every map read comes before the first discard.
  for(const [name,source] of [['shade',SHADE_FS],['light',LIGHT_FS]]){
    const main=source.slice(source.indexOf('void main()'));
    const firstBranch=main.indexOf('if(!seen)discard;');
    assert.ok(firstBranch>0,`${name} discards after its reads`);
    const reads=[...main.matchAll(/sampleMap\(/g)].map(match=>match.index);
    assert.ok(reads.length>0&&reads.every(index=>index<firstBranch),`${name} reads its maps before branching`);
  }
  assert.doesNotMatch(SPACE_COMMON_GLSL+SHADE_FS+LIGHT_FS,/\btexture\(/,'all map reads carry explicit gradients');
  // A ray that stays in the planet's shadow is not stepped; the night airglow is left out by day.
  assert.match(LIGHT_FS,/inShadow\(v\.camera\+v\.dir\*v\.t0,L\)&&inShadow\(v\.camera\+v\.dir\*v\.t1,L\)\)return;/);
  assert.match(LIGHT_FS,/if\(layerNight>0\.0\)air\+=/);
  assert.match(SHADE_FS,/cloudCover\(overhead,underUv,maps,under,foot,false\)/,'the shadow falls from the same cloud map');
  // A magnified map is read again only at its full size, at a level given outright: safe inside a branch.
  const cubic=SPACE_COMMON_GLSL.slice(SPACE_COMMON_GLSL.indexOf('float magnified('),SPACE_COMMON_GLSL.indexOf('float valueNoise('));
  assert.equal(cubic.match(/textureLod\(t,/g)?.length,4);assert.equal(cubic.match(/,0\.0\)\.r/g)?.length,4);
  assert.doesNotMatch(cubic,/textureGrad/);
  // Fixed loop lengths, so the steps can be unrolled: one loop for a ray that lands, one past the limb.
  assert.match(LIGHT_FS,/for\(int i=0;i<GROUND_STEPS;i\+\+\)/);assert.match(LIGHT_FS,/for\(int i=0;i<STEPS;i\+\+\)/);
  assert.doesNotMatch(LIGHT_FS,/break;/);
  const declared=[...SPACE_COMMON_GLSL.matchAll(/^uniform \w+ (u_\w+);/gm)].map(match=>match[1]);
  const vertex=[...SHELL_VS.matchAll(/^uniform \w+ (u_\w+);/gm)].map(match=>match[1]);
  const built=new SpaceShading(fakeEngine().C,{load:async()=>null});
  built.build(fakeContext());
  assert.deepEqual(Object.keys(built.commands.shade.uniformMap).sort(),[...declared,...vertex].sort(),'every uniform is handed over');
});

// --- A scene just big enough for the look to change and put back. ---------------
function fakeEngine(){
  const created={skyBoxes:[],earthSkyBoxes:0,providers:[],textures:[],programs:0};
  class Color{constructor(css){this.css=css;}static fromCssColorString(css){return new Color(css);}clone(){return new Color(this.css);}}
  Color.BLACK=new Color('#000000');
  class Cartesian2{constructor(x=0,y=0){this.x=x;this.y=y;}}
  class Cartesian3{constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}}
  Cartesian3.ZERO=new Cartesian3();
  class Cartesian4{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}}
  const C={Color,Cartesian2,Cartesian3,Cartesian4,
    SceneMode:{SCENE3D:3,MORPHING:0},Credit:class{constructor(text){this.text=text;}},
    Ellipsoid:{WGS84:{radii:new Cartesian3(6378137,6378137,6356752.3142)}},
    JulianDate:{toDate:time=>time},
    SkyBox:class{
      constructor(options){this.options=options;this.show=true;this.command={renderState:{blending:{color:{alpha:1}}}};created.skyBoxes.push(this);}
      update(){return this.show?this.command:undefined;}
      static createEarthSkyBox(){created.earthSkyBoxes++;return new this({tycho:true});}
    },
    UrlTemplateImageryProvider:class{constructor(options){Object.assign(this,options);created.providers.push(this);}},
    GeographicTilingScheme:class{constructor(options){Object.assign(this,options);}},
    ImageryLayer:class{constructor(provider){this.imageryProvider=provider;this.alpha=1;this.show=true;}},
    Buffer:{createVertexBuffer:options=>({...options}),createIndexBuffer:options=>({...options})},
    BufferUsage:{STATIC_DRAW:1},IndexDatatype:{UNSIGNED_SHORT:1},ComponentDatatype:{FLOAT:1},
    VertexArray:class{constructor(options){Object.assign(this,options);}destroy(){this.destroyed=true;}},
    RenderState:{fromCache:state=>state},CullFace:{BACK:1},DepthFunction:{LESS_OR_EQUAL:1},
    BlendingState:{ALPHA_BLEND:{enabled:true}},
    BlendEquation:{ADD:1},BlendFunction:{ZERO:0,ONE:1,DESTINATION_COLOR:2,ONE_MINUS_DESTINATION_COLOR:3,CONSTANT_ALPHA:4,ONE_MINUS_CONSTANT_ALPHA:5},
    DrawCommand:class{constructor(options){Object.assign(this,options);}},PrimitiveType:{POINTS:0,TRIANGLES:4},Pass:{ENVIRONMENT:0,OPAQUE:7},
    Matrix4:{IDENTITY:{}},BoundingSphere:class{constructor(center,radius){this.center=center;this.radius=radius;}},
    ShaderSource:class{constructor(options){Object.assign(this,options);}},
    ShaderProgram:{fromCache:options=>{created.programs++;return {...options,destroy(){this.destroyed=true;}};}},
    Texture:class{constructor(options){Object.assign(this,options);created.textures.push(this);}generateMipmap(){this.mipmapped=true;}destroy(){this.destroyed=true;}},
    Sampler:class{constructor(options){Object.assign(this,options);}},
    TextureWrap:{REPEAT:1,CLAMP_TO_EDGE:2},TextureMinificationFilter:{LINEAR_MIPMAP_LINEAR:1},TextureMagnificationFilter:{LINEAR:1},
    PixelFormat:{LUMINANCE:1},ContextLimits:{maximumTextureFilterAnisotropy:16}};
  return {C,created};
}
const fakeContext=()=>({webgl2:true});

function fakeScene(C){
  const listeners=[],layers=[];
  const imageryLayers={get length(){return layers.length;},get:index=>layers[index],
    add(layer,index=layers.length){layers.splice(index,0,layer);},remove(layer){const i=layers.indexOf(layer);if(i>=0)layers.splice(i,1);return i>=0;}};
  const world={aerodtRole:'world_imagery',alpha:1,show:true,brightness:.9,contrast:1.08,saturation:.65,gamma:1.12};
  const labels={aerodtRole:'place_labels',alpha:1,show:true};
  layers.push(world,labels);
  const primitives=new Set();
  const originalSky={original:true};
  const scene={skyBox:originalSky,backgroundColor:C.Color.fromCssColorString('#050c13'),sun:{show:false},moon:{show:false},
    screenSpaceCameraController:{maximumZoomDistance:6e7},
    skyAtmosphere:{show:true},renders:0,requestRender(){this.renders++;},
    camera:{positionCartographic:{height:22e6}},
    preRender:{addEventListener(fn){listeners.push(fn);return()=>listeners.splice(listeners.indexOf(fn),1);}},
    primitives:{add:p=>primitives.add(p),remove:p=>primitives.delete(p),contains:p=>primitives.has(p)},
    globe:{enableLighting:false,dynamicAtmosphereLighting:false,dynamicAtmosphereLightingFromSun:true,showGroundAtmosphere:true,
      baseColor:C.Color.fromCssColorString('#07111d'),lightingFadeOutDistance:1e7,lightingFadeInDistance:2e7,nightFadeOutDistance:1e7,nightFadeInDistance:5e7,
      imageryLayers}};
  const viewer={scene,clock:{currentTime:new Date(Date.UTC(2026,10,19,9))}};
  return {scene,viewer,listeners,layers,world,labels,primitives,originalSky,tick:()=>listeners.forEach(fn=>fn())};
}
const MANIFEST={schema:1,sky:{faces:{positiveX:'sky/px.webp',negativeX:'sky/nx.webp',positiveY:'sky/py.webp',negativeY:'sky/ny.webp',positiveZ:'sky/pz.webp',negativeZ:'sky/nz.webp'},credit:'SVS'},
  day:{tile:512,levels:5,root:[2,1],credit:'BMNG',months:{'01':{tiles:'earth/day/01/{z}/{x}/{y}.webp',water:'earth/water/01.png'},'11':{tiles:'earth/day/11/{z}/{x}/{y}.webp',water:'earth/water/11.png'}}},
  lights:{image:'earth/lights.png',credit:'Black Marble'},clouds:{image:'earth/clouds.png',credit:'clouds'}};
const STAR_CATALOG={credit:'Bright Star Catalogue',vertices:new Float32Array([1,0,0,2,.3,0,0,1,4,.8])};

function space({manifest=MANIFEST,options={}}={}){
  const {C,created}=fakeEngine(),fixture=fakeScene(C);
  let asked=0,starLoads=0;const restored=[],warnings=[];const shadings=[];
  const scene=new SpaceScene(C,fixture.viewer,{loadManifest:async()=>{asked++;return manifest;},restoreImagery:layer=>restored.push(layer),
    onWarning:text=>warnings.push(text),createShading:options=>{const shading=new SpaceShading(C,{...options,load:async()=>null});shadings.push(shading);return shading;},
    loadStars:async()=>{starLoads++;return STAR_CATALOG;},...options});
  return {C,created,...fixture,space:scene,asked:()=>asked,restored,warnings,shadings,starLoads:()=>starLoads};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
const starFrame=s=>({camera:s.scene.camera,context:fakeContext(),mode:s.C.SceneMode.SCENE3D,passes:{render:true},morphTime:1});

test('nothing is asked for before the view is chosen',async()=>{
  const s=space();await settle();
  assert.equal(s.asked(),0,'no request at construction (web AGENTS.md: no side effects before activation)');
  assert.equal(s.starLoads(),0);
  assert.equal(s.listeners.length,0);
  assert.equal(s.primitives.size,0);
});

test('the Milky Way and luminous star sprites share a single environment draw, with no image sky',async()=>{
  const s=space();s.space.enter();await s.space.manifestReady;await settle();
  const sky=s.scene.skyBox,frame=starFrame(s),command=sky.update(frame,false);
  assert.equal(s.starLoads(),1);
  assert.equal(s.created.skyBoxes.length,0);
  assert.equal(s.created.textures.length,0);
  assert.equal(command.pass,s.C.Pass.ENVIRONMENT);
  assert.equal(command.primitiveType,s.C.PrimitiveType.TRIANGLES);
  const {attributes,indexBuffer}=command.vertexArray;
  const indices=indexBuffer.typedArray;
  assert.equal(command.count,indices.length);
  assert.ok(indices.length>12,'the diffuse galaxy is drawn under the two star sprites');
  const firstStar=indices.at(-12);
  assert.deepEqual([...indices.slice(-12)].map(index=>index-firstStar),[0,1,2,0,2,3,4,5,6,4,6,7]);
  const pixels=attributes.find(attribute=>attribute.index===2);
  const vertices=pixels.vertexBuffer.typedArray;
  const stride=pixels.strideInBytes/Float32Array.BYTES_PER_ELEMENT;
  const corner=(index)=>[...vertices.slice(index*stride+5,index*stride+7)];
  assert.deepEqual(corner(0),[0,0],'the galaxy is fixed at a celestial direction');
  assert.deepEqual(corner(firstStar),[-1,-1],'a star sprite has space for a visible core and a glow');
  assert.ok(command.uniformMap.u_pixelScale()>0);
  assert.equal(command.renderState.depthMask,false);
  assert.match(command.shaderProgram.vertexShaderSource.sources[0],/czm_viewRotation/);
  assert.match(command.shaderProgram.vertexShaderSource.sources[0],/czm_viewport\.zw/);
  assert.doesNotMatch(command.shaderProgram.fragmentShaderSource.sources[0],/sampler|texture\(/);
  assert.equal(sky.update(frame,false),command,'one buffer and command across frames');
  assert.equal(sky.update({...frame,mode:2}),undefined);
  assert.equal(sky.update({...frame,passes:{render:false,pick:true}}),undefined);
  s.space.destroy();
  assert.equal(command.vertexArray.destroyed,true);
  assert.equal(command.shaderProgram.destroyed,true);
  assert.equal(s.scene.skyBox,s.originalSky);
});

test('the diffuse Galaxy follows the Galactic equator and closes smoothly at the longitude seam',()=>{
  const {vertices,indices}=milkyWayMesh();
  const point=(lon,lat)=>{
    const offset=((lat+24)*361+lon)*5;
    return [...vertices.slice(offset,offset+5)];
  };
  const [x,y,z,glow]=point(0,0);
  const ra=(Math.atan2(y,x)*180/Math.PI+360)%360,dec=Math.asin(z)*180/Math.PI;
  assert.ok(Math.abs(ra-266.405)<.01&&Math.abs(dec+28.936)<.01,'the band is centred on Sagittarius');
  const bandLight=lon=>[-10,-5,0,5,10].reduce((total,lat)=>total+point(lon,lat)[3],0);
  assert.ok(bandLight(0)>bandLight(180),'the central bulge radiates on either side of the dust lane');
  assert.ok(glow<point(0,-5)[3],'the dust lane dims the centre');
  assert.equal(point(42,24)[3],0);
  for(let lat=-24;lat<=24;lat++)assert.deepEqual(point(0,lat),point(360,lat));
  assert.ok(indices.every(index=>index<vertices.length/5));
});

test('space opens a range that can frame high orbits and restores the previous controller limit',()=>{
  const s=space({manifest:null});
  const controller=s.scene.screenSpaceCameraController;
  assert.equal(controller.maximumZoomDistance,6e7);
  s.space.enter();
  assert.ok(controller.maximumZoomDistance>=3e8);
  s.space.enter({tier:'high'});
  s.space.leave();
  assert.equal(controller.maximumZoomDistance,6e7);
});

test('near views quiet the stars and farther views reveal them without loading another sky',async()=>{
  let trackedDistance;
  const s=space({options:{starDistance:()=>trackedDistance}});
  s.space.enter();await s.space.manifestReady;await settle();
  const frame=starFrame(s);
  const opacity=height=>{
    frame.camera.positionCartographic.height=height;
    return s.scene.skyBox.update(frame,false).uniformMap.u_exposure();
  };
  const near=opacity(500e3),overview=opacity(24e6),far=opacity(300e6);
  assert.ok(0<near&&near<overview&&overview<far&&far<.7);
  trackedDistance=400;
  assert.equal(opacity(36e6),near,'following a high satellite up close uses its camera range');
  trackedDistance=undefined;
  s.space.setView({stars:.5});
  assert.ok(Math.abs(opacity(300e6)-far/2)<.015);
  frame.morphTime=.5;
  assert.ok(Math.abs(opacity(300e6)-far/4)<.015,'morphing fades the sky as well');
  frame.morphTime=1;
  s.space.setView({stars:1.5});
  const brighter=opacity(300e6);
  s.space.setView({stars:2});
  assert.ok(brighter<opacity(300e6)&&opacity(300e6)<=1,'the upper part of the slider still has an effect at the far view');
  await settle();
  assert.equal(s.starLoads(),1);
  s.space.destroy();
});

test('entering dresses the far view from the built assets and leaving puts everything back',async()=>{
  const s=space();
  s.space.enter({tier:'high'});
  assert.equal(s.scene.globe.enableLighting,false,'the shading lights the globe, not the engine');
  assert.equal(s.scene.globe.showGroundAtmosphere,false);
  assert.equal(s.scene.skyAtmosphere.show,false);
  assert.equal(s.scene.sun.show,true);assert.equal(s.scene.moon.show,true);
  assert.equal(s.scene.backgroundColor.css,'#000000');
  assert.equal(s.primitives.size,1);assert.equal(s.shadings[0].quality,'high');
  await s.space.manifestReady;await settle();
  assert.equal(s.asked(),1);
  assert.equal(s.starLoads(),1);
  assert.equal(s.created.skyBoxes.length,0);
  assert.equal(s.scene.skyBox,s.space.sky);
  const sky=s.scene.skyBox;
  assert.equal(s.layers[0].aerodtRole,SPACE_LAYER_ROLE,'the monthly Earth lies under every other layer');
  assert.equal(s.layers[0].imageryProvider.url,'/space-assets/earth/day/11/{z}/{x}/{y}.webp','November for a November scene');
  assert.equal(s.layers[0].imageryProvider.maximumLevel,4);
  assert.deepEqual(s.shadings[0].wanted,{lights:'/space-assets/earth/lights.png',clouds:'/space-assets/earth/clouds.png',water:'/space-assets/earth/water/11.png'});
  s.tick();
  assert.equal(s.world.alpha,0);assert.equal(s.world.show,false,'the world imagery waits for the ground');
  assert.equal(s.world.saturation,1,'drawn in its own colours while it shows here');
  assert.equal(s.labels.alpha,1,'names keep their own look');
  s.scene.camera.positionCartographic.height=1000;s.tick();
  assert.equal(s.world.alpha,1);assert.equal(s.world.show,true);

  s.space.leave();
  assert.equal(s.space.active,false);
  assert.equal(s.scene.skyBox,s.originalSky);
  assert.equal(s.scene.skyAtmosphere.show,true);
  assert.equal(s.scene.sun.show,false);assert.equal(s.scene.moon.show,false);
  assert.equal(s.scene.globe.showGroundAtmosphere,true);
  assert.equal(s.scene.globe.baseColor.css,'#07111d');
  assert.equal(s.scene.backgroundColor.css,'#050c13');
  assert.deepEqual(s.layers.map(layer=>layer.aerodtRole),['world_imagery','place_labels'],'the monthly layer is gone');
  assert.equal(s.world.alpha,1);assert.equal(s.world.show,true);
  assert.deepEqual(s.restored,[s.world],'the world imagery gets its own look back');
  assert.equal(s.primitives.size,0);assert.equal(s.shadings[0].isDestroyed(),true);
  assert.equal(s.listeners.length,0);
  s.space.leave();
  assert.equal(s.listeners.length,0,'leaving twice is harmless');

  s.space.enter({tier:'low'});await settle();
  assert.equal(s.asked(),1,'the manifest is asked for once');
  assert.equal(s.scene.skyBox,sky,'the sky is built once and kept');
  assert.equal(s.starLoads(),1);
  assert.equal(s.layers[0].aerodtRole,SPACE_LAYER_ROLE);
  s.space.destroy();
});

test('the star catalogue still loads when Earth imagery falls back to GIBS',async()=>{
  const s=space({manifest:null});
  s.space.enter();await s.space.manifestReady;
  assert.equal(s.starLoads(),1);
  assert.equal(s.created.earthSkyBoxes,0);
  const provider=s.layers[0].imageryProvider;
  assert.match(provider.url,/^https:\/\/gibs\.earthdata\.nasa\.gov\/.+BlueMarble_NextGeneration/);
  assert.equal(provider.customTags.gibsLevel(null,0,0,0),3,'GIBS doubles cleanly from its 10x5 level');
  assert.deepEqual([provider.tilingScheme.numberOfLevelZeroTilesX,provider.tilingScheme.numberOfLevelZeroTilesY],[10,5]);
  assert.deepEqual(s.shadings[0].wanted,{lights:undefined,clouds:undefined,water:null});
  s.space.leave();
});

test('below the shell the engine\'s own sky and lighting take over, with some hysteresis',()=>{
  const s=space();
  s.space.enter();
  s.scene.camera.positionCartographic.height=SHADING_MIN_HEIGHT_M*.5;s.tick();
  assert.equal(s.space.lowered,true);
  assert.equal(s.scene.globe.enableLighting,true);assert.equal(s.scene.skyAtmosphere.show,true);
  assert.equal(s.shadings[0].show,false);
  assert.equal(s.scene.globe.lightingFadeOutDistance,1,'lit at every distance, not only from far away');
  s.scene.camera.positionCartographic.height=SHADING_MIN_HEIGHT_M*1.1;s.tick();
  assert.equal(s.space.lowered,true,'not straight back at the threshold');
  s.scene.camera.positionCartographic.height=SHADING_MIN_HEIGHT_M*2;s.tick();
  assert.equal(s.space.lowered,false);
  assert.equal(s.scene.globe.enableLighting,false);assert.equal(s.shadings[0].show,true);
  s.space.leave();
  assert.equal(s.scene.globe.enableLighting,false);
  assert.equal(s.scene.globe.lightingFadeOutDistance,1e7,'fade distances restored');
});

test('the shading draws two passes from orbit and nothing it should not',()=>{
  const {C}=fakeEngine(),shading=new SpaceShading(C,{load:async()=>null,credits:['NASA']});
  const frame=(height,{render=true,mode=3}={})=>({passes:{render},mode,context:fakeContext(),camera:{positionCartographic:{height}},commandList:[],
    creditDisplay:{credits:[],addCreditToNextFrame(credit){this.credits.push(credit);}}});
  const far=frame(22e6);shading.update(far);
  assert.equal(far.commandList.length,2);
  const [shade,light]=far.commandList;
  assert.equal(shade.renderState.blending.functionSourceRgb,C.BlendFunction.DESTINATION_COLOR,'the first pass multiplies');
  assert.equal(light.renderState.blending.functionSourceRgb,C.BlendFunction.ONE_MINUS_DESTINATION_COLOR,'the second screens');
  for(const command of far.commandList){
    assert.equal(command.renderState.depthMask,false,'writes no depth: clicks still find the ground');
    assert.equal(command.renderState.depthTest.enabled,true,'satellites in front are left alone');
    assert.equal(command.pass,C.Pass.OPAQUE);
  }
  assert.equal(far.creditDisplay.credits[0].text,'NASA');
  assert.equal(shading.uniformValues.shellRadii.x,6378137+ATMOSPHERE_TOP_M);
  const low=frame(SHADING_MIN_HEIGHT_M/2);shading.update(low);
  assert.equal(low.commandList.length,0,'inside the air the engine draws it');
  const pick=frame(22e6,{render:false});shading.update(pick);
  assert.equal(pick.commandList.length,0,'not in pick or depth passes');
  const flat=frame(22e6,{mode:2});shading.update(flat);
  assert.equal(flat.commandList.length,0,'not on a flat map');
  shading.setQuality('low');shading.update(far);
  assert.match(far.commandList.at(-1).shaderProgram.fragmentShaderSource.defines[0],/^STEPS 6$/);
  assert.deepEqual(far.commandList.at(-1).shaderProgram.fragmentShaderSource.defines.slice(1),['GROUND_STEPS 5','DETAIL 0','CUBIC 0']);
  assert.deepEqual(far.commandList.at(-2).shaderProgram.fragmentShaderSource.defines,['DETAIL 0','CUBIC 0'],'the shade pass draws the same clouds');
  shading.destroy();assert.equal(shading.isDestroyed(),true);
  const after=frame(22e6);shading.update(after);assert.equal(after.commandList.length,0);
});

test('the point under the sun and the direction towards it are one another',()=>{
  for(const [longitude,latitude] of [[127,23.4],[-75,-10],[0,0],[179.5,5],[-120,-89]]){
    const back=subsolarOf(towardSubsolar(longitude,latitude));
    assert.ok(Math.abs(back.longitude-longitude)<1e-9&&Math.abs(back.latitude-latitude)<1e-9,`${longitude},${latitude}`);
  }
  const east=towardSubsolar(90,0);
  assert.ok(Math.abs(east.y-1)<1e-12,'overhead at 90°E is the +Y axis of the Earth-fixed frame');
});

test('the sun follows the clock, a placed point, or no sun at all; clouds, lights and stars follow the choice',async()=>{
  const marker={collections:[]};
  const document={createElement:()=>({getContext:()=>({createRadialGradient:()=>({addColorStop(){}}),fillRect(){}})})};
  const s=space({options:{document}});
  s.C.DirectionalLight=class{constructor({direction}){this.direction=direction;}};
  s.C.BillboardCollection=class{constructor(){this.show=true;this.items=[];marker.collections.push(this);}add(item){this.items.push(item);return item;}};
  s.scene.primitives.add=p=>{s.primitives.add(p);return p;};
  const engineLight={sunLight:true};s.scene.light=engineLight;
  s.scene.camera.positionWC={x:0,y:0,z:4e7};
  s.space.enter();await s.space.manifestReady;await settle();
  const shading=s.shadings[0];
  assert.equal(shading.sun.mode,'clock');assert.equal(s.scene.sun.show,true,'the engine draws the clock\'s sun');

  s.space.setView({sun:'manual',longitude:90,latitude:0});
  assert.equal(shading.sun.mode,'direction');
  assert.ok(Math.abs(shading.sun.direction.y-1)<1e-12);
  assert.equal(s.scene.sun.show,false,'no engine sun where no light comes from');
  assert.ok(Math.abs(s.scene.light.direction.y+1)<1e-12,'models are lit from the same side');
  const placed=marker.collections[0];
  assert.equal(placed.show,true,'the placed sun is drawn instead');
  assert.ok(placed.items[0].position.y>1e8,'a long way off towards the light');
  assert.deepEqual(s.space.subsolar(),{longitude:90,latitude:0});
  s.scene.camera.positionCartographic.height=SHADING_MIN_HEIGHT_M/2;s.tick();
  assert.equal(s.scene.globe.dynamicAtmosphereLightingFromSun,false,'close up the air is lit by the placed light');

  s.space.setView({sun:'off'});
  assert.equal(shading.sun.mode,'overhead');assert.equal(s.scene.sun.show,false);assert.equal(placed.show,false);
  assert.equal(s.scene.light,engineLight,'the engine light comes back');
  assert.equal(s.scene.globe.enableLighting,false,'close up too, no night side');
  s.scene.camera.positionCartographic.height=22e6;s.tick();

  s.space.setView({clouds:false,lights:false});
  assert.equal(shading.look.clouds,false);assert.equal(shading.look.lights,false);
  s.space.setView({stars:1.5});await settle();
  assert.equal(s.starLoads(),1,'the brightness slider reuses the point data');

  s.space.setView({sun:'clock'});
  assert.equal(s.scene.sun.show,true);
  s.space.leave();
  assert.equal(s.scene.sun.show,false,'the scene\'s own setting is back');
  assert.equal(s.scene.light,engineLight);
  s.space.setView({sun:'manual',longitude:-30,latitude:10});
  s.space.enter();
  assert.equal(s.shadings[1].sun.mode,'direction','a choice made while away is in force on the next visit');
  assert.equal(s.shadings[1].look.clouds,false);
  s.space.destroy();
});

test('the shading is told where the sun is: the clock\'s, a direction, or overhead everywhere',()=>{
  const {C}=fakeEngine(),shading=new SpaceShading(C,{load:async()=>null});
  const frame=()=>({passes:{render:true},mode:3,context:{webgl2:true,uniformState:{sunDirectionWC:{x:0,y:0,z:1}}},
    camera:{positionCartographic:{height:22e6}},commandList:[],creditDisplay:null});
  const sun=()=>{const v=shading.uniformValues.sun;return [v.x,v.y,v.z,v.w];};
  shading.update(frame());assert.deepEqual(sun(),[0,0,1,0]);
  shading.setSun({mode:'direction',direction:{x:1,y:0,z:0}});shading.update(frame());
  assert.deepEqual(sun(),[1,0,0,0]);assert.equal(shading.uniformValues.look.w,.8);
  shading.setSun({mode:'overhead'});shading.update(frame());
  assert.equal(sun()[3],1);assert.equal(shading.uniformValues.look.w,0,'no glint pinned to the middle of the disc');
  shading.setSun({mode:'direction'});assert.equal(shading.sun.mode,'clock','a direction without a vector is the clock\'s sun');
  shading.look.clouds=false;shading.look.lights=false;shading.update(frame());
  assert.equal(shading.uniformValues.have.x,0);assert.equal(shading.uniformValues.have.y,0);
  assert.match(SPACE_COMMON_GLSL,/uniform vec4 u_sun;/);
  assert.doesNotMatch(SHADE_FS+LIGHT_FS,/czm_sunDirectionWC/,'both passes take the chosen sun');
  assert.equal((SHADE_FS+LIGHT_FS).match(/vec3 L=sunToward\(P\);/g).length,2);
  shading.destroy();
});

test('the shipped bright-star subset is loaded once and becomes inertial unit vectors',async()=>{
  const asset=new URL('../../../../digital_twin/visualization/web/bright_star_catalog.json',import.meta.url);
  const data=JSON.parse(readFileSync(asset,'utf8'));
  assert.equal(data.frame,'J2000');
  assert.ok(data.stars.length>4096&&data.stars.length<=8192);
  assert.ok(data.stars.some(row=>row[2]>5.6),'the dense star band includes fainter real entries');
  assert.deepEqual(data.stars[0].slice(0,3),[101.2871,-16.7161,-1.46],'Sirius in J2000');
  assert.ok(data.stars.some(([ra,dec,mag])=>ra>36&&ra<39&&dec>89&&mag<3),'Polaris');
  let requested=0;
  const fetch=async url=>{requested++;assert.equal(url,asset.href);return {ok:true,json:async()=>data};};
  const [catalog,reused]=await Promise.all([loadStarCatalog(fetch),loadStarCatalog(fetch)]);
  assert.equal(catalog,reused);assert.equal(requested,1);
  assert.equal(catalog.vertices.length,data.stars.length*5);
  const [x,y,z,magnitude]=catalog.vertices;
  const ra=Math.atan2(y,x)*180/Math.PI,dec=Math.asin(z)*180/Math.PI;
  assert.ok(Math.abs(Math.hypot(x,y,z)-1)<1e-6);
  assert.ok(Math.abs(ra-101.2871)<.001&&Math.abs(dec+16.7161)<.001&&Math.abs(magnitude+1.46)<.001);
});

test('a rebuild is asked for afresh: built files carry the build time the manifest names',async()=>{
  const s=space({manifest:{...MANIFEST,built:'2026-11-19T12:11:00Z'}});
  s.space.enter();await s.space.manifestReady;await settle();
  assert.equal(s.layers[0].imageryProvider.url,'/space-assets/earth/day/11/{z}/{x}/{y}.webp?v=2026-11-19T12%3A11%3A00Z');
  assert.equal(s.shadings[0].wanted.lights,'/space-assets/earth/lights.png?v=2026-11-19T12%3A11%3A00Z');
  s.space.destroy();
});

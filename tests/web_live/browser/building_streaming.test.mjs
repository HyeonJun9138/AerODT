import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BuildingTileFocus,BuildingViewCache,littleMemory,BUILDING_PROFILES,buildingCacheBytes,buildingTileOptions,cameraBuildingView,COVERAGE_GLSL,loadVWorldBuildings,buildingRange,buildingGroundFocus,buildingAltitudeFade,BUILDING_NEAR_HEIGHT,BUILDING_FAR_HEIGHT,BUILDING_LOAD_HEIGHT,FAR_RANGE_SHARE,LEAN_RANGE_SHARE} from '../../../visualization/web/building_streaming.js';
import {BuildingLayer} from '../../../visualization/web/building_layer.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';
import {detailFactor} from '../../../visualization/web/height_aware_detail.js';
import {DETAIL,detailFor} from '../../../visualization/web/detail_grades.js';

function cesium(){
  return {Cartesian3:class{constructor(x,y,z){Object.assign(this,{x,y,z});}static fromRadians(x,y,z){return {x,y,z};}static fromDegrees(x,y,z){return {x,y,z};}},
    Matrix4:class{static inverse(value,result){return Object.assign(result,{inverseOf:value});}static multiply(a,b,result){return Object.assign(result,{a,b});}},
    Transforms:{eastNorthUpToFixedFrame:origin=>({origin})},
    ClippingPlane:class{constructor(normal,distance){Object.assign(this,{normal,distance});}},
    ClippingPlaneCollection:class{constructor(options){Object.assign(this,options);this.modelMatrix={};}get length(){return this.planes.length;}get(i){return this.planes[i];}},
    CustomShader:class{constructor(options){Object.assign(this,options);}setUniform(key,value){this.uniforms[key].value=value;}isDestroyed(){return !!this.dead;}destroy(){this.dead=true;}},
    UniformType:{FLOAT:1},CustomShaderTranslucencyMode:{INHERIT:0,TRANSLUCENT:2},ShadowMode:{DISABLED:0},Math:{toDegrees:r=>r*180/Math.PI},
    BoundingSphere:class{constructor(centre,radius){Object.assign(this,{centre,radius});}},Intersect:{OUTSIDE:-1}};
}


test('a discarded photo city leaves no callbacks behind, including on late attachment failure',()=>{
  const live=new Set();
  function signal(){return {addEventListener(fn){live.add(fn);return ()=>live.delete(fn);}};}
  const C={...cesium(),VERSION:'1.143'};
  C.Cartesian3.clone=(source,result)=>Object.assign(result,source);
  const city=Object.create(LiveGlobe.prototype);
  let fail=true,attached=null;
  const v={camera:{positionCartographic:{longitude:2.2,latitude:.65,height:350}},
    scene:{context:{stencilBuffer:true},preUpdate:signal(),postRender:signal(),primitives:{add(){if(fail)throw Error('discard photo city');}}}};
  city.offThreadFetch={onTiming:signal().addEventListener};
  city.hybridBuildings={attach(focus){attached=focus;}};
  city.buildingProvider='vworld_3d';
  const tiles=()=>({aerodtTextureCodec:'bc',tileVisible:signal(),tileFailed:signal(),tileLoad:signal(),loadProgress:signal(),
    aerodtFarError:1,_requestedTiles:[],_selectedTiles:[],_updatedVisibilityFrame:0,_cache:{unloadTile(){}},_statistics:{decrementLoadCounts(){}}});
  for(let attempt=0;attempt<20;attempt++){
    const part=tiles(),late=attempt%2===1;
    assert.throws(()=>city.attachPhotoCity(late?C:{},v,part,()=>{}),late?/discard photo city/:TypeError);
    assert.equal(live.size,0);
    assert.equal(city.buildingStreamingDiagnostics,null);
    assert.equal(attached,null);
    assert.ok(!part.aerodtRecovered&&!part.aerodtArrival);
    if(late)assert.ok(part.customShader.isDestroyed());
  }
  fail=false;
  const part=tiles();
  city.attachPhotoCity(C,v,part,()=>{});
  assert.ok(live.size>0&&attached&&part.aerodtRecovered&&part.aerodtArrival);
  city.releasePhotoCity();city.releasePhotoCity();
  assert.equal(live.size,0);
  assert.equal(attached,null);
  assert.ok(!part.aerodtRecovered&&!part.aerodtArrival&&part.customShader.isDestroyed());
});

test('photographed bridge replacement follows the loaded district independently of the towers',()=>{
 const C=cesium(),tiles={},focus=new BuildingTileFocus(C,tiles,{textured:true});
 focus.setRoadDeck('vp001');
 focus.setSkyline(.5,.7);
 assert.deepEqual(tiles.customShader.uniforms.u_citySwap.value,new C.Cartesian3(.5,.7,1));
 focus.setAppearance({opacity:.72});
 for(const [id,flag] of [['vp002',2],['vp013',0],['vp001',1],[null,0]]){
  focus.setRoadDeck(id);
  assert.equal(tiles.aerodtRoadDeck,flag);
  assert.deepEqual(tiles.customShader.uniforms.u_citySwap.value,new C.Cartesian3(.5,.7,flag));
 }
 const plain={};
 new BuildingTileFocus(C,plain,{textured:false}).setRoadDeck('vp002');
 assert.equal(plain.aerodtRoadDeck,undefined);
});

test('a camera environment bounds native clipping and haze together, including hybrid mode',()=>{
 const C=cesium(),tiles={},focus=new BuildingTileFocus(C,tiles,{textured:true});
 focus.setAppearance({distance:'metro'});
 const camera={positionCartographic:{longitude:2.2,latitude:.65,height:350}};
 const view={longitude:126,latitude:37,height:350,range:1800,offset:200,hazeStrength:.92};
 focus.update(camera,{view});
 assert.ok(tiles.clippingPlanes.planes.every(p=>p.distance===1800));
 assert.equal(focus.shader.uniforms.u_buildingHazeDistance.value,2000);
 assert.equal(focus.shader.uniforms.u_buildingHazeStrength.value,.92);
 focus.rangeOverride=3500;focus.update(camera,{view});
 assert.ok(tiles.clippingPlanes.planes.every(p=>p.distance===1800),'hybrid maximum cannot widen the near view');
});
test('the octagon round the city chooses tiles and cuts no pixel, but where drawn blocks take over it does',()=>{
 const camera={positionCartographic:{longitude:2.2,latitude:.65,height:350}};
 const C=cesium(),tiles={},focus=new BuildingTileFocus(C,tiles,{textured:true});
 Object.assign(C.UniformType,{VEC3:2,VEC4:3,SAMPLER_2D:4,BOOL:5});
 focus.setAppearance({});focus.update(camera,{now:0});
 assert.equal(tiles.clippingPlanes.aerodtCullOnly,true);
 focus.setHybridMask({});assert.equal(focus.planes.aerodtCullOnly,false);
 focus.setHybridMask(null);assert.equal(focus.planes.aerodtCullOnly,true);
});
test('streaming limits cache, preserves parent LOD coverage and continues a moving-camera pursuit',()=>{
 const options=buildingTileOptions(cesium());
 assert.equal(options.skipLevelOfDetail,false);assert.equal(options.cullRequestsWhileMoving,false);
 assert.equal(options.loadSiblings,false);assert.equal(options.preloadFlightDestinations,false);
 assert.equal(options.enablePick,false);assert.ok(options.dynamicScreenSpaceErrorFactor>=32);
 assert.equal(options.environmentMapOptions,undefined,'lit OSM meshes still use Cesium lighting');
 assert.equal(options.cacheBytes,192*1024*1024);assert.equal(options.maximumCacheOverflowBytes,64*1024*1024);
});
test('camera-local clipping uses the root transform inverse, not the distant tileset centre',()=>{
 const C=cesium(),tiles={show:true,clippingPlanesOriginMatrix:'actual-root-transform'};
 const focus=new BuildingTileFocus(C,tiles,{textured:true});
 focus.setAppearance({quality:'compact',opacity:.75});
 const camera={positionCartographic:{longitude:2.21,latitude:.65}};
 focus.update(camera,{now:0});
 assert.equal(tiles.clippingPlanes.unionClippingRegions,true,'outside any plane is culled');
 assert.equal(tiles.clippingPlanes.length,8);
 assert.ok(tiles.clippingPlanes.planes.every(p=>p.distance===8000));
 assert.equal(tiles.clippingPlanes.modelMatrix.a.inverseOf,'actual-root-transform');
 assert.deepEqual(tiles.clippingPlanes.modelMatrix.b.origin,{x:C.Math.toDegrees(2.21),y:C.Math.toDegrees(.65),z:0});
 assert.equal(tiles.customShader.uniforms.u_buildingOpacity.value,.83);
 assert.equal(tiles.cacheBytes,buildingCacheBytes(focus.quality,true));
 camera.positionCartographic.longitude=2.22;focus.update(camera);
 assert.equal(tiles.clippingPlanes.modelMatrix.b.origin.x,C.Math.toDegrees(2.22));
 assert.equal(tiles.style,undefined,'never paint over facade photographs');
 focus.destroy();assert.equal(tiles.customShader.dead,true);
});
test('the city reuses camera and focus transforms while still following a corrected root',()=>{
 const C=cesium(),tiles={clippingPlanesOriginMatrix:'opening'},calls={focus:0,eye:0,frame:0};
 C.Cartesian3.fromDegrees=(x,y,z,ellipsoid,result)=>{calls.focus++;return Object.assign(result,{x,y,z});};
 C.Cartesian3.fromRadians=(x,y,z,ellipsoid,result)=>{calls.eye++;return Object.assign(result,{x,y,z});};
 C.Transforms.eastNorthUpToFixedFrame=(origin,ellipsoid,result)=>{calls.frame++;return Object.assign(result,{origin});};
 const focus=new BuildingTileFocus(C,tiles,{textured:true}),camera={positionCartographic:{longitude:2.2,latitude:.65}};
 const view={longitude:127,latitude:37,range:1800};
 focus.update(camera,{view});
 const {a:inverse,b:local}=tiles.clippingPlanes.modelMatrix,origin=local.origin,eye=focus.shader.uniforms.u_buildingEyeGround.value;
 tiles.clippingPlanesOriginMatrix='terrain';
 focus.update(camera,{view});
 assert.equal(inverse.inverseOf,'terrain');
 assert.deepEqual(calls,{focus:1,eye:1,frame:1});
 camera.positionCartographic.latitude=.66;focus.update(camera,{view});
 assert.deepEqual(calls,{focus:1,eye:2,frame:1});
 view.longitude=128;focus.update(camera,{view});
 assert.deepEqual(calls,{focus:2,eye:2,frame:2});
 assert.equal(tiles.clippingPlanes.modelMatrix.a,inverse);
 assert.equal(tiles.clippingPlanes.modelMatrix.b,local);
 assert.equal(local.origin,origin);assert.equal(origin.x,128);
 assert.equal(focus.shader.uniforms.u_buildingEyeGround.value,eye);assert.equal(eye.y,.66);
});
test('quality relaxes only under sustained load and recovers slowly without touching textures or geometry',()=>{
 const C=cesium(),tiles={show:true},focus=new BuildingTileFocus(C,tiles),camera={positionCartographic:{longitude:2,latitude:.6}};
 focus.update(camera,{frameMs:60,now:0});focus.update(camera,{frameMs:60,now:1000});assert.equal(tiles.maximumScreenSpaceError,10);
 focus.update(camera,{frameMs:60,now:2100});assert.equal(tiles.maximumScreenSpaceError,12);
 for(let now=4200;now<60000;now+=2100)focus.update(camera,{frameMs:60,now});
 assert.equal(tiles.maximumScreenSpaceError,24,'bounded degradation');
 focus.update(camera,{frameMs:16,now:60000});focus.update(camera,{frameMs:16,now:63000});assert.equal(tiles.maximumScreenSpaceError,24);
 focus.update(camera,{frameMs:16,now:67000});assert.equal(tiles.maximumScreenSpaceError,22);
 assert.equal(BUILDING_PROFILES.wide.cache,256);
});

test('a deliberate 30 FPS cap recovers previous load degradation and retains full building detail',()=>{
 const tiles={},focus=new BuildingTileFocus(cesium(),tiles),camera={positionCartographic:{longitude:2,latitude:.6}};
 focus.update(camera,{frameMs:60,now:0});focus.update(camera,{frameMs:60,now:2100});
 focus.update(camera,{frameMs:60,now:4200});assert.equal(focus.extraError,4);
 const shader=focus.shader;
 for(let now=5000;now<=26000;now+=1000)focus.update(camera,{frameMs:1000/30,targetFps:30,now});
 assert.equal(focus.extraError,0);assert.equal(tiles.maximumScreenSpaceError,10);assert.equal(focus.shader,shader);
 for(let now=27000;now<=36000;now+=1000)focus.update(camera,{frameMs:40,targetFps:30,now});
 assert.equal(focus.extraError,0,'ordinary variation around the capped cadence is not sustained overload');
 for(let now=37000;now<=46000;now+=1000)focus.update(camera,{frameMs:1000,targetFps:30,now});
 assert.equal(focus.extraError,0,'long scheduling gaps remain excluded at a lower cap');
 focus.setAppearance({opacity:.7});assert.equal(focus.lastOptions.targetFps,30,'appearance changes preserve the selected cadence');
});

test('building timing normalizes invalid targets and still responds to actual load at 30 FPS',()=>{
 const make=()=>new BuildingTileFocus(cesium(),{}),camera={positionCartographic:{longitude:2,latitude:.6}};
 const capped=make();capped.update(camera,{frameMs:60,targetFps:30,now:0});
 capped.update(camera,{frameMs:60,targetFps:30,now:2100});assert.equal(capped.extraError,2);
 const invalid=make();invalid.update(camera,{frameMs:40,targetFps:NaN,now:0});
 invalid.update(camera,{frameMs:40,targetFps:Infinity,now:2100});assert.equal(invalid.extraError,2);assert.equal(invalid.lastOptions.targetFps,60);
 const low=make();low.update(camera,{frameMs:40,targetFps:0,now:0});
 low.update(camera,{frameMs:40,targetFps:0,now:2100});assert.equal(low.extraError,0);assert.equal(low.lastOptions.targetFps,30);
 low.update(camera,{targetFps:120,now:3000});assert.equal(low.lastOptions.targetFps,60);
});
test('frustum culling tests a conservative volume including building heights rather than only the base',()=>{
 const C=cesium();let sphere;
 const viewer={camera:{positionCartographic:{longitude:126.978*Math.PI/180,latitude:37.5665*Math.PI/180},
  frustum:{computeCullingVolume:()=>({computeVisibility:s=>{sphere=s;return 0;}})}}};
 const view=cameraBuildingView(C,viewer);
 assert.ok(Math.abs(view.longitude-126.978)<1e-10);assert.ok(view.accepts({column:12697,row:3756}));
 assert.equal(sphere.radius,1050);assert.equal(sphere.centre.z,300);
});
test('coverage thresholds cover each of sixteen samples once and never animate with time',()=>{
 const values=[];
 for(let x=0;x<4;x++)for(let y=0;y<4;y++){const a=x%2,b=y%2,c=Math.floor(x/2),d=Math.floor(y/2);values.push(8*Math.abs(a-b)+4*b+2*Math.abs(c-d)+d);}
 assert.deepEqual(values.sort((a,b)=>a-b),Array.from({length:16},(_,i)=>i));
 assert.doesNotMatch(COVERAGE_GLSL,/time|random|frameNumber/);
});
test('textured loader keeps attribution and same-origin URLs, without applying an OSM colour style',async(t)=>{
 let options,url,credits;
 t.mock.method(globalThis,'fetch',async()=>{assert.fail('do not prefetch the root before Cesium');});
 const C={...cesium(),Resource:class{constructor(o){Object.assign(this,o);}},Credit:class{constructor(text,onScreen){Object.assign(this,{text,onScreen});}},
  Cesium3DTileset:{fromUrl:async(resource,o)=>{url=resource.url;credits=resource.credits;options=o;return {};}}};
 await loadVWorldBuildings(C);assert.ok(url.startsWith('/api/visualization/vworld/3d/'));
 assert.match(credits[0].text,/국토교통부.*브이월드/);assert.equal(credits[0].onScreen,true);
 assert.equal(options.style,undefined);
 assert.equal(options.environmentMapOptions.enabled,false,'unlit V-World photos never sample a reflection probe');
 assert.equal(options.skipLevelOfDetail,true);
 assert.equal(options.immediatelyLoadDesiredLevelOfDetail,true,'the wanted level loads directly (measured faster)');
 assert.equal(options.cacheBytes,768*1024*1024,'photo tiles get four times the plain budget');
});
test('a BC photo city with far blocks already has a horizon budget, kept independent of the ground lift',()=>{
 const C=cesium(),camera={positionCartographic:{longitude:2.2,latitude:.65,height:480}};
 C.Cartesian3.clone=(source,result)=>Object.assign(result,source);
 for(const [codec,far,quality,expected] of [['bc',60,'balanced',false],['bc',60,'wide',false],
  ['bc',60,'compact',true],['webp',60,'balanced',true],['bc',0,'balanced',true]]){
  const tiles={dynamicScreenSpaceError:true,aerodtTextureCodec:codec,aerodtFarError:far};
  const focus=new BuildingTileFocus(C,tiles,{textured:true});
  focus.setAppearance({quality});focus.update(camera);
  assert.equal(tiles.dynamicScreenSpaceError,expected);
  focus.update(camera,{rangeOverride:1500});assert.equal(tiles.dynamicScreenSpaceError,true,'hybrid retains its own policy');
 }
});
test('efficient replaces distant photos with silhouettes and draws the rim of the city in slowly, reversible across views',()=>{
 const C=cesium(),camera={positionCartographic:{longitude:2.2,latitude:.65,height:300}};
 C.Cartesian3.clone=(source,result)=>Object.assign(result,source);
 const tiles={aerodtTextureCodec:'bc',aerodtFarError:60};
 const focus=new BuildingTileFocus(C,tiles,{textured:true});
 focus.setAppearance({quality:'balanced'});focus.update(camera,{now:1000});
 const normal=tiles.maximumScreenSpaceError,span=focus.shownRange,radius=tiles.aerodtPhotoCircle.range;
 focus.update(camera,{efficient:true,now:1016});
 assert.ok(tiles.maximumScreenSpaceError>normal);
 assert.ok(tiles.aerodtPhotoCircle.range<radius);
 assert.ok(tiles.aerodtPhotoCircle.range>=900);
 // The districts behind the ring wear the same faces and take over, but nothing goes at once.
 assert.ok(focus.shownRange<span&&focus.shownRange>.98*span);
 for(let now=1100;now<=3100;now+=100)focus.update(camera,{efficient:true,now});
 assert.ok(Math.abs(focus.shownRange-span*LEAN_RANGE_SHARE/FAR_RANGE_SHARE)<1);
 const reduced=tiles.aerodtPhotoCircle.range,coarse=tiles.maximumScreenSpaceError;
 focus.setAppearance({opacity:.7});
 assert.equal(tiles.aerodtPhotoCircle.range,reduced);
 assert.equal(tiles.maximumScreenSpaceError,coarse);
 focus.update(camera,{efficient:true,rangeOverride:1200,now:3200});
 assert.equal(tiles.aerodtPhotoCircle,null);
 assert.equal(focus.shownRange,1200);
 focus.update(camera,{efficient:false,now:3300});
 assert.equal(tiles.aerodtPhotoCircle.range,radius);
 assert.ok(focus.shownRange<span);
 for(let now=3400;now<=5400;now+=100)focus.update(camera,{efficient:false,now});
 assert.equal(focus.shownRange,span);
 assert.equal(tiles.maximumScreenSpaceError,normal);
 assert.equal(focus.quality,'balanced');
 // The page may hand its row over instead (detail_grades.js): the same city, and what a person chose stays as it is.
 focus.update(camera,{now:5500,detail:detailFor('auto',{mode:'auto',tier:'constrained',lean:true}).city});
 assert.equal(tiles.maximumScreenSpaceError,coarse);assert.equal(tiles.aerodtPhotoCircle.range,reduced);
 focus.setAppearance({quality:'wide'});
 assert.equal(tiles.maximumScreenSpaceError,DETAIL.high.city.error*DETAIL.high.city.compressed);
 focus.update(camera,{efficient:true,now:5600});
 assert.equal(tiles.maximumScreenSpaceError,DETAIL.high.city.error*DETAIL.high.city.compressed,'고화질 is never drawn lean');
});
test('unchanged SSE never resets Cesium memory-adjusted LOD (no texture cache thrashing)',()=>{
 const C=cesium();let writes=0,value=10;
 const tiles={show:true,get maximumScreenSpaceError(){return value;},set maximumScreenSpaceError(v){writes++;value=v;}};
 const focus=new BuildingTileFocus(C,tiles),camera={positionCartographic:{longitude:2,latitude:.65}};
 for(let now=0;now<2000;now+=200)focus.update(camera,{now,frameMs:16});
 assert.equal(writes,0,'a no-op property write would evict textures forever');
 focus.setAppearance({quality:'compact'});focus.update(camera);assert.equal(writes,1);
});
test('navigation temporarily relaxes building detail, preserves cache pressure and restores on idle',()=>{
 const C=cesium();let value=10,floor=10,writes=0;
 const tiles={get memoryAdjustedScreenSpaceError(){return floor;},get maximumScreenSpaceError(){return value;},
  set maximumScreenSpaceError(v){writes++;value=v;floor=v;}};
 const focus=new BuildingTileFocus(C,tiles),camera={positionCartographic:{longitude:2,latitude:.65}};
 const shader=focus.shader;focus.update(camera,{height:500,now:0,moving:true});assert.equal(value,16);
 const extent=focus.planes.get(0).distance;
 for(let now=200;now<1000;now+=200)focus.update(camera,{height:500,now,moving:true});assert.equal(writes,1);
 focus.update(camera,{height:500,now:1000,moving:false});assert.equal(value,10);assert.equal(writes,2);
 assert.equal(focus.shader,shader);assert.equal(focus.planes.get(0).distance,extent,'range never shrinks during navigation');
 floor=100;focus.update(camera,{height:500,now:1200,moving:true});focus.update(camera,{height:500,now:1400});
 assert.equal(writes,2,'real memory pressure is never reset by a motion toggle');
});
test('settings keep readable native option backgrounds and offer how strongly the buildings are drawn, nothing the system decides',()=>{
 const css=readFileSync(new URL('../../../platform/web/styles.css',import.meta.url),'utf8');
 assert.match(css,/select option[^}]*background:var\(--adt-color-surface-float\);color:var\(--adt-color-text-1\)/,'the browser\'s own list follows the theme');
 const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
 assert.match(app,/buildingRows\(\{[^}]*ids:\{shown:'buildings',opacity:'building-opacity'\}/);
 // 2026-12-17, the owner: "종류만 선택하게. 밝기, 높이 보정도 공개할 값은 아니잖아". The buildings' detail follows the 화질
 // choice; their distance, tint, brightness and height correction are not rows any more.
 for(const id of ['building-quality','building-distance','building-tint','building-brightness','building-vworld-lift'])assert.doesNotMatch(app,new RegExp(`id:'${id}'`),id);
 assert.match(app,/const buildingLook=values=>\(\{\.\.\.values,quality:buildingDetail\}\);/);
 assert.match(app,/setBuildingAppearance\(buildingLook\(values\)\)/);
 assert.match(app,/buildingDetail=grade\.buildings;/,'the detail is the grade the 화질 choice gives');
});

test('memory floor survives adaptive updates; explicit quality changes reset it only once',()=>{
 const C=cesium();let writes=0,value=18;
 const tiles={memoryAdjustedScreenSpaceError:100,get maximumScreenSpaceError(){return value;},set maximumScreenSpaceError(v){writes++;value=v;}};
 const focus=new BuildingTileFocus(C,tiles),camera={positionCartographic:{longitude:2,latitude:.65}};
 focus.update(camera,{frameMs:16,now:0});assert.equal(writes,0);
 focus.setAppearance({quality:'compact'});assert.equal(writes,1);assert.equal(value,DETAIL.low.city.error);
 focus.setAppearance({quality:'compact',opacity:.55});focus.update(camera,{now:1000});assert.equal(writes,1);
});

test('textured cache pressure converges instead of repeatedly refining and evicting the same tiles',()=>{
 const C=cesium();let value=10,floor=10,writes=0;
 const tiles={get memoryAdjustedScreenSpaceError(){return floor;},get maximumScreenSpaceError(){return value;},
  set maximumScreenSpaceError(v){writes++;value=v;floor=v;}};
 const focus=new BuildingTileFocus(C,tiles,{textured:true}),camera={positionCartographic:{longitude:2,latitude:.65}};
 focus.update(camera,{height:2000,now:0});
 floor=10.824;focus.update(camera,{height:2000,now:200});
 assert.equal(value,10.824);assert.equal(writes,1);
 for(let now=400;now<20000;now+=200){
  // Cesium's recovery cannot descend below maximumScreenSpaceError.
  floor=Math.max(floor/1.02,value);focus.update(camera,{height:2000,now});
 }
 assert.equal(writes,1);assert.equal(value,10.824);
 focus.update(camera,{height:500,now:21000});assert.ok(value<10.824&&value>10,'a new close-up gets its detail back in steps');
 let now=21000;for(;value>10&&now<23000;)focus.update(camera,{height:500,now:now+=200});
 assert.equal(value,10,'a new close-up retries desired detail');
 floor=11;focus.update(camera,{height:500,now:now+=200});assert.equal(value,11);
 for(let i=0;i<40;i++){floor=Math.max(floor/1.02,value);focus.update(camera,{height:500,now:now+=200});}
 assert.equal(value,11,'what did not fit is not tried again by a view that stands still');
 focus.setAppearance({quality:'wide'});assert.equal(value,DETAIL.high.city.error,'explicit quality clears the held floor');
});

test('balanced and compact photo detail stays stable through drag, pause and stop; wide restores distant facades',()=>{
 const camera={positionCartographic:{longitude:2,latitude:.65}};
 for(const codec of ['webp','bc']){
  const tiles={aerodtTextureCodec:codec},focus=new BuildingTileFocus(cesium(),tiles,{textured:true});
  focus.update(camera,{height:500,now:0});
  const settled=tiles.aerodtDetailShape,error=tiles.maximumScreenSpaceError;
  focus.update(camera,{height:500,now:200,moving:true});
  const navigation=tiles.aerodtDetailShape;
  assert.equal(tiles.maximumScreenSpaceError,error,'the closest facade keeps the same texture level');
  assert.equal(navigation,settled,'resident fine tiles do not need new coarse parents on a turn');
  assert.equal(detailFactor(settled,700,15),1);
  assert.ok(detailFactor(settled,4000,180)>detailFactor(settled,4000,15),'towers retain skyline priority');
  focus.update(camera,{height:500,now:400});
  assert.equal(tiles.aerodtDetailShape,navigation);
  focus.update(camera,{height:500,now:600,moving:true});
  focus.update(camera,{height:500,now:800});
  assert.equal(tiles.aerodtDetailShape,navigation);
  focus.update(camera,{height:500,now:1400});
  assert.equal(tiles.aerodtDetailShape,settled);
  assert.equal(tiles.maximumScreenSpaceError,error);
  focus.setAppearance({quality:'wide'});
  assert.ok(detailFactor(tiles.aerodtDetailShape,4000,180)>detailFactor(settled,4000,180));
  assert.ok(detailFactor(tiles.aerodtDetailShape,4000,15)>detailFactor(settled,4000,15));
  focus.setAppearance({quality:'compact'});
  assert.equal(tiles.aerodtDetailShape,settled);
 }
});

test('near-field opacity uses smooth alpha, with an opaque fast path for sharp facade photos',()=>{
 const C=cesium(),tiles={},plain=new BuildingTileFocus(C,tiles);
 assert.equal(plain.shader.translucencyMode,C.CustomShaderTranslucencyMode.TRANSLUCENT);
 assert.match(plain.shader.fragmentShaderText,/material.alpha \*= coverage/);
 assert.match(plain.shader.fragmentShaderText,/material.diffuse = vec3/);
 plain.setAppearance({opacity:1});assert.equal(plain.shader.translucencyMode,C.CustomShaderTranslucencyMode.INHERIT);
 const photo=new BuildingTileFocus(C,{}, {textured:true});photo.setAppearance({opacity:.9});
 assert.equal(photo.shader.uniforms.u_buildingOpacity.value,1);
 assert.equal(photo.shader.translucencyMode,C.CustomShaderTranslucencyMode.INHERIT);
 assert.doesNotMatch(photo.shader.fragmentShaderText,/material.diffuse = vec3/,'facade photos keep their original colour');
 const old=photo.shader;photo.setAppearance({opacity:.55});assert.equal(old.dead,true);
 assert.equal(photo.shader.translucencyMode,C.CustomShaderTranslucencyMode.TRANSLUCENT);
});

test('automatic distance widens continuously with height, independently of texture detail',()=>{
 assert.equal(buildingRange('auto',0),8000);assert.equal(buildingRange('auto',10000),24000);
 assert.equal(buildingRange('auto',20000),40000);assert.equal(buildingRange('auto',1e7),40000);
 assert.equal(buildingRange('city',0),20000);assert.equal(buildingRange('near',20000),8000);
 assert.equal(buildingRange('metro',0),40000);assert.equal(buildingRange('bad',NaN),8000);
 for(const h of [0,900,5000,7500])assert.equal(buildingAltitudeFade(h),1);
 assert.ok(buildingAltitudeFade(9000)>0&&buildingAltitudeFade(9000)<1);
 for(const h of [10500,24000,120000])assert.equal(buildingAltitudeFade(h),0,'from there on houses are confetti: the land shows its towns itself');
});

test('long scheduling gaps do not repeatedly degrade building detail',()=>{
 const tiles={},focus=new BuildingTileFocus(cesium(),tiles),camera={positionCartographic:{longitude:2,latitude:.65}};
 for(let now=0;now<30000;now+=1000)focus.update(camera,{frameMs:1000,now});
 assert.equal(focus.extraError,0);assert.equal(tiles.maximumScreenSpaceError,10);
});

test('returning from an overview resets a stranded memory floor once, never every stationary frame',()=>{
 const C=cesium();let writes=0,value=16;
 const tiles={memoryAdjustedScreenSpaceError:800,get maximumScreenSpaceError(){return value;},set maximumScreenSpaceError(v){writes++;value=v;}};
 const focus=new BuildingTileFocus(C,tiles),camera={positionCartographic:{longitude:2,latitude:.65}};
 focus.update(camera,{height:20000,now:0});assert.equal(writes,0);
 focus.update(camera,{height:6000,now:4000});assert.equal(writes,1);
 for(let now=4200;now<30000;now+=200)focus.update(camera,{height:6000,now});
 assert.equal(writes,1,'retained wide-view memory must not turn a static view into a download loop');
 focus.update(camera,{height:6000,now:31000,view:null});assert.equal(writes,1);
 focus.update(camera,{height:220,now:32000});assert.equal(writes,2,'next meaningful close-up gets its own LOD decision');
});

test('tilt targets visible ground ahead, reverses with heading, and bounds a horizon outlier',()=>{
 const base={longitude:126.978,latitude:37.5635,height:550,pitch:-25*Math.PI/180,heading:0};
 const north=buildingGroundFocus(base,8000),south=buildingGroundFocus({...base,heading:Math.PI},8000);
 assert.ok(north.latitude>base.latitude+.01);assert.ok(south.latitude<base.latitude-.01);
 const high=buildingGroundFocus({...base,height:20000},40000);
 assert.ok(high.offset>30000);assert.ok(high.offset<=32000.001);
 const sky=buildingGroundFocus(base,8000,{longitude:127,latitude:39});
 assert.ok(sky.offset<=6400.001,'a distant horizon never steals the request budget');
 const vertical=buildingGroundFocus({...base,pitch:-Math.PI/2},8000);
 assert.ok(vertical.offset<1e-6);
});

test('visible ground pick prefers centre then lower screen, not a distant view rectangle or roof',()=>{
 const C=cesium(),pixels=[];
 C.Cartesian2=class{constructor(x,y){Object.assign(this,{x,y});}};
 C.Cartographic={fromCartesian:p=>p};C.Ellipsoid={WGS84:{}};
 const viewer={canvas:{clientWidth:1000,clientHeight:600},scene:{globe:{pick:ray=>ray.y>300?{longitude:127*Math.PI/180,latitude:37.59*Math.PI/180}:undefined}},
  camera:{positionCartographic:{longitude:126.978*Math.PI/180,latitude:37.56*Math.PI/180,height:1000},
    getPickRay:p=>{pixels.push(p);return p;},pickEllipsoid:()=>undefined,
    frustum:{computeCullingVolume:()=>({computeVisibility:()=>0})}}};
 const view=cameraBuildingView(C,viewer);assert.equal(pixels.length,2);
 assert.ok(Math.abs(view.longitude-127)<1e-9);assert.ok(Math.abs(view.latitude-37.59)<1e-9);
 assert.equal(view.range,9600);
});

test('a city seen from some kilometres keeps its tiles, and the overview above it has them fetched but not drawn',async()=>{
 const mb=1024*1024,tiles={show:false,cacheBytes:192*mb,totalMemoryUsageInBytes:300*mb};let calls=0;
 const frame=()=>{tiles.totalMemoryUsageInBytes=Math.min(tiles.totalMemoryUsageInBytes,tiles.cacheBytes);};
 const layer=new BuildingLayer({load:async()=>{calls++;return tiles;},attach:()=>{},nearMetres:BUILDING_NEAR_HEIGHT,farMetres:BUILDING_FAR_HEIGHT,loadMetres:BUILDING_LOAD_HEIGHT});
 layer.update(24000);await new Promise(setImmediate);assert.equal(calls,1,'what the city begins with is there before the way down');assert.equal(tiles.show,false);
 for(const h of [10000,8000,900,11000]){layer.update(h);assert.equal(tiles.show,true);}
 assert.equal(calls,1);layer.update(130000,0);assert.equal(tiles.show,false);assert.equal(tiles.cacheBytes,192*mb);
 for(let now=15001;now<20000;now+=200){layer.update(130000,now);frame();}
 assert.equal(tiles.totalMemoryUsageInBytes,0,'sustained orbital views eventually release the cache');
});

test('ground-space shader and clip box share the same forward focus; height hides no city that is more than confetti',()=>{
 const C=cesium(),tiles={},focus=new BuildingTileFocus(C,tiles,{textured:true});
 const camera={positionCartographic:{longitude:126.978*Math.PI/180,latitude:37.56*Math.PI/180,height:7400},pitch:-.44,heading:0};
 focus.setAppearance({quality:'compact',distance:'metro'});focus.update(camera);
 const shader=focus.shader;
 assert.ok(focus.view.latitude>37.69);assert.equal(shader.uniforms.u_buildingRange.value,40000);
 assert.deepEqual(shader.uniforms.u_buildingFocus.value,tiles.clippingPlanes.modelMatrix.b.origin);
 assert.equal(shader.uniforms.u_buildingAltitudeFade.value,1);assert.equal(tiles.cacheBytes,384*1024*1024,'compact photos: 96 x 4 MB');
 assert.match(shader.fragmentShaderText,/positionWC - u_buildingFocus/);
 assert.doesNotMatch(shader.fragmentShaderText,/length\(fsInput.attributes.positionEC\)/);
 focus.setAppearance({distance:'city'});assert.equal(focus.shader,shader,'distance changes uniforms, not GPU programs');
 assert.equal(shader.uniforms.u_buildingRange.value,20000);
});
test('stationary view reuses expensive ground/frustum work but motion, resize and terrain invalidate it',()=>{
 const C=cesium(),cache=new BuildingViewCache(C);
 const viewer={canvas:{clientWidth:1000,clientHeight:600},scene:{globe:{tilesLoaded:true}},terrainProvider:{},
   camera:{heading:0,pitch:-.5,roll:0,positionCartographic:{longitude:2.2,latitude:.65},frustum:{fov:1,computeCullingVolume:()=>({computeVisibility:()=>0})}}};
 const options={height:500,distance:'auto'},first=cache.read(viewer,options,0);
 for(let now=200;now<5000;now+=200)assert.equal(cache.read(viewer,options,now),first);
 assert.equal(cache.scans,1,'24 redundant ground scans avoided');
 viewer.camera.heading=.1;assert.notEqual(cache.read(viewer,options,4801),first);
 viewer.canvas.clientWidth=1100;cache.read(viewer,options,4802);assert.equal(cache.scans,3);
 viewer.scene.globe.tilesLoaded=false;cache.read(viewer,options,4803);
 cache.read(viewer,options,5000);assert.equal(cache.scans,4);
 cache.read(viewer,options,5500);assert.equal(cache.scans,5);
 viewer.scene.globe.tilesLoaded=true;cache.read(viewer,options,5501);assert.equal(cache.scans,6);
 viewer.terrainProvider={};cache.read(viewer,options,5502);assert.equal(cache.scans,7);
 cache.read(viewer,{...options,distance:'metro'},5503);assert.equal(cache.view.range,40000);
});

test('a missing textured provider preserves the disabled marker without a second fetch', async () => {
 const C={...cesium(),Resource:class{},Credit:class{},Cesium3DTileset:{fromUrl:async()=>{throw {statusCode:404};}}};
 await assert.rejects(loadVWorldBuildings(C),e=>e.disabled===true);
});

// 2026-09-23: V-World LOD levels differ only in facade texel density, and a BC
// tile carries one level's worth more texels than a WebP one (x2 was the same
// look); the operator's preset keeps distant facades sharper at x1.6.
test('a BC facade tileset refines less than WebP (x1.6); WebP and OSM keep their error',()=>{
 const make=codec=>{const C=cesium(),tiles={aerodtTextureCodec:codec,tilesLoaded:true},focus=new BuildingTileFocus(C,tiles,{textured:true});
   focus.update({positionCartographic:{longitude:2,latitude:.6}},{frameMs:16,now:0});return {tiles,focus};};
 assert.equal(make('bc').tiles.maximumScreenSpaceError,16);
 assert.equal(make('webp').tiles.maximumScreenSpaceError,10);
 const osm={aerodtTextureCodec:'bc'};new BuildingTileFocus(cesium(),osm).update({positionCartographic:{longitude:2,latitude:.6}},{frameMs:16,now:0});
 assert.equal(osm.maximumScreenSpaceError,10,'only textured tilesets');
 const {tiles,focus}=make('bc');focus.setAppearance({quality:'compact'});assert.equal(tiles.maximumScreenSpaceError,DETAIL.low.city.error*1.6);
});

test('slow frames while a textured view loads do not coarsen it; a settled slow view still does',()=>{
 const tiles={aerodtTextureCodec:'bc',tilesLoaded:false},focus=new BuildingTileFocus(cesium(),tiles,{textured:true});
 const camera={positionCartographic:{longitude:2,latitude:.6}};
 for(let now=0;now<=20000;now+=500)focus.update(camera,{frameMs:60,now});
 assert.equal(focus.extraError,0,'loading work is not render pressure');assert.equal(tiles.maximumScreenSpaceError,16);
 tiles.tilesLoaded=true;
 for(let now=20500;now<=25500;now+=500)focus.update(camera,{frameMs:60,now});
 assert.equal(focus.extraError,4);assert.equal(tiles.maximumScreenSpaceError,20);
});

test('a 32 Hz remote display is judged at its own cadence for BC facades: no ratchet, and added error recovers',()=>{
 const tiles={tilesLoaded:true,aerodtTextureCodec:'bc'},focus=new BuildingTileFocus(cesium(),tiles,{textured:true}),camera={positionCartographic:{longitude:2,latitude:.6}};
 // Before the display is known, a sustained 60 ms frame is overload at the 60 FPS target.
 for(let now=0;now<=4400;now+=200)focus.update(camera,{frameMs:60,now});
 assert.equal(focus.extraError,4);
 // The display never shows faster than 31.25 ms: that is its best, and it is "fast".
 for(let now=4600;now<=17000;now+=200)focus.update(camera,{frameMs:31.25,now});
 assert.equal(focus.extraError,0,'recovered; a 23 ms threshold would never have been met');
 // A settled 43 ms view is not overload at 32 Hz (1.5 x 31.25 = 47 ms), so it stays sharp.
 for(let now=17200;now<=40000;now+=200)focus.update(camera,{frameMs:43,now});
 assert.equal(focus.extraError,0);assert.equal(tiles.maximumScreenSpaceError,16);
 for(let now=40200;now<=43000;now+=200)focus.update(camera,{frameMs:55,now});
 assert.equal(focus.extraError,2,'real overload at that cadence still coarsens');
});

test('WebP facades and OSM keep the old ratchet exactly (their texture memory cannot take detail back)',()=>{
 for(const [tiles,options] of [[{tilesLoaded:false,aerodtTextureCodec:'webp'},{textured:true}],[{tilesLoaded:false},{}]]){
  const focus=new BuildingTileFocus(cesium(),tiles,options),camera={positionCartographic:{longitude:2,latitude:.6}};
  for(let now=0;now<=4400;now+=200)focus.update(camera,{frameMs:60,now});
  assert.equal(focus.extraError,4,'loading frames still count');
  for(let now=4600;now<=17000;now+=200)focus.update(camera,{frameMs:31.25,now});
  assert.equal(focus.extraError,4,'a 31 ms display frame is not below the 23 ms recovery threshold');
  assert.equal(focus.displayMs??null,null,'no display cadence is inferred');
 }
});

test('BC keeps a smaller cold city without shrinking the budget for the current view',()=>{
 const mb=1024*1024;
 for(const [quality,base] of [['compact',96],['balanced',192],['wide',256]]){
  const tiles={...buildingTileOptions(cesium(),{textured:true}),aerodtTextureCodec:'bc',tilesLoaded:false};
  const focus=new BuildingTileFocus(cesium(),tiles,{textured:true});
  focus.setAppearance({quality});
  const total=buildingCacheBytes(quality,true)+128*mb;
  assert.equal(tiles.cacheBytes,base*mb);
  assert.equal(tiles.cacheBytes+tiles.maximumCacheOverflowBytes,total);
  tiles.totalMemoryUsageInBytes=base*2*mb;
  const camera={positionCartographic:{longitude:2,latitude:.6}};
  for(let now=0;now<=4400;now+=200)focus.update(camera,{frameMs:60,now});
  assert.equal(focus.extraError,0,'visible tiles above the cold target still have room while loading');
  tiles.totalMemoryUsageInBytes=total;
  for(let now=4800;now<=9200;now+=200)focus.update(camera,{frameMs:60,now});
  assert.ok(focus.extraError>0,'a genuinely full view can still adapt');
  focus.setAppearance({quality,opacity:.8});
  assert.equal(tiles.cacheBytes+tiles.maximumCacheOverflowBytes,total);
 }
});
test('about one place the BC city keeps what a turn needs, a flight or a lean display only the cold amount',()=>{
 const mb=1024*1024,total=896*mb,at=(lon,lat)=>({positionCartographic:{longitude:lon*Math.PI/180,latitude:lat*Math.PI/180}});
 const run=(extra={},fly=0)=>{
  const tiles={...buildingTileOptions(cesium(),{textured:true}),aerodtTextureCodec:'bc',
   _selectedTiles:Array.from({length:100},()=>({content:{geometryByteLength:.4*mb,texturesByteLength:1.6*mb,batchTableByteLength:0}}))};
  const focus=new BuildingTileFocus(cesium(),tiles,{textured:true});focus.setAppearance();
  let now=0;const pass=seconds=>{for(const end=now+seconds*1000;now<end;now+=200){
   focus.update(at(127+fly*now/1000,37.5),{height:900,frameMs:33,targetFps:30,now,...extra});
   assert.equal(tiles.cacheBytes+tiles.maximumCacheOverflowBytes,total);}};
  return {tiles,focus,pass};
 };
 const still=run();still.pass(4);assert.equal(still.tiles.cacheBytes,192*mb,'a short stop changes nothing');
 still.pass(20);assert.equal(still.tiles.cacheBytes,500*mb);
 still.focus.setAppearance({opacity:.8});assert.equal(still.tiles.cacheBytes,500*mb,'a saved setting that comes again drops nothing');
 const flight=run({},60/88000);flight.pass(60);assert.equal(flight.tiles.cacheBytes,192*mb);
 const lean=run({efficient:true});lean.pass(60);assert.equal(lean.tiles.cacheBytes,192*mb);
 const hybrid=run({rangeOverride:2000});hybrid.pass(60);assert.equal(hybrid.tiles.cacheBytes,192*mb);
});
test('a small computer keeps no more of the city than before, also where the browser does not say how much memory it has',()=>{
 const pc=(navigator,isSecureContext)=>littleMemory({navigator,isSecureContext});
 assert.equal(pc({deviceMemory:4,hardwareConcurrency:8},true),true);assert.equal(pc({deviceMemory:8,hardwareConcurrency:4},true),false);
 // Another computer on the network has the page by http: no `deviceMemory` there (Edge 2026-12-29).
 assert.equal(pc({hardwareConcurrency:4},false),true);assert.equal(pc({hardwareConcurrency:16},false),false);
 // A browser that never says (Firefox, Safari), and no browser at all.
 assert.equal(pc({hardwareConcurrency:4},true),false);assert.equal(littleMemory({}),false);
});
test('the BC idle policy leaves plain and WebP loading budgets alone',()=>{
 for(const textured of [false,true]){
  const tiles={...buildingTileOptions(cesium(),{textured}),aerodtTextureCodec:'webp'};
  const focus=new BuildingTileFocus(cesium(),tiles,{textured});
  focus.setAppearance({quality:'wide'});
  assert.equal(tiles.cacheBytes,buildingCacheBytes('wide',textured));
  assert.equal(tiles.maximumCacheOverflowBytes,(textured?128:64)*1024*1024);
 }
});

test('a BC view over its memory budget may still coarsen while it loads',()=>{
 const tiles={tilesLoaded:false,aerodtTextureCodec:'bc',cacheBytes:384*1024*1024,totalMemoryUsageInBytes:500*1024*1024},focus=new BuildingTileFocus(cesium(),tiles,{textured:true});
 const camera={positionCartographic:{longitude:2,latitude:.6}};
 for(let now=0;now<=4600;now+=200)focus.update(camera,{frameMs:60,now});
 assert.ok(tiles.cacheBytes<tiles.totalMemoryUsageInBytes);
 assert.equal(focus.extraError,4,'the load is the pressure: fewer tiles, as before');
});

test('photo facades get no extra haze of ours; plain grey blocks keep theirs',()=>{
 const C=cesium();
 const photo=new BuildingTileFocus(C,{},{textured:true}).shader.fragmentShaderText;
 const plain=new BuildingTileFocus(C,{}).shader.fragmentShaderText;
 assert.ok(!/u_buildingHazeStrength\)/.test(photo)&&!/float haze/.test(photo),'photos are left to Cesium\'s own atmosphere');
 assert.match(photo,/buildingPhotoShade\(/,'the photo shading stays');
 assert.match(photo,/smoothstep\(u_buildingRange \* 0\.95, u_buildingRange \* 0\.97/,'photos fade out over a narrow edge of the circle');
 assert.match(plain,/smoothstep\(u_buildingRange \* 0\.72, u_buildingRange \* 0\.98/,'grey blocks keep the wide edge');
 assert.match(plain,/float haze = smoothstep\(u_buildingHazeDistance \* 0\.2/);
 assert.match(plain,/haze \* u_buildingHazeStrength\)/);
});

test('minified facade photos use the stable pixel footprint and stay within the joined texture border',()=>{
 const focus=new BuildingTileFocus(cesium(),{},{textured:true}),shader=focus.shader;
 const camera={positionWC:{x:2,y:1,z:4},positionCartographic:{height:170}};
 focus.setCityLight(camera,.25,true,{look:{softEdges:true}});
 assert.ok(shader.uniforms.u_cityFilter.value>0);
 const text=shader.fragmentShaderText;
 assert.match(text,/photoScale > 1\.0/);
 assert.match(text,/3\.0 \/ max\(3\.0, max\(length\(tapA\), length\(tapB\)\)\)/);
 assert.match(text,/photoAt - tapB/);
 assert.doesNotMatch(text,/czm_frameNumber/);
 focus.setCityLight(camera,.25,true,{look:{softEdges:false}});
 assert.equal(shader.uniforms.u_cityFilter.value,0);
 assert.equal(shader,focus.shader);
});
test('photo roofs use the actual direct share even when noon illumination exceeds the old upper clip',()=>{
 const focus=new BuildingTileFocus(cesium(),{},{textured:true});
 const camera={positionCartographic:{longitude:2.2,latitude:.65,height:350}};
 const key=focus.shader;
 for(const direct of [1,.15,.7025,0]){
   focus.update(camera,{direct});
   assert.equal(focus.shader.uniforms.u_buildingDirect.value,direct);
   assert.equal(focus.shader,key);
 }
 assert.match(key.fragmentShaderText,/float direct = clamp\(u_buildingDirect/);
 focus.setAppearance({opacity:.32});assert.equal(focus.shader.uniforms.u_buildingDirect.value,0);
});

test('only city cameras light photo facades, uniforms follow the eye at render cadence without a shader rebuild',()=>{
 const C=cesium(), tiles={aerodtTextureCodec:'bc'};
 const focus=new BuildingTileFocus(C,tiles,{textured:true});
 const camera={positionWC:{x:-3030312.215,y:4020402.035,z:3800421.11},positionCartographic:{longitude:2.2,latitude:.65,height:365.125}};
 const shader=focus.shader;
 assert.equal(shader.uniforms.u_cityNight.value,0);
 focus.setCityLight(camera,1);
 assert.equal(shader.uniforms.u_cityNight.value,1);
 const first={...shader.uniforms.u_cityEye.value};
 assert.equal(first.z,365.125);
 camera.positionWC.x+=.03125;
 focus.setCityLight(camera,.8);
 const second=shader.uniforms.u_cityEye.value;
 assert.ok(Math.abs(second.x-first.x+.79335334*.03125)<1e-7,'a centimetre in the world is not rounded away');
 assert.equal(shader.uniforms.u_cityNight.value,.8);
 assert.equal(focus.shader,shader);
 assert.match(shader.fragmentShaderText,/nightFacade\(/);
 assert.match(shader.fragmentShaderText,/dFdx\(point\)/);
 assert.doesNotMatch(shader.fragmentShaderText,/czm_frameNumber|u_time/);
 focus.setAppearance({opacity:.46});
 assert.equal(focus.shader.uniforms.u_cityNight.value,.8);
 focus.setCityLight(camera,0);assert.equal(focus.shader.uniforms.u_cityNight.value,0);
 const grey=new BuildingTileFocus(C,{});
 assert.doesNotMatch(grey.shader.fragmentShaderText,/nightFacade|u_cityEye/);
});

test('the original photograph remains available outside the UAM daylight material',()=>{
 const focus=new BuildingTileFocus(cesium(),{aerodtTextureCodec:'bc'},{textured:true});
 const shader=focus.shader,cam={positionWC:{x:21,y:55,z:69},positionCartographic:{height:218}};
 assert.equal(shader.uniforms.u_citySky.value,0);
 focus.setCityLight(cam,0,true);
 assert.equal(shader.uniforms.u_citySky.value,1);
 assert.equal(shader.uniforms.u_cityNight.value,0);
 assert.equal(shader.uniforms.u_cityEye.value.z,218);
 assert.match(shader.fragmentShaderText,/dayFacade\(/);
 focus.setCityLight(cam,0,false);
 assert.equal(shader.uniforms.u_citySky.value,0);assert.equal(focus.shader,shader);
});

test('architectural lighting is limited to textured vertical walls and stays on world grid when the camera turns',()=>{
 const C=cesium(),photo=new BuildingTileFocus(C,{aerodtTextureCodec:'bc'},{textured:true});
 const glass=photo.shader.fragmentShaderText;
 assert.match(glass,/facadeWash\(point,/);
 assert.match(glass,/glazingReflection\(/);
 assert.match(glass,/vertical\*emission/);
 assert.doesNotMatch(glass,/gl_FragCoord.*(?:paneNoise|facadeWash)|samplerCube|u_time|czm_frameNumber/);
 const grey=new BuildingTileFocus(C,{});
 assert.doesNotMatch(grey.shader.fragmentShaderText,/glazingReflection|facadeWash/);
});

test('weather on the 3D photo layer follows the same look and never recompiles it',()=>{
 const C=cesium(),photo=new BuildingTileFocus(C,{aerodtTextureCodec:'bc'},{textured:true});
 const shader=photo.shader,camera={positionWC:{x:0,y:2,z:3},positionCartographic:{height:140}};
 const rain={overcast:1,precipitation:{rain:.7,snow:0}};
 photo.setCityLight(camera,.8,true,rain);
 assert.deepEqual({...shader.uniforms.u_cityWeather.value},{x:1,y:.7,z:0});
 photo.setCityLight(camera,0,true,{overcast:.62,precipitation:{rain:.15,snow:.4}});
 assert.deepEqual({...shader.uniforms.u_cityWeather.value},{x:.62,y:.15,z:.4});
 photo.setCityLight(camera,0,false,rain);
 assert.deepEqual({...shader.uniforms.u_cityWeather.value},{x:0,y:0,z:0});
 assert.equal(shader,photo.shader);
});

test('single flight binds city windows to each real camera and keeps the two exposures independent',async()=>{
  const {FacadeLight,CITY_PHOTO_SHADE}=await import('../../../visualization/web/building_streaming.js');
  const C=cesium();
  const view=()=>{
    const light=new FacadeLight(C);
    const shader=new C.CustomShader({uniforms:light.uniforms(C),fragmentShaderText:CITY_PHOTO_SHADE});
    return {light,shader,u:shader.uniforms};
  };
  const pilot=view(),camera=view();
  const at={positionWC:{x:-3030312.215,y:4020402.035,z:3800421.11},positionCartographic:{height:98}};
  pilot.light.update(pilot.shader,at,1,true,{overcast:.1,precipitation:{rain:.3}});
  assert.equal(pilot.u.u_cityNight.value,1);
  assert.equal(pilot.u.u_cityEye.value.z,98);
  assert.equal(pilot.u.u_cityWeather.value.y,.3);
  assert.equal(camera.u.u_cityNight.value,0);
  assert.match(CITY_PHOTO_SHADE,/nightFacade\(/);
  pilot.light.update(pilot.shader,at,0,false);
  assert.equal(pilot.u.u_cityNight.value,0);
  assert.equal(pilot.u.u_cityWeather.value.y,0);
});

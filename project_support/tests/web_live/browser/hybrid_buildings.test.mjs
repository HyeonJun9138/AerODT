import test from 'node:test';
import assert from 'node:assert/strict';
import {HybridBuildingCoordinator,HYBRID_REGION_LIMIT,HYBRID_MASK_GLSL,HYBRID_LEAD,validCoverageRegion,hybridDistance,hybridCenter} from '../../../../digital_twin/visualization/web/hybrid_buildings.js';
import {BuildingTileFocus} from '../../../../digital_twin/visualization/web/building_streaming.js';
import {VWorldBuildingLayer} from '../../../../digital_twin/visualization/web/vworld_building_layer.js';
class Event{
  listeners=new Set();
  addEventListener(fn){this.listeners.add(fn);return()=>this.listeners.delete(fn);}
  raiseEvent(...args){for(const fn of this.listeners)fn(...args);}
}
const radians=value=>value*Math.PI/180;
function cesium(){
  class Cartesian3{
    constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static fromRadians(lon,lat,height=0,ellipsoid,result=new Cartesian3()){
      const radius=6378137+height;Object.assign(result,{x:radius*Math.cos(lat)*Math.cos(lon),y:radius*Math.cos(lat)*Math.sin(lon),z:radius*Math.sin(lat)});return result;
    }
    static fromDegrees(lon,lat,height){return this.fromRadians(radians(lon),radians(lat),height);}
  }
  return {Cartesian3,Cartesian4:class{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}},
    Math:{toDegrees:value=>value*180/Math.PI},UniformType:{FLOAT:0,VEC3:1,VEC4:2},
    Matrix4:class{static inverse(value,out){return Object.assign(out,{inverseOf:value});}static multiply(a,b,out){return Object.assign(out,{a,b});}},
    Transforms:{eastNorthUpToFixedFrame:origin=>({origin})},
    ClippingPlane:class{constructor(normal,distance){Object.assign(this,{normal,distance});}},
    ClippingPlaneCollection:class{constructor(options){Object.assign(this,options);this.modelMatrix={};}get length(){return this.planes.length;}get(i){return this.planes[i];}},
    CustomShader:class{constructor(options){Object.assign(this,options);}setUniform(key,value){this.uniforms[key].value=value;}destroy(){this.dead=true;}isDestroyed(){return !!this.dead;}},
    PerInstanceColorAppearance:class{constructor(options){Object.assign(this,options);}},CustomShaderTranslucencyMode:{INHERIT:0,TRANSLUCENT:1}};
}
function harness(){
  const C=cesium(),scene={preRender:new Event(),primitives:{},requestRender(){}},footprints=new VWorldBuildingLayer({C,scene});
  const tileset={tileVisible:new Event(),show:true,clippingPolygons:{preserve:'vertiports'}},focus=new BuildingTileFocus(C,tileset,{textured:true});
  const coordinator=new HybridBuildingCoordinator({C,scene,footprints});coordinator.attach(focus);
  coordinator.update({view:{longitude:126.98,latitude:37.56,range:20000,offset:800},distance:1500});coordinator.setEnabled(true);
  return {C,scene,footprints,tileset,focus,coordinator};
}
function tile(lon=126.98,lat=37.56,size=.001){return {content:{geometryByteLength:5000},
  extras:{aerodtCoverageRegion:[radians(lon-size),radians(lat-size),radians(lon+size),radians(lat+size),0,100]}};}
// CPU oracle for the shared shader ownership rule, evaluated in the same ENU
// rectangle plane. This checks observable handoff without mocking a tile as
// loaded merely because its container tileset finished requesting.
function ownership(coordinator,x,y,threshold=.5){
  const values=coordinator.values,c=values.u_hybridControl;let amount=0;
  if(c.x>.5){
    const distance=Math.hypot(x,y),t=Math.max(0,Math.min(1,(distance-c.z*.8)/(c.z*.2))),fade=1-t*t*(3-2*t);
    for(let i=0;i<c.y;i++){const r=values[`u_hybridRegion${i}`];if(x>=r.x&&y>=r.y&&x<=r.z&&y<=r.w){amount=fade;break;}}
  }
  return {photo:c.x>.5&&amount>=threshold,plain:c.x<.5||amount<threshold};
}
test('only actual visible bounded binary geometry removes fallback, in the same frame',()=>{
  const {coordinator,tileset,scene,focus,footprints}=harness(),visible=tile();
  scene.preRender.raiseEvent();assert.deepEqual(ownership(coordinator,0,0),{photo:false,plain:true});
  tileset.tilesLoaded=true;assert.equal(coordinator.stats.visibleRegions,0,'container readiness is not coverage');
  tileset.tileVisible.raiseEvent({content:{geometryByteLength:0},extras:visible.extras});
  tileset.tileVisible.raiseEvent({content:{geometryByteLength:10000}});
  tileset.tileVisible.raiseEvent(tile(126.98,37.56,.1));
  assert.equal(coordinator.stats.visibleRegions,0);assert.equal(coordinator.stats.rejectedRegions,3);
  tileset.tileVisible.raiseEvent(visible);assert.equal(coordinator.stats.visibleRegions,1);
  assert.deepEqual(ownership(coordinator,0,0),{photo:true,plain:false});
  assert.equal(focus.shader.uniforms.u_hybridControl.value,coordinator.values.u_hybridControl);
  assert.equal(footprints.uniforms.u_hybridControl,coordinator.values.u_hybridControl,'both draw passes read the very same current-frame vector');
  tileset.tileVisible.raiseEvent(visible);assert.equal(coordinator.stats.visibleRegions,1,'duplicate traversal reports do not consume slots');
  scene.preRender.raiseEvent();assert.deepEqual(ownership(coordinator,0,0),{photo:false,plain:true},'unloaded/offscreen tiles restore fallback immediately');
});
test('distance clipping limits real tile requests while ordinary haze and vertiport clipping survive',()=>{
  const {coordinator,focus,tileset,C}=harness(),polygons=tileset.clippingPolygons;
  const camera={positionCartographic:{longitude:radians(126.97),latitude:radians(37.55),height:500},pitch:-.5,heading:0};
  focus.setAppearance({distance:'city'});focus.update(camera,{view:coordinator.view});
  assert.equal(focus.planes.get(0).distance,1500);assert.equal(focus.shader.uniforms.u_buildingRange.value,1500);
  assert.equal(focus.shader.uniforms.u_buildingHazeDistance.value,20800);
  assert.deepEqual(focus.shader.uniforms.u_buildingFocus.value,C.Cartesian3.fromDegrees(126.98,37.56,0));
  const shader=focus.shader;coordinator.update({view:coordinator.view,distance:3000});focus.update(camera,{view:coordinator.view});
  assert.equal(focus.planes.get(0).distance,3000);assert.equal(focus.shader,shader,'moving distance changes uniforms, not programs');
  assert.equal(tileset.clippingPolygons,polygons);
  coordinator.setEnabled(false);focus.update(camera,{view:coordinator.view});assert.equal(focus.planes.get(0).distance,20000);
});
test('near feather is complementary, horizontal, and distant/uncovered plain buildings remain',()=>{
  const {coordinator,tileset,scene}=harness();scene.preRender.raiseEvent();
  // Valid tile region spans the entire transition band on the east side.
  tileset.tileVisible.raiseEvent(tile(126.995,37.56,.01));
  for(let x=0;x<=2000;x+=37)for(let sample=0;sample<16;sample++){
    const ownershipAt=ownership(coordinator,x,0,(sample+.5)/16);
    assert.notEqual(ownershipAt.photo,ownershipAt.plain,'exactly one representation owns each sample');
  }
  assert.equal(ownership(coordinator,1900,0).plain,true);assert.equal(ownership(coordinator,-1200,0).plain,true);
  assert.match(HYBRID_MASK_GLSL,/dot\(delta, u_hybridEast\)/);assert.match(HYBRID_MASK_GLSL,/dot\(delta, u_hybridNorth\)/);
  assert.ok(HYBRID_MASK_GLSL.indexOf('amount <= 0.0')<HYBRID_MASK_GLSL.indexOf('hybridInside(p,'),'distant fragments never scan region slots');
  // Blocks of 16 guarded by the live count, branch-free inside (fast to
  // compile on Direct3D); a slot at or past the count contributes nothing.
  assert.equal((HYBRID_MASK_GLSL.match(/if \(u_hybridControl\.y > \d+\.5\) \{/g)??[]).length,HYBRID_REGION_LIMIT/16);
  assert.match(HYBRID_MASK_GLSL,/if \(u_hybridControl\.y > 16\.5\) \{/,'a block is skipped when the count does not reach it');
  assert.match(HYBRID_MASK_GLSL,/hybridInside\(p, u_hybridRegion17\) \* step\(17\.5, u_hybridControl\.y\)/,'scan ends after the actual count');
  assert.doesNotMatch(HYBRID_MASK_GLSL,/return amount;/,'no early return per slot');
});
test('camera teleports invalidate coverage and selection is bounded without stale masks',()=>{
  const {coordinator,scene,tileset}=harness();scene.preRender.raiseEvent();
  for(let i=0;i<HYBRID_REGION_LIMIT+20;i++)tileset.tileVisible.raiseEvent(tile());
  assert.equal(coordinator.stats.visibleRegions,HYBRID_REGION_LIMIT);assert.equal(coordinator.stats.overflowRegions,20);
  const vector=coordinator.values.u_hybridRegion0;
  coordinator.update({view:{longitude:127.1,latitude:37.6,range:20000},distance:1000});scene.preRender.raiseEvent();
  tileset.tileVisible.raiseEvent(tile());assert.equal(coordinator.stats.visibleRegions,0,'old region lies outside the newly clipped near view');
  tileset.tileVisible.raiseEvent(tile(127.1,37.6));assert.equal(coordinator.stats.visibleRegions,1);assert.equal(coordinator.values.u_hybridRegion0,vector);
  assert.deepEqual(ownership(coordinator,0,0),{photo:true,plain:false});
});
test('disable, hidden tileset and destroy always restore plain fallback and release listeners',()=>{
  const {coordinator,scene,tileset,focus,footprints}=harness();scene.preRender.raiseEvent();tileset.tileVisible.raiseEvent(tile());
  coordinator.setEnabled(false);assert.equal(ownership(coordinator,0,0).plain,true);assert.equal(focus.rangeOverride,null);
  coordinator.setEnabled(true);tileset.show=false;scene.preRender.raiseEvent();tileset.tileVisible.raiseEvent(tile());assert.equal(coordinator.stats.visibleRegions,0);
  coordinator.destroy();assert.equal(tileset.tileVisible.listeners.size,0);assert.equal(scene.preRender.listeners.size,0);
  assert.equal(footprints.uniforms.u_hybridControl.x,0);
  assert.equal(focus.shader.uniforms.u_hybridControl,undefined,'the plain shader carries no mask uniforms at all');
  assert.doesNotMatch(focus.shader.fragmentShaderText,/hybridPhotoCoverage/);
});
test('mask metadata and user distances reject invalid or overly broad coverage',()=>{
  assert.equal(validCoverageRegion(tile().extras.aerodtCoverageRegion),true);
  for(const region of [undefined,[],[1,2,3,4],[0,0,NaN,.1],[0,0,1,1],[.1,0,0,.1]])assert.equal(validCoverageRegion(region),false);
  assert.equal(hybridDistance(NaN),1500);assert.equal(hybridDistance(Infinity),1500);assert.equal(hybridDistance(100),500);assert.equal(hybridDistance(9000),4000);
});

test('when slots run out the nearest photo tiles keep them and the circle shrinks to what fits',()=>{
  const {coordinator,tileset,scene}=harness();scene.preRender.raiseEvent();
  // Cesium visits tiles in its own order: here far ones first.
  const offsets=Array.from({length:HYBRID_REGION_LIMIT+12},(_,i)=>i*8);
  const place=metres=>tile(126.98+metres/(111320*Math.cos(37.56*Math.PI/180)),37.56,.00002);
  for(const metres of [...offsets].reverse())tileset.tileVisible.raiseEvent(place(metres));
  assert.equal(coordinator.stats.visibleRegions,HYBRID_REGION_LIMIT);assert.equal(coordinator.stats.overflowRegions,12,'each region left out is counted once');
  const firstLeftOut=offsets[HYBRID_REGION_LIMIT]-.00002*111320*Math.cos(37.56*Math.PI/180);
  assert.ok(Math.abs(coordinator.stats.photoDistance-firstLeftOut)<1,'shrunk to the nearest region left out');
  // Every kept slot is nearer than every region left out.
  const kept=Array.from({length:HYBRID_REGION_LIMIT},(_,i)=>coordinator.values[`u_hybridRegion${i}`].x).sort((a,b)=>a-b);
  assert.ok(kept.at(-1)<firstLeftOut);
  // Inside the smaller circle the photos own the ground; beyond it the footprints do.
  assert.deepEqual(ownership(coordinator,offsets[10],0,.5),{photo:true,plain:false});
  assert.deepEqual(ownership(coordinator,offsets[HYBRID_REGION_LIMIT+5],0,.01),{photo:false,plain:true});
  // The next frame starts from the full radius again.
  scene.preRender.raiseEvent();assert.equal(coordinator.stats.photoDistance,1500);
});
test('the photo circle stays around the camera even when the view looks far ahead',()=>{
  const {coordinator,focus,C}=harness();
  const camera={longitude:126.98,latitude:37.53},north=3000/111320;
  const view={longitude:126.98,latitude:37.53+north,cameraLongitude:126.98,cameraLatitude:37.53,range:8000,offset:3000};
  coordinator.update({view,distance:1500});
  const center=hybridCenter(view,1500);
  assert.ok(Math.abs((center.latitude-camera.latitude)*111320-1500*HYBRID_LEAD)<.5,'led by half the radius, not 3 km');
  assert.deepEqual(coordinator.center,center);assert.deepEqual(focus.centerOverride,center,'tiles are clipped around the same circle');
  // The ground under the camera is inside the full-photo zone (0.8 R).
  const cameraGround=C.Cartesian3.fromDegrees(camera.longitude,camera.latitude,0),o=coordinator.values.u_hybridOrigin;
  assert.ok(Math.hypot(cameraGround.x-o.x,cameraGround.y-o.y,cameraGround.z-o.z)<=1500*.8);
  // A view already close to the camera is not moved.
  const near={...view,latitude:37.53+400/111320,offset:400};
  assert.deepEqual(hybridCenter(near,1500),{longitude:near.longitude,latitude:near.latitude});
  // The focus draws its clip box at that centre while hybrid is on, and forgets it when off.
  const cam={positionCartographic:{longitude:camera.longitude*Math.PI/180,latitude:camera.latitude*Math.PI/180,height:600},pitch:-.4,heading:0};
  focus.update(cam,{view});assert.deepEqual(focus.shader.uniforms.u_buildingFocus.value,C.Cartesian3.fromDegrees(center.longitude,center.latitude,0));
  coordinator.setEnabled(false);assert.equal(focus.centerOverride,null);assert.equal(focus.rangeOverride,null);
});

test('ground primitives bind the live photo mask as one vec4 array without resampling or copying tiles',()=>{
  const {coordinator,scene,tileset,footprints}=harness();
  const appearance=footprints.appearance();
  const {u_hybridRegions:slots,u_hybridControl:control}=appearance.uniforms;
  assert.ok(Array.isArray(slots));assert.equal(slots.length,HYBRID_REGION_LIMIT);
  assert.equal(control,coordinator.values.u_hybridControl);
  assert.match(appearance.fragmentShaderSource,/uniform vec4 u_hybridRegions\[128\]/);
  assert.match(appearance.fragmentShaderSource,/count = min\(128, int\(u_hybridControl\.y\)\)/);
  assert.match(appearance.fragmentShaderSource,/hybridInside\(p, u_hybridRegions\[i\]\)/);
  assert.doesNotMatch(appearance.fragmentShaderSource,/u_hybridRegion127/);
  scene.preRender.raiseEvent();
  for(let i=0;i<HYBRID_REGION_LIMIT;i++)tileset.tileVisible.raiseEvent(tile());
  assert.equal(control.y,HYBRID_REGION_LIMIT);
  for(let i=0;i<slots.length;i++)assert.equal(slots[i],coordinator.values[`u_hybridRegion${i}`]);
  scene.preRender.raiseEvent();
  assert.equal(control.y,0);assert.equal(appearance.uniforms.u_hybridRegions,slots);
  coordinator.destroy();
  assert.notEqual(appearance.uniforms.u_hybridRegions,slots);
  assert.equal(appearance.uniforms.u_hybridControl.x,0);
});

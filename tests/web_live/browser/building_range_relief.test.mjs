import test from 'node:test';
import assert from 'node:assert/strict';
import {BuildingTileFocus,EXTRA_ERROR_CEILING,RANGE_RELIEF_AFTER_MS,RANGE_RELIEF_FLOOR,RECOVERY_STEP,RECOVERY_ENDS_MS,buildingRange} from '../../../visualization/web/building_streaming.js';

function cesium(){
  return {Cartesian3:class{constructor(x,y,z){Object.assign(this,{x,y,z});}static fromRadians(x,y,z){return {x,y,z};}static fromDegrees(x,y,z){return {x,y,z};}},
    Matrix4:class{static inverse(value,result){return Object.assign(result,{inverseOf:value});}static multiply(a,b,result){return Object.assign(result,{a,b});}},
    Transforms:{eastNorthUpToFixedFrame:origin=>({origin})},
    ClippingPlane:class{constructor(normal,distance){Object.assign(this,{normal,distance});}},
    ClippingPlaneCollection:class{constructor(options){Object.assign(this,options);this.modelMatrix={};}get length(){return this.planes.length;}get(i){return this.planes[i];}},
    CustomShader:class{constructor(options){Object.assign(this,options);}setUniform(key,value){this.uniforms[key].value=value;}isDestroyed(){return !!this.dead;}destroy(){this.dead=true;}},
    UniformType:{FLOAT:1},CustomShaderTranslucencyMode:{INHERIT:0,TRANSLUCENT:2},ShadowMode:{DISABLED:0},Math:{toDegrees:r=>r*180/Math.PI}};
}
// A photo city seen from 6.5 km: the camera does not move, and every pass reports the same frame.
function overview({textured=true,height=6500}={}){
  const tiles={maximumScreenSpaceError:10},focus=new BuildingTileFocus(cesium(),tiles,{textured});
  const camera={positionCartographic:{longitude:2.2,latitude:.65,height},pitch:-.6,heading:0};
  let now=0;
  const pass=(frameMs,extra={})=>{now+=200;focus.update(camera,{height,frameMs,now,...extra});return focus;};
  const drawn=()=>tiles.clippingPlanes.planes[0].distance;
  return {focus,tiles,camera,pass,drawn,run:(frameMs,ms,extra)=>{for(let t=0;t<ms;t+=200)pass(frameMs,extra);}};
}

test('a photo city too heavy to draw whole is drawn in, but only after sharpness has given all it can',()=>{
  const {focus,pass,drawn,run}=overview(),whole=buildingRange('auto',6500);
  pass(57);assert.equal(drawn(),whole);
  // Slow frames first cost sharpness, two steps at a time, and the circle stays whole throughout.
  run(57,13000);
  assert.ok(focus.extraError<EXTRA_ERROR_CEILING);assert.equal(focus.rangeRelief,1);assert.equal(drawn(),whole);
  run(57,3000);assert.equal(focus.extraError,EXTRA_ERROR_CEILING);
  // Still slow with nothing left to coarsen: the circle comes in, by as much as the frame is over.
  run(57,RANGE_RELIEF_AFTER_MS+600);
  assert.ok(focus.rangeRelief<1&&focus.rangeRelief>=.6,String(focus.rangeRelief));
  assert.ok(Math.abs(drawn()-whole*focus.rangeRelief)<1e-6,'the clip and the fade are drawn at the smaller circle');
  assert.equal(focus.shader.uniforms.u_buildingRange.value,drawn());
  const first=focus.rangeRelief;
  run(57,RANGE_RELIEF_AFTER_MS+600);assert.ok(focus.rangeRelief<first,'and again while it stays slow');
  run(57,60000);assert.equal(focus.rangeRelief,RANGE_RELIEF_FLOOR,'never below the floor: a city is still drawn');
});

test('a smaller circle is not let out because the frames recovered, only because the view changed',()=>{
  const {focus,camera,pass,run}=overview();
  run(57,30000);
  const held=focus.rangeRelief;assert.ok(held<1);
  run(14,30000);
  assert.equal(focus.rangeRelief,held,'fast frames are what the smaller circle bought');
  assert.ok(focus.extraError<EXTRA_ERROR_CEILING,'sharpness does come back');
  // Coming down to the city is a new view: it gets its whole circle and a fresh judgement, a little at a time.
  camera.positionCartographic.height=900;
  const seen=[held];
  for(let i=0;i<30;i++){focus.update(camera,{height:900,frameMs:14,now:200000+i*200});seen.push(focus.rangeRelief);}
  assert.equal(focus.rangeRelief,1);
  for(let i=1;i<seen.length;i++)assert.ok(seen[i]>=seen[i-1]&&seen[i]<=seen[i-1]*RECOVERY_STEP+1e-9,`pass ${i}: ${seen[i-1]} to ${seen[i]}`);
});

test('a circle on its way out stops where the frames stop holding, and stays there',()=>{
  const {focus,camera,run}=overview();
  run(57,30000);const held=focus.rangeRelief;
  camera.positionCartographic.height=900;let now=200000;
  const pass=frameMs=>focus.update(camera,{height:900,frameMs,now:now+=200});
  for(let i=0;i<6;i++)pass(33);
  let reached=focus.rangeRelief;assert.ok(reached>held&&reached<1);
  // The median still speaks of the heavier view before: the circle waits and goes on.
  for(let i=0;i<8;i++)pass(57);
  assert.equal(focus.rangeRelief,reached);
  for(let i=0;i<3;i++)pass(33);
  assert.ok(focus.rangeRelief>reached&&focus.rangeRelief<1);reached=focus.rangeRelief;
  for(let t=0;t<=RECOVERY_ENDS_MS+200;t+=200)pass(57);
  for(let i=0;i<100;i++)pass(33);
  assert.equal(focus.rangeRelief,reached,'good frames alone do not start it again');
});

test('a memory floor that ran away in the view before is no debt of the next one, nor is its last frame of pressure',()=>{
  // Cesium's rule: two per cent a frame while a tile waits for room, taken back by whoever sets the limit.
  const {focus,tiles,camera}=overview();let limit=10,adjusted=10,now=0;
  Object.defineProperty(tiles,'maximumScreenSpaceError',{get:()=>limit,set:value=>{limit=adjusted=value;}});
  Object.defineProperty(tiles,'memoryAdjustedScreenSpaceError',{get:()=>adjusted});
  const pass=()=>focus.update(camera,{height:camera.positionCartographic.height,frameMs:33,targetFps:30,now:now+=200});
  pass();const wanted=()=>focus.baseError()+focus.extraError+Math.floor(camera.positionCartographic.height/6000)*2;
  for(let i=0;i<100;i++){for(let k=0;k<6;k++)adjusted*=1.02;pass();}
  assert.ok(limit>1000,'twenty seconds in which nothing fitted');
  camera.positionCartographic.height=900;pass();
  assert.ok(limit<=wanted()/RANGE_RELIEF_FLOOR,`${limit}: as far as a step at a pass brings back in five seconds`);
  adjusted*=1.02;pass();adjusted*=1.02;pass();           // the tiles of the view before are still going
  for(let i=0;i<25;i++)pass();
  assert.equal(limit,wanted(),'the new view fits and is sharp');
  // A view that does not fit itself keeps the first error that does.
  camera.positionCartographic.height=6500;now+=4000;for(let i=0;i<20;i++)pass();
  assert.equal(limit,wanted());
  adjusted*=1.1;pass();const held=limit;assert.ok(held>wanted());
  for(let i=0;i<50;i++){adjusted=Math.max(adjusted/1.02,limit);pass();}
  assert.equal(limit,held);
});

test('sharpness gives way before the circle on its way out does',()=>{
  const {focus,camera,run}=overview();
  run(57,30000);focus.extraError=4;
  camera.positionCartographic.height=900;let now=200000;
  const pass=frameMs=>focus.update(camera,{height:900,frameMs,now:now+=200});
  for(let i=0;i<4;i++)pass(33);
  const reached=focus.rangeRelief;
  for(let t=0;t<RECOVERY_ENDS_MS+2000;t+=200)pass(57);
  assert.ok(focus.extraError>4&&focus.extraError<EXTRA_ERROR_CEILING);assert.equal(focus.rangeRelief,reached);
  for(let i=0;i<40;i++)pass(33);
  assert.equal(focus.rangeRelief,1,'coarser photos bought the whole circle back');
});

test('frames that are slow for another reason do not cost any city',()=>{
  // While a view loads, on a gap long enough to be a stalled tab, and on plain grey blocks.
  const stalled=overview();stalled.run(57,20000);stalled.focus.rangeRelief=1;stalled.focus.reliefSince=null;
  stalled.run(400,20000);assert.equal(stalled.focus.rangeRelief,1,'a 400 ms gap is not a frame');
  const blocks=overview({textured:false});blocks.run(57,60000);
  assert.equal(blocks.focus.rangeRelief,1,'plain buildings do get cheaper when coarsened: they keep their circle');
  const loading=overview();loading.tiles.aerodtTextureCodec='bc';loading.tiles.tilesLoaded=false;loading.tiles.totalMemoryUsageInBytes=0;loading.tiles.cacheBytes=1;
  loading.run(57,60000);assert.equal(loading.focus.rangeRelief,1,'a view that is still arriving is not judged');
  // A hybrid circle is set by its coordinator and is not this governor's to change.
  const hybrid=overview();hybrid.run(57,20000);hybrid.focus.rangeRelief=1;hybrid.focus.rangeOverride=3000;
  hybrid.run(57,20000,{rangeOverride:3000});assert.equal(hybrid.focus.rangeRelief,1);
});

// The line of frame figures under the preset, where a circle drawn in was said, went with the preset (2026-12-17, the
// owner: "사람이 뭐 선택하게 하지 마, 이미 시스템 내부에서 되고 있는 거잖아"). The relief itself is unchanged, above.

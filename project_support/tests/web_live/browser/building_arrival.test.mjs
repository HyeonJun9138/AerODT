import test from 'node:test';
import assert from 'node:assert/strict';
import {beginBuildingArrivals} from '../../../../digital_twin/visualization/web/building_arrival.js';

function fixture(version='1.143.0'){
  let listener,now=0,enabled=true;
  const shader={uniformMap:{u_buildingAltitudeFade:()=>.84}};
  const t={customShader:shader,tileVisible:{addEventListener(fn){listener=fn;return ()=>{listener=null;};}}};
  const dispose=beginBuildingArrivals({VERSION:version},t,()=>enabled,()=>now);
  const tile=(metres=4000,parent=null)=>{
    const maps=[{...shader.uniformMap},{...shader.uniformMap}];
    const drawCommand={command:{uniformMap:maps[0]},_derivedCommands:maps.map(uniformMap=>({command:{uniformMap}}))};
    const content={_model:{sceneGraph:{_runtimeNodes:[{runtimePrimitives:[{drawCommand}]}]}}};
    return {maps,content,parent,_distanceToCamera:metres};
  };
  const view=(tile,ms)=>{now=ms;listener?.(tile);return tile.maps[0].u_buildingAltitudeFade()/.84;};
  return {view,dispose,tile,shader,tileset:t,disable:()=>{enabled=false;},active:()=>!!listener};
}
test('neighbouring buildings in the same pass have the same fade even on a long frame',()=>{
  const {view,tile,tileset}=fixture(),a=tile(),b=tile();
  tileset._updatedVisibilityFrame=0;
  assert.equal(view(a,1200),view(b,1230));
  tileset._updatedVisibilityFrame++;
  const first=view(a,1450),second=view(b,1460);
  assert.ok(first>0&&first<1);
  assert.equal(first,second);
  tileset._updatedVisibilityFrame++;
  assert.equal(view(a,2000),1);
});
test('a newly visible distant tile arrives in small monotonic steps without changing the shared shader or altitude fade',()=>{
  const {view,tile,shader,dispose,active}=fixture(),far=tile(),behind=tile(4500);
  const samples=[];
  for(let ms=0;ms<=850;ms+=16){
    const a=view(far,ms);
    assert.equal(far.maps[1].u_buildingAltitudeFade()/.84,a);
    assert.equal(shader.uniformMap.u_buildingAltitudeFade(),.84);
    if(ms===320)assert.ok(view(behind,ms)<a*.1);
    samples.push(a);
  }
  assert.ok(samples[0]<.03);assert.ok(samples[14]>.08&&samples[14]<.55);
  assert.ok(samples.slice(1).every((a,i)=>a>=samples[i]&&a-samples[i]<.065));
  assert.equal(samples.at(-1),1);assert.equal(view(far,2300),1);
  assert.equal(far.maps[0].u_buildingAltitudeFade,shader.uniformMap.u_buildingAltitudeFade);
  dispose();assert.equal(active(),false);
});
test('refining a visible block or returning to a parent never punches a hole through it',()=>{
  const {view,tile}=fixture(),a=tile(),group={parent:a,hasTilesetContent:true},b=tile(1800,group);
  for(let ms=0;ms<820;ms+=33)view(a,ms);
  assert.equal(view(b,840),1);
  const next=tile(990,b);
  assert.equal(view(b,10000),1);
  assert.equal(view(next,10032),1);
  const coarse=tile(),fine=tile(2100,coarse);
  for(let ms=0;ms<820;ms+=33)view(fine,ms);
  assert.equal(view(coarse,840),1);
  const first=tile(),sharper=tile(1300,first);
  for(let ms=1000;ms<1260;ms+=33)view(first,ms);
  const before=view(first,1260);
  assert.ok(before>.1&&before<.7);
  assert.ok(Math.abs(view(sharper,1260)-before)<.02);
  assert.equal(view(sharper,2240),1);
  assert.equal(view(first,2250),1);
});
test('an unseen span arriving beside a visible bridge does not inherit its sibling through an undrawn parent',()=>{
  const {view,tile}=fixture();
  const block=tile(1100),east=tile(990,block),empty=tile(770,block),west=tile(505,empty);
  block.hasRenderableContent=empty.hasRenderableContent=true;
  // A skip-LOD traversal draws only one branch. An undrawn mesh ancestor
  // is eligible for coarsening, not evidence for its other branch.
  for(let ms=0;ms<=1200;ms+=30)view(east,ms);
  assert.equal(view(west,1230),0);
  const midway=view(west,1370);
  assert.ok(midway>.05&&midway<.8);
  assert.equal(view(east,1380),1);
  assert.equal(view(west,1810),1);
  assert.equal(view(block,1830),1);
});
test('a sibling cannot keep the original parent exposure current forever',()=>{
  const {view,tile}=fixture();
  const block=tile(),one=tile(980,block),other=tile(990,block);
  view(block,0);view(block,760);
  assert.equal(view(one,780),1);
  for(let ms=800;ms<3000;ms+=100)view(one,ms);
  assert.equal(view(other,3000),0);
});

test('foreground, unknown content, hybrid coverage and future Cesium versions retain native opacity',()=>{
  const {view,tile,shader,disable}=fixture();
  assert.equal(view(tile(120),0),1);
  assert.equal(view({...tile(),content:{featuresLength:40}},40),1);
  const shared=tile();shared.maps[0]=shader.uniformMap;
  shared.content._model.sceneGraph._runtimeNodes[0].runtimePrimitives[0].drawCommand.command.uniformMap=shader.uniformMap;
  view(shared,70);assert.equal(shader.uniformMap.u_buildingAltitudeFade(),.84);
  const x=tile();assert.ok(view(x,110)<.03);
  disable();assert.equal(view(x,165),1);assert.equal(view(tile(),255),1);
  assert.equal(fixture('1.146.0').active(),false);
});
test('stationary re-entry stays sharp but a truly unloaded and newly streamed mesh can arrive again',()=>{
  const {view,tile}=fixture('1.143'),same=tile();
  view(same,100);assert.equal(view(same,1200),1);assert.equal(view(same,5000),1);
  Object.assign(same,tile());assert.ok(view(same,6800)<.03);
  same._distanceToCamera=120;assert.equal(view(same,6820),1);
});

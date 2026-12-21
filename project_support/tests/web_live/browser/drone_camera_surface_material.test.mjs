import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CameraSurfaceMaterial,CameraTexturePixels,chartCorners,chartPixels} from '../../../../digital_twin/visualization/web/camera_surface_material.js';
import {frameAt,toLocal} from '../../../../digital_twin/visualization/web/drone_observed_map.js';

const model=JSON.parse(readFileSync(new URL('../../../../digital_twin/model_library/visual_assets/environment/campus_material_completion.json',import.meta.url)));
const initial={east_m:0,north_m:0,height_m:2,heading_deg:0,time_s:1,navigation_source:'gnss_imu_compass'};
function rectangle(pose,left,right,label=10){
  const corners=[[left,0,0],[right,0,0],[right,0,2],[left,0,2]];
  return {positions:new Float32Array(corners.flatMap(p=>toLocal(p,frameAt(pose)))),
    uv:new Float32Array([0,0,1,0,1,1,0,1]),indices:new Uint32Array([0,1,2,0,2,3]),materialLabels:Uint8Array.of(label,label)};
}
function photo(colour){
  const data=new Uint8Array(4*32**2);
  for(let p=0;p<data.length;p+=4)data.set([...colour,255],p);
  return {width:32,height:32,region:()=>({data,width:32,height:32,x:0,y:0})};
}
function observed(map){
  return [...map.tiles.values()].map(chart=>Array.from(chart.rgba).map((v,k,array)=>array[k-k%4+3]===255?v:0));
}

test('new camera exposure takes precedence over a separately scored directional colour prediction',()=>{
  const mapped=new CameraSurfaceMaterial(model),raw=new CameraSurfaceMaterial();
  for(const map of [mapped,raw]){
    map.integrate(rectangle(initial,0,.75),initial,photo([65,80,90]));
    const pose={...initial,time_s:2};
    map.integrate(rectangle(pose,1.125,2),pose,photo([180,152,99]));
  }
  assert.deepEqual(observed(mapped),observed(raw));
  assert.equal(raw.stats().generated,0);
  const before=mapped.stats();
  assert.equal(before.mae,null);assert.equal(before.materialMix[10],1);
  assert.ok(before.generated>500);assert.equal(before.charts,1);
  assert.equal(before.observed,52*64);
  const chart=[...mapped.tiles.values()][0],k=4*(32*chartPixels+28),prediction=Array.from(chart.rgba.slice(k,k+4));
  assert.equal(prediction[3],128);
  assert.ok(prediction[0]>65&&prediction[0]<180);
  mapped.setModel(null);
  assert.equal(mapped.stats().generated,0);assert.deepEqual(observed(mapped),observed(raw));
  mapped.setModel(model);
  assert.deepEqual([...chart.rgba.slice(k,k+4)],prediction);
  // A rotated and translated camera returns to the same metric chart.
  const next={...initial,time_s:3,east_m:2,north_m:-.5,heading_deg:90};
  for(const map of [mapped,raw])map.integrate(rectangle(next,.75,1.125),next,photo([100,108,114]));
  assert.deepEqual(observed(raw),observed(mapped));assert.equal(mapped.stats().observed,64**2);
  assert.deepEqual([...chart.rgba.slice(k,k+4)],[100,108,114,255]);
  assert.equal(mapped.stats().replaced,before.generated);assert.equal(mapped.stats().generated,0);
  assert.equal(mapped.stats().secondsToReveal,1);
  assert.ok(mapped.stats().mae>0&&mapped.stats().baseline>0);
  assert.deepEqual(chartCorners(chart),[[0,0,0],[2,0,0],[2,0,2],[0,0,2]]);
  assert.equal(mapped.integrate(rectangle(next,0,2),next,photo([0,0,0])),false);
});

test('no extrapolation from one side, rejected moving surfaces and navigation, bounded retention',()=>{
  const m=new CameraSurfaceMaterial(model,1);
  for(const label of [0,1,2,3,4,7,8,9,11,12]){
    const p={...initial,time_s:label+1};m.integrate(rectangle(p,0,2,label),p,photo([8,9,10]));
  }
  assert.equal(m.tiles.size,0);
  const drift={...initial,time_s:17,navigation_source:'unavailable'};
  assert.equal(m.integrate(rectangle(drift,0,2),drift,photo([20,30,40])),false);
  const p={...initial,time_s:18};
  m.integrate(rectangle(p,0,.75),p,photo([30,40,50]));
  assert.equal(m.stats().generated,0);assert.equal(m.tiles.size,1);
  const next={...initial,time_s:19};
  m.integrate(rectangle(next,2,4),next,photo([10,20,30]));
  assert.equal(m.tiles.size,1);assert.equal([...m.tiles.values()][0].i,1);
});

test('a full-resolution camera crop includes triangles crossing source block boundaries',()=>{
  let reads=0;
  const camera=new CameraTexturePixels({width:4096,height:4096,getContext(){return {
    getImageData(x,y,w,h){reads++;return {data:new Uint8Array(4*w*h)};}
  };}});
  const a=camera.region(252/4096,254/4096,295/4096,296/4096);
  const b=camera.region(240/4096,244/4096,281/4096,285/4096);
  assert.equal(a,b);assert.equal(reads,1);assert.ok(a.width>=296&&a.height>=297);
  const edge=camera.region(.992,.992,.9999,.9999);
  assert.equal(edge.x+edge.width,4096);assert.equal(edge.y+edge.height,4096);
});

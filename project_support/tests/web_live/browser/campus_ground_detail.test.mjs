import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test from 'node:test';

const repo=new URL('../../../../',import.meta.url);
const three=new URL('project_support/environment/visual_assets/node_modules/three/build/three.module.js',repo);

async function load(){
  const hooks=registerHooks({resolve(id,context,next){return next(id==='three'?three.href:id,context);}});
  try{return await import('../../../../digital_twin/visualization/web/campus_ground_detail.js');}
  finally{hooks.deregister();}
}

// A grey picture whose brightness is given by `level(x,y)`, 0 to 1.
function picture(n,level){
  const pixels=new Uint8ClampedArray(4*n*n);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++)pixels.fill(Math.round(255*level(x,y)),4*(y*n+x),4*(y*n+x)+3);
  return pixels;
}
const moved=(warp,n,x,y)=>[(warp[4*(y*n+x)]-128)/127*2,(warp[4*(y*n+x)+1]-128)/127*2];

test('a blurred edge is read from further inside each side, so it narrows where it lies',async()=>{
  const {closeEdges}=await load();
  const n=64,edge=31.5,step=x=>.3+.4/(1+Math.exp(-(x-edge)/1.1));
  const warp=closeEdges(picture(n,x=>step(x+.5)),n);
  const row=32;
  assert.ok(moved(warp,n,29,row)[0]<-.25,'left of the edge reads further left');
  assert.ok(moved(warp,n,34,row)[0]>.25,'right of the edge reads further right');
  for(const x of [8,56])assert.ok(Math.abs(moved(warp,n,x,row)[0])<.05,'flat ground is read where it is');
  for(let x=4;x<60;x++)assert.ok(Math.abs(moved(warp,n,x,row)[1])<.05,'nothing moves along the edge');
  for(let x=0;x<n;x++)assert.ok(Math.hypot(...moved(warp,n,x,row))<=1.3*Math.SQRT2+.02,'no further than the set depth');
  // What the camera sees: the photograph read at the moved place, at four places a pixel.
  const shift=p=>{const i=Math.min(Math.max(p-.5,0),n-1),a=Math.floor(i),f=i-a,at=k=>moved(warp,n,Math.min(k,n-1),row)[0];return at(a)+(at(a+1)-at(a))*f;};
  const width=read=>{
    let low=null,high=null,middle=null;
    for(let p=10;p<54;p+=.05){
      const value=(read(p)-.3)/.4;
      if(low===null&&value>.1)low=p;
      if(middle===null&&value>.5)middle=p;
      if(high===null&&value>.9)high=p;
    }
    return {width:high-low,middle};
  };
  const before=width(step),after=width(p=>step(p+shift(p)));
  assert.ok(after.width<.6*before.width,`the edge narrows: ${before.width.toFixed(2)} to ${after.width.toFixed(2)} pixels`);
  assert.ok(Math.abs(after.middle-before.middle)<.3,'and stays where it was');
});

test('a tile without edges is read as it is',async()=>{
  const {closeEdges}=await load();
  const warp=closeEdges(picture(32,()=>.42),32);
  for(let i=0;i<32*32;i++)assert.deepEqual([warp[4*i],warp[4*i+1],warp[4*i+3]],[128,128,255]);
});

test('surveyed paint is drawn only on a tile that has a survey image',async()=>{
  const {CampusGroundDetail}=await load();
  const index={paint_range_m:1.2,tiles:{'447210/203078':1024},paint:[{code:1,name:'bar',ratio:[3.9,3.4,3.9]},
    {code:2,name:'centre',ratio:[3.3,2.9,2.6]},{code:3,name:'bay',ratio:[2.3,2.3,2.3]},{code:4,name:'curb',ratio:[1.42,1.38,1.32]}]};
  const detail=new CampusGroundDetail('/folder/',{dispose(){}},index);
  assert.deepEqual(detail.ratios.map(v=>v.toArray()),[[1,1,1],[3.9,3.4,3.9],[3.3,2.9,2.6],[2.3,2.3,2.3],[1.42,1.38,1.32]]);
  const plain=detail.surface(null),surveyed=detail.surface({});
  for(const chunk of [plain,surveyed]){
    assert.match(chunk,/texture2D\(map,vMapUv\+groundRead\)/);
    assert.match(chunk,/vec3 photo=diffuseColor\.rgb;/);
  }
  assert.doesNotMatch(plain+detail.declarations(null),/groundKinds|paintRatio/);
  assert.match(surveyed,/texelFetch\(groundKinds/);
  assert.match(surveyed,/paintRatio\[int\(/);
  assert.match(detail.declarations({}),/uniform vec3 paintRatio\[5\]/);
  assert.notEqual(detail.key(null),detail.key({}));
  // A tile the survey does not cover asks for nothing.
  const fetched=globalThis.fetch;
  globalThis.fetch=()=>{throw Error('no request expected');};
  try{assert.equal(await detail.kinds({x:1,y:2}),null);}
  finally{globalThis.fetch=fetched;}
});

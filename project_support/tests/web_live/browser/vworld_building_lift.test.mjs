import test from 'node:test';
import assert from 'node:assert/strict';
import {liftBuildings,vworldHeightOffset,VWORLD_HEIGHT_OFFSET,liftVWorldDocument,installVWorldLift,VWORLD_LIFT_ANCHOR} from '../../../../digital_twin/visualization/web/building_streaming.js';
import {numberSetting} from '../../../../user_application/web/number_setting.js';
import {fakeDocument} from './fake_dom.mjs';

// Enough Cesium for a translation along the local vertical of a sphere.
function cesium(){
  class Cartesian3{
    constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static fromDegrees(lon,lat,h=0){const a=lon*Math.PI/180,b=lat*Math.PI/180,r=6378137+h;return new Cartesian3(r*Math.cos(b)*Math.cos(a),r*Math.cos(b)*Math.sin(a),r*Math.sin(b));}
    static multiplyByScalar(v,s,out){return Object.assign(out,{x:v.x*s,y:v.y*s,z:v.z*s});}
  }
  const normal=(p,out)=>{const n=Math.hypot(p.x,p.y,p.z);return Object.assign(out,{x:p.x/n,y:p.y/n,z:p.z/n});};
  class Matrix4{
    constructor(){this.m=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];}
    static fromTranslation(v,out){out.translation={x:v.x,y:v.y,z:v.z};out.m=[1,0,0,0,0,1,0,0,0,0,1,0,v.x,v.y,v.z,1];return out;}
    static clone(a,out){out.m=[...a.m];out.translation=a.translation&&{...a.translation};return out;}
    static unpack(array,start,out){out.m=array.slice(start,start+16);return out;}
    static pack(a,array){array.push(...a.m);return array;}
    static multiply(a,b,out){const r=new Array(16).fill(0);for(let c=0;c<4;c++)for(let row=0;row<4;row++)for(let k=0;k<4;k++)r[c*4+row]+=a.m[k*4+row]*b.m[c*4+k];out.m=r;return out;}
  }
  Matrix4.IDENTITY=new Matrix4();
  return {Cartesian3,Ellipsoid:{WGS84:{geodeticSurfaceNormal:normal}},Matrix4};
}
const length=v=>Math.hypot(v.x,v.y,v.z);

test('V-World precise 3D is lifted along the local vertical by the operator value',()=>{
  const C=cesium(),tiles={modelMatrix:null},seoul={longitude:126.9616,latitude:37.5446};
  assert.equal(liftBuildings(C,tiles,32,seoul),true);
  const t=tiles.modelMatrix.translation,up=C.Cartesian3.fromDegrees(seoul.longitude,seoul.latitude);
  assert.ok(Math.abs(length(t)-32)<1e-9,'exactly the chosen metres');
  assert.ok(Math.abs((t.x*up.x+t.y*up.y+t.z*up.z)/length(up)-32)<1e-6,'straight up at the view, not sideways');
  assert.deepEqual(tiles.aerodtLift,{metres:32,residual:32,...seoul});
  // Zero means the provider's own heights: the model matrix goes back to identity.
  liftBuildings(C,tiles,0,{longitude:127.1,latitude:37.5});
  assert.deepEqual(tiles.modelMatrix.m,[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
});

test('the lift is re-anchored only for a new value or a view 20 km away',()=>{
  const C=cesium(),tiles={},seoul={longitude:126.99,latitude:37.56};
  assert.equal(liftBuildings(C,tiles,32,seoul),true);const first=tiles.modelMatrix;
  assert.equal(liftBuildings(C,tiles,32,{longitude:127.05,latitude:37.60}),false,'a few km: same matrix, no tile transform churn');
  assert.equal(tiles.modelMatrix,first);
  assert.equal(liftBuildings(C,tiles,35,{longitude:127.05,latitude:37.60}),true,'a new value applies at once');
  assert.equal(liftBuildings(C,tiles,35,{longitude:129.075,latitude:35.18}),true,'Busan: anchored under the new view');
  assert.equal(tiles.aerodtLift.longitude,129.075);
  for(const bad of [{},{longitude:NaN,latitude:37},null])assert.equal(liftBuildings(C,tiles,32,bad??undefined),false);
  assert.equal(liftBuildings(C,null,32,seoul),false);
});

test('stored or typed values are bounded, and anything unreadable is the default',()=>{
  assert.equal(VWORLD_HEIGHT_OFFSET,32);
  for(const value of [undefined,null,NaN,'32','high'])assert.equal(vworldHeightOffset(value),32);
  assert.equal(vworldHeightOffset(-80),-50);assert.equal(vworldHeightOffset(150),100);assert.equal(vworldHeightOffset(35.5),35.5);
});

test('the settings row takes a typed number, applies it, and puts back a refused one',async()=>{
  const applied=[];let accept=true;
  const row=numberSetting({document:fakeDocument,id:'building-vworld-lift',label:'브이월드 정밀 3D 높이 보정',unit:'m',
    min:-50,max:100,step:.5,fallback:32,apply:value=>{applied.push(value);return accept;}});
  assert.equal(row.input.disabled,true,'inactive until the stored value arrives');
  row.setValue(34);assert.equal(row.input.disabled,false);assert.equal(row.input.value,'34');
  const commit=async value=>{row.input.value=value;row.input.onchange();await new Promise(resolve=>setTimeout(resolve,0));};
  await commit('36.2');assert.deepEqual(applied,[36]);assert.equal(row.value,36,'the step is half a metre');
  await commit('500');assert.deepEqual(applied,[36,100],'pulled into the range');
  await commit('');await commit('abc');assert.deepEqual(applied,[36,100],'an emptied field is a slip');assert.equal(row.input.value,'100');
  accept=false;await commit('20');assert.deepEqual(applied,[36,100,20]);assert.equal(row.value,100,'the server refused it');
  assert.equal(row.row.querySelector('.setting-value').textContent,'m');
});

test('the lift is baked into the documents: raised regions and one root translation, no model matrix',()=>{
  const C=cesium(),region=()=>[2.2,.65,2.21,.66,10,60];
  const doc={asset:{version:'1.0'},root:{boundingVolume:{region:region()},children:[
    {boundingVolume:{region:region()},content:{uri:'a.b3dm',boundingVolume:{region:region()}},children:[{boundingVolume:{region:region()}}]},
    {boundingVolume:{box:[0,0,0,1,0,0,0,1,0,0,0,1]},content:{uri:'b.b3dm'}}]}};
  liftVWorldDocument(C,doc,32,{root:true});
  const a=doc.root.children[0];
  for(const r of [doc.root.boundingVolume.region,a.boundingVolume.region,a.content.boundingVolume.region,a.children[0].boundingVolume.region])
    assert.deepEqual(r.slice(4),[42,92],'every region rises by the lift');
  assert.deepEqual(doc.root.children[1].boundingVolume.box,[0,0,0,1,0,0,0,1,0,0,0,1],'boxes follow the transform instead');
  const t=doc.root.transform.slice(12,15),up=C.Cartesian3.fromDegrees(VWORLD_LIFT_ANCHOR.longitude,VWORLD_LIFT_ANCHOR.latitude);
  assert.ok(Math.abs(Math.hypot(...t)-32)<1e-9);
  assert.ok(Math.abs((t[0]*up.x+t[1]*up.y+t[2]*up.z)/length(up)-32)<1e-6,'straight up at the middle of Korea');
  const external={asset:{version:'1.0'},root:{boundingVolume:{region:region()}}};
  liftVWorldDocument(C,external,32);assert.equal(external.root.transform,undefined,'external documents inherit the root translation');
  assert.deepEqual(external.root.boundingVolume.region.slice(4),[42,92]);
  const untouched={root:{boundingVolume:{region:region()}}};liftVWorldDocument(C,untouched,0);assert.deepEqual(untouched.root.boundingVolume.region.slice(4),[10,60]);
});
test('the load hook lifts only V-World relay documents, by the value the root URL named',()=>{
  const C=cesium(),seen=[];
  C.Cesium3DTileset=function(){};C.Cesium3DTileset.prototype.loadTileset=function(resource,json,parent){seen.push({url:resource.url,json,parent});return json;};
  assert.equal(installVWorldLift(C),true);assert.equal(installVWorldLift(C),false,'once per Cesium');
  const doc=()=>({asset:{version:'1.0'},root:{boundingVolume:{region:[0,0,.01,.01,5,15]}}});
  const tiles=new C.Cesium3DTileset();
  tiles.loadTileset({url:'/api/visualization/vworld/3d/vworld_3d_facility.json?v=7&codec=bc&lift=30'},doc());
  assert.equal(tiles.aerodtBakedLift,30);assert.deepEqual(seen[0].json.root.boundingVolume.region.slice(4),[35,45]);assert.ok(seen[0].json.root.transform);
  tiles.loadTileset({url:'/api/visualization/vworld/3d/Seoul/tileset.json?v=7&codec=bc'},doc(),{parent:true});
  assert.deepEqual(seen[1].json.root.boundingVolume.region.slice(4),[35,45]);assert.equal(seen[1].json.root.transform,undefined);
  const osm=new C.Cesium3DTileset();osm.loadTileset({url:'https://assets.ion.cesium.com/tileset.json'},doc());
  assert.deepEqual(seen[2].json.root.boundingVolume.region.slice(4),[5,15],'other tilesets are left alone');
  // A lift changed after loading is only the difference, through the model matrix.
  const seoul={longitude:126.99,latitude:37.56};
  liftBuildings(C,tiles,30,seoul);assert.equal(tiles.modelMatrix,undefined,'baked: no model matrix at all');
  liftBuildings(C,tiles,33,seoul);assert.ok(Math.abs(length(tiles.modelMatrix.translation)-3)<1e-9);
  liftBuildings(C,tiles,30,seoul);assert.deepEqual(tiles.modelMatrix.m,[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
});

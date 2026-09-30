import test from 'node:test';
import assert from 'node:assert/strict';
import {installClippingMemos} from '../../../../digital_twin/visualization/web/clipping_memo.js';

// A small Cesium stand-in whose clipping methods follow Cesium 1.143 line by
// line (ClippingPlaneCollection.computeIntersectionWithBoundingVolume and the
// ClippingPolygon rectangle cache), with a counting Plane.transform.
function cesium(){
  const Intersect={OUTSIDE:-1,INTERSECTING:0,INSIDE:1};
  class Cartesian3{constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}}
  class Plane{constructor(normal,distance){this.normal=new Cartesian3(normal.x,normal.y,normal.z);this.distance=distance;}}
  const counts={transform:0,rectangle:0,equalsCheck:0,multiply:0};
  // Not a real rigid transform: any deterministic function of (plane, matrix) will do.
  Plane.transform=(plane,m,result)=>{counts.transform++;const r=result??new Plane(new Cartesian3(),0);
    r.normal.x=plane.normal.x*m[0]+plane.normal.y*m[4];r.normal.y=plane.normal.y*m[5]+plane.normal.z*m[9];r.normal.z=plane.normal.z*m[10];
    r.distance=plane.distance+m[12]*plane.normal.x+m[13]*plane.normal.y+m[14];return r;};
  class M4 extends Array{constructor(){super(16);this.fill(0);}
    static multiply(a,b,r){counts.multiply++;for(let i=0;i<16;i++)r[i]=a[i]+b[i];return r;}}
  const Matrix4=M4;
  const Rectangle={clone:(r,out)=>Object.assign(out??{},{west:r.west,south:r.south,east:r.east,north:r.north})};
  class ClippingPolygon{constructor(positions){this._positions=positions;}
    computeRectangle(result){counts.equalsCheck+=this._positions.length;counts.rectangle++;
      const xs=this._positions.map(p=>p.x),ys=this._positions.map(p=>p.y);
      return Rectangle.clone({west:Math.min(...xs),east:Math.max(...xs),south:Math.min(...ys),north:Math.max(...ys)},result);}}
  const scratchPlane=new Plane(new Cartesian3(),0),scratchMatrix=new M4();
  class ClippingPlaneCollection{constructor(planes,{union=false}={}){this._planes=planes;this.unionClippingRegions=union;this.modelMatrix=new M4();}
    _testIntersection(value){return this.unionClippingRegions?value===Intersect.OUTSIDE:value===Intersect.INSIDE;}
    computeIntersectionWithBoundingVolume(volume,transform){
      const planes=this._planes;let modelMatrix=this.modelMatrix;
      if(transform!==undefined)modelMatrix=Matrix4.multiply(transform,modelMatrix,scratchMatrix);
      let intersection=Intersect.INSIDE;if(!this.unionClippingRegions&&planes.length>0)intersection=Intersect.OUTSIDE;
      for(const plane of planes){Plane.transform(plane,modelMatrix,scratchPlane);const value=volume.intersectPlane(scratchPlane);
        if(value===Intersect.INTERSECTING)intersection=value;else if(this._testIntersection(value))return value;}
      return intersection;}}
  return {C:{Intersect,Cartesian3,Plane,Matrix4,Rectangle,ClippingPolygon,ClippingPlaneCollection},counts,M4};
}
const volume=(x,r)=>({intersectPlane:p=>{const d=p.normal.x*x+p.distance;return d>r?1:d<-r?-1:0;}});

test('an outline this app built never re-proves its rectangle; others keep Cesium behaviour',()=>{
  const {C,counts}=cesium(),memo=installClippingMemos(C);
  assert.ok(memo);assert.equal(installClippingMemos(C),memo,'installed once');
  const positions=Array.from({length:40},(_,i)=>new C.Cartesian3(i%7,i%5,0));
  const frozen=Object.assign(new C.ClippingPolygon(positions),{aerodtFrozen:true}),plain=new C.ClippingPolygon(positions);
  const first=frozen.computeRectangle({}),out={};
  for(let i=0;i<500;i++)assert.deepEqual(frozen.computeRectangle(out),first);
  assert.equal(counts.rectangle,1,'one real computation for 501 tiles');
  assert.notEqual(frozen.computeRectangle(),frozen.aerodtRectangle,'callers get copies, never the kept rectangle');
  for(let i=0;i<5;i++)plain.computeRectangle({});
  assert.equal(counts.rectangle,6);assert.equal(memo.stats().rectangleHits,501);
});

test('transformed clipping planes are reused until any input changes, with every answer Cesium\'s own',()=>{
  const reference=cesium(),patched=cesium();installClippingMemos(patched.C);
  const make=({C,M4})=>{const planes=[[1,0,0,5],[-1,0,0,5],[0,1,0,5],[0,-1,0,5]].map(([x,y,z,d])=>new C.Plane(new C.Cartesian3(x,y,z),d));
    const collection=new C.ClippingPlaneCollection(planes),origin=new M4();origin[12]=.5;origin[0]=1;origin[5]=1;origin[10]=1;return {collection,planes,origin};};
  const a=make(reference),b=make(patched);
  let calls=0,random=7;const next=()=>(random=(random*48271)%2147483647)/2147483647;
  for(let step=0;step<3000;step++){
    const x=next()*20-10,r=next()*3;
    if(step%400===0){for(const s of [a,b]){s.collection.modelMatrix[13]=step/100;}}             // camera focus moved
    if(step%700===0){for(const s of [a,b])for(const p of s.planes)p.distance=4+step/1000;}          // range changed
    if(step%1100===0){for(const s of [a,b])s.planes[2].normal.y=step%2200===0?1:.5;}                // a plane itself changed
    // Tiles pass the tileset's origin; a globe's own collection passes none.
    const transform=step%5===0?undefined:b.origin;
    const expected=a.collection.computeIntersectionWithBoundingVolume(volume(x,r),transform===undefined?undefined:a.origin);
    assert.equal(b.collection.computeIntersectionWithBoundingVolume(volume(x,r),transform),expected,`step ${step}`);calls++;
  }
  assert.equal(reference.counts.transform>=calls*1,true);
  assert.ok(patched.counts.transform<reference.counts.transform/20,`${patched.counts.transform} transforms instead of ${reference.counts.transform}`);
});

test('unchanged origin and local matrices are multiplied only once across tile tests',()=>{
  const {C,counts,M4}=cesium();installClippingMemos(C);
  const planes=[new C.Plane(new C.Cartesian3(1,0,0),5)];
  const collection=new C.ClippingPlaneCollection(planes),origin=new M4();
  const tile=volume(0,1);
  for(let i=0;i<1000;i++)collection.computeIntersectionWithBoundingVolume(tile,origin);
  assert.equal(counts.multiply,1,'each tile must reuse the same composed matrix');
  origin[12]=2;collection.computeIntersectionWithBoundingVolume(tile,origin);
  assert.equal(counts.multiply,2,'mutating the origin invalidates the composed matrix');
  collection.modelMatrix[13]=3;collection.computeIntersectionWithBoundingVolume(tile,origin);
  assert.equal(counts.multiply,3,'mutating the local matrix also invalidates it');
});

test('union regions, early exits and unknown internals behave exactly as Cesium',()=>{
  const {C,counts}=cesium();const memo=installClippingMemos(C);
  const planes=[new C.Plane(new C.Cartesian3(1,0,0),0),new C.Plane(new C.Cartesian3(-1,0,0),0)];
  const union=new C.ClippingPlaneCollection(planes,{union:true}),intersection=new C.ClippingPlaneCollection(planes);
  const reference=cesium();
  const refUnion=new reference.C.ClippingPlaneCollection(planes.map(p=>new reference.C.Plane(p.normal,p.distance)),{union:true});
  const refIntersection=new reference.C.ClippingPlaneCollection(planes.map(p=>new reference.C.Plane(p.normal,p.distance)));
  for(const x of [-5,-.1,0,.1,5])for(const r of [0,.2,10]){
    assert.equal(union.computeIntersectionWithBoundingVolume(volume(x,r)),refUnion.computeIntersectionWithBoundingVolume(volume(x,r)));
    assert.equal(intersection.computeIntersectionWithBoundingVolume(volume(x,r)),refIntersection.computeIntersectionWithBoundingVolume(volume(x,r)));
  }
  const empty=new C.ClippingPlaneCollection([]);assert.equal(empty.computeIntersectionWithBoundingVolume(volume(0,1)),C.Intersect.INSIDE);
  const foreign=new C.ClippingPlaneCollection(planes);foreign._testIntersection=undefined;
  const before=counts.transform;foreign.computeIntersectionWithBoundingVolume(volume(0,1));foreign.computeIntersectionWithBoundingVolume(volume(0,1));
  assert.equal(counts.transform-before,4,'unexpected internals: Cesium own code, every plane on every call');
  memo.release();assert.equal(C.ClippingPlaneCollection.prototype.aerodtClippingMemo,undefined);
});

test('a collection marked to always clip never reports INSIDE; OUTSIDE and INTERSECTING are Cesium\'s own',()=>{
  const reference=cesium(),patched=cesium();const memo=installClippingMemos(patched.C);
  const make=({C})=>new C.ClippingPlaneCollection([[1,0,0,5],[-1,0,0,5]].map(([x,y,z,d])=>new C.Plane(new C.Cartesian3(x,y,z),d)),{union:true});
  const a=make(reference),b=make(patched),plain=make(patched);b.aerodtAlwaysClip=true;
  const {INSIDE,INTERSECTING}=patched.C.Intersect;
  let inside=0;
  for(let x=-8;x<=8;x+=.5)for(const r of [0,1,3]){
    const expected=a.computeIntersectionWithBoundingVolume(volume(x,r));
    assert.equal(plain.computeIntersectionWithBoundingVolume(volume(x,r)),expected,'unmarked: unchanged');
    const value=b.computeIntersectionWithBoundingVolume(volume(x,r));
    if(expected===INSIDE){inside++;assert.equal(value,INTERSECTING,`x=${x} r=${r}: wholly inside stays clipped`);}
    else assert.equal(value,expected,`x=${x} r=${r}`);
  }
  assert.ok(inside>10);assert.equal(memo.stats().keptClipped,inside);
});

test('a tile processed under always-clipped collections hands its model the clipping before the first build',()=>{
  const {C}=cesium();
  const seen=[];
  class Cesium3DTile{constructor(){this._clippingPlanesState=0;this._clippingPolygonsState=0;this.clippingPlanesDirty=false;this.clippingPolygonsDirty=false;}
    process(tileset){seen.push({planes:this.clippingPlanesDirty&&this._isClipped,polygons:this.clippingPolygonsDirty&&this._isClippedByPolygon});}}
  class ClippingPolygonCollection{computeIntersectionWithBoundingVolume(){return C.Intersect.OUTSIDE;}}
  Object.assign(C,{Cesium3DTile,ClippingPolygonCollection});
  const memo=installClippingMemos(C);
  const marked={clippingPlanes:{enabled:true,aerodtAlwaysClip:true},clippingPolygons:{enabled:true,inverse:false,aerodtAlwaysClip:true}};
  new Cesium3DTile().process(marked);
  assert.deepEqual(seen.pop(),{planes:true,polygons:true},'known up front: no second build once the tile is updated');
  new Cesium3DTile().process({clippingPlanes:{enabled:true},clippingPolygons:{enabled:true}});
  assert.deepEqual(seen.pop(),{planes:false,polygons:false},'unmarked collections: Cesium decides at the update, as before');
  const settled=Object.assign(new Cesium3DTile(),{_clippingPolygonsState:18});
  settled.process(marked);assert.equal(seen.pop().polygons,false,'a tile whose state is already known is left alone');
  assert.equal(new ClippingPolygonCollection().computeIntersectionWithBoundingVolume.call(Object.assign(new ClippingPolygonCollection(),{aerodtAlwaysClip:true})),C.Intersect.INTERSECTING);
  assert.ok(memo.stats().keptPolygonClipped>=1);
  memo.release();
  assert.equal(new ClippingPolygonCollection().computeIntersectionWithBoundingVolume.call({aerodtAlwaysClip:true}),C.Intersect.OUTSIDE,'released');
});

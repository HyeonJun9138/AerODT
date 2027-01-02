import test from 'node:test';
import assert from 'node:assert/strict';
import {installClippingMemos} from '../../../visualization/web/clipping_memo.js';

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

test('camera and shadow frusta reuse the current planes, never the answer for a moving model',()=>{
  const {C}=cesium(),{INSIDE,OUTSIDE,INTERSECTING}=C.Intersect;
  let copies=0;
  const read=(v,out=new C.Plane(new C.Cartesian3(),0))=>{
    copies++;
    Object.assign(out.normal,{x:v.x,y:v.y,z:v.z});out.distance=v.w;
    return out;
  };
  C.VERSION='1.143.0';C.Plane.fromCartesian4=read;
  C.CullingVolume=class{
    constructor(){this.planes=[{x:1,y:0,z:0,w:1},{x:-1,y:0,z:0,w:1}];}
    computeVisibility(box){
      const hits=this.planes.map(v=>box.intersectPlane(read(v)));
      return hits.includes(OUTSIDE)?OUTSIDE:hits.includes(INTERSECTING)?INTERSECTING:INSIDE;
    }
  };
  const camera=new C.CullingVolume(),light=new C.CullingVolume(),original=camera.computeVisibility;
  const memo=installClippingMemos(C);
  for(const view of [camera,light,camera,light]){
    assert.equal(view.computeVisibility(volume(.2,.1)),INSIDE);
    assert.equal(view.computeVisibility(volume(.9,.2)),INTERSECTING);
    assert.equal(view.computeVisibility(volume(1.5,.4)),OUTSIDE);
  }
  assert.equal(copies,4);
  const target=volume(2,.1);
  camera.planes[1].w=3;
  assert.equal(camera.computeVisibility(target),INSIDE);
  assert.equal(light.computeVisibility(target),OUTSIDE);
  assert.equal(copies,5);
  for(const k of ['x','y','z','w']){
    camera.planes[0][k]-=.25;
    const hits=[];
    camera.computeVisibility({intersectPlane(p){hits.push([p.normal.x,p.normal.y,p.normal.z,p.distance]);return INSIDE;}});
    assert.deepEqual(hits[0],Object.values(camera.planes[0]));
  }
  camera.planes=[{x:-1,y:0,z:0,w:-1}];
  assert.equal(camera.computeVisibility(target),OUTSIDE);
  camera.planes=[];
  assert.equal(camera.computeVisibility(target),INSIDE);
  memo.release();assert.equal(camera.computeVisibility,original);
  C.VERSION='1.144.0';installClippingMemos(C);
  assert.equal(camera.computeVisibility,original);
});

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

test('clipping has no stale planes after the footprint shrinks, clears or grows',()=>{
  const reference=cesium(),patched=cesium();installClippingMemos(patched.C);
  const make=({C})=>{
    const collection=new C.ClippingPlaneCollection([]);
    collection.modelMatrix[0]=1;
    const planes=[1,-1,1,-1].map((x,i)=>new C.Plane(new C.Cartesian3(x,0,0),i-2));
    return count=>{
      collection._planes=planes.slice(0,count);
      return [-4,-1,0,1,4].map(x=>collection.computeIntersectionWithBoundingVolume(volume(x,.5)));
    };
  };
  const actual=make(patched),expected=make(reference);
  for(const count of [4,1,0,2,4,4,0])assert.deepEqual(actual(count),expected(count));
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

test('a tile is asked once whether the deck outlines touch it, until its box or the outlines change',()=>{
  const {C}=cesium();
  let asked=0;
  // Cesium 1.143: the tile's rectangle is worked out from its corners for each outline, then compared.
  class ClippingPolygonCollection{constructor(polygons){this._polygons=polygons;this.inverse=false;}
    computeIntersectionWithBoundingVolume(volume){
      let intersection=this.inverse?C.Intersect.INSIDE:C.Intersect.OUTSIDE;
      for(const polygon of this._polygons){asked++;const r=polygon.computeRectangle(),c=volume.boundingVolume.center,h=volume.boundingVolume.halfAxes[0];
        if(c.x+h>=r.west&&c.x-h<=r.east&&c.y+h>=r.south&&c.y-h<=r.north)intersection=C.Intersect.INTERSECTING;}
      return intersection;}}
  C.ClippingPolygonCollection=ClippingPolygonCollection;
  const memo=installClippingMemos(C);
  const outline=(x,y,frozen=true)=>Object.assign(new C.ClippingPolygon([{x,y},{x:x+2,y},{x:x+2,y:y+2}]),{aerodtFrozen:frozen});
  const box=(x,y,half)=>({boundingVolume:{center:{x,y,z:0},halfAxes:[half,0,0,0,half,0,0,0,half]}});
  const outlines=new ClippingPolygonCollection(Array.from({length:131},(_,i)=>outline(i*10,0)));
  const near=box(21,1,1),far=box(5,50,1);
  assert.equal(outlines.computeIntersectionWithBoundingVolume(near),C.Intersect.INTERSECTING);
  assert.equal(outlines.computeIntersectionWithBoundingVolume(far),C.Intersect.OUTSIDE);
  assert.equal(asked,262,'each tile is worked out against every outline the first time');
  for(let frame=0;frame<100;frame++){
    assert.equal(outlines.computeIntersectionWithBoundingVolume(near),C.Intersect.INTERSECTING);
    assert.equal(outlines.computeIntersectionWithBoundingVolume(far),C.Intersect.OUTSIDE);
  }
  assert.equal(asked,262,'and never again while nothing changes');
  assert.equal(memo.stats().polygonHits,200);
  far.boundingVolume.center.y=1;far.boundingVolume.center.x=41;       // the tileset was lifted or moved: the same object, another box
  assert.equal(outlines.computeIntersectionWithBoundingVolume(far),C.Intersect.INTERSECTING,'a box that moved is asked about again');
  assert.equal(asked,393);
  const more=new ClippingPolygonCollection([...outlines._polygons,outline(5,50)]);
  far.boundingVolume.center.x=5;far.boundingVolume.center.y=50;
  assert.equal(outlines.computeIntersectionWithBoundingVolume(far),C.Intersect.OUTSIDE);
  assert.equal(more.computeIntersectionWithBoundingVolume(far),C.Intersect.INTERSECTING,'another collection has its own answer');
  assert.equal(outlines.computeIntersectionWithBoundingVolume(far),C.Intersect.OUTSIDE);
  outlines._polygons.push(outline(5,50));
  assert.equal(outlines.computeIntersectionWithBoundingVolume(far),C.Intersect.INTERSECTING,'and so has the same collection once an outline is added');
  // an outline somebody may still edit is never remembered for
  const editable=new ClippingPolygonCollection([outline(0,0,false)]),tile=box(1,1,1);
  asked=0;
  for(let frame=0;frame<5;frame++)assert.equal(editable.computeIntersectionWithBoundingVolume(tile),C.Intersect.INTERSECTING);
  assert.equal(asked,5);
  // every tile still carries the clipping when the collection is marked so (one tile program)
  const marked=Object.assign(new ClippingPolygonCollection([outline(0,0)]),{aerodtAlwaysClip:true});
  asked=0;
  assert.equal(marked.computeIntersectionWithBoundingVolume(box(500,500,1)),C.Intersect.INTERSECTING);
  assert.equal(marked.computeIntersectionWithBoundingVolume(box(0,0,1)),C.Intersect.INTERSECTING);
  assert.equal(asked,0,'the marked non-inverse collection reports the same answer for every tile');
  marked.inverse=true;
  assert.equal(marked.computeIntersectionWithBoundingVolume(box(500,500,1)),C.Intersect.INSIDE);
  assert.equal(marked.computeIntersectionWithBoundingVolume(box(0,0,1)),C.Intersect.INTERSECTING);
  assert.equal(asked,2,'inverse collections still need the real intersections');
  memo.release();
});

test('planes that only choose tiles stay out of the programs, any other collection is cut as the engine does it',()=>{
  const {C}=cesium(),asked=[];
  const stage=C.ModelClippingPlanesPipelineStage={process(resources,model,frame){asked.push([this===stage,resources,model,frame]);return 'cut';}},own=stage.process;
  const memo=installClippingMemos(C),collection=marked=>({clippingPlanes:{aerodtCullOnly:marked}});
  assert.equal(stage.process('r',collection(true),'f'),undefined);
  assert.equal(asked.length,0);assert.equal(memo.stats().unseen,1);
  const said=[],told=collection(true);told.clippingPlanes.aerodtProgram=(...a)=>said.push(a);
  stage.process({shaderBuilder:'builder'},told,{context:'context'});
  assert.deepEqual(said,[['builder','context']],'what the programs get in their place');
  for(const model of [collection(false),{clippingPlanes:{}},{},collection(undefined)])assert.equal(stage.process('r',model,'f'),'cut');
  assert.equal(asked.length,4);assert.deepEqual(asked[0].slice(0,2),[true,'r']);
  memo.release();
  assert.equal(stage.process,own,'released, the engine has its own again');
});

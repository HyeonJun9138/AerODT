// Exact memos for two per-tile clipping tests that Cesium 1.143 recomputes
// from scratch on every call, i.e. for every tile it visits, twice per tile
// (visibility and content visibility), every frame. Measured with the V-World
// textured tileset over central Seoul (2026-09-23, CPU profile of an 18 s
// load): 3.1 s of main-thread time, a sixth of all of it.
//
// * ClippingPolygon.computeRectangle proves its cached rectangle still holds by
//   comparing every position against a copy (equalsArrayCartesian3), for each
//   of the tileset's clipping polygons (the vertiport deck outlines) - 1.8 s.
//   The outlines this app creates are never edited (a changed outline is a new
//   ClippingPolygonCollection), so polygons marked `aerodtFrozen` keep the
//   rectangle they first computed. Unmarked polygons use Cesium unchanged.
// * ClippingPlaneCollection.computeIntersectionWithBoundingVolume transforms
//   every plane into the tileset frame, a 4x4 inverse-transpose per plane per
//   call (the building octagon has eight) - 1.3 s. The transformed planes are
//   kept until the model matrix, the origin transform or a plane changes (all
//   compared by value), so every answer is the one Cesium would compute.
//
// * A collection marked `aerodtAlwaysClip` never reports a volume as wholly
//   INSIDE; it reports INTERSECTING instead (OUTSIDE is unchanged, so culling
//   is exactly as before). Cesium gives a tile's model the clipping planes only
//   while its volume is not wholly inside, and switching them on or off
//   rebuilds the model's draw commands - and the first unclipped tile needs a
//   program of its own: in the cockpit turn over Seoul (2026-09-23) that link
//   was followed two frames later by an 80-100 ms stall of the GPU process
//   (ANGLE compiling the Direct3D shaders). The building octagon moves with the
//   camera, so tiles crossed that boundary all the time. Clipping a volume
//   that lies wholly inside discards no fragment, so the image is the same.
//
// Cesium's own symbols are read once, here: each `C.X` on the Cesium namespace
// is a getter on an object of 1,328 accessors, 33 ns a read measured in the
// page, and these run for every tile visited, twice, every frame.
//
// Display only; revalidate against the Cesium source when upgrading.
export function installClippingMemos(C){
  const polygon=C?.ClippingPolygon?.prototype,planes=C?.ClippingPlaneCollection?.prototype;
  if(!polygon||!planes||typeof polygon.computeRectangle!=='function'||typeof planes.computeIntersectionWithBoundingVolume!=='function'
    ||!C.Rectangle?.clone||!C.Matrix4?.multiply||!C.Plane?.transform||!C.Intersect)return null;
  if(planes.aerodtClippingMemo)return planes.aerodtClippingMemo;
  const {Rectangle,Matrix4,Plane,Cartesian3}=C,{OUTSIDE,INSIDE,INTERSECTING}=C.Intersect;
  const stats={rectangleHits:0,planeHits:0,planeTransforms:0,keptClipped:0,keptPolygonClipped:0};
  // A marked collection: wholly inside still counts as clipped (see above).
  const reported=(collection,value)=>{
    if(value===INSIDE&&collection.aerodtAlwaysClip===true){stats.keptClipped++;return INTERSECTING;}
    return value;
  };
  const computeRectangle=polygon.computeRectangle;
  polygon.computeRectangle=function(result){
    if(!this.aerodtFrozen)return computeRectangle.call(this,result);
    if(!this.aerodtRectangle)this.aerodtRectangle=Rectangle.clone(computeRectangle.call(this));
    else stats.rectangleHits++;
    return Rectangle.clone(this.aerodtRectangle,result);
  };
  // The same for the vertiport deck outlines (a ClippingPolygonCollection):
  // marked, a volume that touches no outline is reported INTERSECTING rather
  // than OUTSIDE, so every tile carries the polygon clipping and there is one
  // tile program. Cesium never reports INSIDE for a collection that is not
  // inverse, so which tiles are culled does not change; the outlines still
  // discard only what lies inside them.
  const collection=C.ClippingPolygonCollection?.prototype,polygonIntersect=collection?.computeIntersectionWithBoundingVolume;
  if(typeof polygonIntersect==='function')collection.computeIntersectionWithBoundingVolume=function(volume,ellipsoid){
    const value=polygonIntersect.call(this,volume,ellipsoid);
    if(value===OUTSIDE&&this.aerodtAlwaysClip===true&&!this.inverse){stats.keptPolygonClipped++;return INTERSECTING;}
    return value;
  };
  // A tile's model builds its draw commands while the tile is processed, and
  // Cesium hands it the clipping only at the tile's first update afterwards:
  // the model then builds them all again (measured: once for every tile when
  // every tile carries the outlines). For a marked collection the answer is
  // known up front, so the model is given it before its first build.
  const tile=C.Cesium3DTile?.prototype,process=tile?.process;
  if(typeof process==='function')tile.process=function(tileset,frameState){
    const clipPlanes=tileset?.clippingPlanes,clipPolygons=tileset?.clippingPolygons;
    if(clipPlanes?.aerodtAlwaysClip===true&&clipPlanes.enabled&&this._clippingPlanesState===0){this._isClipped=true;this.clippingPlanesDirty=true;}
    if(clipPolygons?.aerodtAlwaysClip===true&&clipPolygons.enabled&&!clipPolygons.inverse&&this._clippingPolygonsState===0){
      this._isClippedByPolygon=true;this.clippingPolygonsDirty=true;
    }
    return process.call(this,tileset,frameState);
  };
  const intersect=planes.computeIntersectionWithBoundingVolume;
  planes.computeIntersectionWithBoundingVolume=function(volume,transform){
    const list=this._planes;
    if(!Array.isArray(list)||typeof this._testIntersection!=='function'||typeof volume?.intersectPlane!=='function')return reported(this,intersect.call(this,volume,transform));
    // One entry per origin transform object (a tileset passes the same one
    // on every call); its values are still compared, never trusted.
    const memos=this.aerodtPlaneMemo??=new Map(),owner=transform??null;
    let memo=memos.get(owner);
    if(!memo){if(memos.size>=4)memos.clear();memo={matrixKey:[],model:new Matrix4(),key:[],planes:[]};memos.set(owner,memo);}
    // The origin/local matrices are normally unchanged for hundreds of tile
    // tests in one frame. Compare their values before a 4x4 multiply, rather
    // than composing the same matrix once per visited tile.
    const matrixKey=memo.matrixKey,matrixSize=transform?32:16;
    let matrixSame=matrixKey.length===matrixSize;
    if(!matrixSame)matrixKey.length=matrixSize;
    for(let i=0;i<16;i++)if(matrixKey[i]!==this.modelMatrix[i]){matrixKey[i]=this.modelMatrix[i];matrixSame=false;}
    if(transform)for(let i=0;i<16;i++)if(matrixKey[16+i]!==transform[i]){matrixKey[16+i]=transform[i];matrixSame=false;}
    const model=transform?(matrixSame?memo.model:Matrix4.multiply(transform,this.modelMatrix,memo.model)):this.modelMatrix;
    const key=memo.key,size=list.length*4;
    let same=matrixSame&&key.length===size;
    if(key.length!==size)key.length=size;
    for(let i=0,k=0;i<list.length;i++,k+=4){
      const {normal,distance}=list[i];
      if(key[k]!==normal.x||key[k+1]!==normal.y||key[k+2]!==normal.z||key[k+3]!==distance){
        key[k]=normal.x;key[k+1]=normal.y;key[k+2]=normal.z;key[k+3]=distance;same=false;
      }
    }
    if(same)stats.planeHits++;
    else{
      memo.planes=list.map((plane,i)=>Plane.transform(plane,model,memo.planes[i]??new Plane(new Cartesian3(1,0,0),0)));
      stats.planeTransforms++;
    }
    // Cesium's own loop, over the planes it would have transformed.
    let intersection=!this.unionClippingRegions&&list.length>0?OUTSIDE:INSIDE;
    const transformed=memo.planes;
    for(let i=0;i<transformed.length;i++){
      const value=volume.intersectPlane(transformed[i]);
      if(value===INTERSECTING)intersection=value;
      else if(this._testIntersection(value))return reported(this,value);
    }
    return reported(this,intersection);
  };
  const memo={stats:()=>({...stats}),release(){
    if(polygon.computeRectangle!==computeRectangle)polygon.computeRectangle=computeRectangle;
    if(planes.computeIntersectionWithBoundingVolume!==intersect)planes.computeIntersectionWithBoundingVolume=intersect;
    if(collection&&polygonIntersect&&collection.computeIntersectionWithBoundingVolume!==polygonIntersect)collection.computeIntersectionWithBoundingVolume=polygonIntersect;
    if(tile&&process&&tile.process!==process)tile.process=process;
    delete planes.aerodtClippingMemo;
  }};
  planes.aerodtClippingMemo=memo;
  return memo;
}

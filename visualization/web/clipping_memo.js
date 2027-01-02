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
//   ClippingPolygon, clip_tileset.js), so polygons marked `aerodtFrozen` keep the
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
// * ClippingPolygonCollection.computeIntersectionWithBoundingVolume is asked about every tile visited, twice a
//   frame, and compares the tile's rectangle on the globe to each outline's rectangle. The operations map
//   carries 131 outlines. Measured 2026-11-23 on a still, wide view of Seoul (818 tiles visited a frame): 2.9 ms of
//   every frame, an eighth of it. A tile's box does not change and nor do outlines that are frozen, so the answer
//   is kept with the volume it was worked out for, and proved still good by value before it is used: the box
//   (centre and half axes; or the sphere; or the region) and which outlines the collection holds. For a city
//   marked to carry the same clip shader everywhere we already know the answer, even on a tile's first visit.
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
  // Cesium 1.143 converts the very same six camera planes from Cartesian4
  // for every single ground tile, draw and shadow caster. Keep only the
  // converted values per frustum. Never cache a visibility result: the
  // aircraft and its bounding volume can move between calls in one frame.
  const frustum=C.VERSION==='1.143.0'?C.CullingVolume?.prototype:null;
  const visibility=frustum?.computeVisibility,converted=new WeakMap();
  function visible(volume){
    const sides=this.planes;
    let stored=converted.get(this),crossing=false;
    if(!stored){stored=[];converted.set(this,stored);}
    for(let i=0;i<sides.length;i++){
      const side=sides[i];
      let plane=stored[i];
      const n=plane?.normal;
      if(!n||n.x!==side.x||n.y!==side.y||n.z!==side.z||plane.distance!==side.w)
        stored[i]=plane=Plane.fromCartesian4(side,plane);
      const result=volume.intersectPlane(plane);
      if(result===OUTSIDE)return OUTSIDE;
      if(result===INTERSECTING)crossing=true;
    }
    return crossing?INTERSECTING:INSIDE;
  }
  if(typeof visibility==='function'&&typeof Plane.fromCartesian4==='function')frustum.computeVisibility=visible;
  const stats={rectangleHits:0,planeHits:0,planeTransforms:0,keptClipped:0,keptPolygonClipped:0,polygonHits:0,polygonAnswers:0,unseen:0};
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
  // What a bounding volume is, as sixteen numbers: its centre and half axes (a box), or its radius (a sphere), and
  // its rectangle (a region).
  const SIGNATURE=16,signature=new Array(SIGNATURE);
  const sign=volume=>{
    const box=volume.boundingVolume,centre=box?.center??volume.boundingSphere?.center,axes=box?.halfAxes,region=volume.rectangle;
    signature[0]=centre?.x;signature[1]=centre?.y;signature[2]=centre?.z;
    if(axes)for(let i=0;i<9;i++)signature[3+i]=axes[i];
    else{signature[3]=box?.radius??volume.boundingSphere?.radius;for(let i=4;i<12;i++)signature[i]=0;}
    signature[12]=region?.west;signature[13]=region?.south;signature[14]=region?.east;signature[15]=region?.north;
    return signature;
  };
  // Which outlines a collection holds: an object that is replaced whenever they are not the ones last seen. Only a
  // collection whose outlines are all frozen is remembered for; any other is asked every time, as before.
  const holding=owner=>{
    const list=owner._polygons;
    if(!Array.isArray(list))return null;
    let held=owner.aerodtHeld;
    if(!held||held.count!==list.length||held.first!==list[0]||held.last!==list[list.length-1]||held.inverse!==owner.inverse){
      held=owner.aerodtHeld={count:list.length,first:list[0],last:list[list.length-1],inverse:owner.inverse,
        frozen:list.length>0&&list.every(outline=>outline?.aerodtFrozen===true)};
    }
    return held.frozen?held:null;
  };
  if(typeof polygonIntersect==='function')collection.computeIntersectionWithBoundingVolume=function(volume,ellipsoid){
    // Non-inverse polygons in Cesium 1.143 can only yield INTERSECTING or OUTSIDE.
    // We promote OUTSIDE to INTERSECTING to keep one shader. Skip both the box
    // conversion and the polygon walk, including on every change of ground lift.
    // The GPU still clips the actual fragments against the signed distance field.
    if(this.aerodtAlwaysClip===true&&!this.inverse){stats.keptPolygonClipped++;return INTERSECTING;}
    const held=volume!==null&&typeof volume==='object'?holding(this):null;
    let value;
    if(!held)value=polygonIntersect.call(this,volume,ellipsoid);
    else{
      const now=sign(volume);
      let memo=volume.aerodtPolygonClip,same=memo!==undefined&&memo.held===held;
      if(same){const kept=memo.signature;for(let i=0;i<SIGNATURE;i++)if(kept[i]!==now[i]){same=false;break;}}
      if(same){stats.polygonHits++;value=memo.value;}
      else{
        value=polygonIntersect.call(this,volume,ellipsoid);
        if(memo===undefined)volume.aerodtPolygonClip={held,signature:now.slice(),value};
        else{memo.held=held;for(let i=0;i<SIGNATURE;i++)memo.signature[i]=now[i];memo.value=value;}
        stats.polygonAnswers++;
      }
    }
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
      // A map callback capturing model and memo forced a new lexical
      // environment even for unchanged tiles. Keep the work on a miss.
      const transformed=memo.planes;
      transformed.length=list.length;
      for(let i=0;i<list.length;i++){
        transformed[i]=Plane.transform(list[i],model,transformed[i]??new Plane(new Cartesian3(1,0,0),0));
      }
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
  // The octagon round the city only tells the traversal which tiles to leave out. Its sides stand outside the circle the
  // city has faded away in (building_streaming.js), so they never cut a pixel, yet each pixel read all eight from a
  // texture and turned them into the camera's frame: a quarter of what the city cost on built-in graphics (3.3 of
  // 12.3 ms, 2026-12-30). A collection marked `aerodtCullOnly` stays out of the programs. What they get in its place is
  // said by `aerodtProgram`.
  const stage=C.ModelClippingPlanesPipelineStage,cut=stage?.process;
  if(typeof cut==='function')stage.process=function(resources,model,frame){
    if(model?.clippingPlanes?.aerodtCullOnly===true){stats.unseen++;model.clippingPlanes.aerodtProgram?.(resources.shaderBuilder,frame?.context);return;}
    return cut.call(this,resources,model,frame);
  };
  const memo={stats:()=>({...stats}),release(){
    if(frustum?.computeVisibility===visible)frustum.computeVisibility=visibility;
    if(typeof cut==='function')stage.process=cut;
    if(polygon.computeRectangle!==computeRectangle)polygon.computeRectangle=computeRectangle;
    if(planes.computeIntersectionWithBoundingVolume!==intersect)planes.computeIntersectionWithBoundingVolume=intersect;
    if(collection&&polygonIntersect&&collection.computeIntersectionWithBoundingVolume!==polygonIntersect)collection.computeIntersectionWithBoundingVolume=polygonIntersect;
    if(tile&&process&&tile.process!==process)tile.process=process;
    delete planes.aerodtClippingMemo;
  }};
  planes.aerodtClippingMemo=memo;
  return memo;
}

// The ring of far stand-ins beyond the photo circle.
//
// The relay puts a far stand-in above every coarsest building mesh of the precise 3D
// tiles (extras.aerodtFar: every building as a plain prism, one draw, a few kilobytes;
// communication/external/vworld_far.py). building_streaming.js keeps the tiles out to
// the far range and names the circle on the ground that photo meshes may be drawn on
// (`tileset.aerodtPhotoCircle`: what the whole city was clipped to before). This decides,
// tile by tile, what that means:
//
//   'hold'  a stand-in wholly outside the circle is never refined: out there the city
//           costs a draw a tile, however near the error says it is;
//   null    a stand-in on the circle, and everything under one, is judged by its error
//           like any tile: the stand-in gives way to the mesh as the camera comes near;
//   'cull'  a mesh with no stand-in above it (bridges, landmarks) wholly outside the
//           circle is not visited: it was clipped there before the ring existed;
//   'pass'  a tileset with no circle (a hybrid view, which has simple buildings around
//           its photos) passes every stand-in over and draws the meshes as it always did.
//
// Wrapped once per engine, as the lift is (building_streaming.js). The queue also
// puts the foreground first when a new view needs both photos and distant blocks.
// Display only. Source geometry and cache budgets stay fixed. Revalidate on Cesium upgrades.
export const RING_KIND=Object.freeze({none:0,far:1,under:2,bare:3});
// Too small to show (2026-12-17). From high over a city every coarsest tile was still drawn, one draw each, though
// its buildings were a pixel or less: the operations watch looking at all of Seoul from 48 km drew 1,587 tiles
// (five million triangles) and took 30 to 38 ms a frame on an RTX 4090, nearly all of it this. A stand-in or a bare
// mesh whose tallest thing (its relief, at least a house's footprint) covers fewer than `tileset.aerodtSmallPixels`
// pixels at its distance is not drawn, and nothing under it is visited. Tiles holding towers stay to the horizon;
// low-rise blocks go where the ground photograph already shows the same roofs. Display only.
//
// Not drawing them was a fifth of the gain: each was still judged every frame (its transform, two distances, two
// errors, the frustum and the clip planes: about 12 microseconds a tile on a 14900K, 20 ms for the 1,600 of Seoul).
// A tile found too small with room to spare is therefore left alone ("rests") until the camera has moved far enough
// that it could have grown to the limit: its size goes as one over its distance, so a tile at `share` of the limit
// cannot reach it before the camera has come (1 - share) of the way to it. The same lens and picture height only.
//
// And most of what was judged were the folders above the stand-ins (3,000 of the 7,300 tiles a frame over Seoul, a
// tree seventeen deep with two to four children a tile). A folder knows the tallest thing under it (the greatest
// relief of the stand-ins and bare meshes below, worked out once for each shape of the tree); when even that is too
// small at the folder's own distance, by a margin since a child's volume may reach a little past its parent's, the
// whole folder is skipped and rests like a tile. A folder not opened yet (an external tileset) is never skipped.
export const SMALL_FOOT_M=30,SMALL_REST_MARGIN=.9,SMALL_FOLDER_SHARE=.85;
// How far the camera may move before a tile at `distance` showing `pixels` of the `small` it needs must be asked again.
export function smallRestRoom(distance,pixels,small){
  return pixels<small?distance*(1-pixels/small)*SMALL_REST_MARGIN:0;
}
export function shownPixels(relief,distance,bufferHeight,sseDenominator,pixelRatio=1){
  const size=Number.isFinite(relief)?Math.max(relief,SMALL_FOOT_M):Infinity;
  return size*bufferHeight/(Math.max(distance,1e-7)*sseDenominator*pixelRatio);
}
// The greatest relief of the content under a tile, NaN where it is not known. Worked out again when the tree has
// gained or lost tiles (an external tileset arriving or let go).
export function tallestUnder(tile){
  const shape=tile._tileset?._statistics?.numberOfTilesTotal??0;
  if(tile.aerodtTallestFor===shape)return tile.aerodtTallest;
  const kind=ringKind(tile);
  let tallest;
  if(kind===RING_KIND.far||kind===RING_KIND.bare)tallest=reliefOf(tile);
  else{
    const children=tile.children;
    if(!children?.length)tallest=NaN;
    else{
      tallest=0;
      for(let i=0;i<children.length;i++){
        const under=tallestUnder(children[i]);
        if(!(under>=0)){tallest=NaN;break;}
        if(under>tallest)tallest=under;
      }
    }
  }
  tile.aerodtTallest=tallest;tile.aerodtTallestFor=shape;
  return tallest;
}
function reliefOf(tile){
  let relief=tile.aerodtRelief;
  if(relief===undefined){
    const region=tile._header?.boundingVolume?.region??tile._header?.content?.boundingVolume?.region;
    relief=tile.aerodtRelief=Array.isArray(region)&&region.length===6&&Number.isFinite(region[5]-region[4])?region[5]-region[4]:NaN;
  }
  return relief;
}

const isFar=tile=>tile._header?.extras?.aerodtFar===true;
function underFar(tile){
  let under=tile.aerodtUnderFar;
  if(under===undefined){const parent=tile.parent;under=tile.aerodtUnderFar=parent?isFar(parent)||underFar(parent):false;}
  return under;
}
// What a tile is to the ring. It never changes, so it is worked out once.
export function ringKind(tile){
  let kind=tile.aerodtRingKind;
  if(kind===undefined){
    kind=isFar(tile)?RING_KIND.far:underFar(tile)?RING_KIND.under
      :String(tile._contentResource?.url??'').includes('.b3dm')?RING_KIND.bare:RING_KIND.none;
    tile.aerodtRingKind=kind;
  }
  return kind;
}
// `distance(a, b)` between two points; `circle` is {center, range} or null.
export function ringRule(tile,circle,distance){
  const kind=ringKind(tile);
  if(kind!==RING_KIND.far&&kind!==RING_KIND.bare)return null;
  if(!circle)return kind===RING_KIND.far?'pass':null;
  const sphere=tile.boundingSphere;
  if(!sphere||!(distance(sphere.center,circle.center)-sphere.radius>circle.range))return null;
  return kind===RING_KIND.far?'hold':'cull';
}

// The relay inserts one parent above a photo block (_add_far_level), with
// exactly the same extent. Cesium's optional children-union rejection would
// measure the photo all over again just to prove that its visible parent
// might be visible. A real refinement still visits the child normally.
function samePhotoBounds(tile){
  if(tile.children?.length!==1)return false;
  const child=tile.children[0]._header,region=tile._header.boundingVolume?.region;
  const inner=child?.boundingVolume?.region;
  return !child?.transform&&!child?.viewerRequestVolume&&region?.length===6&&inner?.length===6&&
    region.every((value,i)=>Number.isFinite(value)&&value===inner[i]);
}

// Each of the Camera world-space getters checks its transform and basis.
// A synchronous 1.143 visibility pass reads the same values many thousands
// of times. Sample once for that pass, even in flight. Never replace the
// viewer camera or share the sample with picking, preload or another eye.
function visibilityFrame(memo,frame){
  const camera=frame.camera;
  if(memo.source!==frame||memo.camera!==camera){
    memo.source=frame;
    memo.camera=camera;
    memo.view=Object.create(frame);
    memo.view.camera={};
  }
  const sample=memo.view.camera;
  sample.positionWC=camera.positionWC;
  sample.directionWC=camera.directionWC;
  sample.positionCartographic=camera.positionCartographic;
  sample.frustum=camera.frustum;
  return memo.view;
}

// Watching a city from a fixed eye, the fleet moves but the buildings do
// not. Compare the inputs to Cesium 1.143 tile visibility once per traversal.
// Keep the traversal itself: styling, tile requests, cache touches, arrival
// fades, picking and showing the flight are all still the engine's work.
function sameCityView(set,frame,memo,consecutive){
  const {camera,context,cullingVolume}=frame;
  const stats=set._statistics,clip=set.clippingPlanes,polygons=set.clippingPolygons;
  if(!memo.render||!set.tilesLoaded||
     !stats||stats.numberOfPendingRequests||stats.numberOfTilesProcessing||set._modelMatrixChanged||
     !(camera?.timeSinceMoved>.1)||!(camera.frustum?.sseDenominator>0)||!cullingVolume?.planes||!context||!set.modelMatrix||
     (polygons?.enabled&&(!polygons.aerodtAlwaysClip||polygons.inverse))){
    memo.key.length=0;
    return false;
  }
  const {positionWC:eye,directionWC:dir,frustum:lens}=memo.view.camera;
  const circle=set.aerodtPhotoCircle,center=circle?.center,draw=circle?.drawCenter;
  const key=memo.key;
  let same=consecutive,i=0;
  const check=value=>{if(key[i]!==value){same=false;key[i]=value;}i++;};
  const matrix=value=>{for(let j=0;j<16;j++)check(value[j]);};
  check(camera);check(eye.x);check(eye.y);check(eye.z);check(dir.x);check(dir.y);check(dir.z);
  check(lens.fov);check(lens.sseDenominator);check(context.drawingBufferWidth);check(context.drawingBufferHeight);
  check(frame.pixelRatio);check(frame.verticalExaggeration);check(frame.verticalExaggerationRelativeHeight);
  for(const p of cullingVolume.planes){check(p.x);check(p.y);check(p.z);check(p.w);}
  matrix(set.modelMatrix);
  check(stats.numberOfTilesTotal);check(stats.numberOfTilesWithContentReady);
  check(set.memoryAdjustedScreenSpaceError);check(set.maximumScreenSpaceError);
  check(set.dynamicScreenSpaceError);check(set._dynamicScreenSpaceErrorComputedDensity);check(set.dynamicScreenSpaceErrorFactor);
  check(set.progressiveResolutionHeightFraction);check(set.foveatedScreenSpaceError);check(set.foveatedConeSize);
  check(set.foveatedMinimumScreenSpaceErrorRelaxation);check(set.foveatedInterpolationCallback);check(set.isSkippingLevelOfDetail);
  check(set.aerodtDetailShape);check(set.aerodtSmallPixels);check(set.aerodtOverviewCamera);
  check(center?.x);check(center?.y);check(center?.z);check(circle?.range);
  check(draw?.x);check(draw?.y);check(draw?.z);check(circle?.drawRange);
  check(polygons);check(polygons?.enabled);check(clip);check(clip?.enabled);
  if(clip?.enabled){
    check(clip.aerodtAlwaysClip);check(clip.unionClippingRegions);
    matrix(set.clippingPlanesOriginMatrix);matrix(clip.modelMatrix);
    for(let j=0;j<clip.length;j++){
      const p=clip.get(j);
      check(p.normal.x);check(p.normal.y);check(p.normal.z);check(p.distance);
    }
  }
  if(key.length!==i){key.length=i;same=false;}
  return same;
}

export function installFarBuildingRing(C){
  const proto=C?.Cesium3DTile?.prototype;
  if(!proto||typeof proto.getScreenSpaceError!=='function'||typeof proto.visibility!=='function')return false;
  if(proto.aerodtFarRing)return true;
  const error=proto.getScreenSpaceError,visibility=proto.visibility;
  const distance=C.Cartesian3.distance,outside=C.CullingVolume.MASK_OUTSIDE;
  const hints=C.VERSION==='1.143.0'?C.Cesium3DTileOptimizationHint:null;
  const renderPass=C.VERSION==='1.143.0'?C.Cesium3DTilePass?.RENDER:undefined,mode3D=C.SceneMode?.SCENE3D;
  proto.getScreenSpaceError=function(frameState,useParentGeometricError,progressiveResolutionHeightFraction){
    const value=error.call(this,frameState,useParentGeometricError,progressiveResolutionHeightFraction);
    // Skip-LOD also asks a child for its parent's error to decide which
    // level should be requested. Both checks must see the same footprint.
    const tile=useParentGeometricError?this.parent:this;
    if(!tile)return value;
    const kind=ringKind(tile),tileset=this._tileset;
    if(kind===RING_KIND.far&&tileset?.aerodtPhotoRequests&&hints&&
       tile._optimChildrenWithinParent===hints.USE_OPTIMIZATION&&samePhotoBounds(tile))
      tile._optimChildrenWithinParent=hints.SKIP_OPTIMIZATION;
    // The overhead pass can fill a whole district. Ask for the roof
    // outlines, not every intermediate facade atlas along that route.
    // The normal camera, cockpit and pilot's look-around keep their own SSE.
    if(tileset?.aerodtOverviewCamera && frameState.camera===tileset.aerodtOverviewCamera &&
       (kind===RING_KIND.far || kind===RING_KIND.under))
      return Math.min(value,tileset.memoryAdjustedScreenSpaceError*.5);
    // A single large hall or stadium can change outline completely at the
    // last LOD. Request that child farther out while it covers fewer pixels.
    // Do not multiply whole blocks, the hybrid view, or the memory budget.
    if(kind===RING_KIND.under&&tileset?.aerodtPhotoRequests&&tileset.aerodtPhotoCircle&&
       tile.geometricError>0&&tile.geometricError<=5&&tile.children?.length===1&&
       tile.children[0].geometricError===0&&tileset.memoryAdjustedScreenSpaceError<=tileset.maximumScreenSpaceError){
      const radius=tile.boundingSphere?.radius;
      if(radius>125){
        // Cesium may defer a peripheral leaf until the camera stops even
        // though the final LOD is already selected. Match the progressive
        // priority check to that selection for this one large footprint.
        const progressive=progressiveResolutionHeightFraction>0&&progressiveResolutionHeightFraction<=.5&&
          progressiveResolutionHeightFraction===tileset.progressiveResolutionHeightFraction;
        const pixels=progressive?error.call(this,frameState,useParentGeometricError):value;
        return pixels*(1+Math.min(1,(radius-125)/95));
      }
    }
    if(useParentGeometricError||kind!==RING_KIND.far)return value;
    const rule=ringRule(this,tileset.aerodtPhotoCircle,distance);
    // Either side of the tileset's own limit, whatever that is this frame.
    if(rule==='hold')return Math.min(value,tileset.memoryAdjustedScreenSpaceError*.5);
    if(rule==='pass')return Math.max(value,tileset.memoryAdjustedScreenSpaceError*2+1);
    return value;
  };
  proto.visibility=function(frameState,parentVisibilityPlaneMask){
    const overview=this._tileset?.aerodtOverviewCamera;
    const preload=overview && frameState.camera===overview;
    if(preload && ringKind(this)===RING_KIND.bare)return outside;
    const small=this._tileset?.aerodtSmallPixels;
    if(small>0 && !preload){
      const kind=ringKind(this),denominator=frameState.camera?.frustum?.sseDenominator;
      if(kind!==RING_KIND.under && denominator>0 && this._distanceToCamera>0){
        const folder=kind===RING_KIND.none,limit=folder?small*SMALL_FOLDER_SHARE:small;
        const pixels=shownPixels(folder?tallestUnder(this):reliefOf(this),this._distanceToCamera,frameState.context.drawingBufferHeight,denominator,frameState.pixelRatio);
        if(pixels<limit){
          const rest=this.aerodtSmallRest??={x:0,y:0,z:0,room2:0,small:0,lens:0,camera:null};
          const room=smallRestRoom(this._distanceToCamera,pixels,limit),eye=frameState.camera.positionWC;
          rest.x=eye.x;rest.y=eye.y;rest.z=eye.z;rest.room2=room*room;rest.small=small;
          rest.lens=frameState.context.drawingBufferHeight/(denominator*frameState.pixelRatio);rest.camera=frameState.camera;
          return outside;
        }
      }
    }
    const circle=this._tileset?.aerodtPhotoCircle;
    if(circle){
      const kind=ringKind(this);
      if(kind===RING_KIND.bare && ringRule(this,circle,distance)==='cull')return outside;
      // The planes enclose a square. Its corners lie beyond the shader's
      // circular fade. Keep every intersecting block, including the fade,
      // but avoid fetching and drawing wholly invisible stand-ins.
      if(kind===RING_KIND.far && !preload && circle.drawRange>0){
        const sphere=this.boundingSphere;
        if(sphere && distance(sphere.center,circle.drawCenter??circle.center)>circle.drawRange+sphere.radius)return outside;
      }
    }
    return visibility.call(this,frameState,parentVisibilityPlaneMask);
  };
  // A resting tile (too small to show, above) is not judged again until the same camera has moved out of its room.
  const judge=proto.updateVisibility;
  if(typeof judge==='function')proto.updateVisibility=function(frameState){
    const set=this._tileset;
    if(set?.aerodtArrival?.records.size)set.aerodtArrival.keep(this);
    if(renderPass!==undefined&&set?.aerodtPhotoRequests&&Number.isFinite(set._updatedVisibilityFrame)){
      const pass=set._updatedVisibilityFrame;
      if(this._updatedVisibilityFrame===pass)return;
      const memo=set.aerodtCityView??={pass:-1,repeat:false,key:[]};
      if(memo.pass!==pass){
        const consecutive=memo.pass+1===pass;
        memo.pass=pass;
        memo.render=set._pass===renderPass&&frameState.mode===mode3D&&frameState.passes?.render&&
          frameState.camera!==set.aerodtOverviewCamera;
        if(memo.render)visibilityFrame(memo,frameState);
        memo.repeat=sameCityView(set,frameState,memo,consecutive);
      }
      if(memo.repeat&&this._updatedVisibilityFrame===pass-1&&
         !this._contentBoundingVolume){
        // Child rejection may have set _visible to false *after* the raw
        // plane test. Start with that test again so child selection is live.
        this._visible=this._visibilityPlaneMask!==outside;
        this._updatedVisibilityFrame=pass;
        return;
      }
      if(memo.render)frameState=memo.view;
    }
    const rest=this.aerodtSmallRest;
    if(rest!==undefined && rest.room2>0 && rest.camera===frameState.camera){
      const tileset=this._tileset;
      if(this._updatedVisibilityFrame===tileset._updatedVisibilityFrame)return;
      const eye=frameState.camera.positionWC,dx=eye.x-rest.x,dy=eye.y-rest.y,dz=eye.z-rest.z;
      const denominator=frameState.camera.frustum?.sseDenominator;
      if(dx*dx+dy*dy+dz*dz<rest.room2 && rest.small===tileset.aerodtSmallPixels &&
         rest.lens===frameState.context.drawingBufferHeight/(denominator*frameState.pixelRatio)){
        this._visibilityPlaneMask=outside;this._visible=false;
        this._updatedVisibilityFrame=tileset._updatedVisibilityFrame;
        return;
      }
      rest.room2=0;
    }
    return judge.call(this,frameState);
  };
  // When looking nearly level, Cesium ranks hundreds of tiny blocks on the
  // horizon above all foreground photos. Its 1.143 render priorities occupy
  // [1e10, 1.2e10), smaller first. Subdivide that same interval by distance
  // to the *nearest* point of the tile. Within each band retain the native
  // foveation, progressive resolution and error order. A fixed destination
  // can also share the front of the terrain queue for a bounded time.
  const priority=proto.updatePriority;
  if(typeof priority==='function')proto.updatePriority=function(){
    priority.call(this);
    const tileset=this._tileset;
    if(!tileset?.aerodtPhotoRequests)return;
    // At a place seen for the first time the stand-ins and the documents go first (city_arrival.js).
    const arrival=tileset.aerodtArrival,ahead=arrival?.ahead(this);
    if(ahead!==undefined){this._priority=ahead;return;}
    let rank=this._priority-1e10,metres=this._distanceToCamera;
    // The ground's nonnegative priorities can otherwise occupy every
    // connection until the camera has stopped. Keep Cesium's order within
    // the two requests per frame allowed by LiveGlobe during a deck visit.
    if(tileset.aerodtPortRequests>0 && this._priority>=0 && this._priority<1.2e10 &&
       (metres<900 || this._contentResource?.url?.includes('.json'))){
      tileset.aerodtPortRequests--;
      this._priority=-2+this._priority/1e11;
      return;
    }
    if(!(rank>=0&&rank<2e9&&Number.isFinite(metres)))return;
    // There the photos of one block are asked for together, the block nearest the middle of the picture first. A
    // document that names more of them (about 5 KB) goes before them all: nothing below it can be asked for until then.
    const block=arrival?.blockOf(this);
    if(block){
      metres=block._distanceToCamera;
      rank=this._contentResource?.url?.includes('.json')?0:Math.min(1,block._foveatedFactor||0)*1.9e9+rank*.05;
    }
    const band=metres<800?0:metres<1600?1:metres<3500?2:3;
    this._priority=1e10+(band*2e9+rank)*.25;
  };
  // A fast relay can finish hundreds of downloads before a phone has
  // uploaded the last turn's textures. Like a busy Cesium scheduler, return
  // undefined: the *current* view ranks the next requests again next frame.
  const request=proto.requestContent;
  if(typeof request==='function')proto.requestContent=function(...args){
    const tileset=this._tileset,limit=tileset?.aerodtTileWindow;
    if(limit>0){
      const stats=tileset.statistics;
      const slots=tileset.aerodtBusyTurn?(tileset.aerodtTurnPacing?.slots??Math.ceil(limit/2)):limit;
      if(stats && stats.numberOfPendingRequests+stats.numberOfTilesProcessing>=slots)return undefined;
    }
    return request.apply(this,args);
  };
  proto.aerodtFarRing=true;
  return true;
}

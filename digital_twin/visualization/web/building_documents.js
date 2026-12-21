// V-World uses explicit external JSON documents. Cesium 1.143 adds their
// *meshes* to its LRU, not the documents. Even after every mesh is unloaded
// they keep the subtree (volumes, URLs, matrices and links) for the lifetime
// of the map. On a city flight this amounted to over 30,000 resident nodes.
//
// This adapter knows the 1.143 external-tile lifecycle (Cesium3DTile.makeContent,
// process, unloadContent and Cesium3DTileset.loadTileset). Leave any other
// renderer, content type, unfamiliar state or resident subtree entirely alone.
const RETAIN_FRAMES=360, KEEP_NODES=5600, WALK_LIMIT=3000;

function inactive(tile,cutoff){
  if(!tile||tile.cacheNode||tile.contentFailed||tile.contentExpired||tile._expiredContent||
     tile.hasImplicitContent||tile.hasMultipleContents||tile._debugBoundingVolume||
     tile._debugContentBoundingVolume||tile._debugViewerRequestVolume||tile.isDestroyed?.())return false;
  if(!(tile._visitedFrame<=cutoff&&tile._selectedFrame<=cutoff&&tile._touchedFrame<=cutoff))return false;
  if(tile.hasTilesetContent||tile.hasEmptyContent)return tile.contentReady===true&&!tile.hasRenderableContent;
  return tile.contentUnloaded===true&&tile.contentReady===false;
}

export function retainBuildingDocuments(C,scene,tileset){
  if(!/^1\.143(?:\.0)?$/.test(C?.VERSION)||!['bc','astc'].includes(tileset?.aerodtTextureCodec)||
     !tileset.tileLoad?.addEventListener||!scene?.postRender?.addEventListener)return null;
  const documents=new Set(),released=new WeakSet(),branch=[];
  const stats={released:0,nodes:0,restored:0};
  let walk,closed=false;
  const onLoad=tileset.tileLoad.addEventListener(tile=>{
    if(!tile.hasTilesetContent||!tile._contentResource?.url?.includes('/api/visualization/vworld/3d/'))return;
    if(released.delete(tile))stats.restored++;
    documents.add(tile);
  });
  const after=scene.postRender.addEventListener(()=>{
    if(closed||tileset.isDestroyed?.()||!documents.size||tileset.debugFreezeFrame)return;
    const frame=scene.frameState?.frameNumber,counts=tileset.statistics;
    if(!Number.isFinite(frame)||frame%3||!(counts?.numberOfTilesTotal>KEEP_NODES))return;
    const cutoff=frame-RETAIN_FRAMES;
    // A bounded, round-robin inspection. No array of the entire tree, no
    // callbacks that mutate it during selection, no GPU destruction or trim.
    let inspected=0;
    for(let i=0;i<6&&inspected<WALK_LIMIT;i++){
      walk??=documents.values();
      const root=walk.next().value;
      if(!root){walk=null;break;}
      if(root.isDestroyed?.()){documents.delete(root);continue;}
      if(!inactive(root,cutoff)||!root.children?.length||typeof root.unloadContent!=='function')continue;
      branch.length=0;
      for(const item of root.children)branch.push(item);
      let ok=true;
      for(let n=0;n<branch.length;n++){
        const tile=branch[n];
        if(++inspected>WALK_LIMIT||!inactive(tile,cutoff)||!Array.isArray(tile.children)){ok=false;break;}
        for(const child of tile.children)branch.push(child);
      }
      if(!ok||branch.length>=counts.numberOfTilesTotal){branch.length=0;continue;}
      // Every descendant is either metadata or already unloaded by Cesium.
      // Re-arm only the original external URI. Keep its parent, transformation,
      // coverage and request untouched. On return Cesium creates the children
      // itself, with the same datum correction and cacheable relay URLs.
      for(const tile of branch)if(tile.hasTilesetContent)documents.delete(tile);
      documents.delete(root);
      released.add(root);
      root.children.length=0;
      root.hasTilesetContent=false;
      root.hasRenderableContent=true;
      root.unloadContent();
      counts.numberOfTilesTotal-=branch.length;
      stats.nodes+=branch.length;stats.released++;
      branch.length=0;
      break;
    }
  });
  return {stats,destroy(){
    if(closed)return;
    closed=true;onLoad?.();after?.();walk=null;documents.clear();branch.length=0;
  }};
}

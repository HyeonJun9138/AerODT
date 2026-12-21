// Read the same resident heightmap used for the rendered ground. In Cesium
// 1.143 Globe.getHeight ray-tests the mesh for each point, even for a regular
// height grid. Thousands of such tests can stall a single night-scene frame.
// Inspect existing children only. The public child getters allocate new tiles.
// Never hold a tile past this call or use this path for flight altitudes.
export function residentHeight(C,globe,point){
  const roots=globe?._surface?._levelZeroTiles,contains=C.Rectangle?.contains;
  if(Array.isArray(roots)&&contains&&C.HeightmapTerrainData){
    let tile=roots.find(t=>t.rectangle&&contains(t.rectangle,point)),best;
    while(tile){
      if(tile.data?.renderedMesh)best=tile;
      const sw=tile._southwestChild,se=tile._southeastChild,nw=tile._northwestChild,ne=tile._northeastChild;
      tile=sw&&contains(sw.rectangle,point)?sw:se&&contains(se.rectangle,point)?se:
        nw&&contains(nw.rectangle,point)?nw:ne&&contains(ne.rectangle,point)?ne:null;
    }
    const grid=best?.data.terrainData;
    if(grid instanceof C.HeightmapTerrainData&&grid.interpolateHeight){
      const h=grid.interpolateHeight(best.rectangle,point.longitude,point.latitude);
      if(Number.isFinite(h))return h;
    }
  }
  // Quantized World Terrain, changed internals and unloaded heightmaps.
  return globe?.getHeight?.(point);
}

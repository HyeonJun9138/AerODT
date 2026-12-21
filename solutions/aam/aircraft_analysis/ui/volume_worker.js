import {voxelHull,volumeGrid,volumeBounds} from './volume_grid.js';

self.onmessage=({data:{n,meshes,wing,geometry,diameter}})=>{
  const grid=volumeGrid(n,volumeBounds(meshes,geometry,diameter));
  const hull=voxelHull(grid,meshes,wing);
  self.postMessage({grid,...hull},[hull.mask.buffer]);
};

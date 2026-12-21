// One isolated worker per active region. Pull one patch at a time so a long
// draw never leaves a queue of decoded images in the page or the worker.
import {parseLamps,rasterLamps} from './night_road_raster.js';
import {readLightPaths,paintLightPaths} from './road_light_paths.js';
let map,base,profiles;
async function readRoads(){
  try{
    const response=await fetch(base+'_roads.bin',{signal:AbortSignal.timeout(3000)});
    if(!response.ok)return null;
    const roads=readLightPaths(await response.arrayBuffer());
    if(map.longitude===roads.longitude&&map.latitude===roads.latitude)return roads;
  }catch{
    // No optional road patterns. Leave the point lights available.
  }
  return null;
}
self.onmessage=async ({data})=>{
  try {
    if(data.region){
      const {region}=data;
      if(region!=='capital'&&region!=='ulsan')throw new Error('Unknown region');
      base='/visual-assets/environment/street_lights/'+region;
      profiles=null;
      const response=await fetch(base+'.bin');
      if(!response.ok)throw new Error('No lighting map');
      map=parseLamps(await response.arrayBuffer());
      self.postMessage({ready:true,longitude:map.longitude,latitude:map.latitude});
    }else if(data.patch.level==='lights'){
      const pixels=paintLightPaths(await (profiles??=readRoads()),data.patch);
      self.postMessage({id:data.patch.id,pixels},[pixels.buffer]);
    }else{
      if(data.patch.level==='near')profiles??=readRoads();
      const heads=[],pixels=rasterLamps(map,data.patch,heads);
      const fixtures=new Int32Array(heads);
      self.postMessage({id:data.patch.id,pixels,fixtures},[pixels.buffer,fixtures.buffer]);
    }
  }catch{ self.postMessage({error:true}); }
};

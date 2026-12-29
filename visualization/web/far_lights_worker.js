// Lays out the lamps of the land beside the page, one picture at a time and only when the last one has been taken.
import {farPatch,farPatches,readFarLights} from './far_lights_raster.js';
let map,left;
self.onmessage=async({data})=>{
  try{
    if(data.region){
      const response=await fetch('/visual-assets/environment/night_lights/far_'+data.region+'.bin',{signal:AbortSignal.timeout(20000)});
      if(!response.ok)throw new Error('No map of far lights');
      map=await readFarLights(await response.arrayBuffer());left=farPatches(data.part);
    }
    const patch=left.shift();
    if(!patch){self.postMessage({done:true});self.close();return;}
    const pixels=farPatch(map,patch);
    self.postMessage({patch,pixels},[pixels.buffer]);
  }catch{self.postMessage({error:true});}
};

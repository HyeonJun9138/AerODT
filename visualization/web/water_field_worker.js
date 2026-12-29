// Lays squares of the water map off the display thread. One map is kept, the one of the region flown over.
import {readWaterMap,layWater} from './water_field_raster.js';

let url=null,map=null;
self.onmessage=async({data})=>{
  try{
    if(data.url!==url){
      url=data.url;
      map=fetch(url).then(response=>{
        if(!response.ok)throw Error('No water map');
        return response.arrayBuffer();
      }).then(readWaterMap);
    }
    const pixels=layWater(await map,data);
    self.postMessage({id:data.id,pixels},pixels?[pixels.buffer]:[]);
  }catch{
    self.postMessage({id:data.id,error:true});
  }
};

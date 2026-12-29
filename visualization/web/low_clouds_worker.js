// Reads and unpacks the volume of torn cloud beside the page (low_clouds_volume.js).
import {coarseScraps,unpackScraps} from './low_clouds_volume.js';

self.onmessage=async({data:{url,half}})=>{
  try{
    const response=await fetch(url);
    if(!response.ok)throw new Error('scraps.webp '+response.status);
    const picture=await createImageBitmap(await response.blob(),{colorSpaceConversion:'none',premultiplyAlpha:'none'});
    const pen=new OffscreenCanvas(picture.width,picture.height).getContext('2d',{willReadFrequently:true});
    pen.drawImage(picture,0,0);
    const made=unpackScraps(pen.getImageData(0,0,picture.width,picture.height).data,{half});
    made.coarse=coarseScraps(made.scraps);
    self.postMessage(made,[made.scraps.bytes.buffer,made.wisps.bytes.buffer,made.coarse.bytes.buffer]);
  }catch(error){self.postMessage({error:String(error?.message??error)});}
};

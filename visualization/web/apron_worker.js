// Same paint, dimensions, glyphs and colours as the ordinary full-size
// apron. Read only the rows requested by the render thread.
import {paintApron} from './vertiport_paint.js?v=20260917-pilot-detail';
import {bottomUpRows} from './apron_upload.js';

let canvas;
function create(width,height){
  const image=new OffscreenCanvas(width,height);
  image.getContext('2d',{willReadFrequently:true});
  return image;
}
self.onmessage=({data})=>{
  try{
    if(data.layout){
      // The page says how large (apron_upload.js APRON_PIXELS): a worker cannot tell a phone from a desktop.
      const {canvas:image,...painted}=paintApron(data.layout,data.name,create,
        {maxPixels:Number.isInteger(data.maxPixels)&&data.maxPixels>0?Math.min(data.maxPixels,4096):4096,maxPixelsPerMetre:48});
      canvas=image;
      self.postMessage({painted,width:canvas.width,height:canvas.height});
    }else{
      const {y,count}=data;
      const strip=canvas.getContext('2d').getImageData(0,y,canvas.width,count);
      const bytes=bottomUpRows(strip.data,canvas.width,count);
      self.postMessage({y,count,bytes},[bytes.buffer]);
    }
  }catch{self.postMessage({error:true});}
};

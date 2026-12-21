// Copy a north-up Canvas2D raster to a WebGL texture without changing its
// pixels. Do the row swap in the worker so the render loop can pass the
// transferred bytes directly to texSubImage2D.
import {handheld,HANDHELD} from './memory_class.js';

export function bottomUpRows(rgba,width,height){
  const pixels=new Uint32Array(rgba.buffer,rgba.byteOffset,width*height);
  const row=new Uint32Array(width);
  for(let top=0,bottom=(height-1)*width;top<bottom;top+=width,bottom-=width){
    row.set(pixels.subarray(top,top+width));
    pixels.copyWithin(top,bottom,bottom+width);
    pixels.set(row,bottom);
  }
  return new Uint8Array(rgba.buffer,rgba.byteOffset,rgba.byteLength);
}

const STRIP_BYTES=2*1024*1024;
// The longest side of a close vertiport's painted apron: 4096 pixels is up to 64 MB on the graphics card for one
// port, and two are kept. A handheld page (memory_class.js) paints it at half the side, a quarter of the memory.
export const APRON_PIXELS=handheld()?HANDHELD.paintedPixels:4096;

// One worker, one partially filled texture and at most one transferable.
// The base deck remains visible. Only a complete image can be taken by a
// material. Destruction before then releases both sides of the transfer.
export class ApronUpload{
  constructor({record,allocate,request,create=()=>new Worker(new URL('./apron_worker.js',import.meta.url),{type:'module'})}){
    this.request=request;
    this.y=0;
    this.finished=this.failed=this.closed=false;
    try{
      const worker=this.worker=create();
      worker.onerror=event=>{event.preventDefault?.();this.fail();};
      worker.onmessage=({data})=>{
        if(this.closed||this.worker!==worker)return;
        try{
          if(data.painted&&!this.texture){
            const {width,height}=data;
            if(![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=4096))throw Error('Invalid apron size');
            this.painted=data.painted;
            this.width=width;this.height=height;
            this.texture=allocate(width,height);
            this.read();
          }else if(data.y===this.y&&data.count===this.count&&!this.bytes&&
              data.bytes instanceof Uint8Array&&data.bytes.byteLength===this.width*this.count*4){
            this.bytes=data.bytes;
            request();
          }else this.fail();
        }catch{this.fail();}
      };
      worker.postMessage({layout:record.layout,name:record.name,maxPixels:APRON_PIXELS});
    }catch{this.fail();}
  }
  read(){
    this.count=Math.min(this.height-this.y,Math.floor(STRIP_BYTES/(this.width*4)));
    this.worker.postMessage({y:this.y,count:this.count});
  }
  advance(){
    if(!this.bytes||this.closed)return false;
    try{
      const {bytes,width,height,y,count}=this;
      this.bytes=null;
      this.texture.copyFrom({source:{width,height:count,arrayBufferView:bytes},xOffset:0,yOffset:height-y-count});
      this.y+=count;
      if(this.y===height){
        this.worker.terminate();
        this.worker=null;
        this.finished=true;
      }else this.read();
    }catch{this.fail();}
    return true;
  }
  fail(){
    if(this.closed)return;
    this.failed=true;
    this.destroy();
    this.request();
  }
  take(){
    if(!this.finished||this.closed)return null;
    const texture=this.texture;
    this.texture=null;
    this.destroy();
    return {...this.painted,texture};
  }
  destroy(){
    if(this.closed)return;
    this.closed=true;
    this.worker?.terminate();
    this.worker=this.bytes=null;
    if(this.texture&&!this.texture.isDestroyed?.())this.texture.destroy();
    this.texture=null;
  }
}

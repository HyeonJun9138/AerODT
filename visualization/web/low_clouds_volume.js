// The volume of torn cloud: read from one grey picture, unpacked beside the page and kept once for a drawing context.
// Made by tools/visual_assets/build_low_clouds.py. The picture holds the layers of four cubes one after the other, side by
// side across its width: how far a place is inside a cloud, how much water hangs there, broad and fine wisps.
export const SCRAPS_URL='/visual-assets/environment/low_clouds/scraps.webp';
export const SCRAPS=Object.freeze({side:8192,high:640,range:256,cells:256,layers:40});   // metres; cells across and up
export const WISPS=Object.freeze({cells:64,great:1240,broad:310,fine:83});               // metres one repeat covers
export const SHEET=Object.freeze({width:2048,height:2816});

// One byte a pixel is all there is in it: red stands for the grey. `half`: every second cell sideways, for a phone.
export function unpackScraps(rgba,{half=false}={}){
  const {width}=SHEET;
  if(rgba.length!==width*SHEET.height*4)throw new Error('scraps.webp has another size');
  let top=0;
  const cube=(cells,layers)=>{
    const across=width/cells,from=top;
    top+=Math.ceil(layers/across)*cells;
    return (x,y,z)=>rgba[4*((from+Math.floor(z/across)*cells+y)*width+(z%across)*cells+x)];
  };
  const pair=(cells,layers,step)=>{
    const first=cube(cells,layers),second=cube(cells,layers),size=cells/step,out=new Uint8Array(size*size*layers*2);
    for(let z=0,o=0;z<layers;z++)for(let y=0;y<size;y++)for(let x=0;x<size;x++)for(const read of [first,second]){
      let sum=0;
      for(let j=0;j<step;j++)for(let i=0;i<step;i++)sum+=read(x*step+i,y*step+j,z);
      out[o++]=Math.round(sum/(step*step));
    }
    return {bytes:out,size,layers};
  };
  return {scraps:pair(SCRAPS.cells,SCRAPS.layers,half?2:1),wisps:pair(WISPS.cells,WISPS.cells,1)};
}
// What the page itself keeps of it, to know how far a place is inside a cloud.
export function coarseScraps({bytes,size,layers},cells=64){
  const step=size/cells,out=new Uint8Array(cells*cells*layers/2);
  for(let z=0,o=0;z<layers;z+=2)for(let y=0;y<size;y+=step)for(let x=0;x<size;x+=step){
    let sum=0;
    for(let k=0;k<2;k++)for(let j=0;j<step;j++)for(let i=0;i<step;i++)sum+=bytes[2*(((z+k)*size+y+j)*size+x+i)];
    out[o++]=Math.round(sum/(2*step*step));
  }
  return {bytes:out,size:cells,layers:layers/2};
}
export function loadScraps({half=false}={}){
  return new Promise((resolve,reject)=>{
    if(typeof Worker!=='function'||typeof OffscreenCanvas!=='function'){reject(new Error('no worker'));return;}
    const worker=new Worker(new URL('./low_clouds_worker.js',import.meta.url),{type:'module'});
    const end=(settle,value)=>{worker.terminate();settle(value);};
    worker.onmessage=({data})=>data.error?end(reject,new Error(data.error)):end(resolve,data);
    worker.onerror=()=>end(reject,new Error('worker failed'));
    worker.postMessage({url:new URL(SCRAPS_URL,location.href).href,half});
  });
}

const kept=new WeakMap();   // drawing context -> the textures, shared by whatever draws with it
export function holdScraps(C,scene,options={}){
  const context=scene.context,{read=loadScraps,half=false}=options;
  let entry=kept.get(context);
  if(!entry){
    entry={users:0,ready:false,gone:false};kept.set(context,entry);
    read({half}).then(made=>{
      if(entry.gone)return;
      const {REPEAT,CLAMP_TO_EDGE}=C.TextureWrap;
      const volume=({bytes,size,layers},wrapR,minificationFilter=C.TextureMinificationFilter.LINEAR)=>new C.Texture3D({context,width:size,height:size,depth:layers,flipY:false,
        pixelFormat:C.PixelFormat.RG,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,
        source:{width:size,height:size,depth:layers,arrayBufferView:bytes},
        sampler:new C.Sampler({wrapS:REPEAT,wrapT:REPEAT,wrapR,minificationFilter,
          magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
      entry.scraps=volume(made.scraps,CLAMP_TO_EDGE);
      // The wisps are read as coarse as a ray sees them (low_clouds_shader.js): far away their threads are averaged.
      entry.wisps=volume(made.wisps,REPEAT,C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR);entry.wisps.generateMipmap();
      entry.coarse=made.coarse;entry.ready=true;
      scene.requestRender?.();
    }).catch(()=>{entry.failed=true;});   // the sky stands without them
  }
  entry.users++;
  return entry;
}
export function dropScraps(context,entry){
  if(!entry||--entry.users>0)return;
  entry.gone=true;kept.delete(context);
  for(const name of ['scraps','wisps'])entry[name]?.destroy();
}

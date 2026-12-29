import {markingAtlas} from './road_marking_atlas.js';
import {eachRoad} from './road_light_paths.js';
import {PavementSource} from './road_pavement_source.js';
export {PavementSource};

// Merge roads with round end caps by maximum signed distance. Junctions
// have one continuous surface even across tile seams. Existing elevated
// bridge decks keep their own materials and cast no copy on the ground.
// With a 2 m texel, a narrow divider sampled on a diagonal used to look
// like a string of potholes. Compare facing carriageway edges at the same
// sample, including the tile gutter. The sum gives the gap irrespective of
// where the sample lies. Keep broad islands, dead ends and side roads open.
// Four directions are reused by the worker, never uploaded to the GPU.
const facing=new Uint8Array(4*512*512);
// Quarter-metre coordinates, including both gutters, fit within 8192
// steps of each other. A bridge can occur after its approach in the file.
const endpoint=(x,y)=>4*x+32768*y;
export function paintPavement(map,patch){
  facing.fill(0);
  const pixels=new Uint8Array(512*512);
  const abutments=new Set();
  eachRoad(map,patch,1024,(x,y,ex,ey,distance,flags)=>{
    if(!(flags&16))return;
    abutments.add(endpoint(x,y));
    abutments.add(endpoint(ex,ey));
  });
  eachRoad(map,patch,1024,(x,y,ex,ey,distance,flags)=>{
    const width=(flags>>8&255)*.25;
    const vx=ex-x,vy=ey-y,square=vx*vx+vy*vy;
    if((flags&16)||width<2||width>42||!square||square>257*257)return;
    const cutStart=abutments.has(endpoint(x,y)),cutEnd=abutments.has(endpoint(ex,ey));
    const length=cutStart||cutEnd?Math.sqrt(square):0;
    const radius=width*.5+4;
    const side=Math.abs(vx)>=Math.abs(vy)?0:2;
    const x0=Math.max(0,Math.floor((Math.min(x,ex)-radius)/2));
    const y0=Math.max(0,Math.floor((Math.min(y,ey)-radius)/2));
    const x1=Math.min(511,Math.floor((Math.max(x,ex)+radius)/2));
    const y1=Math.min(511,Math.floor((Math.max(y,ey)+radius)/2));
    for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
      const dx=i*2+1-x,dy=j*2+1-y;
      const along=(dx*vx+dy*vy)/square;
      const t=Math.min(1,Math.max(0,along));
      const a=dx-t*vx,b=dy-t*vy;
      // Stop exactly at the shared abutment. Round caps extending below a
      // raised deck would otherwise pave two semicircles into an underpass.
      let signed=radius-Math.sqrt(a*a+b*b);
      if(cutStart)signed=Math.min(signed,4+along*length);
      if(cutEnd)signed=Math.min(signed,4+(1-along)*length);
      const value=signed*(255/8);
      const k=j*512+i;
      if(value<=0)continue;
      const edge=Math.min(255,Math.round(value));
      if(edge>pixels[k])pixels[k]=edge;
      if(width<5.5||t===0||t===1||edge>209)continue;
      const slot=4*k+side+((side? a:b)>0?1:0);
      if(facing[slot]>=edge)continue;
      facing[slot]=edge;
      const opposite=facing[slot^1];
      if(opposite){
        const gap=(255-edge-opposite)*(8/255);
        const fill=Math.min(174,Math.round(169-61*(gap-2.45)));
        if(fill>pixels[k])pixels[k]=fill;
      }
    }
  });
  return pixels;
}

let source;
const paintMaps=['lanes','crossings','arrows'].map(name=>
  new PavementSource(undefined,'/visual-assets/environment/street_lights/capital_'+name+'.bin'));
async function optionalMap(source,patch){
  if(source.failed)return null;
  try{return await source.around(patch);}
  catch{source.failed=true;return null;}
}
// Only one patch at a time may change these range caches, including when
// the camera temporarily climbs out of range during a download.
let queue=Promise.resolve();
async function marks(patch){
  const [roads,walks,arrows]=await Promise.all(paintMaps.map(source=>optionalMap(source,patch)));
  if(!roads&&!walks)throw Error('Road markings unavailable');
  return markingAtlas(roads,walks,patch,arrows);
}

if(typeof self!=='undefined')self.onmessage=async({data:patch})=>{
  if(patch.kind==='paint'){
    const {kind,id,ticket}=patch;
    try{
      const job=queue.then(()=>marks(patch));
      queue=job.then(()=>{},()=>{});
      const pixels=await job;
      self.postMessage({kind,id,ticket,pixels},[pixels.buffer]);
    }catch{self.postMessage({kind,id,ticket,error:true});}
    return;
  }
  try{
    source??=new PavementSource();
    const map=await source.around(patch);
    const pixels=paintPavement(map,patch);
    self.postMessage({id:patch.id,pixels},[pixels.buffer]);
  }catch{self.postMessage({error:true});}
};

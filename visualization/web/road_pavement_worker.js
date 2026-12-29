import {markingAtlas} from './road_marking_atlas.js';
import {eachRoad,eachRoadCell,readLightPaths} from './road_light_paths.js';

const PAVEMENT_URL='/visual-assets/environment/street_lights/capital_pavement.bin';
const INDEX_BYTES=32+(20*10+1)*4;

function checked(data,total){
  const map=readLightPaths(data,total);
  if(map.longitude!==126.85||map.latitude!==37.55||map.cols!==20||map.rows!==10)
    throw Error('Unexpected pavement extent');
  return map;
}

// Standard byte ranges on the same RL01 file. Require a stable validator
// across requests so a map replacement never splices two revisions.
export class PavementSource{
  constructor(request=globalThis.fetch.bind(globalThis),url=PAVEMENT_URL){this.request=request;this.url=url;}
  async full(){
    const r=await this.request(this.url);
    if(!r.ok)throw Error('No pavement map');
    this.map=checked(await r.arrayBuffer());
  }
  async read(first,end,cell){
    if(first===end){this.map.cells.set(cell,new Int16Array());return;}
    const headers={Range:'bytes='+first+'-'+(end-1)};
    if(this.tag)headers['If-Range']=this.tag;
    const r=await this.request(this.url,{headers});
    if(r.status===200){
      if(!this.map?.segments)this.map=checked(await r.arrayBuffer());
      else await r.body?.cancel();
      return;
    }
    const range=r.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    const tag=r.headers.get('etag');
    if(r.status!==206||!range||+range[1]!==first||+range[2]!==end-1||
      !tag||tag.startsWith('W/')||(this.tag&&(tag!==this.tag||+range[3]!==this.total))){
      await r.body?.cancel();
      throw Error('Unversioned or mismatched road range');
    }
    const bytes=await r.arrayBuffer();
    if(bytes.byteLength!==end-first)throw Error('Incomplete road range');
    if(cell===undefined){
      this.total=+range[3];this.tag=tag;
      this.map=checked(bytes,this.total);
    }else this.map.cells?.set(cell,new Int16Array(bytes));
  }
  async around(patch){
    try{
      if(!this.map)await this.read(0,INDEX_BYTES);
      if(this.map.segments)return this.map;
      const {start,offsets,cells}=this.map,missing=[];
      eachRoadCell(this.map,patch,1024,cell=>{
        if(cells.has(cell)){
          const old=cells.get(cell);
          cells.delete(cell);cells.set(cell,old);
        }else missing.push(this.read(start+12*offsets[cell],start+12*offsets[cell+1],cell));
      });
      await Promise.all(missing);
      // At most nine 4096 m cells intersect the sixteen visible blocks.
      while(cells.size>12)cells.delete(cells.keys().next().value);
    }catch{
      // Hosts without byte serving or a strong ETag still support a single full map.
      await this.full();
    }
    return this.map;
  }
}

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

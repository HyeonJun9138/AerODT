import {eachRoadCell,readLightPaths} from './road_light_paths.js';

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
  async around(patch,extent=1024){
    try{
      if(!this.map)await this.read(0,INDEX_BYTES);
      if(this.map.segments)return this.map;
      const {start,offsets,cells}=this.map,missing=[];
      eachRoadCell(this.map,patch,extent,cell=>{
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

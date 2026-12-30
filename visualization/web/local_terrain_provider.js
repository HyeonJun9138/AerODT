// Rendering adapter: local ellipsoidal heights replace world terrain only in
// covered tiles. No authoritative asset/flight altitude is modified here.
import {yieldTerrainWork} from './terrain_work_yield.js';
import {withRelief} from './terrain_relief.js';
export function intersectsBounds(rect, bounds) {
  const degrees=180/Math.PI;
  return bounds.some(([w,s,e,n])=>w<=rect.east*degrees && e>=rect.west*degrees &&
    s<=rect.north*degrees && n>=rect.south*degrees);
}

function heightTileWork(C, original, rectangle, buffer, size, childTileMask, credit) {
  const count=size*size;
  if(buffer.byteLength!==count*8)throw new Error('Invalid local terrain payload');
  const wire=new DataView(buffer),heights=new Float32Array(count);
  const sample = i => {
    const h=wire.getFloat32(i*4,true),weight=wire.getFloat32((count+i)*4,true);
    if(!Number.isFinite(h) || !Number.isFinite(weight) || weight<0 || weight>1)throw new Error('Invalid local height');
    let world=0;
    if(weight<1) {
      const col=i%size,row=Math.floor(i/size);
      world=original?.interpolateHeight(rectangle,rectangle.west+(rectangle.east-rectangle.west)*col/(size-1),
        rectangle.north-(rectangle.north-rectangle.south)*row/(size-1));
      if(!Number.isFinite(world))throw new Error('World terrain interpolation unavailable');
    }
    heights[i]=weight*h+(1-weight)*world;
    return weight<1;
  };
  return {count,sample,finish:()=>withRelief(C,new C.HeightmapTerrainData({buffer:heights,width:size,height:size,childTileMask,credits:credit?[credit]:[]}))};
}

export function mergeHeightTile(C, original, rectangle, buffer, size, childTileMask, credit) {
  const work=heightTileWork(C,original,rectangle,buffer,size,childTileMask,credit);
  for(let i=0;i<work.count;i++)work.sample(i);
  return work.finish();
}

export async function mergeHeightTileSliced(C, original, rectangle, buffer, size, childTileMask, credit,
    {yieldWork=yieldTerrainWork,cancelled=()=>false,now=()=>performance.now()}={}) {
  const work=heightTileWork(C,original,rectangle,buffer,size,childTileMask,credit);
  let i=0;
  while(i<work.count) {
    if(cancelled())throw new Error('Terrain request cancelled');
    await yieldWork();
    if(cancelled())throw new Error('Terrain request cancelled');
    // The provider passes no world tile for fully local data. Validate and
    // copy its 65 x 65 values in this one budgeted slice. Calling the browser
    // clock 4,225 times per tile cost more than the copy on the initial map.
    if(!original && work.count<=65*65){
      for(;i<work.count;i++)work.sample(i);
      break;
    }
    const start=now();let interpolated=0;
    // Bound expensive world-mesh samples and elapsed CPU time for mixed tiles.
    do {if(work.sample(i++))interpolated++;} while(i<work.count && interpolated<256 && now()-start<2);
  }
  return work.finish();
}

// The packages the server can hold: a user DEM, a conditioned one, and bare earth (FABDEM).
export const LOCAL_TERRAIN_SOURCES=Object.freeze(['local','conditioned','bare_earth']);

// Geoid height (m) under a place, from the small grid a package's metadata may carry,
// or null where it has none. Bilinear between grid points, like the server.
export function geoidHeight(metadata,longitude,latitude){
  const g=metadata?.geoid;
  if(!g||!Array.isArray(g.values)||!Number.isFinite(longitude)||!Number.isFinite(latitude))return null;
  const x=(longitude-g.west)/g.dx,y=(g.north-latitude)/g.dy;
  if(!(x>=0&&y>=0&&x<=g.width-1&&y<=g.height-1))return null;
  const ix=Math.min(g.width-2,Math.floor(x)),iy=Math.min(g.height-2,Math.floor(y)),fx=x-ix,fy=y-iy;
  const at=(r,c)=>g.values[r*g.width+c];
  const v=[at(iy,ix),at(iy,ix+1),at(iy+1,ix),at(iy+1,ix+1)];
  if(!v.every(Number.isFinite))return null;
  return (v[0]*(1-fx)+v[1]*fx)*(1-fy)+(v[2]*(1-fx)+v[3]*fx)*fy;
}

// A local DEM edge can be finer than the finest World Terrain mesh there.
// Sample one confirmed ancestor in its own rectangle, at the child's actual
// positions. Its geometry and child mask belong exclusively to that ancestor.
async function worldAncestorForBlend(world,x,y,level,request) {
  if(request?.cancelled)throw new Error('Terrain request cancelled');
  for(let parentLevel=level-1;parentLevel>=0;parentLevel--){
    x=Math.floor(x/2);y=Math.floor(y/2);
    if(world.availability?.isTileAvailable?.(parentLevel,x,y)!==true)continue;
    const parent=await world.requestTileGeometry(x,y,parentLevel);
    if(!parent)throw new Error('Terrain temporarily unavailable');
    const rect=world.tilingScheme.tileXYToRectangle(x,y,parentLevel);
    return {interpolateHeight:(_child,lon,lat)=>parent.interpolateHeight(rect,lon,lat)};
  }
  throw new Error('World terrain unavailable at the DEM boundary');
}

const PACK_SIZE=12;
async function readPointTiles(source,version,jobs) {
  return pointBytes(source,version,'samples',jobs.map(job=>job.x+'.'+job.y).join(','));
}
async function pointBytes(source,version,resource,xy){
  const url=`/api/visualization/terrain/${source}/${resource}/1?v=${encodeURIComponent(version)}&xy=${xy}`;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4500);
  try {
    const r=await fetch(url,{mode:'same-origin',priority:'high',signal:controller.signal});
    if(r.status!==200)throw new Error('DEM point tiles unavailable');
    return await r.arrayBuffer();
  } finally {clearTimeout(timer);}
}

// The sampler still uses the renderer's HeightmapTerrainData interpolation
// at the original coordinates. Only the four vertices it may read are sent.
// Any feathering, void or missing source uses the existing complete tile
// (including the World Terrain blend). Display tiles keep Cesium scheduling.
const CELL_LIMIT=64;
function locateCell(provider,position) {
  const scheme=provider.tilingScheme,level=provider.metadata.max_level;
  const tile=scheme.positionToTileXY(position,level);
  if(!tile||!provider.covers(tile.x,tile.y,level))return null;
  const {x,y}=tile,rect=scheme.tileXYToRectangle(x,y,level);
  const u=(position.longitude-rect.west)*64/(rect.east-rect.west);
  const v=(position.latitude-rect.south)*64/(rect.north-rect.south);
  if(!(u>=0&&u<=64&&v>=0&&v<=64))return null;
  // The grid is stored north first. Interpolation chooses a triangle
  // from its south-west corner, even on an exact row boundary.
  const col=Math.min(63,Math.floor(u)),row=63-Math.min(63,Math.floor(v));
  return {x,y,col,row,rect,key:[x,y,col,row].join('.')};
}

function applyCells(C,cells,bytes) {
  if(!(bytes instanceof ArrayBuffer)||bytes.byteLength!==32*cells.length)
    throw new Error('Invalid DEM cell response');
  const wire=new DataView(bytes);
  const grid=new Float32Array(65*65).fill(NaN);
  const sampler=new C.HeightmapTerrainData({buffer:grid,width:65,height:65,childTileMask:0});
  const offsets=[0,1,65,66];
  for(let i=0;i<cells.length;i++){
    const {col,row,rect,members}=cells[i],base=65*row+col;
    let local=true;
    for(let j=0;j<4;j++){
      const at=i*32+j*4,h=wire.getFloat32(at,true);
      if(!Number.isFinite(h)||wire.getFloat32(at+16,true)!==1){local=false;break;}
      grid[base+offsets[j]]=h;
    }
    if(!local)continue;
    for(const entry of members){
      const p=entry.position;
      const h=sampler.interpolateHeight(rect,p.longitude,p.latitude);
      if(Number.isFinite(h))entry.height=h;
    }
    for(const delta of offsets)grid[base+delta]=NaN;
  }
}

export class LocalTerrainProvider {
  constructor(C,world,metadata,{fetchTile,fetchSamples,fetchCells,onFallback=()=>{},source='local',yieldWork=yieldTerrainWork,retryDelayMs=400}={}) {
    if(!LOCAL_TERRAIN_SOURCES.includes(source))throw new Error('Unknown terrain source');
    this.C=C;this.world=world;this.metadata=metadata;this.onFallback=onFallback;this.source=source;
    this.yieldWork=yieldWork;this.retryDelayMs=retryDelayMs;
    this.tilingScheme=world.tilingScheme;this.errorEvent=world.errorEvent;this.credit=world.credit;
    this.hasWaterMask=false;this.hasVertexNormals=false;this.pending=0;
    this.localCredit=C.Credit?new C.Credit(metadata.credit):null;
    this.fetchTile=fetchTile ?? ((x,y,level,request)=>{
      // GlobeSurfaceTile already supplies its cancellable, per-server request.
      // Point samples use the same admission: a full relay returns undefined
      // so Cesium retries locally, instead of cancelling an admitted queue item.
      request??=new C.Request({throttle:false,throttleByServer:true,type:C.RequestType.TERRAIN});
      return new C.Resource({url:`/api/visualization/terrain/${source}/${level}/${x}/${y}?v=${encodeURIComponent(metadata.version)}`,request}).fetchArrayBuffer();
    });
    const base=world.availability;
    this.availability=base ? {
      computeMaximumLevelAtPosition:position=>{
        const tile=this.tilingScheme.positionToTileXY(position,metadata.max_level);
        return tile && this.covers(tile.x,tile.y,metadata.max_level) ? metadata.max_level : base.computeMaximumLevelAtPosition(position);
      },
      isTileAvailable:(level,x,y)=>this.getTileDataAvailable(x,y,level),
      computeBestAvailableLevelOverRectangle:rect=>base.computeBestAvailableLevelOverRectangle(rect)
    } : undefined;
    // Point sampling has no frame loop to poll the provider. When all six
    // slots are occupied, Cesium pauses an entire route batch between retries.
    // Feed only local point reads from a bounded queue, with room left for
    // visible terrain. The globe keeps its own scheduling and cancellation.
    this.sampleQueue=[];this.activeSamples=0;this.sampleRetry=null;
    this.packQueue=[];this.activePacks=0;
    this.fetchSamples=metadata.sample_batch===1?
      (fetchSamples??(fetchTile?null:jobs=>readPointTiles(source,metadata.version,jobs))):null;
    this.cellQueue=[];this.activeCells=0;
    this.fetchCells=metadata.sample_cells===1&&metadata.width===65&&metadata.height===65?
      (fetchCells??(fetchTile||fetchSamples?null:jobs=>pointBytes(source,metadata.version,'cells',jobs.map(j=>j.key).join(',')))):null;
    const sampling=new Map();
    this.pointSampler={
      tilingScheme:this.tilingScheme,availability:this.availability,
      loadTileDataAvailability:(...args)=>this.loadTileDataAvailability(...args),
      getTileDataAvailable:(...args)=>this.getTileDataAvailable(...args),
      requestTileGeometry:(x,y,level,request)=>{
        if(request||level!==this.metadata.max_level||!this.covers(x,y,level))
          return this.requestTileGeometry(x,y,level,request);
        // The point sampler interpolates read-only heights. A globe tile
        // with its own Cesium request keeps independent cancellation.
        const key=level+'/'+x+'/'+y;
        if(sampling.has(key))return sampling.get(key);
        const result=new Promise((resolve,reject)=>{
          this.enqueueSample({x,y,level,resolve,reject});
        }).finally(()=>sampling.delete(key));
        sampling.set(key,result);
        return result;
      }
    };
  }
  async samplePointHeights(positions,isCovered=()=>false) {
    const complete=points=>this.C.sampleTerrainMostDetailed(this.pointSampler,points);
    if(!this.fetchCells||!this.C.HeightmapTerrainData?.prototype?.interpolateHeight)return complete(positions);
    const batches=new Set(),entries=positions.map(position=>({position}));
    for(const e of entries){
      const spec=locateCell(this,e.position);
      if(!spec)continue;
      // A deck and a route may ask for different points in the same cell.
      // Share this turn's in-flight reads, never a completed estimate.
      let pack=this.cellPack;
      if(!pack){
        pack=this.cellPack={slots:new Map()};
        pack.ready=Promise.resolve().then(()=>{
          if(this.cellPack===pack)this.cellPack=null;
          const batch=Array.from(pack.slots.values());
          return new Promise(done=>{
            this.cellQueue.push({batch,done,isCovered});
            this.drainCells();
          });
        });
      }
      const {slots}=pack;
      if(!slots.has(spec.key))slots.set(spec.key,{...spec,members:[]});
      slots.get(spec.key).members.push(e);
      if(slots.size===CELL_LIMIT)this.cellPack=null;
      batches.add(pack.ready);
    }
    await Promise.all(batches);
    const missed=entries.filter(e=>e.height===undefined);
    if(missed.length){
      const values=await complete(missed.map(e=>e.position));
      missed.forEach((e,i)=>{e.height=values[i]?.height;});
    }
    for(const e of entries)e.position.height=e.height;
    return positions;
  }
  drainCells() {
    // Four small (at most 2 KiB) reads while placing the initial decks.
    // Once uncovered, leave the other slots to imagery and panning again.
    while(this.cellQueue.length&&this.activeCells<(this.cellQueue[0].isCovered()?4:2)){
      const {batch,done}=this.cellQueue.shift();
      if(!this.fetchCells){done();continue;}
      this.activeCells++;
      this.readCells(batch).finally(()=>{
        this.activeCells--;
        done();this.drainCells();
      });
    }
  }
  async readCells(batch) {
    try{
      const bytes=await this.fetchCells(batch);
      applyCells(this.C,batch,bytes);
    }catch{
      // Old metadata, stale terrain or incompatible interpolation. Never
      // assign a guessed zero, or retry an unsupported endpoint in a loop.
      this.fetchCells=null;
      for(const cell of batch)for(const entry of cell.members)entry.height=undefined;
    }
  }
  // Cesium groups points by tile and issues a synchronous burst. Wait until
  // its current microtask ends, then combine only these non-cancellable
  // reads. Never prefetch all groups while mixed boundary tiles await World.
  enqueueSample(job){
    if(!this.fetchSamples){this.sampleQueue.push(job);this.drainSamples();return;}
    this.packQueue.push(job);
    if(this.packQueue.length===1)queueMicrotask(()=>this.drainPacks());
  }
  drainPacks(){
    while(this.packQueue.length&&this.activePacks<2&&this.sampleQueue.length<2*PACK_SIZE){
      const jobs=this.packQueue.splice(0,PACK_SIZE);
      if(!this.fetchSamples||jobs.length===1){
        this.sampleQueue.push(...jobs);
      }else{
        this.activePacks++;
        this.readPack(jobs);
      }
    }
    this.drainSamples();
  }
  async readPack(jobs){
    try {
      const bytes=await this.fetchSamples(jobs);
      const stride=this.metadata.width*this.metadata.height*8;
      if(!(bytes instanceof ArrayBuffer)||bytes.byteLength!==stride*jobs.length)
        throw new Error('Invalid DEM point tile batch');
      for(let i=0;i<jobs.length;i++)jobs[i].bytes=bytes.slice(i*stride,(i+1)*stride);
    }catch{
      // Roll back to the original individually scheduled requests. No mix
      // of a short response with an unrelated height or a synthetic zero.
      this.fetchSamples=null;
    }finally{
      this.activePacks--;
      this.sampleQueue.push(...jobs);
      this.drainPacks();
    }
  }
  drainSamples(){
    if(this.sampleRetry!==null)return;
    while(this.sampleQueue.length&&this.activeSamples<4&&this.pending<6){
      const job=this.sampleQueue[0];
      let pending;
      try{
        pending=job.bytes?this.resolveTile(job.x,job.y,job.level,undefined,job.bytes):
          this.requestTileGeometry(job.x,job.y,job.level);
      }
      catch(error){this.sampleQueue.shift();job.reject(error);continue;}
      if(pending===undefined){
        // The server queue may still be full even with a free terrain slot.
        this.sampleRetry=setTimeout(()=>{this.sampleRetry=null;this.drainSamples();},24);
        return;
      }
      this.sampleQueue.shift();this.activeSamples++;
      pending.then(job.resolve,job.reject).finally(()=>{
        this.activeSamples--;
        if(this.packQueue.length)this.drainPacks();
        else this.drainSamples();
      });
    }
  }
  covers(x,y,level) {return intersectsBounds(this.tilingScheme.tileXYToRectangle(x,y,level),this.metadata.bounds);}
  getLevelMaximumGeometricError(level) {
    // A 65x65 local mesh must not inherit a smaller quantized-mesh error budget.
    const local=this.C.TerrainProvider.getEstimatedLevelZeroGeometricErrorForAHeightmap(
      this.tilingScheme.ellipsoid,this.metadata.width,this.tilingScheme.getNumberOfXTilesAtLevel(0))/2**level;
    return Math.max(local,this.world.getLevelMaximumGeometricError(level));
  }
  getTileDataAvailable(x,y,level) {
    if(level>=this.metadata.min_level && this.covers(x,y,level))return level<=this.metadata.max_level;
    return this.world.getTileDataAvailable(x,y,level);
  }
  loadTileDataAvailability(x,y,level) {
    if(level>=this.metadata.min_level && this.covers(x,y,level))return undefined;
    return this.world.loadTileDataAvailability?.(x,y,level);
  }
  requestTileGeometry(x,y,level,request) {
    const {min_level:min,max_level:max}=this.metadata;
    if(level<min || level>max || !this.covers(x,y,level))return this.world.requestTileGeometry(x,y,level,request);
    if(this.pending>=6)return undefined;
    const local=this.fetchTile(x,y,level,request);
    if(local===undefined)return undefined; // Cesium scheduler retries throttled work.
    return this.resolveTile(x,y,level,request,local);
  }
  resolveTile(x,y,level,request,local){
    const size=this.metadata.width;
    this.pending++;
    // One more try before the World Terrain tile stands in: on bare earth that tile is a surface model, so a single
    // failed read left a hill of roofs in a flat city until the tile was unloaded (2026-11-25).
    const again=error=>{
      if(cancelled() || error?.statusCode===404)throw error;
      return new Promise(resolve=>setTimeout(resolve,this.retryDelayMs)).then(()=>{
        if(cancelled())throw error;
        const second=this.fetchTile(x,y,level);
        if(second===undefined)throw error;
        return second;
      });
    };
    const cancelled=()=>Boolean(request?.cancelled||
      (request?.state!==undefined&&request.state===this.C.RequestState?.CANCELLED));
    let worldTile;
    const getWorld=()=>{
      // A cancelled view request must not be repurposed for sampling fallback.
      if(cancelled())throw new Error('Terrain request cancelled');
      // A failed blend and the full-tile fallback share the exact same result.
      return worldTile??=(async()=>{
        if(this.world.getTileDataAvailable?.(x,y,level)===false)return null;
        const tile=await this.world.requestTileGeometry(x,y,level);
        if(!tile)throw new Error('Terrain temporarily unavailable');
        return tile;
      })();
    };
    return Promise.resolve(local).catch(again).then(async buffer=>{
      if(!buffer)throw new Error('Local terrain unavailable');
      const view=new DataView(buffer),count=size*size;
      if(buffer.byteLength!==count*8)throw new Error('Invalid local terrain payload');
      let needsWorld=false;
      for(let i=0;i<count;i++)if(view.getFloat32((count+i)*4,true)<1){needsWorld=true;break;}
      let original=null;
      if(needsWorld){
        try {original=await getWorld();}
        catch(error){if(error?.statusCode!==404)throw error;}
        if(!original)original=await worldAncestorForBlend(this.world,x,y,level,request);
      }
      let mask=0;
      // Cesium bit order: SW=1, SE=2, NW=4, NE=8.
      for(const [dx,dy,bit] of [[0,1,1],[1,1,2],[0,0,4],[1,0,8]])
        if(this.getTileDataAvailable(x*2+dx,y*2+dy,level+1)!==false)mask|=bit;
      return mergeHeightTileSliced(this.C,original,this.tilingScheme.tileXYToRectangle(x,y,level),buffer,size,mask,this.localCredit,
        {yieldWork:this.yieldWork,cancelled});
    }).catch(async error=>{
      if(cancelled())throw error;
      this.onFallback();
      const fallback=await getWorld();
      if(!fallback)throw new Error('Terrain temporarily unavailable');
      return fallback;
    }).finally(()=>{this.pending--;if(this.sampleQueue.length)this.drainSamples();});
  }
}

// `yieldWork` is the queue the blending waits its turns in (terrain_work_yield.js); left out, the shared one.
export async function loadLocalTerrain(C,world,{signal,onFallback,source='local',yieldWork}={}) {
  if(!LOCAL_TERRAIN_SOURCES.includes(source))throw new Error('Unknown terrain source');
  const controller=new AbortController();
  const abort=()=>controller.abort();
  if(signal?.aborted)abort();
  else signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,10000);
  // What the server says about the package is final (`permanent`); a read that fails or times out is not, and the
  // map asks again (globe.js setTerrainSource).
  const final=message=>Object.assign(new Error(message),{permanent:true});
  try {
  // Ahead of the building and imagery tiles queued on the same connections when a map opens: this one small read
  // decides which ground everything else stands on.
  const response=await fetch(`/api/visualization/terrain/${source}`,{signal:controller.signal,cache:'no-store',priority:'high'});
  if(!response.ok){if(response.status>=500)throw new Error('Local DEM temporarily unavailable');throw final('Local DEM not configured');}
  const meta=await response.json();
  if(!meta.enabled || meta.schema_version!==1 || meta.width!==65 || meta.height!==65 ||
    meta.min_level!==6 || meta.max_level!==14 || !Array.isArray(meta.bounds) || !meta.bounds.length ||
    meta.bounds.some(b=>!Array.isArray(b)||b.length!==4||b.some(v=>!Number.isFinite(v))))throw final('Local DEM unavailable');
  return new LocalTerrainProvider(C,world,meta,{onFallback,source,yieldWork});
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
}

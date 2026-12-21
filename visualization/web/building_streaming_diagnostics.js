// Bounded, read-only display diagnostics. Never retains provider credentials.
import {tileVisibilityClock} from './building_arrival.js';

export class BuildingStreamingDiagnostics {
  constructor(tiles,{clock=()=>performance.now(),Observer=globalThis.PerformanceObserver,requestTimings=null}={}){
    this.tiles=tiles;this.clock=clock;this.loaded=0;this.failed=0;this.pending=0;this.processing=0;
    this.visible=new Map();this.seen=new WeakMap();this.requests=[];this.removers=[];
    const on=(event,fn)=>{const remove=event?.addEventListener(fn);if(remove)this.removers.push(remove);};
    on(tiles.loadProgress,(pending,processing)=>{this.pending=pending;this.processing=processing;});
    on(tiles.tileLoad,()=>this.loaded++);
    on(tiles.tileFailed,()=>this.failed++);
    const visibleTime=tileVisibilityClock(tiles,clock);
    on(tiles.tileVisible,tile=>{
      const at=visibleTime();
      const content=tile.content;
      if(!content)return;
      // The URL belongs to the loaded content. Keep only its public path
      // and resample immediately when the tile receives replacement content.
      let record=this.seen.get(content);
      if(record&&at-record.at<500)return;
      if(!record){
        record={path:this.path(content.url),error:tile.geometricError,at};
        this.seen.set(content,record);
      }
      record.at=at;record.error=tile.geometricError;
      const path=record.path;
      if(!path)return;
      this.visible.delete(path);this.visible.set(path,record);
      if(this.visible.size>32)this.visible.delete(this.visible.keys().next().value);
    });
    const record=r=>{
      const path=this.path(r?.name);if(!path)return;
      this.requests.push({path,ms:Math.round(r.duration),bytes:r.transferSize,status:r.responseStatus});
      if(this.requests.length>24)this.requests.shift();
    };
    if(Observer){
      this.observer=new Observer(list=>{for(const r of list.getEntries())record(r);});
      this.observer.observe({type:'resource',buffered:true});
    }
    // Tiles fetched in a worker (offthread_tile_fetch.js) have their timings there.
    if(typeof requestTimings?.onTiming==='function')this.removers.push(requestTimings.onTiming(record));
  }
  path(url){
    if(typeof url!=='string')return null;
    const path=url.split('?')[0],marker='/api/visualization/vworld/3d/',i=path.indexOf(marker);
    return i<0?null:path.slice(i+marker.length);
  }
  snapshot(){
    const t=this.tiles,now=this.clock();
    return {pending:this.pending,processing:this.processing,loaded:this.loaded,failed:this.failed,
      ready:t.tilesLoaded,shown:t.show,memoryMiB:Math.round((t.totalMemoryUsageInBytes??0)/1048576),
      textureCodec:t.aerodtTextureCodec,textureMiB:Math.round((t.statistics?.texturesByteLength??0)/104857.6)/10,
      pacedUploads:Boolean(t.aerodtBusyTurn),
      error:t.maximumScreenSpaceError,memoryError:t.memoryAdjustedScreenSpaceError,
      visible:[...this.visible.values()].filter(r=>now-r.at<1500).map(r=>({...r})),requests:this.requests.slice()};
  }
  destroy(){this.observer?.disconnect();for(const remove of this.removers)remove();this.visible.clear();this.requests=[];}
}

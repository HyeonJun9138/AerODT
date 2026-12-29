import {buildingTileOptions} from './building_streaming.js';
// A city left behind is given back this much at a pass (five a second). Taken down whole, the 257 tiles of a view over
// Gwanghwamun were 11 ms of one frame on a fast PC, in the middle of the flight away from them (2026-12-28).
export const LEAVING_BYTES=24*1024*1024;
// Rendering lifecycle only. Geometry is not a Live Twin observation.
export class BuildingLayer {
  constructor({load,attach,onStatus=()=>{},nearMetres=20000,farMetres=25000,loadMetres=nearMetres,retentionMs=15000}) {
    Object.assign(this,{load,attach,onStatus,nearMetres,farMetres,loadMetres,retentionMs});
    this.enabled=true;this.near=false;this.pending=false;this.tileset=null;
    this.retryAt=0;this.disposed=false;this.unavailable=false;this.surfaceReady=true;this.now=0;this.hiddenAt=null;this.trimmed=false;
  }
  status(value) {if(this.lastStatus!==value){this.lastStatus=value;this.onStatus(value);}}
  setEnabled(enabled) {this.enabled=enabled;this.apply();}
  setSurfaceReady(ready) {this.surfaceReady=Boolean(ready);this.apply();}
  apply() {
    const visible=this.enabled && this.near && this.surfaceReady;
    if(this.tileset){
      // A brief orbital overview must not evict the city just loaded for the
      // return. Explicitly disabling a provider still releases it immediately;
      // sustained distant viewing lets go of it step by step after a short
      // retention interval.
      if(visible){this.hiddenAt=null;this.trimmed=false;this.stay();}
      else if(!this.enabled||!this.near){
        this.hiddenAt??=this.now;
        if(!this.enabled){if(!this.trimmed){this.tileset.trimLoadedTiles?.();this.trimmed=true;}}
        else if(this.now-this.hiddenAt>=this.retentionMs)this.leave();
      }
      this.tileset.show=visible;
    }
    this.status(!this.enabled?'off':!this.near?'distant':!this.surfaceReady?'terrain':this.tileset?'ready':this.pending?'loading':this.unavailable?'unavailable':'waiting');
  }
  // One step of leaving: Cesium frees what weighs more than `cacheBytes`, the longest unseen first.
  leave() {
    const tiles=this.tileset,held=Math.min(tiles.cacheBytes,tiles.totalMemoryUsageInBytes);
    if(!(held>0))return;
    if(this.leaving?.now!==tiles.cacheBytes)this.leaving={before:tiles.cacheBytes};
    tiles.cacheBytes=this.leaving.now=Math.max(0,held-LEAVING_BYTES);
  }
  // Back in time: what is left of the city stays, unless its amount was set anew in between.
  stay() {
    if(this.leaving&&this.tileset.cacheBytes===this.leaving.now)this.tileset.cacheBytes=this.leaving.before;
    this.leaving=null;
  }
  update(altitude,now=performance.now()) {
    if(this.disposed)return;
    this.now=now;
    this.near=Number.isFinite(altitude) && altitude<(this.near?this.farMetres:this.nearMetres);
    this.apply();
    // What the city begins with is fetched before the city is shown: on the way down it is there in time.
    if(!this.enabled || !(this.near||altitude<this.loadMetres) || !this.surfaceReady || this.tileset || this.pending || this.unavailable)return;
    if(now<this.retryAt){this.status('error');return;}
    this.pending=true;this.status('loading');
    this.load().then(tiles=>{
      if(this.disposed){tiles.destroy?.();return;}
      try {this.attach(tiles);} catch(error) {tiles.destroy?.();throw error;}
      this.tileset=tiles;this.apply();
    }).catch(error=>{
      this.unavailable=error?.disabled===true;this.retryAt=now+60000;
      this.status(this.unavailable?'unavailable':'error');
    }).finally(()=>{this.pending=false;});
  }
  destroy() {this.disposed=true;}
}

export async function loadOsmBuildings(C) {
  const url='/api/visualization/buildings/endpoint';
  const response=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(18000)});
  if(!response.ok){const error=new Error('Building provider unavailable');error.disabled=response.status===404;throw error;}
  const endpoint=await response.json();
  // IonResource owns the asset-scoped temporary token, credits and 401 refresh.
  // The account token is never sent to this browser.
  const resource=new C.IonResource(endpoint,new C.Resource({url}));
  let expired=false,timer;
  // Following an object moves the camera every frame; with request culling
  // while moving, building tiles would only be fetched once the pursuit
  // stopped. The larger cache keeps a city's worth of tiles across a pursuit.
  const pending=C.Cesium3DTileset.fromUrl(resource,buildingTileOptions(C)).then(tiles=>{if(expired)tiles.destroy();return tiles;});
  try {
    return await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new Error('Building load timeout'));},20000);})]);
  } finally {clearTimeout(timer);}
}

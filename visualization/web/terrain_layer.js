// Rendering only: terrain heights never change authoritative Live Twin state.
// API: start() resolves to the attached provider or null (ellipsoid fallback).
// update(now) retries failed initialization after backoff. ready means provider
// attached, NOT that the current camera's terrain tiles have finished loading.
// Feed globe tile progress into setTilesLoading() for status, not a global
// building visibility gate. Footprints sample their own ground. The Viewer owns
// attached terrain and its tile cache; destroy() releases listeners/references.
import {retryTile} from './visual_asset_loader.js';

export function retryTerrainTile(error) {
  if(Number.isInteger(error?.x)&&Number.isInteger(error.y)&&Number.isInteger(error.level)&&error.error?.statusCode==null){
    // Cesium 1.143 GlobeSurfaceTile reports coordinates and stringifies RequestErrorEvent, omitting errorDetails.
    // Recover only confirmed client errors; unknown network failures keep their bounded retry.
    const clientError=/Error message: "Request has failed\. Status Code: (4\d\d)"$/.exec(error.message);
    if(clientError&&!['408','429'].includes(clientError[1]))return false;
  }
  return retryTile(error);
}

export class TerrainLayer {
  constructor({load,attach,onStatus=()=>{},clock=()=>performance.now()}) {
    Object.assign(this,{load,attach,onStatus,clock});
    this.provider=null;this.pending=null;this.controller=null;
    this.retryAt=0;this.failures=0;this.disposed=false;this.unavailable=false;
    this.tilesLoading=false;this.tileError=false;this.removeError=null;
  }
  get ready() {return !this.disposed && this.provider!==null;}
  status(value) {
    if(!this.disposed && this.lastStatus!==value){this.lastStatus=value;this.onStatus(value);}
  }
  applyStatus() {
    if(this.provider)this.status(this.tileError?'error':this.tilesLoading?'streaming':'ready');
  }
  start(now=this.clock()) {
    if(this.disposed || this.unavailable)return Promise.resolve(null);
    if(this.pending)return this.pending;
    if(this.provider)return Promise.resolve(this.provider);
    if(now<this.retryAt)return Promise.resolve(null);
    this.controller=new AbortController();
    const signal=this.controller.signal;
    this.status('loading');
    this.pending=Promise.resolve().then(()=>this.load({signal})).then(provider=>{
      if(this.disposed){provider?.destroy?.();return null;}
      if(!provider)throw new Error('Terrain provider unavailable');
      try {this.attach(provider);} catch(error) {provider.destroy?.();throw error;}
      this.provider=provider;this.failures=0;
      this.removeError=provider.errorEvent?.addEventListener(error=>{
        // A transient failure is asked again before it counts as an error.
        if(retryTerrainTile(error))return;
        // Keep already loaded terrain; never log a credential-bearing tile URL.
        this.tileError=true;this.applyStatus();
      });
      this.applyStatus();
      return provider;
    }).catch(error=>{
      if(this.disposed)return null;
      this.unavailable=error?.disabled===true;
      this.retryAt=this.clock()+Math.min(60000*2**this.failures++,300000);
      this.status(this.unavailable?'unavailable':'error');
      return null;
    }).finally(()=>{this.pending=null;this.controller=null;});
    return this.pending;
  }
  update(now=this.clock()) {
    if(!this.disposed && !this.provider && !this.pending && !this.unavailable)this.start(now);
  }
  setTilesLoading(loading) {
    if(this.disposed)return;
    // A tile error remains visible until a subsequent loading cycle finishes.
    if(loading && !this.tilesLoading)this.tileError=false;
    this.tilesLoading=Boolean(loading);this.applyStatus();
  }
  destroy() {
    if(this.disposed)return;
    this.disposed=true;this.controller?.abort();
    this.removeError?.();this.removeError=null;this.provider=null;
  }
}

export const TERRAIN_SCREEN_SPACE_ERROR=2;

// Detail allowed while an approach is at progress t (0..1, eased). Full detail
// at the click, so nothing blurs on the spot; coarser through the fast middle,
// where fine tiles for ground the camera is only passing over would arrive
// late and pop; back to full detail before the landing so the destination is
// already refining as the camera settles, the way dynamic screen-space error
// works for 3D Tiles.
export function motionScreenSpaceError(t) {
  const ease=x=>x*x*(3-2*x),clamp=x=>Math.max(0,Math.min(1,x));
  const rise=ease(clamp(t/.2)),fall=1-ease(clamp((t-.5)/.35));
  return TERRAIN_SCREEN_SPACE_ERROR+8*Math.min(rise,fall);
}

export function configureTerrainStreaming(globe) {
  // Cesium's view-dependent cache is a soft tile count: tiles required for the
  // current frame may exceed it. Close-up work keeps a few hundred tiles in
  // view and following an object pans every frame, so a 100-tile cache evicts
  // what just left the screen and downloads it again on the way back. 400
  // tiles is roughly 60-100 MB with draped imagery. Do not preload invisible
  // sibling terrain.
  globe.tileCacheSize=400;
  globe.maximumScreenSpaceError=TERRAIN_SCREEN_SPACE_ERROR;
  globe.loadingDescendantLimit=20;
  globe.preloadSiblings=false;
  globe.depthTestAgainstTerrain=true;
  configureTileLoadSlice(globe);
}

export function configureTileLoadSlice(globe){
  // Cesium 1.143's endFrame queue services terrain AND imagery. Its default
  // 5ms slice is additional to drawing. No public scheduling option exists;
  // isolate this guarded compatibility setting here (see streaming ADR).
  // This is a soft budget: a single texture upload cannot be preempted.
  const surface=globe?._surface;
  if(Number.isFinite(surface?._loadQueueTimeSlice)&&surface._loadQueueTimeSlice>1)
    surface._loadQueueTimeSlice=1;
}

// While a loading screen covers the field, let terrain and imagery catch up
// with buildings. At very low refresh rates a single millisecond per frame
// can leave the pad blank even after the height underneath it is available.
// Only change a queue we configured, never a provider's stricter budget.
export function warmTerrainQueue(globe,{slowFrames=false}={}){
  const surface=globe?._surface;
  if(surface?._loadQueueTimeSlice!==1)return;
  const slice=slowFrames?6:3;
  surface._loadQueueTimeSlice=slice;
  return ()=>{
    if(surface._loadQueueTimeSlice===slice)surface._loadQueueTimeSlice=1;
  };
}

// How long that queue works after each picture of a map somebody looks at.
//
// Heights and photographs are asked for, unpacked and handed to the GPU only there, once per picture. A fixed
// millisecond therefore makes a place load slower the slower it is drawn: 30 ms of every second at 30 pictures, 8 ms
// at eight. So a view at rest gives the queue a share of the time that has passed since the last picture, and more
// where the picture leaves the main thread room. A view that moves gives it the millisecond and no more, from the
// first moving picture on: one texture upload cannot be interrupted, and in a turning picture each is felt.
// The ground of a whole view, all of it in the browser's cache, was there in 0.8 to 0.9 s instead of 1.8 to 2.1 (with
// the wider request window, map_request_gate.js), and no picture of it took longer.
export const GROUND_QUEUE=Object.freeze({
  usualMs:1,
  mostMs:5,             // at rest, whatever the room
  share:.05,            // of the time since the last picture: 1.7 ms at 30 pictures a second, 5 ms at ten
  pictureMs:1000/30,    // a picture is due this often,
  spareMs:8,            // and this much of it stays free of drawing and queue together
});
export class GroundQueuePace {
  constructor(globe,settings=GROUND_QUEUE) {
    Object.assign(this,{globe,settings,ms:settings.usualMs,at:undefined,uncover:null});
  }
  // `cpuMs`: the main thread's time for the last picture, the queue's own included. `covered`: a loading cover stands
  // over the map, nobody sees a long picture.
  update(now,{resting=false,covered=false,handover=false,cpuMs}={}) {
    const {settings}=this,passed=Math.max(0,Math.min(250,now-(this.at??now)));
    this.at=now;
    // A still during a selection keeps accepting input. Use the smaller
    // warm slice there, reserving the largest slice for the opening screen.
    if(covered||handover){
      if(this.uncover&&this.opening!==covered){this.uncover();this.uncover=null;}
      if(!this.uncover){
        this.set(settings.usualMs);
        this.opening=covered;
        this.uncover=warmTerrainQueue(this.globe,{slowFrames:covered});
      }
      return;
    }
    if(this.uncover){this.uncover();this.uncover=null;}
    let ms=settings.usualMs;
    if(resting){
      const room=Number.isFinite(cpuMs)?settings.pictureMs-settings.spareMs-(cpuMs-this.ms):0;
      ms=Math.max(ms,Math.min(settings.mostMs,Math.max(settings.share*passed,room)));
    }
    this.set(ms);
  }
  // Only the usual number and the one this has put there itself are changed, never a stricter one or another owner's.
  set(ms) {
    const surface=this.globe?._surface,held=surface?._loadQueueTimeSlice;
    if(held===this.ms||held===this.settings.usualMs)this.ms=surface._loadQueueTimeSlice=ms;
  }
}

// Whether the eye stands still over the ground, whoever moves it: a hand, a flight or the aircraft it follows. Beside
// a parked aircraft the view is at rest although it is anchored to it. Judged against the height, as the eye does:
// two hundredths of it a second, or two degrees of turning a second, cannot be seen as motion of the ground.
export class EyeRest {
  constructor({share=.02,least=1,turn=.035}={}) {Object.assign(this,{share,least,turn,position:null,direction:null,at:0,still:false});}
  observe(camera,now) {
    const position=camera?.positionWC,direction=camera?.directionWC,height=camera?.positionCartographic?.height;
    if(!position||!direction)return this.still=false;
    // A view found where it was left after a long picture has stood still all along.
    const gone=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z),passed=Math.min(.5,(now-this.at)/1000);
    if(this.position&&passed>0){
      const slow=Math.max(this.least,this.share*(Number.isFinite(height)?height:0));
      this.still=gone(position,this.position)<=slow*passed&&gone(direction,this.direction)<=this.turn*passed;
    }else if(!this.position)this.still=false;
    this.position={x:position.x,y:position.y,z:position.z};this.direction={x:direction.x,y:direction.y,z:direction.z};
    this.at=now;
    return this.still;
  }
}

// Bound tile work before the browser's transport queue; leave relay capacity
// for live APIs and aircraft assets. Direct provider hosts have their own cap.
export function configureRequestBudget(scheduler,origin=globalThis.location?.origin) {
  if(!scheduler)return;
  scheduler.maximumRequestsPerServer=18;
  scheduler.maximumRequests=48;
  // The dashboard relay is HTTP/1.1: the browser opens six connections to it.
  // Queueing 32 tiles there would line up ahead of selected GLBs and API
  // responses, so tiles get exactly the six. A cold V-World view is bound by
  // this count times the relay's per-tile latency (measured 2026-09-23: 4 -> 6
  // cut a cold turn from 16.9 s to 13.2 s); the live stream and manual flight
  // are WebSockets and do not share these connections, and a GLB or API reply
  // waits for one tile at most (for two while a view at rest is filled: map_request_gate.js prepareCity). Provider
  // HTTP/2 hosts keep Cesium's own limit.
  if(origin){
    const url=new URL(origin);
    const key=`${url.hostname}:${url.port||(url.protocol==='https:'?'443':'80')}`;
    (scheduler.requestsByServer??={})[key]=6;
  }
}

export async function loadWorldTerrain(C,{signal,timeoutMs=25000}={}) {
  if(signal?.aborted)throw new Error('Terrain load cancelled');
  configureRequestBudget(C.RequestScheduler);
  const controller=new AbortController();
  let expired=false,timer,rejectCancelled;
  const cancelled=new Promise((_,reject)=>{rejectCancelled=reject;});
  const cancel=()=>{
    expired=true;controller.abort();rejectCancelled(new Error('Terrain load cancelled'));
  };
  signal?.addEventListener('abort',cancel,{once:true});
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{
    expired=true;controller.abort();reject(new Error('Terrain load timeout'));
  },timeoutMs);});
  const pending=(async()=>{
    const url='/api/visualization/terrain/endpoint';
    const response=await fetch(url,{cache:'no-store',signal:controller.signal});
    if(!response.ok){
      const error=new Error('Terrain provider unavailable');
      error.disabled=response.status===404;throw error;
    }
    const endpoint=await response.json();
    if(expired)return null;
    // The endpoint holds only an asset-scoped temporary token. IonResource
    // preserves attribution and refreshes HTTP 401 through our same-origin URL.
    const resource=new C.IonResource(endpoint,new C.Resource({url}));
    const provider=await C.CesiumTerrainProvider.fromUrl(resource,{
      requestVertexNormals:true,requestWaterMask:false
    });
    // Cesium's metadata loader has no public AbortSignal API. A late result
    // must never attach after timeout/disposal; no private Cesium state is used.
    if(expired){provider.destroy?.();return null;}
    return provider;
  })();
  try {return await Promise.race([pending,timeout,cancelled]);}
  finally {clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}

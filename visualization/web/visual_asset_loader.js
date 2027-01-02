import {displayAssetId} from './visual_variants.js';
import {gltfNodeNames,prepareFlightFinish} from './rotor_spin.js';
// Network asset loading belongs to visualization, never to authoritative state.
// Only aircraft in the initial snapshot, and of those the files a map draws
// first: the exterior of every type, then the compact models. The cabin rigs
// (15 to 40 MB each) are not drawn before somebody is with an aircraft, so
// the loading screen neither fetches them nor compiles their materials. These
// are temporary warm-up models in the MAIN scene; no GPU object is shared
// with another context.
export function flightShaderModels(assets,items,scaleOf=()=>1) {
  const types=new Map(),seen=new Set(),models=[];
  for(const item of items){
    const entity=item.entity;
    if(entity?.kind!=='uam' || !['scenario','physical_uam'].includes(entity.source))continue;
    const id=displayAssetId(entity,assets);
    if(!types.has(id))types.set(id,assets.get(id));
  }
  for(const compact of [false,true])for(const [id,asset] of types){
    const visual=visualModelChoice(asset,{flight:true,distant:true,compact});
    if(!visual.uri || seen.has(visual.uri) || models.length>=6)continue;
    seen.add(visual.uri);
    models.push({name:`flight:${id}`,url:visual.uri,scale:scaleOf(id),flight:true,...(visual.distant?{distant:true}:{}),rotors:visualRotors(asset,visual)});
  }
  return models;
}

// One metre-to-file conversion for every view of a flight rig. Missing or
// invalid measurements preserve authored geometry rather than inventing units.
export function visualModelScale(asset, {flight=false, span}={}) {
  const rig=flight ? asset?.flight_visual : null;
  const measured=rig ? rig.measured_m : asset?.size_m;
  const target=span ?? rig?.size_m;
  return Number.isFinite(measured) && measured>0 && Number.isFinite(target) && target>0
    ? target/measured : 1;
}

// Which file to draw and how big to draw it are one decision, so they are
// answered together and handed back as a pair. A flight rig and the base model
// are different geometry with different extents: a rig drawn at the base
// model's scale is drawn at the wrong size, and every measurement later taken
// off that image - apparent size to range above all - inherits the error. The
// two came apart because two callers each chose one of them with its own
// predicate; there is nothing here for a caller to pick apart.
export function visualModelChoice(asset,{flight=false,span,distant=false,compact=false}={}){
  const rig=flight?asset?.flight_visual:null;
  const light=Boolean(rig?.distant_uri&&distant);
  const fleet=light&&compact&&rig.compact_uri;
  return {uri:fleet||(light?rig.distant_uri:rig?.uri??asset?.uri),
    scale:visualModelScale(asset,{flight,span}),flight:Boolean(rig),...(light?{distant:true}:{}),...(fleet?{compact:true}:{})};
}

// The moving parts of the file that is drawn. Earlier catalogue readers project
// the exposure channel but omit both surface names on an exterior. They name
// the same shafts in the full rig; attaching still checks both surfaces exist
// in this file.
export function visualRotors(asset,visual){
  const rig=visual.flight?asset?.flight_visual:null;
  if(!visual.distant)return rig?.rotors??asset?.rotors??null;
  const record=rig?.distant_rotors??null;
  return record?.nodes?.some(node=>node.exposure_channel!=null && !node.blur_node) && rig.rotors?.nodes
    ? {...record,nodes:rig.rotors.nodes} : record;
}

export async function loadImageryProvider(primary, fallback, timeoutMs = 8000) {
  async function bounded(load) {
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(load),new Promise((_resolve,reject)=>{
        timer=setTimeout(()=>reject(new Error('imagery timeout')),timeoutMs);
      })]);
    } finally {clearTimeout(timer);}
  }
  try { return {provider:await bounded(primary),fallback:false}; }
  catch { return {provider:await bounded(fallback),fallback:true}; }
}
// One download serves every model of a file that is asked for while it runs:
// Cesium shares them by address. So it is given up only when nobody is left
// waiting for it, and a moment later: an aircraft that is back in view, or the
// next try five seconds after a time-out, takes over the running transfer. Cut
// off at the time-out itself, a 37 MB cabin on a slow line would begin again
// from nothing at every try and never arrive.
const STALE_GRACE_MS=1500,LATE_GRACE_MS=12000;
const transfers=new Map();
function joinTransfer(C,url) {
  if(typeof url!=='string'||typeof C.Resource!=='function'||typeof C.Request!=='function')return null;
  let transfer=transfers.get(url);
  if(!transfer){
    const request=new C.Request();
    transfer={url,request,address:new C.Resource({url,request}),waiting:0,timer:null};
    transfers.set(url,transfer);
  }
  clearTimeout(transfer.timer);transfer.waiting++;
  return transfer;
}
function endTransfer(transfer) {
  clearTimeout(transfer.timer);
  if(transfers.get(transfer.url)===transfer)transfers.delete(transfer.url);
}
function leaveTransfer(transfer,graceMs) {
  if(--transfer.waiting>0 || transfers.get(transfer.url)!==transfer)return;
  transfer.timer=setTimeout(()=>{endTransfer(transfer);transfer.request.cancel();},graceMs);
}
// `scale` draws an acquired model at a size somebody decided on rather than at
// whatever size its author left it. The library's models come in at wildly
// different scales and a few carry no real-world extent at all, so a caller that
// knows how big the thing should be says so. 1 keeps the model as it came.
// `signal` ends the wait for a model nobody wants any more. `rotors`, the
// record of the moving parts of this file (visualRotors), gives a flight model
// in this `scene` its shader before its first draw (rotor_spin.js
// prepareFlightFinish).
export async function loadVisualModel(C, asset, id, matrix,timeoutMs=20000,scale=1,{signal,rotors,scene}={}) {
  if(signal?.aborted)throw new Error('model no longer wanted');
  let expired=false,timer,stop,nodes=null,graceMs=0;
  const drawn=Number.isFinite(scale)&&scale>0?scale:1;
  const transfer=joinTransfer(C,asset.uri);
  // No dynamic environment map per aircraft: Cesium would render a six-face
  // cube map around each model and convolve it (a program that measured
  // 1.2 s to compile the first time a UAM appeared, and a re-render whenever a
  // model has moved on). The lighting falls back to the procedural sky and
  // ground, which on an aircraft-sized model reads the same.
  const pending=Promise.resolve(C.Model.fromGltfAsync({url:transfer?.address??asset.uri,modelMatrix:matrix,scale:drawn,
    forwardAxis:C.Axis.X,upAxis:C.Axis.Y,environmentMapOptions:{enabled:false},
    // Ready with its textures. Filled in one after another they reset the draw commands when the last has arrived,
    // and all of them were built twice (43 ms each time for a KP-2A cabin).
    incrementallyLoadTextures:false,
    ...(rotors&&scene?{gltfCallback:gltf=>{nodes=gltfNodeNames(gltf);}}:{}),
    minimumPixelSize:0,maximumScale:drawn,id,show:false})).then(model=>{
      if(expired){model.destroy();return model;}
      if((asset.flight||id?.aerodtFlight||asset.flight_visual)&&model.imageBasedLighting&&C.Cartesian2){
        // Diffuse skylight for the underside of the wings, cabin and nacelles.
        // The cockpit temporarily takes over these factors and restores them on exit.
        model.imageBasedLighting.imageBasedLightingFactor=new C.Cartesian2(2.6,1.2);
      }
      if(nodes || asset.flight || id?.aerodtFlight || asset.flight_visual)
        prepareFlightFinish(C,model,rotors,nodes,scene,asset.distant);
      return model;
    });
  if(transfer){const over=()=>endTransfer(transfer);pending.then(over,over);}
  try {
    return await Promise.race([pending,new Promise((_,reject)=>{
      const giveUp=(reason,grace)=>{expired=true;graceMs=grace;reject(new Error(reason));};
      timer=setTimeout(()=>giveUp('model timeout',LATE_GRACE_MS),timeoutMs);
      stop=()=>giveUp('model no longer wanted',STALE_GRACE_MS);
      signal?.addEventListener('abort',stop,{once:true});
    })]);
  } finally {
    clearTimeout(timer);signal?.removeEventListener('abort',stop);
    if(transfer)leaveTransfer(transfer,graceMs);
  }
}

function transientTileFailure(details) {
  const status=details?.statusCode;
  return status==null || status===0 || status===408 || status===429 || (status>=500 && status<600);
}

export function retryTile(error,maximumRetries=2) {
  if(!error || typeof error.timesRetried!=='number' || error.timesRetried>=maximumRetries)return false;
  if(!transientTileFailure(error.error))return false;
  error.retry=true;
  return true;
}

// Now and then a provider never answers one request. A picture on its way for longer than LATE_PICTURE_MS is late (it
// comes in a tenth of a second otherwise), and so is one that failed and has had its first new try.
export const LATE_PICTURE_MS=3000;
const LATE_RETRY_MS=2000;
const lateness=new WeakMap();   // provider: whether its picture of a tile is late
// Whether the ground stands and nothing but late pictures is missing: every tile that is still being loaded has its
// relief and something to show meanwhile (the picture of a coarser tile, or the world photo under the national one).
// A first view that waited for one silent photo opened after 25 to 39 s instead of 9 (measured 2026-12-29).
export function onlyLatePictures(C,globe) {
  const surface=globe?._surface,ready=C?.TerrainState?.READY,{FAILED,INVALID}=C?.ImageryState??{};
  if(!surface||ready===undefined)return false;
  let missing=0;
  for(const queue of [surface._tileLoadQueueHigh,surface._tileLoadQueueMedium,surface._tileLoadQueueLow]) {
    for(const tile of queue??[]) {
      const ground=tile.data,before=missing;
      if(!tile.renderable || ground?.terrainState!==ready)return false;
      for(const {loadingImagery:picture} of ground.imagery) {
        // The engine keeps a picture that failed for good here too: that one is not waited for.
        if(!picture||picture.state!==undefined&&(picture.state===FAILED||picture.state===INVALID))continue;
        if(!lateness.get(picture.imageryLayer?.imageryProvider)?.(picture.x,picture.y,picture.level))return false;
        missing++;
      }
      if(missing===before)return false;
    }
  }
  return missing>0;
}

// One deadline timer per provider. Only transfers which Cesium actually admitted
// enter this set. A server can leave a connection open without producing an error.
function imageryDeadlines(clock) {
  const transfers=new Set();
  let timer, nextAt=Infinity;
  function arm(at) {
    if (at>=nextAt) return;
    clearTimeout(timer);nextAt=at;
    timer=setTimeout(()=>{
      nextAt=Infinity;
      const now=clock();
      let next=Infinity;
      for (const item of transfers) {
        if (item.due>now) next=Math.min(next,item.due);
        else {transfers.delete(item);item.expire(true);}
      }
      arm(next);
    },Math.max(0,at-clock()));
  }
  function release(item) {
    if (!transfers.delete(item)) return false;
    if (!transfers.size) {clearTimeout(timer);nextAt=Infinity;}
    return true;
  }
  return {
    track(image,request,timeoutMs,onTimeout) {
      return new Promise((resolve,reject)=>{
        const item={due:clock()+timeoutMs,expire(retry){
          if (retry && !request.cancelled) onTimeout();
          request.cancel();
          reject(new Error('Imagery transfer ended'));
        }};
        transfers.add(item);arm(item.due);
        image.then(value=>{
          if (release(item)) resolve(value);
          else value?.close?.(); // a late ImageBitmap no longer has a consumer
        },error=>{if (release(item)) reject(error);});
      });
    },
    stop() {
      clearTimeout(timer);
      for (const item of transfers) item.expire(false);
      transfers.clear();
    },
  };
}

// Cesium retries immediately when its error listener sets retry=true. Returning
// undefined from requestImage defers that tile to the normal quadtree scheduler:
// a ready ancestor stays drawable, and a tile the camera leaves gets no new request.
export function recoverImageryTiles(provider, {requestRender, onFailure, onRootGap, fallbackDelayMs=0, timeoutMs=15000,
  clock=()=>performance.now()}={}) {
  if (!provider?.errorEvent?.addEventListener || typeof provider.requestImage!=='function') return ()=>{};
  const original=provider.requestImage, own=Object.hasOwn(provider,'requestImage');
  const waiting=new Map(), delays=[650,2500,10000];
  const deadlines=imageryDeadlines(clock);
  const probeInterval=30000;
  let active=0, nextStart=0, nextProbe=0, nextSweep=0, timer, wakeAt=Infinity, disposed=false;
  let haveSlowTiles=false, nextHint=0;
  function wake(at) {
    if (!requestRender || disposed || at>=wakeAt) return;
    clearTimeout(timer);
    wakeAt=at;
    timer=setTimeout(()=>{wakeAt=Infinity;requestRender();},Math.min(2147483647,Math.max(0,at-clock())));
  }
  function key(x,y,level) {return level+'/'+x+'/'+y;}
  const asked=new Map(); // when each picture on its way was asked for
  lateness.set(provider,(x,y,level)=>{
    const id=key(x,y,level), entry=waiting.get(id), now=clock();
    return entry ? now-entry.since>=LATE_RETRY_MS : now-(asked.get(id)??now)>=LATE_PICTURE_MS;
  });
  function failed(error) {
    const {x,y,level,error:details}=error;
    if (level===0) onRootGap?.();
    if (![x,y,level].every(Number.isInteger) || !transientTileFailure(details)) {
      waiting.delete(key(x,y,level));onFailure?.(error);return;
    }
    const id=key(x,y,level), now=clock();
    let entry=waiting.get(id);
    if (!entry) {
      // A flight can leave failed tiles behind. Bound their bookkeeping even
      // through a whole-provider outage, and reserve retries for the current view.
      if (waiting.size>=256 && now>=nextSweep) {
        nextSweep=now+1000;
        for (const [old,item] of waiting) if (!item.inFlight && now-item.seen>10000) waiting.delete(old);
      }
      if (waiting.size>=256) {onFailure?.(error);return;}
      entry={x,y,level,since:now,tries:0,due:0,inFlight:false,slow:false,seen:now,stagger:(x*31+y*17+level*11)%193};
      waiting.set(id,entry);
    }
    const headers=details?.responseHeaders;
    const header=headers?.['Retry-After']??headers?.['retry-after'];
    let retryAfter=fallbackDelayMs;
    if (header!=null) {
      const delay=/^\d+$/.test(header) ? 1000*Number(header) : Date.parse(header)-Date.now();
      if (Number.isFinite(delay)) retryAfter=Math.max(0,delay);
    }
    if (entry.due<=now) {
      entry.slow=entry.tries>=delays.length;
      if (entry.slow) haveSlowTiles=true;
      entry.notBefore=now+retryAfter;
      entry.due=Math.max(entry.notBefore,now+(delays[entry.tries]??probeInterval))+entry.stagger;
    }
    error.retry=true;wake(entry.due);
  }
  const remove=provider.errorEvent.addEventListener(failed);
  function bringProbeForward(confirmed) {
    const now=clock();
    if (!haveSlowTiles || (!confirmed && now<nextHint)) return;
    nextHint=now+probeInterval;haveSlowTiles=false;
    for (const other of waiting.values()) {
      if (!other.slow) continue;
      if (confirmed && !other.inFlight) {other.slow=false;other.tries=0;}
      else haveSlowTiles=true;
      if (!other.inFlight) other.due=Math.max(other.notBefore,now+other.stagger);
    }
    wake(now);
  }
  const online=()=>bringProbeForward(false);
  globalThis.addEventListener?.('online',online);
  function fetchTile(x,y,level,request,attempt=0) {
    const image=original.call(provider,x,y,level,request);
    if (!image || !request?.cancel) return image;
    const id=key(x,y,level), began=clock();
    asked.set(id,began);
    return deadlines.track(image,request,timeoutMs*Math.min(4,1+attempt),()=>failed({x,y,level}))
      .finally(()=>{if (asked.get(id)===began) asked.delete(id);});
  }
  provider.requestImage=function(x,y,level,request) {
    if (!waiting.size) return fetchTile(x,y,level,request);
    const id=key(x,y,level), entry=waiting.get(id);
    if (!entry) return fetchTile(x,y,level,request);
    const now=clock(), due=Math.max(entry.due,nextStart,entry.slow?nextProbe:0);
    entry.seen=now;
    if (now<due) {wake(due);return undefined;}
    if (entry.inFlight || active>=2) return undefined;
    const image=fetchTile(x,y,level,request,entry.tries+1);
    if (!image) return undefined; // Cesium itself has no network slot yet.
    entry.inFlight=true;entry.tries++;active++;nextStart=now+50;
    if (entry.slow) nextProbe=now+probeInterval;
    return image.then(value=>{
      if (value) {
        if (waiting.get(id)===entry) waiting.delete(id);
        // A recovered neighbour can bring the next probe forward. Only a
        // successful probe reopens the paced queue for the remaining tiles.
        bringProbeForward(entry.slow);
      }
      return value;
    }).finally(()=>{entry.inFlight=false;active--;if(waiting.size)wake(clock());});
  };
  const stop=()=>{
    disposed=true;clearTimeout(timer);deadlines.stop();remove();waiting.clear();lateness.delete(provider);
    globalThis.removeEventListener?.('online',online);
    if (own) provider.requestImage=original;
    else delete provider.requestImage;
  };
  // A secondary layer can hold up the entire terrain quadtree. Only consider
  // tiles still requested by this camera. Reuse the same retry budget and
  // Retry-After deadlines for one test image while the layer is hidden.
  stop.stalledProbe=()=>{
    if (!waiting.size) return;
    const now=clock();
    for (const [id,entry] of waiting) {
      if (now-entry.since<2000 || now-entry.seen>500) continue;
      const {x,y,level}=entry;
      return makeRequest=>{
        if (disposed) return;
        if (!waiting.has(id)) return true; // the in-flight retry already succeeded
        if (entry.inFlight || clock()<entry.due) return;
        const image=provider.requestImage(x,y,level,makeRequest());
        return image?.then(value=>{
          value?.close?.();
          return Boolean(value);
        },error=>{
          if (!disposed) failed({x,y,level,error});
          return false;
        });
      };
    }
  };
  return stop;
}

// The two level-zero Natural Earth II photographs from CesiumJS 1.143
// (public-domain Natural Earth data). Serve them with the dashboard so that
// the first geographic reference is available even when every tile host is offline.
export function coarseWorldImagery(C) {
  return new C.UrlTemplateImageryProvider({
    url: new URL('./natural_earth/',import.meta.url).href+'{x}.jpg',
    tilingScheme: new C.GeographicTilingScheme(), maximumLevel: 0, credit: 'Natural Earth',
  });
}

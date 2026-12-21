import {displayAssetId} from './visual_variants.js';
// Network asset loading belongs to visualization, never to authoritative state.
// Only aircraft in the initial snapshot, one URI per rig. Do not download the
// entire library just because a map was opened. These are temporary warm-up
// models in the MAIN scene; no GPU object is shared with another context.
export function flightShaderModels(assets,items,scaleOf=()=>1) {
  const seen=new Set(),models=[];
  for(const item of items){
    const entity=item.entity;
    if(entity?.kind!=='uam' || !['scenario','physical_uam'].includes(entity.source))continue;
    const id=displayAssetId(entity,assets),base=assets.get(id);
    const asset=base?.flight_visual?{...base,...base.flight_visual}:base;
    if(!asset?.uri || seen.has(asset.uri))continue;
    seen.add(asset.uri);
    models.push({name:`flight:${id}`,url:asset.uri,scale:scaleOf(id),flight:true});
    if(models.length>=6)break;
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
// `scale` draws an acquired model at a size somebody decided on rather than at
// whatever size its author left it. The library's models come in at wildly
// different scales and a few carry no real-world extent at all, so a caller that
// knows how big the thing should be says so. 1 keeps the model as it came.
export async function loadVisualModel(C, asset, id, matrix,timeoutMs=20000,scale=1) {
  let expired=false,timer;
  const drawn=Number.isFinite(scale)&&scale>0?scale:1;
  // No dynamic environment map per aircraft: Cesium would render a six-face
  // cube map around each model and convolve it (a program that measured
  // 1.2 s to compile the first time a UAM appeared, and a re-render whenever a
  // model has moved on). The lighting falls back to the procedural sky and
  // ground, which on an aircraft-sized model reads the same.
  const pending=Promise.resolve(C.Model.fromGltfAsync({url:asset.uri,modelMatrix:matrix,scale:drawn,
    forwardAxis:C.Axis.X,upAxis:C.Axis.Y,environmentMapOptions:{enabled:false},
    minimumPixelSize:0,maximumScale:drawn,id,show:false})).then(model=>{
      if(expired)model.destroy();
      else if((asset.flight||id?.aerodtFlight||asset.flight_visual)&&model.imageBasedLighting&&C.Cartesian2){
        // Diffuse skylight for the underside of the wings, cabin and nacelles.
        // The cockpit temporarily takes over these factors and restores them on exit.
        model.imageBasedLighting.imageBasedLightingFactor=new C.Cartesian2(2.6,1.2);
      }
      return model;
    });
  try {
    return await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>{
      expired=true;reject(new Error('model timeout'));
    },timeoutMs);})]);
  } finally {clearTimeout(timer);}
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
    return deadlines.track(image,request,timeoutMs*Math.min(4,1+attempt),()=>failed({x,y,level}));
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
    disposed=true;clearTimeout(timer);deadlines.stop();remove();waiting.clear();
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

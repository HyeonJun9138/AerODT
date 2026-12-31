// The shared map behind the home screen and the studios. Both cover the whole window
// with an opaque surface, so while one of them is up and nothing is being prepared
// behind it, the map is not drawn and the live stream is held. It comes back the moment
// the cover goes away. A short delay keeps a quick back-and-forth from pausing at all.
//
// Covered is decided by the page (app.js); this only times it and says it once.
export const MAP_REST_DELAY_MS=1200;

// The page marks a resting map on <html data-map-rest>. Windows of the map's workspace
// that poll ask this the way they ask document.hidden, and skip a beat while it holds.
export const workspaceResting=(document=globalThis.document)=>document?.documentElement?.dataset?.mapRest==='true';
export function markWorkspace(document,rested){
  const root=document?.documentElement;if(!root)return;
  if(rested)root.dataset.mapRest='true';else delete root.dataset.mapRest;
}

// Startup and a later workspace selection can both need the first map.
// Share preparation while it runs, but leave a failed request retryable.
export function firstMapView(prepare){
  let ready;
  return ()=>ready??=Promise.resolve().then(prepare).catch(error=>{
    ready=undefined;
    throw error;
  });
}

// A lost map must stop piloting even under a cover. Offer the existing reload
// action when the map is in front, without replacing work in another studio.
export function mapGraphicsLoss({covered,pause,show}){
  let reason=null,offered=false;
  const expose=()=>{
    if(!reason||offered||covered())return;
    offered=true;
    show(reason);
  };
  return {expose,stop(message){
    if(reason)return;
    reason=message;
    try{pause();}catch{/* A closing transport cannot prevent a local retry. */}
    expose();
  }};
}

export class MapRest{
  // `apply(rested)` is told true when the map should rest and false when it is needed.
  constructor({apply,initiallyCovered=false,delayMs=MAP_REST_DELAY_MS,setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    Object.assign(this,{apply,delayMs,setTimer,clearTimer});
    this.rested=false;this.timer=null;this.holds=0;this.destroyed=false;
    // The delay protects a map already in use. A studio opened directly
    // has never seen one and must not spend the first second drawing it.
    this.covered=this.wanted=initiallyCovered;
    if(initiallyCovered)this.set(true);
  }
  // Something is being prepared behind the cover (a domain entry, the shared map
  // opening): the map is drawn until the returned release is called.
  hold(){
    if(this.destroyed)return()=>{};
    this.holds++;this.settle();
    let released=false;
    return()=>{if(released||this.destroyed)return;released=true;this.holds--;this.settle();};
  }
  // Whether something opaque now covers the whole map.
  setCovered(covered){this.covered=Boolean(covered);this.settle();}
  settle(){
    const wanted=this.covered&&this.holds===0;
    if(wanted===this.wanted)return;
    this.wanted=wanted;
    if(this.timer!==null){this.clearTimer(this.timer);this.timer=null;}
    if(!wanted){this.set(false);return;}
    this.timer=this.setTimer(()=>{this.timer=null;if(this.wanted)this.set(true);},this.delayMs);
  }
  set(rested){
    if(rested===this.rested||this.destroyed)return;
    this.rested=rested;this.apply(rested);
  }
  // The page is going: nothing is woken or told any more (the map may already be gone).
  destroy(){
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=null;this.destroyed=true;
  }
}

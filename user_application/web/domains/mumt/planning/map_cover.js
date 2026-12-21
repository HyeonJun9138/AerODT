// What lies over a MUMT page while its map has nothing worth showing yet: when the page opens and
// the map's first view is still coming in, and when a scenario or a mission is read in and the view
// is set on it. It says what is being prepared, and once the view is drawn (MumtScene.whenDrawn)
// it fades away and the map comes up whole: the operator no longer watches the ground piece itself
// together tile by tile (2026-11-20 user request). Shared by the three MUMT pages.
const STYLE=new URL('./map_cover.css',import.meta.url).href;
export const COVER_WORDS=Object.freeze({map:'지도를 준비 중입니다',scenario:'시나리오를 준비 중입니다',mission:'임무를 준비 중입니다'});
// Once shown it stays at least COVER_LEAST_MS, so a quick load does not flash; it fades over
// COVER_FADE_MS. Nothing is waited on for longer than COVER_MOST_MS: whatever is still missing
// then comes in on the open map.
export const COVER_LEAST_MS=450,COVER_FADE_MS=520,COVER_MOST_MS=12000;

function loadStyle(document){
  if(!document?.head||document.head.querySelector('link[data-mumt-cover-style]'))return;
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-mumt-cover-style','');
  document.head.append(link);
}

// True once `test()` is, asked every `stepMs`; false if it still is not after `mostMs`.
export function waitUntil(test,{mostMs=COVER_MOST_MS,stepMs=100,setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),
  now=()=>globalThis.performance.now()}={}){
  const started=now();
  return new Promise(resolve=>{
    const ask=()=>{
      let held=false;
      try{held=Boolean(test());}catch{}
      if(held){resolve(true);return;}
      if(now()-started>=mostMs){resolve(false);return;}
      setTimer(ask,stepMs);
    };
    ask();
  });
}

export class MapCover{
  constructor({document=globalThis.document,host,reduced=()=>false,now=()=>globalThis.performance.now(),
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    Object.assign(this,{document,reduced,now,setTimer,clearTimer});
    loadStyle(document);
    const node=this.node=document.createElement('div');
    node.className='mx-cover adt-ambient';node.hidden=true;
    node.setAttribute('role','status');node.setAttribute('aria-live','polite');
    this.label=document.createElement('p');this.label.className='mx-cover__label';
    const bar=document.createElement('span');bar.className='mx-cover__bar';bar.setAttribute('aria-hidden','true');
    node.append(this.label,bar);
    host?.append(node);
    this.turn=0;this.shownAt=0;this.fadeTimer=null;
  }
  // Up and not on its way out.
  get up(){return !this.node.hidden&&!this.node.classList.contains('is-leaving');}
  // Covers the page with `words`; a cover already on its way out comes back.
  show(words){
    this.turn++;
    this.clearTimer(this.fadeTimer);this.fadeTimer=null;
    if(!this.up)this.shownAt=this.now();
    this.node.classList.remove('is-leaving');this.node.hidden=false;
    this.label.textContent=words;
    return this.turn;
  }
  // Waits for `ready` (a promise; at most COVER_MOST_MS, and at least COVER_LEAST_MS after the
  // cover was shown), then fades the cover away. A show() meanwhile keeps it up for that one.
  // True when `ready` settled true in time.
  async lift(ready){
    const turn=this.turn;
    const ok=await Promise.race([Promise.resolve(ready).then(Boolean,()=>false),this.after(COVER_MOST_MS,false)]);
    const rest=COVER_LEAST_MS-(this.now()-this.shownAt);
    if(rest>0)await this.after(rest);
    if(turn!==this.turn||this.node.hidden)return ok;
    this.node.classList.add('is-leaving');
    this.fadeTimer=this.setTimer(()=>{
      if(turn!==this.turn)return;
      this.node.hidden=true;this.node.classList.remove('is-leaving');this.fadeTimer=null;
    },this.reduced()?0:COVER_FADE_MS);
    return ok;
  }
  after(ms,value){return new Promise(resolve=>this.setTimer(()=>resolve(value),ms));}
  destroy(){this.turn++;this.clearTimer(this.fadeTimer);this.node.remove();}
}

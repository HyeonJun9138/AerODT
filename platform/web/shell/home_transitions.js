// How home moves, so that it never just cuts from one screen to the next (2026-11-19, the
// operator's request): the domain card carries itself into its domain's solutions and back,
// home fades in over the work and away from it, and a change of domain that has to open the
// page again leaves on the card and arrives on it instead of on the loading screen.
//
// The moves are view transitions (document.startViewTransition). Which element plays which
// part is said by home_transitions.css while html[data-home-transition] names the move:
//   entering   ring -> solutions    the front card's picture and name fly to the domain header,
//                                    its glass spreads into the row of solution cards, the side
//                                    cards fall away, and the solution cards rise in turn
//   leaving    solutions -> ring    the same, backwards
//   departing  ring -> arrival      the front card opens into the whole screen before the reload
//   arriving   arrival -> solutions after the reload the picture flies from the arrival screen
//                                    to the domain header
// A still screen (the motion setting says reduce, or a browser without view transitions) is
// given the same screens without the moves.
const STYLE=new URL('./home_transitions.css',import.meta.url).href;
export const ARRIVAL_KEY='aerodt.home.arrival.v1';
// An arrival older than this is not the one just left for: a reload by hand later starts as usual.
export const ARRIVAL_FRESH_MS=30000;
const RISE_MS=1500;

// What the screen motion setting says now (design_system/motion.js answers matchMedia).
export function motionAllowed(document){
  try{return !document?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;}catch{return true;}
}

const settled=finished=>({finished:Promise.resolve(finished),skipTransition(){}});

// Runs `update` as the named move, or at once when the screen is still. `update` runs later
// than this call when there is a move: the old screen is captured first.
export function morph(document,kind,update){
  const root=document?.documentElement;
  if(!root?.dataset||typeof document.startViewTransition!=='function'||!motionAllowed(document)){
    update();return settled(false);
  }
  root.dataset.homeTransition=kind;
  const clear=()=>{if(root.dataset.homeTransition===kind)delete root.dataset.homeTransition;};
  let transition;
  try{transition=document.startViewTransition(()=>update());}
  catch{clear();update();return settled(false);}
  transition.ready?.catch?.(()=>{});
  const finished=Promise.resolve(transition.finished).then(()=>{clear();return true;},()=>{clear();return false;});
  return {finished,skipTransition:()=>transition.skipTransition?.()};
}

// The solution cards rise one after another into the screen they arrive in.
export function riseCards(root,{setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
  const cards=Array.from(root?.querySelector?.('.home-cards')?.children??[]);
  cards.forEach((card,index)=>card.style?.setProperty?.('--rise',String(index)));
  if(root.riseTimer!==undefined)clearTimer(root.riseTimer);
  root.dataset.arrival='domain';
  root.riseTimer=setTimer(()=>{delete root.dataset.arrival;root.riseTimer=undefined;},RISE_MS);
  return cards.length;
}

// The screen a change of domain leaves on and arrives on: the domain's picture and name over
// its tone, and a line for the loading still to come. The page's first script draws the same
// screen after the reload (index.html, #domain-arrival), so both must keep this shape.
export function arrivalStage(document,{domain,label,art,tone}){
  const stage=document.createElement('div');
  stage.className='domain-arrival';stage.dataset.domain=domain;stage.setAttribute('aria-hidden','true');
  stage.style?.setProperty?.('--tone',tone);
  const image=document.createElement('img');image.className='domain-arrival__art';image.src=art;image.alt='';
  const name=document.createElement('span');name.className='domain-arrival__name';name.textContent=label;
  const progress=document.createElement('span');progress.className='domain-arrival__progress';
  const status=document.createElement('span');status.className='domain-arrival__status';
  stage.append(image,name,progress,status);
  return stage;
}

// What the next page needs to draw the arrival before anything else has loaded.
export function rememberArrival(storage,{domain,label,art,tone},now=Date.now()){
  if(typeof storage?.setItem!=='function')return false;
  try{
    const path=new URL(art,'http://aerodt.invalid/').pathname;
    storage.setItem(ARRIVAL_KEY,JSON.stringify({domain,label,art:path,tone,at:now}));
    return true;
  }catch{return false;}
}

function loadStyle(document){
  const head=document.head;
  const present=head.querySelector('link[data-home-transitions-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-home-transitions-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

export class HomeTransitions{
  constructor({document=globalThis.document,style=loadStyle,Observer=globalThis.MutationObserver,
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    Object.assign(this,{document,style,Observer,timers:{setTimer,clearTimer}});
    // Drawn by the page's first script when this page was opened for a change of domain.
    this.stage=document?.querySelector?.('.domain-arrival[data-arrival-page]')??null;
    this.observer=null;
    if(this.stage)this.follow();
  }
  get arriving(){return Boolean(this.stage);}
  // When the card that left for this page was pressed (index.html keeps it from the note), so
  // the domain's loading counts its time from there (shell/domain_loading.js).
  get since(){const at=Number(this.stage?.dataset?.arrivalAt);return Number.isFinite(at)&&at>0?at:null;}
  prepare(){return this.style(this.document);}
  // The domain's own loading takes the arrival over: it stops following the start loading
  // screen, which leaves and hides while the domain is still being prepared.
  keep(){this.observer?.disconnect?.();this.observer=null;return this.stage;}
  // The arrival shows how far the loading has got and what it is doing, and gives way to the
  // loading screen's own words when something fails there.
  follow(){
    const find=id=>this.document.getElementById?.(id);
    const loading=find('loading'),progress=find('loading-progress'),step=find('loading-step');
    const status=this.stage.querySelector?.('.domain-arrival__status');
    const paint=()=>{
      if(!this.stage)return;
      if(loading?.dataset?.phase==='error'||loading?.hidden){this.dropStage();return;}
      const value=Number(progress?.getAttribute?.('aria-valuenow'));
      if(Number.isFinite(value))this.stage.style?.setProperty?.('--arrival-progress',`${Math.max(0,Math.min(100,value))}%`);
      if(status&&step&&status.textContent!==step.textContent)status.textContent=step.textContent;
    };
    if(typeof this.Observer==='function'){
      this.observer=new this.Observer(paint);
      if(progress)this.observer.observe(progress,{attributes:true,attributeFilter:['aria-valuenow']});
      if(step)this.observer.observe(step,{childList:true,characterData:true,subtree:true});
      if(loading)this.observer.observe(loading,{attributes:true,attributeFilter:['data-phase','hidden']});
    }
    paint();
  }
  // Shows home over the arrival: the picture flies from it into the domain header.
  arrive(update){
    if(!this.stage){update();return Promise.resolve(false);}
    const stage=this.stage,root=this.document.getElementById?.('home');
    return morph(this.document,'arriving',()=>{
      update();
      stage.hidden=true;
      if(root)riseCards(root,this.timers);
    }).finished.then(moved=>{this.dropStage();return moved;});
  }
  dropStage(){
    this.observer?.disconnect?.();this.observer=null;
    this.stage?.remove?.();this.stage=null;
  }
  destroy(){this.dropStage();}
}

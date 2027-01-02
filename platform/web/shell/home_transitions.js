// How home moves, so that it never just cuts from one screen to the next: the card that was pressed opens over the
// whole screen and stands there while its first page is made ready, then gives way to it. A change of solution that has
// to load the program again leaves on the card and arrives on it instead of on the loading screen.
//
// What moves is the scene itself (scenes/scene.js), not a photograph of it: its aircraft goes on flying on the way. A
// still screen (the motion setting says reduce) is given the same screens without the moves.
import {leaveScene, motionAllowed, moveScene, sceneNode, sceneOf, wakeScene} from './scenes/scene.js';
import {turnWord} from '../loading.js';
export {motionAllowed};
export const ARRIVAL_KEY='aerodt.home.arrival.v1';
// An arrival older than this is not the one just left for: a reload by hand later starts as usual.
export const ARRIVAL_FRESH_MS=30000;

// `departing`: `update` puts the cover there and it opens out of `panel`. `arriving`: the cover leaves, and `update` takes
// it away. Where nothing can move, `update` runs at once. Settles with whether there was a move.
export function morph(document,kind,update,{cover=null,panel=null}={}){
  const still=!motionAllowed(document)||typeof cover?.animate!=='function';
  if(still){update();return {finished:Promise.resolve(false)};}
  if(kind==='departing'){update();return {finished:moveScene({cover,panel}).catch(()=>false)};}
  return {finished:leaveScene(cover).catch(()=>false).then(moved=>{update();return moved;})};
}

// The screen a change of domain leaves on and arrives on: the domain's scene, its name, and a line for the loading still
// to come. The page's first script draws the same screen after the reload (index.html, #domain-arrival), so both must
// keep this shape. What has no scene of its own (a room of 연구실) stands its picture before the sky of Seoul.
export function arrivalStage(document,{domain,label,art,tone}){
  const stage=document.createElement('div'),{name:scenery,own}=sceneOf(domain),scene=sceneNode(document,scenery,{bare:!own});
  stage.className='domain-arrival';stage.dataset.domain=domain;stage.setAttribute('aria-hidden','true');
  stage.style?.setProperty?.('--tone',tone);
  const name=document.createElement('span');name.className='domain-arrival__name';name.textContent=label;
  const progress=document.createElement('span');progress.className='domain-arrival__progress';
  const status=document.createElement('span');status.className='domain-arrival__status';
  stage.append(scene);
  if(!own){const image=document.createElement('img');image.className='domain-arrival__art';image.src=art;image.alt='';stage.append(image);}
  stage.append(name,progress,status);
  void wakeScene(scene);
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

// Both sides of a reload write the same visual and accessible progress.
export function paintArrival(stage,percent){
  if(!stage||!Number.isFinite(percent))return;
  const value=Math.max(0,Math.min(100,Math.floor(percent*10)/10));
  stage.style?.setProperty?.('--arrival-progress',`${value}%`);
  const bar=stage.querySelector?.('.domain-arrival__progress');
  if(!bar)return;
  if(bar.getAttribute?.('role')!=='progressbar'){
    bar.setAttribute('role','progressbar');
    bar.setAttribute('aria-label',stage.querySelector('.domain-arrival__name')?.textContent||'AerODT');
  }
  const number=String(Math.floor(value));
  if(bar.getAttribute?.('aria-valuenow')!==number)bar.setAttribute('aria-valuenow',number);
}

export class HomeTransitions{
  constructor({document=globalThis.document,Observer=globalThis.MutationObserver,bootShare=1}={}){
    this.bootShare=bootShare;
    Object.assign(this,{document,Observer});
    // Drawn by the page's first script when this page was opened for a change of domain.
    this.stage=document?.querySelector?.('.domain-arrival[data-arrival-page]')??null;
    this.observer=null;
    if(this.stage){void wakeScene(this.stage.querySelector?.('.scene'));this.follow();}
  }
  get arriving(){return Boolean(this.stage);}
  // When the card that left for this page was pressed (index.html keeps it from the note), so
  // the domain's loading counts its time from there (shell/domain_loading.js).
  get since(){const at=Number(this.stage?.dataset?.arrivalAt);return Number.isFinite(at)&&at>0?at:null;}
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
      if(Number.isFinite(value))paintArrival(this.stage,Math.min(100,value)*this.bootShare);
      // A ready shell still has a destination to open under this picture.
      if(this.bootShare<1&&loading?.dataset?.phase!=='loading')return;
      if(status&&step)turnWord(status,step.textContent);
    };
    if(typeof this.Observer==='function'){
      this.observer=new this.Observer(paint);
      if(progress)this.observer.observe(progress,{attributes:true,attributeFilter:['aria-valuenow']});
      if(step)this.observer.observe(step,{childList:true,characterData:true,subtree:true});
      if(loading)this.observer.observe(loading,{attributes:true,attributeFilter:['data-phase','hidden']});
    }
    paint();
  }
  // What the arrival led to stands behind it (a page, or home): it gives way.
  arrive(update){
    if(!this.stage){update();return Promise.resolve(false);}
    const stage=this.stage;
    update();
    return leaveScene(stage).catch(()=>false).then(moved=>{this.dropStage();return moved;});
  }
  dropStage(){
    this.observer?.disconnect?.();this.observer=null;
    this.stage?.remove?.();this.stage=null;
  }
  destroy(){this.dropStage();}
}
